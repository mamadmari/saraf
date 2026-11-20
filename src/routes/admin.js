'use strict';

const express = require('express');
const A = require('../lib/amount');
const db = require('../db');
const auth = require('../middleware/auth');
const wallet = require('../services/wallet');
const matching = require('../services/matching');
const prices = require('../services/prices');
const settings = require('../services/settings');
const notify = require('../services/notify');
const accounting = require('../services/accounting');
const telegram = require('../services/telegram');

const perms = require('../lib/permissions');
const auditText = require('../lib/auditText');
const { upload, uploadGuard, verifyUpload } = require('../lib/upload');

function requirePerm(permission) {
  return (req, res, next) => {
    if (!perms.can(req.user, permission)) {
      res.locals.setFlash('error', 'شما دسترسی لازم برای این عملیات را ندارید.');
      return res.redirect(req.get('referer') || '/admin');
    }
    next();
  };
}

const router = express.Router();

router.use(auth.loadSession('admin'));
router.use(auth.adminAccess);

const PAGE_SIZE = 25;

async function audit(req, action, targetType = null, targetId = null, meta = null) {
  await db.query(
    `INSERT INTO audit_log (actor_id, actor_role, action, target_type, target_id, meta, ip)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [req.user.id, req.user.role, action, targetType, targetId === null ? null : String(targetId),
      meta ? JSON.stringify(meta) : null, req.ip]
  );
}

function page(req) {
  const p = Math.max(1, Number(req.query.page) || 1);
  return { page: p, offset: (p - 1) * PAGE_SIZE, limit: PAGE_SIZE };
}

function flash(res, type, text) {
  res.locals.setFlash(type, text);
}

router.get('/', async (req, res, next) => {
  try {
    const [users, newUsers, trades, volume, pendingKyc, pendingDeposits, pendingWithdrawals, openTickets] = await Promise.all([
      db.one("SELECT COUNT(*)::int AS c FROM users WHERE role = 'user'"),
      db.one("SELECT COUNT(*)::int AS c FROM users WHERE created_at > NOW() - INTERVAL '7 days'"),
      db.one('SELECT COUNT(*)::int AS c FROM trades'),
      db.one("SELECT COALESCE(SUM(notional),0) AS v FROM trades WHERE created_at > NOW() - INTERVAL '24 hours'"),
      db.one("SELECT COUNT(*)::int AS c FROM kyc_requests WHERE status = 'pending'"),
      db.one("SELECT COUNT(*)::int AS c FROM deposits WHERE status = 'pending'"),
      db.one("SELECT COUNT(*)::int AS c FROM withdrawals WHERE status = 'pending'"),
      db.one("SELECT COUNT(*)::int AS c FROM tickets WHERE status <> 'closed'")
    ]);
    const feeRows = await db.many(
      `SELECT a.symbol, SUM(l.amount) AS total FROM ledger l JOIN assets a ON a.id = l.asset_id
       WHERE l.type = 'fee' GROUP BY a.symbol`
    );
    const recentUsers = await db.many(
      "SELECT id, phone, email, level, kyc_status, status, created_at FROM users WHERE role = 'user' ORDER BY id DESC LIMIT 8"
    );
    const recentTrades = await db.many(
      `SELECT t.*, m.symbol FROM trades t JOIN markets m ON m.id = t.market_id ORDER BY t.id DESC LIMIT 10`
    );
    const staffNotifications = await db.many(
      'SELECT * FROM notifications WHERE user_id = $1 ORDER BY id DESC LIMIT 8', [req.user.id]
    ).catch(function () { return []; });
    res.render('admin/dashboard', {
      layout: 'admin', title: 'داشبورد مدیریت', active: 'dashboard',
      stats: {
        users: users.c, newUsers: newUsers.c, trades: trades.c, volume: A.parse(volume.v),
        pending: pendingKyc.c + pendingDeposits.c + pendingWithdrawals.c + openTickets.c
      },
      counts: { kyc: pendingKyc.c, deposits: pendingDeposits.c, withdrawals: pendingWithdrawals.c, tickets: openTickets.c },
      feeRows, recentUsers, recentTrades, staffNotifications, priceState: prices.state
    });
  } catch (err) { next(err); }
});

router.get('/users', async (req, res, next) => {
  try {
    const { page: p, offset, limit } = page(req);
    const q = String(req.query.q || '').trim();
    const status = String(req.query.status || '').trim();
    const level = String(req.query.level || '').trim();
    const group = String(req.query.group || '').trim();
    const kyc = String(req.query.kyc || '').trim();
    const newnote = String(req.query.newnote || '') === '1';

    const params = [];
    const where = ["u.role <> 'system'"];
    if (q) {
      params.push('%' + q + '%');
      where.push(`(u.phone ILIKE $${params.length} OR u.full_name ILIKE $${params.length} OR u.national_id ILIKE $${params.length} OR u.email ILIKE $${params.length})`);
    }
    if (status) { params.push(status); where.push(`u.status = $${params.length}`); }
    if (level) { params.push(Number(level)); where.push(`u.level = $${params.length}`); }
    if (group) { params.push(Number(group)); where.push(`u.group_id = $${params.length}`); }
    if (kyc === 'pending') { where.push("u.kyc_status = 'pending'"); }
    else if (kyc === 'approved') { where.push("u.kyc_status = 'approved'"); }
    else if (kyc === 'rejected') { where.push("u.kyc_status = 'rejected'"); }
    else if (kyc === 'none') { where.push("u.kyc_status = 'none'"); }
    if (newnote) { where.push("u.created_at > now() - interval '30 days' AND NOT EXISTS (SELECT 1 FROM user_notes n WHERE n.user_id = u.id)"); }

    const total = await db.one(`SELECT COUNT(*)::int AS c FROM users u WHERE ${where.join(' AND ')}`, params);
    params.push(limit, offset);
    const rows = await db.many(
      `SELECT u.*, g.name AS group_name,
              COALESCE((SELECT b.available FROM balances b JOIN assets a ON a.id = b.asset_id
                        WHERE b.user_id = u.id AND a.symbol = 'IRT'), 0) AS irt_balance,
              COALESCE((SELECT b.available FROM balances b JOIN assets a ON a.id = b.asset_id
                        WHERE b.user_id = u.id AND a.symbol = 'IRT'), 0) AS irt_available,
              (SELECT COUNT(*)::int FROM orders o WHERE o.user_id = u.id AND o.side = 'buy' AND o.status = 'filled') AS buy_count,
              COALESCE((SELECT SUM(t.notional) FROM trades t WHERE t.buyer_id = u.id), 0) AS buy_sum,
              (SELECT COUNT(*)::int FROM tickets tk WHERE tk.user_id = u.id) AS tickets
       FROM users u LEFT JOIN user_groups g ON g.id = u.group_id
       WHERE ${where.join(' AND ')}
       ORDER BY u.id DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );
    const groups = await db.many('SELECT id, name FROM user_groups ORDER BY id');
    res.render('admin/users', {
      layout: 'admin', title: 'لیست کاربران', active: 'users', rows, q, status, level, group, kyc, groups, newnote,
      pageNum: p, totalPages: Math.ceil(total.c / limit), total: total.c,
      canPhone: perms.can(req.user, 'view_full_phone'),
      badges: perms.userBadges,
      phoneView: (phone) => (perms.can(req.user, 'view_full_phone') ? phone : perms.maskPhone(phone))
    });
  } catch (err) { next(err); }
});

