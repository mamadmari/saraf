'use strict';

const db = require('../db');
const settings = require('./settings');
const A = require('../lib/amount');
const telegram = require('./telegram');

/**
 * Open-banking connector.
 * Providers differ in auth, but all of them can expose "account transactions".
 * We keep provider settings per bank account so any gateway (Bankino, Finnotech,
 * Sadad, ...) can be plugged in without touching the rest of the platform.
 */

async function accounts() {
  return db.many('SELECT * FROM bank_accounts ORDER BY id DESC');
}

async function addAccount(data) {
  return db.one(
    `INSERT INTO bank_accounts (title, bank_name, iban, provider, base_url, client_id, client_secret, enabled)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [data.title, data.bank_name, data.iban, data.provider, data.base_url, data.client_id, data.client_secret, Boolean(data.enabled)]
  );
}

async function toggleAccount(id, enabled) {
  await db.query('UPDATE bank_accounts SET enabled = $2 WHERE id = $1', [id, Boolean(enabled)]);
}

/** Fetches transactions from the provider and stores the new ones. */
async function syncAccount(account, fromDays = 7) {
  if (!account.enabled) return { ok: false, error: 'حساب بانکی غیرفعال است' };
  if (!account.base_url || !account.client_id || !account.client_secret) {
    return { ok: false, error: 'تنظیمات اتصال بانکداری باز ناقص است' };
  }
  const to = new Date();
  const from = new Date(Date.now() - fromDays * 86400000);
  const url = `${account.base_url.replace(/\/$/, '')}/transactions?iban=${encodeURIComponent(account.iban || '')}` +
    `&from=${from.toISOString()}&to=${to.toISOString()}`;

  let payload;
  try {
    const res = await fetch(url, {
      headers: {
        Authorization: `Bearer ${account.client_secret}`,
        'X-Client-Id': account.client_id,
        Accept: 'application/json'
      }
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    payload = await res.json();
  } catch (err) {
    await db.query('UPDATE bank_accounts SET last_sync_at = NOW() WHERE id = $1', [account.id]);
    return { ok: false, error: 'اتصال به سرویس بانکداری باز برقرار نشد: ' + err.message };
  }

  const list = Array.isArray(payload) ? payload : (payload.transactions || payload.data || []);
  let inserted = 0;
  for (const item of list) {
    const amount = A.parse(item.amount ?? item.value ?? 0);
    if (amount <= 0n) continue;
    const ref = String(item.ref || item.reference || item.traceNumber || item.id || '');
    const exists = ref
      ? await db.one('SELECT id FROM bank_transactions WHERE ref = $1 AND bank_account_id = $2', [ref, account.id])
      : null;
    if (exists) continue;
    await db.query(
      `INSERT INTO bank_transactions (bank_account_id, tx_date, amount, direction, ref, description)
       VALUES ($1, $2, $3::numeric, $4, $5, $6)`,
      [account.id, item.date || item.transactionDate || new Date(), A.toDb(amount),
        (item.direction === 'out' || Number(item.amount) < 0) ? 'out' : 'in', ref, item.description || item.title || null]
    );
    inserted += 1;
  }
  await db.query('UPDATE bank_accounts SET last_sync_at = NOW() WHERE id = $1', [account.id]);

  const matched = await reconcile(account.id);
  if (inserted) {
    await telegram.notify('bank_sync', `همگام‌سازی ${account.title}: ${inserted} تراکنش جدید، ${matched} تطبیق خودکار`);
  }
  return { ok: true, inserted, matched };
}

/** Matches incoming bank transactions with pending IRT deposits of the same amount. */
async function reconcile(accountId) {
  const rows = await db.many(
    `SELECT * FROM bank_transactions WHERE bank_account_id = $1 AND status = 'unmatched' AND direction = 'in'
     ORDER BY tx_date ASC LIMIT 200`,
    [accountId]
  );
  let matched = 0;
  for (const tx of rows) {
    const dep = await db.one(
      `SELECT d.id FROM deposits d JOIN assets a ON a.id = d.asset_id
       WHERE d.status = 'pending' AND d.method = 'card' AND a.symbol = 'IRT'
         AND d.amount = $1::numeric AND d.created_at BETWEEN $2::timestamptz - INTERVAL '2 days' AND $2::timestamptz + INTERVAL '2 days'
       ORDER BY ABS(EXTRACT(EPOCH FROM (d.created_at - $2::timestamptz))) LIMIT 1`,
      [tx.amount, tx.tx_date]
    );
    if (dep) {
      await db.query("UPDATE bank_transactions SET status = 'matched', deposit_id = $2 WHERE id = $1", [tx.id, dep.id]);
      await db.query('UPDATE deposits SET bank_tx_id = $2 WHERE id = $1', [dep.id, tx.id]);
      matched += 1;
    }
  }
  return matched;
}

async function syncAll() {
  const list = await accounts();
  const results = [];
  for (const acc of list) {
    if (!acc.enabled) continue;
    results.push({ account: acc.title, ...(await syncAccount(acc)) });
  }
  return results;
}

async function settingsView() {
  return settings.get('openbanking', { provider: '', note: '' });
}

module.exports = { accounts, addAccount, toggleAccount, syncAccount, syncAll, reconcile, settingsView };