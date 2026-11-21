'use strict';

/**
 * Central rate policy for the online-only model:
 *   - there is no in-person desk and no crypto wallet, only online orders
 *   - USDT and the USD voucher both price from bonbast, with our margin on top
 *   - voucher sells TO us at bonbast usd2 (user sell), voucher buys FROM us at usd1 + margin
 */
const db = require('../db');
const A = require('../lib/amount');
const settings = require('./settings');
const bonbast = require('./bonbast');

const DEFAULTS = {
  enabled: true,
  source: 'bonbast',
  usdt_margin: 1000,
  voucher_margin: 2000,
  cache_seconds: 60,
  max_usdt_margin: 1000,
  max_voucher_margin: 2000
};

const cache = { data: null, at: 0, error: null };

async function getSettings() {
  const raw = await settings.get('rates', {}).catch(function () { return {}; });
  return Object.assign({}, DEFAULTS, raw || {});
}

async function saveSettings(patch) {
  const cur = await getSettings();
  const num = function (v, fallback, max) {
    const n = Number(String(v == null ? '' : v).replace(/[^0-9.]/g, ''));
    if (!Number.isFinite(n) || n < 0) return fallback;
    if (max && n > max) return max;
    return Math.round(n);
  };
  const next = {
    enabled: patch.enabled === undefined ? cur.enabled : Boolean(patch.enabled),
    source: 'bonbast',
    usdt_margin: num(patch.usdt_margin, cur.usdt_margin, DEFAULTS.max_usdt_margin),
    voucher_margin: num(patch.voucher_margin, cur.voucher_margin, DEFAULTS.max_voucher_margin),
    cache_seconds: num(patch.cache_seconds, cur.cache_seconds, 3600) || 60,
    max_usdt_margin: DEFAULTS.max_usdt_margin,
    max_voucher_margin: DEFAULTS.max_voucher_margin
  };
  await settings.set('rates', next);
  cache.at = 0;
  return next;
}

/** Fresh bonbast quote (cached for `cache_seconds`). */
async function quote(force) {
  const cfg = await getSettings();
  if (!cfg.enabled) return { ok: false, error: 'rates disabled', cfg: cfg };
  if (!force && cache.data && Date.now() - cache.at < cfg.cache_seconds * 1000) {
    return { ok: true, cfg: cfg, data: cache.data, cached: true };
  }
  try {
    const data = await bonbast.fetchUsd({ timeoutMs: 12000 });
    cache.data = data;
    cache.at = Date.now();
    cache.error = null;
    return { ok: true, cfg: cfg, data: data, cached: false };
  } catch (err) {
    cache.error = err.message;
    if (cache.data) return { ok: true, cfg: cfg, data: cache.data, cached: true, stale: true, error: cache.error };
    return { ok: false, error: err.message, cfg: cfg };
  }
}

function withMargin(base, margin) {
  return A.add(A.parse(base), A.parse(margin));
}

/** Prices in IRT for the two USD products. */
async function prices(force) {
  const q = await quote(force);
  if (!q.ok) return { ok: false, error: q.error };
  const usdt = withMargin(q.data.userBuy, q.cfg.usdt_margin);
  const voucherBuy = withMargin(q.data.userBuy, q.cfg.voucher_margin);
  const voucherSell = A.parse(q.data.userSell);
  return {
    ok: true,
    usd: q.data,
    usdt: usdt,
    voucher_buy: voucherBuy,
    voucher_sell: voucherSell,
    stale: Boolean(q.stale),
    cached: Boolean(q.cached)
  };
}

/** Push the computed prices into the assets table (USDT rides every crypto price). */
async function applyAssetPrices(client) {
  const p = await prices(false);
  if (!p.ok) return { ok: false, error: p.error };
  const q = client || db;
  await q.query("UPDATE assets SET irt_price = $1 WHERE symbol = 'USDT'", [A.toDb(p.usdt)]);
  await q.query("UPDATE assets SET irt_price = $1, usd_price = 1 WHERE symbol = 'VUSD'", [A.toDb(p.voucher_buy)]);
  return { ok: true, prices: p };
}

module.exports = { DEFAULTS, getSettings, saveSettings, quote, prices, applyAssetPrices };