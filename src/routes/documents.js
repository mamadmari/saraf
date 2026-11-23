'use strict';

/**
 * Document archive (گالری مدارک) for every person and every company:
 * upload several files, rename the shown name, open/download, delete (soft),
 * and see when each file was created / last updated.
 */
const express = require('express');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const db = require('../db');
const config = require('../config');
const auth = require('../middleware/auth');
const perms = require('../lib/permissions');
const docstore = require('../services/documents');

const router = express.Router();
const TMP = path.join(docstore.BASE, 'tmp');
fs.mkdirSync(TMP, { recursive: true });

const upload = multer({
  storage: multer.diskStorage({
    destination: function (req, file, cb) { cb(null, TMP); },
    filename: function (req, file, cb) {
      cb(null, Date.now() + '-' + Math.random().toString(16).slice(2) + path.extname(String(file.originalname || '')));
    }
  }),
  limits: { fileSize: 25 * 1024 * 1024, files: 12 }
});

router.use(auth.loadSession('admin'));
router.use(auth.adminAccess);

function flash(res, type, text) { res.locals.setFlash(type, text); }

function requirePerm(permission, fallback) {
  return function (req, res, next) {
    if (!perms.can(req.user, permission)) {
      flash(res, 'error', 'شما دسترسی لازم برای این بخش را ندارید.');
      return res.redirect(fallback || '/admin/documents');
    }
    next();
  };
}

async function audit(req, action, targetId, meta) {
  await db.query(
    'INSERT INTO audit_log (actor_id, actor_role, action, target_type, target_id, meta, ip) VALUES ($1,$2,$3,$4,$5,$6,$7)',
    [req.user.id, req.user.role, action, 'document', targetId == null ? null : String(targetId),
      meta ? JSON.stringify(meta) : null, req.ip]
  ).catch(function () { });
}

function backTo(req, res, doc) {
  if (doc) return res.redirect('/admin/documents/' + doc.entity_type + '/' + doc.entity_id + '#' + doc.id);
  return res.redirect(req.get('referer') || '/admin/documents');
}

// --------------------------------------------------------------- overview
router.get('/', requirePerm('documents.view'), async function (req, res, next) {
  try {
    const tab = req.query.tab === 'companies' ? 'companies' : 'people';
    const q = String(req.query.q || '').trim();
    const like = q ? '%' + q + '%' : null;
    const people = await db.many(
      `SELECT u.id, u.full_name, u.phone, u.role, u.status,
              (SELECT COUNT(*)::int FROM documents d WHERE d.entity_type = 'user' AND d.entity_id = u.id AND d.deleted_at IS NULL) AS docs
       FROM users u
       WHERE ($1::text IS NULL OR u.full_name ILIKE $1 OR u.phone ILIKE $1)
       ORDER BY docs DESC, u.id DESC LIMIT 200`, [like]
    ).catch(function () { return []; });
    const companies = await db.many(
      `SELECT c.*,
              (SELECT COUNT(*)::int FROM documents d WHERE d.entity_type = 'company' AND d.entity_id = c.id AND d.deleted_at IS NULL) AS docs
       FROM companies c
       WHERE ($1::text IS NULL OR c.name ILIKE $1 OR c.legal_name ILIKE $1 OR c.phone ILIKE $1)
       ORDER BY c.id DESC LIMIT 200`, [like]
    ).catch(function () { return []; });
    const recent = await db.many(
      `SELECT d.*, u.full_name AS uploader_name FROM documents d
       LEFT JOIN users u ON u.id = d.uploaded_by
       WHERE d.deleted_at IS NULL ORDER BY d.created_at DESC LIMIT 12`
    ).catch(function () { return []; });
    const stats = await docstore.counts();
    res.render('admin/documents/index', {
      layout: 'admin', title: 'آرشیو مدارک', active: 'documents',
      tab: tab, q: q, people: people, companies: companies, recent: recent, stats: stats
    });
  } catch (err) { next(err); }
});
// ------------------------------------------------------- gallery: person
router.get('/user/:id(\\d+)', requirePerm('documents.view'), async function (req, res, next) {
  try {
    const user = await db.one(
      `SELECT id, full_name, phone, role, status, kyc_status, created_at FROM users WHERE id = $1`,
      [Number(req.params.id)]
    );
    if (!user) { flash(res, 'error', 'کاربر پیدا نشد.'); return res.redirect('/admin/documents'); }
    const files = await docstore.list('user', user.id, { q: req.query.q });
    res.render('admin/documents/gallery', {
      layout: 'admin', title: 'مدارک ' + (user.full_name || user.phone), active: 'documents',
      entityType: 'user', entity: user, entityLabel: user.full_name || user.phone,
      files: files, categories: docstore.CATEGORIES, q: req.query.q || '',
      backHref: '/admin/users/' + user.id, profileHref: '/admin/users/' + user.id
    });
  } catch (err) { next(err); }
});

