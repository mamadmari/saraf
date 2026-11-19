'use strict';

const path = require('path');

require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const env = process.env;

function hostOf(url) {
  try { return new URL(String(url || '')).hostname; } catch (err) { return ''; }
}

function bool(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
}

module.exports = {
  env: env.NODE_ENV || 'development',
  isProd: (env.NODE_ENV || 'development') === 'production',
  port: Number(env.PORT || 3200),
  appName: env.APP_NAME || 'صرافی صراف',
  appUrl: env.APP_URL || 'http://localhost:3200',
  mainHost: env.MAIN_HOST || hostOf(env.APP_URL) || 'saraf.nightmind.ir',
  mobileHost: env.MOBILE_HOST || ('m.' + (env.MAIN_HOST || hostOf(env.APP_URL) || 'saraf.nightmind.ir')),
  cookieDomain: env.COOKIE_DOMAIN || (hostOf(env.APP_URL) && hostOf(env.APP_URL).split('.').length > 1 ? '.' + hostOf(env.APP_URL) : undefined),
  databaseUrl: env.DATABASE_URL || 'postgres://saraf_app:change_me@127.0.0.1:5432/saraf',
  redisUrl: env.REDIS_URL || '',
  sessionSecret: env.SESSION_SECRET || 'dev-secret-change-me',
  cookieSecure: bool(env.COOKIE_SECURE, true),
  sessionTtlDays: Number(env.SESSION_TTL_DAYS || 14),
  adminPath: '/' + String(env.ADMIN_PATH || 'ops-panel').replace(/^\/+/, '').replace(/\/+$/, ''),
  adminSessionTtlDays: Number(env.ADMIN_SESSION_TTL_DAYS || 1),
  enforceAdmin2fa: bool(env.ADMIN_2FA_ENFORCE, true),
  adminAllowIps: String(env.ADMIN_ALLOW_IPS || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean),
  otpTtlSeconds: Number(env.OTP_TTL_SECONDS || 120),
  otpDevMode: bool(env.OTP_DEV_MODE, true),
  otpProvider: env.OTP_PROVIDER || 'console',
  otpTemplate: Number(env.OTP_TEMPLATE || 2),
  otpBypass: bool(env.OTP_BYPASS, true),
  otpBypassCode: env.OTP_BYPASS_CODE || '000000',
  priceRefreshSeconds: Number(env.PRICE_REFRESH_SECONDS || 20),
  uploadMaxMb: Number(env.UPLOAD_MAX_MB || 5),
  sms: {
    provider: env.SMS_PROVIDER || '',
    apiKey: env.SMS_API_KEY || '',
    sender: env.SMS_SENDER || ''
  },
  apiIr: {
    token: env.API_IR_TOKEN || '',
    baseUrl: env.API_IR_BASE || 'https://s.api.ir'
  },
  payment: {
    provider: env.PAYMENT_PROVIDER || '',
    merchantId: env.PAYMENT_MERCHANT_ID || ''
  },
  smtp: {
    host: env.SMTP_HOST || '',
    port: Number(env.SMTP_PORT || 587),
    user: env.SMTP_USER || '',
    pass: env.SMTP_PASS || ''
  },
  paths: {
    root: path.join(__dirname, '..'),
    uploads: path.join(__dirname, 'public', 'uploads'),
    views: path.join(__dirname, 'views'),
    public: path.join(__dirname, 'public')
  }
};