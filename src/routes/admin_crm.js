'use strict';

/**
 * بخش «CRM» پنل مدیریت
 * پروندهٔ ۳۶۰ درجهٔ مشتری: پروفایل، موجودی، تایم‌لاین رویدادها، تیکت‌ها،
 * یادداشت‌های داخلی، برچسب‌ها و وظایف پیگیری. هیچ داده‌ای از سیستم‌های بیرونی
 * منتقل نمی‌شود؛ همه از همین دیتابیس صرافی خوانده می‌شود.
 */

const express = require('express');
const A = require('../lib/amount');
const db = require('../db');
const auth = require('../middleware/auth');
const wallet = require('../services/wallet');
const perms = require('../lib/permissions');

const router = express.Router();
router.use(auth.loadSession('admin'));
router.use(auth.adminAccess);

const PAGE_SIZE = 25;

function requirePerm(permission) {
  return (req, res, next) => {
    if (!perms.can(req.user, permission)) {
      res.locals.setFlash('error', 'شما دسترسی لازم برای این بخش را ندارید.');
      return res.redirect(req.get('referer') || '/admin');
    }
    next();
  };
}

router.use(requirePerm('crm_view'));

async function audit(req, action, targetType = null, targetId = null, meta = null) {
  await db.query(
    `INSERT INTO audit_log (actor_id, actor_role, action, target_type, target_id, meta, ip)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [req.user.id, req.user.role, action, targetType, targetId === null ? null : String(targetId),
      meta ? JSON.stringify(meta) : null, req.ip]
  );
}

function flash(res, type, text) { res.locals.setFlash(type, text); }

const KYC_LABEL = { approved: 'تایید شده', pending: 'در انتظار', rejected: 'رد شده', none: 'بدون احراز' };

// ------------------------------------------------------------ داشبورد CRM
router.get('/', async (req, res, next) => {
  try {
    const [c, segments, recentNotes, tasks, topUsers] = await Promise.all([
      db.one(`SELECT
        (SELECT COUNT(*)::int FROM users WHERE role = 'user') AS users,
        (SELECT COUNT(*)::int FROM users WHERE role = 'user' AND created_at > NOW() - interval '30 days') AS new30,
        (SELECT COUNT(*)::int FROM users WHERE role = 'user' AND (kyc1_status = 'pending' OR kyc2_status = 'pending' OR kyc3_status = 'pending' OR kyc_status = 'pending')) AS kyc_pending,
        (SELECT COUNT(*)::int FROM users WHERE role = 'user' AND kyc_status = 'approved') AS kyc_approved,
        (SELECT COUNT(*)::int FROM users WHERE role = 'user' AND last_login_at > NOW() - interval '7 days') AS active7,
        (SELECT COUNT(*)::int FROM users WHERE role = 'user' AND (last_login_at IS NULL OR last_login_at < NOW() - interval '30 days')) AS sleeping30,
        (SELECT COUNT(*)::int FROM tickets WHERE status = 'open') AS tickets,
        (SELECT COUNT(*)::int FROM crm_tasks WHERE status = 'open') AS tasks_open,
        (SELECT COUNT(*)::int FROM crm_tasks WHERE status = 'open' AND due_at IS NOT NULL AND due_at < NOW()) AS tasks_overdue,
        (SELECT COUNT(*)::int FROM users u WHERE u.role = 'user' AND NOT EXISTS (SELECT 1 FROM user_notes n WHERE n.user_id = u.id)) AS no_note`),
      db.one(`SELECT
        (SELECT COUNT(*)::int FROM users u WHERE u.role = 'user' AND u.level >= 2) AS level2,
        (SELECT COUNT(*)::int FROM balances b JOIN users u ON u.id = b.user_id
          WHERE u.role = 'user' AND b.asset_id = (SELECT id FROM assets WHERE symbol = 'IRT') AND b.available > 0) AS with_irt,
        (SELECT COUNT(*)::int FROM users u WHERE u.role = 'user' AND u.referral_code IS NOT NULL
          AND EXISTS (SELECT 1 FROM users r WHERE r.referred_by = u.id)) AS inviters`),
      db.many(`SELECT n.*, u.full_name AS admin_name, cu.phone AS user_phone, cu.full_name AS user_name
               FROM user_notes n LEFT JOIN users u ON u.id = n.admin_id LEFT JOIN users cu ON cu.id = n.user_id
               ORDER BY n.id DESC LIMIT 8`),
      db.many(`SELECT t.*, u.phone, u.full_name FROM crm_tasks t LEFT JOIN users u ON u.id = t.user_id
               WHERE t.status = 'open' ORDER BY (t.due_at IS NULL), t.due_at ASC, t.id DESC LIMIT 8`),
      db.many(`SELECT u.id, u.phone, u.full_name, u.level, u.kyc_status, b.available
               FROM users u JOIN balances b ON b.user_id = u.id
               WHERE u.role = 'user' AND b.asset_id = (SELECT id FROM assets WHERE symbol = 'IRT')
               ORDER BY b.available DESC LIMIT 6`)
    ]);
    res.render('admin/crm/dashboard', {
      layout: 'admin', title: 'CRM مشتریان', active: 'crm',
      counts: {
        users: c.users, new30: c.new30, kycPending: c.kyc_pending, kycApproved: c.kyc_approved,
        active7: c.active7, sleeping30: c.sleeping30, tickets: c.tickets,
        tasksOpen: c.tasks_open, tasksOverdue: c.tasks_overdue, noNote: c.no_note,
        level2: segments.level2, withIrt: segments.with_irt, inviters: segments.inviters
      },
      recentNotes, tasks, topUsers, KYC_LABEL
    });
  } catch (err) { next(err); }
});

// ------------------------------------------------------------ فهرست مخاطبین / بخش‌بندی
router.get('/contacts', async (req, res, next) => {
  try {
    const p = Math.max(1, Number(req.query.page) || 1);
    const q = String(req.query.q || '').trim();
    const kyc = ['approved', 'pending', 'rejected', 'none'].includes(req.query.kyc) ? String(req.query.kyc) : '';
    const level = req.query.level === '' || req.query.level === undefined ? '' : String(req.query.level);
    const groupId = Number(req.query.group) || 0;
    const hasIrt = req.query.has_irt === '1';
    const tag = String(req.query.tag || '').trim();
    const sort = ['new', 'balance', 'name', 'login'].includes(req.query.sort) ? String(req.query.sort) : 'new';
    const call = ['called', 'no_answer', 'answered', 'wrong_number', 'none'].includes(req.query.call) ? String(req.query.call) : '';
    const sms = ['sent', 'delivered', 'failed', 'blocked', 'none'].includes(req.query.sms) ? String(req.query.sms) : '';
    const followup = ['open', 'waiting', 'done', 'none'].includes(req.query.followup) ? String(req.query.followup) : '';
    const lifecycle = ['lead', 'active', 'vip', 'at_risk', 'churned'].includes(req.query.lifecycle) ? String(req.query.lifecycle) : '';
    const owner = Number(req.query.owner) || 0;

    const params = [];
    const where = [" WHERE u.role = 'user'"];
    if (q) {
      params.push('%' + q + '%');
      const i = params.length;
      where.push(`(u.phone ILIKE $${i} OR u.full_name ILIKE $${i} OR u.national_id ILIKE $${i} OR u.id::text = $${params.length + 1})`);
      params.push(q);
    }
    if (kyc === 'pending') where.push("(u.kyc_status = 'pending' OR u.kyc1_status = 'pending' OR u.kyc2_status = 'pending' OR u.kyc3_status = 'pending')");
    else if (kyc) { params.push(kyc); where.push(`u.kyc_status = $${params.length}`); }
    if (level !== '' && /^\d$/.test(level)) { params.push(Number(level)); where.push(`u.level = $${params.length}`); }
    if (groupId) { params.push(groupId); where.push(`u.group_id = $${params.length}`); }
    if (tag) { params.push('%' + tag + '%'); where.push(`array_to_string(COALESCE(u.crm_tags, '{}'), ',') ILIKE $${params.length}`); }
    if (call) { params.push(call); where.push(`u.crm_call_status = $${params.length}`); }
    if (sms) { params.push(sms); where.push(`u.crm_sms_status = $${params.length}`); }
    if (followup) { params.push(followup); where.push(`u.crm_followup_state = $${params.length}`); }
    if (lifecycle) { params.push(lifecycle); where.push(`u.crm_lifecycle = $${params.length}`); }
    if (owner) { params.push(owner); where.push(`u.crm_owner_id = $${params.length}`); }
    const having = hasIrt ? ' AND COALESCE(b.available, 0) > 0' : '';

    const orderBy = sort === 'balance' ? ' ORDER BY irt_available DESC NULLS LAST, u.id DESC'
      : sort === 'name' ? ' ORDER BY u.full_name ASC NULLS LAST, u.id DESC'
        : sort === 'login' ? ' ORDER BY u.last_login_at DESC NULLS LAST'
          : ' ORDER BY u.id DESC';

    const base = `FROM users u
      LEFT JOIN user_groups g ON g.id = u.group_id
      LEFT JOIN balances b ON b.user_id = u.id AND b.asset_id = (SELECT id FROM assets WHERE symbol = 'IRT')
      LEFT JOIN users o ON o.id = u.crm_owner_id
      ${where.join(' AND ')}${having}`;

    const [rows, total, groups, owners] = await Promise.all([
      db.many(`SELECT u.id, u.phone, u.full_name, u.national_id, u.level, u.status, u.kyc_status, u.kyc_stage,
                 u.kyc1_status, u.kyc2_status, u.kyc3_status, u.created_at, u.last_login_at, u.crm_tags,
                 u.crm_call_status, u.crm_sms_status, u.crm_followup_state, u.crm_lifecycle,
                 u.crm_owner_id, u.crm_last_contact_at, o.full_name AS owner_name,
                 g.name AS group_name, COALESCE(b.available, 0) AS irt_available,
                 (SELECT COUNT(*)::int FROM tickets t WHERE t.user_id = u.id AND t.status = 'open') AS open_tickets,
                 (SELECT COUNT(*)::int FROM user_notes n WHERE n.user_id = u.id) AS notes_count,
                 (SELECT COUNT(*)::int FROM crm_tasks ct WHERE ct.user_id = u.id AND ct.status = 'open') AS open_tasks
               ${base}${orderBy} LIMIT ${PAGE_SIZE} OFFSET ${(p - 1) * PAGE_SIZE}`, params),
      db.one('SELECT COUNT(*)::int AS c ' + base, params),
      db.many('SELECT id, name FROM user_groups ORDER BY id'),
      db.many("SELECT id, COALESCE(full_name, phone) AS name FROM users WHERE role IN ('support','finance','admin','superadmin') AND status = 'active' ORDER BY id")
    ]);
    res.render('admin/crm/contacts', {
      layout: 'admin', title: 'مخاطبین CRM', active: 'crm-contacts', rows,
      groups, owners, total: total.c, page: p, pages: Math.max(1, Math.ceil(total.c / PAGE_SIZE)), KYC_LABEL,
      filters: { q, kyc, level, group: groupId, has_irt: hasIrt ? '1' : '', tag, sort, call, sms, followup, lifecycle, owner }
    });
  } catch (err) { next(err); }
});
// ------------------------------------------------------------ پرونده ۳۶۰ درجه کاربر
router.get('/user/:id', async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const user = await db.one(
      `SELECT u.*, g.name AS group_name FROM users u LEFT JOIN user_groups g ON g.id = u.group_id WHERE u.id = $1`,
      [id]
    );
    if (!user) {
      flash(res, 'error', 'کاربر پیدا نشد.');
      return res.redirect('/admin/crm/contacts');
    }
    const [balances, stats, notes, tasks, tickets, deposits, withdrawals, logins] = await Promise.all([
      wallet.list(id).catch(function () { return []; }),
      db.one(`SELECT
        (SELECT COUNT(*)::int FROM deposits WHERE user_id = $1) AS deposits_c,
        (SELECT COALESCE(SUM(amount),0) FROM deposits WHERE user_id = $1 AND status = 'paid') AS deposits_sum,
        (SELECT COUNT(*)::int FROM withdrawals WHERE user_id = $1) AS withdrawals_c,
        (SELECT COALESCE(SUM(amount),0) FROM withdrawals WHERE user_id = $1 AND stage = 'paid') AS withdrawals_sum,
        (SELECT COUNT(*)::int FROM tickets WHERE user_id = $1) AS tickets_c,
        (SELECT COUNT(*)::int FROM tickets WHERE user_id = $1 AND status = 'open') AS tickets_open,
        (SELECT COUNT(*)::int FROM orders WHERE user_id = $1) AS orders_c,
        (SELECT COUNT(*)::int FROM crm_tasks WHERE user_id = $1 AND status = 'open') AS tasks_open`, [id]),
      db.many(`SELECT n.*, a.full_name AS admin_name FROM user_notes n LEFT JOIN users a ON a.id = n.admin_id
               WHERE n.user_id = $1 ORDER BY n.id DESC LIMIT 30`, [id]),
      db.many(`SELECT t.*, u.full_name AS assignee_name FROM crm_tasks t LEFT JOIN users u ON u.id = t.assignee_id
               WHERE t.user_id = $1 ORDER BY (t.status = 'done'), t.id DESC LIMIT 30`, [id]),
      db.many(`SELECT * FROM tickets WHERE user_id = $1 ORDER BY id DESC LIMIT 15`, [id]),
      db.many(`SELECT d.*, a.symbol FROM deposits d JOIN assets a ON a.id = d.asset_id
               WHERE d.user_id = $1 ORDER BY d.id DESC LIMIT 10`, [id]),
      db.many(`SELECT w.*, a.symbol FROM withdrawals w JOIN assets a ON a.id = w.asset_id
               WHERE w.user_id = $1 ORDER BY w.id DESC LIMIT 10`, [id]),
      db.many(`SELECT * FROM sessions WHERE user_id = $1 ORDER BY id DESC LIMIT 6`, [id]).catch(function () { return []; })
    ]);

    const irt = balances.find(function (b) { return b.symbol === 'IRT'; });
    const cryptoRows = balances.filter(function (b) { return b.symbol !== 'IRT' && (A.parse(b.available || 0) + A.parse(b.locked || 0)) > 0n; });

    const timeline = [];
    deposits.forEach(function (d) { timeline.push({ kind: 'deposit', at: d.created_at, title: 'واریز ' + d.symbol, amount: d.amount, symbol: d.symbol, status: d.status, id: d.id }); });
    withdrawals.forEach(function (w) { timeline.push({ kind: 'withdrawal', at: w.created_at, title: 'برداشت ' + w.symbol, amount: w.amount, symbol: w.symbol, status: w.status, id: w.id }); });
    tickets.forEach(function (t) { timeline.push({ kind: 'ticket', at: t.created_at, title: 'تیکت: ' + t.subject, status: t.status, id: t.id }); });
    notes.forEach(function (n) { timeline.push({ kind: 'note', at: n.created_at, title: 'یادداشت داخلی', body: n.body, id: n.id }); });
    timeline.sort(function (a, b) { return new Date(b.at) - new Date(a.at); });

    res.render('admin/crm/user', {
      layout: 'admin', title: 'پرونده ' + (user.full_name || user.phone), active: 'crm-contacts',
      user, balances, irt, cryptoRows, stats, notes, tasks, tickets, timeline, logins, KYC_LABEL,
      irtSum: A.parse(stats.deposits_sum), wdSum: A.parse(stats.withdrawals_sum)
    });
  } catch (err) { next(err); }
});

// ------------------------------------------------------------ یادداشت داخلی
router.post('/user/:id/note', requirePerm('crm_manage'), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const body = String(req.body.body || '').trim();
    if (!id || !body) { flash(res, 'error', 'متن یادداشت خالی است.'); return res.redirect('/admin/crm/user/' + id); }
    await db.query('INSERT INTO user_notes (user_id, admin_id, body) VALUES ($1,$2,$3)', [id, req.user.id, body.slice(0, 4000)]);
    await audit(req, 'crm_note', 'user', id, { preview: body.slice(0, 80) });
    flash(res, 'success', 'یادداشت ثبت شد.');
    res.redirect('/admin/crm/user/' + id + '#notes');
  } catch (err) { next(err); }
});

// ------------------------------------------------------------ برچسب‌ها
router.post('/user/:id/tags', requirePerm('crm_manage'), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const tags = String(req.body.tags || '')
      .split(',').map(function (t) { return t.trim(); }).filter(Boolean).slice(0, 12);
    await db.query('UPDATE users SET crm_tags = $2::text[] WHERE id = $1', [id, tags]);
    await audit(req, 'crm_tags', 'user', id, { tags });
    flash(res, 'success', 'برچسب‌ها به‌روزرسانی شد.');
    res.redirect('/admin/crm/user/' + id + '#profile');
  } catch (err) { next(err); }
});

// ------------------------------------------------------------ وظایف پیگیری
router.get('/tasks', async (req, res, next) => {
  try {
    const status = ['open', 'done', 'all'].includes(req.query.status) ? String(req.query.status) : 'open';
    const params = [];
    const where = [];
    if (status !== 'all') { params.push(status); where.push(`t.status = $${params.length}`); }
    const q = String(req.query.q || '').trim();
    if (q) {
      params.push('%' + q + '%');
      const i = params.length;
      where.push(`(t.title ILIKE $${i} OR t.body ILIKE $${i} OR u.phone ILIKE $${i} OR u.full_name ILIKE $${i})`);
    }
    const rows = await db.many(
      `SELECT t.*, u.phone, u.full_name, a.full_name AS assignee_name, c.full_name AS creator_name
       FROM crm_tasks t
       LEFT JOIN users u ON u.id = t.user_id
       LEFT JOIN users a ON a.id = t.assignee_id
       LEFT JOIN users c ON c.id = t.created_by
       ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
       ORDER BY (t.status = 'done'), (t.due_at IS NULL), t.due_at ASC, t.id DESC LIMIT 200`, params
    );
    const staff = await db.many("SELECT id, full_name, phone FROM users WHERE role IN ('admin','superadmin','support','finance') AND status = 'active' ORDER BY id");
    res.render('admin/crm/tasks', {
      layout: 'admin', title: 'وظایف و پیگیری‌ها', active: 'crm-tasks', rows, staff, status,
      filters: { q }, today: new Date().toISOString().slice(0, 10)
    });
  } catch (err) { next(err); }
});

router.post('/tasks', requirePerm('crm_manage'), async (req, res, next) => {
  try {
    const title = String(req.body.title || '').trim();
    if (!title) { flash(res, 'error', 'عنوان وظیفه را وارد کنید.'); return res.redirect('/admin/crm/tasks'); }
    const userId = Number(req.body.user_id) || null;
    const kind = ['followup', 'kyc', 'payment', 'call', 'other'].includes(req.body.kind) ? req.body.kind : 'followup';
    const priority = Math.min(3, Math.max(1, Number(req.body.priority) || 2));
    const due = String(req.body.due_at || '').trim();
    const dueAt = /^\d{4}-\d{2}-\d{2}$/.test(due) ? due : null;
    const assignee = Number(req.body.assignee_id) || req.user.id;
    const row = await db.one(
      `INSERT INTO crm_tasks (user_id, title, body, kind, priority, assignee_id, due_at, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [userId, title.slice(0, 200), String(req.body.body || '').trim() || null, kind, priority, assignee, dueAt, req.user.id]
    );
    await audit(req, 'crm_task_create', 'crm_task', row.id, { title, userId });
    flash(res, 'success', 'وظیفه ثبت شد.');
    res.redirect(req.body.back || '/admin/crm/tasks');
  } catch (err) { next(err); }
});

router.post('/tasks/:id/done', requirePerm('crm_manage'), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    await db.query("UPDATE crm_tasks SET status = 'done', done_at = NOW() WHERE id = $1 AND status = 'open'", [id]);
    await audit(req, 'crm_task_done', 'crm_task', id);
    flash(res, 'success', 'وظیفه انجام شد.');
    res.redirect(req.get('referer') || '/admin/crm/tasks');
  } catch (err) { next(err); }
});

router.post('/tasks/:id/delete', requirePerm('crm_manage'), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    await db.query('DELETE FROM crm_tasks WHERE id = $1', [id]);
    await audit(req, 'crm_task_delete', 'crm_task', id);
    flash(res, 'success', 'وظیفه حذف شد.');
    res.redirect(req.get('referer') || '/admin/crm/tasks');
  } catch (err) { next(err); }
});

module.exports = router;