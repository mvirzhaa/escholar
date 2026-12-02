const router = require('express').Router();
const db = require('../db');
const { wrap } = require('../middleware/core');

router.get('/', wrap(async (req, res) => {
  const rows = await db.query('SELECT * FROM notifikasi WHERE user_id = $1 ORDER BY created_at DESC LIMIT 100', [req.user.id]);
  await db.query('UPDATE notifikasi SET dibaca = true WHERE user_id = $1 AND NOT dibaca', [req.user.id]);
  res.render('notifikasi', { title: 'Notifikasi', rows });
}));

module.exports = router;
