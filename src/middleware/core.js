const crypto = require('crypto');
const db = require('../db');
const h = require('../utils/helpers');
const config = require('../config');

/** Flash message berbasis sesi + variabel umum untuk view */
function locals(req, res, next) {
  req.flash = (type, msg) => {
    req.session.flash = req.session.flash || [];
    req.session.flash.push({ type, msg });
  };
  res.locals.flash = req.session.flash || [];
  delete req.session.flash;
  if (!req.session.csrf) req.session.csrf = crypto.randomBytes(24).toString('hex');
  res.locals.csrfToken = req.session.csrf;
  res.locals.h = h;
  res.locals.config = config;
  res.locals.path = req.path;
  res.locals.query = req.query;
  res.locals.user = null;
  res.locals.isOps = false;
  next();
}

/** Muat user dari sesi */
async function loadUser(req, res, next) {
  try {
    if (req.session.userId) {
      const u = await db.one(
        `SELECT u.id, u.username, u.nama, u.role, u.fakultas_id, u.wajib_ganti_password, u.aktif,
                m.id AS mahasiswa_id, m.nim,
                (SELECT COUNT(*) FROM notifikasi n WHERE n.user_id = u.id AND NOT n.dibaca)::int AS notif
         FROM users u LEFT JOIN mahasiswa m ON m.user_id = u.id WHERE u.id = $1`, [req.session.userId]);
      if (u && u.aktif) {
        req.user = u;
        u.isOps = ['admin', 'operator'].includes(u.role);   // operator & admin BAAK menjalankan proses bisnis
        res.locals.user = u;
        res.locals.isOps = u.isOps;
      } else {
        delete req.session.userId;
      }
    }
    next();
  } catch (e) { next(e); }
}

function requireLogin(req, res, next) {
  if (!req.user) {
    req.session.returnTo = req.originalUrl;
    return res.redirect('/login');
  }
  if (req.user.wajib_ganti_password && !['/ganti-password', '/logout'].includes(req.path)) {
    return res.redirect('/ganti-password');
  }
  next();
}

/** requireRole('admin','pimpinan') */
function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user || req.user.wajib_ganti_password) return requireLogin(req, res, next);
    if (!roles.includes(req.user.role)) {
      return res.status(403).render('error', { title: 'Akses ditolak', message: 'Anda tidak memiliki hak akses ke halaman ini.' });
    }
    next();
  };
}

/** Validasi token CSRF untuk semua POST (form multipart divalidasi setelah multer) */
function csrfCheck(req, res, next) {
  if (req.method !== 'POST') return next();
  if ((req.headers['content-type'] || '').startsWith('multipart/form-data')) return next();
  return verifyCsrf(req, res, next);
}
function verifyCsrf(req, res, next) {
  const token = (req.body && req.body._csrf) || req.headers['x-csrf-token'];
  if (!token || token !== req.session.csrf) {
    return res.status(403).render('error', { title: 'Sesi kedaluwarsa', message: 'Token formulir tidak valid. Muat ulang halaman lalu coba lagi.' });
  }
  next();
}

/** Bungkus handler async agar error diteruskan ke error handler */
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

async function audit(req, aksi, entitas, entitasId, detail) {
  try {
    await db.query(
      'INSERT INTO audit_log (user_id, aksi, entitas, entitas_id, detail, ip_address) VALUES ($1,$2,$3,$4,$5,$6)',
      [req.user ? req.user.id : null, aksi, entitas, entitasId || null, detail ? JSON.stringify(detail) : null, req.ip]);
  } catch (e) { console.error('[audit]', e.message); }
}

async function notify(userId, judul, pesan, link, client = db) {
  if (!userId) return;
  await client.query('INSERT INTO notifikasi (user_id, judul, pesan, link) VALUES ($1,$2,$3,$4)', [userId, judul, pesan, link || null]);
}
/** Notifikasi ke semua pengguna aktif dengan peran tertentu. role: string atau array */
async function notifyRole(role, judul, pesan, link) {
  const roles = Array.isArray(role) ? role : [role];
  await db.query(
    `INSERT INTO notifikasi (user_id, judul, pesan, link) SELECT id, $2, $3, $4 FROM users WHERE role = ANY($1::text[]) AND aktif`,
    [roles, judul, pesan, link || null]);
}
const OPS = ['admin', 'operator'];

module.exports = { OPS, locals, loadUser, requireLogin, requireRole, csrfCheck, verifyCsrf, wrap, audit, notify, notifyRole };
