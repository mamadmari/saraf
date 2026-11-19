'use strict';

const os = require('os');
const { exec } = require('child_process');
const db = require('../db');
const prices = require('./prices');
const A = require('../lib/amount');

function execSafe(cmd, timeout = 4000) {
  return new Promise((resolve) => {
    exec(cmd, { timeout }, (err, stdout) => resolve(err ? '' : String(stdout)));
  });
}

async function disk() {
  const out = await execSafe('df -k / | tail -1');
  const parts = out.trim().split(/\s+/);
  if (parts.length < 5) return null;
  const total = Number(parts[1]) * 1024;
  const used = Number(parts[2]) * 1024;
  const free = Number(parts[3]) * 1024;
  return { total, used, free, percent: total ? Math.round((used / total) * 100) : 0 };
}

async function pm2() {
  const raw = await execSafe('pm2 jlist 2>/dev/null');
  if (!raw) return [];
  try {
    const list = JSON.parse(raw);
    // only the exchange service is exposed here (other projects stay private)
    return list.filter((p) => p.name === 'saraf').map((p) => ({
      name: p.name,
      status: p.pm2_env?.status,
      restarts: p.pm2_env?.restart_time,
      uptime: p.pm2_env?.pm_uptime,
      cpu: p.monit?.cpu,
      memory: p.monit?.memory
    }));
  } catch (_) {
    return [];
  }
}

function cpuPercent() {
  const cpus = os.cpus() || [];
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    for (const key of Object.keys(cpu.times)) total += cpu.times[key];
    idle += cpu.times.idle;
  }
  return total ? Math.round((1 - idle / total) * 100) : 0;
}

async function snapshot() {
  const [diskInfo, pm2Info, dbSize, counts, trades, pending, recentErrors] = await Promise.all([
    disk(),
    pm2(),
    db.one("SELECT pg_size_pretty(pg_database_size(current_database())) AS size"),
    db.one(`SELECT
      (SELECT COUNT(*)::int FROM users WHERE role = 'user') AS users,
      (SELECT COUNT(*)::int FROM users WHERE created_at > NOW() - INTERVAL '24 hours') AS users_24h,
      (SELECT COUNT(*)::int FROM orders WHERE created_at > NOW() - INTERVAL '24 hours') AS orders_24h,
      (SELECT COUNT(*)::int FROM trades WHERE created_at > NOW() - INTERVAL '24 hours') AS trades_24h`),
    db.one(`SELECT COALESCE(SUM(notional),0) AS volume, COALESCE(COUNT(*),0)::int AS count
              FROM trades WHERE created_at > NOW() - INTERVAL '24 hours'`),
    db.one(`SELECT
      (SELECT COUNT(*)::int FROM deposits WHERE status = 'pending') AS deposits,
      (SELECT COUNT(*)::int FROM withdrawals WHERE status IN ('pending','approved','processing')) AS withdrawals,
      (SELECT COUNT(*)::int FROM kyc_requests WHERE status = 'pending') AS kyc,
      (SELECT COUNT(*)::int FROM tickets WHERE status <> 'closed') AS tickets`),
    db.many(`SELECT action, ip, created_at FROM audit_log ORDER BY id DESC LIMIT 8`)
  ]);

  const memTotal = os.totalmem();
  const memFree = os.freemem();

  return {
    time: Date.now(),
    host: {
      hostname: os.hostname(),
      platform: `${os.type()} ${os.release()}`,
      uptime: os.uptime(),
      load: os.loadavg().map((n) => Math.round(n * 100) / 100),
      cpuPercent: cpuPercent(),
      cores: (os.cpus() || []).length,
      memTotal,
      memUsed: memTotal - memFree,
      memPercent: Math.round(((memTotal - memFree) / memTotal) * 100),
      disk: diskInfo
    },
    app: {
      pid: process.pid,
      uptime: process.uptime(),
      memory: process.memoryUsage(),
      node: process.version,
      env: process.env.NODE_ENV
    },
    pm2: pm2Info,
    db: { size: dbSize?.size, ...counts },
    trades: { volume: String(trades.volume), count: trades.count },
    pending,
    prices: {
      source: prices.state.source,
      updatedAt: prices.state.updatedAt,
      usdt: A.toDb(prices.state.usdtToman),
      error: prices.state.lastError
    },
    audit: recentErrors
  };
}

module.exports = { snapshot };