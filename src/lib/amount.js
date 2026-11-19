'use strict';

/**
 * Exact decimal helpers built on BigInt.
 * Every amount is an integer number of 1e-12 units.
 */

const SCALE_DIGITS = 12;
const SCALE = 10n ** BigInt(SCALE_DIGITS);
const ZERO = 0n;

function roundDiv(n, d) {
  if (d === 0n) throw new Error('division by zero');
  const negative = (n < 0n) !== (d < 0n);
  const an = n < 0n ? -n : n;
  const ad = d < 0n ? -d : d;
  let q = an / ad;
  const r = an % ad;
  if (r * 2n >= ad) q += 1n;
  return negative ? -q : q;
}

function parse(value) {
  if (value === null || value === undefined || value === '') return ZERO;
  if (typeof value === 'bigint') return value;
  let text = String(value).trim().replace(/,/g, '').replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 1776));
  if (!text) return ZERO;
  let sign = 1n;
  if (text[0] === '-') { sign = -1n; text = text.slice(1); }
  else if (text[0] === '+') text = text.slice(1);
  if (!/^\d*(\.\d*)?$/.test(text)) throw new Error('invalid amount: ' + value);
  const [intPart = '0', fracRaw = ''] = text.split('.');
  let frac = fracRaw.slice(0, SCALE_DIGITS);
  const nextDigit = fracRaw[SCALE_DIGITS];
  while (frac.length < SCALE_DIGITS) frac += '0';
  let result = BigInt(intPart || '0') * SCALE + BigInt(frac || '0');
  if (nextDigit && Number(nextDigit) >= 5) result += 1n;
  return sign * result;
}

function toDb(value) {
  const v = typeof value === 'bigint' ? value : parse(value);
  const negative = v < 0n;
  const abs = negative ? -v : v;
  const intPart = abs / SCALE;
  const frac = (abs % SCALE).toString().padStart(SCALE_DIGITS, '0');
  return (negative ? '-' : '') + intPart.toString() + '.' + frac;
}

function toNumber(value) {
  return Number(toDb(value));
}

function fixed(value, decimals = 0) {
  const v = typeof value === 'bigint' ? value : parse(value);
  const negative = v < 0n;
  const abs = negative ? -v : v;
  const factor = 10n ** BigInt(decimals);
  const scaled = roundDiv(abs * factor, SCALE);
  const intPart = scaled / factor;
  let out = intPart.toString();
  if (decimals > 0) {
    const frac = (scaled % factor).toString().padStart(decimals, '0').replace(/0+$/, '');
    if (frac) out += '.' + frac;
  }
  return (negative ? '-' : '') + out;
}

function group(value, decimals = 0) {
  const text = fixed(value, decimals);
  const [intPart, frac] = text.split('.');
  const negative = intPart.startsWith('-');
  const digits = negative ? intPart.slice(1) : intPart;
  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return (negative ? '-' : '') + grouped + (frac ? '.' + frac : '');
}

function fa(value, decimals = 0) {
  return group(value, decimals).replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[Number(d)]);
}

const add = (a, b) => parse(a) + parse(b);
const sub = (a, b) => parse(a) - parse(b);
const mul = (a, b) => roundDiv(parse(a) * parse(b), SCALE);
const div = (a, b) => roundDiv(parse(a) * SCALE, parse(b));
const neg = (a) => -parse(a);
const abs = (a) => { const v = parse(a); return v < 0n ? -v : v; };
const cmp = (a, b) => { const x = parse(a); const y = parse(b); return x === y ? 0 : (x > y ? 1 : -1); };
const eq = (a, b) => cmp(a, b) === 0;
const gt = (a, b) => cmp(a, b) > 0;
const gte = (a, b) => cmp(a, b) >= 0;
const lt = (a, b) => cmp(a, b) < 0;
const lte = (a, b) => cmp(a, b) <= 0;
const isZero = (a) => parse(a) === 0n;
const min = (a, b) => (lte(a, b) ? parse(a) : parse(b));
const max = (a, b) => (gte(a, b) ? parse(a) : parse(b));
const sum = (list) => list.reduce((acc, v) => acc + parse(v), 0n);

/** bps = 0.0030 means 0.30% */
function applyRate(amount, rate) {
  return mul(amount, rate);
}

module.exports = {
  SCALE_DIGITS, SCALE, ZERO,
  parse, toDb, toNumber, fixed, group, fa,
  add, sub, mul, div, neg, abs, cmp, eq, gt, gte, lt, lte, isZero, min, max, sum,
  applyRate, roundDiv
};