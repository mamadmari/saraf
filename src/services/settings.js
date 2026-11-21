'use strict';

const db = require('../db');

const DEFAULTS = {
  features: { desk: false, crypto_wallet: false, auto_orders: true },
  rates: { enabled: true, source: 'bonbast', usdt_margin: 1000, voucher_margin: 2000, cache_seconds: 60 },
  site: {
    name: 'صرافی صراف',
    tagline: 'خرید و فروش امن رمزارز',
    support_phone: '021-00000000',
    support_email: 'support@saraf.example',
    address: 'تهران',
    instagram: '',
    telegram: '',
    twitter: '',
    footer_note: 'تمامی حقوق محفوظ است.'
  },
  trade: {
    min_order_toman: 50000,
    instant_spread: 0.004,
    mm_depth_usdt: 50000,
    taker_fee: 0.003,
    maker_fee: 0.0025,
    max_open_orders: 50
  },
  limits: {
    level0_daily_withdraw_irt: 0,
    level1_daily_withdraw_irt: 50000000,
    level2_daily_withdraw_irt: 500000000,
    level0_daily_trade_irt: 20000000,
    level1_daily_trade_irt: 200000000,
    level2_daily_trade_irt: 1000000000
  },
  security: {
    login_max_attempts: 8,
    login_window_minutes: 15,
    require_2fa_admin: false,
    withdrawal_2fa: true
  },
  payments: {
    card_number: '',
    card_owner: '',
    iban: '',
    gateway_enabled: false,
    gateway_name: 'زرین‌پال',
    gateway_merchant_id: ''
  },
  referral: {
    enabled: true,
    commission_percent: 20
  },
  maintenance: {
    enabled: false,
    message: 'سایت در حال به‌روزرسانی است. لطفاً چند دقیقه بعد مراجعه کنید.'
  },
  telegram: {
    enabled: false,
    token: '',
    chat_ids: '',
    events: {
      new_user: true,
      new_deposit: true,
      new_withdrawal: true,
      new_kyc: true,
      new_ticket: true,
      large_trade: true,
      login_failed: false,
      bank_sync: true
    }
  },
  openbanking: {
    provider: '',
    note: ''
  },
  pricing: {
    auto_refresh: true,
    refresh_seconds: 20,
    max_change_percent: 15
  }
};

let cache = null;
let cacheAt = 0;
const TTL = 5000;

function merge(base, extra) {
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) return extra === undefined ? base : extra;
  const out = Array.isArray(base) ? [...base] : { ...(base || {}) };
  for (const [key, value] of Object.entries(extra)) {
    out[key] = merge(out[key], value);
  }
  return out;
}

async function all(force = false) {
  if (!force && cache && Date.now() - cacheAt < TTL) return cache;
  const rows = await db.many('SELECT key, value FROM settings');
  const stored = {};
  for (const row of rows) stored[row.key] = row.value;
  cache = merge(DEFAULTS, stored);
  cache.__stored = stored;
  cacheAt = Date.now();
  return cache;
}

async function get(key, fallback = null) {
  const data = await all();
  const parts = key.split('.');
  let cur = data;
  for (const part of parts) {
    if (cur === null || cur === undefined) return fallback;
    cur = cur[part];
  }
  return cur === undefined ? fallback : cur;
}

async function set(key, value) {
  await db.query(
    `INSERT INTO settings (key, value, updated_at) VALUES ($1, $2::jsonb, NOW())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [key, JSON.stringify(value)]
  );
  cache = null;
  cacheAt = 0;
}

async function patch(key, partial) {
  const current = await get(key, {});
  const next = merge(current, partial);
  await set(key, next);
  return next;
}

module.exports = { DEFAULTS, all, get, set, patch };