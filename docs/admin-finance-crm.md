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