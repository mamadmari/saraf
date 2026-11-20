# جریان‌های کاری · Core Flows

> 🇮🇷 **خلاصه:** این سند ۹ جریان اصلی را با دیاگرام ترتیبی نشان می‌دهد: ثبت‌نام با OTP، ورود کاربر، ورود ادمین با 2FA، احراز هویت سه‌مرحله‌ای، واریز (درگاه و کارت‌به‌کارت)، برداشت (با محدودیت‌ها و TOTP)، خرید/فروش لحظه‌ای، میز OTC و اعلان‌ها.

---

## 1. Signup + OTP

```mermaid
sequenceDiagram
  autonumber
  participant U as User
  participant A as routes/auth.js
  participant N as notify/sms
  participant DB as PostgreSQL
  U->>A: POST /register (phone, national_id, password, ref?)
  A->>DB: validate uniqueness, resolve referrer by referral_code
  A->>DB: INSERT/UPDATE users (status=pending, referred_by)
  A->>N: send OTP (console / Kavenegar / SMS.ir)
  A->>DB: INSERT otp_codes (hash, expires_at, attempts)
  A-->>U: 302 /verify
  U->>A: POST /verify (code)
  A->>DB: check OTP, activate user, create session
  A-->>U: 302 / (logged in)
```

- Password policy: ≥ 8 chars, letters **and** digits; national id normalised to Persian/Latin digits.
- `OTP_DEV_MODE=true` prints the code to the server log; `OTP_BYPASS=true` additionally accepts `OTP_BYPASS_CODE` (development only — must be disabled in production).
- Referrals: `users.referred_by` stores the referrer id; earnings table exists but commission posting is not wired to trades.

## 2. Login (web)

```mermaid
sequenceDiagram
  autonumber
  participant U as User
  participant A as routes/auth.js
  participant S as middleware/auth.js
  participant DB as PostgreSQL
  U->>A: POST /login (phone, password)
  A->>DB: SELECT user, failed_logins, locked_until
  A->>A: verifyPassword (scrypt) + lockout check
  alt totp_enabled
    A-->>U: 200 login_totp form
    U->>A: POST /login (phone, password, totp)
    A->>A: verifyTotp (RFC 6238, 30s window)
  end
  A->>S: createSession(web) -> s_sid + s_csrf cookies
  A->>DB: notifications: «ورود موفق»
  A-->>U: 302 safeNext('/' or next param)
```

`next` is sanitised (`safeNext`) so only same-site paths are allowed (no open redirects).

## 3. Admin login on the secret path

```mermaid
sequenceDiagram
  autonumber
  participant A as Admin
  participant S as server.js
  participant R as routes/auth.js
  participant DB as PostgreSQL
  A->>S: GET /ADMIN_PATH/login
  S->>S: rewrite URL to /admin/login
  alt staff web session exists
    R->>DB: INSERT sessions (kind=admin)
    R-->>A: 302 /ADMIN_PATH
  else credentials
    R->>DB: verify staff role + password (+ TOTP)
    R->>DB: INSERT sessions (kind=admin) AND sessions (kind=web)
    R-->>A: 302 /ADMIN_PATH
  end
  A->>R: GET /ADMIN_PATH/...
  R->>R: adminAccess: role, IP allowlist, enforce TOTP setup
  alt no TOTP and ADMIN_2FA_ENFORCE
    R-->>A: 302 /account/security?setup2fa=1&required=1
  end
```

- `/admin` itself answers a bare 404 (no template, no locals) so scanners learn nothing.
- Outbound links, `res.redirect` and `res.location` are rewritten from `/admin` back to `ADMIN_PATH`.
- Admin sessions live 1 day by default and are separate from the site session; the panel needs both, because 2FA setup lives in the site area.

## 4. KYC (three stages)

```mermaid
sequenceDiagram
  autonumber
  participant U as User
  participant K as routes/account.js
  participant Q as inquiry (API.ir / open banking)
  participant DB as PostgreSQL
  participant AD as Admin panel
  participant N as notify/telegram
  U->>K: POST /kyc/stage1 (full_name, national_id, card, sheba)
  K->>Q: card + IBAN inquiry, shahkar match
  K->>DB: user_bank_accounts (status approved/rejected), users.kyc1_status
  K->>N: notifyStaff «احراز هویت - مرحله ۱»
  U->>K: POST /kyc/stage2 (document image)
  K->>K: multer + mime/size checks
  K->>DB: kyc_docs(stage=2,pending), users.kyc2_status=pending
  K->>N: staff + Telegram «مدرک جدید»
  U->>K: POST /kyc/stage3 (selfie)
  K->>DB: kyc_docs(stage=3,pending), users.kyc3_status=pending
  AD->>DB: POST /admin/kyc/doc/:id/review (approve/reject + note)
  AD->>N: user notification, level/limits updated
```

Levels drive the daily caps in `settings.limits` (`level0/1/2_daily_withdraw_irt`) and are shown on the guide page.

