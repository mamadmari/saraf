'use strict';

/**
 * Access control for the admin panel (v2).
 * - ~215 granular keys grouped by area (lib/perm-catalog.js)
 * - role defaults stored in `role_permissions` (editable in the panel)
 * - per-admin overrides: users.permissions {key:true} and users.permissions_deny {key:true}
 * - legacy keys keep working so old routes/views need no change
 */
const db = require('../db');
const catalog = require('./perm-catalog');

const PERMISSIONS = catalog.PERMISSIONS;
const GROUPS = catalog.GROUPS;

const LEGACY = {
  view_full_phone: 'users.view_phone',
  adjust_wallet: 'users.adjust_balance',
  review_kyc: 'kyc.review',
  approve_deposits: 'deposits.approve',
  approve_withdrawals: 'withdrawals.approve1',
  manage_users: 'users.edit',
  manage_settings: 'settings.general',
  view_reports: 'reports.view',
  manage_roles: 'staff.permissions',
  manage_staff: 'staff.edit',
  manage_desk: 'desk.approve',
  deliver_desk: 'desk.deliver',
  inquiry_card: 'withdrawals.view_bank',
  send_sms: 'sms.send',
  view_sales_cost: 'desk.view_cost',
  finance_review2: 'withdrawals.approve2',
  finance_pay: 'withdrawals.pay',
  crm_view: 'crm.view',
  crm_manage: 'crm.note'
};

const LEGACY_REVERSE = {};
Object.keys(LEGACY).forEach(function (oldKey) { LEGACY_REVERSE[LEGACY[oldKey]] = oldKey; });

// legacy map keys stay visible so old templates/scripts do not break
Object.keys(LEGACY).forEach(function (oldKey) {
  if (!PERMISSIONS[oldKey]) PERMISSIONS[oldKey] = 'Ø¯Ø³ØªØ±Ø³ÛŒ Ù‚Ø¯ÛŒÙ…ÛŒ: ' + oldKey;
});

const ROLE_DEFAULTS = {
  superadmin: ['*'],
  admin: ['*'],
  finance: [
    'reports.view', 'reports.financial', 'reports.export',
    'deposits.view', 'deposits.approve', 'deposits.reject', 'deposits.view_receipt',
    'withdrawals.view', 'withdrawals.approve1', 'withdrawals.reject1', 'withdrawals.approve2',
    'withdrawals.reject2', 'withdrawals.pay', 'withdrawals.reject_pay', 'withdrawals.view_bank',
    'withdrawals.csv_export', 'withdrawals.export', 'withdrawals.view_compensation',
    'finance.view', 'finance.dashboard', 'finance.queue', 'finance.payments',
    'finance.payments_export', 'finance.bank_view', 'finance.bank_manage', 'finance.entries_view',
    'finance.reports', 'finance.cashflow', 'finance.reconciliation',
    'compensation.view', 'compensation.compute', 'compensation.approve',
    'users.view', 'users.view_profile', 'users.view_phone', 'users.view_financial', 'users.adjust_balance',
    'crm.view', 'crm.user_view', 'crm.view_balance', 'crm.view_withdrawals',
    'loyalty.view', 'loyalty.vouchers_view',
    'notifications.view_own'
  ],
  support: [
    'reports.view',
    'kyc.view', 'kyc.review', 'kyc.view_docs', 'kyc.approve1',
    'users.view', 'users.view_profile', 'users.add_note',
    'tickets.view', 'tickets.reply', 'tickets.close',
    'crm.view', 'crm.contacts_view', 'crm.user_view', 'crm.note', 'crm.tag', 'crm.task_view',
    'crm.task_create', 'crm.task_edit', 'crm.call_log', 'crm.sms_send', 'crm.followup',
    'crm.owner_assign', 'crm.lifecycle', 'crm.view_balance', 'crm.view_withdrawals',
    'crm.view_tickets', 'crm.activity_view',
    'campaigns.view', 'campaigns.preview', 'sms.view',
    'notifications.view_own'
  ]
};

// role -> Set(keys) loaded from role_permissions; falls back to ROLE_DEFAULTS
let roleCache = null;
let roleCacheAt = 0;

async function refreshRolePerms() {
  try {
    const rows = await db.many('SELECT role, permission FROM role_permissions').catch(function () { return []; });
    const map = {};
    rows.forEach(function (r) {
      if (!map[r.role]) map[r.role] = new Set();
      map[r.role].add(r.permission);
    });
    roleCache = map;
    roleCacheAt = Date.now();
  } catch (_) {
    roleCache = roleCache || {};
  }
  return roleCache;
}

