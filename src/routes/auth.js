'use strict';
const pickView = require('../lib/view');

const express = require('express');
const db = require('../db');
const config = require('../config');
const security = require('../lib/security');
const rateLimit = require('../lib/rate-limit');
const auth = require('../middleware/auth');
const settings = require('../services/settings');
const notify = require('../services/notify');
const sms = require('../services/sms');
const telegram = require('../services/telegram');

const router = express.Router();

// فقط مسیرهای داخلی برای بازگشت مجاز هستند (جلوگیری از open redirect)
function safeNext(value, fallback) {
  const s = String(value || '').trim();
  if (!s || s.charAt(0) !== '/' || s.charAt(1) === '/' || s.charAt(1) === String.fromCharCode(92) || /[\r\n]/.test(s)) return fallback;
  return s;
}

function normalizePhone(input) {
  let value = String(input || '').trim().replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 1776));
  value = value.replace(/[\s-]/g, '');
  if (value.startsWith('+98')) value = '0' + value.slice(3);
  if (value.startsWith('0098')) value = '0' + value.slice(4);
  if (value.startsWith('98') && value.length === 12) value = '0' + value.slice(2);
  if (!/^09\d{9}$/.test(value)) return null;
  return value;
}

function normalizeEmail(input) {
  const value = String(input || '').trim().toLowerCase();
  if (!value) return null;
  if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(value)) return null;
  return value;
}

router.get('/login', async (req, res) => {
  if (req.user) return res.redirect('/account');
  res.render(pickView(res, 'login'), {
    title: 'ورود به حساب',
    next: safeNext(req.query.next, '/account'),
    phone: '',
    error: null,
    notice: null
  });
});

router.post('/login', async (req, res) => {
  const phone = normalizePhone(req.body.phone);
  const password = String(req.body.password || '');
  const next = safeNext(req.body.next, '/account');
  const limitKey = `login:${req.ip}`;
  const limit = rateLimit.hit(limitKey, 12, 10 * 60 * 1000);

  const fail = (message) => res.status(400).render(pickView(res, 'login'), {
    title: 'ورود به حساب', next, phone: req.body.phone || '', error: message, notice: null
  });

  if (!limit.ok) return fail('تلاش‌های ناموفق زیاد بوده است. چند دقیقه بعد دوباره تلاش کنید.');
  if (!phone) return fail('شماره موبایل معتبر نیست. نمونه: ۰۹۱۲۳۴۵۶۷۸۹');

  const user = await db.one('SELECT * FROM users WHERE phone = $1', [phone]);
  if (!user) return fail('شماره موبایل یا رمز عبور اشتباه است.');
  if (user.status === 'pending') return fail('این حساب هنوز تایید نشده است. کد پیامک را وارد کنید.');
  if (user.status !== 'active') return fail('حساب شما غیرفعال است. با پشتیبانی تماس بگیرید.');
  if (user.locked_until && new Date(user.locked_until) > new Date()) {
    return fail('حساب شما موقتاً قفل شده است. چند دقیقه بعد تلاش کنید.');
  }
  if (!security.verifyPassword(password, user.password_hash)) {
    const fails = Number(user.failed_logins || 0) + 1;
    if (fails >= 5) {
      await db.query("UPDATE users SET failed_logins = 0, locked_until = NOW() + INTERVAL '15 minutes' WHERE id = $1", [user.id]);
      await telegram.notify('login_failed', `قفل موقت حساب به دلیل ۵ تلاش ناموفق: ${phone}`);
      return fail('تعداد تلاش‌های ناموفق زیاد بود؛ حساب برای ۱۵ دقیقه قفل شد.');
    }
    await db.query('UPDATE users SET failed_logins = $2 WHERE id = $1', [user.id, fails]);
    return fail('شماره موبایل یا رمز عبور اشتباه است.');
  }
  if (user.failed_logins || user.locked_until) {
    await db.query('UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = $1', [user.id]);
  }

  if (user.totp_enabled) {
    const code = String(req.body.totp || '').trim();
    if (!code) {
      return res.render(pickView(res, 'login_totp'), {
        title: 'تایید دو مرحله‌ای', phone, password, next, error: null
      });
    }
    if (!security.verifyTotp(user.totp_secret, code)) {
      return res.status(400).render(pickView(res, 'login_totp'), {
        title: 'تایید دو مرحله‌ای', phone, password, next, error: 'کد تایید دو مرحله‌ای درست نیست.'
      });
    }
  }

  rateLimit.reset(limitKey);
  await auth.createSession(res, user.id, 'web', req);
  await db.query('UPDATE users SET last_login_at = NOW(), last_login_ip = $2 WHERE id = $1', [user.id, req.ip]);
  await notify.create(user.id, 'ورود موفق', 'حساب شما از یک دستگاه جدید وارد شد.', 'info');
  // staff members land in the admin panel directly
  if (auth.ADMIN_ROLES.includes(user.role)) {
    await auth.createSession(res, user.id, 'admin', req);
    const target = (!next || next === '/account') ? '/admin' : next;
    return res.redirect(target.startsWith('/') ? target : '/admin');
  }
  res.redirect(next.startsWith('/') ? next : '/account');
});

