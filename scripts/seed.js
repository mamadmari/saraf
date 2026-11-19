'use strict';

const db = require('../src/db');
const security = require('../src/lib/security');
const settings = require('../src/services/settings');

const ASSETS = [
  // symbol, fa, en, kind, decimals, sort, price_scale, min_qty, mm_depth, withdraw_fee, min_withdraw, networks
  ['IRT', 'تومان', 'Toman', 'fiat', 0, 0, 0, 0, 0, 0, 0, []],
  ['USDT', 'تتر', 'Tether', 'crypto', 2, 1, 0, 1, 5000, 5, 100000, [
    { network: 'TRC20', address: 'TXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX', memo: '', enabled: true }
  ]],
  ['BTC', 'بیت‌کوین', 'Bitcoin', 'crypto', 8, 2, 0, 0.0001, 0.05, 0.0002, 0.001, [
    { network: 'Bitcoin', address: 'bc1qxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx', memo: '', enabled: true }
  ]],
  ['ETH', 'اتریوم', 'Ethereum', 'crypto', 6, 3, 0, 0.001, 0.5, 0.002, 0.01, [
    { network: 'ERC20', address: '0x0000000000000000000000000000000000000000', memo: '', enabled: true }
  ]],
  ['TRX', 'ترون', 'TRON', 'crypto', 2, 4, 0, 10, 100000, 2, 100, [
    { network: 'TRC20', address: 'TXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX', memo: '', enabled: true }
  ]],
  ['TON', 'تون‌کوین', 'Toncoin', 'crypto', 3, 5, 0, 1, 2000, 0.2, 5, [
    { network: 'TON', address: 'UQxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx', memo: '', enabled: true }
  ]],
  ['DOGE', 'دوج‌کوین', 'Dogecoin', 'crypto', 2, 6, 0, 5, 50000, 5, 100, [
    { network: 'Dogecoin', address: 'DXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX', memo: '', enabled: true }
  ]],
  ['SOL', 'سولانا', 'Solana', 'crypto', 4, 7, 0, 0.01, 5, 0.02, 0.1, [
    { network: 'Solana', address: 'XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX', memo: '', enabled: true }
  ]],
  ['BNB', 'بایننس کوین', 'BNB', 'crypto', 4, 8, 0, 0.005, 2, 0.005, 0.02, [
    { network: 'BEP20', address: '0x0000000000000000000000000000000000000000', memo: '', enabled: true }
  ]],
  ['ADA', 'کاردانو', 'Cardano', 'crypto', 2, 9, 0, 10, 20000, 2, 20, [
    { network: 'Cardano', address: 'addr1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx', memo: '', enabled: true }
  ]],
  ['XRP', 'ریپل', 'XRP', 'crypto', 2, 10, 0, 5, 10000, 0.5, 10, [
    { network: 'XRP Ledger', address: 'rXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX', memo: '12345', enabled: true }
  ]],
  ['LTC', 'لایت‌کوین', 'Litecoin', 'crypto', 6, 11, 0, 0.02, 20, 0.02, 0.05, [
    { network: 'Litecoin', address: 'ltc1qxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx', memo: '', enabled: true }
  ]],
  ['SHIB', 'شیبا اینو', 'Shiba Inu', 'crypto', 0, 12, 2, 100000, 50000000, 50000, 200000, [
    { network: 'ERC20', address: '0x0000000000000000000000000000000000000000', memo: '', enabled: true }
  ]],
  ['DOT', 'پولکادات', 'Polkadot', 'crypto', 3, 13, 0, 0.5, 300, 0.2, 1, [
    { network: 'Polkadot', address: '1XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX', memo: '', enabled: true }
  ]],
  ['AVAX', 'آوالانچ', 'Avalanche', 'crypto', 4, 14, 0, 0.05, 60, 0.02, 0.1, [
    { network: 'AVAX C-Chain', address: '0x0000000000000000000000000000000000000000', memo: '', enabled: true }
  ]],
  ['LINK', 'چین‌لینک', 'Chainlink', 'crypto', 4, 15, 0, 0.1, 100, 0.1, 0.5, [
    { network: 'ERC20', address: '0x0000000000000000000000000000000000000000', memo: '', enabled: true }
  ]],
  ['MATIC', 'پالیگان', 'Polygon', 'crypto', 2, 16, 0, 5, 5000, 0.5, 5, [
    { network: 'Polygon', address: '0x0000000000000000000000000000000000000000', memo: '', enabled: true }
  ]],
  ['USDC', 'یو‌اس‌دی کوین', 'USD Coin', 'crypto', 2, 17, 0, 1, 2000, 2, 20, [
    { network: 'ERC20', address: '0x0000000000000000000000000000000000000000', memo: '', enabled: true }
  ]],
  ['BCH', 'بیت‌کوین کش', 'Bitcoin Cash', 'crypto', 5, 18, 0, 0.005, 5, 0.002, 0.01, [
    { network: 'BCH', address: 'bitcoincash:qxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx', memo: '', enabled: true }
  ]],
  ['XLM', 'استلار', 'Stellar', 'crypto', 2, 19, 0, 20, 10000, 0.5, 10, [
    { network: 'Stellar', address: 'GXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX', memo: '12345', enabled: true }
  ]],
  ['NEAR', 'نیر پروتکل', 'NEAR', 'crypto', 3, 20, 0, 1, 400, 0.05, 0.5, [
    { network: 'NEAR', address: 'xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx', memo: '', enabled: true }
  ]],
  ['ATOM', 'کازماس', 'Cosmos', 'crypto', 3, 21, 0, 0.5, 300, 0.02, 0.1, [
    { network: 'Cosmos', address: 'cosmos1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx', memo: '', enabled: true }
  ]],
  ['UNI', 'یونی‌سواپ', 'Uniswap', 'crypto', 3, 22, 0, 0.2, 200, 0.05, 0.2, [
    { network: 'ERC20', address: '0x0000000000000000000000000000000000000000', memo: '', enabled: true }
  ]],
  ['APT', 'اپتوس', 'Aptos', 'crypto', 3, 23, 0, 0.1, 200, 0.01, 0.1, [
    { network: 'Aptos', address: '0x0000000000000000000000000000000000000000000000000000000000000000', memo: '', enabled: true }
  ]],
  ['ARB', 'آربیتروم', 'Arbitrum', 'crypto', 2, 24, 0, 2, 2000, 0.2, 2, [
    { network: 'Arbitrum One', address: '0x0000000000000000000000000000000000000000', memo: '', enabled: true }
  ]]
];

