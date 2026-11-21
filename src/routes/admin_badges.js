'use strict';

/**
 * Live badge feed for the admin shell (polled every 10s by admin_foot.ejs)
 * and a friendly /admin/login entry point (the panel used to 404 there).
 */
const express = require('express');
const auth = require('../middleware/auth');
const counts = require('../middleware/adminCounts');
const db = require('../db');
const perms = require('../lib/permissions');

const router = express.Router();

router.use(auth.loadSession('admin'));

router.get('/login', function (req, res) {
  res.redirect('/login?next=' + encodeURIComponent('/admin'));
});

router.get('/api/badges', auth.adminAccess, async function (req, res, next) {
  try {
    if (!req.user) return res.status(401).json({ ok: false, error: 'auth' });
    const user = req.user;
    const data = await counts.get(true);
    const visible = {
      withdrawals: perms.can(user, 'withdrawals.view'),
      withdrawals_op1: perms.canAny(user, ['withdrawals.approve1', 'withdrawals.view']),
      withdrawals_op2: perms.canAny(user, ['withdrawals.approve2', 'finance.view']),
      withdrawals_payable: perms.can(user, 'withdrawals.pay'),
      finance_queue: perms.canAny(user, ['withdrawals.approve2', 'withdrawals.pay', 'finance.view']),
      compensation: perms.can(user, 'compensation.view'),
      crm_tasks: perms.can(user, 'crm.task_view'),
      crm_followups: perms.can(user, 'crm.followup'),
      campaigns: perms.canAny(user, ['campaigns.view', 'campaigns.send']),
      loyalty: perms.can(user, 'loyalty.view'),
      voucher_sales: perms.can(user, 'voucher.sell_approve'),
      vouchers_active: perms.can(user, 'voucher.view'),
      kyc: perms.canAny(user, ['kyc.view', 'kyc.review']),
      deposits: perms.can(user, 'deposits.view'),
      desk_sell: perms.canAny(user, ['desk.view_sell', 'desk.view']),
      desk_buy: perms.canAny(user, ['desk.view_buy', 'desk.view']),
      tickets: perms.can(user, 'tickets.view'),
      new_users: perms.can(user, 'users.view')
    };
    const out = {};
    Object.keys(data).forEach(function (key) {
      out[key] = visible[key] === false ? 0 : data[key];
    });
    const feed = await db.many(
      `SELECT id, title, body, kind, link, created_at FROM notifications
        WHERE user_id = $1 AND read_at IS NULL ORDER BY id DESC LIMIT 8`,
      [user.id]
    ).catch(function () { return []; });
    res.set('Cache-Control', 'no-store');
    res.json({ ok: true, counts: out, ts: Date.now(), unread: feed.length, items: feed });
  } catch (err) { next(err); }
});

router.post('/api/badges/read', auth.adminAccess, async function (req, res, next) {
  try {
    if (!req.user) return res.status(401).json({ ok: false });
    const ids = String(req.body.ids || '').split(',').map(Number).filter(Boolean);
    if (ids.length) {
      await db.query('UPDATE notifications SET read_at = NOW() WHERE user_id = $1 AND id = ANY($2::bigint[])', [req.user.id, ids]);
    } else {
      await db.query('UPDATE notifications SET read_at = NOW() WHERE user_id = $1 AND read_at IS NULL', [req.user.id]);
    }
    res.json({ ok: true });
  } catch (err) { next(err); }
});

module.exports = router;