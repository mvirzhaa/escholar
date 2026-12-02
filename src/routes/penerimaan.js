const router = require('express').Router();
const db = require('../db');
const h = require('../utils/helpers');
const where = require('../utils/where');
const { wrap, audit, notify, requireRole } = require('../middleware/core');
const { uploadFields, savedName } = require('../middleware/upload');
const ak = require('../services/akademik');
const pengajuan = require('../services/pengajuan');
const mhsSvc = require('../services/mahasiswa');
const desil = require('../services/desil');

const opsOnly = requireRole('admin', 'operator');

// ------------------------------------------------------------------ Daftar pengajuan
router.get('/', wrap(async (req, res) => {
  const q = req.query;
  const status = q.status === undefined ? 'proses' : q.status;
  const w = where()
    .add('pj.jenis_beasiswa_id = ?', q.jenis)
    .add('pj.jalur = ?', q.jalur)
    .add('pj.periode_id = ?', q.periode)
    .add('m.nim ILIKE ? OR m.nama ILIKE ?', q.q && `%${q.q}%`);
  if (status === 'proses') w.raw(`pj.status IN ('diajukan','diverifikasi','cadangan')`);
  else w.add('pj.status = ?', status);
  const rows = await db.query(
    `SELECT pj.*, m.nim, m.nama, m.angkatan, p.nama AS prodi, jb.nama AS jenis, jb.kode AS jenis_kode, per.nama AS periode,
            u.nama AS perekomendasi
     FROM pengajuan_beasiswa pj JOIN mahasiswa m ON m.id = pj.mahasiswa_id JOIN prodi p ON p.id = m.prodi_id
     JOIN jenis_beasiswa jb ON jb.id = pj.jenis_beasiswa_id JOIN periode_akademik per ON per.id = pj.periode_id
     LEFT JOIN users u ON u.id = pj.rekomendasi_oleh
     WHERE ${w.sql()} ORDER BY jb.nama, pj.skor DESC NULLS LAST, pj.created_at LIMIT 500`, w.params);
  const kuota = await db.query(
    `SELECT jb.id, jb.nama, jb.kuota,
       (SELECT COUNT(*) FROM penerima_beasiswa pb WHERE pb.jenis_beasiswa_id = jb.id AND pb.status IN ('aktif','peringatan'))::int AS terisi,
       (SELECT COUNT(*) FROM pengajuan_beasiswa x WHERE x.jenis_beasiswa_id = jb.id AND x.status IN ('diajukan','diverifikasi'))::int AS antre,
       (SELECT COUNT(*) FROM pengajuan_beasiswa x WHERE x.jenis_beasiswa_id = jb.id AND x.status = 'cadangan')::int AS cadangan
     FROM jenis_beasiswa jb WHERE jb.aktif ORDER BY jb.nama`);
  res.render('penerimaan/list', { title: 'Pengajuan beasiswa', rows, kuota, status, jenisList: kuota, periodeList: await ak.semuaPeriode() });
}));

// ------------------------------------------------------------------ Input jalur PMB
router.get('/pmb/baru', opsOnly, wrap(async (req, res) => {
  const jenis = await db.query('SELECT * FROM jenis_beasiswa WHERE aktif AND terima_jalur_pmb ORDER BY nama');
  const prodi = await db.query('SELECT p.*, f.kode AS fak FROM prodi p JOIN fakultas f ON f.id = p.fakultas_id ORDER BY f.kode, p.nama');
  res.render('penerimaan/pmb-form', { title: 'Input pengajuan jalur PMB', jenis, prodi, periode: await ak.periodeAktif(),
    m: { angkatan: new Date().getFullYear() }, cekbansos: desil.CEKBANSOS_URL });
}));

