'use strict';

/**
 * CRM v2 (part 2): SMS campaigns and the loyalty club panel.
 * Mounted on /admin/crm before the original CRM router.
 */
const express = require('express');
const db = require('../db');
const auth = require('../middleware/auth');
const perms = require('../lib/permissions');
const notify = require('../services/notify');
const loyalty = require('../services/loyalty');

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

function segmentWhere(seg, params) {
  const where = ["u.role = 'user'", "u.status = 'active'"];
  if (seg.kyc === 'approved') where.push("u.kyc_status = 'approved'");
  if (seg.has_irt) where.push("COALESCE((SELECT b.available FROM balances b JOIN assets a ON a.id = b.asset_id WHERE b.user_id = u.id AND a.symbol = 'IRT'), 0) > 0");
  if (seg.lifecycle) { params.push(seg.lifecycle); where.push('u.crm_lifecycle = $' + params.length); }
  if (seg.call_status) { params.push(seg.call_status); where.push('u.crm_call_status = $' + params.length); }
  if (seg.tag) { params.push('%' + seg.tag + '%'); where.push("array_to_string(COALESCE(u.crm_tags, '{}'), ',') ILIKE $" + params.length); }
  return where.join(' AND ');
}

router.get('/campaigns', requirePerm('crm_view'), async function (req, res, next) {
  try {
    const rows = await db.many(
      'SELECT c.*, u.full_name AS creator FROM crm_campaigns c LEFT JOIN users u ON u.id = c.created_by ORDER BY c.id DESC LIMIT 60'
    );
    const msgStats = await db.one(
      "SELECT COUNT(*)::int AS c, COALESCE(SUM(CASE WHEN status = 'sent' THEN 1 ELSE 0 END),0)::int AS sent FROM crm_messages WHERE channel = 'sms' AND created_at > NOW() - interval '30 days'"
    ).catch(function () { return { c: 0, sent: 0 }; });
    res.render('admin/crm/campaigns', {
      layout: 'admin', title: 'کمپین‌های پیامکی', active: 'crm-campaigns', rows: rows, msgStats: msgStats
    });
  } catch (err) { next(err); }
});

router.post('/campaigns', requirePerm('crm_manage'), async function (req, res, next) {
  try {
    const title = String(req.body.title || '').trim();
    const body = String(req.body.body || '').trim();
    if (!title || !body) { flash(res, 'error', 'عنوان و متن کمپین الزامی است.'); return res.redirect('/admin/crm/campaigns'); }
    const segment = {
      kyc: String(req.body.seg_kyc || ''),
      has_irt: req.body.seg_has_irt === 'on',
      lifecycle: String(req.body.seg_lifecycle || ''),
      call_status: String(req.body.seg_call || ''),
      tag: String(req.body.seg_tag || '').trim(),
      limit: Math.min(300, Math.max(1, Number(req.body.limit) || 200))
    };
    const row = await db.one(
      "INSERT INTO crm_campaigns (title, channel, body, segment, created_by) VALUES ($1,'sms',$2,$3::jsonb,$4) RETURNING id",
      [title, body, JSON.stringify(segment), req.user.id]
    );
    await audit(req, 'crm_campaign_create', 'crm_campaign', row.id, { title: title });
    flash(res, 'success', 'کمپین ساخته شد؛ برای ارسال دکمه «ارسال» را بزنید.');
    res.redirect('/admin/crm/campaigns');
  } catch (err) { next(err); }
});

