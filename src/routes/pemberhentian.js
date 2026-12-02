/**
 * Monitoring penerima, surat peringatan, pemberhentian & pergantian penerima beasiswa.
 *
 * Prosedur pemberhentian:
 *  1. Sistem menandai penerima bermasalah (IPK < syarat, belum KRS, kehadiran pembinaan kurang,
 *     laporan tidak masuk, status SIAKAD non-aktif/cuti).
 *  2. Operator memberi Surat Peringatan (SP1 -> SP2 -> SP3) - status penerima menjadi "peringatan".
 *  3. Operator / Wadek III mengusulkan pemberhentian (alasan + bukti).
 *  4. Operator/Admin memutuskan: disetujui (SK, tanggal efektif) atau ditolak.
 *     Disetujui -> penerima "dihentikan"/"selesai", pencairan yang belum cair dibatalkan.
 *  5. Bila perlu pengganti: pilih calon dari daftar cadangan (skor tertinggi) atau NPM langsung
 *     -> penerima baru (pengganti) dengan SK pergantian.
 */
const express = require('express');
const db = require('../db');
const h = require('../utils/helpers');
const where = require('../utils/where');
const { OPS, wrap, audit, notify, notifyRole, requireRole } = require('../middleware/core');
const { uploadFields, savedName } = require('../middleware/upload');
const ak = require('../services/akademik');
const pengajuan = require('../services/pengajuan');

const opsOnly = requireRole('admin', 'operator');
const pengusul = requireRole('admin', 'operator', 'wadek3');
const monitoring = express.Router();
const router = express.Router();

// =================================================================== MONITORING
monitoring.get('/', wrap(async (req, res) => {
  const periode = req.query.periode ? await ak.getPeriode(req.query.periode) : await ak.periodeAktif();
  const prev = periode.periode_sebelumnya_id;
  const w = where().add('pb.jenis_beasiswa_id = ?', req.query.jenis)
    .add('p.fakultas_id = ?', req.user.role === 'wadek3' ? req.user.fakultas_id : req.query.fakultas);
  const rows = await db.query(
    `WITH base AS (
       SELECT pb.id, pb.status, pb.mahasiswa_id, pb.periode_mulai_id, m.nim, m.nama, m.status_akademik, f.kode AS fakultas, p.nama AS prodi,
              jb.nama AS jenis, jb.min_ipk, jb.min_kehadiran_pembinaan, jb.wajib_krs, jb.wajib_laporan_akademik,
              la.ipk AS ipk_laporan, ss.status_krs, ss.status_smt, sp.ipk AS ipk_siakad,
              kh.persentase AS kehadiran, kh.total_kegiatan,
              lap_prev.status AS laporan_prev,
              (SELECT MAX(tingkat) FROM peringatan x WHERE x.penerima_id = pb.id) AS sp,
              EXISTS (SELECT 1 FROM pemberhentian x WHERE x.penerima_id = pb.id AND x.status = 'diusulkan') AS diusulkan
       FROM penerima_beasiswa pb
       JOIN mahasiswa m ON m.id = pb.mahasiswa_id JOIN prodi p ON p.id = m.prodi_id JOIN fakultas f ON f.id = p.fakultas_id
       JOIN jenis_beasiswa jb ON jb.id = pb.jenis_beasiswa_id AND jb.kategori = 'beasiswa'
       LEFT JOIN LATERAL (SELECT x.ipk FROM laporan_akademik x JOIN periode_akademik xp ON xp.id = x.periode_id
                          WHERE x.penerima_id = pb.id AND x.status = 'disetujui' ORDER BY xp.tanggal_mulai DESC LIMIT 1) la ON true
       LEFT JOIN status_semester ss ON ss.mahasiswa_id = m.id AND ss.periode_id = $1
       LEFT JOIN LATERAL (SELECT x.ipk FROM status_semester x JOIN periode_akademik xp ON xp.id = x.periode_id
                          WHERE x.mahasiswa_id = m.id AND x.ipk IS NOT NULL ORDER BY xp.tanggal_mulai DESC LIMIT 1) sp ON true
       LEFT JOIN v_rekap_kehadiran kh ON kh.mahasiswa_id = m.id AND kh.periode_id = $1
       LEFT JOIN laporan_akademik lap_prev ON lap_prev.penerima_id = pb.id AND lap_prev.periode_id = $2::int
       WHERE pb.status IN ('aktif','peringatan') AND ${w.sql().replace(/\$(\d+)/g, (_, n) => `$${+n + 2}`)}
     )
     SELECT * FROM base`, [periode.id, prev || null, ...w.params]);
  const masalah = [];
  for (const r of rows) {
    const isu = [];
    const ipk = r.ipk_laporan !== null && r.ipk_laporan !== undefined ? Number(r.ipk_laporan) : (r.ipk_siakad !== null && r.ipk_siakad !== undefined ? Number(r.ipk_siakad) : null);
    if (ipk !== null && ipk < Number(r.min_ipk)) isu.push(['ipk', `IPK ${ipk.toFixed(2)} < ${Number(r.min_ipk).toFixed(2)}`]);
    if (r.wajib_krs && r.status_krs === 'belum') isu.push(['krs', 'Belum KRS']);
    if (r.status_smt && ['N', 'C'].includes(r.status_smt)) isu.push(['siakad', r.status_smt === 'C' ? 'Cuti (SIAKAD)' : 'Non-aktif (SIAKAD)']);
    if (r.status_akademik !== 'aktif') isu.push(['akademik', `Status: ${r.status_akademik}`]);
    if (r.total_kegiatan > 0 && Number(r.kehadiran) < Number(r.min_kehadiran_pembinaan)) isu.push(['hadir', `Kehadiran ${Number(r.kehadiran)}%`]);
    if (prev && r.wajib_laporan_akademik && r.periode_mulai_id !== periode.id && r.laporan_prev !== 'disetujui') isu.push(['laporan', `Laporan akademik semester lalu: ${r.laporan_prev || 'belum ada'}`]);
    if (isu.length || r.status === 'peringatan') masalah.push({ ...r, ipk, isu });
  }
  const filter = req.query.isu;
  const tampil = filter ? masalah.filter((m) => m.isu.some((i) => i[0] === filter)) : masalah;
  const hitung = {};
  masalah.forEach((m) => m.isu.forEach(([k]) => { hitung[k] = (hitung[k] || 0) + 1; }));
  res.render('pemberhentian/monitoring', { title: 'Monitoring penerima beasiswa', rows: tampil, total: rows.length, hitung, periode,
    periodeList: await ak.semuaPeriode(), jenisList: await db.query(`SELECT id, nama FROM jenis_beasiswa WHERE kategori = 'beasiswa' ORDER BY urutan_rekap`),
    fakultasList: await db.query('SELECT * FROM fakultas ORDER BY urutan') });
}));

