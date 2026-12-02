/**
 * Jalur rekomendasi Wakil Dekan III: WD III mengusulkan mahasiswa aktif di fakultasnya
 * untuk menerima beasiswa, dilengkapi surat rekomendasi. Admin kemudian memverifikasi.
 */
const router = require('express').Router();
const db = require('../db');
const h = require('../utils/helpers');
const { OPS, wrap, audit, notifyRole, requireRole } = require('../middleware/core');
const { uploadFields, savedName } = require('../middleware/upload');
const ak = require('../services/akademik');
const pengajuan = require('../services/pengajuan');
const desil = require('../services/desil');

router.get('/', wrap(async (req, res) => {
  const isAdmin = req.user.isOps;
  const rows = await db.query(
    `SELECT pj.*, m.nim, m.nama, p.nama AS prodi, jb.nama AS jenis, u.nama AS perekomendasi, f.nama AS fakultas
     FROM pengajuan_beasiswa pj JOIN mahasiswa m ON m.id = pj.mahasiswa_id JOIN prodi p ON p.id = m.prodi_id
     JOIN fakultas f ON f.id = p.fakultas_id JOIN jenis_beasiswa jb ON jb.id = pj.jenis_beasiswa_id
     JOIN users u ON u.id = pj.rekomendasi_oleh
     WHERE pj.jalur = 'REKOMENDASI_WADEK3' AND ($1::boolean OR pj.rekomendasi_oleh = $2)
     ORDER BY pj.created_at DESC`, [isAdmin, req.user.id]);
  res.render('rekomendasi/list', { title: isAdmin ? 'Rekomendasi Wakil Dekan III' : 'Rekomendasi saya', rows });
}));

router.get('/baru', requireRole('wadek3'), wrap(async (req, res) => {
  let m = null;
  if (req.query.nim) {
    m = await db.one(
      `SELECT m.*, p.nama AS prodi, p.fakultas_id, r.desil, r.program_bansos
       FROM mahasiswa m JOIN prodi p ON p.id = m.prodi_id LEFT JOIN referensi_dtsen r ON r.nik = m.nik WHERE m.nim = $1`, [req.query.nim.trim()]);
    if (!m) req.flash('warning', `NIM ${req.query.nim} tidak ditemukan.`);
    else if (req.user.fakultas_id && m.fakultas_id !== req.user.fakultas_id) { req.flash('warning', 'Mahasiswa tersebut bukan dari fakultas Anda.'); m = null; }
    if (m) m.ipk = await pengajuan.ipkTerakhir(m.id);
    res.locals.flash = res.locals.flash.concat(req.session.flash || []); delete req.session.flash;
  }
  const jenis = await db.query('SELECT * FROM jenis_beasiswa WHERE aktif AND terima_jalur_rekomendasi ORDER BY nama');
  res.render('rekomendasi/form', { title: 'Rekomendasi penerima beasiswa', m, jenis, cekbansos: desil.CEKBANSOS_URL });
}));

router.post('/baru', requireRole('wadek3'), uploadFields([{ name: 'surat' }]), wrap(async (req, res) => {
  const b = req.body;
  const m = await db.one('SELECT m.*, p.fakultas_id FROM mahasiswa m JOIN prodi p ON p.id = m.prodi_id WHERE m.id = $1', [b.mahasiswa_id]);
  if (!m) throw h.fail('Mahasiswa tidak ditemukan.');
  if (req.user.fakultas_id && m.fakultas_id !== req.user.fakultas_id) throw h.fail('Mahasiswa bukan dari fakultas Anda.');
  if (m.status_akademik !== 'aktif') throw h.fail('Hanya mahasiswa berstatus aktif yang dapat direkomendasikan.');
  const surat = savedName(req, 'surat');
  if (!surat) throw h.fail('Unggah surat rekomendasi (PDF).');
  if (!h.str(b.nomor_surat) || !h.str(b.alasan)) throw h.fail('Nomor surat dan alasan rekomendasi wajib diisi.');
  const periode = await ak.periodeAktif();
  const pj = await db.tx((c) => pengajuan.buat(c, {
    mahasiswa: m, jenisId: b.jenis_beasiswa_id, periodeId: periode.id, jalur: 'REKOMENDASI_WADEK3',
    desil: h.int(b.desil), sumberDesil: 'cek_manual', ipk: h.dec(b.ipk), alasan: h.str(b.alasan),
    rekomendasiOleh: req.user.id, nomorSurat: h.str(b.nomor_surat), tanggalRekomendasi: b.tanggal || h.isoDate(),
    berkas: surat, userId: req.user.id,
  }));
  await notifyRole(OPS, 'Rekomendasi beasiswa baru', `${req.user.nama} merekomendasikan ${m.nama} (${m.nim}).`, `/penerimaan/${pj.id}`);
  await audit(req, 'rekomendasi_wadek3', 'pengajuan_beasiswa', pj.id);
  req.flash('success', 'Rekomendasi terkirim ke admin beasiswa untuk diverifikasi.');
  res.redirect('/rekomendasi');
}));

module.exports = router;
