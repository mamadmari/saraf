'use strict';

/**
 * Payout-delay compensation for IRT withdrawals.
 * Tiers (delay between request time and payout):
 *   >0..1h  -> 1%   1..2h -> 3%   2..3h -> 5%   >3h -> 8%
 *   plus 8% of the withdrawal amount for every full 24h of delay.
 * Rows stay `pending` until a manager approves them (compensation.approve).
 */
const db = require('../db');
const A = require('../lib/amount');
const wallet = require('./wallet');
const notify = require('./notify');

function tierPercent(hours) {
  if (!(hours > 0)) return 0;
  if (hours <= 1) return 1;
  if (hours <= 2) return 3;
  if (hours <= 3) return 5;
  return 8;
}

async function compute(withdrawalId, client) {
  const q = client || db;
  const w = await q.one('SELECT id, user_id, amount, status, stage, created_at, paid_at FROM withdrawals WHERE id = $1', [withdrawalId]);
  if (!w || w.stage !== 'paid' || !w.paid_at) return null;
  const hours = (new Date(w.paid_at).getTime() - new Date(w.created_at).getTime()) / 3600000;
  const pct = tierPercent(hours);
  const days = Math.floor(hours / 24);
  if (pct <= 0) return null;
  const totalPct = pct + days * 8;
  const amount = A.div(A.mul(A.parse(w.amount), A.parse(String(totalPct))), A.parse('100'));
  const row = await q.one(
    `INSERT INTO withdrawal_compensations (withdrawal_id, user_id, hours_late, tier_percent, daily_percent, days, amount, status)
     VALUES ($1,$2,$3,$4,$5,$6,$7,'pending')
     ON CONFLICT (withdrawal_id) DO UPDATE
       SET hours_late = EXCLUDED.hours_late, tier_percent = EXCLUDED.tier_percent,
           daily_percent = EXCLUDED.daily_percent, days = EXCLUDED.days, amount = EXCLUDED.amount,
           computed_at = NOW()
       WHERE withdrawal_compensations.status = 'pending'
     RETURNING *`,
    [w.id, w.user_id, hours.toFixed(2), pct, days * 8, days, A.toDb(amount)]
  ).catch(function () { return null; });
  if (row) {
    await notify.notifyPermission(
      'compensation.approve',
      'خسارت تاخیر پرداخت برداشت',
      `برداشت #${w.id}: ${hours.toFixed(1)} ساعت تاخیر، ${totalPct}% خسارت در انتظار تایید مدیر است.`,
      'warning',
      '/admin/finance/compensation'
    ).catch(function () {});
  }
  return row;
}

async function refreshPending() {
  const rows = await db.many(
    `SELECT id FROM withdrawals
      WHERE stage = 'paid' AND paid_at IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM withdrawal_compensations c WHERE c.withdrawal_id = withdrawals.id)
      ORDER BY id DESC LIMIT 50`
  ).catch(function () { return []; });
  for (const row of rows) await compute(row.id).catch(function () {});
  return rows.length;
}

async function approve(id, adminId, note) {
  return db.tx(async function (client) {
    const rowRes = await client.query("SELECT * FROM withdrawal_compensations WHERE id = $1 AND status = 'pending' FOR UPDATE", [id]);
    const row = rowRes.rows[0];
    if (!row) return { ok: false, error: 'ردیف خسارت در انتظار یافت نشد.' };
    const assetRes = await client.query("SELECT id FROM assets WHERE symbol = 'IRT'");
    const asset = assetRes.rows[0];
    const amount = A.parse(row.amount);
    await wallet.credit(client, {
      userId: Number(row.user_id), assetId: asset.id, amount,
      type: 'withdraw_compensation', refType: 'withdrawal_compensation', refId: row.id,
      note: 'خسارت تاخیر پرداخت برداشت #' + row.withdrawal_id
    });
    await client.query(
      "UPDATE withdrawal_compensations SET status = 'approved', approved_by = $2, approved_at = NOW(), note = $3 WHERE id = $1",
      [id, adminId, note || null]
    );
    await notify.create(Number(row.user_id), 'جبران خسارت تاخیر', 'مبلغ خسارت تاخیر پرداخت به کیف پول شما اضافه شد.', 'success').catch(function () {});
    return { ok: true, amount: A.toDb(amount) };
  });
}

async function reject(id, adminId, note) {
  const row = await db.one(
    "UPDATE withdrawal_compensations SET status = 'rejected', approved_by = $2, approved_at = NOW(), note = $3 WHERE id = $1 AND status = 'pending' RETURNING id",
    [id, adminId, note || null]
  );
  return { ok: Boolean(row) };
}

module.exports = { tierPercent, compute, refreshPending, approve, reject };