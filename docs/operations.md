# استقرار و عملیات · Operations

> 🇮🇷 **خلاصه:** اپ روی یک سرور لینوکسی با Nginx (TLS) و PM2 اجرا می‌شود؛ کد در `/opt/saraf`، پورت داخلی `3200`، لاگ‌ها در `/var/log/saraf/`، بکاپ روزانه ساعت ۰۳:۰۰ در `/var/backups/saraf`. استقرار = `git pull`/ویرایش روی سرور + `npm run migrate` (در صورت تغییر اسکیما) + `pm2 restart saraf`؛ سپس همان تغییرات با `git commit` و `git push` به گیت‌هاب منتقل می‌شوند. هیچ رمز یا توکنی داخل مخزن نیست.

---

## Topology

```mermaid
flowchart LR
  I[Internet] --> CDN[CDN / DNS]
  CDN --> N[Nginx :443]
  N -->|saraf.nightmind.ir| A[Node :3200]
  N -->|m.saraf.nightmind.ir| A
  A --> PG[(PostgreSQL :5432)]
  A --> FS[/opt/saraf/src/public/uploads/]
  PM2[PM2 fork] -. supervises .-> A
  CRON[cron 03:00] --> BK[/var/backups/saraf/]
```

## Server layout

| Path | Purpose |
| --- | --- |
| `/opt/saraf` | Application (git working tree, branch `main`) |
| `/opt/saraf/.env` | Secrets — `chmod 600`, never committed |
| `/opt/saraf/src/public/uploads` | KYC receipts and docs (private, served via `routes/files.js`) |
| `/var/log/saraf/` | `out.log`, `error.log`, `backup.log` |
| `/var/backups/saraf/` | `saraf-db-<stamp>.sql.gz`, `saraf-uploads-<stamp>.tar.gz` |
| `/root/.ssh/saraf_deploy` | SSH deploy key for GitHub (Ed25519) |

## Deploy / restart

```bash
cd /opt/saraf
git pull --ff-only            # if the change came from another machine
npm install                   # only when package.json changed
npm run migrate               # only when db/schema*.sql changed
pm2 restart saraf --update-env
pm2 logs saraf --lines 40 --nostream
curl -s http://127.0.0.1:3200/health
```

```bash
# nginx changes
nginx -t && systemctl reload nginx
```

EJS templates are cached in production: **restart PM2 after editing a view**, otherwise the old template keeps being served.

## Nginx (pattern)

```nginx
server {
    listen 443 ssl http2;
    server_name saraf.nightmind.ir m.saraf.nightmind.ir;
    client_max_body_size 10m;

    location /.well-known/acme-challenge/ { root /var/www/html; }

    location / {
        proxy_pass http://127.0.0.1:3200;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
        proxy_read_timeout 60s;
    }
}
```

The app trusts one proxy hop (`trust proxy = 1`), so `X-Forwarded-For` drives rate limiting and audit IPs. Keep `server_tokens off;` in the `http` block.

## Environment variables

| Key | Default | Notes |
| --- | --- | --- |
| `NODE_ENV` | `development` | set `production` on the server |
| `PORT` | `3200` | internal only; Nginx proxies to it |
| `APP_NAME` | `صرافی صراف` | shown in templates and titles |
| `APP_URL` | — | public base URL; drives cookie domain and referral links |
| `DATABASE_URL` | — | `postgres://user:pass@host:5432/db` |
| `REDIS_URL` | empty | reserved (not required to run) |
| `SESSION_SECRET` | dev value | long random string in production |
| `COOKIE_SECURE` | `true` | keep `true` behind TLS |
| `SESSION_TTL_DAYS` | `14` | web session lifetime |
| `ADMIN_SESSION_TTL_DAYS` | `1` | admin session lifetime |
| `ADMIN_PATH` | `/ops-panel` | secret panel URL (random, ≥ 16 chars) |
| `ADMIN_2FA_ENFORCE` | `true` | staff without TOTP is redirected to setup |
| `ADMIN_ALLOW_IPS` | empty | comma-separated IP allowlist for the panel |
| `OTP_TTL_SECONDS` | `120` | OTP lifetime |
| `OTP_DEV_MODE` | `true` | log OTP instead of sending SMS |
| `OTP_PROVIDER` | `console` | `kavenegar` / `smsir` |
| `OTP_TEMPLATE` | `2` | provider template id |
| `OTP_BYPASS` / `OTP_BYPASS_CODE` | `true` / `000000` | **dev only** — must be disabled in production |
| `PRICE_REFRESH_SECONDS` | `20` | price polling interval |
| `UPLOAD_MAX_MB` | `5` | multer limit (Nginx allows 10m) |
| `API_IR_TOKEN` / `API_IR_BASE` | — / `https://s.api.ir` | card & IBAN inquiry provider |
| `SMS_PROVIDER` / `SMS_API_KEY` / `SMS_SENDER` | — | notification SMS |
| `MAIN_HOST` / `MOBILE_HOST` / `COOKIE_DOMAIN` | derived from `APP_URL` | override only for unusual domains |

`.env.example` in the repository lists every key with safe placeholders.

## Scheduled jobs

```bash
# /opt/saraf/scripts/backup.sh — daily 03:00 (already in crontab)
0 3 * * * /opt/saraf/scripts/backup.sh >/var/log/saraf/backup.log 2>&1
```

Retention is 14 days for both database and uploads. **Restore drill:** `gunzip -c backup.sql.gz | psql "$DATABASE_URL"` on a staging database once per quarter.

## Git workflow (server ↔ GitHub)

```mermaid
flowchart LR
  S[/opt/saraf working tree] -->|git add/commit| L[local main]
  L -->|git push| G[GitHub private repo]
  G -->|git pull| O[other machine / local mirror]
  S -.->|never| X[.env, uploads, node_modules, logs]
```

- Deploy key: `/root/.ssh/saraf_deploy`, registered on the repository with **write access**; alias `github-saraf` in `/root/.ssh/config`.
- End every change round with: `git add -A && git commit -m "<scope>: <summary>" && git push`.
- `.gitignore` blocks `.env`, `node_modules/`, `src/public/uploads/`, `*.log`, `*.bak*`, `*.sql` dumps.

## Monitoring

| Signal | Where |
| --- | --- |
| Liveness + price source | `GET /health` |
| Process state, restarts | `pm2 status`, `pm2 logs saraf` |
| Errors | `/var/log/saraf/error.log` |
| Traffic, page views | `page_views` table, `/admin/monitoring` |
| Money movements | `/admin/deposits`, `/admin/withdrawals`, `/admin/accounting` |
| Staff activity | `/admin/audit` |

## Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| Page change not visible | EJS view cache | `pm2 restart saraf` |
| “توکن امنیتی منقضی شده” | stale/duplicate `s_csrf` or admin session mismatch | hard-reload; the guard now also checks the admin session |
| Admin keeps landing on login | duplicate `s_admin` cookies | handled automatically by `loadSession`; clear cookies if a third-party browser still holds two |
| `EADDRINUSE` | another node process | `pm2 status`, `ss -lptn 'sport = :3200'` |
| Prices frozen | upstream APIs blocked | check `/health` `prices.source`, `pm2 logs` for `[prices]` |
| 502 from Nginx | app down or restarted | `pm2 restart saraf`, then `curl 127.0.0.1:3200/health` |
| CSS guard fails | unscoped mobile selector in `mobile-app.css` | run `npm run check:css`, keep selectors under `.view-mobile` |