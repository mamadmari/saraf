'use strict';
const pickView = require('../lib/view');

const express = require('express');
const A = require('../lib/amount');
const db = require('../db');
const auth = require('../middleware/auth');
const wallet = require('../services/wallet');
const settings = require('../services/settings');
const notify = require('../services/notify');
const telegram = require('../services/telegram');
const matching = require('../services/matching');
const { upload, uploadGuard, verifyUpload } = require('../lib/upload');
const security = require('../lib/security');
const rateLimit = require('../lib/rate-limit');

const router = express.Router();

router.use(auth.requireUser);

router.get('/', async (req, res, next) => {
  try {
    const rows = await wallet.list(req.user.id);
    const irtAsset = await db.one("SELECT id, decimals FROM assets WHERE symbol = 'IRT'");
    const irtRow = rows.find(function (r) { return r.symbol === 'IRT'; }) || {};
    const irt = {
      available: A.parse(irtRow.available || 0),
      locked: A.parse(irtRow.locked || 0)
    };
    irt.total = irt.available;
    const history = irtAsset ? await db.many(
      `SELECT l.*, a.symbol, a.decimals FROM ledger l JOIN assets a ON a.id = l.asset_id
        WHERE l.user_id = $1 AND l.asset_id = $2 ORDER BY l.id DESC LIMIT 30`,
      [req.user.id, irtAsset.id]
    ) : [];
    const pending = await db.one(
      `SELECT (SELECT COUNT(*)::int FROM deposits WHERE user_id = $1 AND status = 'pending') AS deposits,
              (SELECT COUNT(*)::int FROM withdrawals WHERE user_id = $1 AND status = 'pending') AS withdrawals`,
      [req.user.id]
    ).catch(function () { return { deposits: 0, withdrawals: 0 }; });
    res.render(pickView(res, 'wallet'), {
      title: 'کیف پول', irt, history, pending, page: 'wallet', active: 'wallet'
    });
  } catch (err) { next(err); }
});

router.get('/deposit', async (req, res, next) => {
  try {
    const features = Object.assign({ crypto_wallet: false }, await settings.get('features', {}).catch(function () { return {}; }));
    const rows = (await db.many('SELECT * FROM assets WHERE enabled = TRUE AND lbank_listed = TRUE ORDER BY sort, id'))
      .filter(function (r) { return features.crypto_wallet || r.symbol === 'IRT'; });
    const symbol = String(req.query.asset || 'IRT').toUpperCase();
    const asset = rows.find((r) => r.symbol === 'IRT');
    const payments = await settings.get('payments', {});
    const deposits = await db.many(
      `SELECT d.*, a.symbol FROM deposits d JOIN assets a ON a.id = d.asset_id
       WHERE d.user_id = $1 ORDER BY d.id DESC LIMIT 20`,
      [req.user.id]
    );
    const group = await db.one(
      'SELECT g.name, g.min_gateway_deposit FROM users u LEFT JOIN user_groups g ON g.id = u.group_id WHERE u.id = $1',
      [req.user.id]
    );
    const myBankAccounts = await db.many('SELECT * FROM user_bank_accounts WHERE user_id = $1 ORDER BY id DESC', [req.user.id]).catch(function () { return []; });
    res.render(pickView(res, 'deposit'), {
      title: 'واریز', rows, asset, payments, deposits, myBankAccounts, page: 'wallet', active: 'deposit',
      groupName: group?.name || null, minGateway: A.parse(group?.min_gateway_deposit || 0)
    });
  } catch (err) { next(err); }
});

