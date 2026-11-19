'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', 'views');
const cache = new Map();

/**
 * انتخاب قالب: اگر کاربر نسخه موبایل است و قالب موبایل وجود دارد، همان را برمی‌گرداند.
 * قالب‌های موبایل در src/views/mobile/<name>.ejs هستند.
 */
function pickView(res, name) {
  if (!res || !res.locals || !res.locals.isMobileView) return 'pages/' + name;
  if (!cache.has(name)) cache.set(name, fs.existsSync(path.join(ROOT, 'mobile', name + '.ejs')));
  return cache.get(name) ? 'mobile/' + name : 'pages/' + name;
}

module.exports = pickView;
