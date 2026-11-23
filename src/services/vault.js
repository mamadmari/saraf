'use strict';

/**
 * Owner "developer console" — encrypted secret vault.
 *
 * - Every value is stored AES-256-GCM encrypted with a key file that never
 *   leaves the server (data/vault.key, mode 0600, created on first use).
 * - Plaintext is never written to logs or returned by an API, and is only shown
 *   to the owner after a 2FA (or password) check; every access is recorded in
 *   secret_events.
 * - `inventory()` is the checklist of everything the platform needs.
 * - `scanEnv()` lists variable NAMES that already exist in this server's .env
 *   files, with masked values only.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const db = require('../db');
const config = require('../config');

const KEY_FILE = path.join(config.paths.root, 'data', 'vault.key');

const CATEGORIES = [
  { key: 'server', label: 'سرور و SSH', icon: 'i-shield' },
  { key: 'github', label: 'گیت‌هاب و کد', icon: 'i-file' },
  { key: 'domain', label: 'دامنه و DNS', icon: 'i-layers' },
  { key: 'telegram', label: 'تلگرام و بله', icon: 'i-bell' },
  { key: 'sms', label: 'پیامک', icon: 'i-mail' },
  { key: 'payment', label: 'درگاه و بانک', icon: 'i-card' },
  { key: 'email', label: 'ایمیل', icon: 'i-mail' },
  { key: 'database', label: 'دیتابیس و کش', icon: 'i-layers' },
  { key: 'exchange', label: 'صرافی‌ها', icon: 'i-swap' },
  { key: 'other', label: 'سایر سرویس‌ها', icon: 'i-gear' }
];

// Everything the owner may need to hand over. `where` says which project reads it.
const ITEMS = [
  { key: 'ssh.root_password', label: 'رمز root سرور', category: 'server', where: 'SSH 46.249.100.102 (کاربر root)', hint: 'رمز فعلی ورود SSH' },
  { key: 'ssh.key_path', label: 'مسیر کلید خصوصی SSH', category: 'server', where: 'اتصال امن بدون رمز', hint: 'C:\\Users\\me\\.ssh\\id_ed25519' },
  { key: 'server.ip', label: 'آی‌پی/هاست سرور', category: 'server', where: 'pm2 + nginx', hint: '46.249.100.102', plain: true },
  { key: 'server.panel', label: 'پنل مدیریت سرور', category: 'server', where: 'هاستینگ', hint: 'آدرس پنل + نام کاربری' },

  { key: 'github.token', label: 'توکن گیت‌هاب (PAT)', category: 'github', where: 'git push از سرور و لپ‌تاپ', hint: 'ghp_… (scope: repo)' },
  { key: 'github.user', label: 'نام کاربری گیت‌هاب', category: 'github', where: 'mamadmari', hint: 'mamadmari', plain: true },
  { key: 'github.email', label: 'ایمیل گیت‌هاب', category: 'github', where: 'commit author', hint: 'you@example.com', plain: true },
  { key: 'github.deploy_key', label: 'کلید دیپلوی (deploy key)', category: 'github', where: 'کلون روی سرور', hint: 'محتوای کلید عمومی' },

  { key: 'domain.registrar', label: 'پنل ثبت دامنه', category: 'domain', where: 'nightmind.ir', hint: 'آدرس + نام کاربری + رمز' },
  { key: 'domain.dns_token', label: 'توکن DNS / Cloudflare', category: 'domain', where: 'رکوردهای A و CDN', hint: 'API Token با دسترسی DNS' },
  { key: 'domain.cloudflare_email', label: 'ایمیل حساب کلادفلر', category: 'domain', where: 'CDN', hint: 'you@example.com', plain: true },

  { key: 'telegram.bot_token', label: 'توکن ربات تلگرام', category: 'telegram', where: 'اعلان‌ها و کارت‌های گروه', hint: '123456:AA…' },
  { key: 'telegram.bot_username', label: 'نام کاربری ربات', category: 'telegram', where: 'ویجت ورود', hint: 'marijtradebot', plain: true },
  { key: 'telegram.admin_chat_id', label: 'آیدی چت مدیران', category: 'telegram', where: 'اعلان مستقیم', hint: 'عدد یا -100…', plain: true },
  { key: 'bale.bot_token', label: 'توکن ربات بله', category: 'telegram', where: 'شارژ کیف پول تومانی', hint: 'توکن @wlofbot' },
  { key: 'bale.provider_token', label: 'توکن درگاه بله', category: 'telegram', where: 'فاکتور پرداخت', hint: 'provider token' },
  { key: 'sms.api_key', label: 'کلید وب‌سرویس پیامک', category: 'sms', where: 'پیامک CRM و اعلان', hint: 'api key' },
  { key: 'sms.sender', label: 'شماره فرستنده پیامک', category: 'sms', where: 'پنل پیامک', hint: '3000…', plain: true },

  { key: 'payment.zarinpal', label: 'مرچنت زرین‌پال', category: 'payment', where: 'شارژ کیف پول', hint: '36 رقمی' },
  { key: 'payment.idpay', label: 'کلید آیدی‌پی', category: 'payment', where: 'شارژ کیف پول', hint: 'api key' },
  { key: 'payment.apiiir', label: 'کلید API.ir', category: 'payment', where: 'استعلام کارت/شبا', hint: 'api key' },
  { key: 'payment.openbanking', label: 'کلید بانکداری باز', category: 'payment', where: 'صورت‌حساب بانکی', hint: 'client id / secret' },
  { key: 'bank.sheba', label: 'شماره شبا شرکت', category: 'payment', where: 'حسابداری و تسویه', hint: 'IR…', plain: true },
  { key: 'bank.card', label: 'شماره کارت شرکت', category: 'payment', where: 'کارت‌های واریز', hint: '6037…', plain: true },
  { key: 'bank.account_holder', label: 'نام صاحب حساب', category: 'payment', where: 'حسابداری', hint: 'نام حقوقی/حقیقی', plain: true },

  { key: 'email.smtp_host', label: 'هاست SMTP', category: 'email', where: 'ایمیل‌های سامانه', hint: 'smtp.example.com:587', plain: true },
  { key: 'email.smtp_user', label: 'کاربر SMTP', category: 'email', where: 'ایمیل‌های سامانه', hint: 'no-reply@…', plain: true },
  { key: 'email.smtp_pass', label: 'رمز SMTP', category: 'email', where: 'ایمیل‌های سامانه', hint: '••••' },

  { key: 'db.postgres_password', label: 'رمز PostgreSQL', category: 'database', where: '/opt/saraf/.env و wolf', hint: 'رمز دیتابیس' },
  { key: 'db.redis_password', label: 'رمز Redis', category: 'database', where: 'Trading Wolf worker', hint: 'اختیاری' },
  { key: 'db.crm_admin', label: 'ورود ادمین CRM', category: 'database', where: 'crm.nightmind.ir', hint: 'نام کاربری + رمز' },

  { key: 'exchange.nobitex_key', label: 'کلید نوبیتکس', category: 'exchange', where: 'Trading Wolf (لایو)', hint: 'Nobitex-Key' },
  { key: 'exchange.nobitex_secret', label: 'سکرت نوبیتکس (Ed25519)', category: 'exchange', where: 'Trading Wolf (لایو)', hint: 'private key' },
  { key: 'exchange.wallex_key', label: 'کلید والکس', category: 'exchange', where: 'آداپتر والکس', hint: 'api key' },
  { key: 'exchange.wallex_secret', label: 'سکرت والکس', category: 'exchange', where: 'آداپتر والکس', hint: 'api secret' },
  { key: 'exchange.lbank_key', label: 'کلید LBank', category: 'exchange', where: 'آداپتر LBank', hint: 'api key' },
  { key: 'exchange.lbank_secret', label: 'سکرت LBank', category: 'exchange', where: 'آداپتر LBank', hint: 'api secret' },

  { key: 'other.google_sa', label: 'سرویس‌اکانت گوگل', category: 'other', where: 'Google Sheets / Drive', hint: 'محتوای JSON' },
  { key: 'other.push_keys', label: 'کلیدهای Web Push', category: 'other', where: 'اعلان مرورگر', hint: 'public/private' },
  { key: 'other.uptime_key', label: 'کلید مانیتورینگ', category: 'other', where: 'UptimeRobot / …', hint: 'api key' },
  { key: 'other.notes', label: 'یادداشت آزاد (دسترسی‌های پراکنده)', category: 'other', where: 'هر جای دیگر', hint: 'هر چیزی که باید بدانم' }
];
// Things that must be rotated because they were created for tests.
const REVOKE_SEED = [
  { key: 'revoke.root_password', title: 'تغییر رمز root سرور', area: 'server', severity: 'high', detail: 'رمز فعلی در تاریخچهٔ گفتگو استفاده شده است؛ رمز جدید در خزانه ثبت شود و PermitRootLogin به prohibit-password تغییر کند.', sort: 10 },
  { key: 'revoke.ssh_password_login', title: 'بستن ورود با رمز SSH', area: 'server', severity: 'high', detail: 'کلید SSH بساز، PasswordAuthentication no و PermitRootLogin prohibit-password در sshd_config.', sort: 20 },
  { key: 'revoke.github_token', title: 'ابطال توکن گیت‌هاب قدیمی', area: 'github', severity: 'high', detail: 'Developer settings → Personal access tokens → Revoke، سپس توکن جدید با scope repo فقط در خزانه.', sort: 30 },
  { key: 'revoke.telegram_bot', title: 'چرخش توکن ربات تلگرام', area: 'telegram', severity: 'medium', detail: 'BotFather → /revoke، توکن جدید در تنظیمات تلگرام پنل و خزانه.', sort: 40 },
  { key: 'revoke.bale_token', title: 'چرخش توکن بله', area: 'telegram', severity: 'medium', detail: 'توکن ربات/درگاه بله را از پنل بله بازتولید کن.', sort: 50 },
  { key: 'revoke.payment_keys', title: 'چرخش کلید درگاه‌های پرداخت', area: 'payment', severity: 'high', detail: 'کلید زرین‌پال/آیدی‌پی/API.ir که در تست استفاده شده باطل و کلید تازه ثبت شود.', sort: 60 },
  { key: 'revoke.sms_key', title: 'چرخش کلید پیامک', area: 'sms', severity: 'medium', detail: 'کلید وب‌سرویس پیامک را از پنل سرویس‌دهنده بازتولید کن.', sort: 70 },
  { key: 'revoke.exchange_keys', title: 'چرخش کلید صرافی‌ها', area: 'exchange', severity: 'high', detail: 'کلید نوبیتکس/والکس/LBank تستی حذف و کلید با دسترسی محدود (فقط معامله) ساخته شود.', sort: 80 },
  { key: 'revoke.db_passwords', title: 'چرخش رمز دیتابیس و Redis', area: 'database', severity: 'medium', detail: 'ALTER USER … PASSWORD و requirepass در redis، سپس .env هر پروژه به‌روزرسانی شود.', sort: 90 },
  { key: 'revoke.crm_admin', title: 'بازنشانی رمز ادمین‌های تستی CRM', area: 'database', severity: 'medium', detail: 'کاربران تستی CRM حذف/غیرفعال شوند و رمز ادمین واقعی عوض شود.', sort: 100 },
  { key: 'revoke.sessions', title: 'ابطال همهٔ نشست‌های فعال', area: 'server', severity: 'low', detail: 'پس از چرخش رمزها، sessions پلتفرم و CRM پاک شود تا توکن‌های قدیمی کار نکنند.', sort: 110 },
  { key: 'revoke.uploads_audit', title: 'پاک‌سازی فایل‌های تستی', area: 'server', severity: 'low', detail: 'رسیدها/مدارک تستی و بکاپ‌های حاوی رمز قدیمی حذف شوند.', sort: 120 }
];
function masterKey() {
  const dir = path.dirname(KEY_FILE);
  fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(KEY_FILE)) {
    fs.writeFileSync(KEY_FILE, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
    try { fs.chmodSync(KEY_FILE, 0o600); } catch (_) { /* windows */ }
  }
  return crypto.createHash('sha256').update(fs.readFileSync(KEY_FILE, 'utf8').trim()).digest();
}