## 5. Deposit

Two independent paths:

```mermaid
sequenceDiagram
  autonumber
  participant U as User
  participant W as routes/wallet.js
  participant P as services/payments.js
  participant G as Gateway
  participant DB as PostgreSQL
  participant AD as Admin
  Note over U,W: (a) online gateway
  U->>W: POST /wallet/deposit/gateway (amount)
  W->>P: createPayment (Zarinpal / IDPay / NextPay)
  P-->>U: 302 gateway URL
  G-->>W: GET /wallet/payment/callback?authority&status
  W->>P: verifyPayment
  W->>DB: deposits(status=paid) + ledger + balances
  Note over U,AD: (b) card-to-card / bank transfer
  U->>W: POST /wallet/deposit (asset, amount, method, receipt, bank_ref, payer card)
  W->>DB: deposits(status=pending) with payer info
  W->>AD: notifyStaff + Telegram
  AD->>DB: POST /admin/deposits/:id/review -> credit ledger, balances
  AD->>U: notification
```

Rules enforced in code: the payer account must belong to the user (`verified_name` must equal `users.full_name`), IRT deposits require an approved bank account, card payments require a receipt image, and every deposit is rate-limited (8 per 10 minutes).

## 6. Withdrawal

```mermaid
sequenceDiagram
  autonumber
  participant U as User
  participant W as routes/wallet.js
  participant DB as PostgreSQL
  participant AD as Admin
  U->>W: POST /wallet/withdraw (asset, amount, bank_account_id, totp?)
  W->>W: rate limit (5 / 30 min), shahkar mismatch block
  W->>DB: wallet.salesWithdrawable(user, asset) cap check
  W->>W: verifyTotp when user has 2FA enabled
  W->>DB: destination must be an approved card of the same person
  W->>DB: INSERT withdrawals(status=pending)
  W->>AD: notifyStaff
  AD->>W: POST /admin/withdrawals/:id/review (approve / processing / done / reject)
  AD->>U: notification + ledger entry (done)
```

**Accounting stages:** after the first operator approval the request moves to the finance workspace (`/admin/finance`): a **second operator** approves it, then the finance unit pays it from a connected bank account with a payment reference. Every step is logged in `withdrawal_reviews`, and a paid IRT withdrawal creates a bank statement row and an accounting entry. See [admin-finance-crm.md](admin-finance-crm.md).

**IRT cap rule:** withdrawable = income from instant sells (`ledger.ref_type IN ('instant','income')`) minus previous withdrawals in `pending|approved|processing|done`. Deposits alone do not raise the cap.

## 7. Instant buy / sell

```mermaid
sequenceDiagram
  autonumber
  participant U as User
  participant O as routes/otc.js
  participant I as services/instant.js
  participant DB as PostgreSQL
  U->>O: POST /trade/:symbol/buy (amount toman)
  O->>I: buy({userId, symbol, tomanAmount})
  I->>DB: loadQuote: market, price, spread, taker_fee, min_notional
  I->>I: fee = amount * feeRate, qty = (amount - fee) / price
  I->>DB: BEGIN ... debit IRT, credit base, ledger rows, COMMIT
  I->>DB: notification «خرید لحظه‌ای انجام شد»
  I-->>O: {quote, qty, total, fee}
  O-->>U: 302 /markets?symbol=... (mobile) or /trade/... (desktop)
```

Minimum order is validated on the server (`MIN`) and mirrored in the UI; the buy form is two-way bound (toman ↔ quantity) so the user sees both sides before submitting. Sell is the mirror image and additionally checks the base balance.

## 8. OTC desk and market book

- `desk_orders` is the manual desk: side (`sell_to_user` / `buy_from_user`), amount, price, status, delivery hash. Operators review it under `/admin/desk`.
- `markets` + `orders` + `trades` power the public order book exposed at `/api/book/:symbol`, `/api/trades/:symbol` and `/api/candles/:symbol`.
- `markets.enabled` and `assets.lbank_listed` decide what appears in the UI; removed assets are disabled, never deleted.

## 9. Notifications, audit and CSRF healing

```mermaid
sequenceDiagram
  autonumber
  participant U as User
  participant A as app
  participant N as services/notify.js
  participant T as Telegram
  participant DB as PostgreSQL
  A->>N: create(userId, title, body, kind)
  N->>DB: INSERT notifications
  A->>N: notifyStaff(...) -> INSERT for every active staff
  A->>T: telegram.notify(category, text)
  A->>DB: audit_log (middleware/audit)
  Note over A,DB: duplicate s_sid/s_csrf cookies
  A->>DB: loadSession iterates every cookie value, keeps the first valid
  A->>U: clears duplicates, re-sets the valid cookie
```

The duplicate-cookie healing is what fixed the “admin panel keeps asking me to log in” loop: browsers that accumulated several `s_admin` values now recover automatically.