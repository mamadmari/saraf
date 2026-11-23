'use strict';

/**
 * Document archive: every person (users) and every company can own a gallery of
 * files. Files live under public/uploads/documents/<entity>/<id>/ and the metadata
 * (display name, category, size, sha256, timestamps) is in the documents table.
 * Deleting is soft: the row keeps its history and the file stays on disk.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const db = require('../db');
const config = require('../config');

const BASE = path.join(config.paths.uploads, 'documents');

const CATEGORIES = [
  { key: 'general', label: 'عمومی' },
  { key: 'id', label: 'هویت / کارت ملی' },
  { key: 'passport', label: 'گذرنامه' },
  { key: 'contract', label: 'قرارداد' },
  { key: 'receipt', label: 'رسید پرداخت' },
  { key: 'bank', label: 'مدارک بانکی' },
  { key: 'company', label: 'مدارک شرکت' },
  { key: 'legal', label: 'مجوز و اساسنامه' },
  { key: 'other', label: 'سایر' }
];

const ALLOWED_EXT = ['.pdf', '.jpg', '.jpeg', '.png', '.webp', '.gif', '.tiff', '.tif', '.heic', '.doc', '.docx', '.xls', '.xlsx', '.csv', '.txt', '.zip', '.rar', '.7z'];

function entityDir(type, id) {
  const t = type === 'company' ? 'company' : 'user';
  const dir = path.join(BASE, t, String(Number(id) || 0));
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function cleanName(name, fallback) {
  const base = path.basename(String(name || '').replace(/[\\/:*?"<>|]/g, ' ')).trim();
  return (base || fallback || 'document').slice(0, 180);
}

function sizeText(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1024 / 1024).toFixed(2) + ' MB';
}

function isImage(mime, name) {
  return /^image\//i.test(String(mime || '')) || /\.(png|jpe?g|webp|gif|tiff?)$/i.test(String(name || ''));
}

function sha256File(file) {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  } catch (_) { return null; }
}
async function list(type, id, opts) {
  const where = ['d.entity_type = $1', 'd.entity_id = $2', 'd.deleted_at IS NULL'];
  const params = [type === 'company' ? 'company' : 'user', Number(id) || 0];
  const q = String((opts && opts.q) || '').trim();
  if (q) {
    params.push('%' + q + '%');
    where.push('(d.display_name ILIKE $' + params.length + ' OR d.title ILIKE $' + params.length + ' OR d.note ILIKE $' + params.length + ')');
  }
  const rows = await db.many(
    `SELECT d.*, u.full_name AS uploader_name FROM documents d
     LEFT JOIN users u ON u.id = d.uploaded_by
     WHERE ${where.join(' AND ')} ORDER BY d.created_at DESC LIMIT 400`, params
  ).catch(function () { return []; });
  rows.forEach(function (r) {
    r.size_text = sizeText(r.size_bytes);
    r.is_image = isImage(r.mime, r.display_name);
    r.ext = path.extname(String(r.display_name || '')).replace('.', '').toLowerCase();
  });
  return rows;
}

async function counts() {
  const row = await db.one(
    `SELECT COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE entity_type = 'user')::int AS users,
            COUNT(*) FILTER (WHERE entity_type = 'company')::int AS companies,
            COALESCE(SUM(size_bytes),0)::bigint AS bytes
     FROM documents WHERE deleted_at IS NULL`
  ).catch(function () { return { total: 0, users: 0, companies: 0, bytes: 0 }; });
  row.size_text = sizeText(row.bytes);
  return row;
}

async function get(id) {
  return db.one('SELECT * FROM documents WHERE id = $1 AND deleted_at IS NULL', [Number(id) || 0]);
}

async function create(input) {
  const type = input.entity_type === 'company' ? 'company' : 'user';
  const entityId = Number(input.entity_id) || 0;
  if (!entityId) throw new Error('شناسهٔ پرونده مشخص نیست');
  const dir = entityDir(type, entityId);
  const ext = path.extname(input.original_name || input.file_name || '').toLowerCase();
  if (ext && ALLOWED_EXT.indexOf(ext) === -1) throw new Error('فرمت فایل مجاز نیست: ' + ext);
  const finalName = Date.now() + '-' + crypto.randomBytes(6).toString('hex') + ext;
  const dest = path.join(dir, finalName);
  fs.renameSync(input.tmp_path, dest);
  const rel = path.relative(config.paths.uploads, dest).split(path.sep).join('/');
  const row = await db.one(
    `INSERT INTO documents (entity_type, entity_id, title, display_name, original_name, mime, size_bytes, sha256, file_path, category, note, uploaded_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
    [type, entityId, String(input.title || '').trim() || null,
      cleanName(input.display_name || input.original_name, 'document'),
      cleanName(input.original_name, 'document'),
      String(input.mime || '').slice(0, 120) || null,
      Number(input.size_bytes) || 0, sha256File(dest), rel,
      String(input.category || 'general'), String(input.note || '').trim() || null,
      Number(input.actor_id) || null]
  );
  await event(row.id, input.actor_id, 'upload',
    { name: cleanName(input.display_name || input.original_name), type: type, entity: entityId }, input.ip);
  return row.id;
}

async function rename(id, patch, actor) {
  const row = await get(id);
  if (!row) throw new Error('فایل یافت نشد');
  const display = patch.display_name === undefined ? row.display_name : cleanName(patch.display_name, row.display_name);
  await db.query(
    `UPDATE documents SET display_name = $2, title = $3, category = $4, note = $5, updated_at = NOW() WHERE id = $1`,
    [row.id, display,
      patch.title === undefined ? row.title : (String(patch.title || '').trim() || null),
      patch.category ? String(patch.category) : row.category,
      patch.note === undefined ? row.note : (String(patch.note || '').trim() || null)]
  );
  await event(row.id, actor && actor.id, 'rename', { from: row.display_name, to: display }, actor && actor.ip);
}

async function remove(id, actor) {
  const row = await get(id);
  if (!row) throw new Error('فایل یافت نشد');
  await db.query('UPDATE documents SET deleted_at = NOW(), updated_at = NOW() WHERE id = $1', [row.id]);
  await event(row.id, actor && actor.id, 'delete', { name: row.display_name }, actor && actor.ip);
}

async function restore(id, actor) {
  await db.query('UPDATE documents SET deleted_at = NULL, updated_at = NOW() WHERE id = $1', [Number(id) || 0]);
  await event(Number(id) || 0, actor && actor.id, 'restore', null, actor && actor.ip);
}

async function event(documentId, actorId, action, meta, ip) {
  await db.query(
    'INSERT INTO document_events (document_id, actor_id, action, meta, ip) VALUES ($1,$2,$3,$4,$5)',
    [documentId || null, actorId || null, action, meta ? JSON.stringify(meta) : null, ip || null]
  ).catch(function () {});
}

async function timeline(documentId) {
  return db.many(
    `SELECT e.*, u.full_name AS actor_name FROM document_events e
     LEFT JOIN users u ON u.id = e.actor_id WHERE e.document_id = $1 ORDER BY e.id DESC LIMIT 100`,
    [Number(documentId) || 0]
  ).catch(function () { return []; });
}

module.exports = {
  BASE, CATEGORIES, ALLOWED_EXT, entityDir, cleanName, sizeText, isImage,
  list, counts, get, create, rename, remove, restore, event, timeline
};