router.get('/register', async (req, res) => {
  if (req.user) return res.redirect('/account');
  res.render(pickView(res, 'register'), {
    title: 'ثبت‌نام', error: null, phone: '', full_name: '', national_id: '', email: '', referral: String(req.query.ref || '')
  });
});

/** Iranian national ID checksum */
function validNationalId(input) {
  const code = String(input || '').replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 1776)).replace(/\D/g, '');
  if (!/^\d{10}$/.test(code)) return null;
  if (/^(\d){9}$/.test(code)) return null;
  const check = Number(code[9]);
  let sum = 0;
  for (let i = 0; i < 9; i += 1) sum += Number(code[i]) * (10 - i);
  const rem = sum % 11;
  if (!((rem < 2 && check === rem) || (rem >= 2 && check === 11 - rem))) return null;
  return code;
}

router.post('/register', async (req, res) => {
  const phone = normalizePhone(req.body.phone);
  const fullName = String(req.body.full_name || '').trim();
  const nationalId = validNationalId(req.body.national_id);
  const password = String(req.body.password || '');
  const password2 = String(req.body.password2 || '');
  const referral = String(req.body.referral || '').trim().toUpperCase();
  const accepted = req.body.terms === 'on';

  const fail = (message) => res.status(400).render(pickView(res, 'register'), {
    title: 'ثبت‌نام', error: message, phone: req.body.phone || '',
    full_name: fullName, national_id: req.body.national_id || '', email: '', referral
  });

  const limit = rateLimit.hit(`register:${req.ip}`, 8, 30 * 60 * 1000);
  if (!limit.ok) return fail('تعداد تلاش‌ها زیاد است. لطفاً کمی بعد دوباره امتحان کنید.');
  if (!phone) return fail('شماره موبایل معتبر نیست. نمونه: ۰۹۱۲۳۴۵۶۷۸۹');
  if (fullName.length < 5) return fail('نام و نام خانوادگی را کامل وارد کنید.');
  if (!nationalId) return fail('کد ملی معتبر نیست؛ رقم‌های آن را دوباره بررسی کنید (کد ملی باید ۱۰ رقم و دارای رقم کنترلی صحیح باشد).');
  if (password.length < 8 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
    return fail('رمز عبور باید حداقل ۸ کاراکتر و شامل حرف و عدد باشد.');
  }
  if (password !== password2) return fail('رمز عبور و تکرار آن یکسان نیست.');
  if (!accepted) return fail('برای ثبت‌نام باید قوانین و مقررات را بپذیرید.');

  const existsPhone = await db.one('SELECT id, status FROM users WHERE phone = $1', [phone]);
  if (existsPhone && existsPhone.status !== 'pending') return fail('این شماره موبایل قبلاً ثبت شده است. وارد شوید.');
  const existsNational = await db.one('SELECT id FROM users WHERE national_id = $1 AND status <> $2', [nationalId, 'pending']);
  if (existsNational) return fail('این کد ملی قبلاً ثبت شده است.');

  let referrer = null;
  if (referral) {
    referrer = await db.one('SELECT id FROM users WHERE referral_code = $1', [referral]);
    if (!referrer) return fail('کد دعوت وارد شده معتبر نیست.');
  }

  let code = security.referralCode();
  for (let i = 0; i < 5; i += 1) {
    const dup = await db.one('SELECT 1 FROM users WHERE referral_code = $1', [code]);
    if (!dup) break;
    code = security.referralCode();
  }

  // the account stays inactive until the SMS code is confirmed
  const userId = existsPhone
    ? (await db.query(
        `UPDATE users SET full_name=$2, national_id=$3, password_hash=$4, referral_code=COALESCE(referral_code,$5),
                referred_by=COALESCE(referred_by,$6), updated_at=NOW() WHERE id=$1 RETURNING id`,
        [existsPhone.id, fullName, nationalId, security.hashPassword(password), code, referrer?.id || null]
      )).rows[0].id
    : (await db.one(
        `INSERT INTO users (phone, full_name, national_id, password_hash, referral_code, referred_by, status)
         VALUES ($1,$2,$3,$4,$5,$6,'pending') RETURNING id`,
        [phone, fullName, nationalId, security.hashPassword(password), code, referrer?.id || null]
      )).id;

  const otp = security.numericCode(6);
  await db.query(
    `INSERT INTO otp_codes (phone, code_hash, purpose, expires_at)
     VALUES ($1,$2,'register', NOW() + ($3 || ' seconds')::interval)`,
    [phone, security.sha256(otp), Math.max(180, config.otpTtlSeconds)]
  );
  sms.sendOtp(phone, otp, config.otpTemplate)
    .catch(function (e) { console.warn('[auth] OTP send failed for', phone, e && e.message); });

  res.render(pickView(res, 'verify'), {
    title: 'تایید شماره موبایل',
    phone,
    error: null,
    devCode: config.otpDevMode ? otp : null,
    bypassCode: config.otpBypass ? config.otpBypassCode : null,
    userId
  });
});

