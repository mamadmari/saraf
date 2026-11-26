'use strict';

/**
 * Owner console (developer console) for the platform creator:
 *  - encrypted credential vault (fill-in fields, masked list, 2FA-gated reveal)
 *  - inventory of .env variable names already present on this server
 *  - revoke/rotate checklist for everything that was created for tests
 *  - full server backup bundles + short-lived download links
 *
 * Everything here requires the superadmin role (or the explicit `vault.view`
 * permission) and never caches its output.
 */
const express = require('express');
const fs = require('fs');
const db = require('../db');
const auth = require('../middleware/auth');
const perms = require('../lib/permissions');
const security = require('../lib/security');
const vault = require('../services/vault');
const backup = require('../services/backup');

const router = express.Router();

/**
 * Token download (public by design: the token itself is the credential, valid for
 * a limited time and a limited number of uses). It must be declared before the
 * session middlewares so it can work without a logged-in browser.
 *
 * Large archives are delivered as byte ranges (40 MB each) because the CDN in front
 * of this domain rejects a single huge response; the small HTML page below stitches
 * the parts back together in the browser and saves one file.
 */
const PART_BYTES = 40 * 1024 * 1024;

function downloadPage(token, row, size) {
  const parts = Math.ceil(size / PART_BYTES);
  const fileName = row.name + '.tar.gz';
  const total = (size / 1024 / 1024).toFixed(1);
  return `<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>دانلود بکاپ ${fileName}</title>
<style>
 body{font-family:Vazirmatn,system-ui,sans-serif;background:#0f1424;color:#e8eefb;margin:0;display:grid;place-items:center;min-height:100vh}
 .box{width:min(560px,92vw);background:#161d33;border:1px solid #2a3452;border-radius:18px;padding:22px}
 h1{font-size:16px;margin:0 0 6px} p{font-size:12px;color:#93a2c4;line-height:2;margin:0 0 14px}
 .bar{height:10px;background:#0b1220;border-radius:99px;overflow:hidden;margin:12px 0}
 .bar>i{display:block;height:100%;width:0;background:#12d18e;transition:width .3s}
 button{background:#12d18e;color:#062015;border:0;border-radius:12px;padding:11px 18px;font-weight:800;font-size:13px;cursor:pointer}
 button:disabled{opacity:.6;cursor:default}
 code{background:#0b1220;border-radius:8px;padding:2px 6px;font-size:11px;direction:ltr;display:inline-block}
 .ok{color:#12d18e}.warn{color:#f5c451}
</style></head><body><div class="box">
<h1>بستهٔ پشتیبان — ${fileName}</h1>
<p>حجم: <b>${total} MB</b> · تعداد بخش: <b>${parts}</b><br>
این فایل بزرگ است و در ${parts} بخش دانلود و در پایان به یک فایل کامل تبدیل می‌شود. تا پایان صفحه را نبندید.
<br>مسیر مستقیم روی سرور: <code>/opt/backups/bundles/${fileName}</code></p>
<div class="bar"><i id="bar"></i></div>
<p id="msg">آمادهٔ شروع.</p>
<button id="go">شروع دانلود (${total} MB)</button>
<script>
(function(){
  var TOKEN='${token}', PARTS=${parts}, NAME='${fileName}';
  var bar=document.getElementById('bar'), msg=document.getElementById('msg'), btn=document.getElementById('go');
  btn.addEventListener('click', async function(){
    btn.disabled=true; var chunks=[];
    for(var i=1;i<=PARTS;i++){
      msg.textContent='در حال دریافت بخش '+i+' از '+PARTS+' …';
      try{
        var res=await fetch(location.pathname+'?part='+i,{cache:'no-store'});
        if(!res.ok) throw new Error('HTTP '+res.status);
        chunks.push(await res.arrayBuffer());
      }catch(e){ msg.innerHTML='<span class="warn">خطا در بخش '+i+' — دوباره تلاش کنید.</span>'; btn.disabled=false; return; }
      bar.style.width=Math.round(i/PARTS*100)+'%';
    }
    msg.innerHTML='<span class="ok">در حال ساخت فایل…</span>';
    var blob=new Blob(chunks,{type:'application/gzip'});
    var a=document.createElement('a'); a.href=URL.createObjectURL(blob); a.download=NAME; a.click();
    setTimeout(function(){URL.revokeObjectURL(a.href);},10000);
    msg.innerHTML='<span class="ok">دانلود کامل شد.</span>'; btn.textContent='دانلود دوباره'; btn.disabled=false; chunks=[];
  });
})();
</script></div></body></html>`;
}

