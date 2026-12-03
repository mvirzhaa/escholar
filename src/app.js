const path = require('path');
const fs = require('fs');
const express = require('express');
const session = require('express-session');
const PgSession = require('connect-pg-simple')(session);
const config = require('./config');
const { pool } = require('./db');
const core = require('./middleware/core');

const app = express();
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
if (config.isProd) app.set('trust proxy', 1);
app.disable('x-powered-by');

if (config.basePath) {
  const bp = config.basePath;
  const prefixHtml = (html) => html.replace(
    /\b(href|action|src)=("|')(\/[^"']*)\2/g,
    (m, attr, q, val) => (val.startsWith('//') || val === bp || val.startsWith(`${bp}/`) ? m : `${attr}=${q}${bp}${val}${q}`),
  );
  app.use((req, res, next) => {
    const origRedirect = res.redirect.bind(res);
    res.redirect = (...args) => {
      const idx = typeof args[0] === 'number' ? 1 : 0;
      const target = args[idx];
      if (typeof target === 'string' && target.startsWith('/') && !target.startsWith('//') && target !== bp && !target.startsWith(`${bp}/`)) {
        args[idx] = `${bp}${target}`;
      }
      return origRedirect(...args);
    };
    const origRender = res.render.bind(res);
    res.render = (view, locals, cb) => {
      if (typeof locals === 'function') { cb = locals; locals = undefined; }
      if (cb) return origRender(view, locals, (err, html) => cb(err, html ? prefixHtml(html) : html));
      origRender(view, locals, (err, html) => {
        if (err) return next(err);
        res.send(prefixHtml(html));
      });
    };
    next();
  });
}

app.use(express.urlencoded({ extended: true, limit: '2mb' }));
app.use(express.json({ limit: '1mb' }));
app.use('/static', express.static(path.join(__dirname, '..', 'public'), { maxAge: config.isProd ? '7d' : 0 }));

app.use(session({
  store: new PgSession({ pool, tableName: 'session' }),
  secret: config.sessionSecret,
  resave: false,
  saveUninitialized: false,
  name: 'escholar.sid',
  cookie: { httpOnly: true, sameSite: 'lax', secure: config.isProd, path: config.basePath || '/', maxAge: 8 * 60 * 60 * 1000 },
}));

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'same-origin');
  next();
});
app.use(core.locals);
app.use(core.loadUser);
app.use(core.csrfCheck);

// ------------------------------------------------------------------ Rute
app.use('/', require('./routes/auth'));
app.use('/dashboard', core.requireLogin, require('./routes/dashboard'));
app.use('/master', core.requireRole('admin'), require('./routes/master'));
app.use('/mahasiswa', core.requireRole('admin', 'operator', 'pimpinan', 'wadek3', 'pembina'), require('./routes/mahasiswa'));
app.use('/penerimaan', core.requireRole('admin', 'operator', 'pimpinan'), require('./routes/penerimaan'));
app.use('/rekomendasi', core.requireRole('wadek3', 'admin', 'operator'), require('./routes/rekomendasi'));
app.use('/penerima', core.requireRole('admin', 'operator', 'pimpinan', 'wadek3'), require('./routes/penerima'));
app.use('/verifikasi', core.requireRole('admin', 'operator'), require('./routes/verifikasi'));
app.use('/pencairan', core.requireRole('admin', 'operator', 'pimpinan'), require('./routes/pencairan'));
app.use('/pembinaan', core.requireRole('admin', 'operator', 'pembina', 'pimpinan'), require('./routes/pembinaan'));
app.use('/presensi', core.requireRole('mahasiswa'), require('./routes/presensi'));
app.use('/monitoring', core.requireRole('admin', 'operator', 'pimpinan', 'wadek3'), require('./routes/pemberhentian').monitoring);
app.use('/pemberhentian', core.requireRole('admin', 'operator', 'pimpinan', 'wadek3'), require('./routes/pemberhentian').router);
app.use('/laporan', core.requireRole('admin', 'operator', 'pimpinan', 'wadek3'), require('./routes/laporan'));
app.use('/dtsen', core.requireRole('admin', 'operator', 'pimpinan'), require('./routes/dtsen'));
app.use('/impor', core.requireRole('admin', 'operator'), require('./routes/impor'));
app.use('/mhs', core.requireRole('mahasiswa'), require('./routes/mhs'));
app.use('/notifikasi', core.requireLogin, require('./routes/notifikasi'));

// ------------------------------------------------------------------ Berkas unggahan (terproteksi)
app.get('/berkas/:nama', core.requireLogin, (req, res) => {
  const nama = path.basename(req.params.nama);
  if (req.user.role === 'mahasiswa' && !nama.startsWith(`u${req.user.id}-`)) {
    return res.status(403).render('error', { title: 'Akses ditolak', message: 'Berkas ini bukan milik Anda.' });
  }
  const file = path.join(config.uploadDir, nama);
  if (!fs.existsSync(file)) return res.status(404).render('error', { title: 'Tidak ditemukan', message: 'Berkas tidak ditemukan.' });
  res.sendFile(file);
});

// ------------------------------------------------------------------ 404 & error
app.use((req, res) => res.status(404).render('error', { title: 'Halaman tidak ditemukan', message: `Alamat ${req.originalUrl} tidak ada.` }));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err.status !== 400) console.error(err);
  let message = config.isProd ? 'Terjadi kesalahan pada server.' : err.message;
  if (err.code === '23505') message = 'Data yang sama sudah ada (duplikat). ' + (err.detail || '');
  if (err.code === '23514') message = 'Data tidak memenuhi aturan validasi. ' + (err.constraint || '');
  if (err.code === '23503') message = 'Data masih dipakai/terkait data lain sehingga tidak dapat diproses.';
  if (err.status === 400 || (err.code && err.code.startsWith('23'))) {
    if (req.flash && req.method === 'POST') {
      req.flash('danger', message);
      return res.redirect(req.get('Referer') || '/');
    }
  }
  res.status(err.status || 500).render('error', { title: 'Terjadi kesalahan', message });
});

module.exports = app;