router.post('/campaigns/:id(\\d+)/send', requirePerm('crm_manage'), async function (req, res, next) {
  try {
    const id = Number(req.params.id);
    const camp = await db.one("SELECT * FROM crm_campaigns WHERE id = $1 AND status IN ('draft','failed')", [id]);
    if (!camp) { flash(res, 'error', 'کمپین پیدا نشد یا قبلاً ارسال شده است.'); return res.redirect('/admin/crm/campaigns'); }
    const seg = camp.segment || {};
    const params = [];
    const targets = await db.many(
      'SELECT u.id, u.phone FROM users u WHERE ' + segmentWhere(seg, params) + ' ORDER BY u.id LIMIT ' + (Number(seg.limit) || 200),
      params
    );
    await db.query("UPDATE crm_campaigns SET status = 'sending', total = $2 WHERE id = $1", [id, targets.length]);
    let sent = 0;
    let failed = 0;
    for (const t of targets) {
      const out = await notify.sendSms(t.phone, camp.body);
      const ok = Boolean(out && out.ok);
      if (ok) sent += 1; else failed += 1;
      await db.query(
        "INSERT INTO crm_messages (user_id, campaign_id, channel, direction, phone, body, status, error, created_by) VALUES ($1,$2,'sms','out',$3,$4,$5,$6,$7)",
        [t.id, id, t.phone, camp.body, ok ? 'sent' : 'failed', ok ? null : 'send failed', req.user.id]
      ).catch(function () {});
      if (ok) await db.query("UPDATE users SET crm_sms_status = 'sent' WHERE id = $1", [t.id]).catch(function () {});
    }
    await db.query(
      'UPDATE crm_campaigns SET status = $2, sent = $3, failed = $4, sent_at = NOW() WHERE id = $1',
      [id, failed && !sent ? 'failed' : 'sent', sent, failed]
    );
    await audit(req, 'crm_campaign_send', 'crm_campaign', id, { sent: sent, failed: failed });
    flash(res, 'success', 'کمپین برای ' + sent + ' کاربر ارسال شد.');
    res.redirect('/admin/crm/campaigns');
  } catch (err) { next(err); }
});


router.get('/loyalty', requirePerm('crm_view'), async function (req, res, next) {
  try {
    const st = await loyalty.getSettings();
    const periods = await db.many('SELECT * FROM loyalty_periods ORDER BY period DESC LIMIT 12');
    const credits = await db.many(
      'SELECT c.*, u.full_name, u.phone FROM loyalty_credits c JOIN users u ON u.id = c.user_id ORDER BY c.id DESC LIMIT 40'
    );
    res.render('admin/crm/loyalty', {
      layout: 'admin', title: 'باشگاه وفاداری', active: 'loyalty', st: st, periods: periods, credits: credits
    });
  } catch (err) { next(err); }
});

router.post('/loyalty/settings', requirePerm('crm_manage'), async function (req, res, next) {
  try {
    await loyalty.saveSettings({
      enabled: req.body.enabled === 'on',
      tier1_max: req.body.tier1_max, tier1_percent: req.body.tier1_percent,
      tier2_max: req.body.tier2_max, tier2_percent: req.body.tier2_percent,
      tier3_percent: req.body.tier3_percent, min_volume: req.body.min_volume
    });
    await audit(req, 'loyalty_settings', null, null, {});
    flash(res, 'success', 'تنظیمات باشگاه ذخیره شد.');
    res.redirect('/admin/crm/loyalty');
  } catch (err) { next(err); }
});

router.post('/loyalty/compute', requirePerm('crm_manage'), async function (req, res, next) {
  try {
    const period = String(req.body.period || '').trim();
    const out = await loyalty.compute(period, req.user.id);
    if (!out.ok) { flash(res, 'error', out.error); return res.redirect('/admin/crm/loyalty'); }
    await audit(req, 'loyalty_compute', null, null, { period: period, users: out.users });
    flash(res, 'success', 'دوره ' + period + ' برای ' + out.users + ' کاربر محاسبه شد (در انتظار تایید).');
    res.redirect('/admin/crm/loyalty');
  } catch (err) { flash(res, 'error', err.message); res.redirect('/admin/crm/loyalty'); }
});

router.post('/loyalty/:id(\\d+)/approve', requirePerm('manage_staff'), async function (req, res, next) {
  try {
    const out = await loyalty.approve(Number(req.params.id), req.user.id);
    if (!out.ok) { flash(res, 'error', out.error); return res.redirect('/admin/crm/loyalty'); }
    await audit(req, 'loyalty_approve', null, null, { periodId: Number(req.params.id), issued: out.issued });
    flash(res, 'success', 'پاداش ' + out.issued + ' کاربر به کیف پول باشگاه واریز و ووچر صادر شد.');
    res.redirect('/admin/crm/loyalty');
  } catch (err) { next(err); }
});

module.exports = router;
