'use strict';

/**
 * بخش «حسابداری» پنل مدیریت
 * جریان: برداشت کاربر -> تایید اپراتور اول (صفحه برداشت‌ها) -> تایید اپراتور دوم ->
 *         صف پرداخت واحد مالی -> پرداخت از حساب بانکی متصل -> ثبت صورت حساب و سند.
 * هر مرحله در جدول withdrawal_reviews ثبت می‌شود تا قابل ردیابی باشد.
 */

const express = require('express');
const A = require('../lib/amount');
const db = require('../db');
const auth = require('../middleware/auth');
const wallet = require('../services/wallet');
const accounting = require('../services/accounting');
const notify = require('../services/notify');
const telegram = require('../services/telegram');
const perms = require('../lib/permissions');
const compensation = require('../services/compensation');

const router = express.Router();
router.use(auth.loadSession('admin'));
router.use(auth.adminAccess);

const PAGE_SIZE = 25;

function requirePerm(permission) {
  return (req, res, next) => {
    if (!perms.can(req.user, permission)) {
      res.locals.setFlash('error', 'شما دسترسی لازم برای این عملیات را ندارید.');
      return res.redirect(req.get('referer') || '/admin/finance');
    }
    next();
  };
}

async function audit(req, action, targetType = null, targetId = null, meta = null) {
  await db.query(
    `INSERT INTO audit_log (actor_id, actor_role, action, target_type, target_id, meta, ip)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [req.user.id, req.user.role, action, targetType, targetId === null ? null : String(targetId),
      meta ? JSON.stringify(meta) : null, req.ip]
  );
}

function flash(res, type, text) { res.locals.setFlash(type, text); }

function paging(req) {
  const p = Math.max(1, Number(req.query.page) || 1);
  return { page: p, offset: (p - 1) * PAGE_SIZE, limit: PAGE_SIZE };
}

/** فیلترهای مشترک صف برداشت‌ها */
function queueWhere(req, params) {
  const where = [];
  const q = String(req.query.q || '').trim();
  if (q) {
    params.push('%' + q + '%');
    const i = params.length;
    where.push(`(w.id::text ILIKE $${i} OR u.phone ILIKE $${i} OR u.full_name ILIKE $${i}
       OR u.national_id ILIKE $${i} OR w.iban ILIKE $${i} OR w.card_number ILIKE $${i}
       OR w.payment_ref ILIKE $${i})`);
  }
  const from = String(req.query.from || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(from)) { params.push(from); where.push(`w.created_at >= $${params.length}::date`); }
  const to = String(req.query.to || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(to)) { params.push(to); where.push(`w.created_at < ($${params.length}::date + interval '1 day')`); }
  return where.length ? ' AND ' + where.join(' AND ') : '';
}

const SELECT_ROW = `SELECT w.*, a.symbol, a.decimals, u.phone, u.full_name, u.national_id, u.level,
  u.group_id, g.name AS group_name,
  fa.full_name AS first_admin_name, sa.full_name AS second_admin_name, pb.full_name AS paid_by_name,
  ba.title AS company_bank_title, ba.iban AS company_bank_iban
  FROM withdrawals w
  JOIN assets a ON a.id = w.asset_id
  JOIN users u ON u.id = w.user_id
  LEFT JOIN user_groups g ON g.id = u.group_id
  LEFT JOIN users fa ON fa.id = w.first_admin_id
  LEFT JOIN users sa ON sa.id = w.second_admin_id
  LEFT JOIN users pb ON pb.id = w.paid_by
  LEFT JOIN bank_accounts ba ON ba.id = w.company_bank_account_id`;

// ------------------------------------------------------------ داشبورد
router.get('/', async (req, res, next) => {
  try {
    const [totals, accounts, queueRows, payableRows, lastPaid, reviews] = await Promise.all([
      db.one(`SELECT
        (SELECT COUNT(*)::int FROM withdrawals WHERE status = 'approved' AND stage = 'op2') AS review2,
        (SELECT COALESCE(SUM(amount),0) FROM withdrawals WHERE status = 'approved' AND stage = 'op2' AND asset_id = (SELECT id FROM assets WHERE symbol = 'IRT')) AS review2_sum,
        (SELECT COUNT(*)::int FROM withdrawals WHERE stage = 'payable') AS payable,
        (SELECT COALESCE(SUM(amount),0) FROM withdrawals WHERE stage = 'payable' AND asset_id = (SELECT id FROM assets WHERE symbol = 'IRT')) AS payable_sum,
        (SELECT COUNT(*)::int FROM withdrawals WHERE stage = 'paid' AND paid_at >= CURRENT_DATE) AS paid_today,
        (SELECT COALESCE(SUM(amount),0) FROM withdrawals WHERE stage = 'paid' AND paid_at >= CURRENT_DATE AND asset_id = (SELECT id FROM assets WHERE symbol = 'IRT')) AS paid_today_sum,
        (SELECT COUNT(*)::int FROM withdrawals WHERE stage = 'paid') AS paid_all,
        (SELECT COALESCE(SUM(amount),0) FROM withdrawals WHERE stage = 'paid' AND asset_id = (SELECT id FROM assets WHERE symbol = 'IRT')) AS paid_all_sum`),
      db.many('SELECT * FROM bank_accounts WHERE enabled = TRUE ORDER BY id'),
      db.many(SELECT_ROW + " WHERE w.status = 'approved' AND w.stage = 'op2' ORDER BY w.created_at ASC LIMIT 8"),
      db.many(SELECT_ROW + " WHERE w.stage = 'payable' ORDER BY w.created_at ASC LIMIT 8"),
      db.many(SELECT_ROW + " WHERE w.stage = 'paid' ORDER BY w.paid_at DESC NULLS LAST LIMIT 8"),
      db.many(`SELECT r.*, u.full_name AS admin_name FROM withdrawal_reviews r
               LEFT JOIN users u ON u.id = r.admin_id ORDER BY r.id DESC LIMIT 10`)
    ]);
    res.render('admin/finance/dashboard', {
      layout: 'admin', title: 'حسابداری و پرداخت', active: 'finance',
      totals: {
        review2: totals.review2,
        review2Sum: A.parse(totals.review2_sum),
        payable: totals.payable,
        payableSum: A.parse(totals.payable_sum),
        paidToday: totals.paid_today,
        paidTodaySum: A.parse(totals.paid_today_sum),
        paidAll: totals.paid_all,
        paidAllSum: A.parse(totals.paid_all_sum)
      },
      accounts, queueRows, payableRows, lastPaid, reviews
    });
  } catch (err) { next(err); }
});
// ------------------------------------------------------------ صف بررسی
router.get('/queue', async (req, res, next) => {
  try {
    const stage = ['op2', 'payable', 'all'].includes(req.query.stage) ? String(req.query.stage) : 'op2';
    const params = [];
    let where = " WHERE w.stage IN ('op2','payable')";
    if (stage === 'op2') where = " WHERE w.status = 'approved' AND w.stage = 'op2'";
    if (stage === 'payable') where = " WHERE w.stage = 'payable'";
    const rows = await db.many(SELECT_ROW + where + queueWhere(req, params) + ' ORDER BY w.created_at ASC LIMIT 300', params);
    res.render('admin/finance/queue', {
      layout: 'admin', title: 'صف برداشت‌ها', active: 'finance-queue', rows, stage,
      filters: { q: String(req.query.q || ''), from: String(req.query.from || ''), to: String(req.query.to || '') }
    });
  } catch (err) { next(err); }
});

// ------------------------------------------------------------ جزئیات درخواست
router.get('/withdrawals/:id', async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const row = await db.one(SELECT_ROW + ' WHERE w.id = $1', [id]);
    if (!row) {
      flash(res, 'error', 'درخواست برداشت پیدا نشد.');
      return res.redirect('/admin/finance/queue');
    }
    const [reviews, accounts, user] = await Promise.all([
      db.many(`SELECT r.*, u.full_name AS admin_name FROM withdrawal_reviews r
               LEFT JOIN users u ON u.id = r.admin_id WHERE r.withdrawal_id = $1 ORDER BY r.id ASC`, [id]),
      db.many('SELECT * FROM bank_accounts WHERE enabled = TRUE ORDER BY id'),
      db.one(`SELECT id, phone, full_name, national_id, level, kyc_status, kyc_stage, status, created_at,
                     last_login_at, group_id FROM users WHERE id = $1`, [row.user_id]).catch(function () { return null; })
    ]);
    res.render('admin/finance/detail', {
      layout: 'admin', title: 'درخواست برداشت #' + id, active: 'finance-queue', row, reviews, accounts, user
    });
  } catch (err) { next(err); }
});

// ------------------------------------------------------------ تایید دوم
router.post('/withdrawals/:id/approve2', requirePerm('finance_review2'), async (req, res, next) => {
  const id = Number(req.params.id);
  try {
    const back = '/admin/finance/withdrawals/' + id;
    const note = String(req.body.note || '').trim() || null;
    const w = await db.one('SELECT w.*, a.symbol FROM withdrawals w JOIN assets a ON a.id = w.asset_id WHERE w.id = $1', [id]);
    if (!w) { flash(res, 'error', 'درخواست پیدا نشد.'); return res.redirect('/admin/finance/queue'); }
    if (!(w.status === 'approved' && w.stage === 'op2')) {
      flash(res, 'error', 'این درخواست در صف تایید دوم نیست.');
      return res.redirect(back);
    }
    if (w.first_admin_id && Number(w.first_admin_id) === Number(req.user.id)) {
      flash(res, 'error', 'تایید دوم باید توسط اپراتور دیگری انجام شود.');
      return res.redirect(back);
    }
    if (w.symbol === 'IRT') {
      const allowed = await wallet.withdrawableBefore(w.user_id, w.asset_id, w.id);
      if (A.add(A.parse(w.amount), A.parse(w.fee || 0)) > allowed) {
        flash(res, 'error', 'مبلغ برداشت از سقف قابل برداشت کاربر بیشتر است؛ درخواست را رد کنید.');
        return res.redirect(back);
      }
    }
    await db.tx(async (client) => {
      await client.query(
        `UPDATE withdrawals SET stage = 'payable', status = 'approved', second_admin_id = $2,
                second_approved_at = NOW(), admin_note = COALESCE($3, admin_note) WHERE id = $1`,
        [id, req.user.id, note]
      );
      await client.query(
        `INSERT INTO withdrawal_reviews (withdrawal_id, stage, action, admin_id, note) VALUES ($1, 'op2', 'approve', $2, $3)`,
        [id, req.user.id, note]
      );
    });
    await notify.create(w.user_id, 'برداشت تایید نهایی شد', 'درخواست برداشت شما توسط اپراتور دوم تایید شد و در صف پرداخت واحد مالی قرار گرفت.', 'success');
    await notify.notifyPermission('withdrawals.pay', 'برداشت آماده پرداخت', `برداشت #${id} تایید دوم شد و در صف پرداخت است.`, 'warning', '/admin/finance/queue?stage=payable');
    await audit(req, 'withdrawal_approve2', 'withdrawal', id, { note });
    flash(res, 'success', 'تایید دوم ثبت شد و درخواست به صف پرداخت رفت.');
    return res.redirect(back);
  } catch (err) { next(err); }
});

