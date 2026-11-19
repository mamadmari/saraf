'use strict';

const db = require('../db');
const A = require('../lib/amount');
const wallet = require('./wallet');
const prices = require('./prices');
const settings = require('./settings');
const accounting = require('./accounting');

let systemUserId = null;

async function getSystemUser(client = db.pool) {
  if (systemUserId) return systemUserId;
  const { rows } = await client.query("SELECT id FROM users WHERE role = 'system' ORDER BY id LIMIT 1");
  if (!rows[0]) throw new Error('system account missing');
  systemUserId = rows[0].id;
  return systemUserId;
}

function truncate(value, scale) {
  const factor = 10n ** BigInt(Math.max(0, A.SCALE_DIGITS - scale));
  return (A.parse(value) / factor) * factor;
}

function badRequest(message, code = 'BAD_REQUEST') {
  const err = new Error(message);
  err.code = code;
  err.status = 400;
  return err;
}

async function loadMarket(symbol) {
  return db.one(
    `SELECT m.*, ba.symbol AS base_symbol, ba.name_fa AS base_name, ba.name_en AS base_name_en,
            ba.decimals AS base_decimals, ba.change_24h, ba.irt_price AS base_irt_price, ba.usd_price AS base_usd_price,
            qa.symbol AS quote_symbol, qa.decimals AS quote_decimals,
            COALESCE((SELECT SUM(t.notional) FROM trades t
                      WHERE t.market_id = m.id AND t.created_at > NOW() - INTERVAL '24 hours'), 0) AS volume_24h_calc,
            (SELECT COUNT(*) FROM trades t
             WHERE t.market_id = m.id AND t.created_at > NOW() - INTERVAL '24 hours') AS trades_24h
     FROM markets m
     JOIN assets ba ON ba.id = m.base_asset_id
     JOIN assets qa ON qa.id = m.quote_asset_id
     WHERE m.symbol = $1 AND ba.lbank_listed = TRUE`,
    [String(symbol || '').toUpperCase()]
  );
}

async function markets() {
  return db.many(
    `SELECT m.*, ba.symbol AS base_symbol, ba.name_fa AS base_name, ba.name_en AS base_name_en,
            ba.decimals AS base_decimals, ba.change_24h, ba.irt_price AS base_irt_price, ba.usd_price AS base_usd_price,
            qa.symbol AS quote_symbol, qa.decimals AS quote_decimals,
            COALESCE((SELECT SUM(t.notional) FROM trades t
                      WHERE t.market_id = m.id AND t.created_at > NOW() - INTERVAL '24 hours'), 0) AS volume_24h_calc,
            (SELECT COUNT(*) FROM trades t WHERE t.market_id = m.id AND t.created_at > NOW() - INTERVAL '24 hours') AS trades_24h
     FROM markets m
     JOIN assets ba ON ba.id = m.base_asset_id
     JOIN assets qa ON qa.id = m.quote_asset_id
     WHERE m.enabled = TRUE AND ba.lbank_listed = TRUE AND qa.lbank_listed = TRUE
     ORDER BY m.sort, m.id`
  );
}