router.get('/users/:id', async (req, res, next) => {
  try {
    const user = await db.one('SELECT * FROM users WHERE id = $1', [Number(req.params.id)]);
    if (!user) return res.status(404).render('pages/error', { title: 'کاربر یافت نشد', message: 'کاربری با این شناسه وجود ندارد.' });
    const balances = await wallet.list(user.id);
    const orders = await matching.userOrders(user.id, { limit: 20 });
    const deposits = await db.many('SELECT d.*, a.symbol FROM deposits d JOIN assets a ON a.id=d.asset_id WHERE d.user_id=$1 ORDER BY d.id DESC LIMIT 20', [user.id]);
    const withdrawals = await db.many('SELECT w.*, a.symbol FROM withdrawals w JOIN assets a ON a.id=w.asset_id WHERE w.user_id=$1 ORDER BY w.id DESC LIMIT 20', [user.id]);
    const kyc = await db.many('SELECT * FROM kyc_requests WHERE user_id=$1 ORDER BY id DESC LIMIT 5', [user.id]);
    const docs = await db.many('SELECT * FROM kyc_docs WHERE user_id = $1 ORDER BY id DESC LIMIT 50', [user.id]);
    const tickets = await db.many('SELECT * FROM tickets WHERE user_id=$1 ORDER BY id DESC LIMIT 10', [user.id]);
    const sessions = await db.many('SELECT id, ip, user_agent, created_at, last_seen, kind, revoked FROM sessions WHERE user_id=$1 ORDER BY id DESC LIMIT 15', [user.id]);
    const ledger = await db.many('SELECT l.*, a.symbol FROM ledger l JOIN assets a ON a.id=l.asset_id WHERE l.user_id=$1 ORDER BY l.id DESC LIMIT 25', [user.id]);
    const assets = await db.many('SELECT * FROM assets ORDER BY sort, id');
    const irtAsset = await db.one("SELECT id FROM assets WHERE symbol = 'IRT'");
    const irtRow0 = balances.filter(function (b) { return b.symbol === 'IRT'; })[0] || { available: 0, locked: 0 };
    const irtTotal = A.toDb(A.parse(irtRow0.available || 0));
    const groups = await db.many('SELECT id, name FROM user_groups ORDER BY id');
    const notes = await db.many(
      `SELECT n.*, adm.phone AS admin_phone, adm.full_name AS admin_name FROM user_notes n
       LEFT JOIN users adm ON adm.id = n.admin_id WHERE n.user_id = $1 ORDER BY n.id DESC LIMIT 100`,
      [user.id]
    );
    const deskRows = await db.many(
      `SELECT side, COUNT(*)::int AS cnt, COALESCE(SUM(total),0) AS total
       FROM desk_orders WHERE user_id = $1 AND status = 'completed' GROUP BY side`, [user.id]
    );
    const deskStats = { sellCount: 0, sellSum: 0, buyCount: 0, buySum: 0 };
    deskRows.forEach(function (r) {
      if (r.side === 'sell_to_user') { deskStats.sellCount = r.cnt; deskStats.sellSum = Number(r.total); }
      else { deskStats.buyCount = r.cnt; deskStats.buySum = Number(r.total); }
    });
    await audit(req, req.query.tab === 'edit' ? 'user_view_edit' : 'user_view', 'user', user.id,
      { tab: String(req.query.tab || 'info') }).catch(function () {});
    res.render('admin/user_detail', {
      layout: 'admin', title: 'کاربر #' + user.id, active: 'users',
      user, balances, orders, deposits, withdrawals, kyc, docs, tickets, sessions, ledger, assets, groups, notes, deskStats, irtTotal,
      permissionsList: perms.PERMISSIONS,
      birthJalali: require('../lib/persian').gregorianToJalali(user.birth_date),
      canPhone: perms.can(req.user, 'view_full_phone'),
      canWallet: perms.can(req.user, 'adjust_wallet'),
      canRoles: perms.can(req.user, 'manage_roles'),
      phoneView: (phone) => (perms.can(req.user, 'view_full_phone') ? phone : perms.maskPhone(phone))
    });
  } catch (err) { next(err); }
});

router.post('/users/:id/status', requirePerm('manage_users'), async (req, res, next) => {
  try {
    const status = req.body.status === 'frozen' ? 'frozen' : 'active';
    await db.query('UPDATE users SET status = $2, updated_at = NOW() WHERE id = $1', [Number(req.params.id), status]);
    if (status === 'frozen') {
      await db.query('UPDATE sessions SET revoked = TRUE WHERE user_id = $1', [Number(req.params.id)]);
    }
    await audit(req, 'user_status', 'user', req.params.id, { status });
    flash(res, 'success', status === 'frozen' ? 'حساب کاربر مسدود شد.' : 'حساب کاربر فعال شد.');
    res.redirect('/admin/users/' + req.params.id);
  } catch (err) { next(err); }
});

router.post('/users/:id/role', requirePerm('manage_roles'), async (req, res, next) => {
  try {
    if (req.user.role !== 'superadmin') {
      flash(res, 'error', 'فقط مدیر ارشد می‌تواند نقش‌ها را تغییر دهد.');
      return res.redirect('/admin/users/' + req.params.id);
    }
    const role = ['user', 'support', 'finance', 'admin'].includes(req.body.role) ? req.body.role : 'user';
    await db.query('UPDATE users SET role = $2, updated_at = NOW() WHERE id = $1', [Number(req.params.id), role]);
    await audit(req, 'user_role', 'user', req.params.id, { role });
    flash(res, 'success', 'نقش کاربر تغییر کرد.');
    res.redirect('/admin/users/' + req.params.id);
  } catch (err) { next(err); }
});

router.post('/users/:id/level', requirePerm('manage_users'), async (req, res, next) => {
  try {
    const level = Math.max(0, Math.min(2, Number(req.body.level) || 0));
    await db.query('UPDATE users SET level = $2, updated_at = NOW() WHERE id = $1', [Number(req.params.id), level]);
    await audit(req, 'user_level', 'user', req.params.id, { level });
    flash(res, 'success', 'سطح کاربر تغییر کرد.');
    res.redirect('/admin/users/' + req.params.id);
  } catch (err) { next(err); }
});

router.post('/users/:id/balance', requirePerm('adjust_wallet'), async (req, res, next) => {
  const userId = Number(req.params.id);
  const back = userId ? '/admin/wallet?user=' + userId : '/admin/wallet';
  try {
    const asset = await db.one('SELECT * FROM assets WHERE symbol = $1', [String(req.body.asset || 'IRT').toUpperCase()]);
    const amount = A.parse(req.body.amount);
    const opRaw = String(req.body.op || 'credit');
    const debit = opRaw === 'debit' || opRaw === 'debit_income';
    const incomeOnly = opRaw === 'credit_income' || opRaw === 'debit_income';
    const note = String(req.body.note || '').replace(/\s+/g, ' ').trim().slice(0, 140);
    const adminName = req.user.full_name || req.user.phone || String(req.user.id);
    const ledgerNote = 'توسط ' + adminName + (note ? ' — ' + note : '');
    if (!asset || amount <= 0n) {
      flash(res, 'error', 'مبلغ را درست وارد کنید.');
      return res.redirect(back);
    }
    await db.tx(async (client) => {
      if (!debit) {
        await wallet.credit(client, {
          userId, assetId: asset.id, amount, type: 'admin_credit',
          refType: incomeOnly ? 'income' : null, note: ledgerNote
        });
        return;
      }
      if (incomeOnly) {
        const current = await wallet.salesWithdrawable(userId, asset.id);
        if (amount > current) {
          const err = new Error('موجودی قابل برداشت کافی نیست؛ سقف فعلی: ' + A.group(current, 0) + ' تومان');
          err.code = 'WITHDRAWABLE_LIMIT';
          throw err;
        }
      }
      await wallet.debit(client, {
        userId, assetId: asset.id, amount, type: 'admin_debit',
        refType: incomeOnly ? 'income' : null, note: ledgerNote
      });
    });
    await audit(req, 'balance_' + (debit ? 'debit' : 'credit') + (incomeOnly ? '_withdrawable' : ''), 'user', userId, { asset: asset.symbol, amount: A.toDb(amount), note: note || null });
    const verb = debit ? 'کاهش' : 'افزایش';
    await notify.create(
      userId,
      verb + ' موجودی کیف پول',
      verb + ' موجودی شما به مبلغ ' + A.group(amount, asset.decimals) + ' ' + asset.symbol + ' توسط پشتیبانی انجام شد.' + (note ? ' توضیح: ' + note : ''),
      debit ? 'warning' : 'success'
    );
    flash(res, 'success', verb + ' موجودی با موفقیت ثبت شد.');
    res.redirect(back);
  } catch (err) {
    if (err.code === 'WITHDRAWABLE_LIMIT') {
      flash(res, 'error', err.message);
      return res.redirect(back);
    }
    if (err.code === 'INSUFFICIENT_FUNDS') {
      flash(res, 'error', 'موجودی قابل استفاده کاربر کافی نیست.');
      return res.redirect(back);
    }
    next(err);
  }
});

router.post('/users/:id/reset-2fa', requirePerm('manage_users'), async (req, res, next) => {
  try {
    await db.query('UPDATE users SET totp_enabled = FALSE, totp_secret = NULL WHERE id = $1', [Number(req.params.id)]);
    await audit(req, 'reset_2fa', 'user', req.params.id);
    flash(res, 'success', 'تایید دو مرحله‌ای کاربر بازنشانی شد.');
    res.redirect('/admin/users/' + req.params.id);
  } catch (err) { next(err); }
});

