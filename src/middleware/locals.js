'use strict';

const A = require('../lib/amount');
const persian = require('../lib/persian');
const auditText = require('../lib/auditText');
const settings = require('../services/settings');
const prices = require('../services/prices');
const matching = require('../services/matching');
const db = require('../db');
const config = require('../config');

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

/** هش محتوای فایل‌های css/js؛ با هر تغییر، آدرس کش‌شده عوض می‌شود */
function assetVersion() {
  const hash = crypto.createHash('md5');
  const dirs = [path.join(__dirname, '..', 'public', 'css'), path.join(__dirname, '..', 'public', 'js')];
  for (const dir of dirs) {
    let files = [];
    try { files = fs.readdirSync(dir).sort(); } catch (err) { files = []; }
    for (const file of files) {
      try { const st = fs.statSync(path.join(dir, file)); hash.update(file + ':' + st.size + ':' + Math.floor(st.mtimeMs)); } catch (err) { /* skip */ }
    }
  }
  return hash.digest('hex').slice(0, 10);
}
const ASSET_VERSION = assetVersion();

let tickerCache = { rows: [], at: 0 };

async function tickerRows() {
  if (Date.now() - tickerCache.at < 5000) return tickerCache.rows;
  try {
    const rows = await matching.markets();
    tickerCache = { rows: rows.slice(0, 10), at: Date.now() };
  } catch (_) {
    tickerCache = { rows: [], at: Date.now() };
  }
  return tickerCache.rows;
}

