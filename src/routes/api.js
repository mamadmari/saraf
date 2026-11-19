'use strict';

const express = require('express');
const A = require('../lib/amount');
const db = require('../db');
const matching = require('../services/matching');
const prices = require('../services/prices');
const wallet = require('../services/wallet');
const notify = require('../services/notify');
const auth = require('../middleware/auth');
const rateLimit = require('../lib/rate-limit');

const router = express.Router();

function formatMarket(m) {
  const last = A.parse(m.last_price || 0);
  const change = Number(m.change_24h || 0);
  return {
    symbol: m.symbol,
    base: m.base_symbol,
    baseName: m.base_name,
    quote: m.quote_symbol,
    price: A.toNumber(last),
    priceText: A.fixed(last, m.price_scale || 0),
    change24h: change,
    volume24h: A.toNumber(A.parse(m.volume_24h_calc || 0)),
    trades24h: Number(m.trades_24h || 0),
    priceScale: m.price_scale,
    qtyScale: m.qty_scale,
    minQty: A.toDb(m.min_qty),
    minNotional: A.toDb(m.min_notional),
    takerFee: Number(m.taker_fee),
    makerFee: Number(m.maker_fee)
  };
}

router.get('/markets', async (req, res, next) => {
  try {
    const rows = await matching.markets();
    res.json({ ok: true, data: rows.map(formatMarket), updatedAt: prices.state.updatedAt });
  } catch (err) { next(err); }
});

router.get('/ticker', async (req, res, next) => {
  try {
    const rows = await matching.markets();
    res.json({
      ok: true,
      usdt: A.toNumber(prices.state.usdtToman),
      source: prices.state.source,
      updatedAt: prices.state.updatedAt,
      data: rows.map(formatMarket)
    });
  } catch (err) { next(err); }
});

router.get('/book/:symbol', async (req, res, next) => {
  try {
    const market = await matching.loadMarket(req.params.symbol);
    if (!market) return res.status(404).json({ ok: false, error: 'بازار یافت نشد' });
    const book = await matching.book(market, 20);
    const toJson = (list) => list.map((l) => ({
      price: A.toNumber(l.price), qty: A.toNumber(l.qty), total: A.toNumber(l.total), system: Boolean(l.system)
    }));
    res.json({ ok: true, symbol: market.symbol, bids: toJson(book.bids), asks: toJson(book.asks) });
  } catch (err) { next(err); }
});

router.get('/trades/:symbol', async (req, res, next) => {
  try {
    const market = await matching.loadMarket(req.params.symbol);
    if (!market) return res.status(404).json({ ok: false, error: 'بازار یافت نشد' });
    const rows = await matching.recentTrades(market.id, 40);
    res.json({
      ok: true,
      data: rows.map((t) => ({
        price: A.toNumber(t.price), qty: A.toNumber(t.qty), side: t.taker_side, time: t.created_at
      }))
    });
  } catch (err) { next(err); }
});

const INTERVALS = { '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '4h': 14400, '1d': 86400 };

router.get('/candles/:symbol', async (req, res, next) => {
  try {
    const market = await matching.loadMarket(req.params.symbol);
    if (!market) return res.status(404).json({ ok: false, error: 'بازار یافت نشد' });
    const seconds = Number(req.query.seconds) || INTERVALS[String(req.query.interval || '5m')] || 300;
    const limit = Math.min(500, Math.max(20, Number(req.query.limit) || 200));
    let rows = await prices.wallexCandles(market.base_symbol, seconds, limit);
    if (!rows.length) {
      try {
        rows = await prices.candles(market.base_asset_id, seconds, limit);
      } catch (_) {
        rows = [];
      }
    }
    res.json({ ok: true, interval: seconds, data: rows });
  } catch (err) { next(err); }
});

router.get('/me', auth.requireUser, async (req, res) => {
  res.json({ ok: true, user: req.user });
});

router.get('/wallet', auth.requireUser, async (req, res, next) => {
  try {
    const rows = await wallet.list(req.user.id);
    res.json({
      ok: true,
      data: rows.map((r) => ({
        symbol: r.symbol,
        name: r.name_fa,
        available: A.toNumber(r.available || 0),
        locked: A.toNumber(r.locked || 0),
        price: A.toNumber(r.irt_price || 0)
      }))
    });
  } catch (err) { next(err); }
});

router.get('/orders', auth.requireUser, async (req, res, next) => {
  try {
    const market = req.query.market ? await matching.loadMarket(req.query.market) : null;
    const rows = await matching.userOrders(req.user.id, {
      marketId: market?.id || null,
      status: req.query.status || null,
      limit: 100
    });
    res.json({
      ok: true,
      data: rows.map((o) => ({
        id: Number(o.id),
        market: o.market_symbol,
        side: o.side,
        type: o.type,
        price: A.toNumber(o.price),
        qty: A.toNumber(o.qty),
        filled: A.toNumber(o.filled_qty),
        status: o.status,
        createdAt: o.created_at
      }))
    });
  } catch (err) { next(err); }
});

router.post('/orders', (req, res) => res.status(410).json({
  ok: false,
  error: 'سفارش‌گذاری حذف شده است؛ خرید و فروش فقط به‌صورت لحظه‌ای از صفحه بازار انجام می‌شود.'
}));
router.delete('/orders/:id', (req, res) => res.status(410).json({
  ok: false,
  error: 'سفارش‌گذاری حذف شده است.'
}));

router.get('/orders', async (req, res, next) => {
  if (!req.user) return res.status(401).json({ ok: false, error: 'login required' });
  try {
    const rows = await db.many(`SELECT * FROM ledger WHERE user_id = $1 AND ref_type = 'instant' ORDER BY id DESC LIMIT 100`, [req.user.id]);
    res.json({ ok: true, data: rows });
  } catch (err) { next(err); }
});
router.get('/notifications/unread', auth.requireUser, async (req, res, next) => {
  try {
    const rows = await notify.list(req.user.id, 6);
    res.json({
      ok: true,
      count: await notify.unreadCount(req.user.id),
      latest: rows.map(function (r) {
        return { id: r.id, title: r.title, body: r.body, kind: r.kind, read_at: r.read_at, created_at: r.created_at };
      })
    });
  } catch (err) { next(err); }
});

router.get('/notifications', auth.requireUser, async (req, res, next) => {
  try {
    const rows = await notify.list(req.user.id, 30);
    res.json({ ok: true, data: rows, unread: await notify.unreadCount(req.user.id) });
  } catch (err) { next(err); }
});

router.get('/search', async (req, res, next) => {
  try {
    const q = String(req.query.q || '').trim();
    if (!q) return res.json({ ok: true, data: [] });
    const rows = await db.many(
      `SELECT symbol, name_fa, name_en, irt_price, change_24h FROM assets
       WHERE enabled = TRUE AND (symbol ILIKE $1 OR name_fa ILIKE $1 OR name_en ILIKE $1) LIMIT 10`,
      [`%${q}%`]
    );
    res.json({ ok: true, data: rows });
  } catch (err) { next(err); }
});

module.exports = router;