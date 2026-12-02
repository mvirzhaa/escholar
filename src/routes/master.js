const router = require('express').Router();
const db = require('../db');
const h = require('../utils/helpers');
const { wrap, audit } = require('../middleware/core');

// =========================================================== JENIS BEASISWA
router.get('/jenis', wrap(async (req, res) => {
  const rows = await db.query(
    `SELECT jb.*,
       (SELECT COUNT(*) FROM penerima_beasiswa pb WHERE pb.jenis_beasiswa_id = jb.id AND pb.status IN ('aktif','peringatan'))::int AS terisi,
       (SELECT COALESCE(SUM(nominal),0) FROM komponen_beasiswa k WHERE k.jenis_beasiswa_id = jb.id) AS nominal
     FROM jenis_beasiswa jb ORDER BY jb.aktif DESC, jb.urutan_rekap, jb.nama`);
  res.render('master/jenis-list', { title: 'Jenis beasiswa', rows });
}));

router.get('/jenis/baru', (req, res) => {
  res.render('master/jenis-form', { title: 'Tambah jenis beasiswa', j: { kategori: 'beasiswa', mekanisme_penyaluran: 'rekening_universitas', urutan_rekap: 99, wajib_laporan_tagihan: true, wajib_krs: true, aktif: true, terima_jalur_pmb: true, terima_jalur_rekomendasi: true, wajib_laporan_akademik: true, wajib_laporan_keuangan: true, min_ipk: 2.75, min_kehadiran_pembinaan: 75, durasi_semester: 8, kuota: 10, skema_pencairan: 'semesteran', sumber_dana: 'pemerintah' }, komponen: [] });
});

router.get('/jenis/:id', wrap(async (req, res) => {
  const j = await db.one('SELECT * FROM jenis_beasiswa WHERE id = $1', [req.params.id]);
  if (!j) throw h.fail('Jenis beasiswa tidak ditemukan');
  const komponen = await db.query('SELECT * FROM komponen_beasiswa WHERE jenis_beasiswa_id = $1 ORDER BY urutan, id', [j.id]);
  res.render('master/jenis-form', { title: `Ubah: ${j.nama}`, j, komponen });
}));

function jenisFromBody(b) {
  const d = {
    kode: (h.str(b.kode) || '').toUpperCase(), nama: h.str(b.nama), deskripsi: h.str(b.deskripsi),
    sumber_dana: b.sumber_dana, penyelenggara: h.str(b.penyelenggara), skema_pencairan: b.skema_pencairan,
    kuota: h.int(b.kuota, 0), durasi_semester: h.int(b.durasi_semester, 8), min_ipk: h.dec(b.min_ipk, 0),
    max_desil: h.int(b.max_desil), min_kehadiran_pembinaan: h.dec(b.min_kehadiran_pembinaan, 0),
    wajib_laporan_akademik: h.bool(b.wajib_laporan_akademik), wajib_laporan_keuangan: h.bool(b.wajib_laporan_keuangan),
    terima_jalur_pmb: h.bool(b.terima_jalur_pmb), terima_jalur_rekomendasi: h.bool(b.terima_jalur_rekomendasi), aktif: h.bool(b.aktif),
    grup: h.str(b.grup) ? b.grup.trim().toUpperCase() : null, kategori: b.kategori === 'afirmasi' ? 'afirmasi' : 'beasiswa',
    urutan_rekap: h.int(b.urutan_rekap, 99), mekanisme_penyaluran: b.mekanisme_penyaluran,
    komponen_ditanggung_default: h.str(b.komponen_ditanggung_default), judul_sk: h.str(b.judul_sk),
    wajib_laporan_tagihan: h.bool(b.wajib_laporan_tagihan), wajib_krs: h.bool(b.wajib_krs),
  };
  if (!d.kode || !d.nama) throw h.fail('Kode dan nama wajib diisi.');
  if (!d.terima_jalur_pmb && !d.terima_jalur_rekomendasi) throw h.fail('Minimal satu jalur penerimaan harus dibuka.');
  const nama = h.toArray(b['k_nama[]'] || b.k_nama), nominal = h.toArray(b['k_nominal[]'] || b.k_nominal), ke = h.toArray(b['k_ke[]'] || b.k_ke);
  const komponen = nama.map((n, i) => ({ nama: h.str(n), nominal: h.num(nominal[i], 0), dibayar_ke: ke[i] === 'kampus' ? 'kampus' : 'mahasiswa' }))
    .filter((k) => k.nama);
  if (!komponen.length && d.kategori === 'beasiswa') throw h.fail('Tambahkan minimal satu komponen dana (mis. UKT dari sponsor / biaya hidup).');
  return { d, komponen };
}

