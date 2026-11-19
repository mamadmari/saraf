'use strict';
const pickView = require('../lib/view');

const express = require('express');
const db = require('../db');
const A = require('../lib/amount');
const matching = require('../services/matching');
const prices = require('../services/prices');
const settings = require('../services/settings');
const wallet = require('../services/wallet');
const notify = require('../services/notify');
const instant = require('../services/instant');

const router = express.Router();

router.get('/', async (req, res, next) => {
  try {
    const marketRows = await matching.markets();
    const top = marketRows.slice(0, 8);
    const totalUsers = (await db.one("SELECT COUNT(*)::int AS c FROM users WHERE role = 'user'"))?.c || 0;
    const totalVolume = (await db.one(
      "SELECT COALESCE(SUM(notional),0) AS v FROM trades WHERE created_at > NOW() - INTERVAL '30 days'"
    ))?.v || 0;
    const totalTrades = (await db.one("SELECT COUNT(*)::int AS c FROM trades"))?.c || 0;
    const coins = await db.many("SELECT * FROM assets WHERE enabled = TRUE AND kind = 'crypto' AND lbank_listed = TRUE ORDER BY sort, id");
    const recentTrades = await db.many(
      `SELECT t.id, t.price, t.qty, t.notional, t.taker_side, t.created_at,
              m.symbol AS market_symbol, a.symbol AS base_symbol, a.name_fa AS base_name
         FROM trades t
         JOIN markets m ON m.id = t.market_id
         JOIN assets a ON a.id = m.base_asset_id
        ORDER BY t.id DESC LIMIT 14`
    ).catch(() => []);
    let referralCount = 0;
    if (req.user) {
      const rc = await db.one('SELECT COUNT(*)::int AS c FROM users WHERE referred_by = $1', [req.user.id]).catch(() => null);
      referralCount = rc ? rc.c : 0;
    }
    const usdtToman = prices.state.usdtToman || 0n;
    const withUsd = function (rows) {
      return rows.map(function (m) {
        return Object.assign({}, m, { usd: usdtToman ? A.div(A.parse(m.last_price || 0), usdtToman) : 0n });
      });
    };
    const homeView = res.locals.isMobileView ? 'mobile/home' : 'pages/home';
    res.render(homeView, {
      title: null,
      markets: withUsd(top),
      allMarkets: withUsd(marketRows),
      coins,
      stats: { users: totalUsers, volume: A.parse(totalVolume), trades: totalTrades },
      recentTrades, referralCount,
      page: 'home'
    });
  } catch (err) { next(err); }
});

router.get('/markets', async (req, res, next) => {
  try {
    const rows = await matching.markets();
    const query = String(req.query.q || '').trim().toLowerCase();
    const filtered = query
      ? rows.filter((m) => m.symbol.toLowerCase().includes(query) || (m.base_name || '').includes(query))
      : rows;
    const usdtToman = prices.state.usdtToman || 0n;
    const withUsd = function (list) {
      return list.map(function (m) {
        return Object.assign({}, m, { usd: usdtToman ? A.div(A.parse(m.last_price || 0), usdtToman) : 0n });
      });
    };
    if (!res.locals.isMobileView) {
      return res.render('pages/markets', { title: 'بازارها', markets: withUsd(filtered), allMarkets: withUsd(rows), page: 'markets', query });
    }
    // موبایل: یک صفحه برای بازارها و خرید و فروش
    const instant = require('../services/instant');
    const symbol = String(req.query.symbol || 'USDTIRT').toUpperCase();
    const quote = await instant.loadQuote(symbol);
    const balances = req.user && quote ? await instant.balances(req.user.id, quote) : { base: 0n, irt: 0n };
    let history = [];
    if (req.user && quote) {
      history = await db.many(
        `SELECT * FROM (
           SELECT l.id, l.amount, l.created_at, a.symbol, a.decimals,
                  LAG(l.amount) OVER w AS prev_amount, LAG(a.symbol) OVER w AS prev_symbol
             FROM ledger l JOIN assets a ON a.id = l.asset_id
            WHERE l.user_id = $1 AND l.ref_type = 'instant'
            WINDOW w AS (ORDER BY l.id)
         ) t
         WHERE t.symbol <> 'IRT' ORDER BY t.id DESC LIMIT 15`,
        [req.user.id]
      ).catch(() => []);
    }
    return res.render('mobile/markets', {
      title: 'خرید و فروش', markets: withUsd(filtered), allMarkets: withUsd(rows), page: 'markets', query,
      quote, balances, history
    });
  } catch (err) { next(err); }
});


router.get('/trade/:symbol', async (req, res, next) => {
  try {
    if (res.locals.isMobileView) { return res.redirect(301, '/markets?symbol=' + encodeURIComponent(String(req.params.symbol || '').toUpperCase())); }
    const quote = await instant.loadQuote(req.params.symbol);
    if (!quote) {
      return res.status(404).render(pickView(res, 'error'), { title: 'بازار یافت نشد', message: 'این بازار در دسترس نیست.' });
    }
    const balances = req.user ? await instant.balances(req.user.id, quote) : { base: 0n, irt: 0n };
    let history = [];
    if (req.user) {
      history = await db.many(
        `SELECT * FROM (
           SELECT l.id, l.amount, l.created_at, a.symbol, a.decimals,
                  LAG(l.amount) OVER w AS prev_amount, LAG(a.symbol) OVER w AS prev_symbol
             FROM ledger l JOIN assets a ON a.id = l.asset_id
            WHERE l.user_id = $1 AND l.ref_type = 'instant'
            WINDOW w AS (ORDER BY l.id)
         ) t
         WHERE t.symbol <> 'IRT' ORDER BY t.id DESC LIMIT 20`,
        [req.user.id]
      ).catch(() => []);
    }
    const tradeMarkets = await matching.markets();
    res.render(pickView(res, 'exchange'), {
      title: 'خرید و فروش لحظه‌ای ' + quote.base.name,
      quote, balances, history, A, markets: tradeMarkets, allMarkets: tradeMarkets, page: 'trade', active: 'exchange'
    });
  } catch (err) { next(err); }
});