router.post('/pmb/baru', opsOnly, uploadFields([{ name: 'berkas' }]), wrap(async (req, res) => {
  const b = req.body;
  const periode = await ak.periodeAktif();
  const pj = await db.tx(async (c) => {
    let m = h.str(b.nim) ? await c.one('SELECT * FROM mahasiswa WHERE nim = $1', [h.str(b.nim)]) : null;
    if (!m) {
      if (b.mode === 'lama') throw h.fail(`NIM ${b.nim} tidak ditemukan.`);
      m = await mhsSvc.create(c, mhsSvc.fromInput(b));
    }
    // simpan juga hasil cek manual desil ke database referensi
    if (h.int(b.desil) && m.nik && b.sumber_desil === 'cek_manual') {
      const ada = await c.one('SELECT 1 AS x FROM referensi_dtsen WHERE nik = $1', [m.nik]);
      if (!ada) await desil.simpan({ nik: m.nik, nama: m.nama, desil: h.int(b.desil), sumber: 'cek_manual', tanggal_cek: h.isoDate(),
        kecamatan: m.kecamatan, kabupaten_kota: m.kabupaten_kota, provinsi: m.provinsi, status_verifikasi: 'valid' }, req.user.id, c);
    }
    return pengajuan.buat(c, {
      mahasiswa: m, jenisId: b.jenis_beasiswa_id, periodeId: periode.id, jalur: 'PMB',
      desil: h.int(b.desil), sumberDesil: b.sumber_desil, alasan: h.str(b.alasan), berkas: savedName(req, 'berkas'), userId: req.user.id,
    });
  });
  await audit(req, 'pengajuan_pmb', 'pengajuan_beasiswa', pj.id);
  req.flash('success', 'Pengajuan jalur PMB tersimpan.');
  res.redirect(`/penerimaan/${pj.id}`);
}));

// ------------------------------------------------------------------ Impor PMB (CSV)
const KOLOM_PMB = ['nim', 'nama', 'nik', 'kode_prodi', 'angkatan', 'jenis_kelamin', 'email', 'no_hp', 'alamat', 'kecamatan',
  'kabupaten_kota', 'provinsi', 'pekerjaan_ortu', 'penghasilan_ortu', 'jumlah_tanggungan', 'nilai_rata_rapor', 'kode_beasiswa', 'desil', 'alasan'];

router.get('/pmb/impor', opsOnly, wrap(async (req, res) => {
  const log = await db.query(`SELECT l.*, u.nama AS oleh FROM import_log l LEFT JOIN users u ON u.id = l.diimport_oleh WHERE jenis = 'pmb' ORDER BY id DESC LIMIT 10`);
  res.render('penerimaan/pmb-impor', { title: 'Impor data calon penerima jalur PMB', kolom: KOLOM_PMB, log });
}));

router.get('/pmb/template.csv', opsOnly, (req, res) => {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="template-impor-pmb.csv"');
  res.send('﻿' + KOLOM_PMB.join(',') + '\r\n'
    + '261106040999,Contoh Mahasiswa,3201010101080099,FTS-TI,2026,L,contoh@mail.com,08123456789,Jl. Mawar 1,Cibinong,Kabupaten Bogor,Jawa Barat,Buruh,1500000,4,87.5,KIPK,2,Yatim\r\n');
});

