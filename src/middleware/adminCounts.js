'use strict';

/**
 * Small cached counters rendered by the admin shell (nav badges + quick cards).
 * Mounted on /admin before the admin routers so every admin page can use
 * res.locals.adminCounts without extra queries.
 */

const db = require('../db');

let cache = { data: null, at: 0 };
const TTL = 5000;

module.exports = async function adminCounts(req, res, next) {
  try {
    if (!cache.data || Date.now() - cache.at > TTL) {
      cache.data = await db.one(
        `SELECT
           (SELECT COUNT(*)::int FROM desk_orders WHERE status = 'pending' AND side IN ('sell_to_user','buy')) AS desk_sell,
           (SELECT COUNT(*)::int FROM desk_orders WHERE status = 'pending' AND side IN ('buy_from_user','sell')) AS desk_buy,
           (SELECT COUNT(*)::int FROM deposits WHERE status = 'pending') AS deposits,
           (SELECT COUNT(*)::int FROM withdrawals WHERE status IN ('pending','approved','processing')) AS withdrawals,
           (SELECT COUNT(*)::int FROM kyc_docs WHERE status = 'pending') AS kyc_docs,
           (SELECT COUNT(*)::int FROM kyc_requests WHERE status = 'pending') AS kyc_req,
           (SELECT COUNT(*)::int FROM tickets WHERE status = 'open') AS tickets,
           (SELECT COUNT(*)::int FROM users WHERE role <> 'system') AS users,
           (SELECT COUNT(*)::int FROM users u WHERE u.role <> 'system' AND u.created_at > now() - interval '30 days' AND NOT EXISTS (SELECT 1 FROM user_notes n WHERE n.user_id = u.id)) AS new_users,
           (SELECT COUNT(*)::int FROM desk_orders WHERE status = 'pending' AND (note IS NULL OR note = '')) AS desk_no_note,
           (SELECT COUNT(*)::int FROM withdrawals WHERE stage = 'op2' AND status IN ('pending','approved')) AS finance_review2,
           (SELECT COUNT(*)::int FROM withdrawals WHERE stage = 'payable') AS finance_payable,
           (SELECT COUNT(*)::int FROM crm_tasks WHERE status = 'open' AND (due_at IS NULL OR due_at < NOW() + interval '2 days')) AS crm_tasks`
      );
      cache.at = Date.now();
    }
    res.locals.adminCounts = cache.data;
  } catch (_) {
    res.locals.adminCounts = cache.data || {};
  }
  next();
};