// ------------------------------------------------------------ رد (اپراتور دوم یا مالی)
router.post('/withdrawals/:id/reject', async (req, res, next) => {
  const id = Number(req.params.id);
  try {
    const back = '/admin/finance/withdrawals/' + id;
    const note = String(req.body.note || '').trim();
    if (!note) { flash(res, 'error', 'دلیل رد را بنویسید.'); return res.redirect(back); }
    const w = await db.one('SELECT w.*, a.symbol FROM withdrawals w JOIN assets a ON a.id = w.asset_id WHERE w.id = $1', [id]);
    if (!w) { flash(res, 'error', 'درخواست پیدا نشد.'); return res.redirect('/admin/finance/queue'); }
    const stage = String(w.stage || 'op1');
    const allowed = (stage === 'op2' && perms.can(req.user, 'finance_review2')) || (stage === 'payable' && perms.can(req.user, 'finance_pay'));
    if (!allowed) { flash(res, 'error', 'شما دسترسی رد کردن این درخواست را ندارید.'); return res.redirect(back); }
    if (!['pending', 'approved', 'processing'].includes(w.status)) {
      flash(res, 'error', 'این درخواست قابل رد کردن نیست.');
      return res.redirect(back);
    }
    await db.tx(async (client) => {
      await wallet.move(client, w.user_id, w.asset_id, A.parse(w.amount), -A.parse(w.amount));
      const bal = await wallet.get(client, w.user_id, w.asset_id);
      await wallet.log(client, {
        userId: w.user_id, assetId: w.asset_id, amount: A.parse(w.amount),
        balanceAfter: bal.available, type: 'withdraw_refund',
        refType: 'withdrawal', refId: w.id, note: 'بازگشت برداشت رد شده (حسابداری)'
      });
      await client.query(
        `UPDATE withdrawals SET status = 'rejected', stage = 'rejected', reject_reason = $2,
                reject_stage = $3, processed_at = NOW() WHERE id = $1`,
        [id, note, stage]
      );
      await client.query(
        `INSERT INTO withdrawal_reviews (withdrawal_id, stage, action, admin_id, note) VALUES ($1, $2, 'reject', $3, $4)`,
        [id, stage, req.user.id, note]
      );
    });
    await notify.create(w.user_id, 'برداشت رد شد', 'درخواست برداشت شما رد و مبلغ به کیف پول بازگشت. ' + note, 'error');
    await audit(req, 'withdrawal_reject_' + stage, 'withdrawal', id, { note });
    flash(res, 'success', 'درخواست رد و مبلغ به کیف پول کاربر بازگردانده شد.');
    return res.redirect(back);
  } catch (err) { next(err); }
});
// ------------------------------------------------------------ پرداخت توسط واحد مالی
router.post('/withdrawals/:id/pay', requirePerm('finance_pay'), async (req, res, next) => {
  const id = Number(req.params.id);
  try {
    const back = '/admin/finance/withdrawals/' + id;
    const accId = Number(req.body.company_bank_account_id || 0);
    const ref = String(req.body.payment_ref || '').trim();
    const note = String(req.body.note || '').trim() || null;
    const w = await db.one('SELECT w.*, a.symbol, u.full_name, u.phone FROM withdrawals w JOIN assets a ON a.id = w.asset_id JOIN users u ON u.id = w.user_id WHERE w.id = $1', [id]);
    if (!w) { flash(res, 'error', 'درخواست پیدا نشد.'); return res.redirect('/admin/finance/queue'); }
    if (w.stage !== 'payable') {
      flash(res, 'error', 'این برداشت هنوز به صف پرداخت نرسیده است.');
      return res.redirect(back);
    }
    const acc = accId ? await db.one('SELECT * FROM bank_accounts WHERE id = $1 AND enabled = TRUE', [accId]) : null;
    if (!acc) { flash(res, 'error', 'حساب بانکی مبدأ را انتخاب کنید (حساب باید فعال باشد).'); return res.redirect(back); }
    if (!ref) { flash(res, 'error', 'کد رهگیری / شماره پیگیری پرداخت را وارد کنید.'); return res.redirect(back); }
    const amount = A.parse(w.amount);
    await db.tx(async (client) => {
      await wallet.settleLocked(client, { userId: w.user_id, assetId: w.asset_id, amount });
      const bal = await wallet.get(client, w.user_id, w.asset_id);
      await wallet.log(client, {
        userId: w.user_id, assetId: w.asset_id, amount: -amount,
        balanceAfter: bal.available, type: 'withdraw', refType: 'withdrawal', refId: w.id,
        note: 'پرداخت بانکی - کد پیگیری ' + ref
      });
      await client.query(
        `UPDATE withdrawals SET status = 'done', stage = 'paid', paid_by = $2, paid_at = NOW(),
                payment_ref = $3, company_bank_account_id = $4, processed_at = COALESCE(processed_at, NOW()),
                admin_note = COALESCE($5, admin_note) WHERE id = $1`,
        [id, req.user.id, ref, acc.id, note]
      );
      await accounting.onWithdrawalPaid(client, { id: w.id, amount: w.amount, asset: w.symbol });
      await client.query(
        `INSERT INTO bank_transactions (bank_account_id, tx_date, amount, direction, ref, description, status)
         VALUES ($1, CURRENT_DATE, $2::numeric, 'out', $3, $4, 'done')`,
        [acc.id, A.toDb(amount), ref, 'برداشت #' + id + ' - ' + (w.full_name || w.phone)]
      ).catch(function () { /* optional ledger of the bank statement */ });
      await client.query(
        `INSERT INTO withdrawal_reviews (withdrawal_id, stage, action, admin_id, note, meta)
         VALUES ($1, 'finance', 'pay', $2, $3, $4::jsonb)`,
        [id, req.user.id, note, JSON.stringify({ payment_ref: ref, bank_account_id: acc.id })]
      );
    });
    await notify.create(w.user_id, 'برداشت پرداخت شد', `درخواست برداشت شما پرداخت شد. کد پیگیری: ${ref}`, 'success');
    await telegram.notify('new_withdrawal', `برداشت #${id} به مبلغ ${A.fa(w.amount, 4)} ${w.symbol} پرداخت شد.`);
    await compensation.compute(id).catch(function () {});
    await audit(req, 'withdrawal_pay', 'withdrawal', id, { ref, bank_account_id: acc.id, note });
    flash(res, 'success', 'پرداخت ثبت شد، سند حسابداری و صورت حساب بانکی به‌روزرسانی شد.');
    return res.redirect(back);
  } catch (err) { next(err); }
});

