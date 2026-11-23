# حسابداری و CRM در پنل مدیریت · Admin Finance & CRM

> 🇮🇷 **خلاصه:** دو بخش جدید داخل پنل ادمین اضافه شده است: **حسابداری** (جریان برداشت دومرحله‌ای + صف پرداخت واحد مالی + صورت حساب بانکی) و **CRM** (پرونده ۳۶۰ درجهٔ مشتری، بخش‌بندی، یادداشت، برچسب و وظیفه). هر دو با همان طراحی و کامپوننت‌های پنل ساخته شده‌اند و روی همان دیتابیس صرافی کار می‌کنند؛ هیچ داده‌ای از سیستم‌های بیرونی منتقل نشده است.

---

## 1. Why two extra sections

The exchange already had a single “withdrawals” screen. Real operations need **separation of duties**: the operator who approves a payout must not be the one who pays it, and finance needs its own queue, bank source and traceability. CRM was added so support can see the whole customer (money, tickets, notes, follow-ups) instead of jumping between screens.

```mermaid
flowchart LR
  U[درخواست برداشت کاربر] --> P1[اپراتور اول\n/admin/withdrawals]
  P1 -->|تایید| Q2[صف تایید دوم\n/admin/finance/queue]
  P1 -->|رد| R[بازگشت مبلغ به کیف پول]
  Q2 -->|تایید دوم| PAY[صف پرداخت واحد مالی]
  Q2 -->|رد| R
  PAY -->|پرداخت از حساب بانکی| DONE[پرداخت شد + سند + صورت حساب]
  DONE --> REP[گزارش‌ها، CSV، رهگیری]
```

## 2. Accounting section (`/admin/finance`)

| Page | URL | Purpose |
| --- | --- | --- |
| داشبورد | `/admin/finance` | KPI ها (در انتظار تایید دوم، آماده پرداخت، پرداخت امروز، مجموع)، صف‌های کوتاه، حساب‌های بانکی و آخرین رویدادهای بررسی |
| صف برداشت‌ها | `/admin/finance/queue?stage=op2|payable|all` | فهرست با جستجو (کد، نام، موبایل، کد ملی، شبا، کارت، کد پیگیری) و بازهٔ تاریخ |
| جزئیات درخواست | `/admin/finance/withdrawals/:id` | همهٔ فیلدهای بانکی + تاریخچهٔ بررسی + فرم اقدام |
| پرداخت‌های انجام‌شده | `/admin/finance/payments` | گزارش پرداخت‌ها با فیلتر و جمع مبلغ |
| خروجی CSV | `/admin/finance/payments.csv` | خروجی اکسل/CSV برای واحد مالی |
| صورت حساب بانکی | `/admin/finance/bank` | حساب‌ها، تراکنش‌ها، جمع ورودی/خروجی |

### Withdrawal stages

| `withdrawals.stage` | Meaning | Who acts | Allowed action |
| --- | --- | --- | --- |
| `op1` | تایید نشده (در انتظار اپراتور اول) | `approve_withdrawals` | تایید / رد (صفحهٔ قدیمی برداشت‌ها) |
| `op2` | تایید اپراتور اول، در انتظار تایید دوم | `finance_review2` | تایید دوم / رد |
| `payable` | تایید دوم شده، در انتظار واحد مالی | `finance_pay` | پرداخت از حساب بانکی / رد |
| `paid` | پرداخت شده | — | مشاهده |
| `rejected` | رد شده (مبلغ به کیف پول برگشته) | — | مشاهده |

Rules enforced in code:

- تایید دوم باید توسط **فرد دیگری** انجام شود (`first_admin_id <> second_admin_id`).
- سقف قابل برداشت (`wallet.withdrawableBefore`) در هر دو مرحله دوباره کنترل می‌شود.
- پرداخت فقط از **حساب بانکی فعال** و با **کد پیگیری** ثبت می‌شود.
- هر اقدام در `withdrawal_reviews` (stage/action/admin/note/meta) و `audit_log` ثبت می‌شود؛ پرداخت یک ردیف `bank_transactions` (خروجی) و یک سند `accounting_entries` (بدهکار ۲۱۰۰ / بستانکار ۱۱۰۰) می‌سازد.
- رد در هر مرحله مبلغ قفل‌شده را به کیف پول برمی‌گرداند و وضعیت را `rejected` می‌کند.

### Data model (schema_v8)

