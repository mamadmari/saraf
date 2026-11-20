'use strict';
const pickView = require('../lib/view');

const express = require('express');
const QRCode = require('qrcode');
const A = require('../lib/amount');
const db = require('../db');
const auth = require('../middleware/auth');
const security = require('../lib/security');
const wallet = require('../services/wallet');
const loyalty = require('../services/loyalty');
const matching = require('../services/matching');
const notify = require('../services/notify');
const telegram = require('../services/telegram');
const { upload, uploadGuard, verifyUpload } = require('../lib/upload');

const router = express.Router();

router.use(auth.requireUser);

router.get('/', async (req, res, next) => {
  try {
    const balances = await wallet.list(req.user.id);
    let total = 0n;
    let irtBalance = 0n;
    let cryptoValue = 0n;
    const cryptoThreshold = A.parse('1000');
    for (const row of balances) {
      const available = A.parse(row.available || 0);
      const value = A.mul(available, A.parse(row.irt_price || 0));
      if (row.symbol === 'IRT') irtBalance += available;
      else cryptoValue += value;
      total += value;
      row.available_big = available;
      row.value_big = value;
      row.has_balance = available > 0n;
    }
    const orders = await matching.userOrders(req.user.id, { limit: 10 });
    const trades = await matching.userTrades(req.user.id, 10);
    const unread = await notify.unreadCount(req.user.id);
    const kyc = await db.one(
      'SELECT * FROM kyc_requests WHERE user_id = $1 ORDER BY id DESC LIMIT 1',
      [req.user.id]
    );
    const markets = (await matching.markets()).slice(0, 4);
    const rc = await db.one('SELECT COUNT(*)::int AS c FROM users WHERE referred_by = $1', [req.user.id]).catch(() => null);
    const referralCount = rc ? rc.c : 0;
    const loyaltyData = await loyalty.account(req.user.id).catch(function () { return { account: null, credits: [] }; });
    const volume = await db.one(
      `SELECT COALESCE(SUM(notional),0) AS v, COUNT(*)::int AS c FROM trades
       WHERE (buyer_id = $1 OR seller_id = $1) AND created_at > NOW() - INTERVAL '30 days'`,
      [req.user.id]
    );
    res.render(res.locals.isMobileView ? 'mobile/account' : 'pages/dashboard', {
      title: 'داشبورد', balances, total, irtBalance, cryptoValue, loyalty: loyaltyData, hasCrypto: cryptoValue >= cryptoThreshold, orders, trades, unread, kyc, markets, referralCount,
      volume, page: 'account', active: 'dashboard'
    });
  } catch (err) { next(err); }
});


