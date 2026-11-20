'use strict';

/**
 * Access control for the admin panel.
 * superadmin/admin -> full access, other roles get an explicit (select) list.
 * Per-user overrides live in users.permissions (JSONB).
 */
const PERMISSIONS = {
  view_full_phone: 'دیدن کامل شماره موبایل کاربران',
  adjust_wallet: 'تغییر موجودی کیف پول',
  review_kyc: 'بررسی احراز هویت',
  approve_deposits: 'تایید واریزها',
  approve_withdrawals: 'تایید برداشت‌ها',
  manage_users: 'مدیریت کاربران (مسدودسازی، سطح، گروه)',
  manage_settings: 'تغییر تنظیمات سایت',
  view_reports: 'مشاهده گزارش‌ها و داشبورد',
  manage_roles: 'تغییر نقش و دسترسی دیگران',
  manage_staff: 'ساخت و ویرایش مدیران',
  manage_desk: 'تایید/رد سفارش‌های خرید و فروش',
  deliver_desk: 'ثبت تحویل و هش تراکنش سفارش‌ها',
  inquiry_card: 'استعلام کارت و شبا',
  send_sms: 'ارسال پیامک به کاربران',
  view_sales_cost: 'دیدن بهای تمام‌شده و کارمزد سفارش‌ها',
  finance_review2: 'تایید دوم برداشت‌ها (اپراتور دوم)',
  finance_pay: 'پرداخت برداشت‌ها از حساب بانکی',
  crm_view: 'مشاهده پرونده مشتریان (CRM)',
  crm_manage: 'مدیریت CRM: یادداشت، وظیفه و برچسب'
};

const ROLE_PERMISSIONS = {
  superadmin: ['*'],
  admin: ['*'],
  finance: ['view_reports', 'approve_deposits', 'approve_withdrawals', 'view_full_phone', 'adjust_wallet', 'inquiry_card', 'view_sales_cost', 'finance_review2', 'finance_pay', 'crm_view'],
  support: ['view_reports', 'review_kyc', 'inquiry_card', 'crm_view', 'crm_manage']
};

function can(user, permission) {
  if (!user) return false;
  if (user.role === 'superadmin' || user.role === 'admin') return true;
  if (user.permissions && typeof user.permissions === 'object' && user.permissions[permission] === true) return true;
  const list = ROLE_PERMISSIONS[user.role] || [];
  return list.includes('*') || list.includes(permission);
}

function canAny(user, permissions) {
  return permissions.some((p) => can(user, p));
}

/** 09121234567 -> 0912***4567 (operators without permission see the masked form) */
function maskPhone(phone) {
  const value = String(phone || '');
  if (value.length < 8) return value ? '***' : '—';
  return value.slice(0, 4) + '***' + value.slice(-4);
}

function visiblePhone(user, phone) {
  return can(user, 'view_full_phone') ? phone : maskPhone(phone);
}

/** Short badge for the user card in the admin panel. */
function userBadges(row) {
  const badges = [];
  if (row.status === 'frozen') badges.push({ text: 'مسدود', cls: 'danger' });
  if (row.group_name) {
    const name = String(row.group_name);
    let cls = 'info';
    if (/طلایی|gold/i.test(name)) cls = 'warning';
    else if (/نقره|silver/i.test(name)) cls = 'info';
    else if (/برنز|bronze/i.test(name)) cls = 'warning';
    badges.push({ text: name, cls });
  }
  return badges;
}

module.exports = { PERMISSIONS, ROLE_PERMISSIONS, can, canAny, maskPhone, visiblePhone, userBadges };