router.get('/dl/:token', async function (req, res, next) {
  try {
    const row = await backup.bundleByToken(req.params.token);
    if (!row) return res.status(404).send('این لینک منقضی شده یا معتبر نیست.');
    if (!fs.existsSync(row.path)) return res.status(404).send('فایل بکاپ روی سرور موجود نیست.');
    const size = fs.statSync(row.path).size;
    const part = Number(req.query.part || 0);
    if (part > 0) {
      const start = (part - 1) * PART_BYTES;
      const end = Math.min(size - 1, start + PART_BYTES - 1);
      if (start >= size) return res.status(416).end();
      res.set('Content-Type', 'application/octet-stream');
      res.set('Cache-Control', 'no-store');
      res.set('Content-Length', String(end - start + 1));
      return fs.createReadStream(row.path, { start: start, end: end }).pipe(res);
    }
    if (size <= PART_BYTES) return res.download(row.path, row.name + '.tar.gz');
    res.set('Content-Type', 'text/html; charset=utf-8');
    res.set('Cache-Control', 'no-store');
    res.send(downloadPage(req.params.token, row, size));
  } catch (err) { next(err); }
});

router.use(auth.loadSession('admin'));
router.use(auth.adminAccess);
router.use(function (req, res, next) {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.set('Pragma', 'no-cache');
  next();
});

function flash(res, type, text) { res.locals.setFlash(type, text); }

function ownerOnly(req, res, next) {
  if (req.user.role === 'superadmin' || perms.can(req.user, 'vault.view')) return next();
  flash(res, 'error', 'کنسول توسعه فقط برای سازندهٔ پلتفرم باز است.');
  return res.redirect('/admin');
}

async function audit(req, action, targetId, meta) {
  await db.query(
    'INSERT INTO audit_log (actor_id, actor_role, action, target_type, target_id, meta, ip) VALUES ($1,$2,$3,$4,$5,$6,$7)',
    [req.user.id, req.user.role, action, 'vault', targetId == null ? null : String(targetId),
      meta ? JSON.stringify(meta) : null, req.ip]
  ).catch(function () {});
}

/** Second factor: TOTP when enabled, otherwise the current password. */
async function confirmFactor(req) {
  const code = String(req.body.code || req.body.totp || '').trim();
  if (req.user.totp_enabled) {
    if (!code) return { ok: false, error: 'کد تایید دو مرحله‌ای را وارد کنید.' };
    if (!security.verifyTotp(req.user.totp_secret, code)) return { ok: false, error: 'کد تایید دو مرحله‌ای نادرست است.' };
    return { ok: true };
  }
  const password = String(req.body.password || '');
  if (!password) return { ok: false, error: 'رمز عبور خود را وارد کنید یا تایید دو مرحله‌ای را فعال کنید.' };
  const row = await db.one('SELECT password_hash FROM users WHERE id = $1', [req.user.id]);
  if (!row || !security.verifyPassword(password, row.password_hash)) return { ok: false, error: 'رمز عبور نادرست است.' };
  return { ok: true };
}

router.get('/', ownerOnly, async function (req, res, next) {
  try {
    const [items, revoke, events, bundles] = await Promise.all([
      vault.inventory(), vault.revokeList(), vault.recentEvents(40), backup.list(10)
    ]);
    const env = vault.scanEnv();
    const meta = await db.one('SELECT totp_enabled, phone, full_name, role FROM users WHERE id = $1', [req.user.id]);
    const filled = items.filter(function (i) { return i.filled; }).length;
    res.render('admin/vault/index', {
      layout: 'admin', title: 'کنسول توسعه و خزانهٔ امن', active: 'vault',
      items: items, categories: vault.CATEGORIES, env: env.slice(0, 400), envTotal: env.length,
      revoke: revoke, events: events, bundles: bundles, keyFile: vault.keyFileState(),
      filled: filled, total: items.length, meta: meta || {}
    });
  } catch (err) { next(err); }
});

router.post('/save', ownerOnly, async function (req, res, next) {
  try {
    const key = String(req.body.key || '');
    const value = String(req.body.value || '');
    const note = String(req.body.note || '').trim();
    if (!value.trim()) { flash(res, 'error', 'مقدار را وارد کنید.'); return res.redirect('/admin/vault#' + key); }
    await vault.save(key, value, { actorId: req.user.id, note: note || null });
    await vault.event(key, req.user.id, 'save', { note: note || null, length: value.trim().length }, req.ip);
    await audit(req, 'vault_save', key, { note: note || null });
    flash(res, 'success', 'مقدار رمزنگاری و ذخیره شد.');
    res.redirect('/admin/vault#' + key);
  } catch (err) {
    flash(res, 'error', err.message || 'ذخیره نشد.');
    res.redirect('/admin/vault');
  }
});

