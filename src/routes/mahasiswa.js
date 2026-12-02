const router = require('express').Router();
const db = require('../db');
const h = require('../utils/helpers');
const { wrap, audit, requireRole } = require('../middleware/core');
const svc = require('../services/mahasiswa');
const where = require('../utils/where');
const config = require('../config');

const opsOnly = requireRole('admin', 'operator');

async function refs() {
  return { prodi: await db.query('SELECT p.*, f.kode AS fak FROM prodi p JOIN fakultas f ON f.id = p.fakultas_id ORDER BY f.kode, p.nama') };
}

router.get('/', wrap(async (req, res) => {
  const q = req.query;
  const w = where()
    .add('m.nim ILIKE ? OR m.nama ILIKE ? OR m.email ILIKE ?', q.q && `%${q.q}%`)
    .add('m.prodi_id = ?', q.prodi)
    .add('m.angkatan = ?', q.angkatan)
    .add('m.status_akademik = ?', q.status);
  if (req.user.role === 'wadek3') w.add('p.fakultas_id = ?', req.user.fakultas_id);
  const rows = await db.query(
    `SELECT m.*, p.nama AS prodi, r.desil,
       (SELECT string_agg(jb.kode, ', ') FROM penerima_beasiswa pb JOIN jenis_beasiswa jb ON jb.id = pb.jenis_beasiswa_id
         WHERE pb.mahasiswa_id = m.id AND pb.status IN ('aktif','peringatan')) AS beasiswa
     FROM mahasiswa m JOIN prodi p ON p.id = m.prodi_id LEFT JOIN referensi_dtsen r ON r.nik = m.nik
     WHERE ${w.sql()} ORDER BY m.angkatan DESC, m.nim LIMIT 500`, w.params);
  res.render('mahasiswa/list', { title: 'Data mahasiswa', rows, ...(await refs()) });
}));

router.get('/baru', opsOnly, wrap(async (req, res) => {
  res.render('mahasiswa/form', { title: 'Tambah mahasiswa', m: { angkatan: new Date().getFullYear(), status_akademik: 'aktif' }, ...(await refs()) });
}));

router.post('/baru', opsOnly, wrap(async (req, res) => {
  const data = svc.fromInput(req.body);
  const m = await db.tx((c) => svc.create(c, data));
  await audit(req, 'tambah_mahasiswa', 'mahasiswa', m.id);
  req.flash('success', `Mahasiswa ${m.nama} ditambahkan. Akun login: ${m.email} / password awal ${config.mahasiswa.passwordAwal}.`);
  res.redirect(`/mahasiswa/${m.id}`);
}));

router.get('/:id', wrap(async (req, res) => {
  const data = await svc.profil(req.params.id);
  if (!data) throw h.fail('Mahasiswa tidak ditemukan');
  if (req.user.role === 'wadek3' && req.user.fakultas_id && data.m.fakultas_id !== req.user.fakultas_id) {
    return res.status(403).render('error', { title: 'Akses ditolak', message: 'Mahasiswa di luar fakultas Anda.' });
  }
  res.render('mahasiswa/detail', { title: data.m.nama, ...data });
}));

router.get('/:id/ubah', opsOnly, wrap(async (req, res) => {
  const m = await db.one('SELECT * FROM mahasiswa WHERE id = $1', [req.params.id]);
  if (!m) throw h.fail('Mahasiswa tidak ditemukan');
  res.render('mahasiswa/form', { title: `Ubah: ${m.nama}`, m, ...(await refs()) });
}));

router.post('/:id/ubah', opsOnly, wrap(async (req, res) => {
  const data = svc.fromInput(req.body);
  await db.tx((c) => svc.update(c, req.params.id, data));
  await audit(req, 'ubah_mahasiswa', 'mahasiswa', +req.params.id);
  req.flash('success', 'Data mahasiswa disimpan.');
  res.redirect(`/mahasiswa/${req.params.id}`);
}));

router.post('/:id/reset-password', opsOnly, wrap(async (req, res) => {
  const m = await db.one('SELECT user_id, nim FROM mahasiswa WHERE id = $1', [req.params.id]);
  if (!m || !m.user_id) throw h.fail('Mahasiswa belum memiliki akun.');
  await db.query('UPDATE users SET password_hash = $1, wajib_ganti_password = $2, aktif = true WHERE id = $3',
    [h.hashPassword(config.mahasiswa.passwordAwal), config.mahasiswa.wajibGantiPassword, m.user_id]);
  await audit(req, 'reset_password_mahasiswa', 'mahasiswa', +req.params.id);
  req.flash('success', `Password mahasiswa direset ke password awal (${config.mahasiswa.passwordAwal}).`);
  res.redirect(`/mahasiswa/${req.params.id}`);
}));

module.exports = router;