monitoring.post('/peringatan', opsOnly, wrap(async (req, res) => {
  const ids = h.toArray(req.body.ids).map(Number).filter(Boolean);
  const alasan = h.str(req.body.alasan);
  if (!ids.length || !alasan) throw h.fail('Pilih penerima dan tuliskan alasan peringatan.');
  const periode = await ak.periodeAktif();
  for (const id of ids) {
    const pb = await db.one(`SELECT pb.id, m.user_id, (SELECT COALESCE(MAX(tingkat),0) FROM peringatan x WHERE x.penerima_id = pb.id) AS sp
                             FROM penerima_beasiswa pb JOIN mahasiswa m ON m.id = pb.mahasiswa_id WHERE pb.id = $1`, [id]);
    if (!pb) continue;
    const tingkat = Math.min(pb.sp + 1, 3);
    await db.query('INSERT INTO peringatan (penerima_id, periode_id, tingkat, alasan, nomor_surat, dibuat_oleh) VALUES ($1,$2,$3,$4,$5,$6)',
      [id, periode.id, tingkat, alasan, h.str(req.body.nomor_surat), req.user.id]);
    await db.query(`UPDATE penerima_beasiswa SET status = 'peringatan' WHERE id = $1 AND status = 'aktif'`, [id]);
    await notify(pb.user_id, `Surat Peringatan ${tingkat} beasiswa`, alasan, '/mhs');
  }
  await audit(req, 'surat_peringatan', 'penerima_beasiswa', null, { ids, alasan });
  req.flash('warning', `${ids.length} surat peringatan diterbitkan.`);
  res.redirect(req.get('Referer') || '/monitoring');
}));

