/** Presensi mandiri mahasiswa: kode / pindai QR */
const router = require('express').Router();
const db = require('../db');
const h = require('../utils/helpers');
const { wrap } = require('../middleware/core');

async function catatHadir(req, token, metode) {
  const k = await db.one(
    `SELECT * FROM kegiatan_pembinaan WHERE token_presensi = $1 AND presensi_dibuka AND token_expires_at > now()`,
    [String(token || '').trim().toUpperCase()]);
  if (!k) return { ok: false, msg: 'Kode presensi tidak valid atau sudah kedaluwarsa.' };
  const peserta = await db.one('SELECT 1 AS x FROM v_peserta_kegiatan WHERE kegiatan_id = $1 AND mahasiswa_id = $2', [k.id, req.user.mahasiswa_id]);
  if (!peserta) return { ok: false, msg: `Anda tidak terdaftar sebagai peserta "${k.judul}".`, k };
  const r = await db.one(
    `INSERT INTO presensi (kegiatan_id, mahasiswa_id, status, metode, ip_address) VALUES ($1,$2,'hadir',$3,$4)
     ON CONFLICT (kegiatan_id, mahasiswa_id) DO UPDATE SET status = 'hadir', metode = EXCLUDED.metode, waktu_presensi = now(), ip_address = EXCLUDED.ip_address
     WHERE presensi.status <> 'hadir' RETURNING id`, [k.id, req.user.mahasiswa_id, metode, req.ip]);
  return { ok: true, msg: r ? `Presensi tercatat: hadir di "${k.judul}".` : `Anda sudah tercatat hadir di "${k.judul}".`, k };
}

router.post('/kode', wrap(async (req, res) => {
  const r = await catatHadir(req, req.body.kode, 'kode');
  req.flash(r.ok ? 'success' : 'danger', r.msg);
  res.redirect('/mhs');
}));

router.get('/scan/:token', wrap(async (req, res) => {
  const k = await db.one(`SELECT judul, tanggal, lokasi FROM kegiatan_pembinaan WHERE token_presensi = $1 AND presensi_dibuka AND token_expires_at > now()`,
    [req.params.token.toUpperCase()]);
  res.render('presensi/scan', { title: 'Konfirmasi presensi', k, token: req.params.token });
}));

router.post('/scan/:token', wrap(async (req, res) => {
  const r = await catatHadir(req, req.params.token, 'qr');
  req.flash(r.ok ? 'success' : 'danger', r.msg);
  res.redirect('/mhs');
}));

module.exports = router;
