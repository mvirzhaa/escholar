/**
 * Portal mahasiswa penerima beasiswa
 */
const router = require('express').Router();
const db = require('../db');
const h = require('../utils/helpers');
const { OPS, wrap, audit, notifyRole } = require('../middleware/core');
const { uploadFields, savedName } = require('../middleware/upload');
const ak = require('../services/akademik');
const mhsSvc = require('../services/mahasiswa');

function semesterKe(periodeKode, angkatan) {
  const th = parseInt(String(periodeKode).slice(0, 4), 10);
  const gg = String(periodeKode).slice(4) === '2' ? 2 : 1;
  return Math.max(1, (th - angkatan) * 2 + gg);
}

/** Ambil penerima milik mahasiswa yang login (atau 403) */
async function penerimaSaya(req, penerimaId) {
  const pb = await db.one(
    `SELECT pb.*, jb.nama AS jenis, jb.min_ipk, jb.wajib_laporan_keuangan, jb.wajib_laporan_akademik, m.angkatan
     FROM penerima_beasiswa pb JOIN jenis_beasiswa jb ON jb.id = pb.jenis_beasiswa_id JOIN mahasiswa m ON m.id = pb.mahasiswa_id
     WHERE pb.id = $1 AND pb.mahasiswa_id = $2`, [penerimaId, req.user.mahasiswa_id]);
  if (!pb) throw h.fail('Data beasiswa tidak ditemukan.');
  return pb;
}

/** Periode yang boleh dilaporkan: sejak periode mulai s.d. periode aktif (selama penerima aktif di periode tsb) */
async function periodeLaporan(pb) {
  const aktif = await ak.periodeAktif();
  return db.query(
    `SELECT p.* FROM periode_akademik p, periode_akademik pm
     WHERE pm.id = $1 AND p.tanggal_mulai >= pm.tanggal_mulai AND p.tanggal_mulai <= $2
       AND ($3::date IS NULL OR p.tanggal_mulai < $3::date)
     ORDER BY p.tanggal_mulai DESC`, [pb.periode_mulai_id, aktif.tanggal_mulai, pb.tanggal_berhenti]);
}

// ------------------------------------------------------------------ Beranda
router.get('/', wrap(async (req, res) => {
  const mid = req.user.mahasiswa_id;
  if (!mid) throw h.fail('Akun ini belum terhubung dengan data mahasiswa. Hubungi admin.');
  const periode = await ak.periodeAktif();
  const data = await mhsSvc.profil(mid);
  const syarat = [];
  for (const pb of data.penerima.filter((p) => ['aktif', 'peringatan'].includes(p.status))) {
    syarat.push({ pb, cek: await ak.cekSyaratPencairan(pb.id, periode.id) });
  }
  const kegiatan = await db.query(
    `SELECT k.*, pr.status AS presensi FROM v_peserta_kegiatan v JOIN kegiatan_pembinaan k ON k.id = v.kegiatan_id
     LEFT JOIN presensi pr ON pr.kegiatan_id = k.id AND pr.mahasiswa_id = v.mahasiswa_id
     WHERE v.mahasiswa_id = $1 AND k.tanggal >= current_date - 1 AND k.status <> 'dibatalkan' ORDER BY k.tanggal LIMIT 5`, [mid]);
  const notif = await db.query('SELECT * FROM notifikasi WHERE user_id = $1 ORDER BY created_at DESC LIMIT 5', [req.user.id]);
  res.render('mhs/index', { title: 'Beranda', periode, ...data, syarat, kegiatan, notif });
}));

// ------------------------------------------------------------------ Daftar laporan
router.get('/laporan', wrap(async (req, res) => {
  const penerima = await db.query(
    `SELECT pb.*, jb.nama AS jenis, jb.wajib_laporan_keuangan, jb.wajib_laporan_akademik, jb.wajib_laporan_tagihan FROM penerima_beasiswa pb
     JOIN jenis_beasiswa jb ON jb.id = pb.jenis_beasiswa_id WHERE pb.mahasiswa_id = $1 AND jb.kategori = 'beasiswa' ORDER BY pb.tanggal_mulai DESC`, [req.user.mahasiswa_id]);
  for (const pb of penerima) {
    pb.periode = await periodeLaporan(pb);
    const la = await db.query('SELECT periode_id, status, ipk, catatan_verifikator FROM laporan_akademik WHERE penerima_id = $1', [pb.id]);
    const lk = await db.query('SELECT periode_id, status, catatan_verifikator FROM laporan_keuangan WHERE penerima_id = $1', [pb.id]);
    pb.la = Object.fromEntries(la.map((x) => [x.periode_id, x]));
    pb.lk = Object.fromEntries(lk.map((x) => [x.periode_id, x]));
    const lt = await db.query('SELECT periode_id, status, catatan_verifikator FROM laporan_tagihan WHERE penerima_id = $1', [pb.id]);
    pb.lt = Object.fromEntries(lt.map((x) => [x.periode_id, x]));
  }
  res.render('mhs/laporan', { title: 'Laporan semester (akademik, keuangan, tagihan)', penerima });
}));

