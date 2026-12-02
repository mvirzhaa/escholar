/**
 * Kegiatan pembinaan penerima beasiswa + presensi.
 * Presensi: (1) mahasiswa memindai QR / memasukkan kode yang dibuka pembina, (2) dicatat manual oleh pembina,
 *           (3) mahasiswa mengajukan izin/sakit sebelum kegiatan. Peserta tanpa catatan = alpa.
 */
const router = require('express').Router();
const db = require('../db');
const h = require('../utils/helpers');
const where = require('../utils/where');
const config = require('../config');
const { wrap, audit, requireRole } = require('../middleware/core');
const ak = require('../services/akademik');

const kelola = requireRole('admin', 'operator', 'pembina');

router.get('/', wrap(async (req, res) => {
  const periode = req.query.periode ? await ak.getPeriode(req.query.periode) : await ak.periodeAktif();
  const rows = await db.query(
    `SELECT k.*, u.nama AS pembina,
       (SELECT COUNT(*) FROM v_peserta_kegiatan v WHERE v.kegiatan_id = k.id)::int AS peserta,
       (SELECT COUNT(*) FROM presensi p WHERE p.kegiatan_id = k.id AND p.status = 'hadir')::int AS hadir,
       (SELECT string_agg(jb.kode, ', ') FROM kegiatan_sasaran ks JOIN jenis_beasiswa jb ON jb.id = ks.jenis_beasiswa_id WHERE ks.kegiatan_id = k.id) AS sasaran_jenis
     FROM kegiatan_pembinaan k LEFT JOIN users u ON u.id = k.pembina_id
     WHERE k.periode_id = $1 ORDER BY k.tanggal DESC, k.jam_mulai DESC`, [periode.id]);
  res.render('pembinaan/list', { title: 'Kegiatan pembinaan', rows, periode, periodeList: await ak.semuaPeriode() });
}));

async function formRefs() {
  return {
    jenisList: await db.query(`SELECT id, nama FROM jenis_beasiswa WHERE aktif AND kategori = 'beasiswa' ORDER BY urutan_rekap, nama`),
    pembinaList: await db.query(`SELECT id, nama FROM users WHERE aktif AND role IN ('pembina','admin','operator') ORDER BY nama`),
  };
}
function fromBody(b) {
  const d = {
    judul: h.str(b.judul), jenis: b.jenis, deskripsi: h.str(b.deskripsi), tanggal: b.tanggal, jam_mulai: b.jam_mulai,
    jam_selesai: b.jam_selesai, lokasi: h.str(b.lokasi), mode: b.mode, link_daring: h.str(b.link_daring),
    narasumber: h.str(b.narasumber), pembina_id: h.int(b.pembina_id), sasaran: b.sasaran === 'jenis' ? 'jenis' : 'semua', wajib: h.bool(b.wajib),
  };
  if (!d.judul || !d.tanggal || !d.jam_mulai || !d.jam_selesai) throw h.fail('Judul, tanggal, dan jam wajib diisi.');
  if (d.jam_selesai <= d.jam_mulai) throw h.fail('Jam selesai harus setelah jam mulai.');
  const sasaran = h.toArray(b.sasaran_jenis).map(Number).filter(Boolean);
  if (d.sasaran === 'jenis' && !sasaran.length) throw h.fail('Pilih minimal satu jenis beasiswa sasaran.');
  return { d, sasaran };
}