router.post('/bank-accounts', async (req, res, next) => {
  try {
    const api = require('../services/apiiir');
    const persian = require('../lib/persian');
    const fail = function (msg) { res.locals.setFlash('error', msg); return res.redirect('/account/profile#bank'); };
    const user = await db.one('SELECT national_id, birth_date, full_name, shahkar_status, card_number FROM users WHERE id = $1', [req.user.id]);
    if (!user.national_id || !user.birth_date) return fail('ابتدا مرحله ۱ احراز هویت (کد ملی، کارت و تاریخ تولد) را تکمیل کنید.');
    if (user.shahkar_status === 'mismatch') return fail('استعلام شاهکار حساب شما ناموفق بوده است؛ با پشتیبانی تماس بگیرید.');
    if (!user.full_name) return fail('نام و نام خانوادگی شما ثبت نشده است؛ ابتدا احراز هویت را کامل کنید.');

    const card = api.digits(req.body.card_number || '');
    if (!/^\d{16}$/.test(card)) return fail('شماره کارت باید ۱۶ رقم باشد.');
    const dup = await db.one('SELECT id FROM user_bank_accounts WHERE user_id = $1 AND card_number = $2', [req.user.id, card]);
    if (dup) return fail('این کارت قبلاً ثبت شده است.');

    let bank = null;
    try {
      bank = await api.cardToIban(card);
    } catch (e) {
      return fail('استعلام کارت بانکی انجام نشد (' + (e.message || 'خطای سرویس') + '). دوباره تلاش کنید.');
    }
    if (!bank.ok || !bank.iban) return fail('شماره کارت تایید نشد' + (bank.message ? ' (' + bank.message + ')' : '') + '.');
    const sheba = String(bank.iban).replace(/\s/g, '').toUpperCase();
    if (bank.name && !api.sameName(bank.name, user.full_name)) {
      return fail('این کارت به نام «' + bank.name + '» است؛ فقط کارت به نام خودتان مجاز است.');
    }
    const birthJalali = persian.gregorianToJalali(user.birth_date);
    if (birthJalali) {
      try {
        const m = await api.cardMatch(user.national_id, birthJalali, card);
        if (m.ok && m.matched === false) return fail('این کارت با کد ملی شما تطابق ندارد.');
      } catch (e) { /* در دسترس نبودن سرویس تطبیق مانع ثبت نیست */ }
    }
    // عنوان حساب خودکار از نام بانک ساخته می‌شود؛ برای کارت دوم به بعد شماره می‌گیرد
    const bankTitle = String(bank.bankName || '').trim() || 'حساب بانکی';
    const sameBank = await db.one('SELECT COUNT(*)::int AS c FROM user_bank_accounts WHERE user_id = $1 AND bank_name = $2', [req.user.id, bankTitle]);
    const label = sameBank && sameBank.c > 0 ? bankTitle + ' ' + (sameBank.c + 1) : bankTitle;
    const shebaDup = await db.one('SELECT id FROM user_bank_accounts WHERE user_id = $1 AND sheba = $2', [req.user.id, sheba]);
    if (shebaDup) return fail('این شبا قبلاً ثبت شده است.');

    await db.query(
      "INSERT INTO user_bank_accounts (user_id, label, card_number, sheba, holder_name, bank_name, verified_name, card_verified, status) VALUES ($1,$2,$3,$4,$5,$6,$5,TRUE,'approved')",
      [req.user.id, label, card, sheba, bank.name || user.full_name, bank.bankName || null]
    );
    if (String(user.card_number || '') === card) {
      await db.query('UPDATE users SET sheba = $2, updated_at = NOW() WHERE id = $1', [req.user.id, sheba]);
    }
    res.locals.setFlash('success', 'کارت تایید شد؛ شبا به‌صورت خودکار ثبت شد (' + sheba + ').');
    return res.redirect('/account/profile#bank');
  } catch (err) { next(err); }
});