// ------------------------------------------------------------------ Laporan akademik
router.get('/laporan/:pb(\\d+)/:per(\\d+)/akademik', wrap(async (req, res) => {
  const pb = await penerimaSaya(req, req.params.pb);
  const per = await ak.getPeriode(req.params.per);
  const la = await db.one('SELECT * FROM laporan_akademik WHERE penerima_id = $1 AND periode_id = $2', [pb.id, per.id]);
  const sebelumnya = await db.one(
    `SELECT la.* FROM laporan_akademik la JOIN periode_akademik p ON p.id = la.periode_id
     WHERE la.penerima_id = $1 AND p.tanggal_mulai < $2 ORDER BY p.tanggal_mulai DESC LIMIT 1`, [pb.id, per.tanggal_mulai]);
  const editable = !la || ['draft', 'revisi'].includes(la.status);
  res.render('mhs/form-akademik', { title: 'Laporan akademik', pb, per, sebelumnya, editable,
    la: la || { semester_ke: semesterKe(per.kode, pb.angkatan), sks_kumulatif: sebelumnya ? sebelumnya.sks_kumulatif : '' } });
}));

router.post('/laporan/:pb(\\d+)/:per(\\d+)/akademik', uploadFields([{ name: 'file_khs' }]), wrap(async (req, res) => {
  const pb = await penerimaSaya(req, req.params.pb);
  const per = await ak.getPeriode(req.params.per);
  if (!per) throw h.fail('Periode tidak ditemukan.');
  const lama = await db.one('SELECT * FROM laporan_akademik WHERE penerima_id = $1 AND periode_id = $2', [pb.id, per.id]);
  if (lama && !['draft', 'revisi'].includes(lama.status)) throw h.fail('Laporan sudah diajukan dan tidak dapat diubah.');
  const b = req.body;
  const d = {
    semester_ke: h.int(b.semester_ke), ips: h.dec(b.ips), ipk: h.dec(b.ipk), sks_semester: h.int(b.sks_semester),
    sks_kumulatif: h.int(b.sks_kumulatif), prestasi: h.str(b.prestasi), organisasi: h.str(b.organisasi),
    kendala: h.str(b.kendala), rencana_studi: h.str(b.rencana_studi),
  };
  for (const [k, v] of Object.entries({ IPS: d.ips, IPK: d.ipk })) if (v === null || v < 0 || v > 4) throw h.fail(`${k} harus antara 0,00 dan 4,00.`);
  if (d.sks_semester === null || d.sks_kumulatif === null || !d.semester_ke) throw h.fail('Semester, SKS semester, dan SKS kumulatif wajib diisi.');
  if (d.sks_kumulatif < d.sks_semester) throw h.fail('SKS kumulatif tidak boleh lebih kecil dari SKS semester.');
  const file = savedName(req, 'file_khs') || (lama && lama.file_khs);
  const ajukan = b.aksi === 'ajukan';
  if (ajukan && !file) throw h.fail('Unggah KHS/transkrip sebelum mengajukan laporan.');
  const status = ajukan ? 'diajukan' : 'draft';
  await db.query(
    `INSERT INTO laporan_akademik (penerima_id, periode_id, semester_ke, ips, ipk, sks_semester, sks_kumulatif, prestasi, organisasi,
       kendala, rencana_studi, file_khs, status, submitted_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13, CASE WHEN $13 = 'diajukan' THEN now() END)
     ON CONFLICT (penerima_id, periode_id) DO UPDATE SET semester_ke = EXCLUDED.semester_ke, ips = EXCLUDED.ips, ipk = EXCLUDED.ipk,
       sks_semester = EXCLUDED.sks_semester, sks_kumulatif = EXCLUDED.sks_kumulatif, prestasi = EXCLUDED.prestasi,
       organisasi = EXCLUDED.organisasi, kendala = EXCLUDED.kendala, rencana_studi = EXCLUDED.rencana_studi,
       file_khs = EXCLUDED.file_khs, status = EXCLUDED.status, submitted_at = EXCLUDED.submitted_at`,
    [pb.id, per.id, d.semester_ke, d.ips, d.ipk, d.sks_semester, d.sks_kumulatif, d.prestasi, d.organisasi, d.kendala, d.rencana_studi, file, status]);
  if (ajukan) await notifyRole(OPS, 'Laporan akademik masuk', `${req.user.nama} (${req.user.nim}) – ${per.nama}`, '/verifikasi');
  await audit(req, ajukan ? 'ajukan_laporan_akademik' : 'simpan_laporan_akademik', 'penerima_beasiswa', pb.id, { periode: per.id });
  req.flash('success', ajukan ? 'Laporan akademik diajukan untuk diverifikasi.' : 'Draf laporan akademik disimpan.');
  if (ajukan && d.ipk < pb.min_ipk) req.flash('warning', `IPK Anda di bawah syarat minimal ${pb.min_ipk}. Hal ini dapat berakibat surat peringatan/penundaan pencairan.`);
  res.redirect('/mhs/laporan');
}));

