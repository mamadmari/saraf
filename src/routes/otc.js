'use strict';
const pickView = require('../lib/view');

const express = require('express');
const db = require('../db');
const A = require('../lib/amount');
const wallet = require('../services/wallet');
const notify = require('../services/notify');
const instant = require('../services/instant');

const router = express.Router();

function floorTo(value, decimals) {
  const digits = A.SCALE_DIGITS - Math.max(0, Math.min(A.SCALE_DIGITS, decimals));
  const factor = 10n ** BigInt(digits);
  const v = A.parse(value);
  return (v / factor) * factor;
}

async function assetNetworks(assetId) {
  const row = await db.one('SELECT networks FROM assets WHERE id = $1', [assetId]).catch(function () { return null; });
  const list = row && Array.isArray(row.networks) ? row.networks : [];
  return list.filter(function (n) { return n && n.network; });
}

router.post('/trade/order/:id(\\d+)/cancel', async (req, res, next) => {
  const back = '/account/orders';
  try {
    if (!req.user) return res.redirect('/login?next=' + encodeURIComponent(back));
    const row = await db.one('SELECT d.*, a.symbol FROM desk_orders d JOIN assets a ON a.id = d.asset_id WHERE d.id = $1 AND d.user_id = $2', [Number(req.params.id), req.user.id]);
    if (!row || row.status !== 'pending') { res.locals.setFlash('error', 'این سفارش قابل لغو نیست.'); return res.redirect('/trade/' + (row ? row.symbol + 'IRT' : 'USDTIRT')); }
    await db.tx(async function (client) {
      const paidByWallet = row.side === 'buy' || row.side === 'sell_to_user';
      if (paidByWallet) {
        const already = await client.query("SELECT 1 FROM ledger WHERE ref_id = $1 AND ref_type = 'desk_refund' LIMIT 1", [row.id]);
        if (!already.rowCount) {
          const irt = await client.query("SELECT id FROM assets WHERE symbol = 'IRT'");
          await wallet.credit(client, {
            userId: row.user_id, assetId: irt.rows[0].id, amount: A.parse(row.total), type: 'desk_refund', refType: 'desk_refund', refId: row.id,
            note: 'بازگشت مبلغ سفارش لغوشده #' + row.id
          });
        }
      }
      await client.query("UPDATE desk_orders SET status='canceled', completed_at=NOW(), reject_reason=COALESCE(NULLIF(reject_reason,''),'لغو توسط کاربر') WHERE id = $1 AND status = 'pending'", [row.id]);
    });
    await notify.create(row.user_id, 'سفارش لغو شد', 'سفارش #' + row.id + ' لغو شد.' + (row.side === 'buy' || row.side === 'sell_to_user' ? ' مبلغ به کیف پول شما بازگشت.' : ''), 'info');
    res.locals.setFlash('success', 'سفارش لغو شد.');
    const backUrl = row.symbol && row.symbol !== 'IRT' ? '/trade/' + row.symbol + 'IRT' : '/account/orders';
    return res.redirect(backUrl);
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
    const markets = await db.many(
      'SELECT m.symbol, a.symbol AS base_symbol, a.name_fa, a.irt_price, a.change_24h, a.decimals ' +
      'FROM markets m JOIN assets a ON a.id = m.base_asset_id ' +
      'WHERE m.enabled = TRUE AND a.enabled = TRUE AND a.lbank_listed = TRUE ORDER BY a.sort, a.id LIMIT 50'
    ).catch(function () { return []; });
    markets.forEach(function (m) { m.icon = res.locals.helpers.icon(m.base_symbol); });
    const networks = await assetNetworks(quote.base.id);
    let addressBook = [];
    let orders = [];
    if (req.user) {
      addressBook = await db.many('SELECT * FROM wallet_addresses WHERE user_id = $1 ORDER BY id DESC', [req.user.id])
        .catch(function () { return []; });
      orders = await db.many(
        'SELECT * FROM desk_orders WHERE user_id = $1 AND asset_id = $2 ORDER BY id DESC LIMIT 20',
        [req.user.id, quote.base.id]
      ).catch(function () { return []; });
    }
    res.render(pickView(res, 'exchange'), {
      title: 'خرید و فروش ' + quote.base.name,
      quote: quote, balances: balances, markets: markets, networks: networks,
      addressBook: addressBook, orders: orders, A: A, page: 'trade', active: 'exchange'
    });
  } catch (err) { next(err); }
});

