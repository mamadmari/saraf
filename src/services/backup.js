'use strict';

/**
 * File-organised backup bundles for everything that lives on this server.
 *
 * `scripts/backup-bundle.sh` does the real work (databases, project sources,
 * configs, uploads, docs) and writes manifest.json + SHA256 next to the archive;
 * this service only starts it, tracks the row in backup_bundles and hands out
 * short-lived download tokens for the owner.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const db = require('../db');
const config = require('../config');

const ROOT = '/opt/backups/bundles';
const SCRIPT = path.join(config.paths.root, 'scripts', 'backup-bundle.sh');

function stamp() {
  const d = new Date();
  const p = function (n) { return String(n).padStart(2, '0'); };
  return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
}

function sha256File(file) {
  return new Promise(function (resolve) {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(file);
    stream.on('data', function (chunk) { hash.update(chunk); });
    stream.on('end', function () { resolve(hash.digest('hex')); });
    stream.on('error', function () { resolve(null); });
  });
}

async function start(actorId) {
  const name = 'wolfpack-' + stamp();
  fs.mkdirSync(ROOT, { recursive: true });
  const row = await db.one(
    "INSERT INTO backup_bundles (name, status, created_by, note) VALUES ($1,'running',$2,$3) RETURNING id",
    [name, actorId || null, 'بکاپ کامل دستی از کنسول سازنده']
  );
  const logFile = path.join(ROOT, name + '.log');
  const out = fs.openSync(logFile, 'a');
  const child = spawn('/bin/bash', [SCRIPT, name], { detached: true, stdio: ['ignore', out, out], cwd: config.paths.root });
  child.unref();
  return { id: row.id, name: name, log: logFile };
}

/** Marks finished runs as ready (archive + manifest exist) and records size/sha256. */
async function reconcile() {
  const rows = await db.many("SELECT id, name FROM backup_bundles WHERE status = 'running'").catch(function () { return []; });
  for (const row of rows) {
    const archive = path.join(ROOT, row.name + '.tar.gz');
    const manifestFile = path.join(ROOT, row.name, 'manifest.json');
    if (!fs.existsSync(archive)) continue;
    let manifest = null;
    try { manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8')); } catch (_) { manifest = null; }
    let size = 0;
    try { size = fs.statSync(archive).size; } catch (_) { /* none */ }
    const sum = await sha256File(archive);
    let log = '';
    try { log = String(fs.readFileSync(path.join(ROOT, row.name + '.log'), 'utf8')).slice(-6000); } catch (_) { /* none */ }
    await db.query(
      "UPDATE backup_bundles SET status = 'ready', path = $2, size_bytes = $3, sha256 = $4, manifest = $5, log = $6 WHERE id = $1",
      [row.id, archive, size, sum, manifest ? JSON.stringify(manifest) : null, log]
    ).catch(function () { /* ignore */ });
  }
}

async function list(limit) {
  await reconcile();
  return db.many('SELECT * FROM backup_bundles ORDER BY id DESC LIMIT $1', [Math.min(50, Number(limit) || 12)])
    .catch(function () { return []; });
}

async function createToken(bundleId, actorId, hours) {
  const token = crypto.randomBytes(32).toString('base64url');
  await db.query(
    `INSERT INTO backup_tokens (token_hash, bundle_id, created_by, expires_at)
     VALUES ($1,$2,$3, NOW() + ($4 || ' hours')::interval)`,
    [crypto.createHash('sha256').update(token).digest('hex'), bundleId, actorId || null, String(Math.min(720, Math.max(1, Number(hours) || 168)))]
  );
  return token;
}

async function bundleByToken(token) {
  const hash = crypto.createHash('sha256').update(String(token || '')).digest('hex');
  const row = await db.one(
    `SELECT t.id AS token_id, t.uses, b.id AS bundle_id, b.name, b.path, b.size_bytes, b.sha256
     FROM backup_tokens t JOIN backup_bundles b ON b.id = t.bundle_id
     WHERE t.token_hash = $1 AND t.expires_at > NOW() AND t.uses < 500 AND b.status = 'ready'`,
    [hash]
  );
  if (!row || !row.path || !fs.existsSync(row.path)) return null;
  await db.query('UPDATE backup_tokens SET uses = uses + 1, last_used_at = NOW() WHERE id = $1', [row.token_id]);
  return row;
}

module.exports = { ROOT, SCRIPT, start, reconcile, list, createToken, bundleByToken, sha256File };
