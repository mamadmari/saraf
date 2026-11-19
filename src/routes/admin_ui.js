'use strict';

/**
 * Extra admin endpoints used by the redesigned back-office:
 *  - payment gateways (list / create / update / toggle / delete / test)
 *  - staged KYC review (3 stages: identity, documents, selfie)
 *  - hard delete of a ticket
 */

const express = require('express');
const db = require('../db');
const perms = require('../lib/permissions');
const notify = require('../services/notify');

const router = express.Router();

function flash(res, type, text) {
  res.locals.setFlash(type, text);
}

async function audit(req, action, targetType, targetId, meta) {
  await db.query(
    `INSERT INTO audit_log (actor_id, actor_role, action, target_type, target_id, meta, ip)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [req.user.id, req.user.role, action, targetType,
      targetId === null || targetId === undefined ? null : String(targetId),
      meta ? JSON.stringify(meta) : null, req.ip]
  ).catch(() => {});
}

function requirePerm(permission) {
  return (req, res, next) => {
    if (!perms.can(req.user, permission)) {
      flash(res, 'error', 'شما دسترسی لازم برای این عملیات را ندارید.');
      return res.redirect(req.get('referer') || '/admin');
    }
    next();
  };
}

function back(req, res, fallback) {
  const ref = req.get('referer');
  res.redirect(ref && ref.includes('/admin') ? ref : fallback);
}

// ------------------------------------------------------------- gateways
router.get('/gateways', async (req, res, next) => {
  try {
    const rows = await db.many(
      `SELECT g.*, gr.name AS group_name,
              (SELECT COUNT(*)::int FROM deposits d
                WHERE d.gateway_name = g.title AND d.created_at::date = CURRENT_DATE) AS today_count,
              (SELECT COUNT(*)::int FROM deposits d
                WHERE d.gateway_name = g.title AND d.created_at::date = CURRENT_DATE
                  AND d.status = 'confirmed') AS today_ok
       FROM payment_gateways g LEFT JOIN user_groups gr ON gr.id = g.group_id
       ORDER BY g.id DESC`
    );
    rows.forEach((r) => {
      const f = String(r.field1 || '');
      r.field1_masked = f ? (f.length > 12 ? f.slice(0, 4) + '…' + f.slice(-4) : f) : null;
      delete r.field2;
    });
    const groups = await db.many('SELECT id, name FROM user_groups ORDER BY id');
    res.render('admin/gateways', { layout: 'admin', title: 'درگاه ها', active: 'gateways', rows, groups });
  } catch (err) { next(err); }
});

router.post('/gateways', requirePerm('manage_settings'), async (req, res, next) => {
  try {
    const title = String(req.body.title || '').trim();
    const module = String(req.body.module || '').trim().toLowerCase();
    if (!title || !module) {
      flash(res, 'error', 'عنوان و ماژول درگاه الزامی است.');
      return back(req, res, '/admin/gateways');
    }
    await db.query(
      `INSERT INTO payment_gateways (title, module, field1, field2, group_id, manager, test_url, note,
              pin, accounting_code, tx_rate, max_amount, enabled)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::numeric,$12::numeric,$13)`,
      [title, module, String(req.body.field1 || '').trim() || null,
        String(req.body.field2 || '').trim() || null,
        Number(req.body.group_id) || null,
        String(req.body.manager || '').trim() || null,
        String(req.body.test_url || '').trim() || null,
        String(req.body.note || '').trim() || null,
        String(req.body.pin || '').trim() || null,
        String(req.body.accounting_code || '').trim() || null,
        String(req.body.tx_rate || '0').replace(/[^0-9.]/g, '') || '0',
        String(req.body.max_amount || '0').replace(/[^0-9]/g, '') || '0',
        req.body.enabled !== 'off']
    );
    await audit(req, 'gateway_create', 'gateway', null, { title, module });
    flash(res, 'success', 'درگاه جدید ثبت شد.');
    back(req, res, '/admin/gateways');
  } catch (err) { next(err); }
});

router.post('/gateways/:id', requirePerm('manage_settings'), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    await db.query(
      `UPDATE payment_gateways SET title = $2, module = $3,
              field1 = COALESCE($4, field1), field2 = COALESCE($5, field2),
              group_id = $6, manager = $7, test_url = COALESCE($8, test_url), updated_at = NOW(),
              pin = COALESCE($9, pin), accounting_code = $10, tx_rate = $11::numeric,
              max_amount = $12::numeric, enabled = $13
       WHERE id = $1`,
      [id,
        String(req.body.title || '').trim() || 'درگاه',
        String(req.body.module || '').trim().toLowerCase() || 'custom',
        String(req.body.field1 || '').trim() || null,
        String(req.body.field2 || '').trim() || null,
        Number(req.body.group_id) || null,
        String(req.body.manager || '').trim() || null,
        String(req.body.test_url || '').trim() || null,
        String(req.body.pin || '').trim() || null,
        String(req.body.accounting_code || '').trim() || null,
        String(req.body.tx_rate || '0').replace(/[^0-9.]/g, '') || '0',
        String(req.body.max_amount || '0').replace(/[^0-9]/g, '') || '0',
        req.body.enabled !== 'off']
    );
    await audit(req, 'gateway_update', 'gateway', id);
    flash(res, 'success', 'درگاه به‌روزرسانی شد.');
    back(req, res, '/admin/gateways');
  } catch (err) { next(err); }
});

router.post('/gateways/:id/toggle', requirePerm('manage_settings'), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    await db.query('UPDATE payment_gateways SET enabled = NOT enabled, updated_at = NOW() WHERE id = $1', [id]);
    await audit(req, 'gateway_toggle', 'gateway', id);
    flash(res, 'success', 'وضعیت درگاه تغییر کرد.');
    back(req, res, '/admin/gateways');
  } catch (err) { next(err); }
});

router.post('/gateways/:id/delete', requirePerm('manage_settings'), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    await db.query('DELETE FROM payment_gateways WHERE id = $1', [id]);
    await audit(req, 'gateway_delete', 'gateway', id);
    flash(res, 'success', 'درگاه حذف شد.');
    back(req, res, '/admin/gateways');
  } catch (err) { next(err); }
});


router.post('/gateways/:id/test', requirePerm('manage_settings'), async (req, res, next) => {
  const id = Number(req.params.id);
  try {
    const gw = await db.one('SELECT * FROM payment_gateways WHERE id = $1', [id]);
    if (!gw) {
      flash(res, 'error', 'درگاه یافت نشد.');
      return back(req, res, '/admin/gateways');
    }
    let ok = Boolean(gw.enabled && gw.module && gw.field1);
    let message = ok ? 'تنظیمات درگاه کامل است.' : 'ماژول یا مرچنت کد تکمیل نشده است.';
    if (ok && gw.test_url) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 6000);
        const resp = await fetch(gw.test_url, { method: 'HEAD', signal: controller.signal });
        clearTimeout(timer);
        ok = resp.ok || resp.status < 500;
        message = 'پاسخ سرور درگاه: HTTP ' + resp.status;
      } catch (e) {
        ok = false;
        message = 'اتصال به سرور درگاه برقرار نشد: ' + e.message;
      }
    }
    await db.query(
      'UPDATE payment_gateways SET last_tested_at = NOW(), last_test_ok = $2, updated_at = NOW() WHERE id = $1',
      [id, ok]
    );
    await audit(req, 'gateway_test', 'gateway', id, { ok, message });
    flash(res, ok ? 'success' : 'error', message);
    back(req, res, '/admin/gateways');
  } catch (err) { next(err); }
});

// ---------------------------------------------------------- staged KYC
router.post('/kyc/:userId/stage', requirePerm('review_kyc'), async (req, res, next) => {
  try {
    const userId = Number(req.params.userId);
    const stage = Math.min(3, Math.max(1, Number(req.body.stage) || 1));
    const decision = ['approve', 'reject', 'resend'].includes(req.body.decision) ? req.body.decision : 'approve';
    const note = String(req.body.note || '').trim() || null;
    const stageStatus = decision === 'approve' ? 'approved' : (decision === 'reject' ? 'rejected' : 'pending');
    const column = 'kyc' + stage + '_status';

    await db.query(`UPDATE users SET ${column} = $2, updated_at = NOW() WHERE id = $1`, [userId, stageStatus]);
    if (decision === 'resend') {
      await db.query(
        "UPDATE kyc_docs SET status = 'pending', admin_note = COALESCE($3, admin_note) WHERE user_id = $1 AND stage = $2",
        [userId, stage, note]
      );
    } else {
      await db.query(
        'UPDATE kyc_docs SET status = $3, admin_note = COALESCE($4, admin_note), reviewed_by = $5, reviewed_at = NOW() WHERE user_id = $1 AND stage = $2',
        [userId, stage, stageStatus, note, req.user.id]
      );
    }

    const u = await db.one('SELECT kyc1_status, kyc2_status, kyc3_status FROM users WHERE id = $1', [userId]);
    const allApproved = u && u.kyc1_status === 'approved' && u.kyc2_status === 'approved' && u.kyc3_status === 'approved';
    if (allApproved) {
      await db.query("UPDATE users SET kyc_status = 'approved', kyc_stage = 3, level = GREATEST(level, 1) WHERE id = $1", [userId]);
    } else if (decision === 'reject') {
      await db.query("UPDATE users SET kyc_status = 'rejected', kyc_stage = $2 WHERE id = $1", [userId, stage]);
    } else {
      await db.query("UPDATE users SET kyc_status = 'pending', kyc_stage = $2 WHERE id = $1", [userId, stage]);
    }

    const titles = { approve: 'مدارک تایید شد', reject: 'مدارک رد شد', resend: 'ارسال مجدد مدارک' };
    const bodies = {
      approve: 'مرحله ' + stage + ' احراز هویت شما تایید شد.',
      reject: 'مرحله ' + stage + ' احراز هویت رد شد. ' + (note || ''),
      resend: 'لطفا مدارک مرحله ' + stage + ' را مجددا ارسال کنید. ' + (note || '')
    };
    await notify.create(userId, titles[decision], bodies[decision], decision === 'reject' ? 'error' : 'info').catch(() => {});
    await audit(req, 'kyc_stage_' + decision, 'kyc', userId, { stage, note });
    flash(res, 'success', 'وضعیت مرحله ' + stage + ' ثبت شد.');
    back(req, res, '/admin/kyc');
  } catch (err) { next(err); }
});

router.post('/kyc/doc/:id/review', requirePerm('review_kyc'), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const decision = req.body.decision === 'approve' ? 'approved' : 'rejected';
    const note = String(req.body.note || '').trim() || null;
    const doc = await db.one('SELECT * FROM kyc_docs WHERE id = $1', [id]);
    if (!doc) {
      flash(res, 'error', 'مدرک یافت نشد.');
      return back(req, res, '/admin/kyc');
    }
    await db.query(
      'UPDATE kyc_docs SET status = $2, admin_note = COALESCE($3, admin_note), reviewed_by = $4, reviewed_at = NOW() WHERE id = $1',
      [id, decision, note, req.user.id]
    );
    const stageNum = Math.min(3, Math.max(1, Number(doc.stage) || 2));
    const column = 'kyc' + stageNum + '_status';
    await db.query(`UPDATE users SET ${column} = $2, kyc_stage = GREATEST(kyc_stage, $3), updated_at = NOW() WHERE id = $1`,
      [doc.user_id, decision, stageNum]);
    const st = await db.one('SELECT kyc1_status, kyc2_status, kyc3_status FROM users WHERE id = $1', [doc.user_id]);
    if (decision === 'approved' && st && st.kyc1_status === 'approved' && st.kyc2_status === 'approved' && st.kyc3_status === 'approved') {
      await db.query("UPDATE users SET kyc_status = 'approved', level = GREATEST(level, 1) WHERE id = $1", [doc.user_id]);
    } else {
      await db.query("UPDATE users SET kyc_status = 'pending' WHERE id = $1 AND kyc_status <> 'approved'", [doc.user_id]);
    }
    await notify.create(doc.user_id, decision === 'approved' ? 'مدرک شما تایید شد' : 'مدرک شما رد شد',
      'مرحله ' + stageNum + ' احراز هویت: ' + (decision === 'approved' ? 'تایید شد.' : ('رد شد.' + (note ? ' علت: ' + note : ''))),
      decision === 'approved' ? 'success' : 'warning');
    await audit(req, 'kyc_doc_' + decision, 'kyc_doc', id, { user: doc.user_id, stage: doc.stage, note });
    flash(res, 'success', 'وضعیت مدرک ثبت شد.');
    back(req, res, '/admin/kyc');
  } catch (err) { next(err); }
});

// --------------------------------------------------------------- ticket
router.post('/tickets/:id/delete', requirePerm('manage_users'), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    await db.query('DELETE FROM ticket_messages WHERE ticket_id = $1', [id]);
    await db.query('DELETE FROM tickets WHERE id = $1', [id]);
    await audit(req, 'ticket_delete', 'ticket', id);
    flash(res, 'success', 'تیکت حذف شد.');
    back(req, res, '/admin/tickets');
  } catch (err) { next(err); }
});

// ------------------------------------------------------- user password
router.post('/users/:id/password', requirePerm('manage_users'), async (req, res, next) => {
  try {
    const sec = require('../lib/security');
    const userId = Number(req.params.id);
    const pass = String(req.body.password || '').trim();
    if (!userId || pass.length < 8) {
      flash(res, 'error', 'رمز عبور باید حداقل ۸ کاراکتر باشد.');
      return back(req, res, '/admin/users/' + userId);
    }
    await db.query('UPDATE users SET password_hash = $2, updated_at = NOW(), failed_logins = 0, locked_until = NULL WHERE id = $1', [userId, sec.hashPassword(pass)]);
    await db.query('UPDATE sessions SET revoked = TRUE WHERE user_id = $1 AND revoked = FALSE', [userId]).catch(() => {});
    await audit(req, 'user_password', 'user', userId);
    flash(res, 'success', 'رمز عبور کاربر تغییر کرد و نشست‌ها بسته شدند.');
    res.redirect('/admin/users/' + userId + '#password');
  } catch (err) { next(err); }
});

// ----------------------------------------------------------- user notes
router.post('/users/:id/notes', async (req, res, next) => {
  try {
    const userId = Number(req.params.id);
    const body = String(req.body.body || '').trim();
    if (!userId || !body) {
      flash(res, 'error', 'متن نوت خالی است.');
      return back(req, res, '/admin/users/' + userId);
    }
    await db.query('INSERT INTO user_notes (user_id, admin_id, body) VALUES ($1,$2,$3)', [userId, req.user.id, body.slice(0, 4000)]);
    await audit(req, 'user_note', 'user', userId);
    flash(res, 'success', 'نوت ثبت شد.');
    res.redirect('/admin/users/' + userId + '#notes');
  } catch (err) { next(err); }
});

router.post('/users/:id/notes/:noteId/delete', requirePerm('manage_users'), async (req, res, next) => {
  try {
    const userId = Number(req.params.id);
    await db.query('DELETE FROM user_notes WHERE id = $1 AND user_id = $2', [Number(req.params.noteId), userId]);
    await audit(req, 'user_note_delete', 'user', userId);
    flash(res, 'success', 'نوت حذف شد.');
    res.redirect('/admin/users/' + userId + '#notes');
  } catch (err) { next(err); }
});

module.exports = router;