// ------------------------------------------------------------ پرداخت‌های انجام‌شده
router.get('/payments', async (req, res, next) => {
  try {
    const params = [];
    const where = [" WHERE w.stage = 'paid'"];
    const q = String(req.query.q || '').trim();
    if (q) {
      params.push('%' + q + '%');
      const i = params.length;
      where.push(`(w.id::text ILIKE $${i} OR u.full_name ILIKE $${i} OR u.phone ILIKE $${i} OR w.payment_ref ILIKE $${i} OR w.iban ILIKE $${i})`);
    }
    const from = String(req.query.from || '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(from)) { params.push(from); where.push(`w.paid_at >= $${params.length}::date`); }
    const to = String(req.query.to || '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(to)) { params.push(to); where.push(`w.paid_at < ($${params.length}::date + interval '1 day')`); }
    const rows = await db.many(SELECT_ROW + where.join(' AND ') + ' ORDER BY w.paid_at DESC NULLS LAST LIMIT 300', params);
    const sum = await db.one('SELECT COALESCE(SUM(w.amount),0) AS total, COUNT(*)::int AS c FROM withdrawals w JOIN users u ON u.id = w.user_id' + where.join(' AND '), params);
    res.render('admin/finance/payments', {
      layout: 'admin', title: 'پرداخت‌های انجام‌شده', active: 'finance-payments', rows,
      totals: { sum: A.parse(sum ? sum.total : 0), count: sum ? sum.c : 0 },
      filters: { q, from, to }
    });
  } catch (err) { next(err); }
});

router.get('/payments.csv', requirePerm('finance_pay'), async (req, res, next) => {
  try {
    const rows = await db.many(SELECT_ROW + " WHERE w.stage = 'paid' ORDER BY w.paid_at DESC NULLS LAST LIMIT 5000");
    const head = ['کد برداشت', 'کاربر', 'موبایل', 'کد ملی', 'مبلغ', 'کارمزد', 'شبا', 'کارت', 'حساب مبدأ', 'کد پیگیری', 'تاریخ پرداخت', 'پرداخت‌کننده'];
    const lines = [head.join(',')];
    rows.forEach(function (w) {
      const cells = [
        w.id, '"' + String(w.full_name || '').replace(/"/g, '') + '"', w.phone || '', w.national_id || '',
        w.amount, w.fee || 0, w.iban || '', w.card_number || '', w.company_bank_title || '',
        w.payment_ref || '', w.paid_at ? new Date(w.paid_at).toISOString() : '', w.paid_by_name || ''
      ];
      lines.push(cells.join(','));
    });
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', 'attachment; filename="withdrawals-paid.csv"');
    res.send('\uFEFF' + lines.join('\r\n'));
  } catch (err) { next(err); }
});

// ------------------------------------------------------------ حساب‌ها و صورت حساب بانکی
router.get('/bank', async (req, res, next) => {
  try {
    const params = [];
    const where = [' WHERE 1=1'];
    const accId = Number(req.query.account) || 0;
    if (accId) { params.push(accId); where.push(` AND bt.bank_account_id = $${params.length}`); }
    const from = String(req.query.from || '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(from)) { params.push(from); where.push(` AND bt.tx_date >= $${params.length}::date`); }
    const to = String(req.query.to || '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(to)) { params.push(to); where.push(` AND bt.tx_date <= $${params.length}::date`); }
    const [accounts, rows, totals] = await Promise.all([
      db.many('SELECT * FROM bank_accounts ORDER BY enabled DESC, id'),
      db.many(`SELECT bt.*, ba.title AS account_title, ba.iban AS account_iban, ba.bank_name
               FROM bank_transactions bt LEFT JOIN bank_accounts ba ON ba.id = bt.bank_account_id` +
        where.join('') + ' ORDER BY bt.tx_date DESC, bt.id DESC LIMIT 300', params),
      db.one(`SELECT
          COALESCE(SUM(CASE WHEN bt.direction = 'in' THEN bt.amount ELSE 0 END), 0) AS total_in,
          COALESCE(SUM(CASE WHEN bt.direction = 'out' THEN bt.amount ELSE 0 END), 0) AS total_out,
          COUNT(*)::int AS c
        FROM bank_transactions bt` + where.join(''), params)
    ]);
    res.render('admin/finance/bank', {
      layout: 'admin', title: 'حساب‌های بانکی و صورت حساب', active: 'finance-bank',
      accounts, rows,
      totals: { inSum: A.parse(totals.total_in), outSum: A.parse(totals.total_out), count: totals.c },
      filters: { account: accId, from, to }
    });
  } catch (err) { next(err); }
});


// ------------------------------------------------------------ خسارت تاخیر پرداخت
router.get('/compensation', async (req, res, next) => {
  try {
    await compensation.refreshPending().catch(function () {});
    const status = ['pending', 'approved', 'rejected', 'all'].includes(req.query.status) ? String(req.query.status) : 'pending';
    const where = status === 'all' ? '' : " WHERE c.status = '" + status + "'";
    const [rows, totals] = await Promise.all([
      db.many(`SELECT c.*, w.amount AS w_amount, w.payment_ref, w.paid_at, w.created_at AS w_created_at,
                 u.full_name, u.phone, a.full_name AS approver
               FROM withdrawal_compensations c
               JOIN withdrawals w ON w.id = c.withdrawal_id
               JOIN users u ON u.id = c.user_id
               LEFT JOIN users a ON a.id = c.approved_by
               ${where} ORDER BY c.id DESC LIMIT 300`),
      db.one(`SELECT COUNT(*)::int AS c, COALESCE(SUM(CASE WHEN c.status = 'pending' THEN c.amount ELSE 0 END),0) AS pending_sum
                FROM withdrawal_compensations c ${where}`)
    ]);
    res.render('admin/finance/compensation', {
      layout: 'admin', title: 'خسارت تاخیر پرداخت', active: 'finance-compensation', rows,
      status, totals: { count: totals.c, pendingSum: A.parse(totals.pending_sum) }
    });
  } catch (err) { next(err); }
});

router.post('/compensation/:id(\\d+)/approve', requirePerm('compensation.approve'), async (req, res, next) => {
  try {
    const out = await compensation.approve(Number(req.params.id), req.user.id, String(req.body.note || '').trim() || null);
    if (!out.ok) { flash(res, 'error', out.error || 'تایید انجام نشد.'); return res.redirect('/admin/finance/compensation'); }
    await audit(req, 'compensation_approve', 'withdrawal_compensation', Number(req.params.id), { amount: out.amount });
    flash(res, 'success', 'خسارت تاخیر تایید و به کیف پول کاربر واریز شد.');
    res.redirect('/admin/finance/compensation');
  } catch (err) { next(err); }
});

router.post('/compensation/:id(\\d+)/reject', requirePerm('compensation.reject'), async (req, res, next) => {
  try {
    await compensation.reject(Number(req.params.id), req.user.id, String(req.body.note || '').trim() || null);
    await audit(req, 'compensation_reject', 'withdrawal_compensation', Number(req.params.id), {});
    flash(res, 'success', 'خسارت رد شد.');
    res.redirect('/admin/finance/compensation');
  } catch (err) { next(err); }
});

module.exports = router;