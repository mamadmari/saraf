'use strict';

/**
 * CRM v2 (part 1): quick statuses (call / SMS / follow-up), per-customer SMS
 * and the staff notification inbox. Mounted on /admin/crm before the original router.
 */
const express = require('express');
const db = require('../db');
const auth = require('../middleware/auth');
const perms = require('../lib/permissions');
const notify = require('../services/notify');

const router = express.Router();
router.use(auth.loadSession('admin'));
router.use(auth.adminAccess);

function flash(res, type, text) { res.locals.setFlash(type, text); }

function requirePerm(permission) {
  return function (req, res, next) {
    if (!perms.can(req.user, permission)) {
      flash(res, 'error', 'شما دسترسی لازم برای این عملیات را ندارید.');
      return res.redirect(req.get('referer') || '/admin/crm');
    }
    next();
  };
}

async function audit(req, action, targetType, targetId, meta) {
  try {
    await db.query(
      'INSERT INTO audit_log (actor_id, actor_role, action, target_type, target_id, meta, ip) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [req.user.id, req.user.role, action, targetType || null, targetId == null ? null : String(targetId),
        meta ? JSON.stringify(meta) : null, req.ip]
    );
  } catch (_) { /* never break the action */ }
}

const STATUS_FIELDS = ['crm_call_status', 'crm_sms_status', 'crm_followup_state', 'crm_lifecycle', 'crm_owner_id', 'crm_score', 'crm_source'];

router.post('/user/:id(\\d+)/crm', requirePerm('crm_manage'), async function (req, res, next) {
  try {
    const id = Number(req.params.id);
    const user = await db.one("SELECT id FROM users WHERE id = $1 AND role = 'user'", [id]);
    if (!user) { flash(res, 'error', 'کاربر پیدا نشد.'); return res.redirect('/admin/crm/contacts'); }
    const sets = [];
    const args = [id];
    STATUS_FIELDS.forEach(function (field) {
      if (req.body[field] === undefined || req.body[field] === '') return;
      args.push(field === 'crm_owner_id' || field === 'crm_score' ? Number(req.body[field]) : String(req.body[field]));
      sets.push(field + ' = $' + args.length);
    });
    if (!sets.length) { flash(res, 'error', 'تغییری انتخاب نشد.'); return res.redirect('/admin/crm/user/' + id); }
    await db.query('UPDATE users SET ' + sets.join(', ') + ' WHERE id = $1', args);
    await db.query(
      'INSERT INTO crm_activity (user_id, actor_id, kind, body, meta) VALUES ($1,$2,$3,$4,$5::jsonb)',
      [id, req.user.id, 'status', 'به‌روزرسانی وضعیت CRM', JSON.stringify({ sets })]
    ).catch(function () {});
    await audit(req, 'crm_status', 'user', id, { fields: sets.length });
    flash(res, 'success', 'وضعیت CRM به‌روزرسانی شد.');
    res.redirect(req.body.back === 'contacts' ? '/admin/crm/contacts' : '/admin/crm/user/' + id);
  } catch (err) { next(err); }
});

router.post('/user/:id(\\d+)/sms', requirePerm('send_sms'), async function (req, res, next) {
  try {
    const id = Number(req.params.id);
    const body = String(req.body.body || '').trim();
    if (!body) { flash(res, 'error', 'متن پیامک خالی است.'); return res.redirect('/admin/crm/user/' + id); }
    const user = await db.one('SELECT id, phone FROM users WHERE id = $1', [id]);
    if (!user) { flash(res, 'error', 'کاربر پیدا نشد.'); return res.redirect('/admin/crm/contacts'); }
    const out = await notify.sendSms(user.phone, body);
    const ok = Boolean(out && out.ok);
    await db.query(
      "INSERT INTO crm_messages (user_id, channel, direction, phone, body, status, error, created_by) VALUES ($1,'sms','out',$2,$3,$4,$5,$6)",
      [id, user.phone, body, ok ? 'sent' : 'failed', ok ? null : (out && out.error) || 'send failed', req.user.id]
    );
    if (ok) await db.query("UPDATE users SET crm_sms_status = 'sent' WHERE id = $1", [id]);
    await db.query('INSERT INTO crm_activity (user_id, actor_id, kind, body) VALUES ($1,$2,$3,$4)', [id, req.user.id, 'sms', body.slice(0, 180)]).catch(function () {});
    await audit(req, 'crm_sms', 'user', id, { ok: ok });
    flash(res, ok ? 'success' : 'error', ok ? 'پیامک ارسال و در پرونده ثبت شد.' : 'ارسال پیامک ناموفق بود.');
    res.redirect('/admin/crm/user/' + id);
  } catch (err) { next(err); }
});

router.get('/inbox', requirePerm('crm_view'), async function (req, res, next) {
  try {
    const rows = await db.many('SELECT * FROM notifications WHERE user_id = $1 ORDER BY id DESC LIMIT 80', [req.user.id])
      .catch(function () { return []; });
    const messages = await db.many(
      'SELECT m.*, u.full_name, u.phone FROM crm_messages m JOIN users u ON u.id = m.user_id ORDER BY m.id DESC LIMIT 40'
    ).catch(function () { return []; });
    res.render('admin/crm/inbox', {
      layout: 'admin', title: 'اعلان‌ها و پیام‌های CRM', active: 'crm-inbox', rows: rows, messages: messages
    });
  } catch (err) { next(err); }
});

router.post('/inbox/read', requirePerm('crm_view'), async function (req, res, next) {
  try {
    await db.query('UPDATE notifications SET read_at = NOW() WHERE user_id = $1 AND read_at IS NULL', [req.user.id]);
    flash(res, 'success', 'همه اعلان‌ها خوانده شد.');
    res.redirect('/admin/crm/inbox');
  } catch (err) { next(err); }
});

module.exports = router;