async function placeOrder(userId, marketSymbol, input) {
  const market = await loadMarket(marketSymbol);
  if (!market || !market.enabled) throw badRequest('بازار مورد نظر فعال نیست');

  const side = input.side === 'sell' ? 'sell' : 'buy';
  const type = input.type === 'market' ? 'market' : 'limit';
  const qty = truncate(input.qty, market.qty_scale);
  if (qty <= 0n) throw badRequest('مقدار سفارش نامعتبر است');

  const minQty = A.parse(market.min_qty);
  if (minQty > 0n && qty < minQty) {
    throw badRequest(`حداقل مقدار سفارش ${A.fixed(minQty, market.qty_scale)} ${market.base_symbol} است`);
  }

  const quote = prices.quote(market.base_symbol, market.spread);
  if (!quote.last) throw badRequest('قیمت لحظه‌ای در دسترس نیست، لطفاً چند لحظه بعد تلاش کنید');

  let price = 0n;
  let estimate = 0n;
  if (type === 'limit') {
    price = truncate(input.price, market.price_scale);
    if (price <= 0n) throw badRequest('قیمت سفارش نامعتبر است');
    estimate = price;
  } else {
    estimate = side === 'buy' ? quote.ask : quote.bid;
  }

  const tradeSettings = await settings.get('trade', {});
  const minToman = A.parse(tradeSettings.min_order_toman || 0);
  const notional = A.mul(qty, estimate);
  if (A.lt(notional, A.parse(market.min_notional)) || A.lt(notional, minToman)) {
    throw badRequest(`حداقل مبلغ سفارش ${A.fa(A.max(A.parse(market.min_notional), minToman), 0)} تومان است`);
  }

  const maxOpen = Number(tradeSettings.max_open_orders || 50);

  return db.tx(async (client) => {
    const openCount = await client.query(
      `SELECT COUNT(*)::int AS c FROM orders WHERE user_id = $1 AND status IN ('open','partially_filled')`,
      [userId]
    );
    if (openCount.rows[0].c >= maxOpen) {
      throw badRequest('تعداد سفارش‌های باز شما به سقف مجاز رسیده است');
    }

    // lock funds
    const lockAssetId = side === 'buy' ? market.quote_asset_id : market.base_asset_id;
    let lockAmount = side === 'buy' ? notional : qty;
    if (side === 'buy' && type === 'market') {
      lockAmount = A.mul(lockAmount, A.parse('1.02')); // slippage buffer, refunded at the end
    }
    const balance = await wallet.get(client, userId, lockAssetId);
    if (balance.available < lockAmount) {
      throw badRequest(
        `موجودی ${side === 'buy' ? market.quote_symbol : market.base_symbol} شما کافی نیست`
      );
    }
    await wallet.lock(client, { userId, assetId: lockAssetId, amount: lockAmount });

    const inserted = await client.query(
      `INSERT INTO orders (user_id, market_id, side, type, price, qty, funds_locked, status, tif)
       VALUES ($1, $2, $3, $4, $5::numeric, $6::numeric, $7::numeric, 'open', $8)
       RETURNING *`,
      [
        userId, market.id, side, type,
        A.toDb(type === 'limit' ? price : estimate),
        A.toDb(qty), A.toDb(lockAmount),
        type === 'market' ? 'IOC' : 'GTC'
      ]
    );
    const order = inserted.rows[0];

    const result = await matchOrder(client, order, market, quote);
    return result;
  });
}

