# API

> 🇮🇷 **خلاصه:** یک API عمومی JSON زیر `/api` برای بازارها، تیکر، دفتر سفارش، معاملات و کندل‌ها، به‌علاوه مسیرهای شخصی (`/api/me`, `/api/wallet`, `/api/orders`, `/api/notifications`) که با کوکی نشست احراز می‌شوند. ثبت/لغو سفارش از طریق API بسته شده و `410` برمی‌گرداند؛ معامله از خود سایت انجام می‌شود. کلید API وجود ندارد. پاسخ‌ها همیشه `{ ok: true, ... }` یا `{ ok: false, error }` هستند.

---

## Conventions

| Item | Value |
| --- | --- |
| Base URL | `https://saraf.nightmind.ir/api` |
| Auth (private routes) | Session cookie `s_sid` (no bearer tokens / no API keys) |
| Content type | `application/json; charset=utf-8` |
| Success envelope | `{ "ok": true, ...payload }` |
| Error envelope | `{ "ok": false, "error": "Persian message" }` |
| Caching | Dynamic HTML is `no-store`; API responses are computed per request |
| Rate limiting | Applied in the route layer for sensitive actions (deposits 8/10min, withdrawals 5/30min, login attempts) |

## Public endpoints

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/markets` | All enabled markets with price, change, fees |
| GET | `/api/ticker` | USDT/IRT rate, source, last update |
| GET | `/api/book/:symbol` | Order book (bids/asks) |
| GET | `/api/trades/:symbol` | Last trades |
| GET | `/api/candles/:symbol?interval=5m` | Candles (`1m`, `5m`, `15m`, `1h`, `4h`, `1d`) |
| GET | `/api/search?q=` | Coin/market search |
| GET | `/health` | Liveness + price state (outside `/api`) |

### `GET /api/markets`

```json
{
  "ok": true,
  "data": [
    {
      "symbol": "GRAMIRT",
      "base_symbol": "GRAM",
      "base_name": "گرام",
      "last_price": "4250000",
      "change_24h": 1.82,
      "taker_fee": "0.003",
      "maker_fee": "0.0025",
      "min_notional": "50000",
      "usd": "4.25"
    }
  ],
  "updatedAt": "2026-11-19T13:40:12.000Z"
}
```

Amounts are decimal strings (never floats) — parse them with a decimal library or `BigInt` × 1e-12.

### `GET /api/ticker`

```json
{ "ok": true, "usdt": "985000", "source": "lbank", "updatedAt": "2026-11-19T13:40:12.000Z" }
```

### `GET /api/book/USDTIRT`

```json
{ "ok": true, "symbol": "USDTIRT", "bids": [["984900", "120.5"]], "asks": [["985100", "80.2"]] }
```

### `GET /api/candles/BTCIRT?interval=5m`

```json
{ "ok": true, "interval": 300, "data": [{ "t": "2026-11-19T13:35:00Z", "o": "...", "h": "...", "l": "...", "c": "...", "v": "..." }] }
```

## Private endpoints (session required)

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/me` | Current user profile |
| GET | `/api/wallet` | Balances + IRT total |
| GET | `/api/orders` | Open orders of the user |
| GET | `/api/notifications` | Notifications + unread count |
| GET | `/api/notifications/unread` | Unread counter only |
| POST | `/api/orders` | **410 Gone** — order placement is disabled on the API |
| DELETE | `/api/orders/:id` | **410 Gone** |

Unauthenticated calls to private routes return `401 { "ok": false, "error": "login required" }`.

## Error codes

| HTTP | Meaning |
| --- | --- |
| 200 | Success (HTML pages may carry a validation message with 200 — see note) |
| 401 | Not authenticated |
| 404 | Unknown market / route |
| 410 | Feature removed (API order placement) |
| 419 | CSRF failure (returns 200 for HTML because the CDN rewrites 4xx bodies) |
| 500 | Unexpected error (message is generic in production) |

## curl examples

```bash
curl -s https://saraf.nightmind.ir/api/markets | head -c 400
curl -s https://saraf.nightmind.ir/api/book/BTCIRT
curl -s https://saraf.nightmind.ir/health

# private route with a session cookie
curl -s -b 's_sid=<token>; s_csrf=<csrf>' https://saraf.nightmind.ir/api/wallet
```

## Removed / not offered

- API keys (`/account/api-keys`) were removed: no key issuance, no bearer auth.
- Public documentation page `/api-docs` now redirects to `/guide`; this file is the reference.