router.get('/baru', kelola, wrap(async (req, res) => {
  res.render('pembinaan/form', { title: 'Kegiatan pembinaan baru', k: { wajib: true, sasaran: 'semua', mode: 'luring', jenis: 'mentoring', pembina_id: req.user.id }, sasaran: [], ...(await formRefs()) });
}));
router.post('/baru', kelola, wrap(async (req, res) => {
  const { d, sasaran } = fromBody(req.body);
  const per = await ak.periodeUntukTanggal(d.tanggal);
  if (!per) throw h.fail('Tanggal kegiatan tidak berada di periode akademik mana pun.');
  const k = await db.tx(async (c) => {
    const cols = Object.keys(d);
    const row = await c.one(`INSERT INTO kegiatan_pembinaan (periode_id, created_by, ${cols.join(',')}) VALUES ($1,$2,${cols.map((_, i) => `$${i + 3}`).join(',')}) RETURNING id`,
      [per.id, req.user.id, ...Object.values(d)]);
    for (const j of sasaran) await c.query('INSERT INTO kegiatan_sasaran VALUES ($1,$2)', [row.id, j]);
    return row;
  });
  await audit(req, 'tambah_kegiatan', 'kegiatan_pembinaan', k.id);
  req.flash('success', 'Kegiatan pembinaan dibuat.');
  res.redirect(`/pembinaan/${k.id}`);
}));

router.get('/rekap', wrap(async (req, res) => {
  const periode = req.query.periode ? await ak.getPeriode(req.query.periode) : await ak.periodeAktif();
  const w = where().add('pb.jenis_beasiswa_id = ?', req.query.jenis).add('p.fakultas_id = ?', req.query.fakultas);
  if (req.query.bawah) w.raw('r.persentase < jb.min_kehadiran_pembinaan');
  const rows = await db.query(
    `SELECT DISTINCT ON (m.id) r.*, m.nim, m.nama, m.id AS mahasiswa_id, f.kode AS fakultas, jb.nama AS jenis, jb.min_kehadiran_pembinaan
     FROM v_rekap_kehadiran r JOIN mahasiswa m ON m.id = r.mahasiswa_id JOIN prodi p ON p.id = m.prodi_id JOIN fakultas f ON f.id = p.fakultas_id
     JOIN penerima_beasiswa pb ON pb.mahasiswa_id = m.id JOIN jenis_beasiswa jb ON jb.id = pb.jenis_beasiswa_id AND jb.kategori = 'beasiswa'
     WHERE r.periode_id = ${Number(periode.id)} AND ${w.sql()} ORDER BY m.id, pb.status = 'aktif' DESC`, w.params);
  rows.sort((a, b) => a.persentase - b.persentase || a.nim.localeCompare(b.nim));
  if (req.query.format === 'csv') {
    return h.sendCsv(res, `rekap-kehadiran-${periode.kode}.csv`, rows, [
      { key: 'nim', label: 'NPM' }, { key: 'nama', label: 'Nama' }, { key: 'fakultas', label: 'Fakultas' }, { key: 'jenis', label: 'Beasiswa' },
      { key: 'total_kegiatan', label: 'Kegiatan wajib' }, { key: 'hadir', label: 'Hadir' }, { key: 'sakit', label: 'Sakit' },
      { key: 'izin', label: 'Izin' }, { key: 'alpa', label: 'Alpa' }, { key: 'persentase', label: 'Persentase' }]);
  }
  res.render('pembinaan/rekap', { title: 'Rekap kehadiran pembinaan', rows, periode, periodeList: await ak.semuaPeriode(),
    jenisList: (await formRefs()).jenisList, fakultasList: await db.query('SELECT * FROM fakultas ORDER BY urutan') });
}));

async function loadKegiatan(id) {
  const k = await db.one(
    `SELECT k.*, u.nama AS pembina, p.nama AS periode FROM kegiatan_pembinaan k LEFT JOIN users u ON u.id = k.pembina_id
     JOIN periode_akademik p ON p.id = k.periode_id WHERE k.id = $1`, [id]);
  if (!k) throw h.fail('Kegiatan tidak ditemukan.');
  return k;
}

