# امنیت · Security

> 🇮🇷 **خلاصه:** لایه‌های امنیتی عبارتند از: Helmet + CSP سخت‌گیرانه، کوکی‌های `httpOnly/Secure/SameSite`، سشن‌های سمت سرور با هش SHA-256، CSRF دوگانه (سشن + کوکی + سشن ادمین)، TOTP برای کاربر و ادمین، مسیر مخفی ادمین با `ADMIN_PATH` و 404 عمومی برای `/admin`، اختیاری IP allowlist، محدودیت نرخ روی ورود/واریز/برداشت، اعتبارسنجی نوع و اندازهٔ آپلود، کوئری‌های پارامتری، لاگ ممیزی و بکاپ روزانه.

---

## Controls

| Control | Implementation | Where |
| --- | --- | --- |
| Security headers | helmet + explicit CSP (`default-src 'self'`, `frame-ancestors 'none'`, `object-src 'none'`), HSTS in production, COOP `same-origin`, CORP `same-site`, referrer `strict-origin-when-cross-origin` | `src/server.js` |
| No fingerprinting | `app.disable('x-powered-by')`, nginx `server_tokens off` | `server.js`, nginx |
| Password storage | `scrypt` with per-user salt (`lib/security.js`) | `lib/security.js` |
| Sessions | Random 32-byte token, only `sha256(token)` stored, `kind` separated (`web` / `admin`), per-device revoke, revoke-all | `middleware/auth.js` |
| Cookies | `s_sid`, `s_admin`, `s_csrf`: `httpOnly`, `SameSite=Lax`, `Secure` in production, domain-scoped clear on logout | `middleware/auth.js` |
| CSRF | Double submit: `_csrf` must match the session **or** any `s_csrf` cookie; admin POSTs may match the admin session token (fixes panel-wide 419s) | `middleware/auth.js` |
| 2FA | TOTP (RFC 6238) with QR provisioning, `totp_enabled` flag, anti-phishing phrase | `routes/account.js` |
| Admin 2FA enforcement | `ADMIN_2FA_ENFORCE=true` redirects staff without TOTP to `/account/security?setup2fa=1&required=1` | `middleware/auth.js` |
| Secret admin URL | `ADMIN_PATH` rewrites internally; `/admin*` returns a bare 404; outbound links rewritten back | `server.js` |
| Admin IP allowlist | `ADMIN_ALLOW_IPS` (comma separated) — empty means any IP | `middleware/auth.js` |
| Login brute force | `failed_logins` + `locked_until`, OTP attempt limits, rate limit on deposits/withdrawals | `routes/auth.js`, `lib/rate-limit.js` |
| Open redirect | `safeNext()` only allows relative same-site paths | `routes/auth.js`, `routes/account.js` |
| Upload safety | `multer` with MIME allowlist, size limit (`UPLOAD_MAX_MB`), random filenames, private `/uploads` served only through `routes/files.js` | `lib/upload.js`, `routes/files.js` |
| SQL injection | 100% parameterised queries (`$1..$n`), no string concatenation of user input | all routes/services |
| XSS | EJS auto-escaping (`<%= %>`), CSP without `unsafe-eval`; inline scripts limited to app code | views |
| Clickjacking | `frame-ancestors 'none'` | CSP |
| Withdraw safety | Only the user's own approved bank card, TOTP challenge when enabled, withdrawable cap from sales income | `routes/wallet.js` |
| Audit | `middleware/audit.js` writes `audit_log` for every staff action; admin counters cached 5s | `middleware/` |
| Backups | `scripts/backup.sh` → `pg_dump` + uploads tarball, 14-day retention | `scripts/` |

## Threat scenarios and answers

| Scenario | Answer in this codebase |
| --- | --- |
| Attacker posts a form from another site | CSRF token required; `SameSite=Lax` blocks cross-site POST cookies; `_csrf` compared with `timingEqual` |
| Stolen cookie replay | Cookie is `httpOnly` + `Secure`; sessions are revocable per device and TTL-bound; admin TTL is 1 day |
| Admin panel discovery by scanners | `/admin` is a bare 404, real path is `ADMIN_PATH`, admin pages set `no-store`, `robots.txt` disallows everything |
| 2FA bypass by pressing back / direct URL | `adminAccess` checks `totp_enabled` on **every** admin request, not just login |
| Session duplication loop after redeploy | `loadSession` accepts any valid cookie value, clears duplicates and re-sets the good cookie |
| Price source API down | Fallback chain LBank → Binance → Wallex → Tabdeal → CoinGecko, `prices.state.source` exposed in `/health` |
| Money rounding abuse | All amounts are `BigInt` in 1e-12 units; fees and spreads use integer math |
| Delisted asset still trading | `assets.lbank_listed` + `markets.enabled` gate the UI and quote loader |

## Open items (must be done by the owner)

1. Rotate `ADMIN_PATH` and the admin password — both were shared in a chat during development.
2. Rotate the API.ir token (`API_IR_TOKEN`) and the SMS provider key.
3. Set an expiry for `OTP_BYPASS` (or set it to `false` and use a real SMS provider).
4. Fix TLS for the `m.` subdomain (DNS/CDN origin), otherwise the mobile host falls back to the CDN certificate.
5. Review the pending withdrawal requests before approving new ones.

## Checklist before going live

- [ ] `NODE_ENV=production`, `COOKIE_SECURE=true`, HSTS on (behind TLS).
- [ ] `ADMIN_PATH` random (≥ 16 chars), not referenced anywhere public.
- [ ] `ADMIN_2FA_ENFORCE=true` and every staff account has TOTP enabled.
- [ ] `OTP_BYPASS=false`; SMS provider configured and tested.
- [ ] `SESSION_SECRET` long and random; `.env` permissions `600`.
- [ ] Database user has only the privileges it needs; backups verified by restoring once.
- [ ] `npm run check:css` green; `curl /health` returns `ok: true`.
- [ ] Audit log reviewed weekly; failed logins monitored.