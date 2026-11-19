'use strict';

/**
 * همگام‌سازی دارایی‌ها با LBank:
 *  1) علامت‌گذاری نمادهایی که در LBank لیست هستند (assets.lbank_listed)
 *  2) شبکه‌های واریز/برداشت هر رمزارز طبق LBank (assets.networks)
 *  3) ساخت آیکون برای رمزارزهایی که فایل آیکون ندارند (مونوگرام SVG)
 */
const fs = require('fs');
const path = require('path');
const db = require('../src/db');
const prices = require('../src/services/prices');
const { networksOf } = require('../src/lib/lbankCatalog');

const ICON_DIR = path.join(__dirname, '..', 'src', 'public', 'img', 'coins');
const EXTS = ['svg', 'png', 'webp'];
const PALETTE = [['#2b6cb0', '#1a365d'], ['#0f766e', '#134e4a'], ['#b45309', '#7c2d12'], ['#7c3aed', '#4c1d95'], ['#be123c', '#881337'], ['#0369a1', '#0c4a6e'], ['#15803d', '#14532d'], ['#c2410c', '#7c2d12']];

function hasIcon(symbol) {
  const lower = String(symbol).toLowerCase();
  return EXTS.some(function (ext) { return fs.existsSync(path.join(ICON_DIR, lower + '.' + ext)); });
}

function writeIcon(symbol) {
  const s = String(symbol).toUpperCase();
  let hash = 0; for (let i = 0; i < s.length; i += 1) hash = (hash * 31 + s.charCodeAt(i)) >>> 0;
  const [c1, c2] = PALETTE[hash % PALETTE.length];
  const size = s.length <= 3 ? 25 : (s.length === 4 ? 19 : 15);
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">' +
    '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">' +
    '<stop offset="0" stop-color="' + c1 + '"/><stop offset="1" stop-color="' + c2 + '"/></linearGradient></defs>' +
    '<circle cx="32" cy="32" r="32" fill="url(#g)"/>' +
    '<text x="32" y="32" dy="0.35em" text-anchor="middle" font-family="Arial,Helvetica,sans-serif" ' +
    'font-size="' + size + '" font-weight="700" fill="#fff" letter-spacing="0.5">' + s.slice(0, 5) + '</text></svg>';
  fs.writeFileSync(path.join(ICON_DIR, s.toLowerCase() + '.svg'), svg);
  return s;
}

async function main() {
  await prices.hydrate();
  await prices.refresh();
  const listed = prices.state.lbankSymbols || new Set();
  const rows = await db.many("SELECT id, symbol, networks FROM assets WHERE kind = 'crypto'");
  let nets = 0;
  const icons = [];
  for (const row of rows) {
    const want = networksOf(row.symbol);
    if (want.length) {
      const current = Array.isArray(row.networks) ? row.networks : [];
      const next = want.map(function (network) {
        const prev = current.find(function (n) { return String(n.network || '').toUpperCase() === network.toUpperCase(); });
        if (prev) return Object.assign({}, prev, { network: network });
        return { network: network, address: '', memo: '', enabled: false };
      });
      await db.query('UPDATE assets SET networks = $2::jsonb WHERE id = $1', [row.id, JSON.stringify(next)]);
      nets += 1;
    }
    if (!hasIcon(row.symbol)) { const made = writeIcon(row.symbol); icons.push(made); }
    const isListed = listed.has(String(row.symbol).toUpperCase());
    await db.query('UPDATE assets SET lbank_listed = $2 WHERE id = $1', [row.id, isListed]);
  }
  console.log('[lbank] listed symbols:', listed.size, '| assets synced:', rows.length, '| networks updated:', nets);
  console.log('[lbank] icons created:', icons.length ? icons.join(', ') : 'none (all present)');
  await db.pool.end();
}

main().catch(function (err) { console.error(err); process.exit(1); });