router.get('/:id(\\d+)', wrap(async (req, res) => {
  const k = await loadKegiatan(req.params.id);
  const w = where().add('p.fakultas_id = ?', req.query.fakultas).add('m.nim ILIKE ? OR m.nama ILIKE ?', req.query.q && `%${req.query.q}%`);
  if (req.query.status === 'belum') w.raw('pr.id IS NULL'); else w.add('pr.status = ?', req.query.status);
  const peserta = await db.query(
    `SELECT m.id, m.nim, m.nama, f.kode AS fakultas, pr.status, pr.metode, pr.waktu_presensi, pr.keterangan, pr.file_izin,
       (SELECT string_agg(jb.kode, ', ') FROM penerima_beasiswa pb JOIN jenis_beasiswa jb ON jb.id = pb.jenis_beasiswa_id
         WHERE pb.mahasiswa_id = m.id AND pb.status IN ('aktif','peringatan')) AS beasiswa
     FROM v_peserta_kegiatan v JOIN mahasiswa m ON m.id = v.mahasiswa_id JOIN prodi p ON p.id = m.prodi_id JOIN fakultas f ON f.id = p.fakultas_id
     LEFT JOIN presensi pr ON pr.kegiatan_id = v.kegiatan_id AND pr.mahasiswa_id = m.id
     WHERE v.kegiatan_id = ${Number(k.id)} AND ${w.sql()} ORDER BY f.urutan, m.nim LIMIT 3000`, w.params);
  const stat = await db.one(
    `SELECT (SELECT COUNT(*) FROM v_peserta_kegiatan WHERE kegiatan_id = $1)::int AS peserta,
       COUNT(*) FILTER (WHERE status = 'hadir')::int AS hadir, COUNT(*) FILTER (WHERE status = 'izin')::int AS izin,
       COUNT(*) FILTER (WHERE status = 'sakit')::int AS sakit FROM presensi WHERE kegiatan_id = $1`, [k.id]);
  const sasaran = await db.query('SELECT jb.nama FROM kegiatan_sasaran ks JOIN jenis_beasiswa jb ON jb.id = ks.jenis_beasiswa_id WHERE ks.kegiatan_id = $1', [k.id]);
  res.render('pembinaan/detail', { title: k.judul, k, peserta, stat, sasaran, fakultasList: await db.query('SELECT * FROM fakultas ORDER BY urutan'),
    tokenAktif: k.presensi_dibuka && k.token_expires_at && new Date(k.token_expires_at) > new Date() });
}));

router.get('/:id(\\d+)/ubah', kelola, wrap(async (req, res) => {
  const k = await loadKegiatan(req.params.id);
  const sasaran = (await db.query('SELECT jenis_beasiswa_id FROM kegiatan_sasaran WHERE kegiatan_id = $1', [k.id])).map((x) => x.jenis_beasiswa_id);
  res.render('pembinaan/form', { title: `Ubah: ${k.judul}`, k, sasaran, ...(await formRefs()) });
}));
router.post('/:id(\\d+)/ubah', kelola, wrap(async (req, res) => {
  const { d, sasaran } = fromBody(req.body);
  const per = await ak.periodeUntukTanggal(d.tanggal);
  if (!per) throw h.fail('Tanggal kegiatan tidak berada di periode akademik mana pun.');
  await db.tx(async (c) => {
    const cols = Object.keys(d);
    await c.query(`UPDATE kegiatan_pembinaan SET periode_id = $1, ${cols.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $${cols.length + 2}`,
      [per.id, ...Object.values(d), req.params.id]);
    await c.query('DELETE FROM kegiatan_sasaran WHERE kegiatan_id = $1', [req.params.id]);
    for (const j of sasaran) await c.query('INSERT INTO kegiatan_sasaran VALUES ($1,$2)', [req.params.id, j]);
  });
  req.flash('success', 'Kegiatan diperbarui.');
  res.redirect(`/pembinaan/${req.params.id}`);
}));

