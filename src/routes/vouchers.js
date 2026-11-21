'use strict';

/** Customer side of the USD voucher: list, redeem into the IRT wallet, or sell to us. */
const express = require('express');
const db = require('../db');
const auth = require('../middleware/auth');
const A = require('../lib/amount');
const vouchers = require('../services/vouchers');
const rates = require('../services/rates');

const router = express.Router();
router.use(auth.requireUser);

router.get('/', async function (req, res, next) {
  try {
    const rows = await db.many(
      `SELECT id, code, value_usd, status, issued_at, redeemed_at, sold_at, payout_amount, source
         FROM voucher_codes WHERE owner_id = $1 ORDER BY id DESC LIMIT 100`,
      [req.user.id]
    ).catch(function () { return []; });
    const sales = await db.many(
      'SELECT id, code, amount, status, reason, created_at FROM voucher_sales WHERE user_id = $1 ORDER BY id DESC LIMIT 20',
      [req.user.id]
    ).catch(function () { return []; });
    const price = await rates.prices(false).catch(function () { return { ok: false }; });
    const active = rows.filter(function (r) { return r.status === 'active'; });
    const activeUsd = active.reduce(function (sum, r) { return sum + Number(r.value_usd || 0); }, 0);
    res.render('pages/vouchers', {
      title: 'ووچر دلاری', rows: rows, sales: sales, price: price,
      activeUsd: activeUsd, page: 'wallet', active: 'vouchers'
    });
  } catch (err) { next(err); }
});

router.post('/redeem', async function (req, res, next) {
  try {
    const out = await vouchers.redeem(req.body.code, req.user.id, req.user.id);
    if (!out.ok) {
      res.locals.setFlash('error', out.message || 'کد قابل استفاده نیست.');
    } else {
      res.locals.setFlash('success', 'ووچر نقد شد و ' + A.fa(out.amount, 0) + ' تومان به کیف پول شما اضافه شد.');
    }
    res.redirect('/wallet/vouchers');
  } catch (err) { next(err); }
});

router.post('/sell', async function (req, res, next) {
  try {
    const out = await vouchers.requestSale(req.body.code, req.user.id);
    if (!out.ok) res.locals.setFlash('error', out.message || 'درخواست فروش ثبت نشد.');
    else res.locals.setFlash('success', 'درخواست فروش ثبت شد؛ پس از تایید، ' + A.fa(out.amount, 0) + ' تومان به کیف پول شما واریز می‌شود.');
    res.redirect('/wallet/vouchers');
  } catch (err) { next(err); }
});

module.exports = router;