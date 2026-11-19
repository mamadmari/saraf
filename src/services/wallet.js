'use strict';

const db = require('../db');
const A = require('../lib/amount');

async function ensure(client, userId, assetId) {
  await client.query(
    `INSERT INTO balances (user_id, asset_id, available, locked) VALUES ($1, $2, 0, 0)
     ON CONFLICT (user_id, asset_id) DO NOTHING`,
    [userId, assetId]
  );
}

async function get(client, userId, assetId) {
  const { rows } = await client.query(
    'SELECT available, locked FROM balances WHERE user_id = $1 AND asset_id = $2 FOR UPDATE',
    [userId, assetId]
  );
  if (!rows[0]) return { available: 0n, locked: 0n };
  return { available: A.parse(rows[0].available), locked: A.parse(rows[0].locked) };
}

async function getRead(userId, assetId) {
  const row = await db.one(
    'SELECT available, locked FROM balances WHERE user_id = $1 AND asset_id = $2',
    [userId, assetId]
  );
  if (!row) return { available: 0n, locked: 0n };
  return { available: A.parse(row.available), locked: A.parse(row.locked) };
}

/**
 * Applies a delta to available/locked and returns the new available value.
 * Negative available is only allowed for the internal system account.
 */
async function move(client, userId, assetId, deltaAvailable, deltaLocked = 0n, options = {}) {
  await ensure(client, userId, assetId);
  const current = await get(client, userId, assetId);
  const nextAvailable = current.available + deltaAvailable;
  const nextLocked = current.locked + deltaLocked;
  if (!options.allowNegative && (nextAvailable < 0n || nextLocked < 0n)) {
    const err = new Error('موجودی کافی نیست');
    err.code = 'INSUFFICIENT_FUNDS';
    throw err;
  }
  await client.query(
    `UPDATE balances SET available = $3::numeric, locked = $4::numeric
     WHERE user_id = $1 AND asset_id = $2`,
    [userId, assetId, A.toDb(nextAvailable), A.toDb(nextLocked)]
  );
  return { available: nextAvailable, locked: nextLocked };
}

async function log(client, { userId, assetId, amount, balanceAfter, type, refType = null, refId = null, note = null }) {
  await client.query(
    `INSERT INTO ledger (user_id, asset_id, amount, balance_after, type, ref_type, ref_id, note)
     VALUES ($1, $2, $3::numeric, $4::numeric, $5, $6, $7, $8)`,
    [userId, assetId, A.toDb(amount), A.toDb(balanceAfter), type, refType, refId, note]
  );
}

/** credit available balance + ledger entry */
async function credit(client, { userId, assetId, amount, type, refType, refId, note, allowNegative = false }) {
  if (A.isZero(amount)) return null;
  const after = await move(client, userId, assetId, A.parse(amount), 0n, { allowNegative });
  await log(client, {
    userId, assetId, amount: A.parse(amount), balanceAfter: after.available, type, refType, refId, note
  });
  return after.available;
}

/** debit available balance + ledger entry */
async function debit(client, { userId, assetId, amount, type, refType, refId, note, allowNegative = false }) {
  if (A.isZero(amount)) return null;
  const after = await move(client, userId, assetId, -A.parse(amount), 0n, { allowNegative });
  await log(client, {
    userId, assetId, amount: -A.parse(amount), balanceAfter: after.available, type, refType, refId, note
  });
  return after.available;
}

async function lock(client, { userId, assetId, amount }) {
  const value = A.parse(amount);
  const after = await move(client, userId, assetId, -value, value);
  await log(client, {
    userId, assetId, amount: -value, balanceAfter: after.available, type: 'lock', note: 'قفل سفارش'
  });
  return after;
}

async function unlock(client, { userId, assetId, amount }) {
  const value = A.parse(amount);
  if (A.isZero(value)) return;
  const after = await move(client, userId, assetId, value, -value);
  await log(client, {
    userId, assetId, amount: value, balanceAfter: after.available, type: 'unlock', note: 'آزادسازی سفارش'
  });
}

/** spend from locked funds (used when an order settles) */
async function settleLocked(client, { userId, assetId, amount }) {
  const value = A.parse(amount);
  if (A.isZero(value)) return;
  await move(client, userId, assetId, 0n, -value);
}

async function list(userId) {
  return db.many(
    `SELECT a.id, a.symbol, a.name_fa, a.kind, a.decimals, a.irt_price, b.available, b.locked
     FROM assets a
     LEFT JOIN balances b ON b.asset_id = a.id AND b.user_id = $1
     WHERE a.enabled = TRUE
     ORDER BY a.sort, a.id`,
    [userId]
  );
}

async function history(userId, limit = 50) {
  return db.many(
    `SELECT l.*, a.symbol, a.decimals, a.name_fa
     FROM ledger l JOIN assets a ON a.id = l.asset_id
     WHERE l.user_id = $1 ORDER BY l.id DESC LIMIT $2`,
    [userId, limit]
  );
}

async function portfolio(userId) {
  const rows = await list(userId);
  let total = 0n;
  for (const row of rows) {
    const available = A.parse(row.available || 0);
    const locked = A.parse(row.locked || 0);
    const price = A.parse(row.irt_price || 0);
    total += A.mul(A.add(available, locked), price);
  }
  return { rows, total };
}


/** تومان قابل برداشت = مجموع دریافتی از فروش لحظه‌ای منهای برداشت‌های انجام‌شده */
async function salesWithdrawable(userId, assetId) {
  // مبلغ قابل برداشت = درآمدهای واجد شرایط (فروش/افزایش قابل برداشت) منهای برداشت‌های ثبت‌شده
  const row = await db.one(
    `SELECT
       COALESCE((SELECT SUM(amount) FROM ledger
          WHERE user_id = $1 AND asset_id = $2 AND ref_type IN ('instant', 'income')), 0) AS earned,
       COALESCE((SELECT SUM(amount) FROM withdrawals
          WHERE user_id = $1 AND asset_id = $2
            AND status IN ('pending', 'approved', 'processing', 'done')), 0) AS used`,
    [userId, assetId]
  );
  const left = A.sub(A.parse(row ? row.earned : 0), A.parse(row ? row.used : 0));
  return left > 0n ? left : 0n;
}


/** سقف قابل برداشت پیش از یک درخواست مشخص (درخواست خودش را مستثنی می‌کند) */
async function withdrawableBefore(userId, assetId, excludeWithdrawalId) {
  const row = await db.one(
    `SELECT
       COALESCE((SELECT SUM(amount) FROM ledger
          WHERE user_id = $1 AND asset_id = $2 AND ref_type IN ('instant', 'income')), 0) AS earned,
       COALESCE((SELECT SUM(amount) FROM withdrawals
          WHERE user_id = $1 AND asset_id = $2
            AND status IN ('pending', 'approved', 'processing', 'done')
            AND ($3::bigint IS NULL OR id <> $3::bigint)), 0) AS used`,
    [userId, assetId, excludeWithdrawalId || null]
  );
  const left = A.sub(A.parse(row ? row.earned : 0), A.parse(row ? row.used : 0));
  return left > 0n ? left : 0n;
}

module.exports = {
  ensure, get, getRead, move, log, credit, debit, lock, unlock, settleLocked, list, history, portfolio, salesWithdrawable, withdrawableBefore
};