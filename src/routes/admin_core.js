'use strict';

/**
 * Core policy page: the platform is online-only (no desk, no crypto wallet),
 * plus the USD rate policy (bonbast + margins) that feeds USDT and VUSD.
 */
const express = require('express');
const db = require('../db');
const auth = require('../middleware/auth');
const perms = require('../lib/permissions');
const settings = require('../services/settings');
const rates = require('../services/rates');
const prices = require('../services/prices');

const router = express.Router();
router.use(auth.loadSession('admin'));
router.use(auth.adminAccess);

function flash(res, type, text) { res.locals.setFlash(type, text); }
function requirePerm(permission) {
  return function (req, res, next) {
    if (!perms.can(req.user, permission)) {
      flash(res, 'error', 'شما دسترسی لازم را ندارید.');
      return res.redirect('/admin');
    }
    next();
  };
}

router.get('/', requirePerm('settings.general'), async function (req, res, next) {
  try {
    const features = Object.assign({ desk: false, crypto_wallet: false, auto_orders: true }, await settings.get('features', {}));
    const rateCfg = await rates.getSettings();
    const quote = await rates.prices(false).catch(function () { return { ok: false }; });
    const counts = await db.one(
      `SELECT (SELECT COUNT(*)::int FROM desk_orders) AS desk_orders,
              (SELECT COUNT(*)::int FROM voucher_codes) AS vouchers,
              (SELECT COUNT(*)::int FROM voucher_codes WHERE status = 'active') AS vouchers_active`
    );
    res.render('admin/core', {
      layout: 'admin', title: 'هسته و سیاست‌ها', active: 'core',
      features: features, rateCfg: rateCfg, quote: quote, counts: counts
    });
  } catch (err) { next(err); }
});

router.post('/features', requirePerm('settings.general'), async function (req, res, next) {
  try {
    const next = {
      desk: req.body.desk === 'on',
      crypto_wallet: req.body.crypto_wallet === 'on',
      auto_orders: req.body.auto_orders === 'on'
    };
    await settings.set('features', next);
    await db.query(
      "INSERT INTO audit_log (actor_id, actor_role, action, target_type, meta, ip) VALUES ($1,$2,'features_update','settings',$3,$4)",
      [req.user.id, req.user.role, JSON.stringify(next), req.ip]
    ).catch(function () {});
    flash(res, 'success', 'سیاست‌های هسته ذخیره شد.');
    res.redirect('/admin/core');
  } catch (err) { next(err); }
});

router.post('/rates', requirePerm('settings.general'), async function (req, res, next) {
  try {
    const next = await rates.saveSettings({
      enabled: req.body.enabled === 'on',
      usdt_margin: req.body.usdt_margin,
      voucher_margin: req.body.voucher_margin,
      cache_seconds: req.body.cache_seconds
    });
    await rates.applyAssetPrices();
    await prices.refresh().catch(function () {});
    flash(res, 'success', 'نرخ‌ها ذخیره شد: تتر +' + next.usdt_margin + ' / ووچر +' + next.voucher_margin + ' تومان روی نرخ بن‌بست.');
    res.redirect('/admin/core');
  } catch (err) { next(err); }
});

module.exports = router;