async function rolePerms(role) {
  if (!roleCache || Date.now() - roleCacheAt > 30000) await refreshRolePerms();
  const fromDb = roleCache && roleCache[role];
  if (fromDb && fromDb.size) return fromDb;
  return new Set(ROLE_DEFAULTS[role] || []);
}

function rolePermsSync(role) {
  const fromDb = roleCache && roleCache[role];
  if (fromDb && fromDb.size) return fromDb;
  return new Set(ROLE_DEFAULTS[role] || []);
}

async function setRolePerms(role, keys) {
  const list = (keys || []).filter(function (k) { return Boolean(k); });
  await db.tx(async function (client) {
    await client.query('DELETE FROM role_permissions WHERE role = $1', [role]);
    for (const key of list) {
      await client.query(
        'INSERT INTO role_permissions (role, permission) VALUES ($1,$2) ON CONFLICT DO NOTHING',
        [role, key]
      );
    }
  });
  await refreshRolePerms();
}

function has(list, key) {
  if (!list) return false;
  if (typeof list.has === 'function') return list.has(key);
  if (Array.isArray(list)) return list.includes(key);
  return false;
}

function can(user, permission) {
  if (!user) return false;
  if (user.role === 'superadmin') return true;
  const key = LEGACY[permission] || permission;
  const legacyKey = LEGACY_REVERSE[key] || (LEGACY[permission] ? permission : null);
  const overrides = user.permissions || {};
  const deny = user.permissions_deny || {};

  if (deny[permission] === true || deny[key] === true || (legacyKey && deny[legacyKey] === true)) return false;
  if (overrides[permission] === true || overrides[key] === true || (legacyKey && overrides[legacyKey] === true)) return true;
  if (user.role === 'admin') return true;

  const list = rolePermsSync(user.role);
  if (has(list, '*') || has(list, key) || (legacyKey && has(list, legacyKey))) return true;

  // old rows may store the legacy key while the route asks for the new one (or vice versa)
  if (LEGACY[key] && has(list, LEGACY[key])) return true;
  return false;
}

function canAny(user, permissions) {
  return (permissions || []).some(function (p) { return can(user, p); });
}

/** Full effective access map for the staff editor. */
async function accessMap(user) {
  const out = {};
  const roleSet = await rolePerms(user.role);
  const overrides = user.permissions || {};
  const deny = user.permissions_deny || {};
  Object.keys(PERMISSIONS).forEach(function (key) {
    if (LEGACY[key]) return; // legacy aliases are not shown in the editor
    const legacy = LEGACY_REVERSE[key];
    if (deny[key] === true || (legacy && deny[legacy] === true)) { out[key] = 'deny'; return; }
    if (overrides[key] === true || (legacy && overrides[legacy] === true)) { out[key] = 'grant'; return; }
    if (user.role === 'superadmin' || user.role === 'admin' || has(roleSet, '*') || has(roleSet, key)) {
      out[key] = 'role'; return;
    }
    out[key] = 'none';
  });
  return out;
}

/** 09121234567 -> 0912***4567 (operators without permission see the masked form) */
function maskPhone(phone) {
  const value = String(phone || '');
  if (value.length < 8) return value ? '***' : 'â€”';
  return value.slice(0, 4) + '***' + value.slice(-4);
}

function visiblePhone(user, phone) {
  return can(user, 'users.view_phone') ? phone : maskPhone(phone);
}

/** Short badge for the user card in the admin panel. */
function userBadges(row) {
  const badges = [];
  if (row.status === 'frozen') badges.push({ text: 'Ù…Ø³Ø¯ÙˆØ¯', cls: 'danger' });
  if (row.group_name) {
    const name = String(row.group_name);
    let cls = 'info';
    if (/Ø·Ù„Ø§ÛŒÛŒ|gold/i.test(name)) cls = 'warning';
    else if (/Ù†Ù‚Ø±Ù‡|silver/i.test(name)) cls = 'info';
    else if (/Ø¨Ø±Ù†Ø²|bronze/i.test(name)) cls = 'warning';
    badges.push({ text: name, cls });
  }
  return badges;
}

module.exports = {
  PERMISSIONS, GROUPS, CATALOG_COUNT: catalog.COUNT, LEGACY, ROLE_DEFAULTS,
  can, canAny, maskPhone, visiblePhone, userBadges,
  rolePerms, rolePermsSync, refreshRolePerms, setRolePerms, accessMap
};