async function simpanJenis(req, id) {
  const { d, komponen } = jenisFromBody(req.body);
  const cols = Object.keys(d);
  return db.tx(async (c) => {
    let row;
    if (id) {
      row = await c.one(`UPDATE jenis_beasiswa SET ${cols.map((k, i) => `${k} = $${i + 1}`).join(', ')} WHERE id = $${cols.length + 1} RETURNING *`,
        [...Object.values(d), id]);
      await c.query('DELETE FROM komponen_beasiswa WHERE jenis_beasiswa_id = $1', [id]);
    } else {
      row = await c.one(`INSERT INTO jenis_beasiswa (${cols.join(',')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(',')}) RETURNING *`, Object.values(d));
    }
    for (const [i, k] of komponen.entries()) {
      await c.query('INSERT INTO komponen_beasiswa (jenis_beasiswa_id, nama, nominal, dibayar_ke, urutan) VALUES ($1,$2,$3,$4,$5)',
        [row.id, k.nama, k.nominal, k.dibayar_ke, i + 1]);
    }
    return row;
  });
}

router.post('/jenis/baru', wrap(async (req, res) => {
  const row = await simpanJenis(req, null);
  await audit(req, 'tambah_jenis_beasiswa', 'jenis_beasiswa', row.id, { kode: row.kode });
  req.flash('success', `Jenis beasiswa ${row.nama} ditambahkan.`);
  res.redirect('/master/jenis');
}));
router.post('/jenis/:id', wrap(async (req, res) => {
  const row = await simpanJenis(req, req.params.id);
  await audit(req, 'ubah_jenis_beasiswa', 'jenis_beasiswa', row.id);
  req.flash('success', `Jenis beasiswa ${row.nama} disimpan. Perubahan nominal berlaku untuk pencairan berikutnya.`);
  res.redirect('/master/jenis');
}));

// =========================================================== PERIODE
router.get('/periode', wrap(async (req, res) => {
  const rows = await db.query('SELECT * FROM periode_akademik ORDER BY tanggal_mulai DESC');
  res.render('master/periode', { title: 'Periode akademik', rows });
}));
router.post('/periode', wrap(async (req, res) => {
  const b = req.body;
  if (!/^\d{4}[12]$/.test(b.kode || '')) throw h.fail('Kode periode 5 digit: tahun + 1 (ganjil) / 2 (genap), mis. 20261.');
  await db.query('INSERT INTO periode_akademik (kode, nama, tanggal_mulai, tanggal_selesai) VALUES ($1,$2,$3,$4)',
    [b.kode, h.str(b.nama), b.tanggal_mulai, b.tanggal_selesai]);
  req.flash('success', 'Periode ditambahkan.');
  res.redirect('/master/periode');
}));
router.post('/periode/:id/aktif', wrap(async (req, res) => {
  await db.tx(async (c) => {
    await c.query('UPDATE periode_akademik SET aktif = false WHERE aktif');
    await c.query('UPDATE periode_akademik SET aktif = true WHERE id = $1', [req.params.id]);
  });
  await audit(req, 'set_periode_aktif', 'periode_akademik', +req.params.id);
  req.flash('success', 'Periode aktif diperbarui.');
  res.redirect('/master/periode');
}));