| Column / table | Description |
| --- | --- |
| `withdrawals.stage` | `op1` / `op2` / `payable` / `paid` / `rejected` |
| `withdrawals.first_admin_id`, `first_approved_at` | اپراتور اول و زمان تایید |
| `withdrawals.second_admin_id`, `second_approved_at` | اپراتور دوم و زمان تایید |
| `withdrawals.company_bank_account_id`, `payment_ref`, `paid_by`, `paid_at` | جزئیات پرداخت |
| `withdrawals.reject_stage` | مرحله‌ای که درخواست رد شده |
| `withdrawal_reviews` | تاریخچهٔ کامل بررسی‌ها (cascade با حذف برداشت) |
| `bank_transactions` | خط صورت حساب بانکی برای هر پرداخت |

### Permissions

| Permission | superadmin/admin | finance | support |
| --- | --- | --- | --- |
| `finance_review2` | ✔ | ✔ | — |
| `finance_pay` | ✔ | ✔ | — |
| `crm_view` | ✔ | ✔ | ✔ |
| `crm_manage` | ✔ | — | ✔ |

دسترسی‌های تک‌نفره را می‌توان در `users.permissions` (JSONB) به‌صورت `{ "finance_pay": true }` داد.

## 3. CRM section (`/admin/crm`)

| Page | URL | Contents |
| --- | --- | --- |
| داشبورد | `/admin/crm` | کاربران، جدید ۳۰ روز، فعال ۷ روز، در انتظار احراز هویت، تیکت باز، وظایف (با سررسید گذشته)، بخش‌بندی سریع، آخرین یادداشت‌ها، بیشترین موجودی |
| مخاطبین | `/admin/crm/contacts` | جستجو (نام/موبایل/کد ملی/شناسه)، فیلتر احراز هویت، سطح، گروه، برچسب، «فقط دارای موجودی»، مرتب‌سازی، صفحه‌بندی |
| پروندهٔ مشتری | `/admin/crm/user/:id` | پروفایل، دارایی‌ها، KPI ها، تایم‌لاین (واریز/برداشت/تیکت/یادداشت)، یادداشت داخلی، برچسب، وظیفه، تیکت‌ها، نشست‌ها |
| وظایف | `/admin/crm/tasks` | ساخت وظیفه (نوع، اولویت، سررسید، مسئول)، انجام‌شدن، حذف، فیلتر |

Tables: `crm_tasks` (user, title, kind, priority, assignee, due_at, status) and `users.crm_tags` (`text[]`). Notes reuse the existing `user_notes` table so the admin user page and CRM share one history.

```mermaid
flowchart TD
  A[CRM dashboard] --> B[Contacts + filters]
  B --> C[Customer 360]
  C --> D[Note]
  C --> E[Tags]
  C --> F[Task]
  F --> G[Tasks board]
  C --> H[Tickets]
  C --> H2[Deposits / Withdrawals timeline]
```

## 4. Rollout

```bash
npm run migrate            # applies schema_v8.sql (idempotent)
pm2 restart saraf
curl -s http://127.0.0.1:3200/health
```

The admin navigation shows two new entries (حسابداری، CRM) with counters (`finance_review2 + finance_payable`, `crm_tasks`) fed by `middleware/adminCounts.js`.

## 5. What is intentionally not copied

- No data, users, or tables from the external accounting service or the CRM project were imported; the two services remain separate systems.
- The panel only consumes the exchange database (`withdrawals`, `bank_accounts`, `bank_transactions`, `accounting_entries`, `user_notes`, `tickets`, `users`).
- External payout API integration can be added later behind the same “pay” action (replace the manual `payment_ref` with the provider response).
---

## 6. Access control v2 (~215 keys)

- `src/lib/perm-catalog.js` holds 21 groups / 215 keys (`users.view_phone`, `withdrawals.approve2`, `crm.sms_send`, `loyalty.approve`, …).
- `src/lib/permissions.js` resolves access in this order: **superadmin** → allow, per-admin **deny** → block, per-admin **grant** → allow, **role defaults** (table `role_permissions`, editable) → allow, legacy permission names → mapped automatically.
- Screen: `/admin/access` — per admin a 3-state selector (پیش‌فرض نقش / اجازه / منع) for every key, «همه اجازه/منع/پیش‌فرض» per group, and a role-default editor for `finance` and `support` (one-time setup per unit).
- Every admin can store a numeric **Telegram chat id**; `notify.notifyPermission(perm, …)` writes an in-app notification for every admin holding that permission and mirrors it to their Telegram chat.
- The shell polls `GET /admin/api/badges` every 10 s (also on tab focus) and repaints the counters without a page reload.

## 7. CRM v2

