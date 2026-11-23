'use strict';
const pickView = require('./lib/view');

const path = require('path');
const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');

const config = require('./config');
const db = require('./db');
const prices = require('./services/prices');
const settings = require('./services/settings');
const locals = require('./middleware/locals');
const auth = require('./middleware/auth');

const app = express();

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.set('view engine', 'ejs');
app.set('views', config.paths.views);

app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: false,
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'", 'https://cdn.jsdelivr.net', 'https://cdnjs.cloudflare.com'],
      styleSrc: ["'self'", "'unsafe-inline'", 'https://cdn.jsdelivr.net', 'https://fonts.googleapis.com'],
      fontSrc: ["'self'", 'data:', 'https://cdn.jsdelivr.net', 'https://fonts.gstatic.com'],
      imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
      connectSrc: ["'self'", 'https:'],
      frameAncestors: ["'none'"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"]
    }
  },
  crossOriginEmbedderPolicy: false,
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  crossOriginOpenerPolicy: { policy: 'same-origin' },
  crossOriginResourcePolicy: { policy: 'same-site' },
  hsts: config.isProd ? { maxAge: 31536000, includeSubDomains: false } : false
}));
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));
app.use(cookieParser());
const staticAssets = express.static(config.paths.public, { maxAge: config.isProd ? '7d' : 0 });
// uploaded KYC files are private: they are served by routes/files.js after the session is loaded
app.use((req, res, next) => {
  if (req.path.indexOf('/uploads/') === 0) return next();
  return staticAssets(req, res, next);
});

/**
 * The CDN in front of this site replaces 4xx responses with its own error page,
 * which hides our friendly Persian validation messages. For HTML navigations we
 * therefore return the page with status 200 and keep the error text in the body.
 */
app.use((req, res, next) => {
  const originalStatus = res.status.bind(res);
  res.status = (code) => originalStatus(code === 400 || code === 419 ? 200 : code);
  const originalRender = res.render.bind(res);
  res.render = (view, locals, cb) => {
    // dynamic pages must never be cached by the CDN
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.set('Pragma', 'no-cache');
    return originalRender(view, locals, cb);
  };
  next();
});

/**
 * Anonymous visitors need a CSRF cookie before the session middleware runs:
 * otherwise a form rendered on the very first request (e.g. a direct hit on
 * /admin/login) would have an empty token and the POST would be rejected.
 */
app.use((req, res, next) => {
  if (!req.cookies || !req.cookies.s_csrf) {
    const token = require('crypto').randomBytes(24).toString('base64url');
    res.cookie('s_csrf', token, { httpOnly: true, secure: config.isProd, sameSite: 'lax', path: '/', domain: config.cookieDomain, maxAge: 30 * 24 * 60 * 60 * 1000 });
    req.cookies = Object.assign({}, req.cookies, { s_csrf: token });
  }
  next();
});

// ----------------------------------------------------------- مسیر مخفی ادمین
// پنل مدیریت فقط روی ADMIN_PATH در دسترس است؛ /admin برای عموم 404 برمی‌گرداند
const ADMIN_BASE = config.adminPath;
app.use((req, res, next) => {
  const p = req.path;
  if (p === ADMIN_BASE || p.indexOf(ADMIN_BASE + '/') === 0) {
    req.adminRequest = true;
    req.url = '/admin' + req.url.slice(ADMIN_BASE.length);
    return next();
  }
  if (p === '/admin' || p.indexOf('/admin/') === 0) {
    res.set('Cache-Control', 'no-store');
    return res.status(404).type('html').send('<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>404</title></head><body style="font-family:sans-serif;background:#0b1220;color:#e8eefb;display:grid;place-items:center;height:100vh;margin:0"><div style="text-align:center"><h1 style="margin:0 0 8px">۴۰۴</h1><p style="color:#8fa3bf">صفحه پیدا نشد</p><a href="/" style="color:#12d18e">بازگشت به سایت</a></div></body></html>');
  }
  next();
});

