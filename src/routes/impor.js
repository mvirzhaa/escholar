const router = require('express').Router();
const db = require('../db');
const h = require('../utils/helpers');
const { wrap, audit } = require('../middleware/core');
const { uploadFields } = require('../middleware/upload');
const ak = require('../services/akademik');
const impor = require('../services/impor');

router.get('/', wrap(async (req, res) => {
  const log = await db.query(
    `SELECT l.*, u.nama AS oleh FROM import_log l LEFT JOIN users u ON u.id = l.diimport_oleh
     WHERE l.jenis = 'penerima' ORDER BY l.id DESC LIMIT 10`);
  res.render('impor/index', { title: 'Impor data penerima beasiswa', log, kolom: impor.KOLOM,
    periodeList: await ak.semuaPeriode(), periodeAktif: await ak.periodeAktif(), hasil: null });
}));

router.get('/template.csv', (req, res) => {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="template-impor-penerima.csv"');
  res.send('﻿' + impor.KOLOM.join(',') + '\r\n'
    + '261106040999,4102660999,Contoh Mahasiswa,L,REGULER_A,FTS,Fakultas Teknik dan Sains,Teknik Informatika,2026,Beasiswa KIP Kuliah,'
    + 'Bebas Seluruh Biaya Pendidikan,8000000,Dana beasiswa disalurkan melalui rekening Universitas,,MABA,sudah,081234567890,contoh@student.uika-bogor.ac.id,,,,,,\r\n');
});

router.post('/', uploadFields([{ name: 'file' }], 'csv'), wrap(async (req, res) => {
  const f = req.files && req.files.file && req.files.file[0];
  if (!f) throw h.fail('Pilih file CSV.');
  const rows = h.parseCsv(f.buffer.toString('utf8'));
  if (!rows.length) throw h.fail('File kosong atau format tidak dikenali.');
  const periodeId = h.int(req.body.periode_id) || (await ak.periodeAktif()).id;
  const hasil = await impor.imporPenerima(rows, { periodeId, userId: req.user.id, namaFile: f.originalname });
  await audit(req, 'impor_penerima', 'import_log', null, { file: f.originalname, total: hasil.total, gagal: hasil.errors.length });
  const log = await db.query(
    `SELECT l.*, u.nama AS oleh FROM import_log l LEFT JOIN users u ON u.id = l.diimport_oleh
     WHERE l.jenis = 'penerima' ORDER BY l.id DESC LIMIT 10`);
  res.render('impor/index', { title: 'Hasil impor data penerima', log, kolom: impor.KOLOM, hasil,
    periodeList: await ak.semuaPeriode(), periodeAktif: await ak.getPeriode(periodeId) });
}));

module.exports = router;