const PAGES = [
  ['about', 'درباره صراف', 'صرافی صراف یک پلتفرم معاملات رمزارز است که با هدف ارائه خدمات ساده، امن و سریع برای کاربران ایرانی راه‌اندازی شده است.\n\nما با تکیه بر زیرساخت داخلی، پشتیبانی فارسی و امنیت چندلایه، امکان خرید و فروش بیش از ۲۰ رمزارز را فراهم می‌کنیم.'],
  ['terms', 'قوانین و مقررات', 'با ثبت‌نام در صراف، شما می‌پذیرید که:\n\n۱) اطلاعات هویتی صحیح ارائه کنید.\n۲) مسئولیت حفظ رمز عبور و کلیدهای امنیتی بر عهده شماست.\n۳) معاملات رمزارز ریسک قیمتی دارد و مسئولیت تصمیم‌های معاملاتی با شماست.\n۴) هرگونه تلاش برای پول‌شویی، معامله با حساب دیگران یا دور زدن محدودیت‌ها موجب مسدودسازی حساب می‌شود.\n۵) صراف حق تعلیق حساب در صورت فعالیت مشکوک را دارد.'],
  ['privacy', 'حریم خصوصی', 'اطلاعات هویتی شما فقط برای احراز هویت و رعایت الزامات قانونی استفاده می‌شود و در اختیار اشخاص ثالث قرار نمی‌گیرد مگر با حکم مرجع قضایی.\n\nاطلاعات ورود، آدرس IP و دستگاه‌های متصل برای حفظ امنیت حساب ذخیره می‌شود.'],
  ['faq', 'سوالات متداول', 'چگونه احراز هویت کنم؟\nاز بخش «احراز هویت» در حساب کاربری، اطلاعات و تصاویر لازم را بارگذاری کنید. بررسی معمولاً کمتر از ۲۴ ساعت طول می‌کشد.\n\nحداقل مبلغ معامله چقدر است؟\n۵۰٬۰۰۰ تومان.\n\nکارمزد معامله چقدر است؟\nکارمزد سفارش‌های بازار ۰.۳٪ و سفارش‌های محدود ۰.۲۵٪ است.\n\nبرداشت ریالی چقدر طول می‌کشد؟\nدرخواست‌ها در ساعات کاری حداکثر تا ۲۴ ساعت پرداخت می‌شوند.\n\nاگر رمزارز را به شبکه اشتباه واریز کنم چه می‌شود؟\nبازگرداندن دارایی به شبکه اشتباه ممکن نیست؛ پیش از واریز، شبکه را با دقت بررسی کنید.']
];

