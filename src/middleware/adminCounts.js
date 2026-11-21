'use strict';

/**
 * Cached counters for the admin shell (nav badges + notification rail).
 * Mounted on /admin so every admin page gets res.locals.adminCounts, and the
 * same numbers are served live via GET /admin/api/badges (10s polling).
 */

const db = require('../db');

let cache = { data: null, at: 0 };
const TTL = 4000;

async function compute() {
  return db.one(
    `SELECT
       (SELECT COUNT(*)::int FROM desk_orders WHERE status = 'pending' AND side IN ('sell_to_user','buy')) AS desk_sell,
       (SELECT COUNT(*)::int FROM desk_orders WHERE status = 'pending' AND side IN ('buy_from_user','sell')) AS desk_buy,
       (SELECT COUNT(*)::int FROM deposits WHERE status = 'pending') AS deposits,
       (SELECT COUNT(*)::int FROM withdrawals WHERE status = 'pending' AND COALESCE(stage,'op1') = 'op1') AS withdrawals_op1,
       (SELECT COUNT(*)::int FROM withdrawals WHERE stage = 'op2' AND status IN ('pending','approved')) AS withdrawals_op2,
       (SELECT COUNT(*)::int FROM withdrawals WHERE stage = 'payable') AS withdrawals_payable,
       (SELECT COUNT(*)::int FROM withdrawals WHERE status IN ('pending','approved','processing')) AS withdrawals,
       (SELECT COUNT(*)::int FROM kyc_docs WHERE status = 'pending') AS kyc_docs,
       (SELECT COUNT(*)::int FROM kyc_requests WHERE status = 'pending') AS kyc_req,
       (SELECT COUNT(*)::int FROM tickets WHERE status = 'open') AS tickets,
       (SELECT COUNT(*)::int FROM users WHERE role <> 'system') AS users,
       (SELECT COUNT(*)::int FROM users u WHERE u.role <> 'system' AND u.created_at > now() - interval '30 days' AND NOT EXISTS (SELECT 1 FROM user_notes n WHERE n.user_id = u.id)) AS new_users,
       (SELECT COUNT(*)::int FROM desk_orders WHERE status = 'pending' AND (note IS NULL OR note = '')) AS desk_no_note,
       (SELECT COUNT(*)::int FROM crm_tasks WHERE status = 'open' AND (due_at IS NULL OR due_at < NOW() + interval '2 days')) AS crm_tasks,
       (SELECT COUNT(*)::int FROM crm_tasks WHERE status = 'open' AND due_at IS NOT NULL AND due_at < NOW()) AS crm_overdue,
       (SELECT COUNT(*)::int FROM users WHERE role = 'user' AND crm_followup_state = 'open') AS crm_followups,
       (SELECT COUNT(*)::int FROM withdrawal_compensations WHERE status = 'pending') AS compensation_pending,
       (SELECT COUNT(*)::int FROM loyalty_periods WHERE status = 'draft') AS loyalty_pending,
       (SELECT COUNT(*)::int FROM crm_campaigns WHERE status = 'draft') AS campaigns_draft,
       (SELECT COUNT(*)::int FROM voucher_sales WHERE status = 'pending') AS voucher_sales_pending,
       (SELECT COUNT(*)::int FROM voucher_codes WHERE status = 'active') AS vouchers_active`
  );
}

async function get(fresh) {
  if (fresh || !cache.data || Date.now() - cache.at > TTL) {
    cache.data = await compute();
    cache.at = Date.now();
  }
  return cache.data;
}

module.exports = async function adminCounts(req, res, next) {
  try {
    res.locals.adminCounts = await get(false);
  } catch (_) {
    res.locals.adminCounts = cache.data || {};
  }
  next();
};

module.exports.get = get;
module.exports.compute = compute;