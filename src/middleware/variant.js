'use strict';

const config = require('../config');

const MOBILE_UA = /Android|webOS|iPhone|iPad|iPod|BlackBerry|BB10|IEMobile|Opera Mini|Mobile|Silk|Kindle|PlayBook/i;
const SKIP_PREFIX = ['/admin', '/api', '/uploads', '/health', '/css', '/js', '/img', '/fonts', '/favicon', '/wallet/payment', '/manifest.webmanifest', '/admin.webmanifest'];
const ASSET_FILE = /\.(css|js|map|png|jpe?g|gif|svg|webp|ico|woff2?|ttf|eot|json|txt|xml|pdf)$/i;

function baseUrl(host) {
  return (config.isProd ? 'https://' : 'http://') + host;
}

function urlFor(host, req, view) {
  const url = new URL(baseUrl(host) + (req.originalUrl || '/'));
  if (view) url.searchParams.set('view', view); else url.searchParams.delete('view');
  return url.toString();
}

function skip(req) {
  const p = String(req.path || '');
  for (const prefix of SKIP_PREFIX) {
    if (p === prefix || p.indexOf(prefix + '/') === 0) return true;
  }
  return ASSET_FILE.test(p);
}

/**
 * تشخیص نسخه موبایل/دسکتاپ:
 *  - ساب‌دامین m.* همیشه موبایل است
 *  - در دامنه اصلی، موبایل با UA و Sec-CH-UA-Mobile تشخیص داده و به m.* هدایت می‌شود
 *  - انتخاب دستی با ?view=mobile|desktop در کوکی s_view ذخیره می‌شود
 *  - فایل‌های استاتیک، API، پنل ادمین و بازگشت درگاه پرداخت هرگز ریدایرکت نمی‌شوند
 */
module.exports = () => (req, res, next) => {
  try {
    const host = String(req.hostname || '').toLowerCase();
    const isMobileHost = host === String(config.mobileHost).toLowerCase();
    const ua = String(req.get('user-agent') || '');
    const chMobile = String(req.get('sec-ch-ua-mobile') || '') === '?1';
    const cookieView = String((req.cookies && req.cookies.s_view) || '');
    const queryView = String(req.query.view || '');

    const detected = chMobile || MOBILE_UA.test(ua);
    // دستگاه موبایل و ساب‌دامین m.* هرگز نسخه دسکتاپ را نمی‌بینند (cookie/query قابل دور زدن نیست)
    const mobile = isMobileHost || detected || cookieView === 'mobile';

    res.locals.isMobileHost = isMobileHost;
    // پنل مدیریت همیشه دسکتاپ می‌ماند
    const adminPath = String(req.path || '').indexOf('/admin') === 0;
    res.locals.isMobileDevice = detected;
    res.locals.isMobileView = adminPath ? false : mobile;
    res.locals.view = res.locals.isMobileView ? 'mobile' : 'desktop';
    res.locals.mobileOrigin = baseUrl(config.mobileHost);
    res.locals.mainOrigin = baseUrl(config.mainHost);
    res.locals.viewSwitch = mobile ? urlFor(config.mainHost, req, 'desktop') : urlFor(config.mobileHost, req, 'mobile');

    // انتخاب دستی نسخه (لینک «نسخه دسکتاپ/موبایل»)
    if (queryView === 'desktop' && detected) {
      res.cookie('s_view', 'mobile', { maxAge: 365 * 24 * 3600 * 1000, httpOnly: false, sameSite: 'lax', path: '/', domain: config.cookieDomain });
      res.set('Cache-Control', 'no-store');
      return res.redirect(302, urlFor(config.mobileHost, req, null));
    }
    if (queryView === 'mobile' || queryView === 'desktop') {
      const target = queryView === 'mobile' ? config.mobileHost : config.mainHost;
      res.cookie('s_view', queryView, {
        maxAge: 365 * 24 * 3600 * 1000,
        httpOnly: false,
        sameSite: 'lax',
        path: '/',
        domain: config.cookieDomain
      });
      res.set('Cache-Control', 'no-store');
      return res.redirect(302, urlFor(target, req, null));
    }

    const acceptsHtml = String(req.get('accept') || '').indexOf('text/html') !== -1;
    const wantsHtml = !req.get('x-requested-with') && acceptsHtml;
    const navigable = (req.method === 'GET' || req.method === 'HEAD') && wantsHtml && !skip(req);

    if (navigable && config.isProd) {
      if (mobile && !isMobileHost) {
        res.set('Cache-Control', 'no-store');
        return res.redirect(302, baseUrl(config.mobileHost) + req.originalUrl);
      }
      if (!mobile && isMobileHost && cookieView !== 'mobile') {
        res.set('Cache-Control', 'no-store');
        return res.redirect(302, baseUrl(config.mainHost) + req.originalUrl);
      }
    }

    next();
  } catch (err) {
    next(err);
  }
};