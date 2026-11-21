'use strict';

const config = require('../config');
const db = require('../db');
const A = require('../lib/amount');

const state = {
  updatedAt: 0,
  source: 'none',
  usdtToman: 0n,
  prices: new Map(), // symbol -> { irt: BigInt, usd: BigInt, change: Number }
  lastError: null
};

function httpJson(url, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(url, {
    signal: controller.signal,
    headers: {
      'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
      Accept: 'application/json'
    }
  })
    .then((res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      return res.json();
    })
    .finally(() => clearTimeout(timer));
}

// Wallex returns TMN (toman) pairs with stats.lastPrice for every listed symbol.
async function fromWallex() {
  const data = await httpJson('https://api.wallex.ir/v1/markets');
  const symbols = data?.result?.symbols || {};
  const out = new Map();
  for (const [symbol, info] of Object.entries(symbols)) {
    const last = info?.stats?.lastPrice;
    if (!last) continue;
    const base = info.baseAsset;
    const quote = info.quoteAsset;
    if (quote !== 'TMN' && quote !== 'IRT') continue;
    out.set(base, {
      irt: A.parse(last),
      change: Number(info?.stats?.changePercent ?? 0) || 0
    });
  }
  return out;
}

async function fromTabdealUsdt() {
  const data = await httpJson('https://api.tabdeal.org/r/api/v1/depth?symbol=USDTIRT');
  const bid = data?.bids?.[0]?.[0] ?? data?.bid?.[0] ?? data?.lastTradePrice;
  if (!bid) return null;
  return String(bid);
}

async function fromBinance() {
  const data = await httpJson('https://api.binance.com/api/v3/ticker/price');
  const out = new Map();
  if (!Array.isArray(data)) return out;
  for (const item of data) {
    if (!item?.symbol?.endsWith('USDT')) continue;
    out.set(item.symbol.slice(0, -4), A.parse(item.price));
  }
  return out;
}

async function fromCoinGecko(ids) {
  if (!ids.length) return new Map();
  const url = `https://api.coingecko.com/api/v3/simple/price?ids=${ids.join(',')}&vs_currencies=usd`;
  const data = await httpJson(url);
  const out = new Map();
  for (const [id, value] of Object.entries(data || {})) {
    if (value?.usd) out.set(id.toUpperCase(), A.parse(value.usd));
  }
  return out;
}

const GECKO_IDS = {
  BTC: 'bitcoin', ETH: 'ethereum', USDT: 'tether', TRX: 'tron', TON: 'the-open-network',
  DOGE: 'dogecoin', SOL: 'solana', BNB: 'binancecoin', ADA: 'cardano', XRP: 'ripple',
  LTC: 'litecoin', SHIB: 'shiba-inu', DOT: 'polkadot', AVAX: 'avalanche-2', LINK: 'chainlink',
  MATIC: 'matic-network', USDC: 'usd-coin', BCH: 'bitcoin-cash', ETC: 'ethereum-classic',
  XLM: 'stellar', NEAR: 'near', ATOM: 'cosmos', UNI: 'uniswap', APT: 'aptos', ARB: 'arbitrum'
};

/**
 * LBank public market data (same REST endpoints used by the official connectors
 * LBank-exchange/lbank-connector-nodejs and ccxt: /v2/ticker/24hr.do, /v2/ticker.do, /v2/depth.do).
 * Primary host api.lbkex.com, documented fallback host api.lbank.info.
 */
const LBANK_HOSTS = ['https://api.lbkex.com', 'https://api.lbank.info'];