async function flash(req, res) {
  const raw = req.cookies?.s_flash;
  let message = null;
  if (raw) {
    try { message = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')); } catch (_) { message = null; }
    res.clearCookie('s_flash', { path: '/', domain: config.cookieDomain });
  }
  return message;
}

function setFlash(res, type, text) {
  res.cookie('s_flash', Buffer.from(JSON.stringify({ type, text })).toString('base64url'), {
    httpOnly: true,
    sameSite: 'lax',
    maxAge: 60000,
    path: '/',
    domain: config.cookieDomain
  });
}

module.exports = () => async (req, res, next) => {
  try {
    const site = await settings.get('site', {});
    const maintenance = await settings.get('maintenance', {});
    const features = await settings.get('features', {}).catch(function () { return {}; });
    res.locals.features = Object.assign({ desk: false, crypto_wallet: false, auto_orders: true }, features || {});
    const announcements = await db.many(
      'SELECT * FROM announcements WHERE active = TRUE ORDER BY id DESC LIMIT 3'
    );

    res.locals.assetVersion = ASSET_VERSION;
    res.locals.adminBase = config.adminPath;
    res.locals.isStaff = Boolean(req.user && ['support', 'finance', 'admin', 'superadmin'].includes(req.user.role));
    res.locals.appName = site.name || 'صرافی صراف';
    res.locals.site = site;
    res.locals.announcements = announcements;
    res.locals.maintenance = maintenance;
    res.locals.path = req.path;
    res.locals.query = req.query;
    res.locals.flash = await flash(req, res);
    res.locals.priceState = prices.state;
    res.locals.usdtRate = A.toDb(prices.state.usdtToman || 0n);
    res.locals.tickerRows = await tickerRows();
    res.locals.unreadCount = 0;
    if (req.user) {
      const row = await db.one(
        'SELECT COUNT(*)::int AS c FROM notifications WHERE user_id = $1 AND read_at IS NULL',
        [req.user.id]
      ).catch(() => null);
      res.locals.unreadCount = row?.c || 0;
      // مانده تومانی کاربر برای نمایش دائمی در هدر (دسکتاپ و موبایل)
      const bal = await db.one(
        `SELECT b.available, b.locked FROM balances b JOIN assets a ON a.id = b.asset_id WHERE b.user_id = $1 AND a.symbol = 'IRT'`,
        [req.user.id]
      ).catch(() => null);
      // موجودی یکپارچه = قابل استفاده + در سفارش‌ها (قابل برداشت در پس‌زمینه محاسبه می‌شود)
      res.locals.navBalance = bal ? A.fa(bal.available, 0) : '۰';
      res.locals.navBalanceRaw = bal ? A.toDb(A.parse(bal.available)) : '0';
      res.locals.navBalanceFree = bal ? A.fa(bal.available, 0) : '۰';
    }
    // در پنل مدیریت همه اعداد انگلیسی هستند؛ در سایت عمومی فارسی
    const adminArea = String(req.path || '').indexOf('/admin') === 0;
    const faNum = adminArea ? A.group : A.fa;
    res.locals.helpers = {
      fa: faNum,
      group: A.group,
      fixed: A.fixed,
      parse: A.parse,
      abs: A.abs,
      faDate: adminArea ? function (v) { return latinDigits(persian.faDate(v)); } : persian.faDate,
      faDateTime: adminArea ? function (v) { return latinDigits(persian.faDateTime(v)); } : persian.faDateTime,
      faDateTimeSec: adminArea ? function (v) { return latinDigits(persian.faDateTimeSec(v)); } : persian.faDateTimeSec,
      enDateTimeSec: function (value) { return latinDigits(persian.faDateTimeSec(value)); },
      auditActionFa: auditText.actionFa,
      auditTargetFa: auditText.targetFa,
      auditTargetLink: auditText.targetLink,
      auditActorLink: auditText.actorLink,
      auditMetaFa: auditText.metaFa,
      describeRequest: auditText.describeRequest,
      relative: persian.relative,
      statusFa: statusFa,
      methodFa: methodFa,
      icon: coinIcon,
      en: A.group,
      enDateTime: function (value) { return latinDigits(persian.faDateTime(value)); },
      digits: latinDigits
    };
    res.locals.setFlash = (type, text) => setFlash(res, type, text);
    next();
  } catch (err) {
    next(err);
  }
};

function statusFa(status) {
  const map = {
    pending: 'در انتظار بررسی',
    confirmed: 'تایید شده',
    approved: 'تایید شده',
    rejected: 'رد شده',
    processing: 'در حال پردازش',
    done: 'انجام شده',
    open: 'باز',
    partially_filled: 'بخشی انجام شده',
    filled: 'انجام شده',
    canceled: 'لغو شده',
    answered: 'پاسخ داده شده',
    closed: 'بسته',
    active: 'فعال',
    frozen: 'مسدود',
    none: 'ثبت نشده',
    user: 'کاربر',
    support: 'پشتیبانی',
    finance: 'مالی',
    admin: 'مدیر',
    superadmin: 'مدیر ارشد',
    system: 'سیستم',
    buy: 'خرید',
    sell: 'فروش',
    limit: 'محدود',
    market: 'بازار'
  };
  return map[status] || status || '—';
}

function methodFa(method) {
  const map = {
    crypto: 'واریز رمزارز',
    card: 'کارت به کارت',
    gateway: 'درگاه پرداخت',
    trade: 'معامله',
    instant: 'معامله لحظه‌ای',
    desk_buy: 'خرید از کاربر',
    desk_sell: 'فروش به کاربر',
    desk_refund: 'بازگشت مبلغ سفارش',
    admin_credit: 'افزایش توسط پشتیبانی',
    admin_debit: 'کاهش توسط پشتیبانی',
    fee: 'کارمزد',
    lock: 'رزرو سفارش',
    unlock: 'آزادسازی سفارش',
    deposit: 'واریز',
    withdraw: 'برداشت',
    withdraw_request: 'درخواست برداشت',
    withdraw_refund: 'بازگشت برداشت',
    referral: 'پورسانت دعوت',
    bonus: 'هدیه',
    gift: 'هدیه'
  };
  return map[method] || method || '—';
}

const COIN_ICON_DIR = path.join(__dirname, '..', 'public', 'img', 'coins');
let coinIconCache = null;
function latinDigits(value) {
  return String(value == null ? '' : value).replace(/[۰-۹]/g, function (d) { return String(d.charCodeAt(0) - 1776); });
}

function coinIcons() {
  if (!coinIconCache) {
    try {
      coinIconCache = new Set(fs.readdirSync(COIN_ICON_DIR)
        .filter(function (f) { return /\.(svg|png|webp)$/i.test(f); })
        .map(function (f) { return f.replace(/\.(svg|png|webp)$/i, '').toUpperCase(); }));
    } catch (e) { coinIconCache = new Set(); }
  }
  return coinIconCache;
}

function coinIcon(symbol) {
  const s = String(symbol || '').toUpperCase();
  if (!s) return null;
  if (s === 'IRT') return '/img/coins/irt.svg';
  if (!coinIcons().has(s)) return null;
  const lower = s.toLowerCase();
  for (const ext of ['svg', 'png', 'webp']) {
    if (fs.existsSync(path.join(COIN_ICON_DIR, lower + '.' + ext))) return '/img/coins/' + lower + '.' + ext;
  }
  return null;
}

module.exports.coinIcon = coinIcon;