router.get('/kyc', async (req, res, next) => {
  try {
    const status = ['pending', 'approved', 'rejected'].includes(req.query.status) ? req.query.status : 'pending';
    const userId = Number(req.query.user) || null;
    const q = String(req.query.q || '').trim();
    const params = [userId];
    let extra = '';
    if (q) {
      params.push('%' + q + '%');
      const pn = params.length;
      extra = ' AND (u.phone ILIKE $' + pn + ' OR u.full_name ILIKE $' + pn + ' OR u.national_id ILIKE $' + pn + ')';
    }
    const rows = await db.many(
      `SELECT u.id, u.phone, u.full_name, u.national_id, u.level, u.group_id, u.role,
              u.kyc_status, u.kyc_stage, u.kyc1_status, u.kyc2_status, u.kyc3_status,
              u.card_number, u.sheba, u.created_at, u.last_login_at,
              (SELECT MAX(d.created_at) FROM kyc_docs d WHERE d.user_id = u.id AND d.stage = 1) AS kyc1_at,
              (SELECT MAX(d.created_at) FROM kyc_docs d WHERE d.user_id = u.id AND d.stage = 2) AS kyc2_at,
              (SELECT MAX(d.created_at) FROM kyc_docs d WHERE d.user_id = u.id AND d.stage = 3) AS kyc3_at,
              (SELECT d.file FROM kyc_docs d WHERE d.user_id = u.id AND d.stage = 1 ORDER BY d.id DESC LIMIT 1) AS kyc1_file,
              (SELECT d.file FROM kyc_docs d WHERE d.user_id = u.id AND d.stage = 2 ORDER BY d.id DESC LIMIT 1) AS kyc2_file,
              (SELECT d.file FROM kyc_docs d WHERE d.user_id = u.id AND d.stage = 3 ORDER BY d.id DESC LIMIT 1) AS kyc3_file,
              (SELECT COUNT(*)::int FROM kyc_docs d WHERE d.user_id = u.id AND d.stage = 2) AS kyc2_docs,
              (SELECT COUNT(*)::int FROM kyc_docs d WHERE d.user_id = u.id AND d.stage = 3) AS kyc3_docs
       FROM users u
       WHERE ($1::bigint IS NULL OR u.id = $1)
         AND (u.kyc_stage > 0 OR u.kyc_status <> 'none'
              OR EXISTS (SELECT 1 FROM kyc_docs d WHERE d.user_id = u.id)
              OR EXISTS (SELECT 1 FROM kyc_requests k WHERE k.user_id = u.id))
         ${extra}
       ORDER BY u.id DESC LIMIT 200`,
      params
    );
    res.render('admin/kyc', { layout: 'admin', title: 'احراز هویت', active: 'kyc', rows, status, q });
  } catch (err) { next(err); }
});

router.post('/kyc/:id/review', requirePerm('review_kyc'), async (req, res, next) => {
  try {
    const decision = req.body.decision === 'approve' ? 'approved' : 'rejected';
    const note = String(req.body.note || '').trim() || null;
    const row = await db.one('SELECT * FROM kyc_requests WHERE id = $1', [Number(req.params.id)]);
    if (!row) return res.status(404).end();
    await db.tx(async (client) => {
      await client.query(
        'UPDATE kyc_requests SET status = $2, admin_note = $3, reviewed_by = $4, reviewed_at = NOW() WHERE id = $1',
        [row.id, decision, note, req.user.id]
      );
      if (decision === 'approved') {
        await client.query(
          `UPDATE users SET kyc_status = 'approved', level = GREATEST(level, $2), full_name = COALESCE($3, full_name) WHERE id = $1`,
          [row.user_id, row.level, row.full_name]
        );
      } else {
        await client.query("UPDATE users SET kyc_status = 'rejected' WHERE id = $1", [row.user_id]);
      }
    });
    await audit(req, 'kyc_' + decision, 'kyc', row.id, { user: row.user_id, note });
    await notify.create(
      row.user_id,
      decision === 'approved' ? 'احراز هویت تایید شد' : 'احراز هویت رد شد',
      decision === 'approved'
        ? 'احراز هویت شما تایید شد. سطح حساب: ' + row.level
        : 'درخواست احراز هویت شما رد شد. ' + (note || ''),
      decision === 'approved' ? 'success' : 'error'
    );
    flash(res, 'success', 'نتیجه بررسی ثبت شد.');
    res.redirect('/admin/kyc');
  } catch (err) { next(err); }
});

router.get('/deposits', async (req, res, next) => {
  try {
    const status = ['pending', 'confirmed', 'rejected'].includes(req.query.status) ? req.query.status : 'pending';
    const userId = Number(req.query.user) || null;
    const rows = await db.many(
      `SELECT d.*, a.symbol, a.decimals, u.phone, u.level, u.full_name, adm.phone AS admin_phone FROM deposits d
       JOIN assets a ON a.id = d.asset_id JOIN users u ON u.id = d.user_id
       LEFT JOIN users adm ON adm.id = d.admin_id
       WHERE d.status = $1 AND ($2::bigint IS NULL OR d.user_id = $2) ORDER BY d.id ASC LIMIT 200`,
      [status, userId]
    );
    const filterUser = userId ? await db.one('SELECT id, phone, full_name FROM users WHERE id = $1', [userId]).catch(() => null) : null;
    res.render('admin/deposits', { layout: 'admin', title: 'واریزها', active: 'deposits', rows, status, filterUser });
  } catch (err) { next(err); }
});

router.post('/deposits/:id/review', requirePerm('approve_deposits'), async (req, res, next) => {
  try {
    const decision = req.body.decision === 'approve' ? 'confirmed' : 'rejected';
    const note = String(req.body.note || '').trim() || null;
    const dep = await db.one('SELECT * FROM deposits WHERE id = $1', [Number(req.params.id)]);
    if (!dep) return res.status(404).end();
    if (dep.status !== 'pending') {
      flash(res, 'error', 'این واریز قبلاً بررسی شده است.');
      return res.redirect('/admin/deposits');
    }
    await db.tx(async (client) => {
      await client.query(
        'UPDATE deposits SET status = $2, admin_id = $3, admin_note = $4, reviewed_at = NOW() WHERE id = $1',
        [dep.id, decision, req.user.id, note]
      );
      if (decision === 'confirmed') {
        await wallet.credit(client, {
          userId: dep.user_id, assetId: dep.asset_id, amount: dep.amount,
          type: 'deposit', refType: 'deposit', refId: dep.id, note: 'واریز تایید شده'
        });
        const asset = await client.query('SELECT symbol FROM assets WHERE id = $1', [dep.asset_id]);
        await accounting.onDepositConfirmed(client, {
          id: dep.id, amount: dep.amount, asset: asset.rows[0]?.symbol || 'IRT'
        });
      }
    });
    await audit(req, 'deposit_' + decision, 'deposit', dep.id, { amount: dep.amount });
    await notify.create(
      dep.user_id,
      decision === 'confirmed' ? 'واریز تایید شد' : 'واریز رد شد',
      decision === 'confirmed' ? 'واریز شما تایید و به موجودی اضافه شد.' : 'واریز شما رد شد. ' + (note || ''),
      decision === 'confirmed' ? 'success' : 'error'
    );
    await telegram.notify('new_deposit', `واریز #${dep.id} ${decision === 'confirmed' ? 'تایید' : 'رد'} شد توسط ${req.user.phone || req.user.id}`);
    flash(res, 'success', 'واریز بررسی شد.');
    res.redirect('/admin/deposits');
  } catch (err) { next(err); }
});

router.get('/withdrawals', async (req, res, next) => {
  try {
    const status = ['pending', 'approved', 'processing', 'done', 'rejected'].includes(req.query.status)
      ? req.query.status : 'pending';
    const userId = Number(req.query.user) || null;
    const rows = await db.many(
      `SELECT w.*, a.symbol, a.decimals, u.phone, u.level, u.full_name FROM withdrawals w
       JOIN assets a ON a.id = w.asset_id JOIN users u ON u.id = w.user_id
       WHERE w.status = $1 AND ($2::bigint IS NULL OR w.user_id = $2) ORDER BY w.id ASC LIMIT 200`,
      [status, userId]
    );
    res.render('admin/withdrawals', { layout: 'admin', title: 'برداشت‌ها', active: 'withdrawals', rows, status });
  } catch (err) { next(err); }
});

