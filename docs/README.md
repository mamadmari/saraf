<div align="center"><img src="assets/banner.svg" alt="Saraf Exchange" width="100%"></div>

# مستندات صراف · Saraf Documentation

**[فارسی](#فارسی)** · **[English](#english)** · [بازگشت به README](../README.md)

---

## فارسی

این پوشه، مرجع فنی پروژه است: از معماری و جریان‌های کاری تا مدل داده، API، امنیت و عملیات سرور. هر سند یک «خلاصهٔ فارسی» در ابتدا دارد و سپس جزئیات کامل را به انگلیسی (با جدول‌ها و دیاگرام‌های Mermaid) ارائه می‌دهد؛ دیاگرام‌ها در گیت‌هاب مستقیماً رندر می‌شوند.

| سند | چه چیزی پیدا می‌کنید |
| --- | --- |
| [architecture.md](architecture.md) | لایه‌ها، ترتیب میان‌افزارها، چرخهٔ درخواست، سیستم دو نسخه‌ای (دسکتاپ/موبایل)، خط لولهٔ قیمت، مدل نشست |
| [flows.md](flows.md) | دیاگرام ترتیبی: ثبت‌نام/OTP، ورود، ورود ادمین + 2FA، KYC سه‌مرحله‌ای، واریز و برداشت، معامله لحظه‌ای، میز OTC، اعلان‌ها |
| [database.md](database.md) | نمودار ER و کاتالوگ ۳۳ جدول با نقش هر جدول |
| [api.md](api.md) | نقاط انتهایی عمومی، نمونهٔ پاسخ، قواعد خطا و محدودیت نرخ |
| [security.md](security.md) | کنترل‌های امنیتی، سناریوهای تهدید، چک‌لیست و کارهای باقی‌مانده |
| [operations.md](operations.md) | استقرار (PM2/Nginx)، متغیرهای محیطی، بکاپ، مایگریشن، گردش‌کار گیت، عیب‌یابی |
| [mobile.md](mobile.md) | اپ موبایل: تشخیص دستگاه، تم، انتخابگر رمزارز، الگوها، نکات UI |
| [admin-finance-crm.md](admin-finance-crm.md) | بخش حسابداری (تایید دوم + پرداخت) و CRM داخل پنل مدیریت |

### قراردادهای پروژه

| موضوع | قاعده |
| --- | --- |
| زبان کد | JavaScript، CommonJS، `'use strict'` در ابتدای هر فایل |
| پول | همهٔ مبالغ عدد صحیح در واحد `1e-12` و محاسبه با `BigInt` (`lib/amount.js`) — بدون float |
| تاریخ | `timestamp with time zone` در دیتابیس، نمایش شمسی با `helpers.faDate` |
| قالب‌ها | `views/pages` (دسکتاپ)، `views/mobile` (اپ)، `views/admin` (پنل)؛ انتخاب با `lib/view.js` |
| خطاها | برای HTML: صفحهٔ خطا با پیام فارسی؛ برای `/api`: بدنهٔ JSON `{ ok: false, error }` |
| تست دستی | `curl` با `Host` و `--resolve`، سشن تست در جدول `sessions` (هش SHA-256 توکن) |

---

## English

This folder is the technical reference for the project. Every document opens with a short Persian summary and then gives full detail in English, including Mermaid diagrams (rendered by GitHub) and bilingual tables.

| Document | Contents |
| --- | --- |
| [architecture.md](architecture.md) | Layers, middleware order, request lifecycle, dual-view system, price pipeline, session model |
| [flows.md](flows.md) | Sequence diagrams: signup/OTP, login, admin login + 2FA, KYC stages, deposits, withdrawals, instant trades, OTC desk, notifications |
| [database.md](database.md) | ER diagram and a catalogue of all 33 tables |
| [api.md](api.md) | Public endpoints, sample responses, error envelope, rate limits |
| [security.md](security.md) | Security controls, threat scenarios, checklist and open items |
| [operations.md](operations.md) | Deployment (PM2/Nginx), environment variables, backups, migrations, git workflow, troubleshooting |
| [mobile.md](mobile.md) | Mobile app: device detection, theme, coin picker, templates, UI notes |
| [admin-finance-crm.md](admin-finance-crm.md) | Admin finance workspace (second approval + payout) and CRM |

### Conventions

| Topic | Rule |
| --- | --- |
| Language | JavaScript, CommonJS, `'use strict'` at the top of every file |
| Money | Integers in `1e-12` units, `BigInt` arithmetic (`lib/amount.js`) — never floats |
| Time | `timestamptz` in PostgreSQL, Jalali rendering through `helpers.faDate` |
| Views | `views/pages` (desktop), `views/mobile` (app), `views/admin` (panel); resolved by `lib/view.js` |
| Errors | HTML pages with Persian messages; JSON `{ ok: false, error }` under `/api` |
| Manual testing | `curl` with `Host` + `--resolve`, seeded session rows (SHA-256 token hash) in `sessions` |