'use strict';

/**
 * Access catalog: every capability of the admin panel, grouped.
 * Each item is "key|label" (Persian label). ~215 keys.
 */
const RAW_GROUPS = [
  ['users', 'کاربران', [
    'view|مشاهده فهرست کاربران',
    'view_profile|مشاهده پروفایل کاربر',
    'edit|ویرایش اطلاعات کاربر',
    'create|ساخت کاربر',
    'block|مسدودسازی کاربر',
    'unblock|رفع مسدودی کاربر',
    'level|تغییر سطح کاربر',
    'group|تخصیص گروه کاربری',
    'reset_password|تعیین رمز عبور جدید',
    'reset_2fa|حذف تایید دو مرحله‌ای کاربر',
    'delete|حذف کاربر',
    'export|خروجی فهرست کاربران',
    'view_phone|دیدن کامل شماره موبایل',
    'view_financial|مشاهده دارایی و گردش مالی',
    'adjust_balance|تغییر موجودی کیف پول',
    'view_kyc_docs|مشاهده مدارک احراز هویت',
    'add_note|ثبت یادداشت داخلی',
    'delete_note|حذف یادداشت داخلی',
    'impersonate|ورود به حساب کاربر (پشتیبانی)',
    'view_sessions|مشاهده نشست‌ها و دستگاه‌ها',
    'revoke_sessions|خروج کاربر از همه دستگاه‌ها',
    'view_ip|مشاهده آی‌پی کاربر'
  ]],
  ['kyc', 'احراز هویت', [
    'view|مشاهده درخواست‌های احراز هویت',
    'review|بررسی احراز هویت',
    'approve1|تایید مرحله اول',
    'approve2|تایید مرحله دوم',
    'approve3|تایید مرحله سوم',
    'reject|رد احراز هویت',
    'request|درخواست مدارک جدید',
    'view_docs|مشاهده تصاویر مدارک',
    'export|خروجی احراز هویت',
    'levels_manage|مدیریت سطوح و شرایط احراز هویت'
  ]],
  ['deposits', 'شارژ کیف پول', [
    'view|مشاهده واریزها',
    'approve|تایید واریز',
    'reject|رد واریز',
    'note|ثبت یادداشت روی واریز',
    'view_receipt|مشاهده رسید پرداخت',
    'match_bank|تطبیق با صورت حساب بانکی',
    'export|خروجی واریزها',
    'gateway_manage|مدیریت درگاه‌های پرداخت',
    'manual_create|ثبت واریز دستی',
    'view_payer|مشاهده نام و کارت پرداخت‌کننده'
  ]],
  ['withdrawals', 'برداشت', [
    'view|مشاهده درخواست‌های برداشت',
    'approve1|تایید اپراتور اول',
    'reject1|رد اپراتور اول',
    'approve2|تایید اپراتور دوم',
    'reject2|رد اپراتور دوم',
    'pay|پرداخت از حساب بانکی',
    'reject_pay|رد در مرحله پرداخت',
    'view_bank|مشاهده اطلاعات بانکی کاربر',
    'edit|ویرایش اطلاعات برداشت',
    'export|خروجی برداشت‌ها',
    'view_compensation|مشاهده خسارت تاخیر',
    'request_compensation|درخواست خسارت تاخیر',
    'csv_export|خروجی CSV پرداخت‌ها',
    'whitelist_manage|مدیریت آدرس‌های مجاز برداشت'
  ]],
  ['finance', 'حسابداری', [
    'view|مشاهده بخش حسابداری',
    'dashboard|داشبورد حسابداری',
    'queue|صف برداشت‌ها',
    'payments|پرداخت‌های انجام‌شده',
    'payments_export|خروجی پرداخت‌ها',
    'bank_view|مشاهده صورت حساب بانکی',
    'bank_manage|مدیریت حساب‌های بانکی',
    'statement_import|ورود صورت حساب بانکی',
    'statement_match|تطبیق تراکنش بانکی',
    'entries_view|مشاهده اسناد حسابداری',
    'entries_create|ثبت سند حسابداری',
    'entries_delete|حذف سند حسابداری',
    'reconciliation|مغایرت‌گیری',
    'reports|گزارش‌های مالی',
    'cashflow|جریان نقدی',
    'settings|تنظیمات حسابداری'
  ]],
  ['desk', 'معاملات حضوری (OTC)', [
    'view|مشاهده سفارش‌های حضوری',
    'view_buy|مشاهده خرید از کاربر',
    'view_sell|مشاهده فروش به کاربر',
    'approve|تایید سفارش',
    'reject|رد سفارش',
    'deliver|ثبت تحویل و هش تراکنش',
    'note|ثبت یادداشت سفارش',
    'view_cost|دیدن بهای تمام‌شده',
    'view_fee|دیدن کارمزد و سود',
    'edit|ویرایش سفارش',
    'export|خروجی سفارش‌ها',
    'pricing_view|مشاهده قیمت‌گذاری',
    'pricing_edit|ویرایش قیمت‌گذاری',
    'platform_view|مشاهده پلتفرم و آی‌پی سفارش'
  ]],
  ['markets', 'بازار و رمزارزها', [
    'view|مشاهده بازارها',
    'create|ساخت بازار',
    'edit|ویرایش بازار',
    'toggle|فعال/غیرفعال کردن بازار',
    'orders_view|مشاهده سفارش‌های بازار',
    'orders_cancel|لغو سفارش کاربر',
    'assets_view|مشاهده رمزارزها',
    'assets_edit|ویرایش رمزارزها',
    'fees_edit|ویرایش کارمزدها',
    'price_override|دستکاری دستی قیمت'
  ]],
  ['tickets', 'پشتیبانی', [
    'view|مشاهده تیکت‌ها',
    'reply|پاسخ به تیکت',
    'assign|ارجاع تیکت',
    'close|بستن تیکت',
    'reopen|بازگشایی تیکت',
    'delete|حذف تیکت',
    'templates|مدیریت پاسخ‌های آماده',
    'export|خروجی تیکت‌ها'
  ]],
  ['crm', 'CRM مشتریان', [
    'view|مشاهده بخش CRM',
    'contacts_view|مشاهده مخاطبین',
    'user_view|مشاهده پرونده ۳۶۰ درجه',
    'note|ثبت یادداشت',
    'note_delete|حذف یادداشت',
    'tag|مدیریت برچسب‌ها',
    'task_view|مشاهده وظایف',
    'task_create|ساخت وظیفه',
    'task_edit|ویرایش وظیفه',
    'task_delete|حذف وظیفه',
    'call_log|ثبت نتیجه تماس',
    'sms_send|ارسال پیامک از CRM',
    'followup|مدیریت پیگیری‌ها',
    'owner_assign|تخصیص کارشناس',
    'lifecycle|تغییر وضعیت چرخه عمر',
    'score_edit|ویرایش امتیاز مشتری',
    'export|خروجی مخاطبین',
    'view_balance|مشاهده موجودی کاربر در CRM',
    'view_withdrawals|مشاهده تاریخچه برداشت در CRM',
    'view_tickets|مشاهده تیکت‌ها در CRM',
    'view_sessions|مشاهده نشست‌ها در CRM',
    'activity_view|مشاهده تایم‌لاین فعالیت'
  ]],
  ['campaigns', 'کمپین‌ها', [
    'view|مشاهده کمپین‌ها',
    'create|ساخت کمپین',
    'edit|ویرایش کمپین',
    'delete|حذف کمپین',
    'preview|پیش‌نمایش کمپین',
    'send|ارسال کمپین',
    'templates|مدیریت قالب پیام',
    'segments|مدیریت بخش‌بندی‌ها',
    'logs|مشاهده گزارش ارسال'
  ]],
  ['voucher', 'ووچر دلاری', [
    'view|مشاهده ووچرها',
    'generate|تولید و ورود کد ووچر',
    'assign|تخصیص ووچر به کاربر',
    'redeem|نقد کردن ووچر',
    'sell_approve|تایید فروش ووچر به ما',
    'revoke|باطل کردن ووچر',
    'export|خروجی ووچرها',
    'settings|تنظیمات و نرخ ووچر'
  ]],
  ['loyalty', 'باشگاه وفاداری', [
    'view|مشاهده باشگاه وفاداری',
    'settings|تنظیم پله‌ها و درصدها',
    'compute|محاسبه ماهانه',
    'approve|تایید و پرداخت پاداش',
    'vouchers_view|مشاهده ووچرها',
    'voucher_redeem|استفاده از ووچر',
    'export|خروجی باشگاه وفاداری',
    'adjust|اصلاح دستی موجودی باشگاه'
  ]],
  ['compensation', 'خسارت تاخیر پرداخت', [
    'view|مشاهده خسارت‌ها',
    'compute|محاسبه مجدد خسارت',
    'approve|تایید خسارت',
    'reject|رد خسارت',
    'settings|تنظیم درصدها و سقف‌ها',
    'export|خروجی خسارت‌ها'
  ]],
  ['documents', 'آرشیو مدارک', [
    'view|مشاهده آرشیو و گالری مدارک',
    'upload|بارگذاری فایل جدید',
    'rename|تغییر نام و دسته‌بندی فایل',
    'delete|حذف و بازگردانی فایل',
    'download|دانلود فایل',
    'companies|مدیریت پرونده شرکت‌ها',
    'export|خروجی فهرست مدارک'
  ]],
  ['vault', 'کنسول سازنده و خزانهٔ رمز', [
    'view|مشاهده کنسول سازنده',
    'fill|ثبت و به‌روزرسانی رمزها',
    'reveal|نمایش مقدار رمز (با 2FA)',
    'remove|حذف کلید از خزانه',
    'revoke|مدیریت چک‌لیست ابطال',
    'backup|ساخت و دانلود بکاپ کامل'
  ]],
  ['content', 'محتوا و صفحات', [
    'view|مشاهده صفحات',
    'edit|ویرایش صفحات',
    'publish|انتشار تغییرات',
    'delete|حذف صفحه',
    'media|مدیریت فایل‌ها و رسانه',
    'announcements|مدیریت اعلان‌های سایت'
  ]],
  ['groups', 'گروه‌های کاربری', [
    'view|مشاهده گروه‌ها',
    'create|ساخت گروه',
    'edit|ویرایش گروه',
    'delete|حذف گروه',
    'assign|تخصیص کاربر به گروه'
  ]],
  ['sms', 'پیامک', [
    'view|مشاهده بخش پیامک',
    'send|ارسال پیامک به کاربر',
    'send_group|ارسال پیامک به گروه',
    'send_segment|ارسال پیامک به بخش‌بندی',
    'templates|مدیریت قالب‌ها',
    'logs|مشاهده لاگ ارسال',
    'settings|تنظیمات سرویس پیامک',
    'export|خروجی لاگ پیامک'
  ]],
  ['telegram', 'اعلان تلگرام', [
    'view|مشاهده تنظیمات تلگرام',
    'settings|ویرایش توکن و مقصدها',
    'test|ارسال پیام تست',
    'logs|مشاهده لاگ اعلان‌ها',
    'admins_link|اتصال تلگرام مدیران',
    'events|مدیریت رویدادهای اعلان'
  ]],
  ['staff', 'مدیران و دسترسی‌ها', [
    'view|مشاهده فهرست مدیران',
    'create|ساخت مدیر',
    'edit|ویرایش مدیر',
    'delete|حذف مدیر',
    'permissions|تغییر دسترسی دیگران',
    'role_defaults|تعریف پیش‌فرض دسترسی نقش‌ها',
    'view_activity|مشاهده فعالیت مدیران',
    'reset_password|تعیین رمز مدیران',
    'telegram_link|ثبت آیدی تلگرام مدیران',
    'status|فعال/غیرفعال کردن مدیر',
    'roles_view|مشاهده نقش‌ها',
    'export|خروجی مدیران'
  ]],
  ['settings', 'تنظیمات', [
    'view|مشاهده تنظیمات',
    'general|تنظیمات عمومی سایت',
    'payment|تنظیمات پرداخت و بانک',
    'security|تنظیمات امنیتی',
    'limits|محدودیت‌ها و سقف‌ها',
    'maintenance|حالت تعمیرات',
    'api_keys|کلیدهای API',
    'fees|تنظیم کارمزدها',
    'notifications|تنظیم اعلان‌ها',
    'audit|تنظیمات لاگ'
  ]],
  ['audit', 'رخدادها و مانیتورینگ', [
    'view|مشاهده لاگ رخدادها',
    'export|خروجی لاگ',
    'filter|فیلتر پیشرفته لاگ',
    'delete|پاکسازی لاگ',
    'monitoring_view|مشاهده مانیتورینگ',
    'monitoring_alerts|مدیریت هشدارها'
  ]],
  ['reports', 'گزارش‌ها', [
    'view|مشاهده گزارش‌ها',
    'financial|گزارش مالی',
    'users|گزارش کاربران',
    'trades|گزارش معاملات',
    'markets|گزارش بازارها',
    'export|خروجی گزارش‌ها',
    'kpi|داشبورد شاخص‌ها',
    'custom|گزارش سفارشی'
  ]],
  ['notifications', 'اعلان‌ها', [
    'view_own|مشاهده اعلان‌های خود',
    'view_all|مشاهده اعلان‌های همه',
    'manage|مدیریت اعلان‌ها',
    'broadcast|ارسال اعلان همگانی',
    'settings|تنظیمات اعلان'
  ]]
];

const GROUPS = RAW_GROUPS.map(function (g) {
  return {
    key: g[0],
    label: g[1],
    items: g[2].map(function (raw) {
      var i = raw.indexOf('|');
      return { key: g[0] + '.' + raw.slice(0, i), label: raw.slice(i + 1) };
    })
  };
});

const PERMISSIONS = {};
GROUPS.forEach(function (g) { g.items.forEach(function (it) { PERMISSIONS[it.key] = it.label; }); });

module.exports = { GROUPS, PERMISSIONS, COUNT: Object.keys(PERMISSIONS).length };
