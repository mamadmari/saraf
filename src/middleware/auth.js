'use strict';

const db = require('../db');
const config = require('../config');
const security = require('../lib/security');

const COOKIE_WEB = 's_sid';
const COOKIE_ADMIN = 's_admin';
const COOKIE_CSRF = 's_csrf';

const ADMIN_ROLES = ['support', 'finance', 'admin', 'superadmin'];

function cookieValues(req, name) {
  const raw = String((req.headers && req.headers.cookie) || '');
  const out = [];
  raw.split(';').forEach(function (part) {
    const i = part.indexOf('=');
    if (i === -1) return;
    if (part.slice(0, i).trim() !== name) return;
    const v = part.slice(i + 1).trim();
    if (v) out.push(decodeURIComponent(v));
  });
  return out;
}

function cookieName(kind) {
  return kind === 'admin' ? COOKIE_ADMIN : COOKIE_WEB;
}

async function createSession(res, userId, kind, req) {
  const token = security.randomToken(32);
  const csrf = security.randomToken(24);
  const days = kind === 'admin' ? Number(config.adminSessionTtlDays || 1) : config.sessionTtlDays;
  await db.query(
    `INSERT INTO sessions (user_id, token_hash, kind, csrf_token, ip, user_agent, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, NOW() + ($7 || ' days')::interval)`,
    [userId, security.sha256(token), kind, csrf, req.ip, String(req.get('user-agent') || '').slice(0, 200), days]
  );
  res.clearCookie(cookieName(kind), { path: '/' });
  res.cookie(cookieName(kind), token, {
    httpOnly: true,
    secure: config.isProd || Boolean(config.cookieSecure && req.secure),
    sameSite: 'lax',
    maxAge: days * 24 * 3600 * 1000,
    path: '/',
    domain: config.cookieDomain
  });
  res.cookie(COOKIE_CSRF, csrf, {
    httpOnly: true,
    secure: config.isProd || Boolean(config.cookieSecure && req.secure),
    sameSite: 'lax',
    maxAge: days * 24 * 3600 * 1000,
    path: '/',
    domain: config.cookieDomain
  });
  return { token, csrf };
}

async function destroySession(req, res, kind) {
  const token = req.cookies[cookieName(kind)];
  if (token) {
    await db.query('UPDATE sessions SET revoked = TRUE WHERE token_hash = $1', [security.sha256(token)]);
  }
  res.clearCookie(cookieName(kind), { path: '/', domain: config.cookieDomain });
  res.clearCookie(cookieName(kind), { path: '/' });
}

function loadSession(kind) {
  return async (req, res, next) => {
    try {
      const previousUser = req.user || null;
      const name = cookieName(kind);
      const candidates = cookieValues(req, name);
      if (req.cookies[name] && candidates.indexOf(req.cookies[name]) === -1) candidates.push(req.cookies[name]);
      req.user = null;
      req.session = null;
      let usedToken = null;
      for (const token of candidates) {
        if (!token) continue;
        const row = await db.one(
          `SELECT s.id AS session_id, s.csrf_token, s.kind, s.expires_at,
                  u.*
           FROM sessions s JOIN users u ON u.id = s.user_id
           WHERE s.token_hash = $1 AND s.revoked = FALSE AND s.expires_at > NOW()`,
          [security.sha256(token)]
        );
        if (row && row.status === 'active') {
          usedToken = token;
          req.session = { id: row.session_id, csrf: row.csrf_token, kind: row.kind };
          req.user = {
            id: Number(row.id),
            phone: row.phone,
            email: row.email,
            full_name: row.full_name,
            role: row.role,
            level: row.level,
            status: row.status,
            kyc_status: row.kyc_status,
            totp_enabled: row.totp_enabled,
            referral_code: row.referral_code,
            anti_phishing: row.anti_phishing,
            permissions: row.permissions || {},
            group_id: row.group_id,
            kyc_stage: row.kyc_stage,
            telegram_chat_id: row.telegram_chat_id,
            created_at: row.created_at,
            last_login_at: row.last_login_at
          };
          break;
        }
      }
      // کوکی تکراری/قدیمی: نسخه معتبر دوباره با دامنه ست و بقیه پاک می‌شوند
      if (usedToken && candidates.length > 1) {
        res.clearCookie(name, { path: '/' });
        res.cookie(name, usedToken, {
          httpOnly: true,
          secure: config.isProd || Boolean(config.cookieSecure && req.secure),
          sameSite: 'lax',
          maxAge: (req.session && req.session.kind === 'admin' ? Number(config.adminSessionTtlDays || 1) : config.sessionTtlDays) * 24 * 3600 * 1000,
          path: '/',
          domain: config.cookieDomain
        });
      }
      // csrf cookie heal: اگر کوکی قدیمی/تکراری بود، با csrf سشن هم‌تراز می‌شود
      if (req.session && req.cookies[COOKIE_CSRF] && !security.timingEqual(req.cookies[COOKIE_CSRF], req.session.csrf)) {
        res.cookie(COOKIE_CSRF, req.session.csrf, {
          httpOnly: true,
          secure: config.isProd || Boolean(config.cookieSecure && req.secure),
          sameSite: 'lax',
          maxAge: 30 * 24 * 3600 * 1000,
          path: '/',
          domain: config.cookieDomain
        });
      }
      if (!req.cookies[COOKIE_CSRF]) {
        const token2 = security.randomToken(24);
        res.cookie(COOKIE_CSRF, token2, {
          httpOnly: true,
          secure: config.isProd || Boolean(config.cookieSecure && req.secure),
          sameSite: 'lax',
          maxAge: 30 * 24 * 3600 * 1000,
          path: '/'
        });
      }
      if (kind !== 'web') req.webUser = previousUser;
      res.locals.csrf = req.session?.csrf || req.cookies[COOKIE_CSRF] || '';
      res.locals.currentUser = req.user;
      res.locals.sessionKind = kind;
      next();
    } catch (err) {
      next(err);
    }
  };
}

