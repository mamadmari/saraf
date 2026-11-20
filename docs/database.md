# مدل داده · Database

> 🇮🇷 **خلاصه:** دیتابیس PostgreSQL با ۳۳ جدول. جدول‌های اصلی: هویت (`users`, `sessions`, `otp_codes`)، پول (`balances`, `ledger`, `deposits`, `withdrawals`), بازار (`assets`, `markets`, `orders`, `trades`, `price_snapshots`)، احراز هویت (`kyc_requests`, `kyc_docs`, `user_bank_accounts`)، میز و حساب‌داری (`desk_orders`, `accounting_entries`, `bank_accounts`, `bank_transactions`)، پشتیبانی و محتوا و تنظیمات. مایگریشن‌ها نسخه‌دار هستند (`db/schema.sql` تا `schema_v7.sql`).

---

## ER overview

```mermaid
erDiagram
  USERS ||--o{ SESSIONS : has
  USERS ||--o{ BALANCES : owns
  USERS ||--o{ LEDGER : writes
  USERS ||--o{ ORDERS : places
  USERS ||--o{ TRADES : matches
  USERS ||--o{ DEPOSITS : sends
  USERS ||--o{ WITHDRAWALS : requests
  USERS ||--o{ KYC_DOCS : uploads
  USERS ||--o{ USER_BANK_ACCOUNTS : registers
  USERS ||--o{ NOTIFICATIONS : receives
  USERS ||--o{ TICKETS : opens
  USERS ||--o{ REFERRAL_EARNINGS : earns
  ASSETS ||--o{ MARKETS : base
  ASSETS ||--o{ BALANCES : unit
  MARKETS ||--o{ ORDERS : lists
  MARKETS ||--o{ TRADES : prints
  ORDERS ||--o{ TRADES : fills
  TICKETS ||--o{ TICKET_MESSAGES : contains
 USER_GROUPS ||--o{ USERS : groups
  DESK_ORDERS }o--|| ASSETS : asset
```

## Tables

### Identity & security

| Table | Purpose | Key columns |
| --- | --- | --- |
| `users` | Accounts, staff, KYC state, limits, 2FA, referral | `phone`, `password_hash`, `role`, `status`, `kyc1..3_status`, `totp_secret`, `totp_enabled`, `referred_by`, `permissions` |
| `sessions` | Server-side sessions for web and admin | `token_hash` (SHA-256), `kind`, `csrf_token`, `ip`, `user_agent`, `expires_at`, `revoked` |
| `otp_codes` | Login/verify OTPs | `user_id`, `code_hash`, `purpose`, `expires_at`, `attempts` |
| `audit_log` | Staff actions trail | `actor_id`, `action`, `entity`, `entity_id`, `ip`, `created_at` |
| `user_notes` | Internal notes on a user | `user_id`, `admin_id`, `body` |
| `user_groups` | Segmentation and per-group settings | `name`, `limits`, `permissions` |

### Money

| Table | Purpose | Notes |
| --- | --- | --- |
| `balances` | Current available/locked per asset | Updated inside `db.tx` with the ledger |
| `ledger` | Immutable double-entry rows | `ref_type` (`instant`, `income`, `deposit`, `withdraw` ...) drives the withdrawable cap |
| `deposits` | Deposit requests | `method` (`gateway`, `card`, `bank_transfer`, `crypto`), `receipt`, `bank_ref`, `payer_card`, `status` |
| `withdrawals` | Withdrawal requests | `iban`, `card_number`, `status` (`pending`→`done`), review fields |
| `bank_transactions` | Manual bank statement rows | Used by accounting/reconciliation |
| `accounting_entries` | Desk/accounting journal | Bank account in/out, desk costs |
| `bank_accounts` | Company bank accounts | For accounting dashboard |
| `payment_gateways` | Enabled gateways + credentials | Provider, merchant id, active flag |

### Market

| Table | Purpose | Notes |
| --- | --- | --- |
| `assets` | Coins and IRT | `symbol`, `decimals`, `kind`, `enabled`, `lbank_listed`, `irt_price`, `networks` |
| `markets` | Trading pairs | `symbol` (e.g. `BTCIRT`), `taker_fee`, `maker_fee`, `min_notional`, `spread`, `last_price`, `enabled` |
| `orders` | Public order book | `side`, `price`, `amount`, `status` |
| `trades` | Executed book trades | `price`, `amount`, `taker_side` |
| `price_snapshots` | Price history for charts | `asset_id`, `usd_price`, `irt_price`, `created_at` |
| `desk_orders` | OTC desk tickets | `side` (`sell_to_user` / `buy_from_user`), `status`, delivery hash |

### KYC & support & content

| Table | Purpose |
| --- | --- |
| `kyc_requests` | Legacy single-shot KYC queue |
| `kyc_docs` | Per-stage documents (`stage` 2/3, `kind`, `file`, `status`, `admin_note`) |
| `user_bank_accounts` | Cards/IBANs of the user with verification state |
| `wallet_addresses` | Saved crypto addresses book |
| `tickets` / `ticket_messages` | Support threads (login required) |
| `notifications` | In-app notifications (users and staff) |
| `announcements` | Admin-authored announcements (no public page any more) |
| `pages` | CMS bodies for `faq`, `terms`, `privacy`, `about`, `security`, `contact` rendered inside `/guide` |
| `settings` | JSONB sections: `site`, `trade`, `limits`, `security`, `payments`, `referral`, `maintenance` |
| `payment_gateways` | Operational gateway configuration |
| `api_keys` | Legacy table, no API-key product any more (kept for history) |
| `referral_earnings` | Referral commission rows (`referrer_id`, `referee_id`, `trade_id`, `amount`) |
| `withdrawal_reviews` | Audit trail of withdrawal reviews (`stage`: op1/op2/finance, `action`, `admin_id`, `note`, `meta`) |
| `crm_tasks` | CRM follow-up tasks (`user_id`, `title`, `kind`, `priority`, `assignee_id`, `due_at`, `status`) |
| `page_views` | Lightweight traffic counters |

## Migrations

```bash
npm run migrate        # applies db/schema.sql then schema_v2..v7 in order
```

Each file is idempotent (`CREATE TABLE IF NOT EXISTS`, `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`) so running it twice is safe. `schema_v7` only touches `assets` (LBank catalogue flags).

## Data rules

- Money columns are `numeric` and are always written from `A.toDb(BigInt)`; reads go through `A.parse`.
- `ledger` is append-only: corrections are new rows, never updates.
- `sessions.token_hash` stores SHA-256 of the random token; the raw token exists only in the cookie.
- Deleting a user is a soft operation for money safety: assets are disabled (`enabled = false`) instead of being removed when a market delists.