router.get('/verify', (req, res) => {
  const phone = normalizePhone(req.query.phone);
  if (!phone) return res.redirect('/register');
  res.render(pickView(res, 'verify'), { title: 'تایید شماره موبایل', phone, error: null, devCode: null, bypassCode: config.otpBypass ? config.otpBypassCode : null });
});

router.post('/verify', async (req, res) => {
  const phone = normalizePhone(req.body.phone);
  const code = String(req.body.code || '').trim();
  const fail = (message) => res.status(400).render(pickView(res, 'verify'), {
    title: 'تایید شماره موبایل', phone, error: message, devCode: null,
    bypassCode: config.otpBypass ? config.otpBypassCode : null
  });
  if (!phone) return res.redirect('/register');
  const limit = rateLimit.hit(`verify:${phone}`, 10, 10 * 60 * 1000);
  if (!limit.ok) return fail('تعداد تلاش زیاد است. چند دقیقه بعد تلاش کنید.');

  const row = await db.one(
    `SELECT * FROM otp_codes WHERE phone = $1 AND purpose = 'register' AND used = FALSE AND expires_at > NOW()
     ORDER BY id DESC LIMIT 1`,
    [phone]
  );
  const isBypass = config.otpBypass && String(config.otpBypassCode) && code === String(config.otpBypassCode);
  if (!isBypass && (!row || security.sha256(code) !== row.code_hash)) return fail('کد تایید نادرست یا منقضی شده است.');
  if (row) { await db.query('UPDATE otp_codes SET used = TRUE WHERE id = $1', [row.id]); }
  const user = await db.one(
    `UPDATE users SET status = 'active', last_login_at = NOW(), last_login_ip = $2, phone_verified = TRUE
     WHERE phone = $1 RETURNING *`,
    [phone, req.ip]
  );
  if (!user) return fail('حساب کاربری یافت نشد.');

  await notify.create(user.id, 'به صراف خوش آمدید', 'حساب شما ساخته شد. برای شروع، احراز هویت را تکمیل کنید.', 'success');
  await telegram.notify('new_user', `کاربر جدید ثبت‌نام کرد: ${phone}`);
  await notify.notifyStaff('ثبت‌نام جدید', `${user.full_name || ''} - ${phone}`, 'info');

  await auth.createSession(res, user.id, 'web', req);
  res.redirect('/account/kyc');
});

