const router = require('express').Router();
const db = require('../db');
const h = require('../utils/helpers');
const where = require('../utils/where');
const { wrap } = require('../middleware/core');
const ak = require('../services/akademik');

/** Data peserta penerima beasiswa (dipakai juga oleh laporan) */
async function dataPeserta(q, user) {
  const periode = q.periode ? await ak.getPeriode(q.periode) : await ak.periodeAktif();
  const status = q.status === undefined ? 'aktif_semua' : q.status;
  const w = where()
    .add('pb.jenis_beasiswa_id = ?', q.jenis)
    .add('pb.jalur = ?', q.jalur)
    .add('m.prodi_id = ?', q.prodi)
    .add('m.angkatan = ?', q.angkatan)
    .add('p.fakultas_id = ?', user.role === 'wadek3' ? user.fakultas_id : q.fakultas)
    .add('m.nim ILIKE ? OR m.nama ILIKE ? OR m.email ILIKE ?', q.q && `%${q.q}%`)
    .add('jb.kategori = ?', q.kategori)
    .add("COALESCE(ss.status_krs, 'tidak_ada') = ?", q.krs);
  if (status === 'aktif_semua') w.raw(`pb.status IN ('aktif','peringatan')`);
  else w.add('pb.status = ?', status);
  const rows = await db.query(
    `SELECT pb.*, m.nim, m.nama, m.angkatan, m.nik, m.jenis_kelamin, m.no_hp, m.email, m.no_pendaftaran, m.bank_nama, m.bank_no_rekening,
            p.nama AS prodi, f.nama AS fakultas, f.kode AS fak, jb.nama AS jenis, jb.kode AS jenis_kode, jb.min_ipk, jb.kategori, r.desil, ss.status_krs,
            COALESCE(la.ipk, sia.ipk) AS ipk_terakhir, COALESCE(la.ips, sia.ips) AS ips_terakhir, la.semester_ke,
            kh.persentase AS kehadiran,
            (SELECT COALESCE(SUM(nominal_total),0) FROM pencairan pc WHERE pc.penerima_id = pb.id AND pc.status = 'dicairkan') AS total_diterima
     FROM penerima_beasiswa pb
     JOIN mahasiswa m ON m.id = pb.mahasiswa_id JOIN prodi p ON p.id = m.prodi_id JOIN fakultas f ON f.id = p.fakultas_id
     JOIN jenis_beasiswa jb ON jb.id = pb.jenis_beasiswa_id
     LEFT JOIN referensi_dtsen r ON r.nik = m.nik
     LEFT JOIN LATERAL (SELECT x.ipk, x.ips, x.semester_ke FROM laporan_akademik x JOIN periode_akademik xp ON xp.id = x.periode_id
                        WHERE x.penerima_id = pb.id AND x.status = 'disetujui' ORDER BY xp.tanggal_mulai DESC LIMIT 1) la ON true
     LEFT JOIN LATERAL (SELECT x.ipk, x.ips FROM status_semester x JOIN periode_akademik xp ON xp.id = x.periode_id
                        WHERE x.mahasiswa_id = m.id AND x.ipk IS NOT NULL ORDER BY xp.tanggal_mulai DESC LIMIT 1) sia ON true
     LEFT JOIN status_semester ss ON ss.mahasiswa_id = m.id AND ss.periode_id = ${Number(periode.id)}
     LEFT JOIN v_rekap_kehadiran kh ON kh.mahasiswa_id = m.id AND kh.periode_id = ${Number(periode.id)}
     WHERE ${w.sql()} ORDER BY jb.urutan_rekap, jb.nama, f.urutan, m.nim LIMIT 5000`, w.params);
  return { rows, periode, status };
}

// kolom ekspor mengikuti format sheet rekap BAAK + data pemantauan
const KOLOM = [
  { key: (r, i) => i + 1, label: 'NO' }, { key: 'no_pendaftaran', label: 'NO PENDAFTARAN' }, { key: 'nim', label: 'NPM' }, { key: 'nama', label: 'NAMA' },
  { key: 'fakultas', label: 'FAKULTAS' }, { key: 'fak', label: 'SINGKATAN' }, { key: 'prodi', label: 'PROGRAM STUDI' }, { key: 'jenis', label: 'JENIS BEASISWA' },
  { key: 'komponen_ditanggung', label: 'KOMPONEN BIAYA YANG DITANGGUNG' }, { key: 'nominal_sponsor', label: 'JUMLAH UKT DARI SPONSOR' },
  { key: 'keterangan', label: 'KETERANGAN' }, { key: (r) => h.LABEL.krs[r.status_krs] || '', label: 'STATUS KRS' }, { key: 'no_hp', label: 'NO HP' },
  { key: 'email', label: 'EMAIL LOGIN' }, { key: 'angkatan', label: 'ANGKATAN' }, { key: (r) => h.LABEL.jalurPendek[r.jalur] || r.jalur, label: 'JALUR' },
  { key: 'nomor_sk', label: 'NO SK' }, { key: 'status', label: 'STATUS BEASISWA' }, { key: 'desil', label: 'DESIL' },
  { key: 'ipk_terakhir', label: 'IPK TERAKHIR' }, { key: 'kehadiran', label: 'KEHADIRAN PEMBINAAN (%)' },
  { key: 'total_diterima', label: 'TOTAL DICAIRKAN (Rp)' }, { key: 'catatan', label: 'CATATAN' },
];

router.get('/', wrap(async (req, res) => {
  const { rows, periode, status } = await dataPeserta(req.query, req.user);
  if (req.query.format === 'csv') return h.sendCsv(res, `data-penerima-beasiswa-${h.isoDate()}.csv`, rows, KOLOM);
  const [jenisList, prodiList, fakultasList, periodeList] = await Promise.all([
    db.query('SELECT id, nama FROM jenis_beasiswa ORDER BY nama'),
    db.query('SELECT p.id, p.nama, f.kode AS fak FROM prodi p JOIN fakultas f ON f.id = p.fakultas_id ORDER BY f.kode, p.nama'),
    db.query('SELECT id, nama FROM fakultas ORDER BY nama'),
    ak.semuaPeriode(),
  ]);
  const ringkas = {
    total: rows.length,
    dana: rows.reduce((s, r) => s + Number(r.total_diterima), 0),
    sponsor: rows.reduce((s, r) => s + Number(r.nominal_sponsor || 0), 0),
    belumKrs: rows.filter((r) => r.status_krs === 'belum').length,
    ipk: rows.filter((r) => r.ipk_terakhir).reduce((s, r, _, a) => s + Number(r.ipk_terakhir) / a.length, 0),
  };
  res.render('penerima/list', { title: 'Data peserta penerima beasiswa', rows, periode, status, ringkas, jenisList, prodiList, fakultasList, periodeList });
}));

module.exports = router;
module.exports.dataPeserta = dataPeserta;