async function matchOrder(client, order, market, quote) {
  const systemId = await getSystemUser(client);
  const opposite = order.side === 'buy' ? 'sell' : 'buy';
  const isMarket = order.type === 'market';
  let remaining = A.parse(order.qty) - A.parse(order.filled_qty);
  let filled = A.parse(order.filled_qty);
  let filledNotional = A.mul(filled, A.parse(order.avg_price || 0));
  let locked = A.parse(order.funds_locked);
  const mmRate = Number(market.spread || 0.004);
  const mmPrice = order.side === 'buy' ? quote.ask : quote.bid;
  let mmDepthLeft = A.parse(market.mm_depth || 0);
  let guard = 0;

  while (remaining > 0n && guard < 60) {
    guard += 1;

    const priceCondition = isMarket ? '' : (order.side === 'buy' ? 'AND price <= $4::numeric' : 'AND price >= $4::numeric');
    const orderByPrice = order.side === 'buy' ? 'ASC' : 'DESC';
    const params = [market.id, opposite, order.user_id];
    if (!isMarket) params.push(order.price);

    const resting = await client.query(
      `SELECT * FROM orders
       WHERE market_id = $1 AND side = $2 AND status IN ('open','partially_filled') AND user_id <> $3
       ${priceCondition}
       ORDER BY price ${orderByPrice}, created_at ASC LIMIT 10 FOR UPDATE`,
      params
    );

    let best = null;
    if (resting.rows.length) {
      const row = resting.rows[0];
      best = {
        kind: 'user',
        order: row,
        price: A.parse(row.price),
        qty: A.parse(row.qty) - A.parse(row.filled_qty)
      };
    }

    const limitPrice = isMarket ? 0n : A.parse(order.price);
    const mmAllowed = mmDepthLeft > 0n && mmPrice > 0n && (
      isMarket || (order.side === 'buy' ? mmPrice <= limitPrice : mmPrice >= limitPrice)
    );
    if (mmAllowed) {
      const mmBetter = !best || (order.side === 'buy' ? mmPrice < best.price : mmPrice > best.price);
      if (mmBetter) {
        best = { kind: 'system', price: mmPrice, qty: mmDepthLeft };
      }
    }

    if (!best || best.qty <= 0n) break;

    const qty = A.min(remaining, best.qty);
    const tradePrice = best.price;
    const tradeNotional = A.mul(tradePrice, qty);

    const takerFeeRate = A.parse(market.taker_fee);
    const makerFeeRate = A.parse(market.maker_fee);

    let buyOrderId = null;
    let sellOrderId = null;
    let buyerId;
    let sellerId;
    let buyFee;
    let sellFee;

    if (order.side === 'buy') {
      buyerId = Number(order.user_id);
      sellerId = best.kind === 'user' ? Number(best.order.user_id) : systemId;
      buyOrderId = order.id;
      sellOrderId = best.kind === 'user' ? best.order.id : null;
      buyFee = A.mul(qty, takerFeeRate);
      sellFee = A.mul(tradeNotional, makerFeeRate);
    } else {
      sellerId = Number(order.user_id);
      buyerId = best.kind === 'user' ? Number(best.order.user_id) : systemId;
      sellOrderId = order.id;
      buyOrderId = best.kind === 'user' ? best.order.id : null;
      buyFee = A.mul(qty, makerFeeRate);
      sellFee = A.mul(tradeNotional, takerFeeRate);
    }

    const tradeRow = await client.query(
      `INSERT INTO trades (market_id, price, qty, notional, buy_order_id, sell_order_id,
                           buyer_id, seller_id, taker_side, buyer_fee, seller_fee)
       VALUES ($1,$2::numeric,$3::numeric,$4::numeric,$5,$6,$7,$8,$9,$10::numeric,$11::numeric)
       RETURNING id`,
      [
        market.id, A.toDb(tradePrice), A.toDb(qty), A.toDb(tradeNotional),
        buyOrderId, sellOrderId, buyerId, sellerId, order.side,
        A.toDb(buyFee), A.toDb(sellFee)
      ]
    );
    const tradeId = tradeRow.rows[0].id;

    // buyer: pays quote, receives base minus fee
    await settle(client, {
      userId: buyerId, isSystem: buyerId === systemId, isBuyer: true,
      baseId: market.base_asset_id, quoteId: market.quote_asset_id,
      qty, notional: tradeNotional, fee: buyFee, tradeId
    });
    // seller: pays base, receives quote minus fee
    await settle(client, {
      userId: sellerId, isSystem: sellerId === systemId, isBuyer: false,
      baseId: market.base_asset_id, quoteId: market.quote_asset_id,
      qty, notional: tradeNotional, fee: sellFee, tradeId
    });
    // fees to platform
    await wallet.credit(client, {
      userId: systemId, assetId: market.base_asset_id, amount: buyFee,
      type: 'fee', refType: 'trade', refId: tradeId, allowNegative: true
    });
    await wallet.credit(client, {
      userId: systemId, assetId: market.quote_asset_id, amount: sellFee,
      type: 'fee', refType: 'trade', refId: tradeId, allowNegative: true
    });
    if (market.quote_symbol === 'IRT') {
      await accounting.onFee(client, { id: tradeId, amount: sellFee, asset: 'IRT' });
    }

    // update incoming order
    filled += qty;
    filledNotional += tradeNotional;
    remaining -= qty;
    const spent = order.side === 'buy' ? tradeNotional : qty;
    locked -= spent;

    if (best.kind === 'user') {
      const cp = best.order;
      const cpFilled = A.parse(cp.filled_qty) + qty;
      const cpQty = A.parse(cp.qty);
      const cpLocked = A.parse(cp.funds_locked) - (cp.side === 'buy' ? tradeNotional : qty);
      await client.query(
        `UPDATE orders SET filled_qty = $2::numeric, funds_locked = $3::numeric,
                avg_price = CASE WHEN $2::numeric > 0 THEN
                  (($4::numeric * $2::numeric)) / $2::numeric ELSE avg_price END,
                status = $5, updated_at = NOW(),
                closed_at = CASE WHEN $5 = 'filled' THEN NOW() ELSE NULL END
         WHERE id = $1`,
        [
          cp.id, A.toDb(cpFilled), A.toDb(cpLocked < 0n ? 0n : cpLocked),
          A.toDb(A.mul(tradePrice, cpFilled)),
          cpFilled >= cpQty ? 'filled' : 'partially_filled'
        ]
      );
    } else {
      mmDepthLeft -= qty;
    }
  }

  // refund unused locked funds
  if (locked > 0n) {
    await wallet.unlock(client, { userId: order.user_id, assetId: order.side === 'buy' ? market.quote_asset_id : market.base_asset_id, amount: locked });
    locked = 0n;
  }

  const totalQty = A.parse(order.qty);
  const status = filled >= totalQty ? 'filled' : (filled > 0n ? 'partially_filled' : (isMarket ? 'canceled' : 'open'));
  const avgPrice = filled > 0n ? A.div(filledNotional, filled) : 0n;

  await client.query(
    `UPDATE orders SET filled_qty = $2::numeric, funds_locked = $3::numeric, avg_price = $4::numeric,
            status = $5, updated_at = NOW(),
            closed_at = CASE WHEN $5 IN ('filled','canceled') THEN NOW() ELSE NULL END
     WHERE id = $1`,
    [order.id, A.toDb(filled), A.toDb(locked), A.toDb(avgPrice), status]
  );

  await client.query(
    'UPDATE markets SET last_price = $2::numeric WHERE id = $1',
    [market.id, A.toDb(avgPrice > 0n ? avgPrice : A.parse(market.last_price))]
  );

  return {
    id: order.id,
    status,
    filled: A.toDb(filled),
    remaining: A.toDb(totalQty - filled),
    avgPrice: A.toDb(avgPrice),
    qty: A.toDb(totalQty),
    side: order.side,
    type: order.type
  };
}

