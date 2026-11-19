'use strict';

const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', 'src', 'public', 'css');
const BASE = ['admin.css', 'app.css', 'site.css'];
const MOBILE = ['admin-mobile.css', 'app-mobile.css', 'site-mobile.css'];
let failed = false;

function allBlocks(css) {
  const out = [];
  let i = 0;
  while ((i = css.indexOf('@media', i)) !== -1) {
    let depth = 0;
    let k = i;
    let started = false;
    for (; k < css.length; k += 1) {
      if (css[k] === '{') { depth += 1; started = true; }
      else if (css[k] === '}') { depth -= 1; if (started && depth === 0) { k += 1; break; } }
    }
    out.push(css.slice(i, k));
    i = k;
  }
  return out;
}

function mobileCount(css) {
  return allBlocks(css).filter(function (b) {
    return b.slice(0, b.indexOf('{')).indexOf('max-width') !== -1;
  }).length;
}

function braceBalance(css) {
  let depth = 0;
  for (const ch of css) { if (ch === '{') depth += 1; else if (ch === '}') depth -= 1; if (depth < 0) return -1; }
  return depth;
}

for (const file of BASE) {
  const css = fs.readFileSync(path.join(DIR, file), 'utf8');
  const leaks = mobileCount(css);
  if (leaks) { failed = true; console.error('[css] ' + file + ': ' + leaks + ' mobile media block(s) in desktop layer'); }
  if (braceBalance(css) !== 0) { failed = true; console.error('[css] ' + file + ': unbalanced braces'); }
}

for (const file of MOBILE) {
  const full = path.join(DIR, file);
  if (!fs.existsSync(full)) { failed = true; console.error('[css] missing ' + file); continue; }
  const css = fs.readFileSync(full, 'utf8');
  if (!mobileCount(css)) { failed = true; console.error('[css] ' + file + ': no mobile blocks'); }
  if (braceBalance(css) !== 0) { failed = true; console.error('[css] ' + file + ': unbalanced braces'); }
}

console.log(failed ? '[css] FAILED' : '[css] OK - mobile layer isolated');
process.exit(failed ? 1 : 0);