router.post('/withdrawals/:id/review', requirePerm('approve_withdrawals'), async (req, res, next) => {
  try {
    const action = String(req.body.action || '');
    const note = String(req.body.note || '').trim() || null;
    const txHash = String(req.body.tx_hash || '').trim() || null;
    const w = await db.one(
      'SELECT w.*, a.symbol FROM withdrawals w JOIN assets a ON a.id = w.asset_id WHERE w.id = $1',
      [Number(req.params.id)]
    );
    if (!w) return res.status(404).end();

    if (w.symbol === 'IRT' && (action === 'approve' || action === 'done')) {
      const allowed = await wallet.withdrawableBefore(w.user_id, w.asset_id, w.id);
      if (A.add(A.parse(w.amount), A.parse(w.fee || 0)) > allowed) {
        flash(res, 'error', 'این برداشت از سقف موجودی قابل برداشت کاربر (' + A.group(allowed, 0) + ' تومان) بیشتر است؛ درخواست را رد کنید یا مبلغ آن را اصلاح کنید.');
        return res.redirect('/admin/withdrawals');
      }
    }

    if (action === 'reject') {
      if (!['pending', 'approved', 'processing'].includes(w.status)) {
        flash(res, 'error', 'این درخواست قابل رد کردن نیست.');
        return res.redirect('/admin/withdrawals');
      }
      await db.tx(async (client) => {
        await wallet.move(client, w.user_id, w.asset_id, A.parse(w.amount), -A.parse(w.amount));
        const bal = await wallet.get(client, w.user_id, w.asset_id);
        await wallet.log(client, {
          userId: w.user_id, assetId: w.asset_id, amount: A.parse(w.amount),
          balanceAfter: bal.available, type: 'withdraw_refund',
          refType: 'withdrawal', refId: w.id, note: 'بازگشت برداشت رد شده'
        });
        await client.query(
          "UPDATE withdrawals SET status = 'rejected', stage = 'rejected', reject_stage = 'op1', admin_id = $2, admin_note = $3, reject_reason = $3, processed_at = NOW() WHERE id = $1",
          [w.id, req.user.id, note]
        );
        await client.query("INSERT INTO withdrawal_reviews (withdrawal_id, stage, action, admin_id, note) VALUES ($1, 'op1', 'reject', $2, $3)", [w.id, req.user.id, note]);
      });
      await notify.create(w.user_id, 'برداشت رد شد', 'درخواست برداشت شما رد و مبلغ به کیف پول بازگشت. ' + (note || ''), 'error');
    } else if (action === 'approve') {
      await db.tx(async (client) => {
        await client.query("UPDATE withdrawals SET status = 'approved', stage = 'op2', first_admin_id = $2, first_approved_at = NOW(), admin_id = $2, admin_note = $3 WHERE id = $1", [w.id, req.user.id, note]);
        await client.query("INSERT INTO withdrawal_reviews (withdrawal_id, stage, action, admin_id, note) VALUES ($1, 'op1', 'approve', $2, $3)", [w.id, req.user.id, note]);
      });
      await notify.create(w.user_id, 'برداشت تایید شد', 'درخواست برداشت شما تایید شد و در صف پرداخت قرار گرفت.', 'info');
    } else if (action === 'done') {
      await db.tx(async (client) => {
        await wallet.settleLocked(client, { userId: w.user_id, assetId: w.asset_id, amount: A.parse(w.amount) });
        const bal = await wallet.get(client, w.user_id, w.asset_id);
        await wallet.log(client, {
          userId: w.user_id, assetId: w.asset_id, amount: -A.parse(w.amount),
          balanceAfter: bal.available, type: 'withdraw',
          refType: 'withdrawal', refId: w.id, note: txHash ? 'هش: ' + txHash : null
        });
        await client.query(
          `UPDATE withdrawals SET status = 'done', stage = 'paid', paid_by = $2, paid_at = NOW(), admin_id = $2, admin_note = $3,
                  tx_hash = COALESCE($4, tx_hash), processed_at = NOW() WHERE id = $1`,
          [w.id, req.user.id, note, txHash]
        );
        await client.query("INSERT INTO withdrawal_reviews (withdrawal_id, stage, action, admin_id, note) VALUES ($1, 'finance', 'pay', $2, $3)", [w.id, req.user.id, note]);
        await accounting.onWithdrawalPaid(client, { id: w.id, amount: w.amount, asset: w.symbol });
      });
      await notify.create(w.user_id, 'برداشت انجام شد', 'درخواست برداشت شما پرداخت شد.', 'success');
      await telegram.notify('new_withdrawal', `برداشت #${w.id} به مبلغ ${A.fa(w.amount, 4)} ${w.symbol} پرداخت شد.`);
    }
    await audit(req, 'withdrawal_' + action, 'withdrawal', w.id, { note, txHash });
    flash(res, 'success', 'وضعیت برداشت به‌روزرسانی شد.');
    res.redirect('/admin/withdrawals');
  } catch (err) { next(err); }
});

