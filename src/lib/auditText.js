'use strict';

/* برچسب‌های فارسی گزارش فعالیت‌ها و لینک‌های امنِ مقصد */

const ACTION_FA = {
  admin_login: 'ورود به پنل مدیریت',
  admin_logout: 'خروج از پنل مدیریت',
  register: 'ثبت‌نام کاربر',
  user_register: 'ثبت‌نام کاربر',
  user_view: 'مشاهده پرونده کاربر',
  user_view_edit: 'باز کردن فرم ویرایش کاربر',
  user_edit: 'ویرایش اطلاعات کاربر',
  user_status: 'تغییر وضعیت کاربر',
  user_role: 'تغییر نقش کاربر',
  user_level: 'تغییر سطح کاربر',
  user_password: 'تغییر رمز عبور کاربر',
  user_delete: 'حذف کاربر',
  user_note: 'ثبت یادداشت برای کاربر',
  user_note_delete: 'حذف یادداشت کاربر',
  user_doc_upload: 'بارگذاری مدرک احراز هویت',
  user_doc_delete: 'حذف مدرک احراز هویت',
  user_group: 'تغییر گروه کاربر',
  user_access: 'تغییر دسترسی‌های کاربر',
  reset_2fa: 'بازنشانی ورود دومرحله‌ای',
  balance_credit: 'افزایش موجودی کیف پول',
  balance_debit: 'کاهش موجودی کیف پول',
  balance_credit_withdrawable: 'افزایش موجودی (قابل برداشت)',
  balance_debit_withdrawable: 'کسر از موجودی قابل برداشت',
  ledger_repair: 'اصلاح دفتر حساب',
  kyc_approve: 'تایید احراز هویت',
  kyc_reject: 'رد احراز هویت',
  kyc_pending: 'بازگرداندن احراز هویت به بررسی',
  kyc_stage_approve: 'تایید مرحله احراز هویت',
  kyc_stage_reject: 'رد مرحله احراز هویت',
  kyc_stage_pending: 'بازگرداندن مرحله احراز هویت به بررسی',
  kyc_doc_approve: 'تایید مدرک احراز هویت',
  kyc_doc_reject: 'رد مدرک احراز هویت',
  deposit_approve: 'تایید واریز',
  deposit_reject: 'رد واریز',
  withdrawal_approve: 'تایید برداشت',
  withdrawal_reject: 'رد برداشت',
  withdrawal_paid: 'ثبت پرداخت برداشت',
  withdrawal_complete: 'تکمیل برداشت',
  desk_view: 'مشاهده معامله میزی',
  desk_create: 'ثبت معامله میزی',
  desk_confirm: 'تایید معامله میزی',
  desk_reject: 'رد معامله میزی',
  desk_complete: 'تکمیل معامله میزی',
  desk_cancel: 'لغو معامله میزی',
  ticket_view: 'مشاهده تیکت',
  ticket_reply: 'پاسخ به تیکت',
  ticket_close: 'بستن تیکت',
  ticket_delete: 'حذف تیکت',
  order_cancel: 'لغو سفارش',
  wallet_view: 'مشاهده کیف پول کاربر',
  market_update: 'ویرایش بازار',
  asset_update: 'ویرایش دارایی',
  settings_update: 'ذخیره تنظیمات',
  announcement_create: 'ثبت اطلاعیه',
  announcement_toggle: 'تغییر وضعیت اطلاعیه',
  page_save: 'ذخیره صفحه',
  inquiry_card: 'استعلام کارت بانکی',
  sms_send: 'ارسال پیامک',
  staff_create: 'ساخت مدیر جدید',
  staff_update: 'ویرایش مدیر',
  group_create: 'ساخت گروه کاربری',
  group_delete: 'حذف گروه کاربری',
  gateway_create: 'ساخت درگاه پرداخت',
  gateway_update: 'ویرایش درگاه پرداخت',
  gateway_toggle: 'فعال یا غیرفعال کردن درگاه پرداخت',
  gateway_delete: 'حذف درگاه پرداخت',
  gateway_test: 'آزمایش درگاه پرداخت',
  pricing_refresh: 'به‌روزرسانی قیمت‌ها',
  pricing_update: 'ویرایش منبع قیمت',
  accounting_entry: 'ثبت سند حسابداری',
  bank_account_create: 'افزودن حساب بانکی',
  telegram_settings: 'ذخیره تنظیمات تلگرام'
};

