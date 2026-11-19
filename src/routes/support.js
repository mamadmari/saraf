'use strict';
const pickView = require('../lib/view');

const express = require('express');
const db = require('../db');
const auth = require('../middleware/auth');
const notify = require('../services/notify');
const telegram = require('../services/telegram');

const router = express.Router();

function needUser(req, res, next) {
  if (req.user) return next();
  return res.redirect('/login?next=' + encodeURIComponent(req.originalUrl || '/support'));
}

router.get('/', needUser, async (req, res, next) => {
  try {
    if (!req.user && !res.locals.isMobileView) return res.redirect('/login?next=/support');
    const rows = req.user ? await db.many(
      `SELECT t.*, (SELECT COUNT(*)::int FROM ticket_messages m WHERE m.ticket_id = t.id) AS messages
       FROM tickets t WHERE t.user_id = $1 ORDER BY t.updated_at DESC LIMIT 100`,
      [req.user.id]
    ) : [];
    res.render(pickView(res, 'support'), { title: 'پشتیبانی', rows, page: 'support', active: 'support' });
  } catch (err) { next(err); }
});

router.get('/new', needUser, (req, res) => {
  res.render(pickView(res, 'support_new'), { title: 'تیکت جدید', page: 'support', active: 'support', error: null });
});

router.post('/new', needUser, async (req, res, next) => {
  try {
    const subject = String(req.body.subject || '').trim();
    const category = String(req.body.category || 'other');
    const body = String(req.body.body || '').trim();
    if (subject.length < 4 || body.length < 10) {
      return res.status(400).render(pickView(res, 'support_new'), {
        title: 'تیکت جدید', page: 'support', active: 'support', error: 'موضوع و متن پیام را کامل‌تر بنویسید.'
      });
    }
    const ticket = await db.one(
      'INSERT INTO tickets (user_id, subject, category) VALUES ($1, $2, $3) RETURNING *',
      [req.user.id, subject, category]
    );
    await db.query('INSERT INTO ticket_messages (ticket_id, sender_id, body) VALUES ($1, $2, $3)', [ticket.id, req.user.id, body]);
    await notify.notifyStaff('تیکت جدید', `${subject} - ${req.user.phone}`, 'warning');
    await telegram.notify('new_ticket', `کاربر ${req.user.phone}\nموضوع: ${subject}`);
    res.redirect(`/support/${ticket.id}`);
  } catch (err) { next(err); }
});

router.get('/:id', needUser, async (req, res, next) => {
  try {
    const ticket = await db.one('SELECT * FROM tickets WHERE id = $1 AND user_id = $2', [Number(req.params.id), req.user.id]);
    if (!ticket) {
      return res.status(404).render(pickView(res, 'error'), { title: 'تیکت یافت نشد', message: 'این تیکت وجود ندارد.' });
    }
    const messages = await db.many('SELECT * FROM ticket_messages WHERE ticket_id = $1 ORDER BY id ASC', [ticket.id]);
    res.render(pickView(res, 'support_ticket'), { title: ticket.subject, ticket, messages, page: 'support', active: 'support' });
  } catch (err) { next(err); }
});

router.post('/:id/reply', needUser, async (req, res, next) => {
  try {
    const ticket = await db.one('SELECT * FROM tickets WHERE id = $1 AND user_id = $2', [Number(req.params.id), req.user.id]);
    if (!ticket) return res.status(404).end();
    const body = String(req.body.body || '').trim();
    if (body) {
      await db.query('INSERT INTO ticket_messages (ticket_id, sender_id, body) VALUES ($1, $2, $3)', [ticket.id, req.user.id, body]);
      await db.query("UPDATE tickets SET status = 'open', updated_at = NOW() WHERE id = $1", [ticket.id]);
    }
    res.redirect(`/support/${ticket.id}`);
  } catch (err) { next(err); }
});

module.exports = router;