// ------------------------------------------------------------------ Laporan keuangan
async function danaDiterima(penerimaId, periodeId) {
  const r = await db.one(
    `SELECT COALESCE(SUM(d.nominal),0) AS total FROM pencairan p JOIN pencairan_detail d ON d.pencairan_id = p.id
     WHERE p.penerima_id = $1 AND p.periode_id = $2 AND p.status = 'dicairkan' AND d.dibayar_ke = 'mahasiswa'`, [penerimaId, periodeId]);
  return Number(r.total);
}

router.get('/laporan/:pb(\\d+)/:per(\\d+)/keuangan', wrap(async (req, res) => {
  const pb = await penerimaSaya(req, req.params.pb);
  const per = await ak.getPeriode(req.params.per);
  const lk = await db.one('SELECT * FROM laporan_keuangan WHERE penerima_id = $1 AND periode_id = $2', [pb.id, per.id]);
  const items = lk ? await db.query('SELECT * FROM laporan_keuangan_item WHERE laporan_keuangan_id = $1 ORDER BY id', [lk.id]) : [];
  const otomatis = await danaDiterima(pb.id, per.id);
  const diterima = otomatis || (lk ? Number(lk.total_diterima) : 0);
  const keKampus = await db.one(
    `SELECT COALESCE(SUM(d.nominal),0) AS total FROM pencairan p JOIN pencairan_detail d ON d.pencairan_id = p.id
     WHERE p.penerima_id = $1 AND p.periode_id = $2 AND p.status = 'dicairkan' AND d.dibayar_ke = 'kampus'`, [pb.id, per.id]);
  const editable = !lk || ['draft', 'revisi'].includes(lk.status);
  res.render('mhs/form-keuangan', { title: 'Laporan keuangan', pb, per, lk: lk || {}, items, diterima, otomatis, keKampus: Number(keKampus.total), editable });
}));