monitoring.post('/:id(\\d+)/pulihkan', opsOnly, wrap(async (req, res) => {
  await db.query(`UPDATE penerima_beasiswa SET status = 'aktif' WHERE id = $1 AND status = 'peringatan'`, [req.params.id]);
  await audit(req, 'pulihkan_status', 'penerima_beasiswa', +req.params.id);
  req.flash('success', 'Status penerima dipulihkan menjadi aktif.');
  res.redirect(req.get('Referer') || '/monitoring');
}));

// =================================================================== PEMBERHENTIAN
router.get('/', wrap(async (req, res) => {
  const w = where().add('x.status = ?', req.query.status)
    .add('p.fakultas_id = ?', req.user.role === 'wadek3' ? req.user.fakultas_id : req.query.fakultas);
  const rows = await db.query(
    `SELECT x.*, m.nim, m.nama, f.kode AS fakultas, jb.nama AS jenis, u.nama AS pengusul,
            pg.penerima_baru_id, mb.nim AS nim_pengganti, mb.nama AS nama_pengganti
     FROM pemberhentian x JOIN penerima_beasiswa pb ON pb.id = x.penerima_id JOIN mahasiswa m ON m.id = pb.mahasiswa_id
     JOIN prodi p ON p.id = m.prodi_id JOIN fakultas f ON f.id = p.fakultas_id JOIN jenis_beasiswa jb ON jb.id = pb.jenis_beasiswa_id
     LEFT JOIN users u ON u.id = x.diusulkan_oleh LEFT JOIN pergantian pg ON pg.pemberhentian_id = x.id
     LEFT JOIN penerima_beasiswa pbb ON pbb.id = pg.penerima_baru_id LEFT JOIN mahasiswa mb ON mb.id = pbb.mahasiswa_id
     WHERE ${w.sql()} ORDER BY x.diusulkan_at DESC LIMIT 1000`, w.params);
  res.render('pemberhentian/list', { title: 'Pemberhentian & pergantian penerima', rows });
}));

async function loadPenerima(id, user) {
  const pb = await db.one(
    `SELECT pb.*, m.nim, m.nama, m.user_id, p.fakultas_id, f.kode AS fakultas, p.nama AS prodi, jb.nama AS jenis
     FROM penerima_beasiswa pb JOIN mahasiswa m ON m.id = pb.mahasiswa_id JOIN prodi p ON p.id = m.prodi_id
     JOIN fakultas f ON f.id = p.fakultas_id JOIN jenis_beasiswa jb ON jb.id = pb.jenis_beasiswa_id WHERE pb.id = $1`, [id]);
  if (!pb) throw h.fail('Data penerima tidak ditemukan.');
  if (user.role === 'wadek3' && user.fakultas_id && pb.fakultas_id !== user.fakultas_id) throw h.fail('Penerima di luar fakultas Anda.');
  return pb;
}

router.get('/baru', pengusul, wrap(async (req, res) => {
  const pb = await loadPenerima(req.query.penerima, req.user);
  if (!['aktif', 'peringatan'].includes(pb.status)) throw h.fail('Penerima tidak aktif.');
  const sp = await db.query('SELECT * FROM peringatan WHERE penerima_id = $1 ORDER BY created_at', [pb.id]);
  res.render('pemberhentian/form', { title: 'Usulan pemberhentian beasiswa', pb, sp });
}));

