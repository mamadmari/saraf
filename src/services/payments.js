'use strict';

const settings = require('./settings');

/**
 * Payment gateway connector (Zarinpal / IDPay / NextPay).
 * Amounts are passed in toman and converted to rial where the provider needs it.
 */

async function config() {
  return settings.get('payments', {});
}

function normalizeProvider(name) {
  const value = String(name || '').toLowerCase();
  if (value.includes('zarin')) return 'zarinpal';
  if (value.includes('idpay') || value.includes('آیدی')) return 'idpay';
  if (value.includes('next')) return 'nextpay';
  return '';
}

async function createPayment({ amountToman, description, mobile, callbackUrl }) {
  const cfg = await config();
  if (!cfg.gateway_enabled) return { ok: false, error: 'درگاه پرداخت در حال حاضر غیرفعال است.' };
  const provider = normalizeProvider(cfg.gateway_name);
  const merchant = String(cfg.gateway_merchant_id || '').trim();
  if (!provider) return { ok: false, error: 'سرویس درگاه پرداخت مشخص نشده است.' };
  if (!merchant) return { ok: false, error: 'شناسه پذیرنده درگاه تنظیم نشده است.' };

  const rial = Math.round(Number(amountToman) * 10);

  if (provider === 'zarinpal') {
    const res = await fetch('https://payment.zarinpal.com/pg/v4/payment/request.json', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        merchant_id: merchant,
        amount: rial,
        callback_url: callbackUrl,
        description: description || 'شارژ کیف پول',
        metadata: mobile ? { mobile } : undefined
      })
    });
    const data = await res.json().catch(() => ({}));
    const authority = data?.data?.authority;
    if (!authority) {
      return { ok: false, error: (data?.errors?.message || 'خطا در ایجاد تراکنش درگاه') };
    }
    return {
      ok: true,
      provider,
      authority,
      redirectUrl: `https://payment.zarinpal.com/pg/StartPay/${authority}`
    };
  }

  if (provider === 'idpay') {
    const res = await fetch('https://api.idpay.ir/v1.1/payment', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-KEY': merchant, 'X-SANDBOX': '0' },
      body: JSON.stringify({
        order_id: 'SARAF-' + Date.now(),
        amount: rial,
        callback: callbackUrl,
        phone: mobile
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!data.id || !data.link) return { ok: false, error: data.error_message || 'خطا در درگاه آیدی‌پی' };
    return { ok: true, provider, authority: data.id, redirectUrl: data.link };
  }

  if (provider === 'nextpay') {
    const res = await fetch('https://nextpay.org/nx/gateway/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        api_key: merchant,
        order_id: 'SARAF-' + Date.now(),
        amount: String(rial),
        callback_uri: callbackUrl
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!data.trans_id) return { ok: false, error: data.error_message || 'خطا در درگاه نکست‌پی' };
    return { ok: true, provider, authority: String(data.trans_id), redirectUrl: `https://nextpay.org/nx/gateway/payment/${data.trans_id}` };
  }

  return { ok: false, error: 'سرویس درگاه پشتیبانی نمی‌شود.' };
}

async function verifyPayment({ provider, authority, amountToman }) {
  const cfg = await config();
  const merchant = String(cfg.gateway_merchant_id || '').trim();
  const rial = Math.round(Number(amountToman) * 10);

  if (provider === 'zarinpal') {
    const res = await fetch('https://payment.zarinpal.com/pg/v4/payment/verify.json', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ merchant_id: merchant, amount: rial, authority })
    });
    const data = await res.json().catch(() => ({}));
    const code = data?.data?.code;
    if (code === 100 || code === 101) return { ok: true, refId: String(data?.data?.ref_id || authority) };
    return { ok: false, error: data?.errors?.message || 'تایید پرداخت ناموفق بود' };
  }

  if (provider === 'idpay') {
    const res = await fetch('https://api.idpay.ir/v1.1/payment/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-KEY': merchant },
      body: JSON.stringify({ id: authority, order_id: 'SARAF-' + authority })
    });
    const data = await res.json().catch(() => ({}));
    if (Number(data.status) === 100 || Number(data.status) === 101) {
      return { ok: true, refId: String(data.track_id || authority) };
    }
    return { ok: false, error: data.error_message || 'تایید پرداخت ناموفق بود' };
  }

  if (provider === 'nextpay') {
    const res = await fetch('https://nextpay.org/nx/gateway/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ api_key: merchant, trans_id: authority, amount: String(rial) })
    });
    const data = await res.json().catch(() => ({}));
    if (Number(data.code) === 0) return { ok: true, refId: String(data.Shaparak_Ref_Id || authority) };
    return { ok: false, error: data.error_message || 'تایید پرداخت ناموفق بود' };
  }

  return { ok: false, error: 'سرویس درگاه پشتیبانی نمی‌شود.' };
}

module.exports = { config, createPayment, verifyPayment, normalizeProvider };