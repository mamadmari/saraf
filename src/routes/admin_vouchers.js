'use strict';

/**
 * Admin workspace for USD vouchers (16-digit codes).
 * Codes are created here or imported later from the voucher API; every action is
 * logged in voucher_events so the accounting team can trace who used what.
 */
const express = require('express');
const A = require('../lib/amount');
const db = require('../db');
const auth = require('../middleware/auth');
const perms = require('../lib/permissions');
const vouchers = require('../services/vouchers');
const rates = require('../services/rates');

const router = express.Router();
router.use(auth.loadSession('admin'));
router.use(auth.adminAccess);

function flash(res, type, text) { res.locals.setFlash(type, text); }
function requirePerm(permission) {
  return function (req, res, next) {
    if (!perms.can(req.user, permission)) {
      flash(res, 'error', 'شما دسترسی لازم برای این عملیات را ندارید.');
      return res.redirect('/admin/vouchers');
    }
    next();
  };
}
async function audit(req, action, targetId, meta) {
  try {
    await db.query(
      'INSERT INTO audit_log (actor_id, actor_role, action, target_type, target_id, meta, ip) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [req.user.id, req.user.role, action, 'voucher', targetId == null ? null : String(targetId), meta ? JSON.stringify(meta) : null, req.ip]
    );
  } catch (_) { /* optional */ }
}

router.get('/', requirePerm('voucher.view'), async function (req, res, next) {
  try {
    const q = String(req.query.q || '').trim().replace(/[^0-9]/g, '');
    const status = ['active', 'redeemed', 'sold', 'revoked', 'all'].includes(req.query.status) ? String(req.query.status) : 'all';
    const tab = req.query.tab === 'sales' ? 'sales' : 'codes';
    const params = [];
    const where = [' WHERE 1=1'];
    if (q) { params.push('%' + q + '%'); where.push(' AND v.code LIKE $' + params.length); }
    if (status !== 'all') { params.push(status); where.push(' AND v.status = $' + params.length); }
    const rows = tab === 'codes' ? await db.many(
      'SELECT v.*, u.full_name AS owner_name, u.phone AS owner_phone FROM voucher_codes v LEFT JOIN users u ON u.id = v.owner_id' +
      where.join('') + ' ORDER BY v.id DESC LIMIT 200', params
    ) : [];
    const sales = await db.many(
      "SELECT s.*, u.full_name, u.phone, r.full_name AS reviewer FROM voucher_sales s JOIN users u ON u.id = s.user_id LEFT JOIN users r ON r.id = s.reviewed_by ORDER BY (s.status = 'pending') DESC, s.id DESC LIMIT 100"
    );
    const stats = await db.one(
      `SELECT
         (SELECT COUNT(*)::int FROM voucher_codes) AS total,
         (SELECT COUNT(*)::int FROM voucher_codes WHERE status = 'active') AS active,
         (SELECT COUNT(*)::int FROM voucher_codes WHERE status = 'redeemed') AS redeemed,
         (SELECT COUNT(*)::int FROM voucher_codes WHERE status = 'sold') AS sold,
         (SELECT COUNT(*)::int FROM voucher_sales WHERE status = 'pending') AS sales_pending,
         (SELECT COALESCE(SUM(value_usd),0) FROM voucher_codes WHERE status = 'active') AS active_usd`
    );
    const price = await rates.prices(false).catch(function () { return { ok: false }; });
    res.render('admin/vouchers/index', {
      layout: 'admin', title: 'ووچر دلاری', active: 'vouchers',
      rows: rows, sales: sales, stats: stats, price: price, tab: tab,
      filters: { q: req.query.q || '', status: status }
    });
  } catch (err) { next(err); }
});

router.get('/api/lookup', requirePerm('voucher.view'), async function (req, res, next) {
  try {
    const row = await vouchers.find(req.query.code);
    if (!row) return res.status(404).json({ ok: false, error: 'not found' });
    res.set('Cache-Control', 'no-store');
    res.json({ ok: true, code: row.code, status: row.status, value_usd: row.value_usd, owner: row.owner_name || row.owner_phone || null, owner_id: row.owner_id, redeemed_by: row.redeemed_by, payout_amount: row.payout_amount });
  } catch (err) { next(err); }
});