router.post('/baru', pengusul, uploadFields([{ name: 'file_bukti' }]), wrap(async (req, res) => {
  const pb = await loadPenerima(req.body.penerima_id, req.user);
  if (!['aktif', 'peringatan'].includes(pb.status)) throw h.fail('Penerima tidak aktif.');
  const kat = req.body.alasan_kategori;
  if (!h.LABEL.alasanBerhenti[kat]) throw h.fail('Pilih alasan pemberhentian.');
  if (!h.str(req.body.uraian)) throw h.fail('Uraian alasan wajib diisi.');
  const x = await db.one(
    `INSERT INTO pemberhentian (penerima_id, alasan_kategori, uraian, file_bukti, perlu_pengganti, diusulkan_oleh)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [pb.id, kat, h.str(req.body.uraian), savedName(req, 'file_bukti'), h.bool(req.body.perlu_pengganti), req.user.id]);
  await notifyRole(OPS, 'Usulan pemberhentian beasiswa', `${pb.nama} (${pb.nim}) – ${h.LABEL.alasanBerhenti[kat]}`, `/pemberhentian/${x.id}`);
  await audit(req, 'usul_pemberhentian', 'pemberhentian', x.id);
  req.flash('success', 'Usulan pemberhentian dikirim.');
  res.redirect(`/pemberhentian/${x.id}`);
}));

router.get('/:id(\\d+)', wrap(async (req, res) => {
  const x = await db.one(
    `SELECT x.*, u.nama AS pengusul, d.nama AS pemutus FROM pemberhentian x LEFT JOIN users u ON u.id = x.diusulkan_oleh
     LEFT JOIN users d ON d.id = x.diputuskan_oleh WHERE x.id = $1`, [req.params.id]);
  if (!x) throw h.fail('Data tidak ditemukan.');
  const pb = await loadPenerima(x.penerima_id, req.user);
  const sp = await db.query('SELECT * FROM peringatan WHERE penerima_id = $1 ORDER BY created_at', [pb.id]);
  const pergantian = await db.one(
    `SELECT pg.*, m.nim, m.nama, jb.nama AS jenis FROM pergantian pg JOIN penerima_beasiswa pb ON pb.id = pg.penerima_baru_id
     JOIN mahasiswa m ON m.id = pb.mahasiswa_id JOIN jenis_beasiswa jb ON jb.id = pb.jenis_beasiswa_id WHERE pg.pemberhentian_id = $1`, [x.id]);
  let kandidat = []; let jenisTarget = [];
  if (x.status === 'disetujui' && x.perlu_pengganti && !pergantian && req.user.isOps) {
    jenisTarget = await db.query(
      `SELECT id, nama FROM jenis_beasiswa WHERE id = $1 OR (lower(nama) = lower($2 || ' Pengganti')) ORDER BY id <> $1`, [pb.jenis_beasiswa_id, pb.jenis]);
    kandidat = await db.query(
      `SELECT pj.*, m.nim, m.nama, f.kode AS fakultas, p.nama AS prodi FROM pengajuan_beasiswa pj JOIN mahasiswa m ON m.id = pj.mahasiswa_id
       JOIN prodi p ON p.id = m.prodi_id JOIN fakultas f ON f.id = p.fakultas_id
       WHERE pj.jenis_beasiswa_id = ANY($1::int[]) AND pj.status IN ('cadangan','diverifikasi')
       ORDER BY (pj.status = 'cadangan') DESC, pj.skor DESC NULLS LAST LIMIT 30`, [jenisTarget.map((j) => j.id)]);
  }
  res.render('pemberhentian/detail', { title: `Pemberhentian #${x.id}`, x, pb, sp, pergantian, kandidat, jenisTarget });
}));

router.post('/:id(\\d+)/putuskan', opsOnly, wrap(async (req, res) => {
  const x = await db.one('SELECT * FROM pemberhentian WHERE id = $1', [req.params.id]);
  if (!x || x.status !== 'diusulkan') throw h.fail('Usulan sudah diputuskan.');
  const pb = await loadPenerima(x.penerima_id, req.user);
  if (req.body.aksi === 'tolak') {
    if (!h.str(req.body.catatan)) throw h.fail('Tuliskan alasan penolakan.');
    await db.query(`UPDATE pemberhentian SET status = 'ditolak', diputuskan_oleh = $1, diputuskan_at = now(), catatan_keputusan = $2 WHERE id = $3`,
      [req.user.id, h.str(req.body.catatan), x.id]);
    req.flash('info', 'Usulan pemberhentian ditolak; penerima tetap aktif.');
  } else {
    const tgl = req.body.tanggal_efektif || h.isoDate();
    const selesai = ['lulus', 'masa_berakhir'].includes(x.alasan_kategori);
    await db.tx(async (c) => {
      await c.query(`UPDATE pemberhentian SET status = 'disetujui', diputuskan_oleh = $1, diputuskan_at = now(), nomor_sk = $2,
                       tanggal_efektif = $3, catatan_keputusan = $4 WHERE id = $5`, [req.user.id, h.str(req.body.nomor_sk), tgl, h.str(req.body.catatan), x.id]);
      await c.query(`UPDATE penerima_beasiswa SET status = $1, tanggal_berhenti = $2, alasan_berhenti = $3 WHERE id = $4`,
        [selesai ? 'selesai' : 'dihentikan', tgl, `${h.LABEL.alasanBerhenti[x.alasan_kategori]}: ${x.uraian}`, pb.id]);
      await c.query(`UPDATE pencairan SET status = 'ditolak', catatan = 'Dibatalkan: penerima diberhentikan' WHERE penerima_id = $1 AND status IN ('diajukan','ditunda','disetujui')`, [pb.id]);
      const st = { lulus: 'lulus', drop_out: 'drop_out', meninggal_dunia: 'meninggal' }[x.alasan_kategori];
      if (st) await c.query('UPDATE mahasiswa SET status_akademik = $1 WHERE id = $2', [st, pb.mahasiswa_id]);
    });
    await notify(pb.user_id, 'Keputusan beasiswa', `Beasiswa ${pb.jenis} Anda ${selesai ? 'telah selesai' : 'dihentikan'} per ${h.tgl(tgl)}.`, '/mhs');
    req.flash('success', x.perlu_pengganti ? 'Pemberhentian disetujui. Silakan tetapkan penerima pengganti.' : 'Pemberhentian disetujui.');
  }
  await audit(req, `pemberhentian_${req.body.aksi || 'setujui'}`, 'pemberhentian', x.id);
  res.redirect(`/pemberhentian/${x.id}`);
}));

router.post('/:id(\\d+)/ganti', opsOnly, wrap(async (req, res) => {
  const x = await db.one('SELECT * FROM pemberhentian WHERE id = $1', [req.params.id]);
  if (!x || x.status !== 'disetujui') throw h.fail('Pemberhentian belum disetujui.');
  if (await db.one('SELECT 1 AS a FROM pergantian WHERE pemberhentian_id = $1', [x.id])) throw h.fail('Pengganti sudah ditetapkan.');
  const lama = await loadPenerima(x.penerima_id, req.user);
  const jenisTarget = h.int(req.body.jenis_beasiswa_id) || lama.jenis_beasiswa_id;
  const nomorSk = h.str(req.body.nomor_sk);
  if (!nomorSk) throw h.fail('Nomor SK pergantian wajib diisi.');
  const hasil = await db.tx(async (c) => {
    let pjId = h.str(req.body.nim) ? null : h.int(req.body.pengajuan_id);
    if (!pjId) {
      const m = await c.one('SELECT * FROM mahasiswa WHERE nim = $1', [h.str(req.body.nim) || '']);
      if (!m) throw h.fail('Pilih calon dari daftar atau isi NPM mahasiswa pengganti yang terdaftar.');
      const pj = await pengajuan.buat(c, { mahasiswa: m, jenisId: jenisTarget, periodeId: (await ak.periodeAktif(c)).id,
        jalur: 'PENGGANTI', alasan: `Pengganti ${lama.nama} (${lama.nim})`, userId: req.user.id });
      pjId = pj.id;
    }
    const { penerima } = await pengajuan.setujui(c, pjId, { nomorSk, tanggalSk: req.body.tanggal_sk || h.isoDate(), userId: req.user.id,
      menggantikanId: lama.id, abaikanKuota: true });
    await c.query(`INSERT INTO pergantian (pemberhentian_id, penerima_lama_id, penerima_baru_id, pengajuan_id, nomor_sk, tanggal, catatan, dibuat_oleh)
                   VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [x.id, lama.id, penerima.id, pjId, nomorSk, req.body.tanggal_sk || h.isoDate(), h.str(req.body.catatan), req.user.id]);
    return penerima;
  });
  const mb = await db.one('SELECT user_id, nama FROM mahasiswa WHERE id = $1', [hasil.mahasiswa_id]);
  await notify(mb.user_id, 'Anda ditetapkan sebagai penerima beasiswa pengganti', `SK ${nomorSk}. Lengkapi profil & rekening.`, '/mhs');
  await audit(req, 'pergantian_penerima', 'pergantian', x.id, { penerima_baru: hasil.id });
  req.flash('success', `${mb.nama} ditetapkan sebagai penerima pengganti.`);
  res.redirect(`/pemberhentian/${x.id}`);
}));

module.exports = { router, monitoring };
