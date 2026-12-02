/**
 * Database referensi desil DTSEN untuk seleksi beasiswa.
 * cekbansos.kemensos.go.id tidak menyediakan API publik (formulir NIK + captcha), sehingga data diisi melalui:
 *  - impor file resmi Dinas Sosial (hasil kerja sama), - cek manual + bukti tangkapan layar, - adapter API (bila ada akses resmi).
 */
const router = require('express').Router();
const db = require('../db');
const h = require('../utils/helpers');
const where = require('../utils/where');
const config = require('../config');
const { wrap, audit, requireRole } = require('../middleware/core');
const { uploadFields, savedName } = require('../middleware/upload');
const desil = require('../services/desil');

const opsOnly = requireRole('admin', 'operator');

router.get('/', wrap(async (req, res) => {
  const q = req.query;
  const w = where()
    .add('r.desil >= ?', h.int(q.desil_min)).add('r.desil <= ?', h.int(q.desil_max))
    .add('r.kabupaten_kota ILIKE ?', q.kab && `%${q.kab}%`).add('r.kecamatan ILIKE ?', q.kec && `%${q.kec}%`)
    .add('? = ANY(r.program_bansos)', q.program).add('r.sumber = ?', q.sumber).add('r.status_verifikasi = ?', q.verifikasi)
    .add('r.nik ILIKE ? OR r.nama ILIKE ?', q.q && `%${q.q}%`);
  if (q.status === 'mahasiswa') w.raw('m.id IS NOT NULL');
  if (q.status === 'bukan') w.raw('m.id IS NULL');
  if (q.status === 'penerima') w.raw(`EXISTS (SELECT 1 FROM penerima_beasiswa pb WHERE pb.mahasiswa_id = m.id AND pb.status IN ('aktif','peringatan'))`);
  if (q.status === 'belum_penerima') w.raw(`m.id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM penerima_beasiswa pb WHERE pb.mahasiswa_id = m.id AND pb.status IN ('aktif','peringatan'))`);
  const rows = await db.query(
    `SELECT r.*, m.id AS mahasiswa_id, m.nim,
       (SELECT string_agg(jb.kode, ', ') FROM penerima_beasiswa pb JOIN jenis_beasiswa jb ON jb.id = pb.jenis_beasiswa_id
         WHERE pb.mahasiswa_id = m.id AND pb.status IN ('aktif','peringatan')) AS beasiswa
     FROM referensi_dtsen r LEFT JOIN mahasiswa m ON m.nik = r.nik
     WHERE ${w.sql()} ORDER BY r.desil NULLS LAST, r.nama LIMIT 2000`, w.params);
  if (q.format === 'csv') {
    return h.sendCsv(res, `referensi-dtsen-${h.isoDate()}.csv`, rows, [
      { key: 'nik', label: 'NIK' }, { key: 'nama', label: 'Nama' }, { key: 'desil', label: 'Desil' }, { key: 'program_bansos', label: 'Program bansos' },
      { key: 'kecamatan', label: 'Kecamatan' }, { key: 'kabupaten_kota', label: 'Kab/Kota' }, { key: 'nim', label: 'NPM' },
      { key: 'beasiswa', label: 'Beasiswa aktif' }, { key: 'sumber', label: 'Sumber' }, { key: 'periode_data', label: 'Periode data' }]);
  }
  const sebaran = await db.query('SELECT desil, COUNT(*)::int AS n FROM referensi_dtsen GROUP BY desil ORDER BY desil NULLS LAST');
  res.render('dtsen/list', { title: 'Database referensi desil (DTSEN)', rows, sebaran, program: h.LABEL.program });
}));

router.get('/cek', opsOnly, wrap(async (req, res) => {
  const nik = h.str(req.query.nik);
  const ref = nik ? await desil.cariLokal(nik) : null;
  const m = nik ? await db.one('SELECT id, nim, nama, kecamatan, kabupaten_kota, provinsi FROM mahasiswa WHERE nik = $1', [nik]) : null;
  res.render('dtsen/cek', { title: 'Cek & catat desil', nik, ref, m, cekbansos: desil.CEKBANSOS_URL, bps: desil.CEK_DTSEN_BPS_URL,
    apiAktif: config.desil.provider === 'api' && !!config.desil.apiUrl, hasilApi: null, program: h.LABEL.program });
}));

router.post('/cek/api', opsOnly, wrap(async (req, res) => {
  const nik = h.str(req.body.nik);
  if (!/^\d{16}$/.test(nik || '')) throw h.fail('NIK harus 16 digit.');
  const hasil = await desil.cariApi(nik);
  if (hasil && hasil.desil) {
    await desil.simpan({ ...hasil, nik, nama: hasil.nama || nik, sumber: 'api_integrasi', tanggal_cek: h.isoDate(), status_verifikasi: 'valid' }, req.user.id);
    req.flash('success', `Data API tersimpan: desil ${hasil.desil}.`);
  } else req.flash('warning', 'NIK tidak ditemukan pada layanan API.');
  res.redirect(`/dtsen/cek?nik=${nik}`);
}));

