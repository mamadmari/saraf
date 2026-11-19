'use strict';

const express = require('express');
const A = require('../lib/amount');
const persian = require('../lib/persian');
const db = require('../db');
const auth = require('../middleware/auth');
const wallet = require('../services/wallet');
const matching = require('../services/matching');
const prices = require('../services/prices');
const settings = require('../services/settings');
const notify = require('../services/notify');
const telegram = require('../services/telegram');
const monitoring = require('../services/monitoring');
const accounting = require('../services/accounting');
const openbanking = require('../services/openbanking');

const perms = require('../lib/permissions');

const router = express.Router();

router.use(auth.loadSession('admin'));
router.use(auth.adminAccess);

function flash(res, type, text) {
  res.locals.setFlash(type, text);
}

async function audit(req, action, targetType, targetId, meta) {
  await db.query(
    `INSERT INTO audit_log (actor_id, actor_role, action, target_type, target_id, meta, ip)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [req.user.id, req.user.role, action, targetType, targetId === null || targetId === undefined ? null : String(targetId),
      meta ? JSON.stringify(meta) : null, req.ip]
  );
}

// ------------------------------------------------------------ monitoring
router.get('/monitoring', async (req, res, next) => {
  try {
    const data = await monitoring.snapshot();
    res.render('admin/monitoring', {
      layout: 'admin', title: 'مانیتورینگ سیستم', active: 'monitoring', data, helpers: res.locals.helpers
    });
  } catch (err) { next(err); }
});

router.get('/monitoring/data', async (req, res, next) => {
  try {
    res.json({ ok: true, data: await monitoring.snapshot() });
  } catch (err) { next(err); }
});

// ---------------------------------------------------------------- groups
router.get('/groups', async (req, res, next) => {
  try {
    const rows = await db.many(
      `SELECT g.*,
              (SELECT COUNT(*)::int FROM users u WHERE u.group_id = g.id) AS users_count,
              (SELECT COUNT(*)::int FROM users u WHERE u.group_id = g.id AND u.status = 'active') AS active_users,
              (SELECT COUNT(*)::int FROM desk_orders d JOIN users u ON u.id = d.user_id
                WHERE u.group_id = g.id AND d.created_at::date = CURRENT_DATE) AS today_count,
              (SELECT string_agg(pg.title, ' , ') FROM payment_gateways pg
                WHERE pg.group_id = g.id AND pg.enabled) AS gateway_titles
       FROM user_groups g ORDER BY g.id DESC`
    );
    res.render('admin/groups', { layout: 'admin', title: 'گروه کاربری', active: 'groups', rows });
  } catch (err) { next(err); }
});

router.post('/groups', async (req, res, next) => {
  try {
    const ipList = String(req.body.ip_whitelist || '')
      .split(/[,\n\s]+/).map((s) => s.trim()).filter(Boolean);
    if (req.body.is_default === 'on') await db.query('UPDATE user_groups SET is_default = FALSE');
    const minDeposit = A.toDb(A.parse(req.body.min_deposit || req.body.min_amount || 0));
    if (req.body.apply_min_all === 'on') await db.query('UPDATE user_groups SET min_deposit = $1::numeric', [minDeposit]);
    await db.query(
      `INSERT INTO user_groups (name, min_amount, max_amount, gateway_enabled, manager, ip_whitelist, note,
              min_deposit, max_sum_without_kyc, voucher_enabled, pay_offline, pay_bank_transfer, pay_wallet,
              gateway_policy, fixed_gateway, auto_voucher_offline, is_default)
       VALUES ($1,$2::numeric,$3::numeric,$4,$5,$6::jsonb,$7,$8::numeric,$9::numeric,$10,$11,$12,$13,$14,$15,$16,$17)`,
      [String(req.body.name || '').trim() || 'گروه بدون نام',
        A.toDb(A.parse(req.body.min_amount || 0)),
        A.toDb(A.parse(req.body.max_amount || 0)),
        req.body.gateway_enabled === 'on',
        String(req.body.manager || '').trim() || null,
        JSON.stringify(ipList),
        String(req.body.note || '').trim() || null,
        minDeposit,
        A.toDb(A.parse(req.body.max_sum_without_kyc || 0)),
        req.body.voucher_enabled === 'on',
        req.body.pay_offline === 'on',
        req.body.pay_bank_transfer === 'on',
        req.body.pay_wallet === 'on',
        String(req.body.gateway_policy || 'enabled').trim(),
        req.body.fixed_gateway === 'on',
        req.body.auto_voucher_offline === 'on',
        req.body.is_default === 'on']
    );
    await audit(req, 'group_create', 'group', null, { name: req.body.name });
    flash(res, 'success', 'گروه کاربری ساخته شد.');
    res.redirect('/admin/groups');
  } catch (err) { next(err); }
});

router.post('/groups/:id', async (req, res, next) => {
  try {
    const ipList = String(req.body.ip_whitelist || '')
      .split(/[,\n\s]+/).map((s) => s.trim()).filter(Boolean);
    const gid = Number(req.params.id);
    if (req.body.is_default === 'on') await db.query('UPDATE user_groups SET is_default = FALSE WHERE id <> $1', [gid]);
    const minDeposit = A.toDb(A.parse(req.body.min_deposit || req.body.min_amount || 0));
    if (req.body.apply_min_all === 'on') await db.query('UPDATE user_groups SET min_deposit = $1::numeric', [minDeposit]);
    await db.query(
      `UPDATE user_groups SET name=$2, min_amount=$3::numeric, max_amount=$4::numeric,
              gateway_enabled=$5, manager=$6, ip_whitelist=$7::jsonb, note=$8,
              min_deposit=$9::numeric, max_sum_without_kyc=$10::numeric, voucher_enabled=$11,
              pay_offline=$12, pay_bank_transfer=$13, pay_wallet=$14, gateway_policy=$15,
              fixed_gateway=$16, auto_voucher_offline=$17, is_default=$18
       WHERE id=$1`,
      [gid,
        String(req.body.name || '').trim() || 'گروه بدون نام',
        A.toDb(A.parse(req.body.min_amount || 0)),
        A.toDb(A.parse(req.body.max_amount || 0)),
        req.body.gateway_enabled === 'on',
        String(req.body.manager || '').trim() || null,
        JSON.stringify(ipList),
        String(req.body.note || '').trim() || null,
        minDeposit,
        A.toDb(A.parse(req.body.max_sum_without_kyc || 0)),
        req.body.voucher_enabled === 'on',
        req.body.pay_offline === 'on',
        req.body.pay_bank_transfer === 'on',
        req.body.pay_wallet === 'on',
        String(req.body.gateway_policy || 'enabled').trim(),
        req.body.fixed_gateway === 'on',
        req.body.auto_voucher_offline === 'on',
        req.body.is_default === 'on']
    );
    flash(res, 'success', 'گروه به‌روزرسانی شد.');
    res.redirect('/admin/groups');
  } catch (err) { next(err); }
});

router.post('/groups/:id/delete', async (req, res, next) => {
  try {
    await db.query('UPDATE users SET group_id = NULL WHERE group_id = $1', [Number(req.params.id)]);
    await db.query('DELETE FROM user_groups WHERE id = $1', [Number(req.params.id)]);
    await audit(req, 'group_delete', 'group', req.params.id);
    flash(res, 'success', 'گروه حذف شد.');
    res.redirect('/admin/groups');
  } catch (err) { next(err); }
});

// ------------------------------------------------------------------ desk
const DESK_SIDE_LABEL = {
  // web desk writes side='sell' when the user sells to us (== buy_from_user)
  buy: 'فروش به کاربر',
  sell: 'خرید از کاربر', buy_from_user: 'خرید از کاربر', sell_to_user: 'فروش به کاربر' };

router.get('/desk', async (req, res, next) => {
  try {
    const status = ['pending', 'completed', 'canceled'].includes(req.query.status) ? req.query.status : null;
    const side = req.query.side === 'buy_from_user' ? 'buy_from_user' : 'sell_to_user';
    const userId = Number(req.query.user) || null;
    const q = String(req.query.q || '').trim();
    const sideList = side === 'buy_from_user' ? ['buy_from_user', 'sell'] : ['sell_to_user', 'buy'];
    const params = [sideList];
    let where = 'WHERE d.side = ANY($1)';
    if (status) { params.push(status); where += ' AND d.status = $' + params.length; }
    if (userId) { params.push(userId); where += ' AND d.user_id = $' + params.length; }
    if (q) {
      params.push('%' + q + '%');
      where += ' AND (u.phone ILIKE $' + params.length + ' OR u.full_name ILIKE $' + params.length +
        ' OR d.txid ILIKE $' + params.length + ' OR CAST(d.id AS TEXT) LIKE $' + params.length + ')';
    }
    const rows = await db.many(
      `SELECT d.*, a.symbol, a.name_fa, a.decimals, u.phone, u.full_name, u.email, u.kyc_status,
              adm.phone AS admin_phone
         FROM desk_orders d
         JOIN assets a ON a.id = d.asset_id
         LEFT JOIN users u ON u.id = d.user_id
         LEFT JOIN users adm ON adm.id = d.admin_id
         ${where}
        ORDER BY d.id DESC LIMIT 300`,
      params
    );
    const sum = await db.one(
      `SELECT COUNT(*)::int AS c, COALESCE(SUM(d.total), 0) AS total
         FROM desk_orders d LEFT JOIN users u ON u.id = d.user_id ${where}`,
      params
    );
    const statusRows = await db.many(
      "SELECT status, COUNT(*)::int AS c FROM desk_orders WHERE side = $1 GROUP BY status",
      [side]
    );
    const counts = { all: 0, pending: 0, completed: 0, canceled: 0 };
    statusRows.forEach(function (r) { counts[r.status] = r.c; counts.all += r.c; });
    const assets = await db.many("SELECT * FROM assets WHERE enabled = TRUE AND symbol <> 'IRT' ORDER BY sort");
    const filterUser = userId && userId > 0
      ? await db.one('SELECT id, phone, full_name FROM users WHERE id = $1', [userId]).catch(() => null)
      : null;
    res.render('admin/desk', {
      layout: 'admin',
      title: DESK_SIDE_LABEL[side],
      active: side === 'buy_from_user' ? 'desk-buy' : 'desk-sell',
      rows, assets, status, side, q, counts, sum, filterUser,
      sideLabel: DESK_SIDE_LABEL[side]
    });
  } catch (err) { next(err); }
});

router.get('/desk/:id(\\d+)', async (req, res, next) => {
  try {
    const order = await db.one(
      `SELECT d.*, a.symbol, a.name_fa, a.decimals, a.irt_price,
              u.id AS uid, u.phone, u.email, u.full_name, u.national_id, u.kyc_status,
              u.status AS user_status, u.created_at AS user_created_at, u.last_login_at, u.last_login_ip,
              u.withdraw_whitelist, adm.phone AS admin_phone, del.phone AS delivered_by_phone
         FROM desk_orders d
         JOIN assets a ON a.id = d.asset_id
         LEFT JOIN users u ON u.id = d.user_id
         LEFT JOIN users adm ON adm.id = d.admin_id
         LEFT JOIN users del ON del.id = d.delivered_by
        WHERE d.id = $1`,
      [Number(req.params.id)]
    );
    if (!order) {
      flash(res, 'error', 'سفارش یافت نشد.');
      return res.redirect('/admin/desk');
    }
    let stats = null;
    let cards = [];
    let notes = [];
    let registerIp = null;
    if (order.uid) {
      stats = await db.one(
        `SELECT COUNT(*)::int AS trades, COALESCE(SUM(notional), 0) AS volume
           FROM trades WHERE (buyer_id = $1 OR seller_id = $1) AND created_at > NOW() - INTERVAL '30 days'`,
        [order.uid]
      ).catch(() => null);
      const wl = Array.isArray(order.withdraw_whitelist) ? order.withdraw_whitelist : [];
      cards = wl.map(function (c) {
        if (typeof c === 'string') return { kind: 'card', value: c, title: null, status: 'فعال' };
        return {
          kind: c.type || c.kind || 'card',
          value: c.value || c.address || c.iban || c.card || '—',
          title: c.title || c.label || null,
          status: c.confirmed === false ? 'در انتظار تایید' : 'تایید شده'
        };
      });
      notes = await db.many(
        `SELECT n.*, adm.phone AS admin_phone FROM user_notes n
           LEFT JOIN users adm ON adm.id = n.admin_id
          WHERE n.user_id = $1 ORDER BY n.id DESC LIMIT 5`,
        [order.uid]
      ).catch(() => []);
      registerIp = await db.one(
        "SELECT ip FROM audit_log WHERE target_type = 'user' AND target_id = $1 AND action LIKE '%register%' ORDER BY id LIMIT 1",
        [order.uid]
      ).then(function (r) { return r ? r.ip : null; }).catch(() => null);
    }
    await audit(req, 'desk_view', 'desk', order.id, { user: order.uid }).catch(function () {});
    res.render('admin/desk_detail', {
      layout: 'admin',
      title: (DESK_SIDE_LABEL[order.side] || 'سفارش') + ' #' + order.id,
      active: order.side === 'buy_from_user' ? 'desk-buy' : 'desk-sell',
      order, stats, cards, notes, registerIp,
      sideLabel: DESK_SIDE_LABEL[order.side] || order.side
    });
  } catch (err) { next(err); }
});

router.post('/desk', async (req, res, next) => {
  try {
    const user = await db.one('SELECT id, phone FROM users WHERE phone = $1', [String(req.body.phone || '').trim()]);
    if (!user) {
      flash(res, 'error', 'کاربری با این شماره یافت نشد.');
      return res.redirect('/admin/desk?side=' + (req.body.side === 'buy_from_user' ? 'buy_from_user' : 'sell_to_user'));
    }
    const asset = await db.one('SELECT * FROM assets WHERE symbol = $1', [String(req.body.asset || '').toUpperCase()]);
    if (!asset) {
      flash(res, 'error', 'دارایی نامعتبر است.');
      return res.redirect('/admin/desk');
    }
    const amount = A.parse(req.body.amount);
    const rate = A.parse(req.body.rate || asset.irt_price || 0);
    if (amount <= 0n || rate <= 0n) {
      flash(res, 'error', 'مقدار و نرخ را درست وارد کنید.');
      return res.redirect('/admin/desk');
    }
    const total = A.mul(amount, rate);
    const fee = A.parse(req.body.fee || 0);
    const side = req.body.side === 'buy_from_user' ? 'buy_from_user' : 'sell_to_user';
    const created = await db.one(
      `INSERT INTO desk_orders (user_id, side, asset_id, amount, rate, total, fee, txid, note, admin_id,
                                network, wallet_address, pay_method, platform, ip)
       VALUES ($1,$2,$3,$4::numeric,$5::numeric,$6::numeric,$7::numeric,$8,$9,$10,$11,$12,$13,$14,$15)
       RETURNING id`,
      [user.id, side, asset.id, A.toDb(amount), A.toDb(rate), A.toDb(total), A.toDb(fee),
        String(req.body.txid || '').trim() || null, String(req.body.note || '').trim() || null, req.user.id,
        String(req.body.network || '').trim() || null,
        String(req.body.wallet_address || '').trim() || null,
        String(req.body.pay_method || '').trim() || null,
        String(req.body.platform || 'سایت').trim() || 'سایت',
        req.ip]
    );
    await audit(req, 'desk_create', 'desk', created && created.id, { user: user.id, side, amount: A.toDb(amount) });
    await telegram.notify('large_trade', 'سفارش حضوری ' + (side === 'buy_from_user' ? 'خرید از کاربر' : 'فروش به کاربر') +
      '\n' + user.phone + ' — ' + A.fa(amount, asset.decimals) + ' ' + asset.symbol);
    flash(res, 'success', 'سفارش حضوری ثبت شد.');
    res.redirect('/admin/desk?side=' + side);
  } catch (err) { next(err); }
});

async function settleDesk(req, res, next, mode) {
  try {
    const row = await db.one(
      `SELECT d.*, a.symbol, a.decimals FROM desk_orders d JOIN assets a ON a.id = d.asset_id WHERE d.id = $1`,
      [Number(req.params.id)]
    );
    if (!row || row.status !== 'pending') {
      flash(res, 'error', 'این سفارش قابل ' + (mode === 'confirm' ? 'تکمیل' : 'رد') + ' نیست.');
      return res.redirect('/admin/desk');
    }
    const isBuyFromUser = row.side === 'buy_from_user' || row.side === 'sell';
    if (!perms.can(req.user, 'manage_desk')) {
      flash(res, 'error', 'شما دسترسی مدیریت سفارش‌های خرید/فروش را ندارید.');
      return res.redirect('/admin/desk');
    }
    if (mode === 'confirm' && !isBuyFromUser && !perms.can(req.user, 'deliver_desk')) {
      flash(res, 'error', 'شما دسترسی ثبت تحویل را ندارید.');
      return res.redirect('/admin/desk/' + row.id);
    }
    const txid = String(req.body.txid || '').trim();
    const reason = String(req.body.reason || '').trim();
    const ourFee = A.parse(req.body.our_fee || 0);
    const ourCost = A.parse(req.body.our_cost || 0);
    const back = '/admin/desk/' + row.id;

    if (mode === 'reject') {
      if (isBuyFromUser && reason.length < 3) {
        flash(res, 'error', 'برای رد «خرید از کاربر» وارد کردن علت الزامی است.');
        return res.redirect(back);
      }
      // اگر کاربر برای این سفارش از کیف پول پرداخت کرده، مبلغ باید برگردد
      const paidByWallet = row.side === 'buy' || row.side === 'sell_to_user';
      await db.tx(async (client) => {
        if (paidByWallet) {
          const already = await client.query("SELECT 1 FROM ledger WHERE ref_id = $1 AND ref_type = 'desk_refund' LIMIT 1", [row.id]);
          if (!already.rowCount) {
            const irtRow = await client.query("SELECT id FROM assets WHERE symbol = 'IRT'");
            await wallet.credit(client, {
              userId: row.user_id, assetId: irtRow.rows[0].id, amount: A.parse(row.total), type: 'desk_refund', refType: 'desk_refund', refId: row.id,
              note: 'بازگشت مبلغ سفارش لغوشده #' + row.id
            });
          }
        }
        await client.query(
          "UPDATE desk_orders SET status='canceled', admin_id=$2, reject_reason=COALESCE(NULLIF($3,''), reject_reason), completed_at=NOW() WHERE id=$1 AND status='pending'",
          [row.id, req.user.id, reason]
        );
      });
      await notify.create(row.user_id, isBuyFromUser ? 'سفارش خرید از شما رد شد' : 'سفارش فروش به شما رد شد',
        'سفارش ' + A.fa(row.amount, row.decimals) + ' ' + row.symbol + ' رد شد.' + (reason ? ' علت: ' + reason : ''), 'warning');
      await audit(req, 'desk_reject', 'desk', row.id, { reason });
      flash(res, 'success', 'سفارش رد شد.');
      return res.redirect('/admin/desk?side=' + (isBuyFromUser ? 'buy_from_user' : 'sell_to_user'));
    }

    // «فروش به کاربر» یعنی تحویل رمزارز؛ تحویل فقط با هش تراکنش + کارمزد و بهای تمام‌شده
    if (!isBuyFromUser) {
      if (txid.length < 10) {
        flash(res, 'error', 'برای تحویل، هش تراکنش (TXID) را وارد کنید.');
        return res.redirect(back);
      }
      if (A.isZero(ourCost) && A.isZero(ourFee)) {
        flash(res, 'error', 'مبلغ کارمزد و بهای تمام‌شده (تتر) را وارد کنید.');
        return res.redirect(back);
      }
    }

    const irt = await db.one("SELECT id FROM assets WHERE symbol = 'IRT'");
    const total = A.parse(row.total);
    const amount = A.parse(row.amount);
    await db.tx(async (client) => {
      if (isBuyFromUser) {
        // خرید از کاربر: فقط افزایش موجودی تومانی (کاربر رمزارز را قبلاً به ما داده است)
        await wallet.credit(client, {
          userId: row.user_id, assetId: irt.id, amount: total, type: 'desk_buy', refType: 'income', refId: row.id,
          note: 'خرید از کاربر - واریز تومان سفارش #' + row.id
        });
      }
      await client.query(
        `UPDATE desk_orders SET status='completed', completed_at=NOW(), delivered_at=NOW(), delivered_by=$2,
                admin_id=$2, txid=COALESCE(NULLIF($3,''), txid), our_fee=$4::numeric, our_cost=$5::numeric, pay_status='paid'
          WHERE id=$1`,
        [row.id, req.user.id, txid, A.toDb(ourFee), A.toDb(ourCost)]
      );
    });
    await notify.create(row.user_id, isBuyFromUser ? 'خرید ارز از شما انجام شد' : 'فروش ارز به شما تحویل شد',
      isBuyFromUser
        ? 'سفارش #' + row.id + ': مبلغ ' + A.fa(total, 0) + ' تومان بابت ' + A.fixed(amount, row.decimals) + ' ' + row.symbol + ' به کیف پول شما اضافه شد.'
        : 'سفارش #' + row.id + ': ' + A.fixed(amount, row.decimals) + ' ' + row.symbol + ' تحویل شد.' + (txid ? ' هش: ' + txid : ''), 'success');
    await audit(req, 'desk_complete', 'desk', row.id, { txid: txid || null, our_cost: A.toDb(ourCost), our_fee: A.toDb(ourFee) });
    flash(res, 'success', isBuyFromUser ? 'سفارش تایید و مبلغ به کیف پول کاربر واریز شد.' : 'سفارش تحویل و ثبت شد.');
    res.redirect(back);
  } catch (err) {
    if (err.code === 'INSUFFICIENT_FUNDS') {
      flash(res, 'error', 'موجودی کاربر برای این سفارش کافی نیست.');
      return res.redirect('/admin/desk/' + req.params.id);
    }
    next(err);
  }
}
router.post('/desk/:id(\\d+)/confirm', (req, res, next) => settleDesk(req, res, next, 'confirm'));
router.post('/desk/:id(\\d+)/reject', (req, res, next) => settleDesk(req, res, next, 'reject'));
router.post('/desk/:id(\\d+)/complete', (req, res, next) => settleDesk(req, res, next, 'confirm'));
router.post('/desk/:id(\\d+)/cancel', (req, res, next) => settleDesk(req, res, next, 'reject'));

// ---------------------------------------------------------------- wallet
router.get('/wallet', async (req, res, next) => {
  try {
    const params = [];
    const where = ['1=1'];
    const q = String(req.query.q || '').trim();
    const type = String(req.query.type || '').trim();
    const asset = String(req.query.asset || '').trim().toUpperCase();
    if (q) { params.push('%' + q + '%'); where.push('u.phone ILIKE $' + params.length); }
    if (type) { params.push(type); where.push('l.type = $' + params.length); }
    if (asset) { params.push(asset); where.push('a.symbol = $' + params.length); }
    const userId = Number(req.query.user) || null;
    if (userId) { params.push(userId); where.push('l.user_id = $' + params.length); }

    const rows = await db.many(
      `SELECT l.*, a.symbol, a.decimals, u.phone, u.full_name,
              CASE WHEN l.note LIKE 'توسط %' THEN COALESCE((SELECT full_name FROM users WHERE phone = split_part(substring(l.note from 6), ' — ', 1)), split_part(substring(l.note from 6), ' — ', 1)) END AS by_admin,
              CASE WHEN l.note LIKE 'توسط %' THEN NULLIF(split_part(l.note, ' — ', 2), '') ELSE l.note END AS note_text
       FROM ledger l
       JOIN assets a ON a.id = l.asset_id JOIN users u ON u.id = l.user_id
       WHERE ${where.join(' AND ')} ORDER BY l.id DESC LIMIT 200`,
      params
    );
    const summary = await db.one(
      `SELECT COUNT(*)::int AS count FROM ledger l JOIN users u ON u.id=l.user_id JOIN assets a ON a.id=l.asset_id
       WHERE ${where.join(' AND ')}`, params
    );
    const assets = await db.many('SELECT id, symbol, decimals FROM assets ORDER BY sort');
    const types = await db.many('SELECT DISTINCT type FROM ledger ORDER BY type');
    const filterUser = userId ? await db.one('SELECT id, phone, full_name FROM users WHERE id = $1', [userId]).catch(() => null) : null;
    // جستجوی کاربر برای پنل تعدیل موجودی
    let userMatches = [];
    if (!userId && q) {
      userMatches = await db.many(
        `SELECT id, phone, full_name, status, kyc_status, level FROM users
          WHERE phone ILIKE $1 OR full_name ILIKE $1 ORDER BY (phone = $2) DESC, id DESC LIMIT 8`,
        ['%' + q + '%', q]
      ).catch(function () { return []; });
    }
    // موجودی یکپارچه و قابل برداشت محاسبه‌شده در پس‌زمینه (حاصل از فروش به صرافی)
    let balances = null;
    if (filterUser) {
      const irt = await db.one("SELECT id FROM assets WHERE symbol = 'IRT'");
      const row = await db.one(
        'SELECT available, locked FROM balances WHERE user_id = $1 AND asset_id = $2',
        [userId, irt.id]
      ).catch(function () { return null; });
      balances = {
        available: A.parse(row ? row.available : 0)
      };
      // موجودی «درگیر/در سفارش» نداریم؛ کل موجودی همان قابل استفاده است
      balances.total = balances.available;
    }
    // آخرین افزایش موجودی برای هشدار «به تازگی مبلغی اضافه شده»
    let lastCredit = null;
    if (filterUser) {
      const irtRow = await db.one("SELECT id FROM assets WHERE symbol = 'IRT'").catch(function () { return null; });
      if (irtRow) {
        const last = await db.one(
          'SELECT amount, created_at FROM ledger WHERE user_id = $1 AND asset_id = $2 AND amount > 0 ORDER BY id DESC LIMIT 1',
          [userId, irtRow.id]
        ).catch(function () { return null; });
        if (last) lastCredit = { amount: String(last.amount), at: new Date(last.created_at).toISOString() };
      }
    }
    if (filterUser) await audit(req, 'wallet_view', 'user', filterUser.id).catch(function () {});
    res.render('admin/wallet', {
      layout: 'admin', title: 'کیف پول کاربران', active: 'wallet', rows, assets, types, q, type, asset,
      totalCount: summary.count, filterUser, userId, balances, userMatches, lastCredit
    });
  } catch (err) { next(err); }
});

// --------------------------------------------------------------- pricing
router.get('/pricing', async (req, res, next) => {
  try {
    const assets = await db.many('SELECT * FROM assets ORDER BY sort, id');
    const cfg = await settings.get('pricing', {});
    res.render('admin/pricing', {
      layout: 'admin', title: 'مرکز قیمت‌گذاری', active: 'pricing', assets, cfg,
      priceState: prices.state
    });
  } catch (err) { next(err); }
});

router.post('/pricing/refresh', async (req, res, next) => {
  try {
    await prices.refresh();
    await audit(req, 'pricing_refresh', 'pricing', null);
    flash(res, 'success', 'قیمت‌ها از منابع به‌روزرسانی شد.');
    res.redirect('/admin/pricing');
  } catch (err) { next(err); }
});

router.post('/pricing/config', async (req, res, next) => {
  try {
    const patch = {
      auto_refresh: req.body.auto_refresh === 'on',
      refresh_seconds: Number(req.body.refresh_seconds) || 20,
      max_change_percent: Number(req.body.max_change_percent) || 15,
      usdt_toman: Number(String(req.body.usdt_toman || '0').replace(/,/g, '')) || 0
    };
    const current = await settings.get('pricing', {});
    await settings.set('pricing', Object.assign({}, current, patch));
    await prices.refresh().catch(function () {});
    flash(res, 'success', 'تنظیمات قیمت‌گذاری ذخیره شد.');
    res.redirect('/admin/pricing');
  } catch (err) { next(err); }
});

router.post('/pricing/:id', async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const source = String(req.body.price_source || '').trim().toUpperCase();
    const manual = String(req.body.manual_price || '').trim();
    if (manual) {
      const value = A.parse(manual);
      if (value <= 0n) {
        flash(res, 'error', 'قیمت دستی نامعتبر است.');
        return res.redirect('/admin/pricing');
      }
      await db.query("UPDATE assets SET irt_price = $2::numeric, price_source = 'MANUAL', enabled = $3 WHERE id = $1", [id, A.toDb(value), req.body.enabled === 'on']);
    } else {
      await db.query('UPDATE assets SET price_source = $2, enabled = $3 WHERE id = $1', [id, source || null, req.body.enabled === 'on']);
    }
    await audit(req, 'pricing_update', 'asset', id, { source, manual });
    flash(res, 'success', 'قیمت/منبع به‌روزرسانی شد.');
    res.redirect('/admin/pricing');
  } catch (err) { next(err); }
});

// ------------------------------------------------------------ accounting
router.get('/accounting', async (req, res, next) => {
  try {
    const from = String(req.query.from || '').trim() || null;
    const to = String(req.query.to || '').trim() || null;
    const [trial, pnl, entries, accounts, bankTx] = await Promise.all([
      accounting.trialBalance(from, to),
      accounting.profitAndLoss(from, to),
      accounting.recent(80),
      openbanking.accounts(),
      db.many(`SELECT t.*, b.title FROM bank_transactions t JOIN bank_accounts b ON b.id = t.bank_account_id
               ORDER BY t.id DESC LIMIT 60`)
    ]);
    const chart = Object.entries(accounting.ACCOUNTS).map(([code, name]) => ({ code, name }));
    res.render('admin/accounting', {
      layout: 'admin', title: 'حسابداری و بانکداری باز', active: 'accounting',
      trial, pnl, entries, accounts, bankTx, chart, from, to
    });
  } catch (err) { next(err); }
});

router.post('/accounting/bank', async (req, res, next) => {
  try {
    await openbanking.addAccount({
      title: String(req.body.title || '').trim() || 'حساب بانکی',
      bank_name: String(req.body.bank_name || '').trim(),
      iban: String(req.body.iban || '').trim().toUpperCase(),
      provider: String(req.body.provider || '').trim(),
      base_url: String(req.body.base_url || '').trim(),
      client_id: String(req.body.client_id || '').trim(),
      client_secret: String(req.body.client_secret || '').trim(),
      enabled: req.body.enabled === 'on'
    });
    await audit(req, 'bank_account_create', 'bank', null, { title: req.body.title });
    flash(res, 'success', 'حساب بانکی ثبت شد.');
    res.redirect('/admin/accounting');
  } catch (err) { next(err); }
});

router.post('/accounting/bank/:id/toggle', async (req, res, next) => {
  try {
    await openbanking.toggleAccount(Number(req.params.id), req.body.enabled === 'on');
    flash(res, 'success', 'وضعیت حساب تغییر کرد.');
    res.redirect('/admin/accounting');
  } catch (err) { next(err); }
});

router.post('/accounting/sync', async (req, res, next) => {
  try {
    const id = Number(req.body.account_id) || null;
    let result;
    if (id) {
      const acc = await db.one('SELECT * FROM bank_accounts WHERE id = $1', [id]);
      result = acc ? [await openbanking.syncAccount(acc)] : [{ ok: false, error: 'حساب یافت نشد' }];
    } else {
      result = await openbanking.syncAll();
    }
    const ok = result.find((r) => r.ok);
    if (ok) flash(res, 'success', `همگام‌سازی انجام شد: ${ok.inserted || 0} تراکنش جدید، ${ok.matched || 0} تطبیق.`);
    else flash(res, 'error', (result[0] && result[0].error) || 'هیچ حساب فعالی برای همگام‌سازی وجود ندارد.');
    res.redirect('/admin/accounting');
  } catch (err) { next(err); }
});

router.post('/accounting/entry', async (req, res, next) => {
  try {
    await db.tx(async (client) => {
      await accounting.post(client, {
        date: String(req.body.date || '').trim() || null,
        debit: String(req.body.debit || '').trim(),
        credit: String(req.body.credit || '').trim(),
        amount: req.body.amount,
        currency: String(req.body.currency || 'IRT').trim(),
        description: String(req.body.description || '').trim() || null,
        createdBy: req.user.id
      });
    });
    await audit(req, 'accounting_entry', 'accounting', null, { amount: req.body.amount });
    flash(res, 'success', 'سند حسابداری ثبت شد.');
    res.redirect('/admin/accounting');
  } catch (err) {
    if (err.message && err.message.includes('حساب')) {
      flash(res, 'error', err.message);
      return res.redirect('/admin/accounting');
    }
    next(err);
  }
});

// -------------------------------------------------------------- telegram
router.get('/telegram', async (req, res, next) => {
  try {
    const cfg = await telegram.config();
    res.render('admin/telegram', {
      layout: 'admin', title: 'اعلان‌های تلگرام', active: 'telegram', cfg, events: telegram.EVENTS
    });
  } catch (err) { next(err); }
});

router.post('/telegram', async (req, res, next) => {
  try {
    const events = {};
    for (const key of Object.keys(telegram.EVENTS)) events[key] = req.body['event_' + key] === 'on';
    await settings.set('telegram', {
      enabled: req.body.enabled === 'on',
      token: String(req.body.token || '').trim(),
      chat_ids: String(req.body.chat_ids || '').trim(),
      events
    });
    await audit(req, 'telegram_settings', 'settings', 'telegram');
    flash(res, 'success', 'تنظیمات تلگرام ذخیره شد.');
    res.redirect('/admin/telegram');
  } catch (err) { next(err); }
});

router.post('/telegram/test', async (req, res, next) => {
  try {
    const result = await telegram.test();
    if (result.ok) flash(res, 'success', 'پیام آزمایشی با موفقیت ارسال شد.');
    else flash(res, 'error', 'ارسال ناموفق: ' + (result.error || result.reason || 'بررسی تنظیمات'));
    res.redirect('/admin/telegram');
  } catch (err) { next(err); }
});

module.exports = router;
