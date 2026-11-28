#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────
# Saraf Exchange — نصب یک‌دستوری
#   git clone git@github.com:mamadmari/saraf.git && cd saraf
#   sudo bash install.sh
# پیش‌نیاز: Node.js 20+، PostgreSQL 14+، Nginx، PM2
# ─────────────────────────────────────────────────────────────
set -euo pipefail

APP_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
APP_NAME=${APP_NAME:-saraf}
PORT=${PORT:-3000}
say() { printf '\033[1;36m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m!! %s\033[0m\n' "$*"; }
die() { printf '\033[1;31m!! %s\033[0m\n' "$*" >&2; exit 1; }

[ "$(id -u)" = "0" ] || die "با sudo اجرا کنید: sudo bash install.sh"
command -v node >/dev/null 2>&1 || die "Node.js 20+ نصب نیست"
[ "$(node -p "process.versions.node.split('.')[0]")" -ge 20 ] || die "Node.js 20+ لازم است ($(node -v))"

cd "$APP_DIR"
say "نصب وابستگی‌ها"
npm install --no-audit --no-fund

if [ ! -f .env ]; then
  [ -f .env.example ] && cp .env.example .env || die ".env.example پیدا نشد"
  chmod 600 .env
  warn ".env ساخته شد — DATABASE_URL و SESSION_SECRET و ADMIN_PATH را پر کنید"
fi

say "اجرای مایگریشن‌های دیتابیس"
npm run migrate || warn "مایگریشن ناموفق — DATABASE_URL را بررسی کنید"

command -v pm2 >/dev/null 2>&1 || { say "نصب PM2"; npm i -g pm2; }
say "اجرای سرویس"
if [ -f ecosystem.config.js ]; then
  pm2 delete "$APP_NAME" >/dev/null 2>&1 || true
  pm2 start ecosystem.config.js
else
  pm2 delete "$APP_NAME" >/dev/null 2>&1 || true
  pm2 start src/server.js --name "$APP_NAME" --time
fi
pm2 save
pm2 startup systemd -u root --hp /root >/dev/null 2>&1 || true

sleep 3
say "سلامت سرویس:"
curl -fsS "http://127.0.0.1:${PORT}/health" && echo || warn "پاسخ نداد — pm2 logs $APP_NAME"

cat <<'EOF'

──────────────────────────────────────────────
مراحل بعدی:
  1) .env: DATABASE_URL، SESSION_SECRET، ADMIN_PATH (مسیر مخفی ادمین)،
     API_IR_TOKEN (استعلام کارت/شبا)، درگاه پرداخت، KAVENEGAR/SMS، BOT_TOKEN
  2) nginx vhost + TLS:  certbot --nginx -d saraf.example.com
  3) بکاپ شبانه:  pg_dump "$DATABASE_URL" | gzip > /root/backups/saraf-$(date +%F).sql.gz
  4) ادمین:  https://<domain>/<ADMIN_PATH>   (۲FA الزامی است)
──────────────────────────────────────────────
EOF