router.post('/trade/:symbol/buy', async (req, res, next) => {
  const back = '/trade/' + String(req.params.symbol || '').toUpperCase();
  const fail = function (msg) { res.locals.setFlash('error', msg); return res.redirect(back); };
  try {
    if (!req.user) return res.redirect('/login?next=' + encodeURIComponent(back));
    const comp = await db.one('SELECT shahkar_status FROM users WHERE id = $1', [req.user.id]);
    if (comp && comp.shahkar_status === 'mismatch') {
      res.locals.setFlash('error', 'استعلام شاهکار حساب شما ناموفق بوده است (تطبیق کد ملی و موبایل). برای ادامه با پشتیبانی تماس بگیرید.');
      return res.redirect('/account/kyc');
    }

    const quote = await instant.loadQuote(req.params.symbol);
    if (!quote) return fail('بازار یافت نشد.');
    if (!(quote.base.price > 0n)) return fail('قیمت لحظه‌ای این دارایی در دسترس نیست.');
    const amount = A.parse(req.body.amount);
    if (amount <= 0n) return fail('مبلغ خرید را وارد کنید.');
    if (quote.minNotional > 0n && amount < quote.minNotional) {
      return fail('حداقل مبلغ سفارش ' + A.fa(quote.minNotional, 0) + ' تومان است.');
    }
    const networks = await assetNetworks(quote.base.id);
    const network = String(req.body.network || '').trim();
    if (!network || !networks.some(function (n) { return n.network === network; })) {
      return fail('شبکه انتقال را انتخاب کنید.');
    }
    const addressId = Number(req.body.address_id || 0);
    const addr = addressId ? await db.one(
      "SELECT * FROM wallet_addresses WHERE id = $1 AND user_id = $2 AND status = 'approved'",
      [addressId, req.user.id]
    ) : null;
    if (!addr) return fail('آدرس ولت مقصد را انتخاب کنید؛ ابتدا آدرس را در «حساب کاربری» ثبت کنید.');
    if (addr.symbol && addr.symbol !== quote.base.symbol) return fail('آدرس انتخاب‌شده برای ' + quote.base.symbol + ' ثبت نشده است.');
    const fee = A.mul(amount, quote.feeRate);
    const net = A.sub(amount, fee);
    const qty = floorTo(A.div(net, quote.base.price), quote.base.decimals);
    if (qty <= 0n) return fail('مبلغ برای این خرید کافی نیست.');
    const orderId = await db.tx(async function (client) {
      const ins = await client.query(
        'INSERT INTO desk_orders (user_id, side, asset_id, amount, rate, total, fee, status, network, wallet_address, pay_method, pay_status, platform, ip, note) ' +
        "VALUES ($1,'buy',$2,$3::numeric,$4::numeric,$5::numeric,$6::numeric,'pending',$7,$8,'wallet','paid','web',$9,$10) RETURNING id",
        [req.user.id, quote.base.id, A.toDb(qty), A.toDb(quote.base.price), A.toDb(amount), A.toDb(fee), network, addr.address,
          String(req.ip || '').slice(0, 60), 'خرید ' + quote.base.symbol + ' · انتقال به ' + addr.label + ' (' + network + ')']
      );
      const id = ins.rows[0].id;
      await wallet.debit(client, {
        userId: req.user.id, assetId: quote.quote.id, amount: amount, type: 'trade', refType: 'desk_buy', refId: id,
        note: 'خرید ' + quote.base.symbol + ' سفارش #' + id
      });
      return id;
    });
    await notify.create(req.user.id, 'سفارش خرید ثبت شد',
      'سفارش #' + orderId + ' برای خرید ' + A.fixed(qty, quote.base.decimals) + ' ' + quote.base.symbol +
      ' ثبت شد و پس از واریز به ولت شما (شبکه ' + network + ') تایید می‌شود.', 'success');
    await notify.notifyStaff('سفارش خرید جدید',
      A.fixed(qty, quote.base.decimals) + ' ' + quote.base.symbol + ' · ' + network + ' · ' + req.user.phone, 'info');
    res.locals.setFlash('success', 'سفارش خرید #' + orderId + ' ثبت شد: ' + A.fixed(qty, quote.base.decimals) + ' ' +
      quote.base.symbol + ' به آدرس «' + addr.label + '» (شبکه ' + network + ') ارسال می‌شود.');
    return res.redirect(back);
  } catch (err) {
    if (err.code === 'INSUFFICIENT_FUNDS') return fail('موجودی تومان شما کافی نیست.');
    next(err);
  }
});