const PREFIX_FA = [
  ['balance_', 'تغییر موجودی کیف پول'],
  ['kyc_stage_', 'بررسی مرحله احراز هویت'],
  ['kyc_doc_', 'بررسی مدرک احراز هویت'],
  ['kyc_', 'بررسی احراز هویت'],
  ['deposit_', 'بررسی واریز'],
  ['withdrawal_', 'بررسی برداشت'],
  ['desk_', 'معامله میزی'],
  ['ticket_', 'تیکت'],
  ['user_', 'مدیریت کاربر'],
  ['staff_', 'مدیریت مدیران'],
  ['gateway_', 'مدیریت درگاه پرداخت'],
  ['group_', 'مدیریت گروه کاربری']
];

function actionFa(action) {
  const key = String(action || '').trim();
  if (!key) return '—';
  if (ACTION_FA[key]) return ACTION_FA[key];
  for (const pair of PREFIX_FA) {
    if (key.indexOf(pair[0]) === 0) return pair[1];
  }
  return 'عملیات مدیریتی';
}
const TARGET_FA = {
  user: 'کاربر',
  ticket: 'تیکت',
  desk: 'معامله میزی',
  deposit: 'واریز',
  withdrawal: 'برداشت',
  order: 'سفارش',
  kyc: 'احراز هویت',
  kyc_doc: 'مدرک احراز هویت',
  asset: 'دارایی',
  market: 'بازار',
  settings: 'تنظیمات',
  page: 'صفحه',
  gateway: 'درگاه پرداخت',
  group: 'گروه کاربری',
  accounting: 'حسابداری',
  pricing: 'قیمت‌گذاری',
  bank: 'حساب بانکی',
  card: 'استعلام کارت',
  sms: 'پیامک',
  announcement: 'اطلاعیه',
  staff: 'مدیر'
};

function metaObject(meta) {
  if (!meta) return {};
  if (typeof meta === 'object') return meta;
  try { return JSON.parse(meta); } catch (err) { return {}; }
}

const META_FA = {
  amount: 'مبلغ', asset: 'دارایی', note: 'یادداشت', status: 'وضعیت', role: 'نقش',
  level: 'سطح', reason: 'دلیل', title: 'عنوان', name: 'نام', phone: 'موبایل',
  sent: 'تعداد ارسال', total: 'تعداد کل', txid: 'هش تراکنش', ok: 'نتیجه', stage: 'مرحله',
  kind: 'نوع', file: 'فایل', user: 'کاربر', groupId: 'گروه', telegramId: 'آیدی تلگرام',
  our_cost: 'بهای تمام‌شده', our_fee: 'کارمزد ما', source: 'منبع', manual: 'قیمت دستی',
  decision: 'تصمیم', tab: 'بخش', last4: '4 رقم آخر کارت', ledger_id: 'ردیف دفتر'
};

const VALUE_FA = {
  'tab:info': 'اطلاعات', 'tab:edit': 'ویرایش', 'tab:balance': 'موجودی', 'tab:kyc': 'احراز هویت',
  'tab:docs': 'مدارک', 'tab:notes': 'یادداشت', 'tab:orders': 'سفارش‌ها', 'tab:security': 'امنیت',
  'stage:identity': 'هویت', 'stage:document': 'مدرک', 'stage:selfie': 'سلفی'
};

function fmtValue(value) {
  const s = String(value);
  if (/^-?\d+(\.\d+)?$/.test(s)) {
    const n = Number(s);
    if (Number.isFinite(n)) return n.toLocaleString('en-US', { maximumFractionDigits: 6 });
  }
  return s;
}

function metaFa(meta) {
  const obj = metaObject(meta);
  const out = [];
  for (const key of Object.keys(obj)) {
    const label = META_FA[key];
    if (!label) continue;
    let value = obj[key];
    if (value == null || value === '') continue;
    if (typeof value === 'boolean') value = value ? 'بله' : 'خیر';
    else value = VALUE_FA[key + ':' + value] || fmtValue(value);
    out.push(label + ': ' + String(value).slice(0, 80));
  }
  return out;
}

