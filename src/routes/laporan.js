/**
 * Laporan: rekap per fakultas (format surat BAAK), bulanan, akhir semester, kemajuan akademik,
 * data penerima per jenis (format sheet Excel BAAK).
 */
const router = require('express').Router();
const db = require('../db');
const h = require('../utils/helpers');
const { wrap } = require('../middleware/core');
const ak = require('../services/akademik');

async function pengaturan() {
  return Object.fromEntries((await db.query('SELECT kunci, nilai FROM pengaturan')).map((r) => [r.kunci, r.nilai]));
}
const fakFilter = (user) => (user.role === 'wadek3' && user.fakultas_id ? user.fakultas_id : null);

// =================================================================== REKAP PER FAKULTAS
router.get('/rekap', wrap(async (req, res) => {
  const periode = req.query.periode ? await ak.getPeriode(req.query.periode) : await ak.periodeAktif();
  const denganAfirmasi = req.query.afirmasi !== '0';
  const fakultas = await db.query('SELECT * FROM fakultas ORDER BY urutan, kode');
  const data = await db.query(
    `SELECT jb.id, jb.nama, jb.grup, jb.kategori, jb.urutan_rekap, jb.judul_sk, sk.nomor_sk, sk.status AS sk_status, f.kode AS fak, COUNT(vp.id)::int AS n
     FROM jenis_beasiswa jb
     LEFT JOIN v_penerima_periode vp ON vp.jenis_beasiswa_id = jb.id AND vp.periode_id = $1
     LEFT JOIN mahasiswa m ON m.id = vp.mahasiswa_id LEFT JOIN prodi p ON p.id = m.prodi_id LEFT JOIN fakultas f ON f.id = p.fakultas_id
     LEFT JOIN sk_beasiswa sk ON sk.jenis_beasiswa_id = jb.id AND sk.periode_id = $1
     WHERE (jb.aktif OR vp.id IS NOT NULL) AND ($2::boolean OR jb.kategori = 'beasiswa')
     GROUP BY jb.id, sk.nomor_sk, sk.status, f.kode ORDER BY jb.urutan_rekap, jb.nama`, [periode.id, denganAfirmasi]);
  // susun baris: jenis tunggal atau grup (header + sub-baris)
  const map = new Map();
  for (const r of data) {
    if (!map.has(r.id)) map.set(r.id, { ...r, per: {}, total: 0 });
    const x = map.get(r.id);
    if (r.fak) { x.per[r.fak] = (x.per[r.fak] || 0) + r.n; x.total += r.n; }
  }
  const baris = []; let no = 0; let grupAktif = null;
  for (const j of map.values()) {
    if (j.grup) {
      if (grupAktif !== j.grup) { no++; grupAktif = j.grup; baris.push({ header: true, no, nama: `${j.grup} :`, judul_sk: j.judul_sk }); }
      baris.push({ ...j, no: null, sub: true });
    } else { grupAktif = null; no++; baris.push({ ...j, no }); }
  }
  // judul SK grup = judul SK yang paling banyak dipakai anggota grup; sub-baris menampilkan SK sendiri bila berbeda
  for (const b of baris.filter((x) => x.header)) {
    const anggota = baris.filter((x) => x.sub && x.grup && `${x.grup} :` === b.nama);
    const hitung = {};
    anggota.forEach((a) => { if (a.judul_sk) hitung[a.judul_sk] = (hitung[a.judul_sk] || 0) + 1; });
    b.judul_sk = Object.entries(hitung).sort((x, y) => y[1] - x[1])[0]?.[0] || b.judul_sk;
    anggota.forEach((a) => { a.sk_sendiri = a.nomor_sk || (a.judul_sk !== b.judul_sk ? a.judul_sk : ''); });
  }
  const total = { per: {}, total: 0 };
  for (const b of baris) if (!b.header) { for (const f of fakultas) total.per[f.kode] = (total.per[f.kode] || 0) + (b.per[f.kode] || 0); total.total += b.total; }

  if (req.query.format === 'csv') {
    const rows = baris.map((b) => ({ no: b.no || '', nama: b.nama, ...Object.fromEntries(fakultas.map((f) => [f.kode, b.header ? '' : (b.per[f.kode] || 0)])),
      total: b.header ? '' : b.total, sk: b.header ? b.judul_sk : (b.sub ? b.sk_sendiri : (b.nomor_sk || b.judul_sk)) || '' }));
    rows.push({ no: 'TOTAL', nama: '', ...total.per, total: total.total, sk: '' });
    return h.sendCsv(res, `rekap-penerima-beasiswa-${periode.kode}.csv`, rows,
      [{ key: 'no', label: 'NO' }, { key: 'nama', label: 'JENIS BEASISWA' }, ...fakultas.map((f) => ({ key: f.kode, label: f.kode })),
        { key: 'total', label: 'TOTAL' }, { key: 'sk', label: 'LAMPIRAN SK BEASISWA' }]);
  }
  res.render('laporan/rekap', { title: 'Rekap penerima beasiswa per fakultas', periode, fakultas, baris, total, denganAfirmasi,
    set: await pengaturan(), periodeList: await ak.semuaPeriode(), semester: periode.kode.endsWith('1') ? 'GANJIL' : 'GENAP' });
}));

