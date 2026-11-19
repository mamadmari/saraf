'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const config = require('../config');

fs.mkdirSync(config.paths.uploads, { recursive: true });

const ALLOWED = new Set(['.jpg', '.jpeg', '.png', '.webp', '.pdf', '.heic']);

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, config.paths.uploads),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    cb(null, `${Date.now()}-${crypto.randomBytes(8).toString('hex')}${ext}`);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: config.uploadMaxMb * 1024 * 1024, files: 2 },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const mime = String(file.mimetype || '').toLowerCase();
    const mimeOk = mime.indexOf('image/') === 0 || mime === 'application/pdf' || mime === 'application/octet-stream';
    if (ALLOWED.has(ext) || mimeOk) return cb(null, true);
    const err = new Error('فرمت فایل مجاز نیست؛ لطفاً تصویر (jpg/png/webp) یا PDF ارسال کنید.');
    err.status = 400;
    return cb(err);
  }
});

function uploadGuard(mw) {
  return function (req, res, next) {
    mw(req, res, function (err) {
      if (!err) return next();
      const msg = err.code === 'LIMIT_FILE_SIZE'
        ? 'حجم فایل بیشتر از حد مجاز است.'
        : (err.message || 'خطا در بارگذاری فایل.');
      if (typeof res.locals.setFlash === 'function') res.locals.setFlash('error', msg);
      const back = String(req.originalUrl || '/').split('?')[0];
      return res.redirect(back);
    });
  };
}

module.exports = { upload, uploadGuard };
const fs2 = require('fs');

/** removes uploaded files whose real content does not match an allowed type */
function verifyUpload(req, res, next) {
  const files = [];
  if (req.file) files.push(req.file.path);
  if (req.files) {
    for (const list of Object.values(req.files)) {
      for (const f of list) files.push(f.path);
    }
  }
  const magic = { pdf: [0x25, 0x50, 0x44, 0x46], png: [0x89, 0x50, 0x4e, 0x47], jpg: [0xff, 0xd8, 0xff] };
  let bad = null;
  for (const file of files) {
    try {
      const buf = Buffer.alloc(4);
      const fd = fs2.openSync(file, 'r');
      fs2.readSync(fd, buf, 0, 4, 0);
      fs2.closeSync(fd);
      const isOk = Object.values(magic).some((sig) => sig.every((b, i) => buf[i] === b)) ||
        (buf.toString('ascii', 0, 4) === 'RIFF');
      if (!isOk) bad = file;
    } catch (_) { bad = file; }
  }
  if (bad) {
    for (const file of files) { try { fs2.unlinkSync(file); } catch (_) {} }
    if (typeof res.locals.setFlash === 'function') res.locals.setFlash('error', 'فایل بارگذاری‌شده معتبر نیست؛ فقط تصویر (jpg/png/webp) یا PDF مجاز است.');
    return res.redirect(String(req.originalUrl || '/').split('?')[0]);
  }
  next();
}

module.exports.verifyUpload = verifyUpload;
