'use strict';

/**
 * ارسال پیامک/OTP با اولویت api.ir و در نبود آن پنل پیامکی قبلی (notify.sendSms).
 */

const config = require('../config');
const api = require('./apiiir');
const notify = require('./notify');

async function sendOtp(phone, code, template) {
  if (api.enabled) {
    try {
      const r = await api.sendOtp(phone, code, template);
      if (r.ok) { console.log('[sms] OTP sent via api.ir to', String(phone).slice(-4)); return { ok: true, via: 'apiiir' }; }
      console.warn('[sms] api.ir OTP failed:', r.message || r.code);
    } catch (e) {
      console.warn('[sms] api.ir OTP error:', e.message);
    }
  }
  const out = await notify.sendSms(phone, 'صراف: کد تایید شما ' + code);
  return { ok: !!(out && out.ok), via: 'fallback' };
}

async function sendText(phone, text) {
  if (api.enabled) {
    try {
      const r = await api.sendSms(phone, text);
      if (r.ok) return { ok: true, via: 'apiiir' };
    } catch (e) { /* fallback */ }
  }
  return notify.sendSms(phone, text);
}

module.exports = { sendOtp, sendText, enabled: api.enabled };
