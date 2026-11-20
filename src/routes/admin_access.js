'use strict';

/**
 * Staff & access management (v2): ~215 granular permissions, per-role defaults,
 * per-admin overrides (allow/deny) and the Telegram chat id of every admin.
 */

const express = require('express');
const db = require('../db');
const auth = require('../middleware/auth');
const perms = require('../lib/permissions');
const security = require('../lib/security');

const router = express.Router();

router.use(auth.loadSession('admin'));
router.use(auth.adminAccess);

function flash(res, type, text) { res.locals.setFlash(type, text); }

function requirePerm(permission) {
  return function (req, res, next) {
    if (!perms.can(req.user, permission)) {
      flash(res, 'error', 'شما دسترسی لازم برای این عملیات را ندارید.');
      return res.redirect(req.get('referer') || '/admin/access');
    }
    next();
  };
}

async function audit(req, action, targetId, meta) {
  try {
    await db.query(
      `INSERT INTO audit_log (actor_id, actor_role, action, target_type, target_id, meta, ip)
       VALUES ($1,$2,$3,'user',$4,$5,$6)`,
      [req.user.id, req.user.role, action, targetId ? String(targetId) : null, meta ? JSON.stringify(meta) : null, req.ip]
    );
  } catch (_) { /* audit must never break the action */ }
}

function picked(req) {
  const grant = {};
  const deny = {};
  Object.keys(req.body || {}).forEach(function (field) {
    if (field.indexOf('p_') !== 0) return;
    const key = field.slice(2);
    const value = String(req.body[field]);
    if (value === '1') grant[key] = true;
    else if (value === '0') deny[key] = true;
  });
  return { grant: grant, deny: deny };
}

function guardGrant(req, grant) {
  const notAllowed = Object.keys(grant).filter(function (key) { return !perms.can(req.user, key); });
  if (notAllowed.length) return notAllowed;
  return null;
}

async function roleSets() {
  const out = {};
  for (const role of ['finance', 'support', 'admin']) {
    const set = await perms.rolePerms(role);
    out[role] = Array.from(set);
  }
  return out;
}

router.get('/', requirePerm('staff.view'), async function (req, res, next) {
  try {
    const staff = await db.many(
      `SELECT id, phone, full_name, role, status, telegram_chat_id, permissions, permissions_deny, totp_enabled, last_login_at, created_at
         FROM users WHERE role <> 'user' AND role <> 'system' ORDER BY role, id`
    );
    const maps = {};
    for (const row of staff) maps[row.id] = await perms.accessMap(row);
    res.render('admin/access', {
      layout: 'admin', title: 'مدیران و دسترسی‌ها', active: 'access',
      staff, maps, groups: perms.GROUPS, catalogCount: perms.CATALOG_COUNT,
      roleSets: await roleSets(), roles: ['support', 'finance', 'admin', 'superadmin'],
      notice: req.query.saved ? 'تغییرات ذخیره شد.' : null, error: null
    });
  } catch (err) { next(err); }
});

router.post('/staff', requirePerm('staff.create'), async function (req, res, next) {
  try {
    const phone = String(req.body.phone || '').trim();
    const fullName = String(req.body.full_name || '').trim();
    const password = String(req.body.password || '');
    let role = String(req.body.role || 'support');
    const chatId = String(req.body.telegram_chat_id || '').trim();
    if (!/^09\d{9}$/.test(phone)) { flash(res, 'error', 'شماره موبایل معتبر نیست.'); return res.redirect('/admin/access'); }
    if (password.length < 8) { flash(res, 'error', 'رمز عبور حداقل ۸ کاراکتر باشد.'); return res.redirect('/admin/access'); }
    if (!['support', 'finance', 'admin', 'superadmin'].includes(role)) role = 'support';
    if ((role === 'superadmin' || role === 'admin') && req.user.role !== 'superadmin') {
      flash(res, 'error', 'ساخت مدیر ارشد فقط توسط مدیر ارشد ممکن است.');
      return res.redirect('/admin/access');
    }
    if (chatId && !/^-?\d{5,20}$/.test(chatId)) { flash(res, 'error', 'آیدی عددی تلگرام معتبر نیست.'); return res.redirect('/admin/access'); }
    const dup = await db.one('SELECT id FROM users WHERE phone = $1', [phone]);
    if (dup) { flash(res, 'error', 'این شماره قبلاً ثبت شده است.'); return res.redirect('/admin/access'); }
    const sel = picked(req);
    const bad = guardGrant(req, sel.grant);
    if (bad) { flash(res, 'error', 'شما نمی‌توانید دسترسی‌ای بدهید که خودتان ندارید: ' + bad.slice(0, 4).join(', ')); return res.redirect('/admin/access'); }
    const inserted = await db.one(
      `INSERT INTO users (phone, full_name, password_hash, role, permissions, permissions_deny, telegram_chat_id, status, phone_verified, kyc_status)
       VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,'active',TRUE,'none') RETURNING id`,
      [phone, fullName || null, security.hashPassword(password), role, JSON.stringify(sel.grant), JSON.stringify(sel.deny), chatId || null]
    );
    await audit(req, 'staff_create', inserted.id, { phone, role, telegram: Boolean(chatId) });
    flash(res, 'success', 'مدیر جدید ساخته شد. از صفحه ورود با همین موبایل و رمز وارد شود.');
    res.redirect('/admin/access');
  } catch (err) { next(err); }
});