function encrypt(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', masterKey(), iv);
  const body = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), body.toString('base64')].join(':');
}

function decrypt(blob) {
  const parts = String(blob || '').split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') throw new Error('bad blob');
  const decipher = crypto.createDecipheriv('aes-256-gcm', masterKey(), Buffer.from(parts[1], 'base64'));
  decipher.setAuthTag(Buffer.from(parts[2], 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(parts[3], 'base64')), decipher.final()]).toString('utf8');
}

/** "ghp_abcd1234" -> "ghp_…1234" (short values are fully hidden) */
function mask(value) {
  const v = String(value == null ? '' : value);
  if (!v) return '';
  if (v.length <= 8) return '••••••';
  return v.slice(0, 4) + '…' + v.slice(-4);
}

function keyFileState() {
  try {
    const st = fs.statSync(KEY_FILE);
    return { exists: true, path: KEY_FILE, mode: '0' + (st.mode & 0o777).toString(8), mtime: st.mtime };
  } catch (_) {
    return { exists: false, path: KEY_FILE };
  }
}

/** Full checklist: catalog + DB state (masked only, never plaintext). */
async function inventory() {
  const rows = await db.many('SELECT key, value_enc, note, updated_at FROM secret_vault').catch(function () { return []; });
  const byKey = {};
  rows.forEach(function (r) { byKey[r.key] = r; });
  return ITEMS.map(function (item) {
    const row = byKey[item.key] || null;
    let preview = '';
    if (row) {
      try { preview = mask(decrypt(row.value_enc)); } catch (_) { preview = '(خطا در رمزگشایی)'; }
    }
    return Object.assign({}, item, {
      filled: Boolean(row),
      preview: preview,
      note: row ? row.note : null,
      updated_at: row ? row.updated_at : null
    });
  });
}
async function save(key, value, meta) {
  const item = ITEMS.find(function (i) { return i.key === key; });
  if (!item) throw new Error('کلید ناشناخته است');
  const plain = String(value == null ? '' : value).trim();
  if (!plain) throw new Error('مقدار خالی است');
  await db.query(
    `INSERT INTO secret_vault (key, label, category, value_enc, hint, note, filled_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (key) DO UPDATE SET value_enc = EXCLUDED.value_enc,
       note = COALESCE(EXCLUDED.note, secret_vault.note),
       filled_by = EXCLUDED.filled_by, updated_at = NOW()`,
    [key, item.label, item.category, encrypt(plain), item.hint || null, (meta && meta.note) || null, (meta && meta.actorId) || null]
  );
}