router.post('/trade/:symbol/buy', async (req, res, next) => {
  const back = '/trade/' + String(req.params.symbol || '').toUpperCase();
  try {
    if (!req.user) return res.redirect('/login?next=' + encodeURIComponent(back));
    const out = await instant.buy({ userId: req.user.id, symbol: req.params.symbol, tomanAmount: req.body.amount });
    res.locals.setFlash('success', 'خرید انجام شد: ' + A.fixed(out.qty, out.quote.base.decimals) + ' ' +
      out.quote.base.symbol + ' با مبلغ ' + A.fa(out.total, 0) + ' تومان (کارمزد ' + A.fa(out.fee, 0) + ' تومان).');
    return res.redirect(back);
  } catch (err) {
    if (err.code === 'INSUFFICIENT_FUNDS') {
      res.locals.setFlash('error', 'موجودی تومان شما کافی نیست.');
      return res.redirect(back);
    }
    if (['NOT_FOUND', 'NO_PRICE', 'BAD_AMOUNT', 'MIN'].includes(err.code)) {
      res.locals.setFlash('error', err.message);
      return res.redirect(back);
    }
    next(err);
  }
});

router.post('/trade/:symbol/sell', async (req, res, next) => {
  const back = '/trade/' + String(req.params.symbol || '').toUpperCase();
  try {
    if (!req.user) return res.redirect('/login?next=' + encodeURIComponent(back));
    const out = await instant.sell({ userId: req.user.id, symbol: req.params.symbol, qty: req.body.qty });
    res.locals.setFlash('success', 'فروش انجام شد: ' + A.fixed(out.qty, out.quote.base.decimals) + ' ' +
      out.quote.base.symbol + ' با دریافت ' + A.fa(out.net, 0) + ' تومان (کارمزد ' + A.fa(out.fee, 0) + ' تومان).');
    return res.redirect(back);
  } catch (err) {
    if (err.code === 'INSUFFICIENT_FUNDS') {
      res.locals.setFlash('error', 'موجودی رمزارز شما کافی نیست.');
      return res.redirect(back);
    }
    if (['NOT_FOUND', 'NO_PRICE', 'BAD_AMOUNT', 'MIN'].includes(err.code)) {
      res.locals.setFlash('error', err.message);
      return res.redirect(back);
    }
    next(err);
  }
});
function parseFaq(body) {
  return String(body || '').split(/\n\s*\n/).map(function (block) {
    const lines = block.split('\n').map(function (l) { return l.trim(); }).filter(Boolean);
    if (!lines.length) return null;
    return { q: lines[0], a: lines.slice(1).join(' ') };
  }).filter(function (x) { return x && x.q; });
}

// راهنما، سوالات متداول، قوانین، حریم خصوصی، درباره ما، امنیت و کارمزدها در یک صفحه
router.get('/guide', async (req, res, next) => {
  try {
    const rows = await db.many('SELECT slug, title, body FROM pages');
    const bySlug = {};
    rows.forEach(function (r) { bySlug[r.slug] = r; });
    const bodyOf = function (slug) { return bySlug[slug] ? String(bySlug[slug].body || '') : ''; };
    const markets = await matching.markets();
    const limits = await settings.get('limits', {});
    const data = {
      title: 'راهنما و قوانین',
      faqs: parseFaq(bodyOf('faq')),
      privacy: bodyOf('privacy'),
      terms: bodyOf('terms'),
      about: bodyOf('about'),
      security: bodyOf('security'),
      contact: bodyOf('contact'),
      markets: markets,
      limits: limits,
      page: 'guide'
    };
    if (res.locals.isMobileView) return res.render('mobile/guide', data);
    return res.render('pages/guide', data);
  } catch (err) { next(err); }
});

// این صفحات در «راهنما و قوانین» ادغام شده‌اند تا از تعدد صفحات تکراری جلوگیری شود
const LEGACY_CONTENT = { faq: 'faq', terms: 'terms', privacy: 'privacy', about: 'about', security: 'security', contact: 'contact', fees: 'fees', 'api-docs': 'faq' };
router.get(Object.keys(LEGACY_CONTENT).map(function (slug) { return '/' + slug; }), function (req, res) {
  const slug = req.path.slice(1);
  const anchor = LEGACY_CONTENT[slug];
  res.redirect(301, '/guide' + (anchor ? '#' + anchor : ''));
});

// فهرست رمزارزها در صفحه بازارها ادغام شد
router.get('/coins', function (req, res) { res.redirect(301, '/markets'); });

// اطلاعیه عمومی وجود ندارد؛ صفحه حذف شده است
router.get('/announcements', function (req, res) {
  res.status(404).render(pickView(res, 'error'), { title: 'صفحه یافت نشد', message: 'این صفحه حذف شده است. بازارها و راهنمای سایت در دسترس هستند.' });
});

// دعوت دوستان داخل صفحه حساب کاربری نمایش داده می‌شود
router.get('/invite', function (req, res) { res.redirect(301, '/account/profile#invite'); });
module.exports = router;