function targetLink(type, id, meta) {
  const m = metaObject(meta);
  const num = Number(id) || 0;
  switch (String(type || '')) {
    case 'user': return num ? '/admin/users/' + num : '/admin/users';
    case 'staff': return '/admin/staff';
    case 'ticket': return num ? '/admin/tickets/' + num : '/admin/tickets';
    case 'desk': return num ? '/admin/desk/' + num : '/admin/desk';
    case 'deposit': return '/admin/deposits';
    case 'withdrawal': return '/admin/withdrawals';
    case 'order': return '/admin/orders';
    case 'kyc':
    case 'kyc_doc': return m.user ? '/admin/users/' + m.user + '?tab=kyc' : '/admin/kyc';
    case 'asset': return '/admin/assets';
    case 'market': return '/admin/assets';
    case 'settings': return '/admin/settings';
    case 'page': return '/admin/content';
    case 'announcement': return '/admin/content';
    case 'gateway': return '/admin/gateways';
    case 'group': return '/admin/groups';
    case 'accounting': return '/admin/accounting';
    case 'bank': return '/admin/accounting';
    case 'pricing': return '/admin/pricing';
    case 'card': return '/admin/inquiry';
    case 'sms': return '/admin/sms';
    default: return null;
  }
}

function targetFa(type, id) {
  const label = TARGET_FA[String(type || '')];
  if (!label) return '—';
  return id ? label + ' #' + id : label;
}