router.post('/pmb/impor', opsOnly, uploadFields([{ name: 'file' }], 'csv'), wrap(async (req, res) => {
  const f = req.files && req.files.file && req.files.file[0];
  if (!f) throw h.fail('Pilih file CSV.');
  const rows = h.parseCsv(f.buffer.toString('utf8'));
  const periode = await ak.periodeAktif();
  const prodi = Object.fromEntries((await db.query('SELECT id, kode FROM prodi')).map((p) => [p.kode.toUpperCase(), p.id]));
  const jenis = Object.fromEntries((await db.query('SELECT id, kode FROM jenis_beasiswa')).map((j) => [j.kode.toUpperCase(), j.id]));
  let ok = 0; const errors = [];
  for (const [i, r] of rows.entries()) {
    try {
      await db.tx(async (c) => {
        const prodiId = prodi[(r.kode_prodi || '').toUpperCase()];
        const jenisId = jenis[(r.kode_beasiswa || '').toUpperCase()];
        if (!prodiId) throw new Error(`kode_prodi "${r.kode_prodi}" tidak dikenal`);
        if (!jenisId) throw new Error(`kode_beasiswa "${r.kode_beasiswa}" tidak dikenal`);
        let m = await c.one('SELECT * FROM mahasiswa WHERE nim = $1', [r.nim]);
        if (!m) m = await mhsSvc.create(c, mhsSvc.fromInput({ ...r, prodi_id: prodiId }));
        await pengajuan.buat(c, { mahasiswa: m, jenisId, periodeId: periode.id, jalur: 'PMB', desil: h.int(r.desil),
          sumberDesil: 'cek_manual', alasan: r.alasan, userId: req.user.id });
      });
      ok++;
    } catch (e) { errors.push({ baris: i + 2, nim: r.nim, error: e.message }); }
  }
  await db.query('INSERT INTO import_log (jenis, nama_file, jumlah_baris, berhasil, gagal, error_detail, diimport_oleh) VALUES ($1,$2,$3,$4,$5,$6,$7)',
    ['pmb', f.originalname, rows.length, ok, errors.length, JSON.stringify(errors), req.user.id]);
  await audit(req, 'impor_pmb', 'import_log', null, { ok, gagal: errors.length });
  req.flash(errors.length ? 'warning' : 'success', `Impor selesai: ${ok} berhasil, ${errors.length} gagal.`
    + (errors.length ? ' ' + errors.slice(0, 5).map((e) => `Baris ${e.baris}: ${e.error}`).join('; ') : ''));
  res.redirect('/penerimaan/pmb/impor');
}));

// ------------------------------------------------------------------ Detail & keputusan
async function loadDetail(id) {
  return db.one(
    `SELECT pj.*, m.nim, m.nama, m.nik, m.angkatan, m.penghasilan_ortu, m.jumlah_tanggungan, m.nilai_rata_rapor, m.pekerjaan_ortu,
            m.kecamatan, m.kabupaten_kota, m.status_akademik, p.nama AS prodi, f.nama AS fakultas,
            jb.nama AS jenis, per.nama AS periode, u.nama AS perekomendasi, v.nama AS verifikator, d.nama AS pemutus,
            r.desil AS ref_desil, r.program_bansos, r.sumber AS ref_sumber, r.periode_data AS ref_periode, r.bukti_file AS ref_bukti
     FROM pengajuan_beasiswa pj JOIN mahasiswa m ON m.id = pj.mahasiswa_id
     JOIN prodi p ON p.id = m.prodi_id JOIN fakultas f ON f.id = p.fakultas_id
     JOIN jenis_beasiswa jb ON jb.id = pj.jenis_beasiswa_id JOIN periode_akademik per ON per.id = pj.periode_id
     LEFT JOIN users u ON u.id = pj.rekomendasi_oleh LEFT JOIN users v ON v.id = pj.diverifikasi_oleh
     LEFT JOIN users d ON d.id = pj.diputuskan_oleh LEFT JOIN referensi_dtsen r ON r.nik = m.nik
     WHERE pj.id = $1`, [id]);
}

router.get('/:id(\\d+)', wrap(async (req, res) => {
  const pj = await loadDetail(req.params.id);
  if (!pj) throw h.fail('Pengajuan tidak ditemukan');
  const cek = await pengajuan.kelayakan(pj);
  const skor = ak.hitungSkor({ desil: pj.desil, ipk: pj.ipk_terakhir, rapor: pj.nilai_rata_rapor, tanggungan: pj.jumlah_tanggungan });
  const peringkat = await db.one(
    `SELECT COUNT(*)::int + 1 AS r FROM pengajuan_beasiswa WHERE jenis_beasiswa_id = $1 AND status IN ('diajukan','diverifikasi','cadangan') AND skor > $2`,
    [pj.jenis_beasiswa_id, pj.skor || 0]);
  res.render('penerimaan/detail', { title: `Pengajuan #${pj.id}`, pj, cek, skor, peringkat: peringkat.r, cekbansos: desil.CEKBANSOS_URL });
}));