- Contacts now carry: call result (`crm_call_status`), SMS state (`crm_sms_status`), follow-up state (`crm_followup_state`), lifecycle (`crm_lifecycle`), owner (`crm_owner_id`), score, last contact time.
- `/admin/crm/contacts` filters by all of them and shows the IRT balance next to each row.
- `/admin/crm/user/:id` has a «وضعیت CRM» card (call/SMS/follow-up/lifecycle/owner) and a per-customer SMS box; every action lands in `crm_activity`.
- `/admin/crm/campaigns`: build an audience (KYC, balance, lifecycle, call result, tag, limit ≤ 300), send by SMS, log every message in `crm_messages`.
- `/admin/crm/inbox`: the admin's own notifications plus the last 40 CRM messages.
- CRM and payout notifications go to the right team: `crm.followup` / `crm.task_view` for support, `withdrawals.pay` for the accountant, superadmin always receives everything.

## 8. Payout-delay compensation (`/admin/finance/compensation`)

| Delay between request and payout | Compensation |
| --- | --- |
| 1 second – 1 hour | 1% of the withdrawal |
| 1 – 2 hours | 3% |
| 2 – 3 hours | 5% |
| more than 3 hours | 8% |
| every full 24 h of delay | +8% |

- `services/compensation.compute(withdrawalId)` runs automatically after a payout, writes a `pending` row and pings everyone with `compensation.approve`.
- A manager approves (money goes to the wallet through `wallet.credit`, ledger type `withdraw_compensation`) or rejects; nothing is paid without approval.
- Tier math verified on a 2.5 h / 1,000,000 IRT sample → 5% = 50,000 IRT.

## 9. Loyalty club (`/admin/crm/loyalty`)

- Monthly volume = paid IRT deposits + completed desk buys (`desk_orders` side `buy` / `sell_to_user`).
- Tiers: under 500,000,000 IRT → **2%**, 500m–1,000m → **3%**, above 1,000m → **4%** (editable in settings).
- `compute(YYYY-MM)` stores a draft period with one `pending` credit per user; approving the period moves every reward into `loyalty_accounts` (a wallet separate from the main balance) and issues a `USDT-…` voucher code with the USD equivalent.
- The customer dashboard only shows the loyalty wallet balance and the active voucher code when such an account exists — no calculation details.

## 10. Small fixes in this round

- `/admin/login` used to 404 (staff were redirected to a missing page): it now forwards to the normal login with `next=/admin`.
- Withdrawal counters are split into first approval / second approval / payable, so two pending withdrawals are no longer shown as one.
- The customer dashboard hides «ارزش رمزارزها / ارزش کل دارایی‌ها» unless the crypto value is at least 1,000 IRT (users with only IRT no longer see it).
EOF
echo docs-updated

---

## 6. Access control v2 (~215 keys)

- `src/lib/perm-catalog.js` holds 21 groups / 215 keys (`users.view_phone`, `withdrawals.approve2`, `crm.sms_send`, `loyalty.approve`, ...).
- `src/lib/permissions.js` resolves access in this order: **superadmin** -> allow, per-admin **deny** -> block, per-admin **grant** -> allow, **role defaults** (table `role_permissions`, editable) -> allow, legacy permission names are mapped automatically.
- Screen: `/admin/access` - per admin a 3-state selector (پیش‌فرض نقش / اجازه / منع) for every key, «همه اجازه/منع/پیش‌فرض» per group, and a role-default editor for `finance` and `support` (one-time setup per unit).
- Every admin can store a numeric **Telegram chat id**; `notify.notifyPermission(perm, ...)` writes an in-app notification for every admin holding that permission and mirrors it to their Telegram chat.
- The shell polls `GET /admin/api/badges` every 10 s (also on tab focus) and repaints the counters without a page reload.

## 7. CRM v2

- Contacts now carry: call result (`crm_call_status`), SMS state (`crm_sms_status`), follow-up state (`crm_followup_state`), lifecycle (`crm_lifecycle`), owner (`crm_owner_id`), score and the last contact time.
- `/admin/crm/contacts` filters by all of them and shows the IRT balance next to each row.
- `/admin/crm/user/:id` has a «وضعیت CRM» card (call / SMS / follow-up / lifecycle / owner) and a per-customer SMS box; every action lands in `crm_activity`.
- `/admin/crm/campaigns`: build an audience (KYC, balance, lifecycle, call result, tag, limit <= 300), send by SMS and log every message in `crm_messages`.
- `/admin/crm/inbox`: the admin's own notifications plus the last 40 CRM messages.
- CRM and payout notifications go to the right team: `crm.followup` / `crm.task_view` for support, `withdrawals.pay` for the accountant, superadmin always receives everything.

