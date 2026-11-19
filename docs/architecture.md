# معماری · Architecture

> 🇮🇷 **خلاصه:** اپ یک مونولیت Express با رندر سمت سرور است. هر درخواست از Nginx می‌آید و از یک زنجیرهٔ ثابت میان‌افزار (Helmet → پارسرها → کوکی → مسیر مخفی ادمین → تشخیص موبایل → نشست → CSRF) عبور می‌کند و بعد به یکی از روت‌ها می‌رسد. منطق تجاری در `services/` است و لایهٔ نمایش در `views/` (سه مجموعه: دسکتاپ، موبایل، ادمین). قیمت‌ها از چند منبع بیرونی با زنجیرهٔ fallback گرفته و در حافظه نگهداری می‌شوند. همهٔ پول‌ها با `BigInt` در واحد `1e-12` محاسبه می‌شوند.

---

## 1. Request lifecycle

The whole application is a single Express process (no microservices, no build step). The pipeline below is the effective order in `src/server.js`.

```mermaid
flowchart TD
  A[Client] --> B[Nginx: TLS, gzip, proxy_pass]
  B --> C[helmet: CSP, HSTS, COOP/CORP, referrer]
  C --> D[express.json / urlencoded]
  D --> E[cookie-parser]
  E --> F[express.static + /uploads guard]
  F --> G[CDN status wrapper: 400/419 -> 200, no-store on render]
  G --> H[CSRF seed cookie for anonymous visitors]
  H --> I{Secret admin path?}
  I -->|yes| J[rewrite to /admin + rewrite outbound links]
  I -->|/admin| K[bare 404 page]
  I -->|no| L[variant middleware: mobile vs desktop]
  J --> L
  L --> M[audit middleware]
  M --> N[locals: helpers, site settings, user, counts]
  N --> O[loadSession web: all s_sid cookie values]
  O --> P[csrfGuard: session csrf OR any s_csrf cookie OR admin session]
  P --> Q[Routers: otc, pages, auth, api, wallet, account, support, admin_*]
  Q --> R[404 handler]
  Q --> S[error handler: 500 page / JSON]
```

| Step | File | Why it matters |
| --- | --- | --- |
| Secret admin path | `server.js` | `/admin` is a plain 404 to the public; `ADMIN_PATH` is rewritten to `/admin` internally and every outbound link is rewritten back |
| Variant | `middleware/variant.js` | Decides mobile vs desktop once per request and redirects mobile devices to the `m.` host |
| Session | `middleware/auth.js` | Reads **every** cookie with the session name (duplicate cookies were the cause of an admin login loop) |
| CSRF | `middleware/auth.js` | Double submit: body token must match the session **or** any `s_csrf` cookie, and for admin POSTs also the admin session |
| CDN status wrapper | `server.js` | The CDN replaces 4xx bodies, so `400/419` keep their body and return `200` |

## 2. Layers

| Layer | Location | Responsibility |
| --- | --- | --- |
| Entry | `src/server.js`, `src/config.js` | Boot, middleware order, route mounting, health check |
| Routing | `src/routes/*.js` | HTTP verbs, validation, flash messages, rendering; no business rules |
| Services | `src/services/*.js` | Prices, instant trading, order book, wallet/ledger, payments, accounting, notifications, monitoring |
| Helpers | `src/lib/*.js` | `amount` (BigInt money), `security` (hash/TOTP), `view`, `permissions`, `rate-limit`, `upload`, `persian` |
| Middleware | `src/middleware/*.js` | Auth/session/CSRF, variant, locals, audit, admin counters |
| Views | `src/views/{pages,mobile,admin}` | EJS templates + partials; no SQL |
| Data | `db/schema*.sql` | Versioned migrations applied by `scripts/migrate.js` |

## 3. Money

```mermaid
flowchart LR
  A[Request amount string] --> B[A.parse]
  B -->|BigInt, 1e-12 units| C[Service: fee, spread, totals]
  C --> D[(numeric columns)]
  C --> E[A.fixed for templates]
  E --> F[helpers.fa: Persian digits]
```

`lib/amount.js` provides `parse`, `add`, `sub`, `mul`, `div`, `pct`, `fixed`, `fa`. Never use JavaScript floats for money; `numeric` columns are returned as strings and parsed with `A.parse`.

## 4. Dual view system (desktop + mobile app)

```mermaid
flowchart TD
  A[Request] --> B{Host = m.*?}
  B -->|yes| M[Mobile view]
  B -->|no| C{UA / Sec-CH-UA-Mobile?}
  C -->|mobile device| M2[302 to m. host, sets s_view=mobile]
  C -->|desktop| D{/admin path?}
  D -->|yes| X[Always desktop]
  D -->|no| K[Desktop view]
  M --> R[lib/view.js: mobile/<name>.ejs if exists else pages/<name>.ejs]
  K --> R
```

- `?view=mobile` on a desktop UA allows the switch (stored in the `s_view` cookie); `?view=desktop` on a phone is refused and returns to the mobile host.
- Five routes use the chooser: `pages`, `otc`, `auth`, `account`, `wallet`, `support`.
- The mobile layer is isolated: `mobile-app.css` only loads under `.view-mobile`, guarded by `npm run check:css`.

## 5. Price pipeline

```mermaid
flowchart LR
  T[Timer: PRICE_REFRESH_SECONDS] --> L[LBank /v2/ticker/24hr.do]
  L -->|fail| B[Binance ticker]
  B -->|fail| W[Wallex markets]
  W -->|fail| D[Tabdeal USDTIRT]
  D -->|fail| G[CoinGecko USD]
  L --> S[prices.state: usd map + usdtToman + source]
  B --> S
  W --> S
  D --> S
  G --> S
  S --> I[irt = usd * usdtToman]
  I --> M[(markets.last_price / assets.irt_price)]
  M --> V[Templates + /api responses]
```

Only assets flagged `lbank_listed` are expected in the catalogue; `npm run sync:lbank` refreshes that flag. A market whose asset disappears from LBank is disabled rather than deleted, so historic ledger rows stay valid.

## 6. Session model

| Aspect | Implementation |
| --- | --- |
| Storage | `sessions` table: `token_hash` (SHA-256), `kind` (`web` / `admin`), `csrf_token`, `ip`, `user_agent`, `expires_at`, `revoked` |
| Cookie | `s_sid` (web) and `s_admin` (admin), `httpOnly`, `SameSite=Lax`, `Secure` in production |
| TTL | `SESSION_TTL_DAYS` for users, `ADMIN_SESSION_TTL_DAYS` (default 1) for the panel |
| Duplicate cookies | `loadSession` iterates all values of the cookie name, accepts the first valid row, clears the duplicates and re-sets the good one |
| CSRF | `s_csrf` cookie + `_csrf` form field; admin POSTs may carry the admin session token instead |
| Revoke | Per-device revoke and “revoke all” from `/account/security` |

## 7. Error handling

- Routers throw; the error handler renders `pages/error` (HTML) or returns JSON under `/api`.
- 400/419 are re-mapped to 200 for HTML to bypass the CDN error page; the message is still visible in the body.
- Every rendered page sets `Cache-Control: no-store`; static assets are cached for 7 days.