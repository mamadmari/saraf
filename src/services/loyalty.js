'use strict';

/**
 * Loyalty club.
 * Monthly purchase volume (paid IRT deposits + completed desk buys) maps to a reward:
 *   < 500,000,000 IRT -> 2%   |   500m..1,000m -> 3%   |   > 1,000m -> 4%
 * The reward is kept in a separate loyalty wallet and issued as a USD voucher code on
 * the first day of the next month (an admin approves the computed period).
 */
const db = require('../db');
const A = require('../lib/amount');
const notify = require('./notify');
const security = require('../lib/security');
const vouchers = require('./vouchers');

const VOUCHER_PREFIX = 'USDT';

async function getSettings() {
  return db.one('SELECT * FROM loyalty_settings WHERE id = 1');
}

async function saveSettings(patch) {
  const st = await getSettings();
  const num = function (v, fallback) {
    const s = String(v == null ? '' : v).replace(/[^0-9.]/g, '');
    return s ? A.toDb(A.parse(s)) : fallback;
  };
  await db.query(
    `UPDATE loyalty_settings SET enabled = $2, tier1_max = $3, tier1_percent = $4, tier2_max = $5,
       tier2_percent = $6, tier3_percent = $7, min_volume = $8, updated_at = NOW() WHERE id = 1`,
    [1,
      patch.enabled !== undefined ? Boolean(patch.enabled) : st.enabled,
      num(patch.tier1_max, st.tier1_max), num(patch.tier1_percent, st.tier1_percent),
      num(patch.tier2_max, st.tier2_max), num(patch.tier2_percent, st.tier2_percent),
      num(patch.tier3_percent, st.tier3_percent), num(patch.min_volume, st.min_volume)]
  );
  return getSettings();
}

function percentFor(volume, st) {
  const v = A.parse(volume);
  if (A.lt(v, A.parse(st.min_volume))) return 0;
  if (A.lte(v, A.parse(st.tier1_max))) return Number(st.tier1_percent);
  if (A.lte(v, A.parse(st.tier2_max))) return Number(st.tier2_percent);
  return Number(st.tier3_percent);
}

function monthRange(period) {
  const parts = String(period || '').split('-');
  const y = Number(parts[0]);
  const m = Number(parts[1]);
  if (!y || !m || m < 1 || m > 12) throw new Error('period must be YYYY-MM');
  return {
    start: new Date(Date.UTC(y, m - 1, 1)),
    end: new Date(Date.UTC(y, m, 1)),
    period: parts[0] + '-' + String(m).padStart(2, '0')
  };
}

const VOLUME_SQL = `
  SELECT u.id AS user_id,
    COALESCE((SELECT SUM(d.amount) FROM deposits d
               WHERE d.user_id = u.id AND d.status = 'paid'
                 AND d.asset_id = (SELECT id FROM assets WHERE symbol = 'IRT')
                 AND d.created_at >= $1 AND d.created_at < $2), 0)
    + COALESCE((SELECT SUM(o.total) FROM desk_orders o
               WHERE o.user_id = u.id AND o.status = 'done' AND o.side IN ('buy','sell_to_user')
                 AND o.created_at >= $1 AND o.created_at < $2), 0) AS volume
  FROM users u WHERE u.role = 'user'`;

async function compute(periodInput, actorId) {
  const range = monthRange(periodInput);
  const st = await getSettings();
  const rows = await db.many(VOLUME_SQL + ' ORDER BY u.id', [range.start.toISOString(), range.end.toISOString()]);
  let totalVolume = 0n;
  let totalAmount = 0n;
  const credits = [];
  for (const row of rows) {
    const volume = A.parse(row.volume);
    if (A.isZero(volume)) continue;
    const pct = percentFor(volume, st);
    if (pct <= 0) continue;
    const amount = A.div(A.mul(volume, A.parse(String(pct))), A.parse('100'));
    totalVolume += volume;
    totalAmount += amount;
    credits.push({ userId: Number(row.user_id), volume: A.toDb(volume), pct, amount: A.toDb(amount) });
  }
  return db.tx(async function (client) {
    const periodRes = await client.query(
      `INSERT INTO loyalty_periods (period, month_start, month_end, volume, percent, amount, status, computed_at)
       VALUES ($1,$2,$3,$4,$5,$6,'draft',NOW())
       ON CONFLICT (period) DO UPDATE SET volume = EXCLUDED.volume, percent = EXCLUDED.percent,
         amount = EXCLUDED.amount, computed_at = NOW()
       WHERE loyalty_periods.status = 'draft'
       RETURNING *`,
      [range.period, range.start.toISOString().slice(0, 10), range.end.toISOString().slice(0, 10),
        A.toDb(totalVolume), st.tier2_percent, A.toDb(totalAmount)]
    );
    const period = periodRes.rows[0];
    if (!period) return { ok: false, error: 'این دوره قبلاً تایید یا پرداخت شده است.' };
    await client.query("DELETE FROM loyalty_credits WHERE period_id = $1 AND status = 'pending'", [period.id]);
    for (const c of credits) {
      await client.query(
        `INSERT INTO loyalty_credits (user_id, period_id, volume, percent, amount, status)
         VALUES ($1,$2,$3,$4,$5,'pending')`,
        [c.userId, period.id, c.volume, c.pct, c.amount]
      );
    }
    return { ok: true, period, users: credits.length, totalAmount: A.toDb(totalAmount) };
  });
}