async function reveal(key) {
  const row = await db.one('SELECT value_enc FROM secret_vault WHERE key = $1', [key]);
  if (!row) return null;
  return decrypt(row.value_enc);
}

async function remove(key) {
  await db.query('DELETE FROM secret_vault WHERE key = $1', [key]);
}

async function event(key, actorId, action, meta, ip) {
  await db.query(
    'INSERT INTO secret_events (secret_key, actor_id, action, meta, ip) VALUES ($1,$2,$3,$4,$5)',
    [key || null, actorId || null, action, meta ? JSON.stringify(meta) : null, ip || null]
  ).catch(function () {});
}

async function recentEvents(limit) {
  return db.many(
    `SELECT e.*, u.full_name AS actor_name FROM secret_events e
     LEFT JOIN users u ON u.id = e.actor_id ORDER BY e.id DESC LIMIT $1`,
    [Math.min(200, Number(limit) || 40)]
  ).catch(function () { return []; });
}

async function revokeList() {
  await db.query(
    `INSERT INTO revoke_items (key, title, area, detail, severity, sort)
     SELECT x.key, x.title, x.area, x.detail, x.severity, x.sort
     FROM jsonb_to_recordset($1::jsonb) AS x(key text, title text, area text, detail text, severity text, sort int)
     ON CONFLICT (key) DO NOTHING`,
    [JSON.stringify(REVOKE_SEED)]
  ).catch(function () { /* table may not exist yet on first boot */ });
  return db.many('SELECT r.*, u.full_name AS done_name FROM revoke_items r LEFT JOIN users u ON u.id = r.done_by ORDER BY r.status, r.sort, r.id')
    .catch(function () { return []; });
}

