'use strict';

/**
 * Private uploads: KYC documents and selfies are never public.
 * Owner or staff only; `?download=1` forces a download, otherwise the file
 * is opened inline in the browser for a quick look.
 */

const express = require('express');
const fs = require('fs');
const path = require('path');
const db = require('../db');
const config = require('../config');

const router = express.Router();

const MIME = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp',
  '.heic': 'image/heic', '.jfif': 'image/jpeg', '.jpe': 'image/jpeg',
  '.gif': 'image/gif', '.bmp': 'image/bmp', '.tiff': 'image/tiff', '.pdf': 'application/pdf'
};

router.get('/:file', async (req, res, next) => {
  try {
    const name = path.basename(String(req.params.file || ''));
    if (!name || name.indexOf('..') !== -1) return res.status(404).send('not found');
    const abs = path.join(config.paths.uploads, name);
    if (!fs.existsSync(abs)) return res.status(404).send('فایل یافت نشد.');

    const user = req.user;
    let allowed = false;
    if (user) {
      if (user.role && user.role !== 'user') {
        allowed = true;
      } else {
        const row = await db.one(
          'SELECT id FROM kyc_docs WHERE user_id = $1 AND file = $2 LIMIT 1',
          [user.id, '/uploads/' + name]
        );
        allowed = Boolean(row);
        if (!allowed) {
          const dep = await db.one(
            'SELECT id FROM deposits WHERE user_id = $1 AND receipt = $2 LIMIT 1',
            [user.id, '/uploads/' + name]
          ).catch(function () { return null; });
          allowed = Boolean(dep);
        }
      }
    }
    if (!allowed) return res.status(403).send('دسترسی به این فایل مجاز نیست.');

    const ext = path.extname(name).toLowerCase();
    res.set('Content-Type', MIME[ext] || 'application/octet-stream');
    res.set('Cache-Control', 'private, max-age=0, no-store');
    const inline = String(req.query.download || '') !== '1';
    res.set('Content-Disposition', (inline ? 'inline' : 'attachment') + '; filename="' + name + '"');
    fs.createReadStream(abs).pipe(res);
  } catch (err) { next(err); }
});

module.exports = router;