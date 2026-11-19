'use strict';

const db = require('../db');
const A = require('../lib/amount');

/**
 * Simplified chart of accounts (double entry).
 * 1100 نقد و بانک | 1200 کیف پول رمزارز | 2100 بدهی به کاربران
 * 3100 سرمایه | 4100 درآمد کارمزد | 4200 سود/زیان معاملات | 5100 هزینه‌ها
 */
const ACCOUNTS = {
  '1100': 'نقد و حساب‌های بانکی',
  '1200': 'کیف پول رمزارز پلتفرم',
  '2100': 'بدهی به کاربران',
  '3100': 'سرمایه و اندوخته',
  '4100': 'درآمد کارمزد',
  '4200': 'سود/زیان معاملات',
  '5100': 'هزینه‌های عملیاتی'
};

async function post(client, { date = null, refType = null, refId = null, debit, credit, amount, currency = 'IRT', description = null, createdBy = null }) {
  if (!debit || !credit) throw new Error('حساب بدهکار و بستانکار لازم است');
  const value = A.parse(amount);
  if (value <= 0n) return null;
  return client.query(
    `INSERT INTO accounting_entries (entry_date, ref_type, ref_id, debit_account, credit_account, amount, currency, description, created_by)
     VALUES (COALESCE($1::date, CURRENT_DATE), $2, $3, $4, $5, $6::numeric, $7, $8, $9) RETURNING id`,
    [date, refType, refId, debit, credit, A.toDb(value), currency, description, createdBy]
  );
}

async function trialBalance(from = null, to = null) {
  const rows = await db.many(
    `SELECT account, SUM(debit) AS debit, SUM(credit) AS credit FROM (
       SELECT debit_account AS account, amount AS debit, 0 AS credit FROM accounting_entries
        WHERE ($1::date IS NULL OR entry_date >= $1::date) AND ($2::date IS NULL OR entry_date <= $2::date)
       UNION ALL
       SELECT credit_account AS account, 0 AS debit, amount AS credit FROM accounting_entries
        WHERE ($1::date IS NULL OR entry_date >= $1::date) AND ($2::date IS NULL OR entry_date <= $2::date)
     ) t GROUP BY account ORDER BY account`,
    [from, to]
  );
  return rows.map((r) => {
    const debit = A.parse(r.debit);
    const credit = A.parse(r.credit);
    return {
      code: r.account,
      name: ACCOUNTS[r.account] || r.account,
      debit,
      credit,
      balance: debit - credit
    };
  });
}

async function profitAndLoss(from, to) {
  const rows = await trialBalance(from, to);
  const income = rows.filter((r) => r.code.startsWith('41')).reduce((acc, r) => acc + (r.credit - r.debit), 0n);
  const expense = rows.filter((r) => r.code.startsWith('5')).reduce((acc, r) => acc + (r.debit - r.credit), 0n);
  return { income, expense, profit: income - expense };
}

async function recent(limit = 100) {
  return db.many(
    `SELECT e.*, u.phone FROM accounting_entries e LEFT JOIN users u ON u.id = e.created_by
     ORDER BY e.id DESC LIMIT $1`,
    [limit]
  );
}

/** automatic posts used by the platform flows */
async function onDepositConfirmed(client, { id, amount, asset }) {
  if (asset === 'IRT') {
    await post(client, { refType: 'deposit', refId: id, debit: '1100', credit: '2100', amount, currency: 'IRT', description: 'واریز ریالی تایید شده' });
  } else {
    await post(client, { refType: 'deposit', refId: id, debit: '1200', credit: '2100', amount, currency: asset, description: `واریز ${asset} تایید شده` });
  }
}

async function onWithdrawalPaid(client, { id, amount, asset }) {
  if (asset === 'IRT') {
    await post(client, { refType: 'withdrawal', refId: id, debit: '2100', credit: '1100', amount, currency: 'IRT', description: 'برداشت ریالی پرداخت شده' });
  } else {
    await post(client, { refType: 'withdrawal', refId: id, debit: '2100', credit: '1200', amount, currency: asset, description: `برداشت ${asset} انجام شده` });
  }
}

async function onFee(client, { id, amount, asset }) {
  await post(client, { refType: 'trade', refId: id, debit: '2100', credit: '4100', amount, currency: asset, description: 'کارمزد معامله' });
}

module.exports = { ACCOUNTS, post, trialBalance, profitAndLoss, recent, onDepositConfirmed, onWithdrawalPaid, onFee };