async function settle(client, { userId, isSystem, isBuyer, baseId, quoteId, qty, notional, fee, tradeId }) {
  const receiveAsset = isBuyer ? baseId : quoteId;
  const payAsset = isBuyer ? quoteId : baseId;
  const payAmount = isBuyer ? notional : qty;
  const receiveAmount = A.sub(isBuyer ? qty : notional, fee);

  if (isSystem) {
    await wallet.move(client, userId, payAsset, -payAmount, 0n, { allowNegative: true });
    await wallet.log(client, {
      userId, assetId: payAsset, amount: -payAmount,
      balanceAfter: (await wallet.get(client, userId, payAsset)).available,
      type: 'trade', refType: 'trade', refId: tradeId
    });
    await wallet.credit(client, {
      userId, assetId: receiveAsset, amount: receiveAmount,
      type: 'trade', refType: 'trade', refId: tradeId, allowNegative: true
    });
    return;
  }

  await wallet.settleLocked(client, { userId, assetId: payAsset, amount: payAmount });
  await wallet.log(client, {
    userId, assetId: payAsset, amount: -payAmount,
    balanceAfter: (await wallet.get(client, userId, payAsset)).available,
    type: 'trade', refType: 'trade', refId: tradeId
  });
  await wallet.credit(client, {
    userId, assetId: receiveAsset, amount: receiveAmount,
    type: 'trade', refType: 'trade', refId: tradeId
  });
}

async function cancelOrder(userId, orderId, isAdmin = false) {
  return db.tx(async (client) => {
    const { rows } = await client.query(
      `SELECT o.*, m.base_asset_id, m.quote_asset_id FROM orders o
       JOIN markets m ON m.id = o.market_id
       WHERE o.id = $1 FOR UPDATE`,
      [orderId]
    );
    const order = rows[0];
    if (!order) throw badRequest('سفارش یافت نشد');
    if (!isAdmin && Number(order.user_id) !== Number(userId)) throw badRequest('دسترسی ندارید');
    if (!['open', 'partially_filled'].includes(order.status)) throw badRequest('این سفارش قابل لغو نیست');

    const locked = A.parse(order.funds_locked);
    if (locked > 0n) {
      await wallet.unlock(client, {
        userId: order.user_id,
        assetId: order.side === 'buy' ? order.quote_asset_id : order.base_asset_id,
        amount: locked
      });
    }
    await client.query(
      `UPDATE orders SET status = 'canceled', funds_locked = 0, updated_at = NOW(), closed_at = NOW()
       WHERE id = $1`,
      [orderId]
    );
    return { ok: true };
  });
}