// =================================================================== DATA PER JENIS (format sheet BAAK)
router.get('/per-jenis', wrap(async (req, res) => {
  const periode = req.query.periode ? await ak.getPeriode(req.query.periode) : await ak.periodeAktif();
  const jenis = await db.one('SELECT * FROM jenis_beasiswa WHERE id = $1', [req.query.jenis]);
  if (!jenis) throw h.fail('Pilih jenis beasiswa.');
  const rows = await db.query(
    `SELECT m.no_pendaftaran, m.nim, m.nama, f.nama AS fakultas, f.kode AS singkatan, p.nama AS prodi, vp.komponen_ditanggung,
            vp.nominal_sponsor, COALESCE(vp.keterangan, '') AS keterangan, vp.sponsor, vp.catatan, ss.status_krs
     FROM v_penerima_periode vp JOIN mahasiswa m ON m.id = vp.mahasiswa_id JOIN prodi p ON p.id = m.prodi_id
     JOIN fakultas f ON f.id = p.fakultas_id LEFT JOIN status_semester ss ON ss.mahasiswa_id = m.id AND ss.periode_id = $2
     WHERE vp.jenis_beasiswa_id = $1 AND vp.periode_id = $2 AND ($3::int IS NULL OR f.id = $3)
     ORDER BY f.urutan, p.nama, m.nim`, [jenis.id, periode.id, fakFilter(req.user)]);
  rows.forEach((r, i) => { r.no = i + 1; });
  if (req.query.format === 'csv') {
    return h.sendCsv(res, `data-penerima-${jenis.kode}-${periode.kode}.csv`, rows, [
      { key: 'no', label: 'NO' }, { key: 'no_pendaftaran', label: 'NO PENDAFTARAN' }, { key: 'nim', label: 'NPM' }, { key: 'nama', label: 'NAMA' },
      { key: 'fakultas', label: 'FAKULTAS' }, { key: 'singkatan', label: 'SINGKATAN' }, { key: 'prodi', label: 'PROGRAM STUDI' },
      { key: () => jenis.nama, label: 'JENIS BEASISWA' }, { key: 'komponen_ditanggung', label: 'KOMPONEN BIAYA YANG DITANGGUNG' },
      { key: 'nominal_sponsor', label: 'JUMLAH UKT DARI SPONSOR' }, { key: 'keterangan', label: 'KETERANGAN' },
      { key: 'catatan', label: 'CATATAN' }, { key: (r) => h.LABEL.krs[r.status_krs] || '', label: 'STATUS KRS' }]);
  }
  const total = rows.reduce((s, r) => s + Number(r.nominal_sponsor || 0), 0);
  res.render('laporan/per-jenis', { title: `Data penerima ${jenis.nama}`, jenis, periode, rows, total, periodeList: await ak.semuaPeriode() });
}));