router.post('/bank-accounts/:id/delete', async (req, res, next) => {
  try {
    await db.query('DELETE FROM user_bank_accounts WHERE id = $1 AND user_id = $2', [Number(req.params.id) || 0, req.user.id]);
    res.locals.setFlash('success', 'اطلاعات بانکی حذف شد.');
    return res.redirect('/account/profile#bank');
  } catch (err) { next(err); }
});
function luhn(card) {
  const digits = String(card).replace(/\D/g, '');
  if (!/^\d{16}$/.test(digits)) return false;
  let sum = 0;
  for (let i = 0; i < 16; i += 1) {
    let d = Number(digits[15 - i]);
    if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  return sum % 10 === 0;
}

function validSheba(iban) {
  const value = String(iban || '').replace(/\s/g, '').toUpperCase();
  if (!/^IR\d{24}$/.test(value)) return false;
  const rearranged = value.slice(4) + value.slice(0, 4);
  let remainder = 0;
  for (const ch of rearranged) {
    const part = /[A-Z]/.test(ch) ? String(ch.charCodeAt(0) - 55) : ch;
    for (const digit of part) remainder = (remainder * 10 + Number(digit)) % 97;
  }
  return remainder === 1;
}

router.get('/kyc', async (req, res, next) => {
  try {
    const user = await db.one('SELECT * FROM users WHERE id = $1', [req.user.id]);
    const docs = await db.many(
      'SELECT * FROM kyc_docs WHERE user_id = $1 ORDER BY id DESC LIMIT 10',
      [req.user.id]
    );
    const stageDoc = (stage) => docs.find((d) => Number(d.stage) === stage) || null;
    res.render(pickView(res, 'kyc'), {
      title: 'احراز هویت', user, docs,
      doc2: stageDoc(2), doc3: stageDoc(3),
      page: 'account', active: 'kyc'
    });
  } catch (err) { next(err); }
});

router.post('/kyc/stage1', async (req, res, next) => {
  try {
    const api = require('../services/apiiir');
    const back = function (msg) { res.locals.setFlash('error', msg); return res.redirect('/account/kyc'); };
    const nationalId = api.digits(req.body.national_id || req.user.national_id || '');
    const card = api.digits(req.body.card_number || '');
    const birthInput = String(req.body.birth_date || '').trim();
    const birth = require('../lib/persian').jalaliToGregorian(birthInput);
    if (!api.nationalCodeValid(nationalId)) return back('کد ملی معتبر نیست (۱۰ رقم با رقم کنترل صحیح).');
    if (!luhn(card)) return back('شماره کارت بانکی معتبر نیست (۱۶ رقم و مطابق الگوریتم بانکی).');
    if (!birth) return back('تاریخ تولد را به شمسی وارد کنید. نمونه: 1370/05/12');
    const persianLib = require('../lib/persian');
    const age = persianLib.ageYears(birth);
    if (age === null) return back('تاریخ تولد معتبر نیست.');
    if (age < persianLib.MIN_AGE) return back('برای احراز هویت باید حداقل ۱۸ سال داشته باشید.');
    if (age > persianLib.MAX_AGE) return back('حداکثر سن مجاز برای احراز هویت ۶۰ سال است.');

    // 1) استعلام کارت بانکی: نام صاحب کارت + شبا
    let bank = null;
    try {
      bank = await api.cardToIban(card);
    } catch (e) {
      await notify.notifyStaff('خطای استعلام کارت', 'کاربر ' + req.user.phone + ': ' + (e.message || ''), 'warning');
      return back('استعلام کارت بانکی انجام نشد (' + (e.message || 'خطای سرویس') + '). چند دقیقه بعد دوباره تلاش کنید.');
    }
    if (!bank.ok || !bank.iban) return back('شماره کارت تایید نشد' + (bank.message ? ' (' + bank.message + ')' : '') + '.');
    const sheba = String(bank.iban).replace(/\s/g, '').toUpperCase();
    if (!validSheba(sheba)) return back('شبای دریافتی از بانک معتبر نیست؛ لطفاً کارت دیگری ثبت کنید.');

    // 2) تطبیق کد ملی با کارت بانکی
    try {
      const m = await api.cardMatch(nationalId, birthInput, card);
      if (m.ok && m.matched === false) return back('شماره کارت به این کد ملی و تاریخ تولد تعلق ندارد.');
      if (m.ok && m.matched === true && bank.name && req.user.full_name && !api.sameName(bank.name, req.user.full_name)) {
        return back('صاحب کارت (' + bank.name + ') با نام حساب کاربری شما یکسان نیست.');
      }
    } catch (e) { /* اگر سرویس تطبیق کارت در دسترس نبود ادامه می‌دهیم */ }

    // 3) شاهکار لایت: تطبیق کد ملی با شماره موبایل
    let shahkar = 'error';
    try {
      const sh = await api.shahkarLite(nationalId, req.user.phone);
      if (sh.ok && sh.matched === false) {
        await db.query("UPDATE users SET shahkar_status = 'mismatch', shahkar_checked_at = NOW(), national_id = $2 WHERE id = $1", [req.user.id, nationalId]);
        await notify.notifyStaff('شاهکار ناموفق', 'کاربر ' + req.user.phone + ' با کد ملی ' + nationalId + ' تطبیق نداشت.', 'warning');
        return back('شماره موبایل شما با کد ملی تطابق ندارد؛ تا اصلاح اطلاعات، امکان استفاده از خدمات وجود ندارد. با پشتیبانی تماس بگیرید.');
      }
      shahkar = sh.ok && sh.matched ? 'matched' : 'error';
    } catch (e) {
      shahkar = 'error';
    }

    await db.query(
      `UPDATE users SET national_id = $2, card_number = $3, sheba = $4, birth_date = $5,
              shahkar_status = $6, shahkar_checked_at = NOW(),
              kyc1_status = 'approved', kyc_stage = GREATEST(kyc_stage, 1),
              level = GREATEST(level, 1), updated_at = NOW()
       WHERE id = $1`,
      [req.user.id, nationalId, card, sheba, birth.toISOString().slice(0, 10), shahkar]
    );
    if (bank.name) {
      await db.query("UPDATE users SET full_name = COALESCE(NULLIF(full_name, ''), $2) WHERE id = $1", [req.user.id, bank.name]);
    }
    await db.query(
      "INSERT INTO user_bank_accounts (user_id, label, card_number, sheba, holder_name, bank_name, verified_name, card_verified, status) " +
      "SELECT $1, 'حساب اصلی', $2, $3, $4, $5, $4, TRUE, 'approved' " +
      'WHERE NOT EXISTS (SELECT 1 FROM user_bank_accounts WHERE user_id = $1 AND card_number = $2)',
      [req.user.id, card, sheba, bank.name || null, bank.bankName || null]
    ).catch(function () {});
    await notify.create(req.user.id, 'احراز هویت - مرحله ۱ تایید شد',
      'کارت با شماره پایانی ' + card.slice(-4) + ' و شبا ' + sheba + ' به نام شما تایید شد. مرحله بعد: بارگذاری مدرک شناسایی.', 'success');
    await notify.notifyStaff('احراز هویت - مرحله ۱', req.user.phone + ' | ' + (bank.name || '') + ' | ' + sheba, 'info');
    await telegram.notify('new_kyc', `مرحله ۱ احراز هویت: ${req.user.phone}`);
    res.locals.setFlash(shahkar === 'matched' ? 'success' : 'info',
      shahkar === 'matched'
        ? 'کارت و شبا تایید شد و شماره موبایل با کد ملی تطبیق داده شد. مدرک شناسایی را بارگذاری کنید.'
        : 'اطلاعات کارت و شبا ثبت شد؛ استعلام شاهکار در دسترس نبود و توسط کارشناس بررسی می‌شود.');
    res.redirect('/account/kyc');
  } catch (err) { next(err); }
});

router.post('/kyc/stage2', uploadGuard(upload.single('doc')), verifyUpload, async (req, res, next) => {
  try {
    const kind = ['national_card', 'birth_certificate'].includes(req.body.kind) ? req.body.kind : 'national_card';
    if (!req.file) {
      res.locals.setFlash('error', 'تصویر مدرک را انتخاب کنید.');
      return res.redirect('/account/kyc');
    }
    const pending = await db.one("SELECT id FROM kyc_docs WHERE user_id = $1 AND stage = 2 AND status = 'pending'", [req.user.id]);
    if (pending) {
      res.locals.setFlash('error', 'مدرک شما در حال بررسی است.');
      return res.redirect('/account/kyc');
    }
    await db.query(
      `INSERT INTO kyc_docs (user_id, stage, kind, file) VALUES ($1, 2, $2, $3)`,
      [req.user.id, kind, '/uploads/' + req.file.filename]
    );
    await db.query(
      `UPDATE users SET kyc2_status = 'pending', kyc_stage = GREATEST(kyc_stage, 2), kyc_status = 'pending' WHERE id = $1`,
      [req.user.id]
    );
    await notify.notifyStaff('مدرک شناسایی جدید', `${req.user.phone} - در انتظار بررسی`, 'warning');
    await telegram.notify('new_kyc', `مرحله ۲ (مدرک) برای ${req.user.phone}`);
    res.locals.setFlash('success', 'مدرک ارسال شد و در صف بررسی اپراتور قرار گرفت.');
    res.redirect('/account/kyc');
  } catch (err) { next(err); }
});

router.post('/kyc/stage3', uploadGuard(upload.single('selfie')), verifyUpload, async (req, res, next) => {
  try {
    if (!req.file) {
      res.locals.setFlash('error', 'تصویر سلفی با مدرک را انتخاب کنید.');
      return res.redirect('/account/kyc');
    }
    if (req.user.kyc2_status !== 'approved') {
      res.locals.setFlash('error', 'ابتدا باید مدرک شناسایی شما تایید شود.');
      return res.redirect('/account/kyc');
    }
    const pending = await db.one("SELECT id FROM kyc_docs WHERE user_id = $1 AND stage = 3 AND status = 'pending'", [req.user.id]);
    if (pending) {
      res.locals.setFlash('error', 'سلفی شما در حال بررسی است.');
      return res.redirect('/account/kyc');
    }
    await db.query(
      `INSERT INTO kyc_docs (user_id, stage, kind, file) VALUES ($1, 3, 'selfie', $2)`,
      [req.user.id, '/uploads/' + req.file.filename]
    );
    await db.query("UPDATE users SET kyc3_status = 'pending', kyc_stage = GREATEST(kyc_stage, 3) WHERE id = $1", [req.user.id]);
    await notify.notifyStaff('سلفی احراز هویت جدید', `${req.user.phone} - در انتظار بررسی`, 'warning');
    await telegram.notify('new_kyc', `مرحله ۳ (سلفی) برای ${req.user.phone}`);
    res.locals.setFlash('success', 'سلفی ارسال شد و در صف بررسی قرار گرفت.');
    res.redirect('/account/kyc');
  } catch (err) { next(err); }
});

router.get('/security', async (req, res, next) => {
  try {
    const secrets = await db.one(
      'SELECT totp_secret, totp_enabled, anti_phishing FROM users WHERE id = $1',
      [req.user.id]
    );
    const sessions = await db.many(
      `SELECT id, ip, user_agent, created_at, last_seen, kind FROM sessions
       WHERE user_id = $1 AND revoked = FALSE AND expires_at > NOW() ORDER BY last_seen DESC`,
      [req.user.id]
    );
    let qr = null;
    if (req.query.setup2fa === '1' && !secrets.totp_enabled) {
      let secret = secrets.totp_secret;
      if (!secret) {
        secret = security.generateTotpSecret();
        await db.query('UPDATE users SET totp_secret = $2 WHERE id = $1', [req.user.id, secret]);
      }
      const uri = security.totpUri(secret, req.user.phone || req.user.email || String(req.user.id), 'Saraf');
      qr = { secret, uri, image: await QRCode.toDataURL(uri, { margin: 1, width: 220 }) };
    }
    res.render(pickView(res, 'security'), {
      title: 'امنیت حساب', secrets, sessions, qr, page: 'account', active: 'security',
      currentSessionId: req.session.id
    });
  } catch (err) { next(err); }
});

router.post('/security/password', async (req, res, next) => {
  try {
    const current = String(req.body.current || '');
    const next1 = String(req.body.password || '');
    const row = await db.one('SELECT password_hash FROM users WHERE id = $1', [req.user.id]);
    if (!security.verifyPassword(current, row.password_hash)) {
      res.locals.setFlash('error', 'رمز عبور فعلی درست نیست.');
      return res.redirect('/account/security');
    }
    if (next1.length < 8) {
      res.locals.setFlash('error', 'رمز عبور جدید باید حداقل ۸ کاراکتر باشد.');
      return res.redirect('/account/security');
    }
    await db.query('UPDATE users SET password_hash = $2, updated_at = NOW() WHERE id = $1', [
      req.user.id, security.hashPassword(next1)
    ]);
    await db.query('UPDATE sessions SET revoked = TRUE WHERE user_id = $1 AND id <> $2', [
      req.user.id, req.session.id
    ]);
    res.locals.setFlash('success', 'رمز عبور تغییر کرد. سایر دستگاه‌ها از حساب خارج شدند.');
    res.redirect('/account/security');
  } catch (err) { next(err); }
});

router.post('/security/2fa/enable', async (req, res, next) => {
  try {
    const code = String(req.body.code || '').trim();
    const row = await db.one('SELECT totp_secret FROM users WHERE id = $1', [req.user.id]);
    if (!row?.totp_secret || !security.verifyTotp(row.totp_secret, code)) {
      res.locals.setFlash('error', 'کد ۶ رقمی درست نیست. ساعت گوشی را بررسی کنید.');
      return res.redirect('/account/security?setup2fa=1');
    }
    await db.query('UPDATE users SET totp_enabled = TRUE WHERE id = $1', [req.user.id]);
    await notify.create(req.user.id, 'تایید دو مرحله‌ای فعال شد', 'از این پس برای ورود به حساب کد ۶ رقمی لازم است.', 'success');
    const backRaw = String(req.body.next || '');
    const dest = backRaw.charAt(0) === '/' && backRaw.charAt(1) !== '/' ? backRaw : '/account/security';
    res.locals.setFlash('success', backRaw ? 'تایید دو مرحله‌ای فعال شد؛ حالا می‌توانید وارد پنل مدیریت شوید.' : 'تایید دو مرحله‌ای فعال شد.');
    res.redirect(dest);
  } catch (err) { next(err); }
});

router.post('/security/2fa/disable', async (req, res, next) => {
  try {
    const password = String(req.body.password || '');
    const row = await db.one('SELECT password_hash FROM users WHERE id = $1', [req.user.id]);
    if (!security.verifyPassword(password, row.password_hash)) {
      res.locals.setFlash('error', 'رمز عبور درست نیست.');
      return res.redirect('/account/security');
    }
    await db.query('UPDATE users SET totp_enabled = FALSE, totp_secret = NULL WHERE id = $1', [req.user.id]);
    res.locals.setFlash('success', 'تایید دو مرحله‌ای غیرفعال شد.');
    res.redirect('/account/security');
  } catch (err) { next(err); }
});

router.post('/security/anti-phishing', async (req, res, next) => {
  try {
    const code = String(req.body.anti_phishing || '').trim().slice(0, 40);
    await db.query('UPDATE users SET anti_phishing = $2 WHERE id = $1', [req.user.id, code || null]);
    res.locals.setFlash('success', 'کد ضد فیشینگ ذخیره شد.');
    res.redirect('/account/security');
  } catch (err) { next(err); }
});

router.post('/security/sessions/:id/revoke', async (req, res, next) => {
  try {
    await db.query('UPDATE sessions SET revoked = TRUE WHERE id = $1 AND user_id = $2', [
      Number(req.params.id), req.user.id
    ]);
    res.locals.setFlash('success', 'آن دستگاه از حساب خارج شد.');
    res.redirect('/account/security');
  } catch (err) { next(err); }
});

router.post('/security/sessions/revoke-all', async (req, res, next) => {
  try {
    const keep = Number(req.session && req.session.id) || 0;
    await db.query('UPDATE sessions SET revoked = TRUE WHERE user_id = $1 AND id <> $2', [req.user.id, keep]);
    res.locals.setFlash('success', 'همه دستگاه‌های دیگر از حساب خارج شدند.');
    res.redirect('/account/security');
  } catch (err) { next(err); }
});

router.get('/profile', async (req, res, next) => {
  try {
    const user = await db.one('SELECT * FROM users WHERE id = $1', [req.user.id]);
    const secrets = await db.one('SELECT totp_enabled, anti_phishing FROM users WHERE id = $1', [req.user.id])
      .catch(function () { return { totp_enabled: false, anti_phishing: null }; });
    const refCount = (await db.one('SELECT COUNT(*)::int AS c FROM users WHERE referred_by = $1', [user.id])
      .catch(function () { return { c: 0 }; })).c;
    const refSum = (await db.one('SELECT COALESCE(SUM(amount), 0) AS s FROM referral_earnings WHERE referrer_id = $1', [req.user.id])
      .catch(function () { return { s: 0 }; })).s;
    const invitees = await db.many('SELECT id, phone, created_at FROM users WHERE referred_by = $1 ORDER BY id DESC LIMIT 20', [user.id])
      .catch(function () { return []; });
    const refLink = (process.env.PUBLIC_URL || 'https://saraf.nightmind.ir') + '/register?ref=' + encodeURIComponent(user.referral_code || '');
    const pendingKyc = ['kyc1_status', 'kyc2_status', 'kyc3_status'].some(function (k) { return user[k] === 'pending'; });
    const level = Number(user.kyc_stage || 0);
    let label = 'تایید نشده'; let cls = 'danger';
    if (user.kyc_status === 'rejected') { label = 'رد شده'; cls = 'danger'; }
    else if (pendingKyc) { label = 'در حال بررسی'; cls = ''; }
    else if (user.kyc_status === 'approved' || level > 0) { label = 'تایید شده'; cls = 'success'; }
    const bankAccounts = await db.many('SELECT * FROM user_bank_accounts WHERE user_id = $1 ORDER BY id DESC', [req.user.id])
      .catch(function () { return []; });
    const addressBook = await db.many('SELECT * FROM wallet_addresses WHERE user_id = $1 ORDER BY id DESC', [req.user.id])
      .catch(function () { return []; });
    const coinAssets = await db.many("SELECT symbol, name_fa, networks FROM assets WHERE symbol <> 'IRT' AND enabled = TRUE ORDER BY sort, id")
      .catch(function () { return []; });
    res.render(pickView(res, 'profile'), {
      title: 'حساب کاربری', user, secrets, refCount,
      refEarnings: Number(refSum || 0), invitees: invitees, refLink: refLink, bankAccounts: bankAccounts, addressBook: addressBook, coinAssets: coinAssets, kycStatus: { level: level, pending: pendingKyc, label: label, cls: cls },
      page: 'account', active: 'profile'
    });
  } catch (err) { next(err); }
});

router.post('/profile', async (req, res, next) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    if (email && !/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(email)) {
      res.locals.setFlash('error', 'ایمیل معتبر نیست.');
      return res.redirect('/account/profile');
    }
    if (email) {
      const dup = await db.one('SELECT id FROM users WHERE lower(email) = $1 AND id <> $2', [email, req.user.id]);
      if (dup) {
        res.locals.setFlash('error', 'این ایمیل برای حساب دیگری ثبت شده است.');
        return res.redirect('/account/profile');
      }
    }
    await db.query('UPDATE users SET email = $2, updated_at = NOW() WHERE id = $1', [req.user.id, email || null]);
    res.locals.setFlash('success', 'اطلاعات ذخیره شد.');
    res.redirect('/account/profile');
  } catch (err) { next(err); }
});

router.get('/notifications', async (req, res, next) => {
  try {
    const rows = await notify.list(req.user.id, 100);
    await db.query('UPDATE notifications SET read_at = NOW() WHERE user_id = $1 AND read_at IS NULL', [req.user.id]);
    res.render(pickView(res, 'notifications'), { title: 'اعلان‌ها', rows, page: 'account', active: 'notifications' });
  } catch (err) { next(err); }
});

module.exports = router;