router.post('/laporan/:pb(\\d+)/:per(\\d+)/keuangan', uploadFields([{ name: 'file_bukti' }]), wrap(async (req, res) => {
  const pb = await penerimaSaya(req, req.params.pb);
  const per = await ak.getPeriode(req.params.per);
  if (!per) throw h.fail('Periode tidak ditemukan.');
  const lama = await db.one('SELECT * FROM laporan_keuangan WHERE penerima_id = $1 AND periode_id = $2', [pb.id, per.id]);
  if (lama && !['draft', 'revisi'].includes(lama.status)) throw h.fail('Laporan sudah diajukan dan tidak dapat diubah.');
  const b = req.body;
  const kat = h.toArray(b['kategori[]'] || b.kategori), ur = h.toArray(b['uraian[]'] || b.uraian);
  const tg = h.toArray(b['tanggal[]'] || b.tanggal), jm = h.toArray(b['jumlah[]'] || b.jumlah);
  const items = kat.map((k, i) => ({ kategori: k, uraian: h.str(ur[i]), tanggal: h.str(tg[i]), jumlah: h.num(jm[i], 0) }))
    .filter((it) => it.uraian && it.jumlah > 0);
  for (const it of items) if (!h.LABEL.kategoriBelanja[it.kategori]) throw h.fail('Kategori pengeluaran tidak valid.');
  const ajukan = b.aksi === 'ajukan';
  const file = savedName(req, 'file_bukti') || (lama && lama.file_bukti);
  if (ajukan) {
    if (!items.length) throw h.fail('Isi minimal satu rincian penggunaan dana.');
    if (!h.bool(b.pernyataan)) throw h.fail('Centang pernyataan kebenaran laporan.');
    if (!file) throw h.fail('Unggah bukti pengeluaran (scan nota/kuitansi digabung dalam 1 PDF).');
  }
  const otomatis = await danaDiterima(pb.id, per.id);
  const diterima = otomatis || h.num(b.total_diterima, 0);
  await db.tx(async (c) => {
    const lk = await c.one(
      `INSERT INTO laporan_keuangan (penerima_id, periode_id, total_diterima, sumber_dana_lain, catatan, pernyataan, file_bukti, status, submitted_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8, CASE WHEN $8 = 'diajukan' THEN now() END)
       ON CONFLICT (penerima_id, periode_id) DO UPDATE SET total_diterima = EXCLUDED.total_diterima, sumber_dana_lain = EXCLUDED.sumber_dana_lain,
         catatan = EXCLUDED.catatan, pernyataan = EXCLUDED.pernyataan, file_bukti = EXCLUDED.file_bukti, status = EXCLUDED.status,
         submitted_at = EXCLUDED.submitted_at
       RETURNING id`,
      [pb.id, per.id, diterima, h.num(b.sumber_dana_lain, 0), h.str(b.catatan), h.bool(b.pernyataan), file, ajukan ? 'diajukan' : 'draft']);
    await c.query('DELETE FROM laporan_keuangan_item WHERE laporan_keuangan_id = $1', [lk.id]);
    for (const it of items) {
      await c.query('INSERT INTO laporan_keuangan_item (laporan_keuangan_id, kategori, uraian, tanggal, jumlah) VALUES ($1,$2,$3,$4,$5)',
        [lk.id, it.kategori, it.uraian, it.tanggal, it.jumlah]);
    }
  });
  if (ajukan) await notifyRole(OPS, 'Laporan keuangan masuk', `${req.user.nama} (${req.user.nim}) – ${per.nama}`, '/verifikasi?jenis=keuangan');
  await audit(req, ajukan ? 'ajukan_laporan_keuangan' : 'simpan_laporan_keuangan', 'penerima_beasiswa', pb.id, { periode: per.id });
  req.flash('success', ajukan ? 'Laporan keuangan diajukan untuk diverifikasi.' : 'Draf laporan keuangan disimpan.');
  res.redirect('/mhs/laporan');
}));

// ------------------------------------------------------------------ Laporan tagihan perkuliahan
const KOMPONEN_TAGIHAN = Object.keys(h.LABEL.komponenTagihan);
router.get('/laporan/:pb(\\d+)/:per(\\d+)/tagihan', wrap(async (req, res) => {
  const pb = await penerimaSaya(req, req.params.pb);
  const per = await ak.getPeriode(req.params.per);
  const lt = await db.one('SELECT * FROM laporan_tagihan WHERE penerima_id = $1 AND periode_id = $2', [pb.id, per.id]);
  let items = lt ? await db.query('SELECT * FROM laporan_tagihan_item WHERE laporan_tagihan_id = $1 ORDER BY id', [lt.id]) : [];
  const cover = ak.komponenDitanggung(pb.komponen_ditanggung);
  if (!items.length) items = ['uang_gedung', 'spp', 'sks', 'uas', 'praktikum'].map((k) => ({ komponen: k }));
  const editable = !lt || ['draft', 'revisi'].includes(lt.status);
  res.render('mhs/form-tagihan', { title: 'Laporan tagihan perkuliahan', pb, per, lt: lt || {}, items, cover: { semua: cover.semua, set: [...cover.set] }, editable });
}));