router.post('/:id(\\d+)/aksi', opsOnly, wrap(async (req, res) => {
  const { aksi } = req.body;
  const id = +req.params.id;
  const pj = await db.one('SELECT pj.*, m.user_id, m.nama FROM pengajuan_beasiswa pj JOIN mahasiswa m ON m.id = pj.mahasiswa_id WHERE pj.id = $1', [id]);
  if (!pj) throw h.fail('Pengajuan tidak ditemukan');
  const catatan = h.str(req.body.catatan);

  if (aksi === 'verifikasi' || aksi === 'cadangan') {
    if (!['diajukan', 'diverifikasi'].includes(pj.status)) throw h.fail('Status pengajuan tidak dapat diubah.');
    await db.query(
      `UPDATE pengajuan_beasiswa SET status = $1, catatan_verifikasi = COALESCE($2, catatan_verifikasi),
         diverifikasi_oleh = $3, diverifikasi_at = now() WHERE id = $4`, [aksi === 'verifikasi' ? 'diverifikasi' : 'cadangan', catatan, req.user.id, id]);
    req.flash('success', aksi === 'verifikasi' ? 'Pengajuan terverifikasi.' : 'Pengajuan ditetapkan sebagai cadangan (daftar pengganti).');
  } else if (aksi === 'setujui') {
    if (!h.str(req.body.nomor_sk)) throw h.fail('Nomor SK penetapan wajib diisi.');
    const { penerima } = await db.tx((c) => pengajuan.setujui(c, id, { nomorSk: h.str(req.body.nomor_sk), tanggalSk: req.body.tanggal_sk || null, userId: req.user.id }));
    await notify(pj.user_id, 'Selamat! Anda ditetapkan sebagai penerima beasiswa', `Pengajuan beasiswa Anda disetujui (SK ${req.body.nomor_sk}). Lengkapi data rekening di menu Profil.`, '/mhs');
    if (pj.rekomendasi_oleh) await notify(pj.rekomendasi_oleh, 'Rekomendasi disetujui', `Rekomendasi untuk ${pj.nama} disetujui.`, '/rekomendasi');
    await audit(req, 'setujui_pengajuan', 'penerima_beasiswa', penerima.id, { pengajuan: id });
    req.flash('success', 'Pengajuan disetujui. Mahasiswa kini tercatat sebagai penerima beasiswa.');
  } else if (aksi === 'tolak') {
    if (!catatan) throw h.fail('Alasan penolakan wajib diisi.');
    if (!['diajukan', 'diverifikasi', 'cadangan'].includes(pj.status)) throw h.fail('Status pengajuan tidak dapat diubah.');
    await db.query(`UPDATE pengajuan_beasiswa SET status = 'ditolak', catatan_verifikasi = $1, diputuskan_oleh = $2, diputuskan_at = now() WHERE id = $3`,
      [catatan, req.user.id, id]);
    await notify(pj.user_id, 'Pengajuan beasiswa tidak disetujui', catatan, '/mhs');
    if (pj.rekomendasi_oleh) await notify(pj.rekomendasi_oleh, 'Rekomendasi tidak disetujui', `${pj.nama}: ${catatan}`, '/rekomendasi');
    req.flash('warning', 'Pengajuan ditolak.');
  } else throw h.fail('Aksi tidak dikenal.');
  await audit(req, `pengajuan_${aksi}`, 'pengajuan_beasiswa', id, { catatan });
  res.redirect(`/penerimaan/${id}`);
}));

module.exports = router;