router.post('/cek', opsOnly, uploadFields([{ name: 'bukti' }]), wrap(async (req, res) => {
  const b = req.body;
  if (!/^\d{16}$/.test(b.nik || '')) throw h.fail('NIK harus 16 digit.');
  if (!h.str(b.nama)) throw h.fail('Nama wajib diisi.');
  const lama = await desil.cariLokal(b.nik);
  const bukti = savedName(req, 'bukti') || (lama && lama.bukti_file);
  const terdaftar = b.terdaftar !== 'tidak';
  if (terdaftar && !h.int(b.desil)) throw h.fail('Isi desil sesuai hasil cek, atau pilih "tidak terdaftar".');
  await desil.simpan({
    nik: b.nik, nama: h.str(b.nama), desil: terdaftar ? h.int(b.desil) : null, program_bansos: h.toArray(b.program),
    kecamatan: h.str(b.kecamatan), kabupaten_kota: h.str(b.kabupaten_kota), provinsi: h.str(b.provinsi),
    sumber: 'cek_manual', tanggal_cek: b.tanggal_cek || h.isoDate(), bukti_file: bukti, status_verifikasi: bukti ? 'valid' : 'belum',
    catatan: terdaftar ? h.str(b.catatan) : `Tidak terdaftar DTSEN. ${h.str(b.catatan) || ''}`.trim(),
  }, req.user.id);
  await audit(req, 'cek_desil_manual', 'referensi_dtsen', null, { nik: b.nik.slice(0, 6) + '…' });
  req.flash('success', 'Hasil cek desil tersimpan.' + (bukti ? '' : ' Tambahkan tangkapan layar agar berstatus valid.'));
  res.redirect(`/dtsen/cek?nik=${b.nik}`);
}));

const KOLOM = ['nik', 'no_kk', 'nama', 'jenis_kelamin', 'tanggal_lahir', 'alamat', 'desa_kelurahan', 'kecamatan', 'kabupaten_kota', 'provinsi', 'desil', 'program_bansos', 'periode_data'];
router.get('/impor', opsOnly, wrap(async (req, res) => {
  const log = await db.query(`SELECT l.*, u.nama AS oleh FROM import_log l LEFT JOIN users u ON u.id = l.diimport_oleh WHERE jenis = 'dtsen' ORDER BY id DESC LIMIT 10`);
  res.render('dtsen/impor', { title: 'Impor data DTSEN dari Dinas Sosial', kolom: KOLOM, log });
}));
router.get('/template.csv', opsOnly, (req, res) => {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="template-dtsen.csv"');
  res.send('﻿' + KOLOM.join(',') + '\r\n3201010101010001,3201010101010000,Nama Contoh,L,2006-01-01,Jl. Contoh,Pabuaran,Cibinong,Kabupaten Bogor,Jawa Barat,2,PKH|BPNT,2026-Q4\r\n');
});
router.post('/impor', opsOnly, uploadFields([{ name: 'file' }], 'csv'), wrap(async (req, res) => {
  const f = req.files && req.files.file && req.files.file[0];
  if (!f) throw h.fail('Pilih file CSV.');
  const rows = h.parseCsv(f.buffer.toString('utf8'));
  let ok = 0; const errors = [];
  for (const [i, r] of rows.entries()) {
    try {
      const nik = String(r.nik || '').replace(/\D/g, '');
      if (nik.length !== 16) throw new Error('NIK harus 16 digit');
      const d = h.int(r.desil);
      if (d !== null && (d < 1 || d > 10)) throw new Error('desil harus 1-10');
      await desil.simpan({ ...r, nik, desil: d, sumber: 'import_dinsos', status_verifikasi: 'valid', tanggal_lahir: h.str(r.tanggal_lahir),
        jenis_kelamin: h.str(r.jenis_kelamin) ? r.jenis_kelamin.slice(0, 1).toUpperCase() : null }, req.user.id);
      ok++;
    } catch (e) { errors.push({ baris: i + 2, error: e.message }); }
  }
  await db.query('INSERT INTO import_log (jenis, nama_file, jumlah_baris, berhasil, gagal, error_detail, diimport_oleh) VALUES ($1,$2,$3,$4,$5,$6,$7)',
    ['dtsen', f.originalname, rows.length, ok, errors.length, JSON.stringify(errors.slice(0, 200)), req.user.id]);
  req.flash(errors.length ? 'warning' : 'success', `Impor DTSEN: ${ok} berhasil, ${errors.length} gagal.`);
  res.redirect('/dtsen/impor');
}));

router.get('/integrasi', wrap(async (req, res) => {
  const stat = await db.query('SELECT sumber, COUNT(*)::int AS n FROM referensi_dtsen GROUP BY 1');
  const cakupan = await db.one(
    `SELECT COUNT(DISTINCT pb.mahasiswa_id)::int AS penerima, COUNT(DISTINCT pb.mahasiswa_id) FILTER (WHERE m.nik IS NOT NULL)::int AS punya_nik,
            COUNT(DISTINCT pb.mahasiswa_id) FILTER (WHERE r.desil IS NOT NULL)::int AS punya_desil
     FROM penerima_beasiswa pb JOIN mahasiswa m ON m.id = pb.mahasiswa_id LEFT JOIN referensi_dtsen r ON r.nik = m.nik
     WHERE pb.status IN ('aktif','peringatan')`);
  res.render('dtsen/integrasi', { title: 'Integrasi data desil', stat, cakupan, provider: config.desil.provider, apiUrl: config.desil.apiUrl,
    cekbansos: desil.CEKBANSOS_URL, bps: desil.CEK_DTSEN_BPS_URL });
}));

module.exports = router;