async function lbankJson(path, timeoutMs) {
  let lastError = null;
  for (const host of LBANK_HOSTS) {
    try {
      const data = await httpJson(host + path, timeoutMs || 9000);
      if (!data || String(data.result) !== 'true') {
        throw new Error(data && data.msg ? data.msg : 'invalid response');
      }
      return data;
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError || new Error('lbank: no host reachable');
}

async function fromLBankAll() {
  const data = await lbankJson('/v2/ticker/24hr.do?symbol=all');
  const rows = Array.isArray(data.data) ? data.data : [];
  if (!rows.length) throw new Error('lbank: empty response');
  const out = new Map();
  for (const row of rows) {
    const pair = String(row && row.symbol || '').toLowerCase();
    if (!pair.endsWith('_usdt')) continue;
    const base = pair.slice(0, -5).toUpperCase();
    const ticker = row.ticker || {};
    const usd = A.parse(ticker.latest || 0);
    if (usd <= 0n) continue;
    out.set(base, { usd: usd, change: Number(ticker.change ?? 0) || 0 });
  }
  return out;
}

/** single pair fallback: /v2/ticker.do (connector default) then /v2/depth.do last price */
async function fromLBankSymbol(base) {
  const pair = String(base || '').toLowerCase() + '_usdt';
  try {
    const data = await lbankJson('/v2/ticker.do?symbol=' + pair, 6000);
    const row = Array.isArray(data.data) ? data.data[0] : null;
    const usd = A.parse(row?.ticker?.latest || 0);
    if (usd > 0n) return { usd: usd, change: Number(row?.ticker?.change ?? 0) || 0 };
  } catch (err) { /* try depth below */ }
  try {
    const depth = await lbankJson('/v2/depth.do?symbol=' + pair + '&size=1', 6000);
    const bid = A.parse(depth?.data?.bids?.[0]?.[0] || 0);
    if (bid > 0n) return { usd: bid, change: 0 };
  } catch (err) { /* give up */ }
  return null;
}

/** alerts staff when the price source switches (max once per 15 minutes per direction) */
async function alertSwitch(kind, detail) {
  state.lastAlert = state.lastAlert || {};
  const now = Date.now();
  const last = state.lastAlert[kind] || 0;
  if (now - last < 15 * 60 * 1000) return;
  state.lastAlert[kind] = now;
  try {
    const notify = require('./notify');
    if (kind === 'fallback') {
      await notify.notifyStaff('تغییر منبع قیمت به بایننس', 'خواندن قیمت از LBank ناموفق بود و موقتاً از بایننس استفاده می‌شود. ' + (detail || ''), 'warning');
    } else {
      await notify.notifyStaff('بازگشت منبع قیمت به LBank', 'خواندن قیمت از LBank دوباره برقرار شد. ' + (detail || ''), 'success');
    }
  } catch (err) {
    console.error('[prices] alert failed:', err.message);
  }
}

async function refresh() {
  const assets = await db.many("SELECT id, symbol, kind, price_source, irt_price, usd_price FROM assets WHERE enabled = TRUE AND kind <> 'voucher'");
  const notes = [];

  // --- نرخ تتری که مدیر تعریف می‌کند (price_source = MANUAL) یا نرخ مرجع بازار
  const usdtRow = assets.find(function (a) { return a.symbol === 'USDT'; }) ||
    await db.one("SELECT id, symbol, price_source, irt_price FROM assets WHERE symbol = 'USDT'");
  let usdt = 0n;
  let usdtSource = 'previous';
  // --- bonbast is the primary source for USD (USDT + voucher) when enabled
  try {
    const rates = require('./rates');
    const q = await rates.prices(false);
    if (q.ok) { usdt = q.usdt; usdtSource = 'bonbast'; }
  } catch (err) { notes.push('bonbast:' + err.message); }
  try {
    const cfgPricing = await require('./settings').get('pricing');
    const manualRate = A.parse((cfgPricing && cfgPricing.usdt_toman) || 0);
    if (manualRate > 0n) { usdt = manualRate; usdtSource = 'manual-setting'; }
  } catch (err) { /* settings optional */ }
  if (!usdt && usdtRow && String(usdtRow.price_source || '').toUpperCase() === 'MANUAL' && A.parse(usdtRow.irt_price) > 0n) {
    usdt = A.parse(usdtRow.irt_price);
    usdtSource = 'manual';
  }
  if (!usdt) {
    try {
      const wallex = await fromWallex();
      usdt = wallex.get('USDT')?.irt || 0n;
      if (usdt) usdtSource = 'wallex';
    } catch (err) { notes.push('wallex:' + err.message); }
  }
  if (!usdt) {
    try {
      const tab = await fromTabdealUsdt();
      if (tab) { usdt = A.parse(tab); usdtSource = 'tabdeal'; }
    } catch (err) { notes.push('tabdeal:' + err.message); }
  }
  const USDT_MIN = A.parse(10000);
  const USDT_MAX = A.parse(5000000);
  if (usdt && (usdt < USDT_MIN || usdt > USDT_MAX)) {
    notes.push('usdt rate out of range: ' + A.toDb(usdt));
    usdt = state.usdtToman;
  }
  if (!usdt) usdt = state.usdtToman;

  // --- قیمت‌های دلاری: LBank منبع اصلی
  let lbank = new Map();
  let lbankError = null;
  try {
    lbank = await fromLBankAll();
  } catch (err) {
    lbankError = err.message;
    notes.push('lbank:' + err.message);
  }

  const SOURCE_NAMES = ['MANUAL', 'WALLEX', 'BINANCE', 'LBANK', 'COINGECKO', 'TABDEAL', 'NOBITEX', 'RAMZINEX'];
  const keyOf = function (asset) {
    const ps = String(asset.price_source || '').toUpperCase();
    return ps && SOURCE_NAMES.indexOf(ps) === -1 && ps !== String(asset.symbol).toUpperCase() ? ps : String(asset.symbol).toUpperCase();
  };
  const wanted = assets
    .filter(function (a) { return a.symbol !== 'IRT' && String(a.price_source || '').toUpperCase() !== 'MANUAL'; })
    .map(keyOf);

  // --- فقط در صورت بروز مشکل: سوییچ به بایننس + اعلام به مدیران
  let binance = null;
  const lbankDown = Boolean(lbankError) || lbank.size === 0;
  // نمادهایی که در پاسخ گروهی نبودند: با endpoint تک‌نمادی رسمی LBank دوباره تلاش می‌کنیم
  // نمادهای «در LBank موجود نیست» را کش می‌کنیم تا هر دوره درخواست تکراری نزنیم
  state.knownMissing = state.knownMissing || new Set();
  if (Date.now() - (state.missingResetAt || 0) > 60 * 60 * 1000) { state.knownMissing = new Set(); state.missingResetAt = Date.now(); }
  const candidates = wanted.filter(function (sym) { return !lbank.has(sym) && !state.knownMissing.has(sym); });
  for (const sym of candidates) {
    const one = await fromLBankSymbol(sym).catch(function () { return null; });
    if (one) lbank.set(sym, one); else state.knownMissing.add(sym);
  }
  const missing = wanted.filter(function (sym) { return !lbank.has(sym); });
  if (lbankDown || missing.length) {
    try {
      binance = await fromBinance();
    } catch (err) {
      notes.push('binance:' + err.message);
    }
    if (lbankDown) {
      await alertSwitch('fallback', 'خطا: ' + (lbankError || 'بدون داده') + (binance && binance.size ? ' — بایننس فعال شد.' : ' — بایننس هم در دسترس نبود.'));
    } else {
      const sig = missing.slice().sort().join(
);
      if (state.lastMissingAlert !== sig) {
        state.lastMissingAlert = sig;
        await alertSwitch('partial', 'این نمادها در LBank موجود نبودند و از بایننس خوانده شدند: ' + missing.join(', '));
      }
    }
  }
  const prevMode = state.sourceMode || 'lbank';
  state.sourceMode = lbankDown ? 'fallback' : (missing.length ? 'lbank+binance' : 'lbank');
  if (prevMode !== 'lbank' && state.sourceMode === 'lbank') {
    await alertSwitch('recovered', 'منبع اصلی قیمت‌ها دوباره LBank است.');
  }

  // نمادهای واقعاً لیست‌شده در LBank (برای فیلتر بازارها و شبکه‌های واریز/برداشت)
  state.lbankSymbols = new Set(lbank.keys());
  state.lbankSymbols.add('USDT');
  const resolved = new Map();
  for (const asset of assets) {
    const symbol = (asset.price_source || asset.symbol || '').toUpperCase();
    const isManual = String(asset.price_source || '').toUpperCase() === 'MANUAL';
    if (asset.symbol === 'IRT') {
      resolved.set(asset.symbol, { irt: A.parse(1), usd: 0n, change: 0, skipSave: true });
      continue;
    }
    if (isManual) {
      resolved.set(asset.symbol, {
        irt: A.parse(asset.irt_price || 0),
        usd: A.parse(asset.usd_price || 0),
        change: Number(state.prices.get(asset.symbol)?.change ?? 0),
        skipSave: true
      });
      continue;
    }
    const key = keyOf(asset);
    const lb = lbank.get(key);
    const bn = binance ? binance.get(key) : null;
    let usd = lb ? lb.usd : (bn || 0n);
    let change = lb ? lb.change : (state.prices.get(asset.symbol)?.change ?? 0);
    if (key === 'USDT' && !usd) usd = A.parse(1);
    let irt = usd && usdt ? A.mul(usd, usdt) : 0n;
    if (!irt) {
      const prev = state.prices.get(asset.symbol);
      if (prev) { irt = prev.irt; usd = prev.usd; }
    }
    if (!usd && usdt && irt) usd = A.div(irt, usdt);
    const MAX_IRT = A.parse('1000000000000000');
    if (irt < 0n || irt > MAX_IRT) irt = state.prices.get(asset.symbol)?.irt || 0n;
    if (usd < 0n || usd > A.parse('100000000')) usd = 0n;
    resolved.set(asset.symbol, { irt: irt, usd: usd, change: change });
  }

  if (![...resolved.values()].some(function (p) { return p.irt > 0n; })) {
    state.lastError = notes.join(' | ') || 'no price source available';
    return state;
  }

  for (const [symbol, price] of resolved) {
    state.prices.set(symbol, { irt: price.irt, usd: price.usd, change: price.change });
  }
  state.usdtToman = usdt;
  state.usdtSource = usdtSource;
  state.updatedAt = Date.now();
  if (state.sourceMode === 'fallback') state.source = binance && binance.size ? 'binance (fallback)' : 'lbank (stale)';
  else state.source = 'lbank';
  state.lastError = notes.length ? notes.join(' | ') : null;

  for (const asset of assets) {
    const price = resolved.get(asset.symbol);
    if (!price || price.skipSave) continue;
    await db.query(
      `UPDATE assets SET irt_price = $2::numeric, usd_price = $3::numeric, change_24h = $4 WHERE id = $1`,
      [asset.id, A.toDb(price.irt), A.toDb(price.usd), Number((Number(price.change) || 0).toFixed(4))]
    );
  }

  // --- USD voucher price comes from bonbast with its own margin
  try {
    const rates = require('./rates');
    const vp = await rates.prices(false);
    if (vp.ok) {
      await db.query("UPDATE assets SET irt_price = $1::numeric, usd_price = 1 WHERE symbol = 'VUSD'", [A.toDb(vp.voucher_buy)]);
      resolved.set('VUSD', { irt: vp.voucher_buy, usd: A.parse(1), change: 0 });
      state.prices.set('VUSD', { irt: vp.voucher_buy, usd: A.parse(1), change: 0 });
    }
  } catch (err) { notes.push('voucher:' + err.message); }

  try {
    await db.query(
      `UPDATE assets SET lbank_listed = (UPPER(symbol) = ANY($1::text[])) WHERE kind = 'crypto'`,
      [Array.from(state.lbankSymbols)]
    );
    await db.query("UPDATE assets SET lbank_listed = TRUE WHERE kind <> 'crypto'");
  } catch (err) {
    if (err.code !== '42703') console.error('[prices] lbank_listed update failed:', err.message);
  }
  await db.query(
    `UPDATE markets m SET last_price = COALESCE(NULLIF(a.irt_price,0), m.last_price)
     FROM assets a WHERE a.id = m.base_asset_id AND m.quote_asset_id = (SELECT id FROM assets WHERE symbol = 'IRT')`
  );

  if (Date.now() - (state.lastSnapshot || 0) > 55000) {
    state.lastSnapshot = Date.now();
    await snapshot();
  }

  return state;
}
async function snapshot() {
  const rows = await db.many("SELECT id, irt_price, usd_price FROM assets WHERE enabled = TRUE AND irt_price > 0");
  if (!rows.length) return;
  const values = [];
  const params = [];
  rows.forEach((row, index) => {
    const base = index * 3;
    values.push(`($${base + 1}, $${base + 2}, $${base + 3})`);
    params.push(row.id, row.irt_price, row.usd_price);
  });
  await db.query(
    `INSERT INTO price_snapshots (asset_id, irt_price, usd_price) VALUES ${values.join(',')}`,
    params
  );
}

function priceOf(symbol) {
  return state.prices.get(String(symbol || '').toUpperCase())?.irt || 0n;
}

function quote(symbol, spreadRate) {
  const price = priceOf(symbol);
  if (!price) return { bid: 0n, ask: 0n, last: 0n, mid: 0n };
  const spread = A.parse(spreadRate || '0.004');
  const half = A.div(spread, 2);
  const bid = A.mul(price, A.sub(A.parse(1), half));
  const ask = A.mul(price, A.add(A.parse(1), half));
  return { bid, ask, last: price, mid: price };
}

async function candles(assetId, intervalSeconds = 300, limit = 200) {
  const rows = await db.many(
    `SELECT to_timestamp(floor(extract(epoch FROM ts) / $2) * $2) AS bucket,
            (array_agg(irt_price ORDER BY ts ASC))[1] AS open,
            MAX(irt_price) AS high,
            MIN(irt_price) AS low,
            (array_agg(irt_price ORDER BY ts DESC))[1] AS close
     FROM price_snapshots
     WHERE asset_id = $1 AND ts > NOW() - ($2::int * $3::int * INTERVAL '1 second') * 2
     GROUP BY bucket ORDER BY bucket DESC LIMIT $3`,
    [assetId, intervalSeconds, limit]
  );
  return rows.reverse().map((row) => ({
    time: Math.floor(new Date(row.bucket).getTime() / 1000),
    open: Number(row.open),
    high: Number(row.high),
    low: Number(row.low),
    close: Number(row.close)
  }));
}

/**
 * Real IRT candles from the Wallex UDF endpoint (works from Iranian servers).
 * Falls back to an empty list when unavailable.
 */
const WALLEX_RESOLUTION = { 60: '1', 900: '15', 3600: '60', 14400: '240', 86400: 'D' };

async function wallexCandles(baseSymbol, seconds, limit = 200) {
  const symbol = String(baseSymbol || '').toUpperCase();
  if (!symbol || symbol === 'IRT') return [];
  const resolution = WALLEX_RESOLUTION[seconds] || '60';
  const step = seconds || 3600;
  const to = Math.floor(Date.now() / 1000);
  const from = to - step * (limit + 5);
  const url = `https://api.wallex.ir/v1/udf/history?symbol=${encodeURIComponent(symbol + 'TMN')}` +
    `&resolution=${resolution}&from=${from}&to=${to}`;
  try {
    const data = await httpJson(url);
    if (!data || data.s !== 'ok' || !Array.isArray(data.t)) return [];
    const out = [];
    for (let i = 0; i < data.t.length; i += 1) {
      const close = Number(data.c?.[i]);
      if (!Number.isFinite(close) || close <= 0) continue;
      out.push({
        time: Number(data.t[i]),
        open: Number(data.o?.[i]) || close,
        high: Number(data.h?.[i]) || close,
        low: Number(data.l?.[i]) || close,
        close
      });
    }
    return out.slice(-limit);
  } catch (_) {
    return [];
  }
}

async function hydrate() {
  try {
    const rows = await db.many('SELECT symbol, irt_price, usd_price, change_24h FROM assets WHERE enabled = TRUE');
    for (const row of rows) {
      const irt = A.parse(row.irt_price || 0);
      if (irt <= 0n && row.symbol !== 'IRT') continue;
      state.prices.set(row.symbol, {
        irt,
        usd: A.parse(row.usd_price || 0),
        change: Number(row.change_24h || 0)
      });
    }
    const usdt = state.prices.get('USDT')?.irt || 0n;
    if (usdt > 0n) state.usdtToman = usdt;
    if (state.prices.size) {
      state.source = 'cached';
      state.updatedAt = Date.now();
    }
  } catch (err) {
    console.error('[prices] hydrate failed:', err.message);
  }
}

function start() {
  hydrate().then(() => refresh().catch(() => {}));
  const tick = async () => {
    try {
      await refresh();
    } catch (err) {
      state.lastError = err.message;
      console.error('[prices] refresh failed:', err.message);
    }
  };
  setInterval(tick, Math.max(10, config.priceRefreshSeconds) * 1000).unref();
}

module.exports = { state, start, refresh, priceOf, quote, candles, wallexCandles, snapshot, hydrate };