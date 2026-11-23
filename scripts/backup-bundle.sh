#!/bin/bash
# Full, file-organised backup bundle of this server.
# Usage: backup-bundle.sh [bundle-name]
# Output: /opt/backups/bundles/<name>/ (categories) + <name>.tar.gz + <name>.tar.gz.sha256
set -uo pipefail

NAME="${1:-wolfpack-$(date +%Y%m%d-%H%M%S)}"
ROOT=/opt/backups/bundles
STAGE="$ROOT/$NAME"
ARCHIVE="$ROOT/$NAME.tar.gz"
RETENTION=5

mkdir -p "$STAGE"/{01-databases,02-code,03-configs/env,04-uploads,05-docs,06-meta}
ERRORS="$STAGE/06-meta/errors.txt"
: > "$ERRORS"

log() { echo "[$(date +%H:%M:%S)] $*"; }
fail() { echo "FAILED: $*" >> "$ERRORS"; log "FAILED: $*"; }

# ------ 01 databases
SARAF_ENV=/opt/saraf/.env
if [ -f "$SARAF_ENV" ]; then
  SARAF_URL=$(grep -E '^DATABASE_URL=' "$SARAF_ENV" | head -1 | cut -d= -f2- | tr -d '"')
  if [ -n "${SARAF_URL:-}" ]; then
    pg_dump "$SARAF_URL" 2>>"$ERRORS" | gzip > "$STAGE/01-databases/saraf.sql.gz" || fail "pg_dump saraf"
  else
    fail "DATABASE_URL saraf not found"
  fi
fi
WOLF_ENV=/opt/trading-wolf/.env
[ -f "$WOLF_ENV" ] || WOLF_ENV=/opt/trading-wolf/server/.env
if [ -f "$WOLF_ENV" ]; then
  WOLF_URL=$(grep -E '^DATABASE_URL=' "$WOLF_ENV" | head -1 | cut -d= -f2- | tr -d '"')
  if [ -n "${WOLF_URL:-}" ]; then
    pg_dump "$WOLF_URL" 2>>"$ERRORS" | gzip > "$STAGE/01-databases/wolf.sql.gz" || fail "pg_dump wolf"
  else
    fail "DATABASE_URL wolf not found"
  fi
fi
# CRM: SQLite — safe online copy through better-sqlite3, then gzip
if [ -f /var/www/crm/data/crm.db ]; then
  node -e '
    const D=require("/var/www/crm/node_modules/better-sqlite3");
    const db=new D("/var/www/crm/data/crm.db",{readonly:true});
    db.backup(process.argv[1]).then(()=>process.exit(0)).catch(()=>process.exit(1));
  ' "$STAGE/01-databases/crm.sqlite" 2>>"$ERRORS" && gzip -f "$STAGE/01-databases/crm.sqlite" || fail "crm sqlite copy"
fi