router.post('/laporan/:pb(\\d+)/:per(\\d+)/tagihan', uploadFields([{ name: 'file_tagihan' }, { name: 'file_bukti_bayar' }]), wrap(async (req, res) => {
  const pb = await penerimaSaya(req, req.params.pb);
  const per = await ak.getPeriode(req.params.per);
  if (!per) throw h.fail('Periode tidak ditemukan.');
  const lama = await db.one('SELECT * FROM laporan_tagihan WHERE penerima_id = $1 AND periode_id = $2', [pb.id, per.id]);
  if (lama && !['draft', 'revisi'].includes(lama.status)) throw h.fail('Laporan sudah diajukan dan tidak dapat diubah.');
  const b = req.body;
  const kom = h.toArray(b['komponen[]'] || b.komponen), ur = h.toArray(b['uraian[]'] || b.uraian);
  const tg = h.toArray(b['tagihan[]'] || b.tagihan), dt = h.toArray(b['ditanggung[]'] || b.ditanggung);
  const items = kom.map((k, i) => ({ komponen: k, uraian: h.str(ur[i]), tagihan: h.num(tg[i], 0), ditanggung: h.num(dt[i], 0) }))
    .filter((x) => x.tagihan > 0 || x.ditanggung > 0);
  for (const it of items) {
    if (!KOMPONEN_TAGIHAN.includes(it.komponen)) throw h.fail('Komponen tagihan tidak valid.');
    if (it.ditanggung > it.tagihan) throw h.fail(`Jumlah ditanggung ${h.LABEL.komponenTagihan[it.komponen]} melebihi tagihannya.`);
  }
  const ajukan = b.aksi === 'ajukan';
  const fileTagihan = savedName(req, 'file_tagihan') || (lama && lama.file_tagihan);
  const fileBayar = savedName(req, 'file_bukti_bayar') || (lama && lama.file_bukti_bayar);
  if (ajukan && !items.length) throw h.fail('Isi minimal satu komponen tagihan.');
  if (ajukan && !fileTagihan) throw h.fail('Unggah bukti tagihan dari SIAKAD/bagian keuangan.');
  const statusBayar = ['lunas', 'belum_lunas', 'dicicil'].includes(b.status_bayar) ? b.status_bayar : 'belum_lunas';
  await db.tx(async (c) => {
    const lt = await c.one(
      `INSERT INTO laporan_tagihan (penerima_id, periode_id, status_bayar, dibayar_mahasiswa, file_tagihan, file_bukti_bayar, catatan, status, submitted_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8, CASE WHEN $8 = 'diajukan' THEN now() END)
       ON CONFLICT (penerima_id, periode_id) DO UPDATE SET status_bayar = EXCLUDED.status_bayar, dibayar_mahasiswa = EXCLUDED.dibayar_mahasiswa,
         file_tagihan = EXCLUDED.file_tagihan, file_bukti_bayar = EXCLUDED.file_bukti_bayar, catatan = EXCLUDED.catatan,
         status = EXCLUDED.status, submitted_at = EXCLUDED.submitted_at RETURNING id`,
      [pb.id, per.id, statusBayar, h.num(b.dibayar_mahasiswa, 0), fileTagihan, fileBayar, h.str(b.catatan), ajukan ? 'diajukan' : 'draft']);
    await c.query('DELETE FROM laporan_tagihan_item WHERE laporan_tagihan_id = $1', [lt.id]);
    for (const it of items) {
      await c.query('INSERT INTO laporan_tagihan_item (laporan_tagihan_id, komponen, uraian, jumlah_tagihan, jumlah_ditanggung) VALUES ($1,$2,$3,$4,$5)',
        [lt.id, it.komponen, it.uraian, it.tagihan, it.ditanggung]);
    }
  });
  if (ajukan) await notifyRole(OPS, 'Laporan tagihan masuk', `${req.user.nama} (${req.user.nim}) – ${per.nama}`, '/verifikasi?jenis=tagihan');
  await audit(req, ajukan ? 'ajukan_laporan_tagihan' : 'simpan_laporan_tagihan', 'penerima_beasiswa', pb.id, { periode: per.id });
  req.flash('success', ajukan ? 'Laporan tagihan diajukan untuk diverifikasi.' : 'Draf laporan tagihan disimpan.');
  res.redirect('/mhs/laporan');
}));

// ------------------------------------------------------------------ Riwayat pencairan
router.get('/pencairan', wrap(async (req, res) => {
  const rows = await db.query(
    `SELECT pc.*, jb.nama AS jenis, p.nama AS periode,
            (SELECT json_agg(d ORDER BY d.id) FROM pencairan_detail d WHERE d.pencairan_id = pc.id) AS detail
     FROM pencairan pc JOIN penerima_beasiswa pb ON pb.id = pc.penerima_id JOIN jenis_beasiswa jb ON jb.id = pb.jenis_beasiswa_id
     JOIN periode_akademik p ON p.id = pc.periode_id WHERE pb.mahasiswa_id = $1
     ORDER BY p.tanggal_mulai DESC, pc.tahap DESC`, [req.user.mahasiswa_id]);
  res.render('mhs/pencairan', { title: 'Riwayat pencairan', rows });
}));