function voucherCode(period) {
  const random = security.randomToken(4).replace(/[^A-Za-z0-9]/g, '').slice(0, 6).toUpperCase();
  return VOUCHER_PREFIX + '-' + String(period).replace('-', '') + '-' + random;
}

async function approve(periodId, actorId) {
  const usdt = await db.one("SELECT irt_price FROM assets WHERE symbol = 'USDT'").catch(function () { return null; });
  return db.tx(async function (client) {
    const periodRes = await client.query("SELECT * FROM loyalty_periods WHERE id = $1 AND status = 'draft' FOR UPDATE", [periodId]);
    if (!period) return { ok: false, error: 'دوره در وضعیت قابل تایید نیست.' };
    const creditsRes = await client.query("SELECT * FROM loyalty_credits WHERE period_id = $1 AND status = 'pending'", [periodId]);
    const credits = creditsRes.rows;
    let issued = 0;
    for (const c of credits) {
      // issue a real 16-digit voucher code inside the same transaction
      let code = '';
      for (let attempt = 0; attempt < 6 && !code; attempt += 1) {
        const candidate = vouchers.generateCode();
        const inserted = await client.query(
          "INSERT INTO voucher_codes (code, value_usd, status, owner_id, source, batch_id) VALUES ($1,$2,'active',$3,'loyalty',$4) ON CONFLICT (code) DO NOTHING RETURNING code",
          [candidate, '1', c.user_id, 'LOY-' + period.period]
        ).catch(function () { return { rows: [] }; });
        if (inserted.rows[0]) code = inserted.rows[0].code;
      }
      if (!code) code = 'LOY-' + period.period + '-' + c.id;
      const usd = usdt && A.parse(usdt.irt_price) > 0n
        ? A.div(A.mul(A.parse(c.amount), A.parse('1000')), A.parse(usdt.irt_price))
        : 0n;
      await client.query(
        "UPDATE loyalty_credits SET status = 'issued', voucher_code = $2, usd_value = $3, issued_at = NOW() WHERE id = $1",
        [c.id, code, A.toDb(usd)]
      );
      await client.query(
        `INSERT INTO loyalty_accounts (user_id, balance, lifetime, updated_at) VALUES ($1,$2,$2,NOW())
         ON CONFLICT (user_id) DO UPDATE SET balance = loyalty_accounts.balance + EXCLUDED.balance,
           lifetime = loyalty_accounts.lifetime + EXCLUDED.lifetime, updated_at = NOW()`,
        [c.user_id, c.amount]
      );
      await notify.create(
        Number(c.user_id),
        'پاداش باشگاه وفاداری',
        'کد ووچر ماهانه شما صادر شد و در کیف پول باشگاه قابل مشاهده است: ' + code,
        'success'
      ).catch(function () {});
      issued += 1;
    }
    await client.query("UPDATE loyalty_periods SET status = 'paid', approved_by = $2, approved_at = NOW() WHERE id = $1", [periodId, actorId]);
    return { ok: true, issued };
  });
}

async function account(userId) {
  const acc = await db.one('SELECT * FROM loyalty_accounts WHERE user_id = $1', [userId]).catch(function () { return null; });
  const credits = await db.many(
    "SELECT id, amount, usd_value, voucher_code, status, issued_at FROM loyalty_credits WHERE user_id = $1 ORDER BY id DESC LIMIT 6",
    [userId]
  ).catch(function () { return []; });
  return { account: acc, credits };
}

module.exports = { getSettings, saveSettings, percentFor, compute, approve, account, monthRange };