async function book(market, depth = 15) {
  const [bids, asks] = await Promise.all([
    db.many(
      `SELECT price, SUM(qty - filled_qty) AS qty, COUNT(*)::int AS orders
       FROM orders WHERE market_id = $1 AND side = 'buy' AND status IN ('open','partially_filled')
       GROUP BY price ORDER BY price DESC LIMIT $2`,
      [market.id, depth]
    ),
    db.many(
      `SELECT price, SUM(qty - filled_qty) AS qty, COUNT(*)::int AS orders
       FROM orders WHERE market_id = $1 AND side = 'sell' AND status IN ('open','partially_filled')
       GROUP BY price ORDER BY price ASC LIMIT $2`,
      [market.id, depth]
    )
  ]);

  const quote = prices.quote(market.base_symbol, market.spread);
  const mmDepth = A.parse(market.mm_depth || 0);
  const levels = { bids: [], asks: [] };

  let bidTotal = 0n;
  for (const row of bids) {
    bidTotal += A.parse(row.qty);
    levels.bids.push({ price: A.parse(row.price), qty: A.parse(row.qty), total: bidTotal, orders: row.orders });
  }
  let askTotal = 0n;
  for (const row of asks) {
    askTotal += A.parse(row.qty);
    levels.asks.push({ price: A.parse(row.price), qty: A.parse(row.qty), total: askTotal, orders: row.orders });
  }

  // platform liquidity is appended as an extra level so the book is never empty
  if (mmDepth > 0n && quote.bid > 0n) {
    const lastBid = levels.bids[levels.bids.length - 1];
    if (!lastBid || quote.bid > lastBid.price) {
      bidTotal += mmDepth;
      levels.bids.push({ price: quote.bid, qty: mmDepth, total: bidTotal, orders: 0, system: true });
    }
    const lastAsk = levels.asks[levels.asks.length - 1];
    if (!lastAsk || quote.ask < lastAsk.price) {
      askTotal += mmDepth;
      levels.asks.push({ price: quote.ask, qty: mmDepth, total: askTotal, orders: 0, system: true });
    }
  }

  return {
    bids: levels.bids.slice(0, depth),
    asks: levels.asks.slice(0, depth),
    bestBid: levels.bids[0]?.price || 0n,
    bestAsk: levels.asks[0]?.price || 0n
  };
}

async function recentTrades(marketId, limit = 30) {
  return db.many(
    `SELECT price, qty, notional, taker_side, created_at FROM trades
     WHERE market_id = $1 ORDER BY id DESC LIMIT $2`,
    [marketId, limit]
  );
}

async function userOrders(userId, { marketId = null, status = null, limit = 50 } = {}) {
  const params = [userId];
  let where = 'WHERE o.user_id = $1';
  if (marketId) { params.push(marketId); where += ` AND o.market_id = $${params.length}`; }
  if (status) { params.push(status); where += ` AND o.status = $${params.length}`; }
  params.push(limit);
  return db.many(
    `SELECT o.*, m.symbol AS market_symbol, ba.symbol AS base_symbol, qa.symbol AS quote_symbol
     FROM orders o JOIN markets m ON m.id = o.market_id
     JOIN assets ba ON ba.id = m.base_asset_id JOIN assets qa ON qa.id = m.quote_asset_id
     ${where} ORDER BY o.id DESC LIMIT $${params.length}`,
    params
  );
}

async function userTrades(userId, limit = 50) {
  return db.many(
    `SELECT t.*, m.symbol AS market_symbol, ba.symbol AS base_symbol, qa.symbol AS quote_symbol
     FROM trades t JOIN markets m ON m.id = t.market_id
     JOIN assets ba ON ba.id = m.base_asset_id JOIN assets qa ON qa.id = m.quote_asset_id
     WHERE t.buyer_id = $1 OR t.seller_id = $1
     ORDER BY t.id DESC LIMIT $2`,
    [userId, limit]
  );
}

module.exports = {
  getSystemUser, loadMarket, markets, placeOrder, cancelOrder, book, recentTrades,
  userOrders, userTrades, truncate
};