## 8. Payout-delay compensation (`/admin/finance/compensation`)

| Delay between request and payout | Compensation |
| --- | --- |
| 1 second - 1 hour | 1% of the withdrawal |
| 1 - 2 hours | 3% |
| 2 - 3 hours | 5% |
| more than 3 hours | 8% |
| every full 24 h of delay | +8% |

- `services/compensation.compute(withdrawalId)` runs automatically after a payout, writes a `pending` row and notifies everyone with `compensation.approve`.
- A manager approves (money goes to the wallet through `wallet.credit`, ledger type `withdraw_compensation`) or rejects; nothing is paid without approval.
- Tier math verified on a 2.5 h / 1,000,000 IRT sample -> 5% = 50,000 IRT.

## 9. Loyalty club (`/admin/crm/loyalty`)

- Monthly volume = paid IRT deposits + completed desk buys (`desk_orders` side `buy` / `sell_to_user`).
- Tiers: under 500,000,000 IRT -> **2%**, 500m-1,000m -> **3%**, above 1,000m -> **4%** (editable in settings).
- `compute(YYYY-MM)` stores a draft period with one `pending` credit per user; approving the period moves every reward into `loyalty_accounts` (a wallet separate from the main balance) and issues a `USDT-...` voucher code with the USD equivalent.
- The customer dashboard only shows the loyalty wallet balance and the active voucher code when such an account exists - no calculation details.

## 10. Small fixes in this round

- `/admin/login` used to 404 (staff were redirected to a missing page): it now forwards to the normal login with `next=/admin`.
- Withdrawal counters are split into first approval / second approval / payable, so two pending withdrawals are no longer shown as one.
- The customer dashboard hides «ارزش رمزارزها / ارزش کل دارایی‌ها» unless the crypto value is at least 1,000 IRT.
---

## 11. USD voucher (VUSD) and the online-only core

### Core model

- The platform is **online-only**: no in-person desk and no crypto wallet for users. Orders are automatic or approved manually by an operator.
- `/admin/core` is the single place where this is encoded: `features.desk` + `features.crypto_wallet` (both **off** by default) hide the OTC group, the mobile «سفارش‌ها» tab and the crypto deposit/withdraw paths, while all historical rows stay in the database for accounting.
- Every new voucher/sale action is written to `voucher_events`, so accounting can answer «who used this code?» without chasing logs.

### Rates

- `services/bonbast.js` is a port of the CRM project's `server/bonbast.cjs` (token from the home page + `POST /json`; `usd1` = market sell, `usd2` = market buy).
- `services/rates.js` caches the quote (60 s) and derives:
  - **USDT** = `usd1 + usdt_margin` (default **+1,000** toman, hard cap 1,000)
  - **VUSD buy** (what a user pays us) = `usd1 + voucher_margin` (default **+2,000**, hard cap 2,000)
  - **VUSD sell** (what we pay a user) = `usd2`
- `services/prices.refresh()` uses bonbast as the primary USD source (falls back to the previous rate when bonbast is unreachable) and writes both `assets.irt_price` values (USDT and VUSD).

### Codes

- 16 random digits (`crypto.randomInt`), one code = 1 USD by default (`value_usd`), stored in `voucher_codes` with `owner_id`, `status` (`active` / `redeemed` / `sold` / `revoked`) and `payout_amount`.
- Admin: `/admin/vouchers` — generate up to 200 codes per batch (optionally assigned to a phone number), lookup by code, revoke, and the «درخواست‌های فروش» tab to approve/reject selling a code to us.
- Customer: `/wallet/vouchers` — list of own codes, **نقد کردن** (credit the IRT wallet at the `voucher_sell` rate) and **درخواست فروش** (pending admin approval).
- Anti-abuse: redeeming or selling a code owned by another user is refused, logged as `foreign_attempt`, and every admin holding `voucher.redeem` / `voucher.sell_approve` gets an in-app + Telegram notification with both user ids and the code. Re-using an already redeemed code answers «این کد اعتباری ندارد؛ احتمالاً قبلاً استفاده شده است.»
- Loyalty rewards are now issued as real 16-digit `voucher_codes` (source `loyalty`, batch `LOY-YYYY-MM`) instead of a free-text code.
- Future voucher API: codes generated elsewhere can be imported with `vouchers.createBatch({ source: 'api' })`; the tables and lookup path stay the same.

### Permissions added

`voucher.view`, `voucher.generate`, `voucher.assign`, `voucher.redeem`, `voucher.sell_approve`, `voucher.revoke`, `voucher.export`, `voucher.settings` (catalog is now 223 keys).
---

