'use strict';

const db = require('../db');
const config = require('../config');

async function create(userId, title, body, kind = 'info') {
  try {
    await db.query(
      'INSERT INTO notifications (user_id, title, body, kind) VALUES ($1, $2, $3, $4)',
      [userId, title, body, kind]
    );
  } catch (err) {
    console.error('[notify] failed:', err.message);
  }
}

async function sendSms(phone, text) {
  if (!config.sms.provider || !config.sms.apiKey) {
    console.log(`[sms:dev] ${phone} -> ${text}`);
    return { ok: true, dev: true };
  }
  try {
    if (config.sms.provider === 'kavenegar') {
      const url = `https://api.kavenegar.com/v1/${config.sms.apiKey}/sms/send.json?receptor=${encodeURIComponent(phone)}&sender=${encodeURIComponent(config.sms.sender)}&message=${encodeURIComponent(text)}`;
      const res = await fetch(url);
      return { ok: res.ok };
    }
    if (config.sms.provider === 'smsir') {
      const res = await fetch('https://api.sms.ir/v1/send/bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': config.sms.apiKey },
        body: JSON.stringify({ lineNumber: config.sms.sender, messageText: text, mobiles: [phone] })
      });
      return { ok: res.ok };
    }
    console.log(`[sms:${config.sms.provider}] ${phone} -> ${text}`);
    return { ok: true };
  } catch (err) {
    console.error('[sms] failed:', err.message);
    return { ok: false, error: err.message };
  }
}

async function unreadCount(userId) {
  const row = await db.one(
    'SELECT COUNT(*)::int AS c FROM notifications WHERE user_id = $1 AND read_at IS NULL',
    [userId]
  );
  return row?.c || 0;
}

async function list(userId, limit = 30) {
  return db.many(
    'SELECT * FROM notifications WHERE user_id = $1 ORDER BY id DESC LIMIT $2',
    [userId, limit]
  );
}

function latin(value) {
  return String(value == null ? '' : value).replace(/[۰-۹]/g, function (ch) { return String(ch.charCodeAt(0) - 1776); });
}

/** In-site notification for every staff member (admins, finance, support). */
async function notifyStaff(title, body, kind = 'warning') {
  try {
    await db.query(
      `INSERT INTO notifications (user_id, title, body, kind)
       SELECT id, $1, $2, $3 FROM users
       WHERE role IN ('support', 'finance', 'admin', 'superadmin') AND status = 'active'`,
      [latin(title), latin(body), kind]
    );
  } catch (err) {
    console.error('[notify] staff failed:', err.message);
  }
}


/**
 * Notify every active staff member who holds a permission (finance payout, CRM follow-up, ...).
 * Writes one in-app notification per admin and mirrors it to their Telegram chat id.
 */
async function notifyPermission(permission, title, body, kind = 'warning', link = null) {
  try {
    const perms = require('../lib/permissions');
    const telegram = require('./telegram');
    const rows = await db.many(
      "SELECT id, role, permissions, permissions_deny, telegram_chat_id FROM users WHERE role IN ('support','finance','admin','superadmin') AND status = 'active'"
    );
    const targets = rows.filter(function (r) {
      return perms.can({ role: r.role, permissions: r.permissions || {}, permissions_deny: r.permissions_deny || {} }, permission);
    });
    for (const row of targets) {
      await db.query(
        'INSERT INTO notifications (user_id, title, body, kind, link, audience) VALUES ($1,$2,$3,$4,$5,$6)',
        [row.id, latin(title), latin(body), kind, link, permission]
      ).catch(function () {});
      if (row.telegram_chat_id) await telegram.sendToChat(row.telegram_chat_id, '<b>' + escapeHtml(title) + '</b>\n' + escapeHtml(body));
    }
    return targets.length;
  } catch (err) {
    console.error('[notify] permission failed:', err.message);
    return 0;
  }
}

function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>]/g, function (ch) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[ch]; });
}

module.exports = {
  notifyPermission, create, notifyStaff, sendSms, unreadCount, list };