/** Names (never values) of the variables already present in this server's .env files. */
function scanEnv() {
  const files = [];
  ['/opt', '/var/www'].forEach(function (root) {
    let dirs = [];
    try { dirs = fs.readdirSync(root, { withFileTypes: true }); } catch (_) { return; }
    dirs.forEach(function (d) {
      if (!d.isDirectory()) return;
      ['', 'server', 'app', 'backend'].forEach(function (sub) {
        const p = path.join(root, d.name, sub, '.env');
        if (files.indexOf(p) !== -1) return;
        try { if (fs.statSync(p).isFile()) files.push(p); } catch (_) { /* none */ }
      });
    });
  });
  const out = [];
  files.forEach(function (file) {
    let text = '';
    let mtime = 0;
    try { text = fs.readFileSync(file, 'utf8'); mtime = fs.statSync(file).mtime; } catch (_) { return; }
    text.split(/\r?\n/).forEach(function (line) {
      const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(String(line).trim());
      if (!m) return;
      const raw = m[2].replace(/^["']|["']$/g, '');
      if (!raw) return;
      const sensitive = /KEY|TOKEN|SECRET|PASS|SEED|HASH|SALT|PRIVATE|DSN|URL/i.test(m[1]);
      out.push({
        file: file,
        name: m[1],
        masked: sensitive ? mask(raw) : (raw.length > 48 ? raw.slice(0, 40) + '…' : raw),
        sensitive: sensitive,
        length: raw.length,
        mtime: mtime
      });
    });
  });
  return out.sort(function (a, b) { return a.file.localeCompare(b.file) || a.name.localeCompare(b.name); });
}

module.exports = {
  ITEMS, CATEGORIES, REVOKE_SEED,
  inventory, save, reveal, remove, event, recentEvents, revokeList,
  scanEnv, mask, keyFileState, encrypt, decrypt
};
