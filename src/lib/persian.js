'use strict';

const dateFormatter = new Intl.DateTimeFormat('fa-IR', {
  calendar: 'persian',
  timeZone: 'Asia/Tehran',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit'
});

const dateTimeFormatter = new Intl.DateTimeFormat('fa-IR', {
  calendar: 'persian',
  timeZone: 'Asia/Tehran',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit'
});

const dateTimeSecFormatter = new Intl.DateTimeFormat('fa-IR', {
  calendar: 'persian',
  timeZone: 'Asia/Tehran',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit'
});

function toDate(value) {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function faDate(value) {
  const d = toDate(value);
  return d ? dateFormatter.format(d) : '—';
}

function faDateTime(value) {
  const d = toDate(value);
  return d ? dateTimeFormatter.format(d) : '—';
}

function faDateTimeSec(value) {
  const d = toDate(value);
  return d ? dateTimeSecFormatter.format(d) : '—';
}

function relative(value) {
  const d = toDate(value);
  if (!d) return '—';
  const diff = Math.round((Date.now() - d.getTime()) / 1000);
  if (diff < 60) return 'همین حالا';
  if (diff < 3600) return `${Math.floor(diff / 60)} دقیقه پیش`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} ساعت پیش`;
  if (diff < 86400 * 30) return `${Math.floor(diff / 86400)} روز پیش`;
  return faDate(d);
}

module.exports = { faDate, faDateTime, faDateTimeSec, relative, toDate };
/** Jalali (YYYY/MM/DD) -> Gregorian Date (jalaali-js algorithm). null on invalid input. */
const DIV = (a, b) => Math.trunc(a / b);
const MOD = (a, b) => a - Math.trunc(a / b) * b;

function jalCal(jy) {
  const breaks = [-61, 9, 38, 199, 426, 686, 756, 818, 1111, 1181, 1210, 1635, 2060, 2097, 2192, 2262, 2324, 2394, 2456, 3178];
  const bl = breaks.length;
  let gy = jy + 621;
  let leapJ = -14;
  let jp = breaks[0];
  let jm = 0;
  let jump = 0;
  if (jy < breaks[0] || jy >= breaks[bl - 1]) return null;
  for (let i = 1; i < bl; i += 1) {
    jm = breaks[i];
    jump = jm - jp;
    if (jy < jm) break;
    leapJ = leapJ + DIV(jump, 33) * 8 + DIV(MOD(jump, 33), 4);
    jp = jm;
  }
  let n = jy - jp;
  leapJ = leapJ + DIV(n, 33) * 8 + DIV(MOD(n, 33) + 3, 4);
  if (MOD(jump, 33) === 4 && jump - n === 4) leapJ += 1;
  const leapG = DIV(gy, 4) - DIV((DIV(gy, 100) + 1) * 3, 4) - 150;
  const march = 20 + leapJ - leapG;
  if (jump - n < 6) n = n - jump + DIV(jump + 4, 33) * 33;
  let leap = MOD(MOD(n + 1, 33) - 1, 4);
  if (leap === -1) leap = 4;
  return { leap, gy, march };
}

function g2d(gy, gm, gd) {
  let d = DIV((gy + DIV(gm - 8, 6) + 100100) * 1461, 4) +
    DIV(153 * MOD(gm + 9, 12) + 2, 5) + gd - 34840408;
  d = d - DIV(DIV(gy + 100100 + DIV(gm - 8, 6), 100) * 3, 4) + 752;
  return d;
}

function d2g(jdn) {
  let j = 4 * jdn + 139361631;
  j = j + DIV(DIV(4 * jdn + 183187720, 146097) * 3, 4) * 4 - 3908;
  const i = DIV(MOD(j, 1461), 4) * 5 + 308;
  const gd = DIV(MOD(i, 153), 5) + 1;
  const gm = MOD(DIV(i, 153), 12) + 1;
  const gy = DIV(j, 1461) - 100100 + DIV(8 - gm, 6);
  return new Date(gy, gm - 1, gd);
}

function jalaliToGregorian(input) {
  const m = String(input || '').replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 1776))
    .match(/^(\d{4})[\/.\-](\d{1,2})[\/.\-](\d{1,2})$/);
  if (!m) return null;
  const jy = Number(m[1]);
  const jm = Number(m[2]);
  const jd = Number(m[3]);
  if (jm < 1 || jm > 12 || jd < 1 || jd > 31) return null;
  if (jy < 1300 || jy > 1500) return null;
  const r = jalCal(jy);
  if (!r) return null;
  const jdn = g2d(r.gy, 3, r.march) + (jm - 1) * 31 - DIV(jm, 7) * (jm - 7) + jd - 1;
  const date = d2g(jdn);
  // verify round-trip sanity
  if (!date || Number.isNaN(date.getTime())) return null;
  return date;
}

module.exports.jalaliToGregorian = jalaliToGregorian;

/** Gregorian date (YYYY-MM-DD or Date) -> Jalali string (YYYY/M/D) */
function gregorianToJalali(value) {
  const d = value instanceof Date ? value : new Date(String(value || ''));
  if (!d || isNaN(d.getTime())) return null;
  try {
    const parts = new Intl.DateTimeFormat('en-US-u-ca-persian', { year: 'numeric', month: 'numeric', day: 'numeric', timeZone: 'UTC' }).formatToParts(d);
    const get = function (t) { const f = parts.find(function (p) { return p.type === t; }); return f ? f.value : null; };
    const y = get('year'), m = get('month'), day = get('day');
    if (!y || !m || !day) return null;
    return y + '/' + m + '/' + day;
  } catch (e) { return null; }
}

module.exports.gregorianToJalali = gregorianToJalali;

/** سن به سال؛ ورودی می‌تواند تاریخ شمسی، میلادی یا Date باشد */
function ageYears(value) {
  let d = value instanceof Date ? value : null;
  if (!d) d = jalaliToGregorian(value) || new Date(String(value || ''));
  if (!d || Number.isNaN(d.getTime())) return null;
  const now = new Date();
  let age = now.getUTCFullYear() - d.getUTCFullYear();
  const m = now.getUTCMonth() - d.getUTCMonth();
  if (m < 0 || (m === 0 && now.getUTCDate() < d.getUTCDate())) age -= 1;
  return age;
}

const MIN_AGE = 18;
const MAX_AGE = 60;

module.exports.ageYears = ageYears;
module.exports.MIN_AGE = MIN_AGE;
module.exports.MAX_AGE = MAX_AGE;
