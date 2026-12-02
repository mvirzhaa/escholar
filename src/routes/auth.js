const router = require('express').Router();
const db = require('../db');
const h = require('../utils/helpers');
const { wrap, requireLogin, audit } = require('../middleware/core');

// percobaan login gagal per IP+username (sederhana, di memori)
const gagal = new Map();

router.get('/', (req, res) => {
  if (!req.user) return res.redirect('/login');
  res.redirect(req.user.role === 'mahasiswa' ? '/mhs' : '/dashboard');
});

router.get('/login', (req, res) => {
  if (req.user) return res.redirect('/');
  res.render('auth/login', { title: 'Masuk' });
});

router.post('/login', wrap(async (req, res) => {
  const username = h.str(req.body.username) || '';
  const key = `${req.ip}|${username}`;
  const g = gagal.get(key) || { n: 0, t: 0 };
  if (g.n >= 5 && Date.now() - g.t < 5 * 60 * 1000) {
    req.flash('danger', 'Terlalu banyak percobaan. Coba lagi dalam 5 menit.');
    return res.redirect('/login');
  }
  const u = await db.one('SELECT * FROM users WHERE lower(username) = lower($1) OR lower(email) = lower($1) ORDER BY (lower(email) = lower($1)) DESC LIMIT 1', [username]);
  if (!u || !u.aktif || !h.verifyPassword(req.body.password || '', u.password_hash)) {
    gagal.set(key, { n: g.n + 1, t: Date.now() });
    req.flash('danger', 'Username atau password salah.');
    return res.redirect('/login');
  }
  gagal.delete(key);
  const returnTo = req.session.returnTo;
  req.session.regenerate((err) => {
    if (err) { console.error(err); return res.redirect('/login'); }
    req.session.userId = u.id;
    db.query('UPDATE users SET last_login_at = now() WHERE id = $1', [u.id]).catch(() => {});
    req.user = u;
    audit(req, 'login', 'users', u.id);
    req.session.save(() => res.redirect(returnTo && returnTo.startsWith('/') ? returnTo : '/'));
  });
}));

router.post('/logout', (req, res) => {
  req.session.destroy(() => res.redirect('/login'));
});

router.get('/ganti-password', requireLogin, (req, res) => {
  res.render('auth/ganti-password', { title: 'Ganti password' });
});

router.post('/ganti-password', requireLogin, wrap(async (req, res) => {
  const { lama, baru, ulang } = req.body;
  const u = await db.one('SELECT password_hash FROM users WHERE id = $1', [req.user.id]);
  if (!h.verifyPassword(lama || '', u.password_hash)) throw h.fail('Password lama salah.');
  if (!baru || baru.length < 8) throw h.fail('Password baru minimal 8 karakter.');
  if (baru !== ulang) throw h.fail('Konfirmasi password tidak sama.');
  await db.query('UPDATE users SET password_hash = $1, wajib_ganti_password = false WHERE id = $2', [h.hashPassword(baru), req.user.id]);
  await audit(req, 'ganti_password', 'users', req.user.id);
  req.flash('success', 'Password berhasil diganti.');
  res.redirect('/');
}));

module.exports = router;