router.post('/generate', requirePerm('voucher.generate'), async function (req, res, next) {
  try {
    const count = Math.min(200, Math.max(1, Number(req.body.count) || 1));
    const valueUsd = String(req.body.value_usd || '1').replace(/[^0-9.]/g, '') || '1';
    let ownerId = Number(req.body.owner_id) || 0;
    const ownerPhone = String(req.body.owner_phone || '').replace(/[۰-۹]/g, function (d) { return String(d.charCodeAt(0) - 1776); }).replace(/\D/g, '');
    if (!ownerId && ownerPhone) {
      const u = await db.one('SELECT id FROM users WHERE phone = $1', [ownerPhone]);
      ownerId = u ? Number(u.id) : 0;
    }
    const out = await vouchers.createBatch({
      count: count, valueUsd: valueUsd, ownerId: ownerId || null,
      source: 'manual', createdBy: req.user.id, note: String(req.body.note || '').trim() || null
    });
    await audit(req, 'voucher_generate', null, { count: out.count, value_usd: valueUsd, owner: ownerId || null });
    flash(res, 'success', out.count + ' کد ووچر ساخته شد' + (ownerId ? ' و به کاربر تخصیص یافت.' : ' (بدون تخصیص).'));
    res.redirect('/admin/vouchers');
  } catch (err) { next(err); }
});

router.post('/assign', requirePerm('voucher.assign'), async function (req, res, next) {
  try {
    const code = String(req.body.code || '');
    const phone = String(req.body.phone || '').replace(/[۰-۹]/g, function (d) { return String(d.charCodeAt(0) - 1776); }).replace(/\D/g, '');
    const user = phone ? await db.one('SELECT id FROM users WHERE phone = $1', [phone]) : null;
    if (!user) { flash(res, 'error', 'کاربر با این موبایل پیدا نشد.'); return res.redirect('/admin/vouchers'); }
    const out = await vouchers.assign(code, user.id, req.user.id);
    await audit(req, 'voucher_assign', null, { code: code, user: user.id, ok: out.ok });
    flash(res, out.ok ? 'success' : 'error', out.ok ? 'ووچر به کاربر تخصیص یافت.' : out.message);
    res.redirect('/admin/vouchers');
  } catch (err) { next(err); }
});

router.post('/:id(\\d+)/revoke', requirePerm('voucher.revoke'), async function (req, res, next) {
  try {
    const row = await db.one('SELECT code FROM voucher_codes WHERE id = $1', [Number(req.params.id)]);
    if (!row) { flash(res, 'error', 'کد پیدا نشد.'); return res.redirect('/admin/vouchers'); }
    const out = await vouchers.revoke(row.code, req.user.id, String(req.body.reason || '').trim() || null);
    await audit(req, 'voucher_revoke', Number(req.params.id), { ok: out.ok });
    flash(res, out.ok ? 'success' : 'error', out.ok ? 'ووچر باطل شد.' : out.message);
    res.redirect('/admin/vouchers');
  } catch (err) { next(err); }
});

router.post('/sales/:id(\\d+)/approve', requirePerm('voucher.sell_approve'), async function (req, res, next) {
  try {
    const out = await vouchers.approveSale(Number(req.params.id), req.user.id);
    if (!out.ok) { flash(res, 'error', out.error); return res.redirect('/admin/vouchers?tab=sales'); }
    await audit(req, 'voucher_sale_pay', Number(req.params.id), { amount: out.amount });
    flash(res, 'success', 'فروش ووچر تایید و مبلغ به کیف پول کاربر واریز شد.');
    res.redirect('/admin/vouchers?tab=sales');
  } catch (err) { next(err); }
});

router.post('/sales/:id(\\d+)/reject', requirePerm('voucher.sell_approve'), async function (req, res, next) {
  try {
    await vouchers.rejectSale(Number(req.params.id), req.user.id, String(req.body.reason || '').trim() || null);
    await audit(req, 'voucher_sale_reject', Number(req.params.id), {});
    flash(res, 'success', 'درخواست فروش رد شد.');
    res.redirect('/admin/vouchers?tab=sales');
  } catch (err) { next(err); }
});

module.exports = router;