router.post('/reveal', ownerOnly, async function (req, res, next) {
  try {
    const key = String(req.body.key || '');
    const check = await confirmFactor(req);
    if (!check.ok) {
      await vault.event(key, req.user.id, 'reveal_denied', { reason: check.error }, req.ip);
      return res.status(403).json({ ok: false, error: check.error });
    }
    const value = await vault.reveal(key);
    if (value == null) return res.status(404).json({ ok: false, error: 'این کلید هنوز ثبت نشده است.' });
    await vault.event(key, req.user.id, 'reveal', null, req.ip);
    await audit(req, 'vault_reveal', key, null);
    res.set('Cache-Control', 'no-store');
    res.json({ ok: true, key: key, value: value });
  } catch (err) { res.status(400).json({ ok: false, error: err.message }); }
});

router.post('/remove', ownerOnly, async function (req, res, next) {
  try {
    const key = String(req.body.key || '');
    await vault.remove(key);
    await vault.event(key, req.user.id, 'remove', null, req.ip);
    await audit(req, 'vault_remove', key, null);
    flash(res, 'success', 'کلید از خزانه حذف شد.');
    res.redirect('/admin/vault');
  } catch (err) { next(err); }
});
router.post('/revoke/:id', ownerOnly, async function (req, res, next) {
  try {
    const id = Number(req.params.id);
    const action = String(req.body.action || 'done');
    if (action === 'reopen') {
      await db.query("UPDATE revoke_items SET status = 'pending', done_by = NULL, done_at = NULL, note = NULL WHERE id = $1", [id]);
    } else {
      await db.query("UPDATE revoke_items SET status = 'done', done_by = $2, done_at = NOW(), note = $3 WHERE id = $1",
        [id, req.user.id, String(req.body.note || '').trim() || null]);
    }
    await audit(req, 'vault_revoke_item', id, { action: action });
    flash(res, 'success', action === 'reopen' ? 'مورد به حالت در انتظار برگشت.' : 'به‌عنوان انجام‌شده ثبت شد.');
    res.redirect('/admin/vault#revoke');
  } catch (err) { next(err); }
});

router.post('/backup', ownerOnly, async function (req, res, next) {
  try {
    const out = await backup.start(req.user.id);
    await audit(req, 'backup_start', out.name, null);
    await vault.event(null, req.user.id, 'backup_start', { name: out.name }, req.ip);
    flash(res, 'success', 'ساخت بستهٔ پشتیبان شروع شد؛ تا چند دقیقه دیگر آماده می‌شود.');
    res.redirect('/admin/vault#backups');
  } catch (err) { next(err); }
});

router.get('/api/bundles', ownerOnly, async function (req, res, next) {
  try {
    const rows = await backup.list(10);
    res.json({
      ok: true,
      bundles: rows.map(function (b) {
        return {
          id: b.id, name: b.name, status: b.status, size_bytes: Number(b.size_bytes || 0),
          created_at: b.created_at, sha256: b.sha256
        };
      })
    });
  } catch (err) { res.status(500).json({ ok: false, error: err.message }); }
});

/** Owner-only direct download (session based). */
router.get('/bundle/:id(\\d+)/download', ownerOnly, async function (req, res, next) {
  try {
    await backup.reconcile();
    const row = await db.one("SELECT * FROM backup_bundles WHERE id = $1 AND status = 'ready'", [Number(req.params.id)]);
    if (!row || !row.path || !fs.existsSync(row.path)) return res.status(404).send('بسته پیدا نشد.');
    await audit(req, 'backup_download', row.name, null);
    res.download(row.path, row.name + '.tar.gz');
  } catch (err) { next(err); }
});

/** Creates a short-lived link the owner can paste anywhere (expires in N hours). */
router.post('/bundle/:id(\\d+)/link', ownerOnly, async function (req, res, next) {
  try {
    await backup.reconcile();
    const id = Number(req.params.id);
    const row = await db.one("SELECT name FROM backup_bundles WHERE id = $1 AND status = 'ready'", [id]);
    if (!row) { flash(res, 'error', 'بسته پیدا نشد یا هنوز آماده نیست.'); return res.redirect('/admin/vault#backups'); }
    const token = await backup.createToken(id, req.user.id, Number(req.body.hours) || 24);
    await audit(req, 'backup_link', row.name, { hours: Number(req.body.hours) || 24 });
    const base = (req.protocol + '://' + req.get('host'));
    flash(res, 'success', 'لینک دانلود (۲۴ ساعته): ' + base + '/admin/vault/dl/' + token);
    res.redirect('/admin/vault#backups');
  } catch (err) { next(err); }
});

module.exports = router;
