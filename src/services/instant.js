'use strict';

/**
 * خرید و فروش لحظه‌ای (بدون دفتر سفارش).
 * قیمت از قیمت لحظه‌ای دارایی (assets.irt_price) و در نبود آن از last_price بازار خوانده می‌شود.
 */

const A = require('../lib/amount');
const db = require('../db');
const wallet = require('./wallet');
const notify = require('./notify');

function floorTo(value, decimals) {
  const digits = A.SCALE_DIGITS - Math.max(0, Math.min(A.SCALE_DIGITS, decimals));
  const factor = 10n ** BigInt(digits);
  const v = A.parse(value);
  return (v / factor) * factor;
}

async function loadQuote(symbol) {
  const row = await db.one(
    `SELECT m.id, m.symbol, m.taker_fee, m.min_notional, m.last_price, m.spread,
            ba.id AS base_id, ba.symbol AS base_symbol, ba.name_fa AS base_name, ba.decimals AS base_decimals,
            ba.irt_price AS base_irt_price, ba.change_24h,
            qa.id AS quote_id, qa.symbol AS quote_symbol, qa.decimals AS quote_decimals
       FROM markets m
       JOIN assets ba ON ba.id = m.base_asset_id
       JOIN assets qa ON qa.id = m.quote_asset_id
      WHERE m.symbol = $1 AND m.enabled = TRUE AND ba.lbank_listed = TRUE`,
    [String(symbol || '').toUpperCase()]
  );
  if (!row) return null;
  const fromDb = A.parse(row.base_irt_price);
  const price = fromDb > 0n ? fromDb : A.parse(row.last_price);
  return {
    marketId: row.id,
    symbol: row.symbol,
    base: {
      id: Number(row.base_id), symbol: row.base_symbol, name: row.base_name,
      decimals: Number(row.base_decimals), price, change: Number(row.change_24h) || 0
    },
    quote: { id: Number(row.quote_id), symbol: row.quote_symbol, decimals: Number(row.quote_decimals) },
    feeRate: A.parse(row.taker_fee),
    minNotional: A.parse(row.min_notional),
    lastPrice: A.parse(row.last_price)
  };
}

async function balances(userId, quote) {
  const base = await wallet.getRead(userId, quote.base.id);
  const irt = await wallet.getRead(userId, quote.quote.id);
  return {
    base: A.parse(base ? base.available : 0),
    irt: A.parse(irt ? irt.available : 0)
  };
}

async function buy({ userId, symbol, tomanAmount, note }) {
  const quote = await loadQuote(symbol);
  if (!quote) throw Object.assign(new Error('بازار یافت نشد.'), { code: 'NOT_FOUND' });
  if (!(quote.base.price > 0n)) throw Object.assign(new Error('قیمت لحظه‌ای در دسترس نیست.'), { code: 'NO_PRICE' });
  const amount = A.parse(tomanAmount);
  if (amount <= 0n) throw Object.assign(new Error('مبلغ را وارد کنید.'), { code: 'BAD_AMOUNT' });
  if (quote.minNotional > 0n && amount < quote.minNotional) {
    throw Object.assign(new Error('حداقل مبلغ سفارش ' + A.fa(quote.minNotional, 0) + ' تومان است.'), { code: 'MIN' });
  }
  const fee = A.mul(amount, quote.feeRate);
  const net = A.sub(amount, fee);
  const qty = floorTo(A.div(net, quote.base.price), quote.base.decimals);
  if (qty <= 0n) throw Object.assign(new Error('مبلغ برای این خرید کافی نیست.'), { code: 'BAD_AMOUNT' });
  const cost = A.mul(qty, quote.base.price);
  const total = A.add(cost, fee);

  await db.tx(async (client) => {
    await wallet.debit(client, {
      userId, assetId: quote.quote.id, amount: total, type: 'trade', refType: 'instant',
      note: (note || '') || ('خرید لحظه‌ای ' + quote.base.symbol + ' با نرخ ' + A.toDb(quote.base.price))
    });
    await wallet.credit(client, {
      userId, assetId: quote.base.id, amount: qty, type: 'trade', refType: 'instant',
      note: (note || '') || ('خرید لحظه‌ای ' + quote.base.symbol + ' با نرخ ' + A.toDb(quote.base.price))
    });
  });

  await notify.create(userId, 'خرید لحظه‌ای انجام شد',
    A.fixed(qty, quote.base.decimals) + ' ' + quote.base.symbol + ' با مبلغ ' + A.fa(total, 0) + ' تومان به موجودی شما اضافه شد.', 'success');
  return { qty, total, fee, price: quote.base.price, quote };
}

async function sell({ userId, symbol, qty, note }) {
  const quote = await loadQuote(symbol);
  if (!quote) throw Object.assign(new Error('بازار یافت نشد.'), { code: 'NOT_FOUND' });
  if (!(quote.base.price > 0n)) throw Object.assign(new Error('قیمت لحظه‌ای در دسترس نیست.'), { code: 'NO_PRICE' });
  const amount = floorTo(A.parse(qty), quote.base.decimals);
  if (amount <= 0n) throw Object.assign(new Error('مقدار را وارد کنید.'), { code: 'BAD_AMOUNT' });
  const notional = A.mul(amount, quote.base.price);
  if (quote.minNotional > 0n && notional < quote.minNotional) {
    throw Object.assign(new Error('حداقل ارزش سفارش ' + A.fa(quote.minNotional, 0) + ' تومان است.'), { code: 'MIN' });
  }
  const fee = A.mul(notional, quote.feeRate);
  const net = A.sub(notional, fee);

  await db.tx(async (client) => {
    await wallet.debit(client, {
      userId, assetId: quote.base.id, amount, type: 'trade', refType: 'instant',
      note: (note || '') || ('فروش لحظه‌ای ' + quote.base.symbol + ' با نرخ ' + A.toDb(quote.base.price))
    });
    await wallet.credit(client, {
      userId, assetId: quote.quote.id, amount: net, type: 'trade', refType: 'instant',
      note: (note || '') || ('فروش لحظه‌ای ' + quote.base.symbol + ' با نرخ ' + A.toDb(quote.base.price))
    });
  });

  await notify.create(userId, 'فروش لحظه‌ای انجام شد',
    A.fixed(amount, quote.base.decimals) + ' ' + quote.base.symbol + ' فروخته شد و ' + A.fa(net, 0) + ' تومان به کیف پول شما اضافه شد.', 'success');
  return { qty: amount, net, fee, notional, price: quote.base.price, quote };
}

module.exports = { loadQuote, balances, buy, sell };