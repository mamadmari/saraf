'use strict';

const settings = require('./settings');
const db = require('../db');

const EVENTS = {
  new_user: 'ثبت‌نام کاربر جدید',
  new_deposit: 'درخواست واریز',
  new_withdrawal: 'درخواست برداشت',
  new_kyc: 'درخواست احراز هویت',
  new_ticket: 'تیکت جدید',
  large_trade: 'معامله بزرگ',
  login_failed: 'ورود ناموفق',
  bank_sync: 'همگام‌سازی بانکی'
};

async function config() {
  const raw = await settings.get('telegram', {});
  return {
    enabled: Boolean(raw.enabled),
    token: String(raw.token || '').trim(),
    chat_ids: Array.isArray(raw.chat_ids)
      ? raw.chat_ids
      : String(raw.chat_ids || '').split(/[,\n\s]+/).filter(Boolean),
    events: raw.events || {},
    quiet_hours: Boolean(raw.quiet_hours)
  };
}

function escape(text) {
  return String(text || '').replace(/[*_`\[\]]/g, '');
}

async function sendTo(token, chatId, text) {
  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      parse_mode: 'HTML',
      disable_web_page_preview: true
    })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) {
    throw new Error(data.description || `telegram HTTP ${res.status}`);
  }
  return true;
}

async function send(text) {
  const cfg = await config();
  if (!cfg.token || !cfg.chat_ids.length) return { ok: false, reason: 'not-configured' };
  const results = [];
  for (const chatId of cfg.chat_ids) {
    try {
      await sendTo(cfg.token, chatId, text);
      results.push({ chatId, ok: true });
    } catch (err) {
      console.error('[telegram]', err.message);
      results.push({ chatId, ok: false, error: err.message });
    }
  }
  return { ok: results.some((r) => r.ok), results };
}

/**
 * Sends an operational notification to the admin channel.
 * @param {string} event key from EVENTS
 * @param {string} text html-safe message body
 */
async function notify(event, text) {
  try {
    const cfg = await config();
    if (!cfg.enabled) return { ok: false, reason: 'disabled' };
    if (cfg.events && cfg.events[event] === false) return { ok: false, reason: 'event-disabled' };
    // personal chat ids of admins (added later in the user panel)
    let extraIds = [];
    try {
      const rows = await db.many("SELECT telegram_chat_id FROM users WHERE telegram_chat_id IS NOT NULL AND role <> 'user'");
      extraIds = rows.map((r) => String(r.telegram_chat_id)).filter(Boolean);
    } catch (_) { extraIds = []; }
    const targets = Array.from(new Set([...cfg.chat_ids, ...extraIds]));
    const title = EVENTS[event] || event;
    const stamp = new Intl.DateTimeFormat('fa-IR', {
      timeZone: 'Asia/Tehran', dateStyle: 'short', timeStyle: 'short'
    }).format(new Date());
    const body = `<b>${escape(title)}</b>\n${text}\n<i>${escape(stamp)}</i>`;
    if (!cfg.token || !targets.length) return { ok: false, reason: 'not-configured' };
    const results = [];
    for (const chatId of targets) {
      try { await sendTo(cfg.token, chatId, body); results.push({ chatId, ok: true }); }
      catch (err) { results.push({ chatId, ok: false, error: err.message }); }
    }
    return { ok: results.some((r) => r.ok), results };
  } catch (err) {
    console.error('[telegram] notify failed:', err.message);
    return { ok: false, error: err.message };
  }
}

async function test() {
  const cfg = await config();
  if (!cfg.token) return { ok: false, error: 'توکن ربات ثبت نشده است.' };
  if (!cfg.chat_ids.length) return { ok: false, error: 'شناسه چت (Chat ID) ثبت نشده است.' };
  return send('<b>پیام آزمایشی صراف</b>\nاتصال ربات تلگرام با موفقیت برقرار است. ✅');
}


/** Send one message to a specific chat id (per-admin notifications). */
async function sendToChat(chatId, text) {
  const cfg = await config();
  if (!cfg.token || !chatId) return { ok: false, reason: 'not-configured' };
  try {
    await sendTo((cfg.token), chatId, text);
    return { ok: true };
  } catch (err) {
    console.error('[telegram:admin] failed:', err.message);
    return { ok: false, error: err.message };
  }
}

module.exports = {
  sendToChat, EVENTS, config, send, notify, test };