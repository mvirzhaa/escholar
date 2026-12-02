/**
 * Verifikasi laporan akademik & keuangan mahasiswa oleh admin.
 */
const router = require('express').Router();
const db = require('../db');
const h = require('../utils/helpers');
const where = require('../utils/where');
const { wrap, audit, notify } = require('../middleware/core');
const ak = require('../services/akademik');

const TABEL = { akademik: 'laporan_akademik', keuangan: 'laporan_keuangan', tagihan: 'laporan_tagihan' };

router.get('/', wrap(async (req, res) => {
  const jenis = TABEL[req.query.jenis] ? req.query.jenis : 'akademik';
  const status = req.query.status === undefined ? 'diajukan' : req.query.status;
  const w = where().add('l.status = ?', status).add('l.periode_id = ?', req.query.periode).add('pb.jenis_beasiswa_id = ?', req.query.beasiswa)
    .add('m.nim ILIKE ? OR m.nama ILIKE ?', req.query.q && `%${req.query.q}%`);
  const extra = {
    akademik: 'l.ips, l.ipk, l.semester_ke, jb.min_ipk',
    keuangan: `l.total_diterima, (SELECT COALESCE(SUM(jumlah),0) FROM laporan_keuangan_item i WHERE i.laporan_keuangan_id = l.id) AS total_pengeluaran`,
    tagihan: `pb.nominal_sponsor, l.dibayar_mahasiswa, l.status_bayar,
      (SELECT COALESCE(SUM(jumlah_tagihan),0) FROM laporan_tagihan_item i WHERE i.laporan_tagihan_id = l.id) AS total_tagihan,
      (SELECT COALESCE(SUM(jumlah_ditanggung),0) FROM laporan_tagihan_item i WHERE i.laporan_tagihan_id = l.id) AS total_ditanggung`,
  }[jenis];
  const rows = await db.query(
    `SELECT l.id, l.status, l.submitted_at, l.periode_id, ${extra}, m.nim, m.nama, jb.nama AS jenis, p.nama AS periode
     FROM ${TABEL[jenis]} l JOIN penerima_beasiswa pb ON pb.id = l.penerima_id JOIN mahasiswa m ON m.id = pb.mahasiswa_id
     JOIN jenis_beasiswa jb ON jb.id = pb.jenis_beasiswa_id JOIN periode_akademik p ON p.id = l.periode_id
     WHERE ${w.sql()} ORDER BY l.submitted_at NULLS LAST, l.id LIMIT 500`, w.params);
  const hitung = await db.one(
    `SELECT (SELECT COUNT(*) FROM laporan_akademik WHERE status = 'diajukan')::int AS akademik,
            (SELECT COUNT(*) FROM laporan_keuangan WHERE status = 'diajukan')::int AS keuangan,
            (SELECT COUNT(*) FROM laporan_tagihan WHERE status = 'diajukan')::int AS tagihan`);
  res.render('verifikasi/list', { title: 'Verifikasi laporan', jenis, status, rows, hitung,
    periodeList: await ak.semuaPeriode(), beasiswaList: await db.query('SELECT id, nama FROM jenis_beasiswa ORDER BY nama') });
}));

async function detail(jenis, id) {
  const l = await db.one(
    `SELECT l.*, m.id AS mahasiswa_id, m.nim, m.nama, m.user_id, pr.nama AS prodi, jb.nama AS jenis, jb.min_ipk, p.nama AS periode, u.nama AS verifikator,
            pb.komponen_ditanggung, pb.nominal_sponsor, ss.ips AS ips_siakad, ss.ipk AS ipk_siakad, ss.status_krs
     FROM ${TABEL[jenis]} l JOIN penerima_beasiswa pb ON pb.id = l.penerima_id JOIN mahasiswa m ON m.id = pb.mahasiswa_id
     JOIN prodi pr ON pr.id = m.prodi_id JOIN jenis_beasiswa jb ON jb.id = pb.jenis_beasiswa_id
     JOIN periode_akademik p ON p.id = l.periode_id LEFT JOIN users u ON u.id = l.diverifikasi_oleh
     LEFT JOIN status_semester ss ON ss.mahasiswa_id = m.id AND ss.periode_id = l.periode_id WHERE l.id = $1`, [id]);
  if (!l) throw h.fail('Laporan tidak ditemukan.');
  return l;
}

