'use strict';

/**
 * bonbast.com USD rate (ported from the CRM project's server/bonbast.cjs).
 * usd1 = the price bonbast sells at (higher) -> what a user pays to buy USD
 * usd2 = the price bonbast buys at (lower)  -> what a user gets when selling USD
 */
const BASE_URL = 'https://bonbast.com';
const USER_AGENT = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36';
const COOKIE = 'cookieconsent_status=true; st_bb=0';
const TOKEN_RE = /\bparam\s*[:=]\s*["']([^"']+)["']/;
const XHR_HEADERS = {
  'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
  Accept: 'application/json, text/javascript, */*; q=0.01',
  'X-Requested-With': 'XMLHttpRequest',
  Origin: BASE_URL,
  Referer: BASE_URL + '/',
  'User-Agent': USER_AGENT,
  'Accept-Language': 'en-US,en;q=0.9',
  Cookie: COOKIE
};

function parseToken(html) {
  const m = TOKEN_RE.exec(String(html || ''));
  return m ? String(m[1]) : '';
}

function parseUsdPayload(payload) {
  const data = payload && typeof payload === 'object' ? payload : {};
  const num = function (v) { return Number(String(v == null ? '' : v).replace(/,/g, '').trim()); };
  const sell = num(data.usd1);
  const buy = num(data.usd2);
  if (!Number.isFinite(sell) || !(sell > 0)) return null;
  return {
    sell: Math.round(sell),
    buy: Number.isFinite(buy) && buy > 0 ? Math.round(buy) : Math.round(sell),
    userBuy: Math.round(sell),
    userSell: Number.isFinite(buy) && buy > 0 ? Math.round(buy) : Math.round(sell),
    lastModified: data.last_modified ? String(data.last_modified) : '',
    reset: Boolean(data.reset)
  };
}

async function withTimeout(url, init, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(function () { controller.abort(); }, timeoutMs);
  try {
    return await fetch(url, Object.assign({}, init, { signal: controller.signal }));
  } finally {
    clearTimeout(timer);
  }
}

async function fetchUsd(options) {
  const opts = options || {};
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 12000;
  const home = await withTimeout(BASE_URL + '/', {
    headers: { 'User-Agent': USER_AGENT, 'Accept-Language': 'en-US,en;q=0.9', Cookie: COOKIE }
  }, timeoutMs);
  if (!home || !home.ok) throw new Error('bonbast: home responded ' + ((home && home.status) || '?'));
  const token = parseToken(await home.text());
  if (!token) throw new Error('bonbast: access token not found');
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const res = await withTimeout(BASE_URL + '/json', {
      method: 'POST',
      headers: XHR_HEADERS,
      body: 'param=' + encodeURIComponent(token)
    }, timeoutMs);
    if (!res || !res.ok) throw new Error('bonbast: rate service responded ' + ((res && res.status) || '?'));
    let payload = null;
    try { payload = await res.json(); } catch (e) { payload = null; }
    const price = parseUsdPayload(payload);
    if (price && !price.reset) return Object.assign(price, { at: Date.now(), source: 'bonbast.com' });
    if (payload && payload.reset && attempt === 0) continue;
    break;
  }
  throw new Error('bonbast: USD rate not found in response');
}

module.exports = { BASE_URL, parseToken, parseUsdPayload, fetchUsd };