router.post('/verify/resend', async (req, res) => {
  const phone = normalizePhone(req.body.phone);
  if (!phone) return res.redirect('/register');
  const limit = rateLimit.hit(`resend:${phone}`, 3, 10 * 60 * 1000);
  const otp = security.numericCode(6);
  if (limit.ok) {
    await db.query(
      `INSERT INTO otp_codes (phone, code_hash, purpose, expires_at)
       VALUES ($1,$2,'register', NOW() + ($3 || ' seconds')::interval)`,
      [phone, security.sha256(otp), Math.max(180, config.otpTtlSeconds)]
    );
    try { await sms.sendOtp(phone, otp, config.otpTemplate); } catch (e) { console.warn('[auth] resend OTP failed', e.message); }
  }
  res.render(pickView(res, 'verify'), {
    title: 'تایید شماره موبایل', phone, error: limit.ok ? null : 'درخواست مجدد زیاد است.',
    devCode: config.otpDevMode && limit.ok ? otp : null,
    bypassCode: config.otpBypass ? config.otpBypassCode : null
  });
});

router.post('/logout', async (req, res) => {
  await auth.destroySession(req, res, 'web');
  res.redirect('/');
});

router.get('/forgot', (req, res) => {
  res.render(pickView(res, 'forgot'), { title: 'بازیابی رمز عبور', error: null, notice: null, phone: '', code: null });
});

router.post('/forgot', async (req, res) => {
  const phone = normalizePhone(req.body.phone);
  if (!phone) {
    return res.status(400).render(pickView(res, 'forgot'), {
      title: 'بازیابی رمز عبور', error: 'شماره موبایل معتبر نیست.', notice: null, phone: req.body.phone, code: null
    });
  }
  const limit = rateLimit.hit(`otp:${phone}`, 4, 10 * 60 * 1000);
  if (!limit.ok) {
    return res.status(429).render(pickView(res, 'forgot'), {
      title: 'بازیابی رمز عبور', error: 'درخواست‌های زیاد. چند دقیقه بعد تلاش کنید.', notice: null, phone, code: null
    });
  }
  const user = await db.one('SELECT id FROM users WHERE phone = $1', [phone]);
  const code = security.numericCode(6);
  if (user) {
    await db.query(
      `INSERT INTO otp_codes (phone, code_hash, purpose, expires_at)
       VALUES ($1, $2, 'reset', NOW() + ($3 || ' seconds')::interval)`,
      [phone, security.sha256(code), config.otpTtlSeconds]
    );
    await notify.sendSms(phone, `کد بازیابی رمز عبور صراف: ${code}`);
  }
  res.render(pickView(res, 'forgot'), {
    title: 'بازیابی رمز عبور',
    error: null,
    notice: 'اگر این شماره در سیستم ثبت شده باشد، کد بازیابی ارسال شد.',
    phone,
    code: config.otpDevMode ? code : null
  });
});

router.get('/reset', (req, res) => {
  res.render(pickView(res, 'reset'), { title: 'تعیین رمز عبور جدید', error: null, phone: String(req.query.phone || '') });
});

router.post('/reset', async (req, res) => {
  const phone = normalizePhone(req.body.phone);
  const code = String(req.body.code || '').trim();
  const password = String(req.body.password || '');
  const fail = (message) => res.status(400).render(pickView(res, 'reset'), {
    title: 'تعیین رمز عبور جدید', error: message, phone: req.body.phone || ''
  });
  if (!phone) return fail('شماره موبایل معتبر نیست.');
  if (password.length < 8) return fail('رمز عبور باید حداقل ۸ کاراکتر باشد.');

  const row = await db.one(
    `SELECT * FROM otp_codes WHERE phone = $1 AND purpose = 'reset' AND used = FALSE AND expires_at > NOW()
     ORDER BY id DESC LIMIT 1`,
    [phone]
  );
  if (!row || security.sha256(code) !== row.code_hash) return fail('کد بازیابی نادرست یا منقضی شده است.');

  await db.query('UPDATE otp_codes SET used = TRUE WHERE id = $1', [row.id]);
  await db.query('UPDATE users SET password_hash = $2, updated_at = NOW() WHERE phone = $1', [
    phone, security.hashPassword(password)
  ]);
  await db.query("UPDATE sessions SET revoked = TRUE WHERE user_id = (SELECT id FROM users WHERE phone = $1)", [phone]);
  res.render(pickView(res, 'login'), {
    title: 'ورود به حساب', next: '/account', phone, error: null, notice: 'رمز عبور شما تغییر کرد. اکنون وارد شوید.'
  });
});

