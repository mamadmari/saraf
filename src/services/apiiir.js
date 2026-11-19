'use strict';

const config = require('../config');

const BASE = config.apiIr.baseUrl;
const TOKEN = config.apiIr.token;

const FA_DIGITS = { '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4', '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9' };

function digits(value) {
  return String(value || '').replace(/[۰-۹]/g, function (d) { return FA_DIGITS[d] || d; }).replace(/\D/g, '');
}

function mobileNumber(value) {
  let d = digits(value);
  if (d.indexOf('0098') === 0) d = d.slice(4);
  else if (d.indexOf('98') === 0 && d.length === 12) d = d.slice(2);
  if (d.length === 10) d = '0' + d;
  return d;
}

function nationalCodeValid(value) {
  const code = digits(value);
  if (code.length !== 10) return false;
  if (/^(\d)\1{9}$/.test(code)) return false;
  const check = Number(code[9]);
  let sum = 0;
  for (let i = 0; i < 9; i++) sum += Number(code[i]) * (10 - i);
  const rem = sum % 11;
  return rem < 2 ? check === rem : check === 11 - rem;
}

function normalizeName(value) {
  return String(value || '')
    .replace(/[\u200c\u200f\u200e]/g, ' ')
    .replace(/ي/g, 'ی').replace(/ك/g, 'ک').replace(/ۀ/g, 'ه').replace(/أ|إ|آ/g, 'ا')
    .replace(/\s+/g, ' ')
    .trim();
}

function sameName(a, b) {
  const x = normalizeName(a);
  const y = normalizeName(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const sx = x.split(' ').filter(Boolean).sort().join(' ');
  const sy = y.split(' ').filter(Boolean).sort().join(' ');
  return sx === sy;
}

async function call(path, payload) {
  if (!TOKEN) {
    const err = new Error('کلید سرویس استعلام (API_IR_TOKEN) تنظیم نشده است.');
    err.code = 'NO_TOKEN';
    throw err;
  }
  const controller = new AbortController();
  const timer = setTimeout(function () { controller.abort(); }, 15000);
  try {
    const res = await fetch(BASE + path, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: 'Bearer ' + TOKEN
      },
      body: JSON.stringify(payload)
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch (e) { json = null; }
    if (!res.ok) {
      const err = new Error('سرویس استعلام پاسخ ' + res.status + ' داد');
      err.code = 'HTTP';
      err.status = res.status;
      err.body = String(text || '').slice(0, 300);
      throw err;
    }
    return json || { success: false, data: null, message: 'پاسخ نامعتبر از سرویس استعلام' };
  } finally {
    clearTimeout(timer);
  }
}

/** تطبیق کد ملی با شماره موبایل (شاهکار Lite) */
async function shahkarLite(nationalCode, mobile) {
  const out = await call('/api/sw1/ShahkarLite', {
    nationalCode: digits(nationalCode),
    mobile: mobileNumber(mobile)
  });
  return { ok: out.success === true, matched: out.data === true, message: out.message || '', code: out.code };
}

/** استعلام مشخصات کارت بانکی (نام صاحب کارت) */
async function cardInfo(cardNumber) {
  const out = await call('/api/sw1/CardInfo', { cardNumber: digits(cardNumber) });
  return { ok: out.success === true, name: (out.data && out.data.name) || null, message: out.message || '' };
}

/** شماره کارت به شبا */
async function cardToIban(cardNumber) {
  const out = await call('/api/sw1/CardToIban', { cardNumber: digits(cardNumber) });
  const d = out.data || {};
  return {
    ok: out.success === true,
    iban: d.iban ? String(d.iban).replace(/\s/g, '').toUpperCase() : null,
    name: d.name || null,
    bankName: d.bankName || null,
    message: out.message || ''
  };
}

/** تطبیق کد ملی با کارت بانکی */
async function cardMatch(nationalCode, birthDate, cardNumber) {
  const out = await call('/api/sw1/CardMatch', {
    nationalCode: digits(nationalCode),
    birthDate: String(birthDate || ''),
    cardNumber: digits(cardNumber)
  });
  return { ok: out.success === true, matched: out.data === true, message: out.message || '' };
}


/** ارسال کد OTP پیامکی (SmsOTP) — template: 0=کد، 1=کد ورود، 2=کد تایید، 3=رمز، 4=رمز ورود */
async function sendOtp(mobile, code, template) {
  const out = await call('/api/sw1/SmsOTP', {
    code: String(code),
    mobile: mobileNumber(mobile),
    template: Number(template == null ? 2 : template)
  });
  return { ok: out.success === true, message: out.message || '', code: out.code };
}

/** ارسال پیامک خدماتی (SendSms) */
async function sendSms(mobile, message) {
  const out = await call('/api/sw1/SendSms', {
    message: String(message || '').slice(0, 900),
    mobiles: [mobileNumber(mobile)]
  });
  return { ok: out.success === true, message: out.message || '', code: out.code };
}
module.exports = {
  digits, mobileNumber, nationalCodeValid, normalizeName, sameName,
  shahkarLite, cardInfo, cardToIban, cardMatch, sendOtp, sendSms,
  enabled: Boolean(TOKEN)
};