// =========================================================== FAKULTAS & PRODI
router.get('/prodi', wrap(async (req, res) => {
  const fakultas = await db.query('SELECT * FROM fakultas ORDER BY nama');
  const prodi = await db.query('SELECT p.*, f.nama AS fakultas FROM prodi p JOIN fakultas f ON f.id = p.fakultas_id ORDER BY f.nama, p.nama');
  res.render('master/prodi', { title: 'Fakultas & program studi', fakultas, prodi });
}));
router.post('/fakultas', wrap(async (req, res) => {
  await db.query('INSERT INTO fakultas (kode, nama) VALUES ($1,$2)', [(h.str(req.body.kode) || '').toUpperCase(), h.str(req.body.nama)]);
  req.flash('success', 'Fakultas ditambahkan.');
  res.redirect('/master/prodi');
}));
router.post('/prodi', wrap(async (req, res) => {
  await db.query('INSERT INTO prodi (fakultas_id, kode, nama, jenjang) VALUES ($1,$2,$3,$4)',
    [req.body.fakultas_id, (h.str(req.body.kode) || '').toUpperCase(), h.str(req.body.nama), req.body.jenjang || 'S1']);
  req.flash('success', 'Program studi ditambahkan.');
  res.redirect('/master/prodi');
}));

// =========================================================== PENGGUNA
router.get('/users', wrap(async (req, res) => {
  const rows = await db.query(
    `SELECT u.*, f.nama AS fakultas FROM users u LEFT JOIN fakultas f ON f.id = u.fakultas_id
     WHERE u.role <> 'mahasiswa' ORDER BY u.role, u.nama`);
  const fakultas = await db.query('SELECT * FROM fakultas ORDER BY nama');
  res.render('master/users', { title: 'Pengguna', rows, fakultas });
}));
router.post('/users', wrap(async (req, res) => {
  const b = req.body;
  if (!['admin', 'operator', 'wadek3', 'pembina', 'pimpinan'].includes(b.role)) throw h.fail('Peran tidak valid.');
  if (b.role === 'wadek3' && !b.fakultas_id) throw h.fail('Wakil Dekan III harus memiliki fakultas.');
  if (!b.password || b.password.length < 8) throw h.fail('Password awal minimal 8 karakter.');
  const u = await db.one(
    `INSERT INTO users (username, password_hash, nama, email, role, fakultas_id, wajib_ganti_password)
     VALUES ($1,$2,$3,$4,$5,$6,true) RETURNING id`,
    [h.str(b.username), h.hashPassword(b.password), h.str(b.nama), h.str(b.email), b.role, b.role === 'wadek3' ? b.fakultas_id : null]);
  await audit(req, 'tambah_user', 'users', u.id, { role: b.role });
  req.flash('success', 'Pengguna ditambahkan. Pengguna wajib mengganti password saat login pertama.');
  res.redirect('/master/users');
}));
router.post('/users/:id/toggle', wrap(async (req, res) => {
  if (+req.params.id === req.user.id) throw h.fail('Tidak dapat menonaktifkan akun sendiri.');
  await db.query('UPDATE users SET aktif = NOT aktif WHERE id = $1', [req.params.id]);
  req.flash('success', 'Status pengguna diperbarui.');
  res.redirect(req.get('Referer') || '/master/users');
}));
router.post('/users/:id/reset', wrap(async (req, res) => {
  const pw = h.randomToken(10);
  await db.query('UPDATE users SET password_hash = $1, wajib_ganti_password = true WHERE id = $2', [h.hashPassword(pw), req.params.id]);
  await audit(req, 'reset_password', 'users', +req.params.id);
  req.flash('warning', `Password baru: ${pw} — sampaikan ke pengguna secara langsung. Pengguna wajib menggantinya saat login.`);
  res.redirect(req.get('Referer') || '/master/users');
}));

