'use strict';

const db = require('../db');

const IGNORED = /^\/(css|js|img|fonts|favicon|uploads)\/|^\/health$/;

/**
 * Stores every page view / request — including clicks on links and forms —
 * so the audit trail is complete (no retention limit).
 */
module.exports = () => (req, res, next) => {
  if (IGNORED.test(req.path)) return next();
  const started = Date.now();
  res.on('finish', () => {
    if (req.method === 'OPTIONS') return;
    const row = [
      req.user?.id || null,
      req.user?.role || null,
      String(req.originalUrl || req.url).slice(0, 500),
      req.method,
      res.statusCode,
      Date.now() - started,
      (req.ip || '').slice(0, 60),
      String(req.get('user-agent') || '').slice(0, 250),
      String(req.get('referer') || '').slice(0, 300)
    ];
    db.query(
      `INSERT INTO page_views (user_id, role, path, method, status, ms, ip, ua, ref)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      row
    ).catch(() => {});
  });
  next();
};