// buka presensi: token acak berlaku N menit
router.post('/:id(\\d+)/buka', kelola, wrap(async (req, res) => {
  const menit = Math.min(Math.max(h.int(req.body.menit, config.presensiTokenMenit), 5), 240);
  let token;
  for (let i = 0; i < 5; i++) {
    token = h.randomToken(6);
    const ada = await db.one('SELECT 1 AS x FROM kegiatan_pembinaan WHERE token_presensi = $1', [token]);
    if (!ada) break;
  }
  await db.query(
    `UPDATE kegiatan_pembinaan SET token_presensi = $1, token_expires_at = now() + ($2 || ' minutes')::interval,
       presensi_dibuka = true, status = CASE WHEN status = 'terjadwal' THEN 'berlangsung' ELSE status END WHERE id = $3`,
    [token, String(menit), req.params.id]);
  await audit(req, 'buka_presensi', 'kegiatan_pembinaan', +req.params.id, { menit });
  req.flash('success', `Presensi dibuka selama ${menit} menit. Kode: ${token}`);
  res.redirect(`/pembinaan/${req.params.id}`);
}));
router.post('/:id(\\d+)/tutup', kelola, wrap(async (req, res) => {
  await db.query('UPDATE kegiatan_pembinaan SET presensi_dibuka = false, token_presensi = NULL, token_expires_at = NULL WHERE id = $1', [req.params.id]);
  req.flash('success', 'Presensi ditutup.');
  res.redirect(`/pembinaan/${req.params.id}`);
}));
router.post('/:id(\\d+)/status', kelola, wrap(async (req, res) => {
  const s = req.body.status;
  if (!['terjadwal', 'berlangsung', 'selesai', 'dibatalkan'].includes(s)) throw h.fail('Status tidak valid.');
  await db.query(`UPDATE kegiatan_pembinaan SET status = $1, presensi_dibuka = CASE WHEN $1 IN ('selesai','dibatalkan') THEN false ELSE presensi_dibuka END WHERE id = $2`, [s, req.params.id]);
  await audit(req, 'status_kegiatan', 'kegiatan_pembinaan', +req.params.id, { status: s });
  req.flash('success', `Status kegiatan: ${s}.`);
  res.redirect(`/pembinaan/${req.params.id}`);
}));

// presensi manual massal: field st_<mahasiswaId> = hadir|izin|sakit|alpa|''
router.post('/:id(\\d+)/presensi', kelola, wrap(async (req, res) => {
  const k = await loadKegiatan(req.params.id);
  const peserta = new Set((await db.query('SELECT mahasiswa_id FROM v_peserta_kegiatan WHERE kegiatan_id = $1', [k.id])).map((x) => x.mahasiswa_id));
  let n = 0;
  for (const [key, val] of Object.entries(req.body)) {
    const m = /^st_(\d+)$/.exec(key);
    if (!m || !peserta.has(+m[1])) continue;
    if (val === '' || val === 'alpa') {
      const r = await db.query(`DELETE FROM presensi WHERE kegiatan_id = $1 AND mahasiswa_id = $2 AND metode = 'manual' RETURNING id`, [k.id, +m[1]]);
      n += r.length;
    } else if (['hadir', 'izin', 'sakit'].includes(val)) {
      const r = await db.query(
        `INSERT INTO presensi (kegiatan_id, mahasiswa_id, status, metode, dicatat_oleh) VALUES ($1,$2,$3,'manual',$4)
         ON CONFLICT (kegiatan_id, mahasiswa_id) DO UPDATE SET status = EXCLUDED.status, dicatat_oleh = EXCLUDED.dicatat_oleh
         WHERE presensi.status <> EXCLUDED.status RETURNING id`, [k.id, +m[1], val, req.user.id]);
      n += r.length;
    }
  }
  await audit(req, 'presensi_manual', 'kegiatan_pembinaan', k.id, { diubah: n });
  req.flash('success', `${n} catatan presensi diperbarui.`);
  res.redirect(req.get('Referer') || `/pembinaan/${k.id}`);
}));

// layar QR untuk ditampilkan di proyektor
router.get('/:id(\\d+)/layar', kelola, wrap(async (req, res) => {
  const k = await loadKegiatan(req.params.id);
  if (!k.presensi_dibuka || !k.token_presensi) throw h.fail('Presensi belum dibuka.');
  const base = config.baseUrl || `${req.protocol || 'http'}://${req.headers.host}`;
  const hadir = await db.one(`SELECT COUNT(*)::int AS n FROM presensi WHERE kegiatan_id = $1 AND status = 'hadir'`, [k.id]);
  res.render('pembinaan/layar', { title: 'Presensi', k, url: `${base}/presensi/scan/${k.token_presensi}`, hadir: hadir.n });
}));

module.exports = router;