router.post('/deposit', uploadGuard(upload.single('receipt')), verifyUpload, async (req, res, next) => {
  try {
    const limit = rateLimit.hit(`deposit:${req.user.id}`, 8, 10 * 60 * 1000);
    if (!limit.ok) {
      res.locals.setFlash('error', 'تعداد درخواست‌ها زیاد است. کمی بعد دوباره تلاش کنید.');
      return res.redirect('/wallet/deposit');
    }
    const sec2fa = await db.one('SELECT totp_enabled, totp_secret FROM users WHERE id = $1', [req.user.id]).catch(function () { return null; });
    if (sec2fa && sec2fa.totp_enabled) {
      const otp = String(req.body.totp || '').trim();
      if (!security.verifyTotp(sec2fa.totp_secret, otp)) {
        res.locals.setFlash('error', 'کد تایید دو مرحله‌ای (2FA) نادرست است.');
        return res.redirect('/wallet/withdraw?asset=' + String(req.body.asset || 'IRT').toUpperCase());
      }
    }
    const comp = await db.one('SELECT shahkar_status FROM users WHERE id = $1', [req.user.id]);
    if (comp && comp.shahkar_status === 'mismatch') {
      res.locals.setFlash('error', 'استعلام شاهکار حساب شما ناموفق بوده است (تطبیق کد ملی و موبایل). برای ادامه با پشتیبانی تماس بگیرید.');
      return res.redirect('/account/kyc');
    }
    const features = Object.assign({ crypto_wallet: false }, await settings.get('features', {}).catch(function () { return {}; }));
    const asset = await db.one('SELECT * FROM assets WHERE symbol = $1', [String(req.body.asset || '').toUpperCase()]);
    if (!features.crypto_wallet && asset && asset.symbol !== 'IRT') {
      res.locals.setFlash('error', 'واریز و برداشت رمزارز در حال حاضر فعال نیست؛ فقط تومان و ووچر دلاری.');
      return res.redirect(req.path === '/withdraw' ? '/wallet/withdraw' : '/wallet/deposit');
    }
    if (!asset) {
      res.locals.setFlash('error', 'رمزارز انتخاب شده معتبر نیست.');
      return res.redirect('/wallet/deposit');
    }
    const amount = A.parse(req.body.amount);
    if (amount <= 0n) {
      res.locals.setFlash('error', 'مبلغ واریز را درست وارد کنید.');
      return res.redirect('/wallet/deposit?asset=' + asset.symbol);
    }
    const method = ['card', 'crypto', 'gateway', 'bank_transfer'].includes(req.body.method) ? req.body.method : 'bank_transfer';
    const txHash = String(req.body.tx_hash || '').trim() || null;
    const fromAddress = String(req.body.from_address || '').trim() || null;
    const network = String(req.body.network || '').trim() || null;
    const receipt = req.file ? `/uploads/${req.file.filename}` : null;

    if (method === 'crypto' && !txHash) {
      res.locals.setFlash('error', 'برای واریز رمزارز، هش تراکنش (TxID) را وارد کنید.');
      return res.redirect('/wallet/deposit?asset=' + asset.symbol);
    }
    let payerCardId = Number(req.body.bank_account_id || 0);
    let payerAccount = null;
    if (asset.symbol === 'IRT' && (method === 'bank_transfer' || method === 'card')) {
      const me = await db.one('SELECT full_name FROM users WHERE id = $1', [req.user.id]);
      payerAccount = payerCardId ? await db.one("SELECT * FROM user_bank_accounts WHERE id = $1 AND user_id = $2 AND status = 'approved'", [payerCardId, req.user.id]) : null;
      if (!payerAccount) {
        res.locals.setFlash('error', 'واریز تومانی فقط از کارت ثبت‌شده و تاییدشده خودتان امکان‌پذیر است؛ ابتدا کارت را در حساب کاربری ثبت کنید.');
        return res.redirect('/wallet/deposit');
      }
      const norm = function (t) { return String(t || '').replace(/\s+/g, '').replace(/ي/g, 'ی').replace(/ك/g, 'ک'); };
      const cardName = payerAccount.verified_name || payerAccount.holder_name;
      if (!cardName || !me || !me.full_name || norm(cardName) !== norm(me.full_name)) {
        res.locals.setFlash('error', 'کارت واریزکننده باید به نام خود کاربر باشد.');
        return res.redirect('/wallet/deposit');
      }
    }
    if (method === 'card' && !receipt) {
      res.locals.setFlash('error', 'تصویر رسید پرداخت را بارگذاری کنید.');
      return res.redirect('/wallet/deposit?asset=' + asset.symbol);
    }

    const bankRef = String(req.body.bank_ref || '').trim() || null;
    const payerName = payerAccount ? (payerAccount.holder_name || null) : (String(req.body.payer_name || '').trim() || null);
    const payerCard = payerAccount ? payerAccount.card_number : (String(req.body.payer_card || '').trim() || null);
    const row = await db.one(
      `INSERT INTO deposits (user_id, asset_id, amount, method, tx_hash, from_address, network, receipt, bank_ref, payer_name, payer_card)
       VALUES ($1,$2,$3::numeric,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
      [req.user.id, asset.id, A.toDb(amount), method, txHash, fromAddress, network, receipt, bankRef, payerName, payerCard]
    );
    await notify.create(
      req.user.id,
      'درخواست واریز ثبت شد',
      `درخواست واریز ${A.group(amount, asset.decimals)} ${asset.symbol} ثبت شد و پس از بررسی تایید می‌شود.`,
      'info'
    );
    await telegram.notify('new_deposit',
      `کاربر ${req.user.phone}\nمبلغ: ${A.group(amount, asset.decimals)} ${asset.symbol}\nروش: ${method === 'card' ? 'کارت به کارت' : method === 'crypto' ? 'رمزارز' : 'درگاه'}`);
    await notify.notifyStaff('واریز جدید در انتظار بررسی', `کد واریز #${row.id} - ${A.group(amount, asset.decimals)} ${asset.symbol} - ${req.user.phone}`, 'warning');
    res.locals.setFlash('success', 'درخواست واریز ثبت شد. پس از تایید، موجودی شما افزایش می‌یابد.');
    res.redirect('/wallet');
  } catch (err) {
    if (err.status === 400) {
      res.locals.setFlash('error', err.message);
      return res.redirect('/wallet/deposit');
    }
    next(err);
  }
});

router.get('/withdraw', async (req, res, next) => {
  try {
    const features = Object.assign({ crypto_wallet: false }, await settings.get('features', {}).catch(function () { return {}; }));
    const rows = (await db.many('SELECT * FROM assets WHERE enabled = TRUE AND lbank_listed = TRUE ORDER BY sort, id'))
      .filter(function (r) { return features.crypto_wallet || r.symbol === 'IRT'; });
    const balances = await wallet.list(req.user.id);
    const symbol = String(req.query.asset || 'IRT').toUpperCase();
    const asset = rows.find((r) => r.symbol === 'IRT');
    const list = await db.many(
      `SELECT w.*, a.symbol, a.decimals FROM withdrawals w JOIN assets a ON a.id = w.asset_id
       WHERE w.user_id = $1 ORDER BY w.id DESC LIMIT 20`,
      [req.user.id]
    );
    const irtAsset = rows.find(function (x) { return x.symbol === 'IRT'; });
    const bankInfo = await db.one('SELECT sheba, card_number, full_name FROM users WHERE id = $1', [req.user.id]);
    const myBankAccounts = await db.many('SELECT * FROM user_bank_accounts WHERE user_id = $1 ORDER BY id DESC', [req.user.id]).catch(function () { return []; });
    res.render(pickView(res, 'withdraw'), {
      title: 'برداشت', rows, asset, balances, list, bankInfo, myBankAccounts, page: 'wallet', active: 'withdraw'
    });
  } catch (err) { next(err); }
});

router.post('/withdraw', async (req, res, next) => {
  try {
    const limit = rateLimit.hit(`withdraw:${req.user.id}`, 5, 30 * 60 * 1000);
    if (!limit.ok) {
      res.locals.setFlash('error', 'تعداد درخواست‌های برداشت زیاد است.');
      return res.redirect('/wallet/withdraw');
    }
    const comp = await db.one('SELECT shahkar_status FROM users WHERE id = $1', [req.user.id]);
    if (comp && comp.shahkar_status === 'mismatch') {
      res.locals.setFlash('error', 'استعلام شاهکار حساب شما ناموفق بوده است (تطبیق کد ملی و موبایل). برای ادامه با پشتیبانی تماس بگیرید.');
      return res.redirect('/account/kyc');
    }
    const features = Object.assign({ crypto_wallet: false }, await settings.get('features', {}).catch(function () { return {}; }));
    const asset = await db.one('SELECT * FROM assets WHERE symbol = $1', [String(req.body.asset || '').toUpperCase()]);
    if (!features.crypto_wallet && asset && asset.symbol !== 'IRT') {
      res.locals.setFlash('error', 'واریز و برداشت رمزارز در حال حاضر فعال نیست؛ فقط تومان و ووچر دلاری.');
      return res.redirect(req.path === '/withdraw' ? '/wallet/withdraw' : '/wallet/deposit');
    }
    if (!asset) {
      res.locals.setFlash('error', 'دارایی انتخاب شده معتبر نیست.');
      return res.redirect('/wallet/withdraw');
    }
    const amount = A.parse(req.body.amount);
    if (amount <= 0n) {
      res.locals.setFlash('error', 'مبلغ برداشت را درست وارد کنید.');
      return res.redirect('/wallet/withdraw?asset=' + asset.symbol);
    }
    const fee = A.parse(asset.withdraw_fee);
    if (amount <= fee) {
      res.locals.setFlash('error', 'مبلغ برداشت باید بیشتر از کارمزد باشد.');
      return res.redirect('/wallet/withdraw?asset=' + asset.symbol);
    }

    const isIrt = asset.symbol === 'IRT';
    if (isIrt) {
      // سقف برداشت تومان = مبلغ حاصل از فروش یا افزایش‌های «قابل برداشت» منهای برداشت‌های قبلی
      const allowed = await wallet.salesWithdrawable(req.user.id, asset.id);
      if (A.add(amount, fee) > allowed) {
        res.locals.setFlash('error', 'برداشت تومان فقط تا سقف موجودی قابل برداشت (حاصل از فروش یا افزایش قابل برداشت) امکان‌پذیر است. سقف فعلی: ' + A.fa(allowed, 0) + ' تومان');
        return res.redirect('/wallet/withdraw?asset=IRT');
      }
    }
    let iban = '';
    let cardNumber = '';
    if (isIrt) {
      const accId = Number(req.body.bank_account_id || 0);
      const acc = accId ? await db.one("SELECT * FROM user_bank_accounts WHERE id = $1 AND user_id = $2 AND status = 'approved'", [accId, req.user.id]) : null;
      if (!acc) {
        res.locals.setFlash('error', 'شماره کارت/شبا مقصد را از لیست حساب‌های تاییدشده انتخاب کنید.');
        return res.redirect('/wallet/withdraw');
      }
      const me = await db.one('SELECT full_name FROM users WHERE id = $1', [req.user.id]);
      const norm = function (t) { return String(t || '').replace(/\s+/g, '').replace(/ي/g, 'ی').replace(/ك/g, 'ک'); };
      const accName = acc.verified_name || acc.holder_name;
      if (me && me.full_name && accName && norm(accName) !== norm(me.full_name)) {
        res.locals.setFlash('error', 'حساب مقصد باید به نام خود کاربر باشد.');
        return res.redirect('/wallet/withdraw');
      }
      iban = String(acc.sheba || '').replace(/\s/g, '').toUpperCase();
      cardNumber = String(acc.card_number || '').replace(/[^0-9]/g, '');
      if (!/^IR\d{24}$/.test(iban)) {
        res.locals.setFlash('error', 'شبا حساب انتخاب‌شده معتبر نیست؛ اطلاعات بانکی را در حساب کاربری اصلاح کنید.');
        return res.redirect('/account/profile#bank');
      }
    }
    const address = String(req.body.address || '').trim();
    const network = String(req.body.network || '').trim();
    const memo = String(req.body.memo || '').trim();

    if (isIrt) {
      if (req.user.level < 1) {
        res.locals.setFlash('error', 'برای برداشت ریالی باید احراز هویت (سطح ۱) را تکمیل کنید.');
        return res.redirect('/account/kyc');
      }
    } else if (!address) {
      res.locals.setFlash('error', 'آدرس کیف پول مقصد را وارد کنید.');
      return res.redirect('/wallet/withdraw?asset=' + asset.symbol);
    }

    const net = A.sub(amount, fee);
    const result = await db.tx(async (client) => {
      const bal = await wallet.get(client, req.user.id, asset.id);
      if (bal.available < amount) {
        const err = new Error('موجودی کافی نیست');
        err.status = 400;
        throw err;
      }
      await wallet.move(client, req.user.id, asset.id, -amount, amount);
      await wallet.log(client, {
        userId: req.user.id, assetId: asset.id, amount: -amount,
        balanceAfter: (await wallet.get(client, req.user.id, asset.id)).available,
        type: 'withdraw_request', note: 'درخواست برداشت'
      });
      const row = await client.query(
        `INSERT INTO withdrawals (user_id, asset_id, amount, fee, net_amount, network, address, memo, iban, card_number)
         VALUES ($1,$2,$3::numeric,$4::numeric,$5::numeric,$6,$7,$8,$9,$10) RETURNING id`,
        [req.user.id, asset.id, A.toDb(amount), A.toDb(fee), A.toDb(net), network, address || null, memo || null, isIrt ? iban : null, isIrt ? cardNumber : null]
      );
      return row.rows[0];
    });

    await notify.create(
      req.user.id, 'درخواست برداشت ثبت شد',
      `درخواست برداشت ${A.group(amount, asset.decimals)} ${asset.symbol} ثبت شد و در صف بررسی است.`,
      'info'
    );
    await telegram.notify('new_withdrawal',
      `کاربر ${req.user.phone}\nمبلغ: ${A.group(amount, asset.decimals)} ${asset.symbol}\nمقصد: ${isIrt ? iban : address}`);
    await notify.notifyStaff('درخواست برداشت جدید', `${A.group(amount, asset.decimals)} ${asset.symbol} - ${req.user.phone}`, 'warning');
    res.locals.setFlash('success', 'درخواست برداشت ثبت شد و پس از بررسی کارشناس مالی پرداخت می‌شود.');
    res.redirect('/wallet');
  } catch (err) {
    if (err.status === 400) {
      res.locals.setFlash('error', err.message);
      return res.redirect('/wallet/withdraw');
    }
    next(err);
  }
});



router.post('/deposit/gateway', async (req, res, next) => {
  try {
    const amount = A.parse(req.body.amount);
    if (amount <= 0n) {
      res.locals.setFlash('error', 'مبلغ را درست وارد کنید.');
      return res.redirect('/wallet/deposit');
    }
    const irt = await db.one("SELECT id FROM assets WHERE symbol = 'IRT'");
    const callback = `${config.appUrl}/wallet/payment/callback`;
    const pay = await payments.createPayment({
      amountToman: A.toNumber(amount),
      description: `شارژ کیف پول - ${req.user.phone}`,
      mobile: req.user.phone,
      callbackUrl: callback
    });
    if (!pay.ok) {
      res.locals.setFlash('error', pay.error || 'ایجاد تراکنش درگاه ناموفق بود.');
      return res.redirect('/wallet/deposit');
    }
    const dep = await db.one(
      `INSERT INTO deposits (user_id, asset_id, amount, method, gateway_name, gateway_ref)
       VALUES ($1,$2,$3::numeric,'gateway',$4,$5) RETURNING id`,
      [req.user.id, irt.id, A.toDb(amount), pay.provider, pay.authority]
    );
    res.redirect(pay.redirectUrl);
  } catch (err) { next(err); }
});

router.get('/payment/callback', async (req, res, next) => {
  try {
    const authority = String(req.query.Authority || req.query.authority || req.query.id || req.query.trans_id || '').trim();
    const status = String(req.query.Status || req.query.status || 'OK').toUpperCase();
    if (!authority) {
      res.locals.setFlash('error', 'پارامترهای بازگشت درگاه نامعتبر است.');
      return res.redirect('/wallet');
    }
    const dep = await db.one('SELECT * FROM deposits WHERE gateway_ref = $1 AND user_id = $2', [authority, req.user.id]);
    if (!dep) {
      res.locals.setFlash('error', 'تراکنش یافت نشد.');
      return res.redirect('/wallet');
    }
    if (dep.status !== 'pending') {
      res.locals.setFlash('info', 'این تراکنش قبلاً بررسی شده است.');
      return res.redirect('/wallet');
    }
    if (status !== 'OK') {
      await db.query("UPDATE deposits SET status = 'rejected', admin_note = 'بازگشت ناموفق از درگاه' WHERE id = $1", [dep.id]);
      res.locals.setFlash('error', 'پرداخت لغو شد یا ناموفق بود.');
      return res.redirect('/wallet');
    }
    const verify = await payments.verifyPayment({
      provider: dep.gateway_name,
      authority,
      amountToman: A.toNumber(A.parse(dep.amount))
    });
    if (!verify.ok) {
      res.locals.setFlash('error', 'تایید پرداخت ناموفق بود: ' + (verify.error || ''));
      return res.redirect('/wallet');
    }
    await db.tx(async (client) => {
      await client.query(
        "UPDATE deposits SET status = 'confirmed', reviewed_at = NOW(), admin_note = $2 WHERE id = $1",
        [dep.id, 'درگاه - کد پیگیری ' + verify.refId]
      );
      await wallet.credit(client, {
        userId: dep.user_id, assetId: dep.asset_id, amount: dep.amount,
        type: 'deposit', refType: 'deposit', refId: dep.id, note: 'شارژ از درگاه'
      });
      await accounting.onDepositConfirmed(client, { id: dep.id, amount: dep.amount, asset: 'IRT' });
    });
    await notify.create(dep.user_id, 'شارژ موفق', 'پرداخت شما تایید و کیف پول شارژ شد.', 'success');
    await notify.notifyStaff('شارژ از درگاه', `${req.user.phone} - ${A.group(dep.amount, 0)} تومان`, 'success');
    res.locals.setFlash('success', 'پرداخت با موفقیت انجام شد و کیف پول شما شارژ شد.');
    res.redirect('/wallet');
  } catch (err) { next(err); }
});

module.exports = router;