## 12. کنسول سازنده، آرشیو مدارک و بکاپ کامل (۲۳ نوامبر)

### 12.1 کنسول توسعه / خزانهٔ رمز — `/admin/vault`

- فقط `superadmin` (یا دارندهٔ `vault.view`). خروجی همیشه `no-store`.
- `src/services/vault.js`: کاتالوگ ۴۵ فیلد (SSH، گیت‌هاب، دامنه/DNS، تلگرام/بله، پیامک، درگاه و بانک، ایمیل، دیتابیس، صرافی‌ها، سایر) + ذخیرهٔ **AES-256-GCM** با کلید `data/vault.key` (mode 600، خودکار ساخته می‌شود؛ هرگز در گیت نیست).
- جدول‌ها: `secret_vault`، `secret_events`، `revoke_items`، `backup_bundles`، `backup_tokens`.
- **نمایش مقدار** فقط با کد 2FA (یا رمز عبور اگر 2FA خاموش است) و هر بازدید در `secret_events` ثبت می‌شود؛ مقدار خام در لاگ/پاسخ عمومی نمی‌رود.
- «متغیرهای سرور»: اسکن فقط‌خواندنی `.env` پروژه‌های `/opt/*` و `/var/www/*` — **نام** متغیر + مقدار ماسک‌شده.
- چک‌لیست ابطال (۱۲ مورد، از رمز root تا کلید صرافی‌ها) با ثبت «انجام شد/برگشت».

### 12.2 آرشیو مدارک (گالری افراد و شرکت‌ها) — `/admin/documents`

- جدول‌ها: `documents`، `document_events`، `companies`. فایل‌ها در `public/uploads/documents/<user|company>/<id>/`.
- امکانات: بارگذاری چندفایلی (۲۵MB هر فایل؛ pdf/تصویر/Word/Excel/ZIP)، تغییر نام نمایشی و عنوان و دسته، مشاهده (تصویر/PDF داخل صفحه)، دانلود، حذف نرم + بازگردانی، تاریخ ثبت/آخرین تغییر، تاریخچهٔ هر فایل.
- پروفایل کاربر: دکمهٔ «آرشیو مدارک و گالری این کاربر».
- دسترسی‌ها: گروه `documents` (view/upload/rename/delete/download/companies/export).
- ⚠️ فرم‌های multipart در این پروژه توکن CSRF را باید در **query** بفرستند (`action="...?_csrf=<%= csrf %>"`) چون body قبل از `csrfGuard` پارس نمی‌شود.

### 12.3 بکاپ کامل فایل‌بندی‌شده

- `scripts/backup-bundle.sh <name>` → `/opt/backups/bundles/<name>/` با پوشه‌های ۰۱ دیتابیس (saraf/wolf/crm)، ۰۲ سورس، ۰۳ کانفیگ (+`.env` با 600)، ۰۴ آپلود، ۰۵ مستندات، ۰۶ متادیتا؛ سپس `<name>.tar.gz` + `.sha256` + `manifest.json`. نگهداری ۵ بستهٔ آخر.
- شروع از پنل: `POST /admin/vault/backup` (اجرای detached) — وضعیت با `GET /admin/vault/api/bundles` هر ۱۰ ثانیه، بدون رفرش.
- دانلود: با نشست سازنده یا لینک موقت `POST /admin/vault/bundle/:id/link` → `/admin/vault/dl/<token>` (پیش‌فرض ۲۴ ساعت، حداکثر ۵ بار).
- محدودیت: `svc`/رمزهای داخل `.env` هم داخل بسته هستند؛ بسته را جای عمومی نگذارید.

### 12.4 اصلاح باگ‌های این دور

- پروفایل کاربر (`/admin/users/:id`): فرم «بارگذاری مدرک توسط ادمین» همیشه با «خطای امنیتی» رد می‌شد؛ توکن CSRF به query اضافه شد.
- کارت تراکنش تلگرام در CRM (`/var/www/crm/server/routes/api.cjs`):
  - `transactionCardText` فقط ۱۵ رخداد آخر را می‌نوشت → حالا تا سقف بودجهٔ پیام (≈۳۹۰۰ نویسه) همهٔ رخدادها می‌آید و تعداد حذف‌شده‌ها در انتهای کارت نوشته می‌شود.
  - خطای ویرایش کارت (`message is too long` / شبکه) بی‌صدا بلعیده می‌شد → حالا `console.warn` با شناسهٔ تراکنش و طول متن.
  - بکاپ فایل اصلی: `/root/backups/crm-api.cjs-*.bak`.