router.get('/orders', async (req, res, next) => {
  try {
    const { page: p, offset, limit } = page(req);
    const status = req.query.status || null;
    const userId = Number(req.query.user) || null;
    const side = ['buy','sell'].includes(req.query.side) ? req.query.side : null;
    const params = [];
    let where = 'WHERE 1=1';
    if (status) { params.push(status); where += ' AND o.status = $' + params.length; }
    if (userId) { params.push(userId); where += ' AND o.user_id = $' + params.length; }
    if (side) { params.push(side); where += ' AND o.side = $' + params.length; }
    const total = await db.one(`SELECT COUNT(*)::int AS c FROM orders o ${where}`, params);
    params.push(limit, offset);
    const rows = await db.many(
      `SELECT o.*, m.symbol, u.phone FROM orders o
       JOIN markets m ON m.id = o.market_id JOIN users u ON u.id = o.user_id
       ${where} ORDER BY o.id DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );
    res.render('admin/orders', {
      layout: 'admin', title: 'سفارش‌ها', active: 'orders', rows, status,
      pageNum: p, totalPages: Math.ceil(total.c / limit), total: total.c
    });
  } catch (err) { next(err); }
});

router.post('/orders/:id/cancel', requirePerm('manage_users'), async (req, res, next) => {
  try {
    await matching.cancelOrder(null, Number(req.params.id), true);
    await audit(req, 'order_cancel', 'order', req.params.id);
    flash(res, 'success', 'سفارش لغو شد.');
    res.redirect('/admin/orders');
  } catch (err) {
    if (err.status === 400) {
      flash(res, 'error', err.message);
      return res.redirect('/admin/orders');
    }
    next(err);
  }
});

router.get('/markets', async (req, res, next) => {
  try {
    const live = await matching.markets();
    const rows = await db.many(
      `SELECT m.*, ba.symbol AS base_symbol, qa.symbol AS quote_symbol, ba.name_fa AS base_name
       FROM markets m JOIN assets ba ON ba.id = m.base_asset_id JOIN assets qa ON qa.id = m.quote_asset_id
       ORDER BY m.sort, m.id`
    );
    res.render('admin/markets', { layout: 'admin', title: 'بازارها', active: 'markets', rows, live });
  } catch (err) { next(err); }
});

router.post('/markets/:id', requirePerm('manage_settings'), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    await db.query(
      `UPDATE markets SET enabled = $2, taker_fee = $3::numeric, maker_fee = $4::numeric,
              spread = $5::numeric, mm_depth = $6::numeric, min_qty = $7::numeric,
              min_notional = $8::numeric, price_scale = $9, qty_scale = $10, sort = $11
       WHERE id = $1`,
      [
        id,
        req.body.enabled === 'on' || req.body.enabled === 'true',
        Number(req.body.taker_fee) || 0,
        Number(req.body.maker_fee) || 0,
        Number(req.body.spread) || 0,
        A.toDb(A.parse(req.body.mm_depth || 0)),
        A.toDb(A.parse(req.body.min_qty || 0)),
        A.toDb(A.parse(req.body.min_notional || 0)),
        Number(req.body.price_scale) || 0,
        Number(req.body.qty_scale) || 6,
        Number(req.body.sort) || 100
      ]
    );
    await audit(req, 'market_update', 'market', id);
    flash(res, 'success', 'بازار به‌روزرسانی شد.');
    res.redirect('/admin/markets');
  } catch (err) { next(err); }
});

router.get('/assets', async (req, res, next) => {
  try {
    const rows = await db.many('SELECT * FROM assets ORDER BY sort, id');
    res.render('admin/assets', { layout: 'admin', title: 'دارایی‌ها', active: 'assets', rows, priceState: prices.state });
  } catch (err) { next(err); }
});

router.post('/assets/:id', requirePerm('manage_settings'), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    let networks = [];
    if (req.body.networks) {
      try {
        networks = JSON.parse(req.body.networks);
        if (!Array.isArray(networks)) networks = [];
      } catch (_) {
        networks = [];
      }
    }
    await db.query(
      `UPDATE assets SET enabled = $2, deposit_enabled = $3, withdraw_enabled = $4,
              withdraw_fee = $5::numeric, min_withdraw = $6::numeric, networks = $7::jsonb,
              sort = $8, name_fa = $9, name_en = $10, decimals = $11, price_source = $12
       WHERE id = $1`,
      [
        id,
        req.body.enabled === 'on',
        req.body.deposit_enabled === 'on',
        req.body.withdraw_enabled === 'on',
        A.toDb(A.parse(req.body.withdraw_fee || 0)),
        A.toDb(A.parse(req.body.min_withdraw || 0)),
        JSON.stringify(networks),
        Number(req.body.sort) || 100,
        String(req.body.name_fa || '').trim(),
        String(req.body.name_en || '').trim(),
        Math.max(0, Math.min(12, Number(req.body.decimals) || 8)),
        String(req.body.price_source || '').trim().toUpperCase() || null
      ]
    );
    await audit(req, 'asset_update', 'asset', id);
    flash(res, 'success', 'دارایی به‌روزرسانی شد.');
    res.redirect('/admin/assets');
  } catch (err) { next(err); }
});

router.get('/tickets', async (req, res, next) => {
  try {
    const status = req.query.status || null;
    const userId = Number(req.query.user) || null;
    const params = [];
    let where = 'WHERE 1=1';
    if (status) { params.push(status); where += ' AND t.status = $' + params.length; }
    if (userId) { params.push(userId); where += ' AND t.user_id = $' + params.length; }
    const rows = await db.many(
      `SELECT t.*, u.phone, u.full_name,
              (SELECT COUNT(*)::int FROM ticket_messages m WHERE m.ticket_id = t.id) AS messages
       FROM tickets t LEFT JOIN users u ON u.id = t.user_id
       ${where} ORDER BY t.updated_at DESC LIMIT 200`,
      params
    );
    const filterUser = userId ? await db.one('SELECT id, phone, full_name FROM users WHERE id = $1', [userId]).catch(() => null) : null;
    res.render('admin/tickets', { layout: 'admin', title: 'تیکت‌ها', active: 'tickets', rows, status, filterUser });
  } catch (err) { next(err); }
});

router.get('/tickets/:id', async (req, res, next) => {
  try {
    const ticket = await db.one(
      'SELECT t.*, u.phone, u.email FROM tickets t LEFT JOIN users u ON u.id = t.user_id WHERE t.id = $1',
      [Number(req.params.id)]
    );
    if (!ticket) return res.status(404).render('pages/error', { title: 'تیکت یافت نشد', message: 'این تیکت وجود ندارد.' });
    const messages = await db.many(
      `SELECT m.*, u.phone, u.role FROM ticket_messages m LEFT JOIN users u ON u.id = m.sender_id
       WHERE m.ticket_id = $1 ORDER BY m.id ASC`,
      [ticket.id]
    );
    await audit(req, 'ticket_view', 'ticket', ticket.id).catch(function () {});
    res.render('admin/ticket_detail', {
      layout: 'admin', title: 'تیکت #' + ticket.id, active: 'tickets', ticket, messages
    });
  } catch (err) { next(err); }
});

router.post('/tickets/:id/reply', async (req, res, next) => {
  try {
    const ticket = await db.one('SELECT * FROM tickets WHERE id = $1', [Number(req.params.id)]);
    if (!ticket) return res.status(404).end();
    const body = String(req.body.body || '').trim();
    if (body) {
      await db.query(
        'INSERT INTO ticket_messages (ticket_id, sender_id, is_staff, body) VALUES ($1, $2, TRUE, $3)',
        [ticket.id, req.user.id, body]
      );
      await db.query("UPDATE tickets SET status = 'answered', updated_at = NOW() WHERE id = $1", [ticket.id]);
      if (ticket.user_id) {
        await notify.create(ticket.user_id, 'پاسخ پشتیبانی', 'تیکت «' + ticket.subject + '» پاسخ داده شد.', 'info');
      }
    }
    await audit(req, 'ticket_reply', 'ticket', ticket.id, { length: body.length }).catch(function () {});
    flash(res, 'success', 'پاسخ ارسال شد.');
    res.redirect('/admin/tickets/' + ticket.id);
  } catch (err) { next(err); }
});

router.post('/tickets/:id/close', async (req, res, next) => {
  try {
    await db.query("UPDATE tickets SET status = 'closed', updated_at = NOW() WHERE id = $1", [Number(req.params.id)]);
    await audit(req, 'ticket_close', 'ticket', req.params.id);
    flash(res, 'success', 'تیکت بسته شد.');
    res.redirect('/admin/tickets/' + req.params.id);
  } catch (err) { next(err); }
});

router.get('/settings', async (req, res, next) => {
  try {
    const data = await settings.all(true);
    res.render('admin/settings', { layout: 'admin', title: 'تنظیمات', active: 'settings', data, priceState: prices.state });
  } catch (err) { next(err); }
});

router.post('/settings/:section', requirePerm('manage_settings'), async (req, res, next) => {
  try {
    const section = req.params.section;
    if (!['site', 'trade', 'limits', 'security', 'payments', 'referral', 'maintenance'].includes(section)) {
      return res.status(400).end();
    }
    const current = await settings.get(section, {});
    const nextValues = { ...current };
    for (const [key, raw] of Object.entries(req.body)) {
      if (key === '_csrf' || key === 'section') continue;
      if (raw === 'on') nextValues[key] = true;
      else if (raw === '') nextValues[key] = '';
      else if (/^-?\d+(\.\d+)?$/.test(String(raw))) nextValues[key] = Number(raw);
      else nextValues[key] = String(raw);
    }
    // checkbox fields that are absent mean false
    const checklist = {
      payments: ['gateway_enabled'],
      referral: ['enabled'],
      maintenance: ['enabled']
    }[section] || [];
    for (const key of checklist) {
      if (!(key in req.body)) nextValues[key] = false;
    }
    await settings.set(section, nextValues);
    await audit(req, 'settings_update', 'settings', section);
    flash(res, 'success', 'تنظیمات ذخیره شد.');
    res.redirect('/admin/settings');
  } catch (err) { next(err); }
});

router.get('/content', async (req, res, next) => {
  try {
    const announcements = await db.many('SELECT * FROM announcements ORDER BY id DESC LIMIT 50');
    const pages = await db.many('SELECT * FROM pages ORDER BY slug');
    res.render('admin/content', { layout: 'admin', title: 'مدیریت محتوا', active: 'content', announcements, pages });
  } catch (err) { next(err); }
});

router.post('/content/announcements', requirePerm('manage_settings'), async (req, res, next) => {
  try {
    const title = String(req.body.title || '').trim();
    const body = String(req.body.body || '').trim();
    if (!title || !body) {
      flash(res, 'error', 'عنوان و متن اطلاعیه لازم است.');
      return res.redirect('/admin/content');
    }
    await db.query(
      'INSERT INTO announcements (title, body, kind) VALUES ($1,$2,$3)',
      [title, body, ['info', 'warning', 'success'].includes(req.body.kind) ? req.body.kind : 'info']
    );
    await audit(req, 'announcement_create', 'announcement', null, { title });
    flash(res, 'success', 'اطلاعیه ثبت شد.');
    res.redirect('/admin/content');
  } catch (err) { next(err); }
});

router.post('/content/announcements/:id/toggle', async (req, res, next) => {
  try {
    await db.query('UPDATE announcements SET active = NOT active WHERE id = $1', [Number(req.params.id)]);
    flash(res, 'success', 'وضعیت اطلاعیه تغییر کرد.');
    await audit(req, 'announcement_toggle', 'announcement', Number(req.params.id)).catch(function () {});
    res.redirect('/admin/content');
  } catch (err) { next(err); }
});

router.post('/content/pages', async (req, res, next) => {
  try {
    const slug = String(req.body.slug || '').trim().toLowerCase();
    const title = String(req.body.title || '').trim();
    const body = String(req.body.body || '').trim();
    if (!slug || !title) {
      flash(res, 'error', 'نامک و عنوان صفحه لازم است.');
      return res.redirect('/admin/content');
    }
    await db.query(
      `INSERT INTO pages (slug, title, body, updated_at) VALUES ($1,$2,$3,NOW())
       ON CONFLICT (slug) DO UPDATE SET title = EXCLUDED.title, body = EXCLUDED.body, updated_at = NOW()`,
      [slug, title, body]
    );
    await audit(req, 'page_save', 'page', slug);
    flash(res, 'success', 'صفحه ذخیره شد.');
    res.redirect('/admin/content');
  } catch (err) { next(err); }
});

router.get('/audit', async (req, res, next) => {
  try {
    const { page: p, offset, limit } = page(req);
    const rows = await db.many(
      `SELECT a.*, u.phone, u.full_name AS actor_name, u.role AS actor_role_live
         FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id
        ORDER BY a.id DESC LIMIT $1 OFFSET $2`,
      [limit, offset]
    );
    const total = await db.one('SELECT COUNT(*)::int AS c FROM audit_log');
    const items = rows.map(function (r) {
      const meta = auditText.metaObject(r.meta);
      const role = r.actor_role_live || r.actor_role;
      return {
        id: r.id,
        created_at: r.created_at,
        actor_name: r.actor_name || r.phone || (r.actor_id ? '#' + r.actor_id : 'سیستم'),
        actor_phone: r.phone || null,
        actor_role: role,
        actor_link: auditText.actorLink(r.actor_id, role),
        action: auditText.actionFa(r.action),
        details: auditText.metaFa(meta),
        target_text: auditText.targetFa(r.target_type, r.target_id),
        target_link: auditText.targetLink(r.target_type, r.target_id, meta),
        ip: r.ip
      };
    });
    res.render('admin/audit', {
      layout: 'admin', title: 'گزارش فعالیت', active: 'audit', rows: items,
      pageNum: p, totalPages: Math.ceil(total.c / limit), total: total.c
    });
  } catch (err) { next(err); }
});

router.post('/prices/refresh', async (req, res, next) => {
  try {
    await prices.refresh();
    flash(res, 'success', 'قیمت‌ها به‌روزرسانی شد.');
    res.redirect('/admin/assets');
  } catch (err) { next(err); }
});

// ------------------------------------------------ استعلام کارت / شبا
router.get('/inquiry', requirePerm('inquiry_card'), (req, res) => {
  res.render('admin/inquiry', { layout: 'admin', title: 'استعلام کارت و شبا', active: 'inquiry', result: null, card: '', error: null });
});

router.post('/inquiry', requirePerm('inquiry_card'), async (req, res, next) => {
  try {
    const api = require('../services/apiiir');
    const card = api.digits(req.body.card || '');
    const payload = { layout: 'admin', title: 'استعلام کارت و شبا', active: 'inquiry', card };
    const render = function (extra) { res.render('admin/inquiry', Object.assign(payload, extra)); };
    if (!/^\d{16}$/.test(card)) return render({ result: null, error: 'شماره کارت باید ۱۶ رقم باشد.' });
    let info = null;
    let iban = null;
    let err = null;
    try { info = await api.cardInfo(card); } catch (e) { err = e.message; }
    try { iban = await api.cardToIban(card); } catch (e) { if (!err) err = e.message; }
    if (!info && !iban) return render({ result: null, error: err || 'استعلام انجام نشد.' });
    await audit(req, 'inquiry_card', 'card', null, { last4: card.slice(-4), ok: Boolean(iban && iban.ok) });
    render({ result: { info: info, iban: iban }, error: err });
  } catch (err) { next(err); }
});

// ------------------------------------------------ ارسال پیامک دلخواه (بدون ورود دستی شماره)
router.get('/sms', requirePerm('send_sms'), async (req, res, next) => {
  try {
    const groups = await db.many('SELECT id, name FROM user_groups ORDER BY id').catch(function () { return []; });
    const users = await db.many("SELECT id, phone, full_name FROM users WHERE role = 'user' ORDER BY id DESC LIMIT 300");
    res.render('admin/sms', { layout: 'admin', title: 'ارسال پیامک', active: 'sms', groups: groups, users: users, notice: null, error: null });
  } catch (err) { next(err); }
});

router.post('/sms', requirePerm('send_sms'), async (req, res, next) => {
  try {
    const sms = require('../services/sms');
    const message = String(req.body.message || '').trim();
    const mode = req.body.mode === 'user' ? 'user' : 'group';
    const groups = await db.many('SELECT id, name FROM user_groups ORDER BY id').catch(function () { return []; });
    const users = await db.many("SELECT id, phone, full_name FROM users WHERE role = 'user' ORDER BY id DESC LIMIT 300");
    const base = { layout: 'admin', title: 'ارسال پیامک', active: 'sms', groups: groups, users: users };
    const fail = function (msg) { res.render('admin/sms', Object.assign({}, base, { notice: null, error: msg })); };
    if (message.length < 3) return fail('متن پیامک را وارد کنید.');
    let targets = [];
    if (mode === 'user') {
      const uid = Number(req.body.user_id) || 0;
      const u = await db.one('SELECT id, phone FROM users WHERE id = $1', [uid]);
      if (!u) return fail('کاربر انتخاب نشده است.');
      targets = [u];
    } else {
      const gid = Number(req.body.group_id) || 0;
      if (!gid) return fail('گروه کاربری را انتخاب کنید.');
      targets = await db.many("SELECT id, phone FROM users WHERE role = 'user' AND group_id = $1 AND status = 'active'", [gid]);
      if (!targets.length) return fail('کاربری در این گروه نیست.');
    }
    let sent = 0;
    for (const t of targets) {
      const r = await sms.sendText(t.phone, message).catch(function () { return { ok: false }; });
      if (r && r.ok) sent++;
    }
    await audit(req, 'sms_send', mode, mode === 'user' ? Number(req.body.user_id) : Number(req.body.group_id), { sent: sent, total: targets.length });
    res.render('admin/sms', Object.assign({}, base, { error: null, notice: 'پیامک برای ' + sent + ' کاربر از ' + targets.length + ' ارسال شد.' }));
  } catch (err) { next(err); }
});

// ------------------------------------------------ مدیران (صفحه مستقل)
router.get('/staff', requirePerm('manage_staff'), async (req, res, next) => {
  try {
    const staff = await db.many(
      `SELECT u.*, g.name AS group_name FROM users u LEFT JOIN user_groups g ON g.id = u.group_id
        WHERE u.role <> 'user' ORDER BY u.id`
    );
    res.render('admin/staff', {
      layout: 'admin', title: 'مدیران', active: 'staff',
      staff: staff, permissions: perms.PERMISSIONS, roles: ['support', 'finance', 'admin', 'superadmin'],
      notice: req.query.saved ? 'تغییرات ذخیره شد.' : null, error: null
    });
  } catch (err) { next(err); }
});

router.post('/staff', requirePerm('manage_staff'), async (req, res, next) => {
  try {
    const security = require('../lib/security');
    const phone = String(req.body.phone || '').trim();
    const fullName = String(req.body.full_name || '').trim();
    const password = String(req.body.password || '');
    let role = String(req.body.role || 'support');
    if (!/^09\d{9}$/.test(phone)) { flash(res, 'error', 'شماره موبایل معتبر نیست.'); return res.redirect('/admin/staff'); }
    if (password.length < 6) { flash(res, 'error', 'رمز عبور حداقل ۶ کاراکتر باشد.'); return res.redirect('/admin/staff'); }
    if (!['support', 'finance', 'admin', 'superadmin'].includes(role)) role = 'support';
    if (role === 'superadmin' && req.user.role !== 'superadmin') { flash(res, 'error', 'فقط مدیر ارشد می‌تواند مدیر ارشد بسازد.'); return res.redirect('/admin/staff'); }
    const dup = await db.one('SELECT id FROM users WHERE phone = $1', [phone]);
    if (dup) { flash(res, 'error', 'این شماره قبلاً ثبت شده است.'); return res.redirect('/admin/staff'); }
    const permissions = {};
    for (const key of Object.keys(perms.PERMISSIONS)) {
      permissions[key] = req.body['perm_' + key] === 'on';
    }
    await db.query(
      `INSERT INTO users (phone, full_name, password_hash, role, permissions, status, phone_verified, kyc_status)
       VALUES ($1,$2,$3,$4,$5::jsonb,'active',TRUE,'none')`,
      [phone, fullName || null, security.hashPassword(password), role, JSON.stringify(permissions)]
    );
    await audit(req, 'staff_create', 'user', null, { phone: phone, role: role });
    flash(res, 'success', 'مدیر جدید ساخته شد.');
    res.redirect('/admin/staff');
  } catch (err) { next(err); }
});

router.post('/staff/:id(\\d+)', requirePerm('manage_staff'), async (req, res, next) => {
  try {
    const security = require('../lib/security');
    const id = Number(req.params.id);
    const row = await db.one('SELECT id, role FROM users WHERE id = $1 AND role <> $2', [id, 'user']);
    if (!row) { flash(res, 'error', 'مدیر یافت نشد.'); return res.redirect('/admin/staff'); }
    if (row.role === 'superadmin' && req.user.role !== 'superadmin') {
      flash(res, 'error', 'ویرایش مدیر ارشد فقط توسط مدیر ارشد ممکن است.');
      return res.redirect('/admin/staff');
    }
    let role = ['support', 'finance', 'admin', 'superadmin'].includes(req.body.role) ? req.body.role : row.role;
    if (role === 'superadmin' && req.user.role !== 'superadmin') role = row.role;
    const status = ['active', 'frozen'].includes(req.body.status) ? req.body.status : 'active';
    const permissions = {};
    for (const key of Object.keys(perms.PERMISSIONS)) {
      permissions[key] = req.body['perm_' + key] === 'on';
    }
    const fullName = String(req.body.full_name || '').trim() || null;
    const password = String(req.body.password || '');
    if (password) {
      if (password.length < 6) { flash(res, 'error', 'رمز جدید حداقل ۶ کاراکتر باشد.'); return res.redirect('/admin/staff'); }
      await db.query('UPDATE users SET password_hash = $2, updated_at = NOW() WHERE id = $1', [id, security.hashPassword(password)]);
    }
    await db.query(
      `UPDATE users SET role = $2, status = $3, permissions = $4::jsonb, full_name = COALESCE($5, full_name), updated_at = NOW()
        WHERE id = $1`,
      [id, role, status, JSON.stringify(permissions), fullName]
    );
    await audit(req, 'staff_update', 'user', id, { role: role, status: status });
    flash(res, 'success', 'دسترسی‌های مدیر ذخیره شد.');
    res.redirect('/admin/staff');
  } catch (err) { next(err); }
});

// ------------------------------------------------ ویرایش کامل کاربر
router.post('/users/:id/edit', requirePerm('manage_users'), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const user = await db.one('SELECT * FROM users WHERE id = $1', [id]);
    const back = '/admin/users/' + id + '?tab=edit';
    if (!user) { flash(res, 'error', 'کاربر یافت نشد.'); return res.redirect('/admin/users'); }
    const str = function (v) { const s = String(v == null ? '' : v).trim(); return s || null; };
    const digits = function (v) {
      return String(v == null ? '' : v).replace(/[۰-۹]/g, function (d) { return String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)); }).replace(/\D/g, '');
    };
    const phone = digits(req.body.phone) || user.phone;
    if (!/^09\d{9}$/.test(phone)) { flash(res, 'error', 'شماره موبایل معتبر نیست.'); return res.redirect(back); }
    if (phone !== user.phone) {
      const dup = await db.one('SELECT id FROM users WHERE phone = $1 AND id <> $2', [phone, id]);
      if (dup) { flash(res, 'error', 'این شماره موبایل برای کاربر دیگری ثبت شده است.'); return res.redirect(back); }
    }
    const nationalId = digits(req.body.national_id) || null;
    if (nationalId && nationalId.length !== 10) { flash(res, 'error', 'کد ملی باید ۱۰ رقم باشد.'); return res.redirect(back); }
    const cardNumber = digits(req.body.card_number) || null;
    if (cardNumber && cardNumber.length !== 16) { flash(res, 'error', 'شماره کارت باید ۱۶ رقم باشد.'); return res.redirect(back); }
    const sheba = digits(req.body.sheba) ? 'IR' + digits(req.body.sheba).slice(0, 24) : null;
    if (sheba && sheba.length !== 26) { flash(res, 'error', 'شبا باید ۲۴ رقم (با IR) باشد.'); return res.redirect(back); }
    const persianLib = require('../lib/persian');
    const birthRaw = str(req.body.birth_date);
    let birthOk = null;
    if (birthRaw) {
      const bir = persianLib.jalaliToGregorian(birthRaw);
      if (!bir) { flash(res, 'error', 'تاریخ تولد شمسی معتبر نیست. نمونه: 1370/05/12'); return res.redirect(back); }
      const age = persianLib.ageYears(bir);
      if (age !== null && age > persianLib.MAX_AGE) { flash(res, 'error', 'حداکثر سن مجاز ۶۰ سال است.'); return res.redirect(back); }
      if (age !== null && age < persianLib.MIN_AGE) { flash(res, 'error', 'حداقل سن مجاز ۱۸ سال است.'); return res.redirect(back); }
      birthOk = bir.toISOString().slice(0, 10);
    }
    const level = Number(req.body.level);
    const groupId = Number(req.body.group_id) || null;
    const status = ['active', 'frozen', 'banned'].includes(req.body.status) ? req.body.status : user.status;
    const kycStatus = ['none', 'pending', 'approved', 'rejected', 'mismatch'].includes(req.body.kyc_status) ? req.body.kyc_status : user.kyc_status;
    const stageStatus = function (key, current) {
      return ['none', 'pending', 'approved', 'rejected', 'mismatch'].includes(req.body[key]) ? req.body[key] : current;
    };
    const kycStage = Math.max(0, Math.min(3, Number(req.body.kyc_stage) || 0));
    const referralCode = str(req.body.referral_code) || user.referral_code;
    if (referralCode && referralCode !== user.referral_code) {
      const dupRef = await db.one('SELECT id FROM users WHERE referral_code = $1 AND id <> $2', [referralCode, id]);
      if (dupRef) { flash(res, 'error', 'کد رفرال تکراری است.'); return res.redirect(back); }
    }
    await db.query(
      `UPDATE users SET full_name=$2, email=$3, phone=$4, national_id=$5, birth_date=$6::date, level=$7,
              group_id=$8, status=$9, anti_phishing=$10, card_number=$11, sheba=$12, admin_note=$13,
              referral_code=$14, kyc_status=$15, kyc1_status=$16, kyc2_status=$17, kyc3_status=$18,
              kyc_stage=$19, shahkar_status=$20, phone_verified=$21, updated_at=NOW()
        WHERE id=$1`,
      [id, str(req.body.full_name), str(req.body.email), phone, nationalId, birthOk,
        Number.isFinite(level) ? level : user.level, groupId, status, str(req.body.anti_phishing), cardNumber, sheba,
        str(req.body.admin_note), referralCode, kycStatus,
        stageStatus('kyc1_status', user.kyc1_status), stageStatus('kyc2_status', user.kyc2_status),
        stageStatus('kyc3_status', user.kyc3_status), kycStage,
        ['none', 'match', 'mismatch', 'error'].includes(req.body.shahkar_status) ? req.body.shahkar_status : user.shahkar_status,
        req.body.phone_verified === 'on' || req.body.phone_verified === '1']
    );
    await audit(req, 'user_edit', 'user', id, {
      phone: phone, status: status, level: level, kyc_status: kycStatus
    });
    flash(res, 'success', 'اطلاعات کاربر ذخیره شد.');
    res.redirect(back);
  } catch (err) { next(err); }
});

// ------------------------------------------------ مدارک کاربر (بارگذاری توسط ادمین)
router.post('/users/:id/documents', requirePerm('manage_users'), uploadGuard(upload.single('doc')), verifyUpload, async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const back = '/admin/users/' + id + '?tab=docs';
    if (!req.file) { flash(res, 'error', 'فایلی انتخاب نشده است.'); return res.redirect(back); }
    const str = function (v) { const t = String(v == null ? '' : v).trim(); return t || null; };
    const stage = [1, 2, 3].includes(Number(req.body.stage)) ? Number(req.body.stage) : 2;
    const kind = str(req.body.kind) || 'مدرک';
    await db.query(
      `INSERT INTO kyc_docs (user_id, stage, kind, file, status, admin_note, reviewed_by, reviewed_at)
       VALUES ($1,$2,$3,$4,'approved',$5,$6,NOW())`,
      [id, stage, kind, '/uploads/' + req.file.filename, str(req.body.note), req.user.id]
    );
    await audit(req, 'user_doc_upload', 'user', id, { stage: stage, kind: kind, file: req.file.filename });
    flash(res, 'success', 'مدرک بارگذاری شد.');
    res.redirect(back);
  } catch (err) { next(err); }
});

router.post('/users/:id/documents/:docId(\\d+)/delete', requirePerm('manage_users'), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const doc = await db.one('SELECT * FROM kyc_docs WHERE id = $1 AND user_id = $2', [Number(req.params.docId), id]);
    if (doc) {
      await db.query('DELETE FROM kyc_docs WHERE id = $1', [doc.id]);
      const path = require('path');
      const file = String(doc.file || '').replace(/^\/uploads\//, '');
      if (file) require('fs').unlink(require('path').join(require('../config').paths.uploads, require('path').basename(file)), function () {});
      await audit(req, 'user_doc_delete', 'user', id, { doc: doc.id });
      flash(res, 'success', 'مدرک حذف شد.');
    }
    res.redirect('/admin/users/' + id + '?tab=docs');
  } catch (err) { next(err); }
});
// ------------------------------------------------ رهگیری کامل فعالیت ادمین‌ها
router.get('/activity', async (req, res, next) => {
  try {
    const limit = 60;
    const pageNum = Math.max(1, Number(req.query.page) || 1);
    const offset = (pageNum - 1) * limit;
    const params = [];
    const where = ['1=1'];
    const adminId = Number(req.query.admin) || 0;
    if (adminId) { params.push(adminId); where.push('pv.user_id = $' + params.length); }
    const q = String(req.query.q || '').trim();
    if (q) { params.push('%' + q + '%'); where.push('pv.path ILIKE $' + params.length); }
    const method = ['GET', 'POST', 'PUT', 'DELETE'].includes(String(req.query.method || '').toUpperCase()) ? String(req.query.method).toUpperCase() : null;
    if (method) { params.push(method); where.push('pv.method = $' + params.length); }
    const ip = String(req.query.ip || '').trim();
    if (ip) { params.push('%' + ip + '%'); where.push('pv.ip ILIKE $' + params.length); }
    if (req.query.adminsonly === '1') { where.push("pv.role IS NOT NULL AND pv.role <> 'user'"); }
    const from = String(req.query.from || '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(from)) { params.push(from); where.push('pv.created_at >= $' + params.length + '::date'); }
    const to = String(req.query.to || '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(to)) { params.push(to); where.push('pv.created_at < ($' + params.length + '::date + INTERVAL \'1 day\')'); }
    const whereSql = where.join(' AND ');
    const rows = await db.many(
      `SELECT pv.*, u.phone, u.full_name
         FROM page_views pv LEFT JOIN users u ON u.id = pv.user_id
        WHERE ${whereSql} ORDER BY pv.id DESC LIMIT ${limit} OFFSET ${offset}`,
      params
    );
    const countRow = await db.one(`SELECT COUNT(*)::int AS c FROM page_views pv WHERE ${whereSql}`, params);
    const admins = await db.many("SELECT id, phone, full_name, role FROM users WHERE role <> 'user' ORDER BY role, id");
    const items = rows.map(function (r) {
      const d = auditText.describeRequest(r.path, r.method);
      return Object.assign({}, r, {
        activity: d.text,
        activity_link: d.link,
        actor_link: auditText.actorLink(r.user_id, r.role)
      });
    });
    res.render('admin/activity', {
      layout: 'admin', title: 'رهگیری فعالیت ادمین‌ها', active: 'activity',
      rows: items, admins: admins, pageNum: pageNum, totalPages: Math.ceil(countRow.c / limit), total: countRow.c,
      filters: { admin: adminId || '', q: q, method: method || '', ip: ip, adminsonly: req.query.adminsonly === '1', from: from, to: to }
    });
  } catch (err) { next(err); }
});

// ------------------------------------------------ حذف کامل کاربر
router.post('/users/:id/delete', requirePerm('manage_users'), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const back = '/admin/users/' + id + '?tab=edit';
    const u = id ? await db.one('SELECT id, phone, role FROM users WHERE id = $1', [id]) : null;
    if (!u) { flash(res, 'error', 'کاربر یافت نشد.'); return res.redirect('/admin/users'); }
    if (u.id === req.user.id) { flash(res, 'error', 'حساب کاربری خودتان را نمی‌توانید حذف کنید.'); return res.redirect(back); }
    if (u.role === 'superadmin' && req.user.role !== 'superadmin') {
      flash(res, 'error', 'حذف مدیر ارشد فقط توسط مدیر ارشد ممکن است.');
      return res.redirect(back);
    }
    if (String(req.body.confirm_phone || '').trim() !== String(u.phone)) {
      flash(res, 'error', 'برای حذف، شماره موبایل کاربر را دقیقاً وارد کنید.');
      return res.redirect(back);
    }
    const docs = await db.many('SELECT file FROM kyc_docs WHERE user_id = $1', [id]).catch(function () { return []; });
    try {
      await db.query('DELETE FROM users WHERE id = $1', [id]);
    } catch (e) {
      if (e.code !== '23503') throw e;
      await db.tx(async (client) => {
        const run = async function (sql, args) { await client.query(sql, args).catch(function () {}); };
        await run('DELETE FROM ticket_messages WHERE ticket_id IN (SELECT id FROM tickets WHERE user_id = $1)', [id]);
        const tables = ['tickets', 'user_notes', 'kyc_docs', 'kyc_requests', 'notifications', 'ledger', 'balances',
          'sessions', 'user_bank_accounts', 'deposits', 'withdrawals', 'desk_orders', 'orders', 'page_views'];
        for (const t of tables) {
          const reg = await client.query("SELECT to_regclass('public.' || $1) AS r", [t]);
          if (!reg.rows[0] || !reg.rows[0].r) continue;
          const col = await client.query("SELECT 1 FROM information_schema.columns WHERE table_name = $1 AND column_name = 'user_id'", [t]);
          if (col.rowCount) await run('DELETE FROM ' + t + ' WHERE user_id = $1', [id]);
        }
        await run('DELETE FROM users WHERE id = $1', [id]);
      });
    }
    const path = require('path');
    const fsx = require('fs');
    const cfg = require('../config');
    docs.forEach(function (d) {
      const name = path.basename(String(d.file || ''));
      if (name) fsx.unlink(path.join(cfg.paths.uploads, name), function () {});
    });
    await audit(req, 'user_delete', 'user', id, { phone: u.phone });
    flash(res, 'success', 'کاربر و تمام داده‌های مرتبط حذف شد.');
    res.redirect('/admin/users');
  } catch (err) { next(err); }
});

module.exports = router;

router.post('/users/:id/group', requirePerm('manage_users'), async (req, res, next) => {
  try {
    const groupId = Number(req.body.group_id) || null;
    await db.query('UPDATE users SET group_id = $2, updated_at = NOW() WHERE id = $1', [Number(req.params.id), groupId]);
    await audit(req, 'user_group', 'user', req.params.id, { groupId });
    flash(res, 'success', 'گروه کاربر تغییر کرد.');
    res.redirect('/admin/users/' + req.params.id);
  } catch (err) { next(err); }
});

router.post('/users/:id/access', requirePerm('manage_roles'), async (req, res, next) => {
  try {
    const role = ['user', 'support', 'finance', 'admin', 'superadmin'].includes(req.body.role) ? req.body.role : 'user';
    if (role === 'superadmin' && req.user.role !== 'superadmin') {
      flash(res, 'error', 'فقط مدیر ارشد می‌تواند نقش مدیر ارشد بدهد.');
      return res.redirect('/admin/users/' + req.params.id);
    }
    const permissions = {};
    for (const key of Object.keys(perms.PERMISSIONS)) {
      permissions[key] = req.body['perm_' + key] === 'on';
    }
    const telegramId = String(req.body.telegram_chat_id || '').trim() || null;
    await db.query(
      `UPDATE users SET role = $2, permissions = $3::jsonb, telegram_chat_id = $4, updated_at = NOW() WHERE id = $1`,
      [Number(req.params.id), role, JSON.stringify(permissions), telegramId]
    );
    await audit(req, 'user_access', 'user', req.params.id, { role, telegramId });
    flash(res, 'success', 'سطح دسترسی ذخیره شد.');
    res.redirect('/admin/users/' + req.params.id);
  } catch (err) { next(err); }
});