// =========================================================== SK BEASISWA PER PERIODE
const { uploadFields, savedName } = require('../middleware/upload');
const ak = require('../services/akademik');
router.get('/sk', wrap(async (req, res) => {
  const periode = req.query.periode ? await ak.getPeriode(req.query.periode) : await ak.periodeAktif();
  const rows = await db.query(
    `SELECT jb.id AS jenis_id, jb.nama, jb.judul_sk, jb.grup, sk.*,
       (SELECT COUNT(*) FROM v_penerima_periode vp WHERE vp.jenis_beasiswa_id = jb.id AND vp.periode_id = $1)::int AS penerima
     FROM jenis_beasiswa jb LEFT JOIN sk_beasiswa sk ON sk.jenis_beasiswa_id = jb.id AND sk.periode_id = $1
     WHERE jb.aktif ORDER BY jb.urutan_rekap, jb.nama`, [periode.id]);
  res.render('master/sk', { title: 'SK penetapan beasiswa', rows, periode, periodeList: await ak.semuaPeriode() });
}));
router.post('/sk', uploadFields([{ name: 'file_sk' }]), wrap(async (req, res) => {
  const b = req.body;
  if (!['draft', 'terbit', 'perbarui'].includes(b.status)) throw h.fail('Status SK tidak valid.');
  await db.query(
    `INSERT INTO sk_beasiswa (jenis_beasiswa_id, periode_id, nomor_sk, tanggal_sk, status, file_sk, catatan) VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (jenis_beasiswa_id, periode_id) DO UPDATE SET nomor_sk = EXCLUDED.nomor_sk, tanggal_sk = EXCLUDED.tanggal_sk,
       status = EXCLUDED.status, file_sk = COALESCE(EXCLUDED.file_sk, sk_beasiswa.file_sk), catatan = EXCLUDED.catatan`,
    [b.jenis_beasiswa_id, b.periode_id, h.str(b.nomor_sk), b.tanggal_sk || null, b.status, savedName(req, 'file_sk'), h.str(b.catatan)]);
  if (h.bool(b.terapkan) && h.str(b.nomor_sk)) {
    await db.query(`UPDATE penerima_beasiswa SET nomor_sk = $1, tanggal_sk = COALESCE($2, tanggal_sk)
                    WHERE jenis_beasiswa_id = $3 AND status IN ('aktif','peringatan') AND (nomor_sk IS NULL OR nomor_sk = '')`,
      [h.str(b.nomor_sk), b.tanggal_sk || null, b.jenis_beasiswa_id]);
  }
  await audit(req, 'simpan_sk', 'sk_beasiswa', null, { jenis: b.jenis_beasiswa_id, periode: b.periode_id });
  req.flash('success', 'SK disimpan.');
  res.redirect(`/master/sk?periode=${b.periode_id}`);
}));

// =========================================================== PENGATURAN
const KUNCI = [
  ['institusi', 'Nama institusi'], ['nomor_surat_rekap', 'Nomor surat lampiran rekap'], ['perihal_rekap', 'Perihal surat rekap'],
  ['kota_ttd', 'Kota penandatanganan'], ['jabatan_ttd', 'Jabatan penandatangan'], ['nama_ttd', 'Nama penandatangan'], ['nip_ttd', 'NIP/NIDN penandatangan'],
];
router.get('/pengaturan', wrap(async (req, res) => {
  const set = Object.fromEntries((await db.query('SELECT * FROM pengaturan')).map((r) => [r.kunci, r.nilai]));
  const config = require('../config');
  res.render('master/pengaturan', { title: 'Pengaturan sistem', set, KUNCI, cfg: config });
}));
router.post('/pengaturan', wrap(async (req, res) => {
  for (const [k] of KUNCI) {
    await db.query('INSERT INTO pengaturan (kunci, nilai) VALUES ($1,$2) ON CONFLICT (kunci) DO UPDATE SET nilai = EXCLUDED.nilai', [k, h.str(req.body[k]) || '']);
  }
  await audit(req, 'ubah_pengaturan', 'pengaturan', null);
  req.flash('success', 'Pengaturan disimpan.');
  res.redirect('/master/pengaturan');
}));

module.exports = router;