router.post('/staff/:id(\\d+)', requirePerm('staff.edit'), async function (req, res, next) {
  try {
    const id = Number(req.params.id);
    const row = await db.one('SELECT id, role, permissions, permissions_deny FROM users WHERE id = $1 AND role <> $2 AND role <> $3', [id, 'user', 'system']);
    if (!row) { flash(res, 'error', 'مدیر یافت نشد.'); return res.redirect('/admin/access'); }
    if ((row.role === 'superadmin' || row.role === 'admin') && req.user.role !== 'superadmin') {
      flash(res, 'error', 'ویرایش مدیر ارشد فقط توسط مدیر ارشد ممکن است.');
      return res.redirect('/admin/access');
    }
    let role = ['support', 'finance', 'admin', 'superadmin'].includes(req.body.role) ? req.body.role : row.role;
    if ((role === 'superadmin' || role === 'admin') && req.user.role !== 'superadmin') role = row.role;
    const status = ['active', 'frozen'].includes(req.body.status) ? req.body.status : 'active';
    const chatId = String(req.body.telegram_chat_id || '').trim();
    if (chatId && !/^-?\d{5,20}$/.test(chatId)) { flash(res, 'error', 'آیدی عددی تلگرام معتبر نیست.'); return res.redirect('/admin/access'); }
    const sel = picked(req);
    const bad = guardGrant(req, sel.grant);
    if (bad) { flash(res, 'error', 'شما نمی‌توانید دسترسی‌ای بدهید که خودتان ندارید: ' + bad.slice(0, 4).join(', ')); return res.redirect('/admin/access'); }
    const fullName = String(req.body.full_name || '').trim() || null;
    const password = String(req.body.password || '');
    const sets = ['role = $2', 'status = $3', 'permissions = $4::jsonb', 'permissions_deny = $5::jsonb',
      'telegram_chat_id = $6', 'updated_at = NOW()'];
    const args = [id, role, status, JSON.stringify(sel.grant), JSON.stringify(sel.deny), chatId || null];
    if (fullName) { sets.push('full_name = $' + (args.length + 1)); args.push(fullName); }
    if (password) {
      if (password.length < 8) { flash(res, 'error', 'رمز جدید حداقل ۸ کاراکتر باشد.'); return res.redirect('/admin/access'); }
      sets.push('password_hash = $' + (args.length + 1));
      args.push(security.hashPassword(password));
    }
    await db.query('UPDATE users SET ' + sets.join(', ') + ' WHERE id = $1', args);
    await audit(req, 'staff_update', id, { role, status, granted: Object.keys(sel.grant).length, denied: Object.keys(sel.deny).length });
    flash(res, 'success', 'دسترسی‌های مدیر ذخیره شد.');
    res.redirect('/admin/access');
  } catch (err) { next(err); }
});

router.post('/roles/:role', requirePerm('staff.role_defaults'), async function (req, res, next) {
  try {
    const role = String(req.params.role);
    if (!['support', 'finance', 'admin'].includes(role)) { flash(res, 'error', 'نقش نامعتبر است.'); return res.redirect('/admin/access'); }
    const keys = Object.keys(req.body || {}).filter(function (k) { return k.indexOf('rd_') === 0 && req.body[k] === 'on'; }).map(function (k) { return k.slice(3); });
    const bad = keys.filter(function (key) { return !perms.can(req.user, key); });
    if (bad.length) { flash(res, 'error', 'دسترسی خارج از اختیار شما در پیش‌فرض نقش: ' + bad.slice(0, 4).join(', ')); return res.redirect('/admin/access'); }
    await perms.setRolePerms(role, keys);
    await audit(req, 'role_permissions', null, { role, count: keys.length });
    flash(res, 'success', 'پیش‌فرض دسترسی نقش ' + role + ' با ' + keys.length + ' مورد ذخیره شد.');
    res.redirect('/admin/access');
  } catch (err) { next(err); }
});

module.exports = router;