// ------------------------------------------------------------------ Pembinaan & presensi
router.get('/pembinaan', wrap(async (req, res) => {
  const mid = req.user.mahasiswa_id;
  const rows = await db.query(
    `SELECT k.*, p.nama AS periode, pr.status AS presensi, pr.metode, pr.waktu_presensi, pr.keterangan
     FROM v_peserta_kegiatan v JOIN kegiatan_pembinaan k ON k.id = v.kegiatan_id JOIN periode_akademik p ON p.id = k.periode_id
     LEFT JOIN presensi pr ON pr.kegiatan_id = k.id AND pr.mahasiswa_id = v.mahasiswa_id
     WHERE v.mahasiswa_id = $1 ORDER BY k.tanggal DESC`, [mid]);
  const rekap = await db.query(
    `SELECT k.*, p.nama AS periode FROM v_rekap_kehadiran k JOIN periode_akademik p ON p.id = k.periode_id
     WHERE k.mahasiswa_id = $1 ORDER BY p.tanggal_mulai DESC`, [mid]);
  res.render('mhs/pembinaan', { title: 'Pembinaan & presensi', rows, rekap, hariIni: h.isoDate() });
}));

router.post('/pembinaan/:id(\\d+)/izin', uploadFields([{ name: 'file_izin' }]), wrap(async (req, res) => {
  const mid = req.user.mahasiswa_id;
  const k = await db.one(
    `SELECT k.* FROM kegiatan_pembinaan k JOIN v_peserta_kegiatan v ON v.kegiatan_id = k.id AND v.mahasiswa_id = $2 WHERE k.id = $1`,
    [req.params.id, mid]);
  if (!k) throw h.fail('Anda bukan peserta kegiatan ini.');
  if (k.tanggal < h.isoDate()) throw h.fail('Izin hanya dapat diajukan paling lambat pada hari kegiatan.');
  const status = req.body.status === 'sakit' ? 'sakit' : 'izin';
  if (!h.str(req.body.keterangan)) throw h.fail('Keterangan izin wajib diisi.');
  const file = savedName(req, 'file_izin');
  if (status === 'sakit' && !file) throw h.fail('Izin sakit wajib melampirkan surat keterangan dokter.');
  const r = await db.one(
    `INSERT INTO presensi (kegiatan_id, mahasiswa_id, status, metode, keterangan, file_izin, ip_address)
     VALUES ($1,$2,$3,'manual',$4,$5,$6)
     ON CONFLICT (kegiatan_id, mahasiswa_id) DO UPDATE SET status = EXCLUDED.status, keterangan = EXCLUDED.keterangan,
       file_izin = EXCLUDED.file_izin, waktu_presensi = now()
     WHERE presensi.status <> 'hadir' RETURNING id`,
    [k.id, mid, status, h.str(req.body.keterangan), file, req.ip]);
  req.flash(r ? 'success' : 'warning', r ? `Pengajuan ${status} tercatat. Pembina dapat meninjau ulang.` : 'Anda sudah tercatat hadir.');
  res.redirect('/mhs/pembinaan');
}));

// ------------------------------------------------------------------ Profil & rekening
router.get('/profil', wrap(async (req, res) => {
  const m = await db.one('SELECT m.*, p.nama AS prodi FROM mahasiswa m JOIN prodi p ON p.id = m.prodi_id WHERE m.id = $1', [req.user.mahasiswa_id]);
  res.render('mhs/profil', { title: 'Profil & rekening', m });
}));
router.post('/profil', wrap(async (req, res) => {
  const b = req.body;
  await db.query(
    `UPDATE mahasiswa SET no_hp = $1, email = $2, alamat = $3, bank_nama = $4, bank_no_rekening = $5, bank_atas_nama = $6 WHERE id = $7`,
    [h.str(b.no_hp), h.str(b.email), h.str(b.alamat), h.str(b.bank_nama), h.str(b.bank_no_rekening), h.str(b.bank_atas_nama), req.user.mahasiswa_id]);
  await audit(req, 'ubah_profil', 'mahasiswa', req.user.mahasiswa_id);
  req.flash('success', 'Profil disimpan.');
  res.redirect('/mhs/profil');
}));

module.exports = router;