function actorLink(id, role) {
  const num = Number(id) || 0;
  if (!num) return null;
  if (role && role !== 'user') return '/admin/staff#row-staff-' + num;
  return '/admin/users/' + num;
}
const RULES = [
  [/^\/admin\/users\/(\d+)\/balance$/, function (m) { return 'تغییر موجودی کاربر #' + m[1]; }, function (m) { return '/admin/wallet?user=' + m[1]; }],
  [/^\/admin\/users\/(\d+)\/edit$/, function (m) { return 'ویرایش اطلاعات کاربر #' + m[1]; }, function (m) { return '/admin/users/' + m[1] + '?tab=edit'; }],
  [/^\/admin\/users\/(\d+)\/documents(\/.*)?$/, function (m) { return 'مدارک احراز هویت کاربر #' + m[1]; }, function (m) { return '/admin/users/' + m[1] + '?tab=kyc'; }],
  [/^\/admin\/users\/(\d+)\/(status|role|level|group|access|delete|password|reset-2fa)$/, function (m) { return 'مدیریت حساب کاربر #' + m[1]; }, function (m) { return '/admin/users/' + m[1]; }],
  [/^\/admin\/users\/(\d+)\/notes(\/.*)?$/, function (m) { return 'یادداشت کاربر #' + m[1]; }, function (m) { return '/admin/users/' + m[1] + '?tab=notes'; }],
  [/^\/admin\/users\/(\d+)$/, function (m) { return 'مشاهده پرونده کاربر #' + m[1]; }, function (m) { return '/admin/users/' + m[1]; }],
  [/^\/admin\/users$/, function () { return 'فهرست کاربران'; }, null],
  [/^\/admin\/wallet$/, function () { return 'کیف پول کاربران'; }, null],
  [/^\/admin\/desk\/(\d+)(\/.*)?$/, function (m) { return 'معامله میزی #' + m[1]; }, function (m) { return '/admin/desk/' + m[1]; }],
  [/^\/admin\/desk$/, function () { return 'فهرست معاملات میزی'; }, null],
  [/^\/admin\/tickets\/(\d+)(\/.*)?$/, function (m) { return 'تیکت #' + m[1]; }, function (m) { return '/admin/tickets/' + m[1]; }],
  [/^\/admin\/tickets$/, function () { return 'فهرست تیکت‌ها'; }, null],
  [/^\/admin\/kyc$/, function () { return 'احراز هویت‌ها'; }, null],
  [/^\/admin\/deposits$/, function () { return 'واریزها'; }, null],
  [/^\/admin\/withdrawals$/, function () { return 'برداشت‌ها'; }, null],
  [/^\/admin\/orders$/, function () { return 'سفارش‌ها'; }, null],
  [/^\/admin\/markets$/, function () { return 'بازارها'; }, null],
  [/^\/admin\/assets$/, function () { return 'دارایی‌ها'; }, null],
  [/^\/admin\/gateways$/, function () { return 'درگاه‌های پرداخت'; }, null],
  [/^\/admin\/groups$/, function () { return 'گروه‌های کاربری'; }, null],
  [/^\/admin\/pricing$/, function () { return 'قیمت‌گذاری'; }, null],
  [/^\/admin\/accounting$/, function () { return 'حسابداری'; }, null],
  [/^\/admin\/telegram$/, function () { return 'تنظیمات تلگرام'; }, null],
  [/^\/admin\/monitoring$/, function () { return 'پایش سیستم'; }, null],
  [/^\/admin\/settings$/, function () { return 'تنظیمات سایت'; }, null],
  [/^\/admin\/content$/, function () { return 'محتوا و اطلاعیه‌ها'; }, null],
  [/^\/admin\/audit$/, function () { return 'گزارش فعالیت‌ها'; }, null],
  [/^\/admin\/activity$/, function () { return 'رهگیری فعالیت مدیران'; }, null],
  [/^\/admin\/inquiry$/, function () { return 'استعلام کارت'; }, null],
  [/^\/admin\/sms$/, function () { return 'ارسال پیامک'; }, null],
  [/^\/admin\/staff$/, function () { return 'مدیران و دسترسی‌ها'; }, null],
  [/^\/admin\/login$/, function () { return 'ورود به پنل مدیریت'; }, null],
  [/^\/admin\/logout$/, function () { return 'خروج از پنل مدیریت'; }, null],
  [/^\/admin\/?$/, function () { return 'داشبورد مدیریت'; }, null],
  [/^\/admin\//, function () { return 'صفحه مدیریت'; }, null],
  [/^\/wallet\/deposit$/, function () { return 'واریز تومان'; }, null],
  [/^\/wallet\/withdraw$/, function () { return 'برداشت تومان'; }, null],
  [/^\/wallet\/transactions$/, function () { return 'تراکنش‌های کیف پول'; }, null],
  [/^\/wallet$/, function () { return 'کیف پول کاربر'; }, null],
  [/^\/account\/orders$/, function () { return 'سفارش‌های کاربر'; }, null],
  [/^\/account\/kyc$/, function () { return 'احراز هویت کاربر'; }, null],
  [/^\/account$/, function () { return 'حساب کاربری'; }, null],
  [/^\/trade\/([A-Za-z0-9]+)/, function (m) { return 'صفحه معامله ' + m[1]; }, null],
  [/^\/tickets\/(\d+)(\/.*)?$/, function (m) { return 'تیکت #' + m[1]; }, null],
  [/^\/tickets$/, function () { return 'تیکت‌های پشتیبانی'; }, null],
  [/^\/coins$/, function () { return 'فهرست رمزارزها'; }, null],
  [/^\/markets$/, function () { return 'بازارها'; }, null],
  [/^\/fees$/, function () { return 'کارمزدها'; }, null],
  [/^\/login$/, function () { return 'ورود به سایت'; }, null],
  [/^\/register$/, function () { return 'ثبت‌نام'; }, null],
  [/^\/logout$/, function () { return 'خروج از سایت'; }, null],
  [/^\/$/, function () { return 'صفحه اصلی سایت'; }, null]
];

function describeRequest(path, method) {
  const p = String(path || '').split('?')[0];
  const verb = String(method || 'GET').toUpperCase();
  for (const rule of RULES) {
    const m = rule[0].exec(p);
    if (!m) continue;
    return { text: rule[1](m), link: rule[2] ? rule[2](m) : (verb === 'GET' ? (/(logout|login)/.test(p) ? null : p) : null) };
  }
  return { text: verb === 'GET' ? 'بازدید صفحه' : 'ارسال فرم', link: verb === 'GET' ? p : null };
}

module.exports = { actionFa, metaFa, metaObject, targetFa, targetLink, actorLink, describeRequest };