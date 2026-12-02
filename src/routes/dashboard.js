const router = require('express').Router();
const db = require('../db');
const { wrap } = require('../middleware/core');
const ak = require('../services/akademik');

router.get('/', wrap(async (req, res) => {
  const role = req.user.role;
  if (role === 'mahasiswa') return res.redirect('/mhs');
  const periode = await ak.periodeAktif();

  if (role === 'pembina') {
    const kegiatan = await db.query(
      `SELECT k.*, (SELECT COUNT(*) FROM v_peserta_kegiatan v WHERE v.kegiatan_id = k.id)::int AS peserta,
              (SELECT COUNT(*) FROM presensi p WHERE p.kegiatan_id = k.id AND p.status = 'hadir')::int AS hadir
       FROM kegiatan_pembinaan k WHERE k.periode_id = $1 ORDER BY k.tanggal DESC, k.jam_mulai DESC`, [periode.id]);
    return res.render('dashboard/pembina', { title: 'Dashboard Pembina', periode, kegiatan });
  }

  if (role === 'wadek3') {
    const fak = req.user.fakultas_id;
    const rekom = await db.query(
      `SELECT pj.*, m.nim, m.nama, jb.nama AS jenis FROM pengajuan_beasiswa pj
       JOIN mahasiswa m ON m.id = pj.mahasiswa_id JOIN jenis_beasiswa jb ON jb.id = pj.jenis_beasiswa_id
       WHERE pj.rekomendasi_oleh = $1 ORDER BY pj.created_at DESC LIMIT 10`, [req.user.id]);
    const stat = await db.one(
      `SELECT
        (SELECT COUNT(*) FROM penerima_beasiswa pb JOIN mahasiswa m ON m.id = pb.mahasiswa_id JOIN prodi p ON p.id = m.prodi_id
          WHERE pb.status IN ('aktif','peringatan') AND ($1::int IS NULL OR p.fakultas_id = $1))::int AS penerima,
        (SELECT COUNT(*) FROM penerima_beasiswa pb JOIN mahasiswa m ON m.id = pb.mahasiswa_id JOIN prodi p ON p.id = m.prodi_id
          WHERE pb.status = 'peringatan' AND ($1::int IS NULL OR p.fakultas_id = $1))::int AS peringatan,
        (SELECT COUNT(*) FROM pengajuan_beasiswa WHERE rekomendasi_oleh = $2)::int AS rekom_total,
        (SELECT COUNT(*) FROM pengajuan_beasiswa WHERE rekomendasi_oleh = $2 AND status = 'disetujui')::int AS rekom_setuju,
        (SELECT COUNT(*) FROM pengajuan_beasiswa WHERE rekomendasi_oleh = $2 AND status IN ('diajukan','diverifikasi','cadangan'))::int AS rekom_proses`,
      [fak, req.user.id]);
    return res.render('dashboard/wadek3', { title: 'Dashboard Wakil Dekan III', periode, rekom, stat });
  }

  // admin & pimpinan
  const stat = await db.one(
    `SELECT
      (SELECT COUNT(*) FROM penerima_beasiswa pb JOIN jenis_beasiswa j ON j.id = pb.jenis_beasiswa_id WHERE pb.status IN ('aktif','peringatan') AND j.kategori = 'beasiswa')::int AS penerima_aktif,
      (SELECT COUNT(*) FROM penerima_beasiswa pb JOIN jenis_beasiswa j ON j.id = pb.jenis_beasiswa_id WHERE pb.status IN ('aktif','peringatan') AND j.kategori = 'afirmasi')::int AS afirmasi,
      (SELECT COUNT(*) FROM status_semester WHERE periode_id = $1 AND status_krs = 'belum')::int AS belum_krs,
      (SELECT COALESCE(SUM(pb.nominal_sponsor),0) FROM penerima_beasiswa pb WHERE pb.status IN ('aktif','peringatan')) AS nilai_sponsor,
      (SELECT COUNT(*) FROM penerima_beasiswa WHERE status = 'peringatan')::int AS peringatan,
      (SELECT COUNT(*) FROM pengajuan_beasiswa WHERE status IN ('diajukan','diverifikasi'))::int AS pengajuan,
      (SELECT COUNT(*) FROM laporan_akademik WHERE status = 'diajukan')::int
        + (SELECT COUNT(*) FROM laporan_keuangan WHERE status = 'diajukan')::int AS laporan_menunggu,
      (SELECT COUNT(*) FROM pencairan WHERE status IN ('diajukan','disetujui'))::int AS pencairan_proses,
      (SELECT COUNT(*) FROM pencairan WHERE status = 'ditunda')::int AS pencairan_ditunda,
      (SELECT COALESCE(SUM(nominal_total),0) FROM pencairan WHERE status = 'dicairkan' AND periode_id = $1) AS dana_periode,
      (SELECT COUNT(*) FROM pemberhentian WHERE status = 'diusulkan')::int AS usulan_berhenti`, [periode.id]);

  const perJenis = await db.query(
    `SELECT jb.id, jb.kode, jb.nama, jb.kuota,
       COUNT(pb.id) FILTER (WHERE pb.status IN ('aktif','peringatan'))::int AS terisi,
       (SELECT COALESCE(SUM(p.nominal_total),0) FROM pencairan p JOIN penerima_beasiswa x ON x.id = p.penerima_id
         WHERE x.jenis_beasiswa_id = jb.id AND p.status = 'dicairkan' AND p.periode_id = $1) AS dana
     FROM jenis_beasiswa jb LEFT JOIN penerima_beasiswa pb ON pb.jenis_beasiswa_id = jb.id
     WHERE jb.aktif GROUP BY jb.id ORDER BY jb.urutan_rekap, jb.nama`, [periode.id]);

  const tren = await db.query(
    `SELECT to_char(date_trunc('month', p.tanggal_cair), 'YYYY-MM') AS bulan, jb.kode, SUM(p.nominal_total) AS total
     FROM pencairan p JOIN penerima_beasiswa pb ON pb.id = p.penerima_id JOIN jenis_beasiswa jb ON jb.id = pb.jenis_beasiswa_id
     WHERE p.status = 'dicairkan' AND p.tanggal_cair >= date_trunc('month', current_date) - interval '11 month'
     GROUP BY 1, 2 ORDER BY 1`);

  const desil = await db.query(
    `SELECT COALESCE(r.desil::text, 'Tidak terdata') AS desil, COUNT(*)::int AS n
     FROM penerima_beasiswa pb JOIN mahasiswa m ON m.id = pb.mahasiswa_id
     LEFT JOIN referensi_dtsen r ON r.nik = m.nik
     JOIN jenis_beasiswa j ON j.id = pb.jenis_beasiswa_id AND j.kategori = 'beasiswa'
     WHERE pb.status IN ('aktif','peringatan') GROUP BY r.desil ORDER BY r.desil NULLS LAST`);
  const perFakultas = await db.query(
    `SELECT f.kode, COUNT(*) FILTER (WHERE j.kategori = 'beasiswa')::int AS beasiswa, COUNT(*) FILTER (WHERE j.kategori = 'afirmasi')::int AS afirmasi
     FROM penerima_beasiswa pb JOIN jenis_beasiswa j ON j.id = pb.jenis_beasiswa_id JOIN mahasiswa m ON m.id = pb.mahasiswa_id
     JOIN prodi p ON p.id = m.prodi_id JOIN fakultas f ON f.id = p.fakultas_id
     WHERE pb.status IN ('aktif','peringatan') GROUP BY f.kode, f.urutan ORDER BY f.urutan`);

  const kegiatan = await db.query(
    `SELECT * FROM kegiatan_pembinaan WHERE tanggal >= current_date AND status <> 'dibatalkan' ORDER BY tanggal, jam_mulai LIMIT 5`);

  res.render('dashboard/admin', { title: 'Dashboard', periode, stat, perJenis, tren, desil, kegiatan, perFakultas });
}));

module.exports = router;
