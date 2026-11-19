# اپ موبایل · Mobile App

> 🇮🇷 **خلاصه:** نسخهٔ موبایل همان اپ Express است و روی ساب‌دامین `m.` سرو می‌شود. تشخیص دستگاه در `middleware/variant.js` انجام می‌شود (ساب‌دامین همیشه موبایل است؛ در دامنهٔ اصلی دستگاه موبایل به `m.` هدایت می‌شود؛ ادمین همیشه دسکتاپ). قالب‌ها در `views/mobile/` و استایل در `mobile-app.css` (فقط زیر `.view-mobile`) هستند. تم روشن/تاریک، انتخابگر رمزارز با لوگو، کارت‌های بانکی نامحدود و ناوبری پایین از ویژگی‌های آن است.

---

## Detection rules

| Input | Result |
| --- | --- |
| Host = `m.saraf.nightmind.ir` | always mobile (cannot be overridden by cookie/query) |
| Desktop UA + `m.` host | mobile |
| Phone UA on main host | `302` to `m.` and `s_view=mobile` cookie |
| Desktop UA + `?view=mobile` | mobile for this request (cookie set) |
| Phone UA + `?view=desktop` | refused, stays mobile (`s_view=mobile`) |
| `/admin*` | always desktop, never redirected |
| `/api`, `/uploads`, `/css`, `/js`, `/img`, payment callback, `*.png|svg|css|...` | skipped (no redirect) |

## Template inventory (`src/views/mobile`)

| Template | Page |
| --- | --- |
| `home` | Landing with hero, quick actions, market rows |
| `markets` | **Trading page + market list** (merged) |
| `_trader` | Partial: coin picker, price, balances, buy/sell forms |
| `exchange` | Legacy trade view (kept as fallback) |
| `wallet`, `deposit`, `withdraw` | Balance, deposit (gateway + card-to-card), withdrawal |
| `account`, `profile`, `kyc`, `security` | Dashboard, profile + invite, KYC stages, 2FA/sessions |
| `support`, `support_new`, `support_ticket` | Tickets (login required) |
| `notifications`, `guide`, `error` | Notifications, merged help page, error page |
| `login`, `login_totp`, `register`, `verify`, `forgot`, `reset` | Auth screens |
| `static`, `invite`, `fees`, `coins`, `announcements` | Kept for fallback only — routes now redirect to `/guide` or `/markets` |

`lib/view.js` prefers `mobile/<name>.ejs` and falls back to `pages/<name>.ejs` when a mobile template does not exist, so a missing file never breaks a page.

## Theme

- Sun/moon button in the sticky top bar (`#mTheme`), state in `localStorage['saraf-theme']` (`light` / `dark`).
- Light theme applies to hero, balance cards, tables, forms and nav through `html[data-theme=light]` overrides in `mobile-app.css`.
- The inline script in `partials/mheader.ejs` applies the saved theme before first paint (no flash).

## Navigation

| Area | Items |
| --- | --- |
| Top bar | brand, notifications bell (badge), theme toggle, logout icon, menu |
| Bottom nav (logged in) | خانه · بازارها · کیف پول · حساب |
| Bottom nav (guest) | خانه · بازارها · راهنما · ورود |
| Account | balance header with logout, quick tiles, big logout button at the bottom |

Notifications were intentionally removed from the bottom bar because the bell lives in the top bar.

## Trading screen

```mermaid
flowchart TD
  A[/markets] --> B[Trader card]
  B --> C[Coin picker button: logo + name + symbol]
  C --> D[Bottom sheet: search + list with logos/prices]
  D -->|select| E[/markets?symbol=GRAMIRT#trader]
  B --> F[Buy form: toman <-> quantity two-way]
  B --> G[Sell form: quantity + «همه» + toman proceeds]
  F --> H[POST /trade/:symbol/buy]
  G --> I[POST /trade/:symbol/sell]
  H --> E
  I --> E
```

- Native `<select>` was replaced by the sheet (a native list looked broken on iOS/Android).
- Minimum order is enforced twice: a red hint in the UI and `MIN` in `services/instant.js`.
- `/trade/:symbol` on mobile answers `301` to `/markets?symbol=...`; the desktop trading page is unchanged.

## Wallet

- History table has a fixed three-column layout (`table-layout: fixed`), no horizontal scrolling on small screens.
- Deposit tabs: online gateway and card-to-card (crypto tab removed; the API still accepts the `crypto` method for staff-side use).
- Withdraw: approved destination card, TOTP field when 2FA is enabled, withdrawable cap from sales income.
- Bank cards are unlimited: the server only rejects duplicates (same card or IBAN) and the profile shows a note about it.

## Styling rules

| Rule | Reason |
| --- | --- |
| Every selector lives under `.view-mobile` (or a descendant) | keeps the mobile layer isolated; enforced by `npm run check:css` |
| `env(safe-area-inset-*)` padding | iPhone notch / home indicator |
| No build step, no framework | served directly from `src/public` |
| Coin icons from `/img/coins/<symbol>.(svg|png|webp)` | missing icons fall back to a three-letter chip |
| Table headers stay sticky in long lists | better readability on scroll |

## Testing on the server

```bash
# mobile view of any page
curl -s -H 'Host: m.saraf.nightmind.ir' --resolve m.saraf.nightmind.ir:443:127.0.0.1 \
  -k -A 'iPhone' https://m.saraf.nightmind.ir/markets?symbol=GRAMIRT | head -c 400

# desktop view
curl -s -H 'Host: saraf.nightmind.ir' --resolve saraf.nightmind.ir:443:127.0.0.1 \
  -k -A 'Mozilla' https://saraf.nightmind.ir/markets | head -c 400
```

## Known limitations

- TLS for `m.saraf.nightmind.ir` depends on the CDN: the `m` record must point to the origin (`46.249.100.102`) or the subdomain must be added to the CDN with the origin certificate.
- No service worker / offline mode yet; the app is a responsive SSR site, not a PWA.
- Visual QA on real devices is still manual (no screenshot automation in the pipeline).