async function main() {
  // system account (holds platform liquidity and fees)
  const system = await db.one("SELECT id FROM users WHERE role = 'system' LIMIT 1");
  if (!system) {
    await db.query(
      `INSERT INTO users (full_name, role, status, level, kyc_status)
       VALUES ('حساب سیستمی صراف', 'system', 'active', 2, 'approved')`
    );
    console.log('[seed] system account created');
  }

  for (const row of ASSETS) {
    const [symbol, nameFa, nameEn, kind, decimals, sort, priceScale, minQty, mmDepth, wFee, minW, networks] = row;
    await db.query(
      `INSERT INTO assets (symbol, name_fa, name_en, kind, decimals, sort, price_source,
                           min_withdraw, withdraw_fee, networks)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::numeric,$9::numeric,$10::jsonb)
       ON CONFLICT (symbol) DO UPDATE SET name_fa = EXCLUDED.name_fa, name_en = EXCLUDED.name_en,
         decimals = EXCLUDED.decimals, sort = EXCLUDED.sort, price_source = EXCLUDED.price_source`,
      [symbol, nameFa, nameEn, kind, decimals, sort, symbol, minW, wFee, JSON.stringify(networks)]
    );
    if (symbol === 'IRT') continue;
    const base = await db.one('SELECT id FROM assets WHERE symbol = $1', [symbol]);
    const quote = await db.one("SELECT id FROM assets WHERE symbol = 'IRT'");
    await db.query(
      `INSERT INTO markets (symbol, base_asset_id, quote_asset_id, price_scale, qty_scale,
                            min_qty, min_notional, taker_fee, maker_fee, spread, mm_depth, sort)
       VALUES ($1,$2,$3,$4,$5,$6::numeric,$7::numeric,0.0030,0.0025,0.0040,$8::numeric,$9)
       ON CONFLICT (symbol) DO NOTHING`,
      [symbol + 'IRT', base.id, quote.id, priceScale, symbol === 'SHIB' ? 0 : 4,
        minQty, 50000, mmDepth, sort]
    );
  }
  console.log('[seed] assets & markets ready');

  for (const [key, value] of Object.entries(settings.DEFAULTS)) {
    await settings.set(key, value);
  }
  console.log('[seed] settings ready');

  for (const [slug, title, body] of PAGES) {
    await db.query(
      `INSERT INTO pages (slug, title, body) VALUES ($1,$2,$3) ON CONFLICT (slug) DO NOTHING`,
      [slug, title, body]
    );
  }

  await db.query(
    `INSERT INTO announcements (title, body, kind)
     SELECT 'به صرافی صراف خوش آمدید', 'خرید و فروش رمزارز با کارمزد رقابتی و پشتیبانی فارسی، هر ساعت از شبانه‌روز.', 'success'
     WHERE NOT EXISTS (SELECT 1 FROM announcements)`
  );

  const phone = process.env.ADMIN_PHONE || '09120000000';
  const password = process.env.ADMIN_PASSWORD || 'Admin@12345';
  const exists = await db.one('SELECT id FROM users WHERE phone = $1', [phone]);
  if (!exists) {
    const code = security.referralCode();
    await db.query(
      `INSERT INTO users (phone, email, password_hash, full_name, role, level, status, kyc_status, referral_code)
       VALUES ($1, $2, $3, 'مدیر ارشد', 'superadmin', 2, 'active', 'approved', $4)`,
      [phone, process.env.ADMIN_EMAIL || 'admin@saraf.local', security.hashPassword(password), code]
    );
    console.log(`[seed] admin created -> phone: ${phone} password: ${password}`);
  } else {
    console.log('[seed] admin already exists:', phone);
  }

  await db.pool.end();
  console.log('[seed] done');
}

main().catch((err) => {
  console.error('[seed] failed:', err);
  process.exit(1);
});