// =================================================================== BULANAN
router.get('/bulanan', wrap(async (req, res) => {
  const now = new Date();
  const bulan = /^\d{4}-\d{2}$/.test(req.query.bulan || '') ? req.query.bulan : `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const awal = `${bulan}-01`;
  const fak = fakFilter(req.user);
  const ringkas = await db.query(
    `WITH b AS (SELECT $1::date AS awal, ($1::date + interval '1 month')::date AS akhir)
     SELECT jb.id, jb.nama, jb.kategori,
       COUNT(DISTINCT pb.id) FILTER (WHERE pb.tanggal_mulai < b.akhir AND (pb.tanggal_berhenti IS NULL OR pb.tanggal_berhenti >= b.akhir))::int AS aktif,
       COUNT(DISTINCT pb.id) FILTER (WHERE pb.tanggal_mulai >= b.awal AND pb.tanggal_mulai < b.akhir)::int AS baru,
       COUNT(DISTINCT pb.id) FILTER (WHERE pb.tanggal_berhenti >= b.awal AND pb.tanggal_berhenti < b.akhir)::int AS berhenti,
       (SELECT COUNT(*) FROM pencairan pc JOIN penerima_beasiswa x ON x.id = pc.penerima_id JOIN mahasiswa xm ON xm.id = x.mahasiswa_id JOIN prodi xp ON xp.id = xm.prodi_id
         WHERE x.jenis_beasiswa_id = jb.id AND pc.status = 'dicairkan' AND pc.tanggal_cair >= b.awal AND pc.tanggal_cair < b.akhir AND ($2::int IS NULL OR xp.fakultas_id = $2))::int AS n_cair,
       (SELECT COALESCE(SUM(pc.nominal_total),0) FROM pencairan pc JOIN penerima_beasiswa x ON x.id = pc.penerima_id JOIN mahasiswa xm ON xm.id = x.mahasiswa_id JOIN prodi xp ON xp.id = xm.prodi_id
         WHERE x.jenis_beasiswa_id = jb.id AND pc.status = 'dicairkan' AND pc.tanggal_cair >= b.awal AND pc.tanggal_cair < b.akhir AND ($2::int IS NULL OR xp.fakultas_id = $2)) AS dana
     FROM jenis_beasiswa jb CROSS JOIN b
     LEFT JOIN penerima_beasiswa pb ON pb.jenis_beasiswa_id = jb.id
       AND ($2::int IS NULL OR EXISTS (SELECT 1 FROM mahasiswa m JOIN prodi p ON p.id = m.prodi_id WHERE m.id = pb.mahasiswa_id AND p.fakultas_id = $2))
     GROUP BY jb.id, b.awal, b.akhir ORDER BY jb.urutan_rekap, jb.nama`, [awal, fak]);
  const detail = await db.query(
    `SELECT pc.*, m.nim, m.nama, f.kode AS fakultas, jb.nama AS jenis FROM pencairan pc JOIN penerima_beasiswa pb ON pb.id = pc.penerima_id
     JOIN mahasiswa m ON m.id = pb.mahasiswa_id JOIN prodi p ON p.id = m.prodi_id JOIN fakultas f ON f.id = p.fakultas_id
     JOIN jenis_beasiswa jb ON jb.id = pb.jenis_beasiswa_id
     WHERE pc.status = 'dicairkan' AND pc.tanggal_cair >= $1::date AND pc.tanggal_cair < ($1::date + interval '1 month') AND ($2::int IS NULL OR p.fakultas_id = $2)
     ORDER BY pc.tanggal_cair, jb.nama, m.nim`, [awal, fak]);
  const kegiatan = await db.query(
    `SELECT k.*, (SELECT COUNT(*) FROM v_peserta_kegiatan v WHERE v.kegiatan_id = k.id)::int AS peserta,
            (SELECT COUNT(*) FROM presensi p WHERE p.kegiatan_id = k.id AND p.status = 'hadir')::int AS hadir
     FROM kegiatan_pembinaan k WHERE k.tanggal >= $1::date AND k.tanggal < ($1::date + interval '1 month') ORDER BY k.tanggal`, [awal]);
  const tren = await db.query(
    `SELECT to_char(m, 'YYYY-MM') AS bulan,
       (SELECT COALESCE(SUM(nominal_total),0) FROM pencairan WHERE status = 'dicairkan' AND date_trunc('month', tanggal_cair) = m) AS dana
     FROM generate_series($1::date - interval '11 month', $1::date, interval '1 month') m ORDER BY m`, [awal]);
  if (req.query.format === 'csv') {
    return h.sendCsv(res, `laporan-bulanan-${bulan}.csv`, ringkas, [
      { key: 'nama', label: 'Jenis beasiswa' }, { key: 'aktif', label: 'Penerima aktif akhir bulan' }, { key: 'baru', label: 'Penerima baru' },
      { key: 'berhenti', label: 'Berhenti' }, { key: 'n_cair', label: 'Jumlah pencairan' }, { key: 'dana', label: 'Dana dicairkan (Rp)' }]);
  }
  res.render('laporan/bulanan', { title: `Laporan bulanan ${h.namaBulan(bulan)}`, bulan, ringkas, detail, kegiatan, tren });
}));

// =================================================================== AKHIR SEMESTER
router.get('/semester', wrap(async (req, res) => {
  const periode = req.query.periode ? await ak.getPeriode(req.query.periode) : await ak.periodeAktif();
  const fak = fakFilter(req.user) || req.query.fakultas || null;
  const ringkas = await db.query(
    `WITH pp AS (
       SELECT vp.*, m.id AS mid FROM v_penerima_periode vp JOIN mahasiswa m ON m.id = vp.mahasiswa_id JOIN prodi p ON p.id = m.prodi_id
       WHERE vp.periode_id = $1 AND ($2::int IS NULL OR p.fakultas_id = $2))
     SELECT jb.id, jb.nama, jb.kategori, jb.min_ipk,
       COUNT(pp.id)::int AS total,
       COUNT(pp.id) FILTER (WHERE pp.periode_mulai_id = $1)::int AS baru,
       COUNT(pp.id) FILTER (WHERE pp.tanggal_berhenti IS NOT NULL)::int AS berhenti,
       COUNT(pp.id) FILTER (WHERE pp.tanggal_berhenti IS NULL)::int AS akhir,
       COUNT(ss.mahasiswa_id) FILTER (WHERE ss.status_krs = 'belum')::int AS belum_krs,
       ROUND(AVG(vi.ips), 2) AS rata_ips, ROUND(AVG(vi.ipk), 2) AS rata_ipk, COUNT(vi.ipk)::int AS n_ipk,
       COUNT(vi.ipk) FILTER (WHERE vi.ipk >= 3.5)::int AS ipk_a, COUNT(vi.ipk) FILTER (WHERE vi.ipk >= 3 AND vi.ipk < 3.5)::int AS ipk_b,
       COUNT(vi.ipk) FILTER (WHERE vi.ipk >= jb.min_ipk AND vi.ipk < 3)::int AS ipk_c, COUNT(vi.ipk) FILTER (WHERE vi.ipk < jb.min_ipk)::int AS ipk_d,
       ROUND(AVG(kh.persentase), 1) AS rata_hadir,
       COUNT(la.id) FILTER (WHERE la.status = 'disetujui')::int AS lap_akademik, COUNT(lk.id) FILTER (WHERE lk.status = 'disetujui')::int AS lap_keuangan,
       COUNT(lt.id) FILTER (WHERE lt.status = 'disetujui')::int AS lap_tagihan,
       (SELECT COALESCE(SUM(pc.nominal_total),0) FROM pencairan pc JOIN pp x ON x.id = pc.penerima_id WHERE x.jenis_beasiswa_id = jb.id AND pc.periode_id = $1 AND pc.status = 'dicairkan') AS dana_cair,
       (SELECT COALESCE(SUM(pc.nominal_total),0) FROM pencairan pc JOIN pp x ON x.id = pc.penerima_id WHERE x.jenis_beasiswa_id = jb.id AND pc.periode_id = $1 AND pc.status IN ('diajukan','disetujui','ditunda')) AS dana_proses,
       COALESCE(SUM(pp.nominal_sponsor), 0) AS nilai_sponsor
     FROM jenis_beasiswa jb
     LEFT JOIN pp ON pp.jenis_beasiswa_id = jb.id
     LEFT JOIN status_semester ss ON ss.mahasiswa_id = pp.mid AND ss.periode_id = $1
     LEFT JOIN v_ipk vi ON vi.mahasiswa_id = pp.mid AND vi.periode_id = $1
     LEFT JOIN v_rekap_kehadiran kh ON kh.mahasiswa_id = pp.mid AND kh.periode_id = $1
     LEFT JOIN laporan_akademik la ON la.penerima_id = pp.id AND la.periode_id = $1
     LEFT JOIN laporan_keuangan lk ON lk.penerima_id = pp.id AND lk.periode_id = $1
     LEFT JOIN laporan_tagihan lt ON lt.penerima_id = pp.id AND lt.periode_id = $1
     GROUP BY jb.id HAVING COUNT(pp.id) > 0 ORDER BY jb.urutan_rekap, jb.nama`, [periode.id, fak]);
  const belanja = await db.query(
    `SELECT i.kategori, SUM(i.jumlah) AS total FROM laporan_keuangan_item i JOIN laporan_keuangan lk ON lk.id = i.laporan_keuangan_id
     JOIN penerima_beasiswa pb ON pb.id = lk.penerima_id JOIN mahasiswa m ON m.id = pb.mahasiswa_id JOIN prodi p ON p.id = m.prodi_id
     WHERE lk.periode_id = $1 AND lk.status = 'disetujui' AND ($2::int IS NULL OR p.fakultas_id = $2) GROUP BY 1 ORDER BY 2 DESC`, [periode.id, fak]);
  const tagihan = await db.one(
    `SELECT COUNT(DISTINCT lt.id)::int AS n, COALESCE(SUM(i.jumlah_tagihan),0) AS tagihan, COALESCE(SUM(i.jumlah_ditanggung),0) AS ditanggung,
            (SELECT COALESCE(SUM(dibayar_mahasiswa),0) FROM laporan_tagihan x WHERE x.periode_id = $1 AND x.status = 'disetujui') AS dibayar
     FROM laporan_tagihan lt JOIN laporan_tagihan_item i ON i.laporan_tagihan_id = lt.id
     JOIN penerima_beasiswa pb ON pb.id = lt.penerima_id JOIN mahasiswa m ON m.id = pb.mahasiswa_id JOIN prodi p ON p.id = m.prodi_id
     WHERE lt.periode_id = $1 AND lt.status = 'disetujui' AND ($2::int IS NULL OR p.fakultas_id = $2)`, [periode.id, fak]);
  if (req.query.format === 'csv') {
    return h.sendCsv(res, `laporan-semester-${periode.kode}.csv`, ringkas, [
      { key: 'nama', label: 'Jenis beasiswa' }, { key: 'total', label: 'Penerima' }, { key: 'baru', label: 'Baru' }, { key: 'berhenti', label: 'Berhenti' },
      { key: 'akhir', label: 'Aktif akhir' }, { key: 'belum_krs', label: 'Belum KRS' }, { key: 'rata_ips', label: 'Rata IPS' }, { key: 'rata_ipk', label: 'Rata IPK' },
      { key: 'ipk_d', label: 'IPK < syarat' }, { key: 'rata_hadir', label: 'Rata kehadiran (%)' }, { key: 'lap_akademik', label: 'Lap. akademik disetujui' },
      { key: 'lap_keuangan', label: 'Lap. keuangan disetujui' }, { key: 'lap_tagihan', label: 'Lap. tagihan disetujui' },
      { key: 'nilai_sponsor', label: 'Nilai UKT dari sponsor (Rp)' }, { key: 'dana_cair', label: 'Dana dicairkan (Rp)' }]);
  }
  res.render('laporan/semester', { title: `Laporan akhir semester ${periode.nama}`, periode, ringkas, belanja, tagihan,
    periodeList: await ak.semuaPeriode(), fakultasList: await db.query('SELECT * FROM fakultas ORDER BY urutan') });
}));

// =================================================================== KEMAJUAN AKADEMIK
router.get('/kemajuan', wrap(async (req, res) => {
  const fak = fakFilter(req.user) || h.int(req.query.fakultas);
  const jenis = h.int(req.query.jenis);
  const tren = await db.query(
    `SELECT p.kode, p.nama AS periode, jb.nama AS jenis, ROUND(AVG(vi.ipk), 2) AS ipk, ROUND(AVG(vi.ips), 2) AS ips, COUNT(*)::int AS n
     FROM v_ipk vi JOIN periode_akademik p ON p.id = vi.periode_id
     JOIN penerima_beasiswa pb ON pb.mahasiswa_id = vi.mahasiswa_id AND pb.status IN ('aktif','peringatan')
     JOIN jenis_beasiswa jb ON jb.id = pb.jenis_beasiswa_id JOIN mahasiswa m ON m.id = vi.mahasiswa_id JOIN prodi pr ON pr.id = m.prodi_id
     WHERE ($1::int IS NULL OR pr.fakultas_id = $1) AND ($2::int IS NULL OR jb.id = $2)
     GROUP BY p.kode, p.nama, jb.nama ORDER BY p.kode`, [fak, jenis]);
  const mhs = await db.query(
    `SELECT m.id, m.nim, m.nama, f.kode AS fakultas, jb.nama AS jenis, jb.min_ipk,
       json_agg(json_build_object('p', p.kode, 'ipk', vi.ipk, 'ips', vi.ips) ORDER BY p.kode) AS seri
     FROM penerima_beasiswa pb JOIN mahasiswa m ON m.id = pb.mahasiswa_id JOIN prodi pr ON pr.id = m.prodi_id JOIN fakultas f ON f.id = pr.fakultas_id
     JOIN jenis_beasiswa jb ON jb.id = pb.jenis_beasiswa_id AND jb.kategori = 'beasiswa'
     JOIN v_ipk vi ON vi.mahasiswa_id = m.id JOIN periode_akademik p ON p.id = vi.periode_id
     WHERE pb.status IN ('aktif','peringatan') AND ($1::int IS NULL OR pr.fakultas_id = $1) AND ($2::int IS NULL OR jb.id = $2)
     GROUP BY m.id, f.kode, jb.nama, jb.min_ipk ORDER BY m.nim LIMIT 1000`, [fak, jenis]);
  for (const r of mhs) {
    const s = r.seri.filter((x) => x.ipk !== null);
    r.terakhir = s.length ? Number(s[s.length - 1].ipk) : null;
    r.delta = s.length > 1 ? Number(s[s.length - 1].ipk) - Number(s[s.length - 2].ipk) : null;
  }
  if (req.query.urut === 'turun') mhs.sort((a, b) => (a.delta ?? 9) - (b.delta ?? 9));
  res.render('laporan/kemajuan', { title: 'Grafik kemajuan akademik penerima', tren, mhs,
    jenisList: await db.query(`SELECT id, nama FROM jenis_beasiswa WHERE kategori = 'beasiswa' ORDER BY urutan_rekap`),
    fakultasList: await db.query('SELECT * FROM fakultas ORDER BY urutan') });
}));

module.exports = router;