router.get('/:jenis(akademik|keuangan|tagihan)/:id(\\d+)', wrap(async (req, res) => {
  const { jenis, id } = req.params;
  const l = await detail(jenis, id);
  let items = [], riwayat = [], perKategori = [];
  if (jenis === 'keuangan') {
    items = await db.query('SELECT * FROM laporan_keuangan_item WHERE laporan_keuangan_id = $1 ORDER BY tanggal NULLS LAST, id', [id]);
    perKategori = await db.query('SELECT kategori, SUM(jumlah) AS total FROM laporan_keuangan_item WHERE laporan_keuangan_id = $1 GROUP BY kategori ORDER BY 2 DESC', [id]);
  } else if (jenis === 'tagihan') {
    items = await db.query('SELECT * FROM laporan_tagihan_item WHERE laporan_tagihan_id = $1 ORDER BY id', [id]);
  } else {
    riwayat = await db.query(
      `SELECT la.semester_ke, la.ips, la.ipk, la.sks_kumulatif, p.nama AS periode FROM laporan_akademik la
       JOIN periode_akademik p ON p.id = la.periode_id WHERE la.penerima_id = $1 AND la.id <> $2 ORDER BY p.tanggal_mulai`, [l.penerima_id, id]);
  }
  res.render('verifikasi/detail', { title: `Laporan ${jenis}`, jenis, l, items, riwayat, perKategori });
}));

router.post('/:jenis(akademik|keuangan|tagihan)/:id(\\d+)', wrap(async (req, res) => {
  const { jenis, id } = req.params;
  const l = await detail(jenis, id);
  if (l.status !== 'diajukan') throw h.fail('Hanya laporan berstatus "diajukan" yang dapat diverifikasi.');
  const aksi = req.body.aksi;
  const catatan = h.str(req.body.catatan);
  if (aksi === 'revisi' && !catatan) throw h.fail('Tuliskan catatan revisi untuk mahasiswa.');
  const status = aksi === 'setujui' ? 'disetujui' : 'revisi';
  await db.query(`UPDATE ${TABEL[jenis]} SET status = $1, catatan_verifikator = $2, diverifikasi_oleh = $3, diverifikasi_at = now() WHERE id = $4`,
    [status, catatan, req.user.id, id]);
  await notify(l.user_id, `Laporan ${jenis} ${l.periode} ${status === 'disetujui' ? 'disetujui' : 'perlu revisi'}`, catatan || 'Terima kasih.', '/mhs/laporan');
  await audit(req, `verifikasi_laporan_${jenis}`, TABEL[jenis], +id, { status, catatan });
  req.flash('success', `Laporan ${status === 'disetujui' ? 'disetujui' : 'dikembalikan untuk revisi'}.`);
  if (jenis === 'akademik' && status === 'disetujui' && Number(l.ipk) < Number(l.min_ipk)) {
    req.flash('warning', `IPK ${l.nama} (${l.ipk}) di bawah syarat ${l.min_ipk}. Pertimbangkan surat peringatan di menu Monitoring.`);
  }
  // lanjut ke laporan berikutnya yang menunggu
  const next = await db.one(`SELECT id FROM ${TABEL[jenis]} WHERE status = 'diajukan' ORDER BY submitted_at NULLS LAST, id LIMIT 1`);
  res.redirect(next ? `/verifikasi/${jenis}/${next.id}` : `/verifikasi?jenis=${jenis}`);
}));

module.exports = router;