# ------ 02 code (without secrets / deps / builds)
tar_code() {
  local out=$1; shift
  local src=$1; shift
  local list=()
  for p in "$@"; do [ -e "$src/$p" ] && list+=("$p"); done
  if [ ${#list[@]} -eq 0 ]; then return 0; fi
  tar -czf "$out" -C "$src" --exclude=node_modules --exclude=.git --exclude=dist --exclude=.cache \
    --exclude=.env --exclude='*.log' "${list[@]}" 2>>"$ERRORS" || fail "tar $out"
}
[ -d /opt/saraf ] && tar_code "$STAGE/02-code/saraf-src.tar.gz" /opt/saraf src scripts db docs package.json package-lock.json README.md
[ -d /opt/trading-wolf ] && tar_code "$STAGE/02-code/wolf-src.tar.gz" /opt/trading-wolf server/src server/scripts server/package.json package.json README.md
[ -d /var/www/crm ] && tar_code "$STAGE/02-code/crm-src.tar.gz" /var/www/crm server package.json PROJECT_RULES.md docs

# ------ 03 configs
cp -a /etc/nginx/sites-available "$STAGE/03-configs/" 2>/dev/null || true
mkdir -p "$STAGE/03-configs/sites-enabled"
cp -a /etc/nginx/sites-enabled/. "$STAGE/03-configs/sites-enabled/" 2>/dev/null || true
cp -a /etc/nginx/nginx.conf "$STAGE/03-configs/" 2>/dev/null || true
cp -a /etc/nginx/snippets "$STAGE/03-configs/" 2>/dev/null || true
[ -f /root/.pm2/dump.pm2 ] && cp -a /root/.pm2/dump.pm2 "$STAGE/03-configs/pm2-dump.json" 2>/dev/null
crontab -l > "$STAGE/03-configs/crontab.txt" 2>/dev/null || true
for e in /opt/saraf/.env /opt/trading-wolf/.env /opt/trading-wolf/server/.env /var/www/crm/.env; do
  [ -f "$e" ] && cp -a "$e" "$STAGE/03-configs/env/$(echo "$e" | sed 's#/#_#g')" 2>/dev/null
done
chmod -R go-rwx "$STAGE/03-configs/env" 2>/dev/null || true
{ echo "== pm2 =="; pm2 list --no-color 2>/dev/null; echo; echo "== node =="; node -v 2>/dev/null;
  echo "== os =="; cat /etc/os-release 2>/dev/null | head -3; echo; echo "== ufw =="; ufw status numbered 2>/dev/null;
  echo "== disk =="; df -h / 2>/dev/null; echo; echo "== git heads ==";
  for d in /opt/saraf /opt/trading-wolf /var/www/crm; do echo -n "$d: "; git -C "$d" rev-parse --short HEAD 2>/dev/null || echo "no-git"; done; } \
  > "$STAGE/06-meta/server-info.txt" 2>/dev/null

# ------ 04 uploads / 05 docs
[ -d /opt/saraf/src/public/uploads ] && tar -czf "$STAGE/04-uploads/saraf-uploads.tar.gz" -C /opt/saraf/src/public uploads 2>>"$ERRORS"
[ -f /opt/saraf/src/views/public/img/logo.svg ] && cp -a /opt/saraf/src/views/public/img/logo.svg "$STAGE/04-uploads/" 2>/dev/null
[ -d /opt/saraf/docs ] && tar -czf "$STAGE/05-docs/saraf-docs.tar.gz" -C /opt/saraf docs 2>>"$ERRORS"

# ------ 06 manifest + README
cat > "$STAGE/06-meta/README.txt" <<EOF
بستهٔ پشتیبان کامل سرور 46.249.100.102
نام بسته: $NAME
تاریخ ساخت: $(date '+%Y-%m-%d %H:%M:%S')

ساختار:
  01-databases/  دامپ دیتابیس‌ها (saraf.sql.gz، wolf.sql.gz، crm.sqlite.gz)
  02-code/       سورس پروژه‌ها بدون node_modules/.git/dist/.env
  03-configs/    کانفیگ nginx، pm2، cron و فایل‌های .env (فقط ریشه: chmod 600)
  04-uploads/    فایل‌های آپلودی پلتفرم
  05-docs/       مستندات پروژه
  06-meta/       فهرست فایل‌ها (manifest.json)، اطلاعات سرور و خطاهای بکاپ

بازگردانی دیتابیس:
  gunzip -c 01-databases/saraf.sql.gz | psql "<DATABASE_URL>"
EOF

node -e '
  const fs=require("fs"), path=require("path"), crypto=require("crypto");
  const root=process.argv[1], out=process.argv[2], files=[];
  function walk(dir){ for(const e of fs.readdirSync(dir,{withFileTypes:true})){ const p=path.join(dir,e.name);
    if(e.isDirectory()) walk(p); else if(p!==out){ const st=fs.statSync(p);
      files.push({path:path.relative(root,p), bytes:st.size, sha256:crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex")}); } } }
  walk(root);
  fs.writeFileSync(out, JSON.stringify({name:path.basename(root), created:new Date().toISOString(), files:files,
    total_bytes:files.reduce((a,b)=>a+b.bytes,0)}, null, 1));
' "$STAGE" "$STAGE/06-meta/manifest.json" 2>>"$ERRORS" || fail "manifest"

# ------ archive
tar -czf "$ARCHIVE" -C "$ROOT" "$NAME" 2>>"$ERRORS" || fail "archive"
sha256sum "$ARCHIVE" > "$ARCHIVE.sha256" 2>/dev/null || true
chmod 600 "$ARCHIVE" 2>/dev/null || true

# ------ retention (keep the newest N archives + their folders)
ls -1t "$ROOT"/wolfpack-*.tar.gz 2>/dev/null | tail -n +$((RETENTION+1)) | while read -r old; do
  rm -f "$old" "$old.sha256"; rm -rf "${old%.tar.gz}"; done

log "bundle ready: $ARCHIVE"