// لینک‌ها و ریدایرکت‌های داخلی پنل به مسیر مخفی بازنویسی می‌شوند
app.use((req, res, next) => {
  if (!req.adminRequest) return next();
  const base = ADMIN_BASE;
  const LINK_RE = /(["'`])\/admin(?=[\/"'`?\s])/g;
  const fixUrl = (u) => (typeof u === 'string' && (u === '/admin' || u.indexOf('/admin/') === 0 || u.indexOf('/admin?') === 0)) ? base + u.slice(6) : u;
  const originalRedirect = res.redirect.bind(res);
  res.redirect = function (a, b) { return typeof a === 'number' ? originalRedirect(a, fixUrl(b)) : originalRedirect(fixUrl(a)); };
  const originalLocation = res.location.bind(res);
  res.location = function (u) { return originalLocation(fixUrl(u)); };
  const originalSend = res.send.bind(res);
  res.send = function (body) {
    if (typeof body === 'string' && body.indexOf('/admin') !== -1) body = body.replace(LINK_RE, '$1' + base);
    return originalSend(body);
  };
  next();
});

app.use(require('./middleware/variant')());
app.use(auth.loadSession('web'));
app.use(require('./middleware/audit')());
app.use(locals());
app.use('/uploads', require('./routes/files'));
app.use(auth.csrfGuard);

// --------------------------------------------------------------- routes
app.use('/', require('./routes/otc'));
app.use('/', require('./routes/pages'));
app.use('/', require('./routes/auth'));
app.use('/api', require('./routes/api'));
app.use('/wallet/vouchers', require('./routes/vouchers'));
app.use('/wallet', require('./routes/wallet'));
app.use('/account', require('./routes/account'));
app.use('/support', require('./routes/support'));
app.use('/admin', require('./middleware/adminCounts'));
app.use('/admin', require('./routes/admin_badges'));
app.use('/admin/access', require('./routes/admin_access'));
app.use('/admin/vouchers', require('./routes/admin_vouchers'));
app.use('/admin/vault', require('./routes/admin_vault'));
app.use('/admin/documents', require('./routes/documents'));
app.use('/admin/core', require('./routes/admin_core'));
app.use('/admin', require('./routes/admin_v2'));
app.use('/admin', require('./routes/admin'));
app.use('/admin', require('./routes/admin_ui'));
app.use('/admin/finance', require('./routes/admin_finance'));
app.use('/admin/crm', require('./routes/crm_status'));
app.use('/admin/crm', require('./routes/crm_campaigns'));
app.use('/admin/crm', require('./routes/admin_crm'));

app.get('/health', async (req, res) => {
  try {
    await db.query('SELECT 1');
    res.json({
      ok: true,
      uptime: process.uptime(),
      prices: {
        source: prices.state.source,
        updatedAt: prices.state.updatedAt,
        usdt: prices.state.usdtToman.toString()
      }
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.use((req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ ok: false, error: 'not found' });
  res.status(404).render(pickView(res, 'error'), { title: 'صفحه پیدا نشد', message: 'صفحه‌ای که دنبال آن بودید وجود ندارد.' });
});

app.use((err, req, res, next) => {
  console.error('[error]', err);
  const status = err.status || 500;
  const message = err.status && err.status < 500 ? err.message : 'خطای غیرمنتظره‌ای رخ داد. لطفاً دوباره تلاش کنید.';
  if (req.path.startsWith('/api/')) {
    return res.status(status).json({ ok: false, error: message });
  }
  res.status(status).render('pages/error', { title: 'خطا', message });
});

async function boot() {
  try {
    await db.query('SELECT 1');
    await settings.all(true);
    prices.start();
    app.listen(config.port, '0.0.0.0', () => {
      console.log(`[saraf] listening on ${config.port} (${config.env})`);
    });
  } catch (err) {
    console.error('[boot] failed:', err);
    process.exit(1);
  }
}

boot();

process.on('SIGTERM', () => {
  console.log('[saraf] shutting down');
  process.exit(0);
});

module.exports = app;