function csrfCookieValues(req) {
  return cookieValues(req, COOKIE_CSRF);
}

function verifyCsrf(req) {
  const sent = req.body?._csrf || req.get('x-csrf-token') || req.query._csrf;
  if (!sent) return false;
  if (req.session && security.timingEqual(req.session.csrf, sent)) return true;
  return csrfCookieValues(req).some(function (v) { return security.timingEqual(v, sent); });
}

function csrfFail(req, res) {
  if (req.is('application/json')) {
    return res.status(419).json({ ok: false, error: 'توکن امنیتی منقضی شده است، صفحه را دوباره بارگذاری کنید' });
  }
  return res.status(419).render('pages/error', {
    title: 'خطای امنیتی',
    message: 'توکن امنیتی منقضی شده است. لطفاً صفحه را دوباره بارگذاری کنید.'
  });
}

function csrfGuard(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  // JSON APIs may use the header; multipart forms carry _csrf in the body
  if (/^\/api\//.test(req.path) && req.get('x-csrf-token')) {
    return verifyCsrf(req) ? next() : res.status(419).json({ ok: false, error: 'توکن امنیتی نامعتبر است' });
  }
  if (!verifyCsrf(req)) {
    const adminToken = cookieValues(req, COOKIE_ADMIN)[0];
    if (adminToken) {
      const sent = req.body?._csrf || req.get('x-csrf-token') || req.query._csrf;
      return db.one(
        'SELECT csrf_token FROM sessions WHERE token_hash = $1 AND revoked = FALSE AND expires_at > NOW()',
        [security.sha256(adminToken)]
      ).then(function (row) {
        if (sent && row && security.timingEqual(row.csrf_token, sent)) return next();
        return csrfFail(req, res);
      }).catch(function () { return csrfFail(req, res); });
    }
    return csrfFail(req, res);
  }
  next();
}

function requireUser(req, res, next) {
  if (!req.user) {
    if (req.is('application/json') || req.path.startsWith('/api/')) {
      return res.status(401).json({ ok: false, error: 'ابتدا وارد شوید' });
    }
    return res.redirect('/login?next=' + encodeURIComponent(req.originalUrl));
  }
  if (req.user.status !== 'active') {
    return res.status(403).render('pages/error', {
      title: 'حساب غیرفعال',
      message: 'حساب کاربری شما غیرفعال شده است. با پشتیبانی تماس بگیرید.'
    });
  }
  next();
}

function requireAdmin(req, res, next) {
  const ok = req.user && ADMIN_ROLES.includes(req.user.role) && req.session?.kind === 'admin';
  if (!ok) {
    if (req.path.startsWith('/api/')) {
      return res.status(401).json({ ok: false, error: 'دسترسی مدیریت لازم است' });
    }
    return res.redirect('/admin/login?next=' + encodeURIComponent(req.originalUrl));
  }
  next();
}

/**
 * Lets a logged-in staff member open the admin panel from their normal session:
 * the admin cookie is created automatically so the separate panel keeps working
 * on the same device without asking for the password twice.
 */
async function adminAccess(req, res, next) {
  try {
    if (config.adminAllowIps && config.adminAllowIps.length && !config.adminAllowIps.includes(req.ip)) {
      res.set('Cache-Control', 'no-store');
      return res.status(404).render('pages/error', { title: 'صفحه پیدا نشد', message: 'صفحه‌ای که دنبال آن بودید وجود ندارد.' });
    }
    if (req.user && ADMIN_ROLES.includes(req.user.role) && req.session?.kind === 'admin') {
      if (config.enforceAdmin2fa && ['admin', 'superadmin'].includes(req.user.role) && !req.user.totp_enabled) {
        if (res.locals.setFlash) res.locals.setFlash('error', 'برای ورود به پنل مدیریت، ابتدا تایید دو مرحله‌ای (2FA) را فعال کنید.');
        return res.redirect('/account/security?setup2fa=1&required=1');
      }
      return next();
    }
    const webUser = req.webUser;
    if (webUser && ADMIN_ROLES.includes(webUser.role) && webUser.status === 'active') {
      if (config.enforceAdmin2fa && ['admin', 'superadmin'].includes(webUser.role) && !webUser.totp_enabled) {
        if (res.locals.setFlash) res.locals.setFlash('error', 'برای ورود به پنل مدیریت، ابتدا تایید دو مرحله‌ای (2FA) را فعال کنید.');
        return res.redirect('/account/security?setup2fa=1&required=1');
      }
      const created = await createSession(res, webUser.id, 'admin', req);
      req.user = webUser;
      req.session = { id: null, csrf: created.csrf, kind: 'admin' };
      res.locals.currentUser = webUser;
      res.locals.csrf = created.csrf;
      res.locals.sessionKind = 'admin';
      return next();
    }
    return requireAdmin(req, res, next);
  } catch (err) {
    next(err);
  }
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).render('pages/error', {
        title: 'دسترسی غیرمجاز',
        message: 'شما اجازه دسترسی به این بخش را ندارید.'
      });
    }
    next();
  };
}

module.exports = {
  COOKIE_WEB, COOKIE_ADMIN, COOKIE_CSRF, ADMIN_ROLES,
  createSession, destroySession, loadSession, csrfGuard, verifyCsrf,
  requireUser, requireAdmin, adminAccess, requireRole
};