router.post('/trade/:symbol/sell', async (req, res, next) => {
  const back = '/trade/' + String(req.params.symbol || '').toUpperCase();
  const fail = function (msg) { res.locals.setFlash('error', msg); return res.redirect(back); };
  try {
    if (!req.user) return res.redirect('/login?next=' + encodeURIComponent(back));
    const comp = await db.one('SELECT shahkar_status FROM users WHERE id = $1', [req.user.id]);
    if (comp && comp.shahkar_status === 'mismatch') {
      res.locals.setFlash('error', 'استعلام شاهکار حساب شما ناموفق بوده است (تطبیق کد ملی و موبایل). برای ادامه با پشتیبانی تماس بگیرید.');
      return res.redirect('/account/kyc');
    }

    const quote = await instant.loadQuote(req.params.symbol);
    if (!quote) return fail('بازار یافت نشد.');
    if (!(quote.base.price > 0n)) return fail('قیمت لحظه‌ای این دارایی در دسترس نیست.');
    const qty = A.parse(req.body.qty);
    if (qty <= 0n) return fail('مقدار فروش را وارد کنید.');
    const networks = await assetNetworks(quote.base.id);
    const network = String(req.body.network || '').trim();
    if (!network || !networks.some(function (n) { return n.network === network; })) {
      return fail('شبکه انتقال را انتخاب کنید.');
    }
    const txid = String(req.body.txid || '').trim();
    if (txid.length < 10) return fail('هش تراکنش (TXID) را وارد کنید.');
    const gross = A.mul(qty, quote.base.price);
    const fee = A.mul(gross, quote.feeRate);
    const net = A.sub(gross, fee);
    const orderId = await db.tx(async function (client) {
      const ins = await client.query(
        'INSERT INTO desk_orders (user_id, side, asset_id, amount, rate, total, fee, status, network, txid, pay_method, pay_status, platform, ip, note) ' +
        "VALUES ($1,'sell',$2,$3::numeric,$4::numeric,$5::numeric,$6::numeric,'pending',$7,$8,'crypto','pending','web',$9,$10) RETURNING id",
        [req.user.id, quote.base.id, A.toDb(qty), A.toDb(quote.base.price), A.toDb(net), A.toDb(fee), network, txid,
          String(req.ip || '').slice(0, 60), 'فروش ' + quote.base.symbol + ' · هش: ' + txid]
      );
      return ins.rows[0].id;
    });
    await notify.create(req.user.id, 'سفارش فروش ثبت شد',
      'سفارش #' + orderId + ' برای فروش ' + A.fixed(qty, quote.base.decimals) + ' ' + quote.base.symbol +
      ' ثبت شد؛ پس از بررسی هش تراکنش، تومان به کیف پول شما اضافه می‌شود.', 'info');
    await notify.notifyStaff('سفارش فروش جدید',
      A.fixed(qty, quote.base.decimals) + ' ' + quote.base.symbol + ' · ' + network + ' · ' + req.user.phone, 'warning');
    res.locals.setFlash('success', 'سفارش فروش #' + orderId + ' ثبت شد؛ پس از تایید هش، مبلغ ' +
      A.fa(net, 0) + ' تومان به کیف پول شما اضافه می‌شود.');
    return res.redirect(back);
  } catch (err) { next(err); }
});

router.post('/account/addresses', async (req, res, next) => {
  try {
    if (!req.user) return res.redirect('/login?next=/account/profile');
    const label = String(req.body.label || '').trim().slice(0, 40);
    const symbol = String(req.body.symbol || '').trim().toUpperCase();
    const network = String(req.body.network || '').trim();
    const address = String(req.body.address || '').trim();
    const fail = function (msg) { res.locals.setFlash('error', msg); return res.redirect('/account/profile#wallets'); };
    if (label.length < 2) return fail('یک نام دلخواه برای آدرس وارد کنید.');
    if (!symbol) return fail('رمزارز آدرس را انتخاب کنید.');
    if (!network) return fail('شبکه آدرس را انتخاب کنید.');
    if (address.length < 10) return fail('آدرس ولت معتبر نیست.');
    const asset = await db.one("SELECT id, networks FROM assets WHERE symbol = $1 AND symbol <> 'IRT'", [symbol]);
    if (!asset) return fail('رمزارز انتخاب‌شده معتبر نیست.');
    const nets = Array.isArray(asset.networks) ? asset.networks : [];
    if (nets.length && !nets.some(function (n) { return n.network === network; })) return fail('شبکه انتخاب‌شده برای این رمزارز تعریف نشده است.');
    const dup = await db.one('SELECT id FROM wallet_addresses WHERE user_id = $1 AND symbol = $2 AND address = $3', [req.user.id, symbol, address]);
    if (dup) return fail('این آدرس قبلاً ثبت شده است.');
    await db.query(
      "INSERT INTO wallet_addresses (user_id, label, symbol, asset_id, network, address, status, verified_at) VALUES ($1,$2,$3,$4,$5,$6,'approved',NOW())",
      [req.user.id, label, symbol, asset.id, network, address]
    );
    res.locals.setFlash('success', 'آدرس «' + label + '» ثبت و تایید شد.');
    return res.redirect('/account/profile#wallets');
  } catch (err) { next(err); }
});

router.post('/account/addresses/:id/delete', async (req, res, next) => {
  try {
    if (!req.user) return res.redirect('/login');
    await db.query('DELETE FROM wallet_addresses WHERE id = $1 AND user_id = $2', [Number(req.params.id) || 0, req.user.id]);
    res.locals.setFlash('success', 'آدرس حذف شد.');
    return res.redirect('/account/profile#wallets');
  } catch (err) { next(err); }
});

module.exports = router;