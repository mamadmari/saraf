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

module.exports = { create, notifyStaff, sendSms, unreadCount, list };