// ------------------------------------------------------------ admin login
router.get('/admin/login', async (req, res) => {
  if (req.user && req.session?.kind === 'admin') return res.redirect('/admin');
  // اگر کاربر با حساب سایت (نقش کارمند) وارد شده باشد، بدون ورود دوباره به پنل می‌رود
  const webUser = req.webUser;
  if (webUser && auth.ADMIN_ROLES.includes(webUser.role)) {
    try {
      await auth.createSession(res, webUser.id, 'admin', req);
      return res.redirect(safeNext(req.query.next, config.adminPath));
    } catch (e) { /* در صورت خطا فرم ورود نمایش داده می‌شود */ }
  }
  res.render('admin/login', { title: 'ورود به پنل مدیریت', error: null, next: safeNext(req.query.next, config.adminPath) });
});

router.post('/admin/login', async (req, res) => {
  const identifier = String(req.body.identifier || '').trim();
  const password = String(req.body.password || '');
  const totp = String(req.body.totp || '').trim();
  const next = safeNext(req.body.next, config.adminPath);
  const limit = rateLimit.hit(`adminlogin:${req.ip}`, 20, 15 * 60 * 1000);

  const fail = (message) => res.status(400).render('admin/login', {
    title: 'ورود به پنل مدیریت', error: message, next, identifier
  });

  if (!limit.ok) return fail('تعداد تلاش‌های ناموفق زیاد است. ۱۵ دقیقه بعد دوباره تلاش کنید.');
  const phone = normalizePhone(identifier);
  const user = phone
    ? await db.one('SELECT * FROM users WHERE phone = $1', [phone])
    : await db.one('SELECT * FROM users WHERE lower(email) = lower($1)', [identifier]);

  if (!user || !auth.ADMIN_ROLES.includes(user.role)) return fail('اطلاعات ورود نامعتبر است.');
  if (!security.verifyPassword(password, user.password_hash)) return fail('اطلاعات ورود نامعتبر است.');
  if (user.totp_enabled) {
    if (!totp) return fail('کد تایید دو مرحله‌ای را وارد کنید.');
    if (!security.verifyTotp(user.totp_secret, totp)) return fail('کد دو مرحله‌ای درست نیست.');
  } else {
    const requireTotp = await settings.get('security.require_2fa_admin', true);
    if (requireTotp && user.role === 'superadmin') {
      return fail('برای مدیر ارشد فعال‌سازی تایید دو مرحله‌ای الزامی است. ابتدا از پنل کاربری آن را فعال کنید.');
    }
  }

  rateLimit.reset(`adminlogin:${req.ip}`);
  await auth.createSession(res, user.id, 'admin', req);
  // ورود ادمین، سشن سایت را هم می‌سازد تا صفحات حساب (مثل فعال‌سازی 2FA) قابل استفاده باشد
  await auth.createSession(res, user.id, 'web', req);
  await db.query('UPDATE users SET last_login_at = NOW(), last_login_ip = $2 WHERE id = $1', [user.id, req.ip]);
  await db.query(
    `INSERT INTO audit_log (actor_id, actor_role, action, ip) VALUES ($1, $2, 'admin_login', $3)`,
    [user.id, user.role, req.ip]
  );
  res.redirect(safeNext(next, config.adminPath));
});

router.post('/admin/logout', async (req, res) => {
  await auth.destroySession(req, res, 'admin');
  res.redirect('/admin/login');
});

module.exports = router;
module.exports.normalizePhone = normalizePhone;
module.exports.normalizeEmail = normalizeEmail;