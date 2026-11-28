<div align="center">
  <img src="docs/assets/banner.svg" alt="Saraf Exchange — صرافی صراف" width="100%">
</div>

# صرافی صراف · Saraf Exchange

**[فارسی](#فارسی)** · **[English](#english)** · **[مستندات](docs/README.md)**

![نمای سایت صرافی](docs/assets/screenshot-home.jpg)

### 🚀 نصب یک‌دستوری / One-command install

```bash
git clone git@github.com:mamadmari/saraf.git && cd saraf && sudo bash install.sh
```

<details>
<summary>نصب دستی</summary>

```bash
git clone git@github.com:mamadmari/saraf.git && cd saraf
cp .env.example .env       # DATABASE_URL، SESSION_SECRET، ADMIN_PATH، API_IR_TOKEN، ...
npm install
npm run migrate
pm2 start ecosystem.config.js && pm2 save
```
</details>

### 🖥 سرور پیشنهادی / Recommended server

| مورد | حداقل | پیشنهادی |
| --- | --- | --- |
| CPU | ۱ vCPU | ۲ vCPU |
| RAM | ۱GB | ۲GB (PostgreSQL + Node + بکاپ) |
| دیسک | ۲۰GB SSD | ۴۰–۵۰GB SSD (مدارک KYC + بکاپ) |
| OS | Ubuntu 22.04+ | Ubuntu 24.04 LTS |
| نرم‌افزار | Node 20+, PostgreSQL 14+, Nginx, PM2 | همان + certbot و بکاپ شبانهٔ `pg_dump` |

> تجربهٔ عملیاتی: روی VPS ۲vCPU/4GB همراه CRM پایدار است (~۱۴۸MB RAM برای پروسهٔ صراف). برای دامنهٔ ایرانی سرور داخل ایران + CDN توصیه می‌شود؛ برای کاربران خارج Hetzner CX22 کافی است.


[![Node.js](https://img.shields.io/badge/Node.js-20.x-339933?logo=node.js&logoColor=white)](#)
[![Express](https://img.shields.io/badge/Express-4.x-000000?logo=express&logoColor=white)](#)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-14%2B-4169E1?logo=postgresql&logoColor=white)](#)
[![EJS](https://img.shields.io/badge/View-EJS%20SSR-B4CA65)](#)
[![PM2](https://img.shields.io/badge/Process-PM2-2B037A)](#)
[![Nginx](https://img.shields.io/badge/Proxy-Nginx-009639?logo=nginx&logoColor=white)](#)
[![License](https://img.shields.io/badge/License-Proprietary-red)](#-مجوز--license)

---

## فارسی

صرافی ارز دیجیتال با رندر سمت سرور (SSR)، دو نسخهٔ رابط کاربری (وب دسکتاپ و اپ موبایل روی ساب‌دامین `m.`)، کیف پول تومانی/رمزارزی با دفتر کل دوطرفه، معاملهٔ لحظه‌ای و دفتر سفارش، میز معاملات OTC، احراز هویت سه‌مرحله‌ای، و پنل مدیریت کامل روی یک **مسیر مخفی** با الزام ورود دومرحله‌ای.

### ✨ امکانات

| حوزه | توضیح |
| --- | --- |
| معاملهٔ لحظه‌ای | قیمت مرجع از چند منبع (LBank، Binance، Wallex، Tabdeal، CoinGecko)، اسپرد قابل تنظیم، کارمزد، حداقل سفارش — `services/instant.js` |
| بازارها و دفتر سفارش | بازارهای IRT با آخرین قیمت، کندل، معاملات و سفارش‌های باز — `services/matching.js`, `routes/api.js` |
| میز OTC | سفارش‌های دستی خرید/فروش با تحویل و تأیید اپراتور — جدول `desk_orders` |
| کیف پول | موجودی و گردش با دفتر کل دوبل (ledger) و ردگیری مرجع تراکنش — `services/wallet.js`, `services/accounting.js` |
| واریز | درگاه پرداخت (زرین‌پال / آیدی‌پی / نکست‌پی) و واریز کارت‌به‌کارت با تأیید ادمین |
| برداشت | فقط به کارت‌های تأییدشده، سقف روزانه بر اساس سطح KYC، درخواست TOTP در صورت فعال بودن |
| احراز هویت | مرحله ۱ (کارت/شبا + استعلام)، مرحله ۲ (مدرک)، مرحله ۳ (سلفی) + صف بررسی ادمین |
| امنیت | Helmet + CSP، CSRF دوگانه (کوکی + سشن، با پشتیبانی سشن ادمین)، سشن هش‌شده، TOTP، مسیر مخفی ادمین، IP allowlist، Audit Log |
| اپ موبایل | ساب‌دامین `m.`، شناسایی خودکار دستگاه، تم روشن/تاریک، انتخابگر رمزارز با لوگو، ناوبری پایین، کارت‌های بانکی نامحدود |
| اطلاع‌رسانی | اعلان درون‌برنامه‌ای، تلگرام و پیامک — `services/notify.js`, `services/telegram.js` |
| حسابداری | تایید دوم برداشت توسط اپراتور دیگر، صف پرداخت واحد مالی، پرداخت از حساب بانکی با کد پیگیری، صورت حساب و خروجی CSV — `routes/admin_finance.js` |
| CRM | پروندهٔ ۳۶۰ درجه مشتری، بخش‌بندی و فیلتر، یادداشت داخلی، برچسب و وظایف پیگیری — `routes/admin_crm.js` |

### 🧰 پشتهٔ فناوری

| لایه | فناوری |
| --- | --- |
| زبان و محیط | JavaScript (Node.js ≥ 20، CommonJS، `'use strict'`) |
| وب | Express 4، EJS (SSR)، cookie-parser، multer (آپلود)، qrcode (TOTP) |
| امنیت | helmet، CSP سفارشی، CSRF دوگانه، رمزنگاری `scrypt`، TOTP (RFC 6238) |
| دادهٔ اصلی | PostgreSQL (`pg`)، مایگریشن‌های SQL نسخه‌دار (`db/schema*.sql`) |
| فرانت | CSS و JS بومی (بدون بیلد)، دو لایه استایل `site.css` + `mobile-app.css` |
| زیرساخت | PM2 (fork, auto-restart)، Nginx (TLS + پروکسی)، `pg_dump` برای بکاپ |
| یکپارچه‌سازی | LBank / Binance / Wallex / Tabdeal / CoinGecko، درگاه‌های پرداخت ایرانی، SMS (Kavenegar/SMS.ir)، Telegram Bot API |

### 🏗️ معماری (نگاه کلی)

```mermaid
flowchart LR
  U[کاربر: وب / موبایل] --> N[Nginx + TLS]
  N --> E[Express app]
  E --> MW[Helmet / CSRF / Session / Variant]
  MW --> R[Routes]
  R --> S[Services]
  S --> DB[(PostgreSQL)]
  S --> P[Price pipeline]
  P --> API1[LBank / Binance]
  P --> API2[Wallex / Tabdeal / CoinGecko]
  R --> V[Views: pages / mobile / admin]
  E --> AU[Audit log]
```

جزئیات کامل: [docs/architecture.md](docs/architecture.md)

### 📁 ساختار پروژه

```text
src/
  server.js            ورودی اپ: Helmet، پارسرها، مسیر مخفی ادمین، routes، 404/500
  config.js            خواندن .env و ساخت config
  db.js                اتصال PostgreSQL و helper های query/one/many
  routes/              صفحات، احراز هویت، کیف پول، حساب، OTC، API، پشتیبانی، پنل ادمین
  services/            prices، instant، matching، wallet، payments، accounting، notify، telegram، monitoring ...
  middleware/          auth (session/csrf)، variant (موبایل/دسکتاپ)، locals، audit، adminCounts
  lib/                 amount (BigInt)، security (hash/TOTP)، view (انتخاب قالب)، permissions، rate-limit، upload
  views/               pages (دسکتاپ)، mobile (اپ)، admin (پنل)، partials
  public/              css، js، img/coins، uploads (خصوصی)
db/                    مایگریشن‌های SQL نسخه‌دار
scripts/               migrate، seed، backup، sync-lbank، check-css
```

### 🚀 اجرای محلی

```bash
# 1) پیش‌نیاز: Node.js 20+ و PostgreSQL
git clone git@github.com:mamadmari/saraf.git && cd saraf
cp .env.example .env        # مقادیر واقعی را پر کنید (DATABASE_URL، SESSION_SECRET، ADMIN_PATH ...)
npm install

# 2) ساخت جداول و دادهٔ اولیه
npm run migrate
npm run seed                # اختیاری: بازارها/تنظیمات نمونه

# 3) اجرا
npm start                   # http://localhost:3200/health
npm run dev                 # با --watch
```

هشدار: `.env` هرگز کامیت نمی‌شود؛ فقط `.env.example` در مخزن است.

### ⚙️ متغیرهای محیطی

فهرست کامل و توضیح هر کلید: [docs/operations.md#environment](docs/operations.md). کلیدهای مهم: `DATABASE_URL`، `SESSION_SECRET`، `APP_URL`، `COOKIE_SECURE`، `ADMIN_PATH`، `ADMIN_2FA_ENFORCE`، `ADMIN_SESSION_TTL_DAYS`، `API_IR_TOKEN`، `OTP_*`.

### 🧪 اسکریپت‌ها

| دستور | کار |
| --- | --- |
| `npm run migrate` | اجرای مایگریشن‌های `db/schema*.sql` به ترتیب |
| `npm run seed` | دادهٔ اولیه (دارایی‌ها، بازارها، تنظیمات) |
| `npm run sync:lbank` | به‌روزرسانی فهرست دارایی‌های موجود در LBank |
| `npm run check:css` | گارد ایزوله‌بودن لایهٔ CSS موبایل |
| `scripts/backup.sh` | بکاپ روزانه دیتابیس + آپلودها |

### 📚 مستندات

| سند | موضوع |
| --- | --- |
| [docs/README.md](docs/README.md) | نقشهٔ مستندات |
| [docs/architecture.md](docs/architecture.md) | معماری، لایه‌ها، چرخهٔ درخواست |
| [docs/flows.md](docs/flows.md) | جریان‌های کاری با دیاگرام ترتیبی |
| [docs/database.md](docs/database.md) | مدل داده و ER |
| [docs/api.md](docs/api.md) | API عمومی + نمونه‌ها |
| [docs/security.md](docs/security.md) | کنترل‌های امنیتی و چک‌لیست |
| [docs/operations.md](docs/operations.md) | استقرار، PM2، Nginx، بکاپ، گیت |
| [docs/mobile.md](docs/mobile.md) | اپ موبایل و سیستم دو نسخه‌ای |
| [docs/admin-finance-crm.md](docs/admin-finance-crm.md) | حسابداری دو‌مرحله‌ای و CRM پنل مدیریت |

### 🛡️ امنیت

مسیر پنل ادمین با `ADMIN_PATH` پنهان می‌شود (`/admin` برای عموم 404 است)، ورود ادمین بدون 2FA رد می‌شود، توکن سشن فقط به‌صورت SHA-256 ذخیره می‌شود و CSRF به‌صورت دوگانه (کوکی + سشن) بررسی می‌شود. چک‌لیست کامل و کارهای باقی‌مانده: [docs/security.md](docs/security.md).

---

## English

A server-rendered cryptocurrency exchange with **two UI variants** (desktop web + mobile app on the `m.` subdomain), a double-entry wallet ledger, instant trading and order books, an OTC desk, three-stage KYC, and a full admin panel behind a **secret URL** that enforces two-factor authentication.

### ✨ Features

| Area | What it does |
| --- | --- |
| Instant trade | Reference price from LBank → Binance → Wallex → Tabdeal → CoinGecko, configurable spread, fee and minimum order (`services/instant.js`) |
| Markets & book | IRT markets with last price, candles, recent trades and open orders (`services/matching.js`, `routes/api.js`) |
| OTC desk | Manual buy/sell orders with operator delivery and hashes (`desk_orders`) |
| Wallet | Balances and statements backed by an immutable ledger (`services/wallet.js`, `services/accounting.js`) |
| Deposits | Online gateway (Zarinpal / IDPay / NextPay) and card-to-card transfer with admin approval |
| Withdrawals | Only to verified bank cards, daily caps by KYC level, TOTP challenge when enabled |
| KYC | Stage 1 (card + IBAN inquiry), stage 2 (document), stage 3 (selfie) with an admin review queue |
| Security | Helmet + CSP, double-submit CSRF (with admin-session support), hashed sessions, TOTP, secret admin path, IP allowlist, audit log |
| Mobile app | `m.` subdomain, device detection, light/dark theme, coin picker with logos, bottom nav, unlimited bank cards |
| Notifications | In-app, Telegram and SMS (`services/notify.js`, `services/telegram.js`) |
| Accounting | Second-operator approval, finance payout queue, bank-source payment with reference, statements and CSV export (`routes/admin_finance.js`) |
| CRM | Customer 360, segmentation and filters, internal notes, tags and follow-up tasks (`routes/admin_crm.js`) |

### 🧰 Tech stack

JavaScript (Node.js ≥ 20, CommonJS) · Express 4 + EJS SSR · PostgreSQL (`pg`) with versioned SQL migrations · helmet/CSP, CSRF, scrypt, TOTP · vanilla CSS/JS (no build step) · PM2 + Nginx + `pg_dump` · LBank/Binance/Wallex/Tabdeal/CoinGecko, Iranian payment gateways, SMS and Telegram Bot API.

### 🏗️ Architecture

```mermaid
flowchart TD
  A[Browser / Mobile] --> B[Nginx + TLS]
  B --> C[Express]
  C --> D[helmet · cookies · variant · session · csrf]
  D --> E{Route layer}
  E -->|SSR| F[pages / mobile / admin views]
  E --> G[Service layer]
  G --> H[(PostgreSQL)]
  G --> I[Price pipeline]
  G --> J[Gateways · SMS · Telegram]
```

More: [docs/architecture.md](docs/architecture.md)

### 🚀 Quick start

```bash
git clone git@github.com:mamadmari/saraf.git && cd saraf
cp .env.example .env      # fill DATABASE_URL, SESSION_SECRET, ADMIN_PATH, ...
npm install
npm run migrate
npm start                 # GET /health
```

### 📚 Documentation

[docs/README.md](docs/README.md) — architecture, flows, database, API, security, operations and the mobile app, all bilingual.

---

## 📄 مجوز / License

مخزن خصوصی و اختصاصی است؛ انتشار، بازتوزیع یا استفادهٔ تجاری کد بدون اجازهٔ کتبی مالک مجاز نیست.

Private and proprietary. Redistribution or commercial use without written permission of the owner is not allowed.