// ------------------------------------------------------ gallery: company
router.get('/company/:id(\\d+)', requirePerm('documents.view'), async function (req, res, next) {
  try {
    const company = await db.one('SELECT * FROM companies WHERE id = $1', [Number(req.params.id)]);
    if (!company) { flash(res, 'error', 'شرکت پیدا نشد.'); return res.redirect('/admin/documents?tab=companies'); }
    const files = await docstore.list('company', company.id, { q: req.query.q });
    res.render('admin/documents/gallery', {
      layout: 'admin', title: 'مدارک ' + company.name, active: 'documents',
      entityType: 'company', entity: company, entityLabel: company.name,
      files: files, categories: docstore.CATEGORIES, q: req.query.q || '',
      backHref: '/admin/documents?tab=companies'
    });
  } catch (err) { next(err); }
});

router.post('/company', requirePerm('documents.upload'), async function (req, res, next) {
  try {
    const name = String(req.body.name || '').trim();
    if (name.length < 2) { flash(res, 'error', 'نام شرکت را وارد کنید.'); return res.redirect('/admin/documents?tab=companies'); }
    const row = await db.one(
      `INSERT INTO companies (name, legal_name, national_id, reg_no, phone, email, address, note, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [name, String(req.body.legal_name || '').trim() || null, String(req.body.national_id || '').trim() || null,
        String(req.body.reg_no || '').trim() || null, String(req.body.phone || '').trim() || null,
        String(req.body.email || '').trim() || null, String(req.body.address || '').trim() || null,
        String(req.body.note || '').trim() || null, req.user.id]
    );
    await audit(req, 'company_create', row.id, { name: name });
    flash(res, 'success', 'شرکت ثبت شد؛ حالا می‌توانید مدارکش را بارگذاری کنید.');
    res.redirect('/admin/documents/company/' + row.id);
  } catch (err) { next(err); }
});

router.post('/company/:id(\\d+)', requirePerm('documents.upload'), async function (req, res, next) {
  try {
    const id = Number(req.params.id);
    await db.query(
      `UPDATE companies SET name = $2, legal_name = $3, national_id = $4, reg_no = $5, phone = $6,
              email = $7, address = $8, note = $9, updated_at = NOW() WHERE id = $1`,
      [id, String(req.body.name || '').trim(), String(req.body.legal_name || '').trim() || null,
        String(req.body.national_id || '').trim() || null, String(req.body.reg_no || '').trim() || null,
        String(req.body.phone || '').trim() || null, String(req.body.email || '').trim() || null,
        String(req.body.address || '').trim() || null, String(req.body.note || '').trim() || null]
    );
    await audit(req, 'company_update', id, null);
    flash(res, 'success', 'اطلاعات شرکت به‌روززرسانی شد.');
    res.redirect('/admin/documents/company/' + id);
  } catch (err) { next(err); }
});

// -------------------------------------------------------------- upload
router.post('/upload', requirePerm('documents.upload'), upload.array('files', 12), async function (req, res, next) {
  const tmpFiles = req.files || [];
  try {
    const entityType = req.body.entity_type === 'company' ? 'company' : 'user';
    const entityId = Number(req.body.entity_id) || 0;
    const target = entityType === 'company' ? '/admin/documents/company/' + entityId : '/admin/documents/user/' + entityId;
    if (!entityId) { flash(res, 'error', 'پروندهٔ مقصد مشخص نیست.'); return res.redirect('/admin/documents'); }
    if (!tmpFiles.length) { flash(res, 'error', 'فایلی انتخاب نشد.'); return res.redirect(target); }
    let saved = 0;
    const failed = [];
    for (const file of tmpFiles) {
      try {
        await docstore.create({
          entity_type: entityType, entity_id: entityId,
          original_name: file.originalname, display_name: String(req.body.display_name || '').trim() || file.originalname,
          mime: file.mimetype, size_bytes: file.size, tmp_path: file.path,
          category: String(req.body.category || 'general'), note: String(req.body.note || '').trim() || null,
          title: String(req.body.title || '').trim() || null,
          actor_id: req.user.id, ip: req.ip
        });
        saved += 1;
      } catch (err) {
        failed.push(file.originalname + ': ' + err.message);
        try { fs.unlinkSync(file.path); } catch (_) { /* already moved */ }
      }
    }
    await audit(req, 'document_upload', null, { type: entityType, entity: entityId, saved: saved, failed: failed.length });
    flash(res, saved ? 'success' : 'error',
      (saved ? saved + ' فایل در آرشیو ثبت شد.' : 'هیچ فایلی ثبت نشد.') + (failed.length ? ' خطا: ' + failed.join(' | ') : ''));
    res.redirect(target);
  } catch (err) {
    tmpFiles.forEach(function (f) { try { fs.unlinkSync(f.path); } catch (_) { /* ignore */ } });
    next(err);
  }
});
// -------------------------------------------------------- rename / delete
router.post('/:id(\\d+)/rename', requirePerm('documents.rename'), async function (req, res, next) {
  try {
    const id = Number(req.params.id);
    const doc = await docstore.get(id);
    if (!doc) { flash(res, 'error', 'فایل پیدا نشد.'); return res.redirect('/admin/documents'); }
    await docstore.rename(id, {
      display_name: String(req.body.display_name || '').trim() || doc.display_name,
      title: req.body.title === undefined ? doc.title : req.body.title,
      category: String(req.body.category || doc.category),
      note: req.body.note
    }, { id: req.user.id, ip: req.ip });
    await audit(req, 'document_rename', id, { name: String(req.body.display_name || '').trim() });
    flash(res, 'success', 'نام نمایشی فایل تغییر کرد.');
    backTo(req, res, doc);
  } catch (err) { next(err); }
});

router.post('/:id(\\d+)/delete', requirePerm('documents.delete'), async function (req, res, next) {
  try {
    const id = Number(req.params.id);
    const doc = await docstore.get(id);
    if (!doc) { flash(res, 'error', 'فایل پیدا نشد.'); return res.redirect('/admin/documents'); }
    await docstore.remove(id, { id: req.user.id, ip: req.ip });
    await audit(req, 'document_delete', id, { name: doc.display_name });
    flash(res, 'success', 'فایل از گالری حذف شد (قابل بازگردانی).');
    backTo(req, res, doc);
  } catch (err) { next(err); }
});

router.post('/:id(\\d+)/restore', requirePerm('documents.delete'), async function (req, res, next) {
  try {
    const id = Number(req.params.id);
    const doc = await db.one('SELECT * FROM documents WHERE id = $1', [id]);
    if (!doc) { flash(res, 'error', 'فایل پیدا نشد.'); return res.redirect('/admin/documents'); }
    await docstore.restore(id, { id: req.user.id, ip: req.ip });
    await audit(req, 'document_restore', id, null);
    flash(res, 'success', 'فایل به گالری برگشت.');
    backTo(req, res, doc);
  } catch (err) { next(err); }
});
// ------------------------------------------------------- view / download
const MIME = {
  '.pdf': 'application/pdf', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
  '.webp': 'image/webp', '.gif': 'image/gif', '.tif': 'image/tiff', '.tiff': 'image/tiff',
  '.heic': 'image/heic', '.txt': 'text/plain; charset=utf-8', '.csv': 'text/csv; charset=utf-8',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.zip': 'application/zip', '.rar': 'application/vnd.rar', '.7z': 'application/x-7z-compressed'
};

function resolveFile(doc) {
  const abs = path.resolve(config.paths.uploads, String(doc.file_path || ''));
  const root = path.resolve(config.paths.uploads);
  if (abs.indexOf(root) !== 0 || !fs.existsSync(abs)) return null;
  return abs;
}

function sendDoc(req, res, doc, inline) {
  const abs = resolveFile(doc);
  if (!abs) return res.status(404).send('فایل روی سرور موجود نیست.');
  const ext = path.extname(String(doc.display_name || doc.file_path || '')).toLowerCase();
  const name = String(doc.display_name || ('document' + ext)).replace(/[\r\n"]/g, ' ');
  res.set('Content-Type', MIME[ext] || String(doc.mime || 'application/octet-stream'));
  res.set('Cache-Control', 'private, max-age=0, no-store');
  res.set('Content-Disposition',
    (inline ? 'inline' : 'attachment') + '; filename="' + name.replace(/[^\x20-\x7E]/g, '_') +
    '"; filename*=UTF-8\'\'' + encodeURIComponent(name));
  fs.createReadStream(abs).pipe(res);
}

router.get('/:id(\\d+)/view', requirePerm('documents.view'), async function (req, res, next) {
  try {
    const doc = await docstore.get(Number(req.params.id));
    if (!doc) return res.status(404).send('فایل پیدا نشد.');
    if (String(req.query.raw || '') === '1') return sendDoc(req, res, doc, true);
    const timeline = await docstore.timeline(doc.id);
    res.render('admin/documents/view', {
      layout: 'admin', title: doc.display_name, active: 'documents',
      doc: doc, timeline: timeline, categories: docstore.CATEGORIES
    });
  } catch (err) { next(err); }
});

router.get('/:id(\\d+)/download', requirePerm('documents.download'), async function (req, res, next) {
  try {
    const doc = await docstore.get(Number(req.params.id));
    if (!doc) return res.status(404).send('فایل پیدا نشد.');
    await docstore.event(doc.id, req.user.id, 'download', null, req.ip);
    await audit(req, 'document_download', doc.id, { name: doc.display_name });
    sendDoc(req, res, doc, false);
  } catch (err) { next(err); }
});

module.exports = router;

