/**
 * Pencairan dana beasiswa.
 * Alur: Generate (cek syarat otomatis) -> diajukan / ditunda -> disetujui -> dicairkan
 *        ditunda dapat dicek ulang, atau disetujui manual dengan catatan (override).
 */
const router = require('express').Router();
const db = require('../db');
const h = require('../utils/helpers');
const where = require('../utils/where');
const { wrap, audit, notify, requireRole } = require('../middleware/core');
const ak = require('../services/akademik');

const opsOnly = requireRole('admin', 'operator');

router.get('/', wrap(async (req, res) => {
  const q = req.query;
  const periode = q.periode ? await ak.getPeriode(q.periode) : await ak.periodeAktif();
  const w = where().add('pc.periode_id = ?', periode.id).add('pb.jenis_beasiswa_id = ?', q.jenis).add('pc.status = ?', q.status)
    .add('m.nim ILIKE ? OR m.nama ILIKE ?', q.q && `%${q.q}%`).add('p.fakultas_id = ?', q.fakultas);
  const rows = await db.query(
    `SELECT pc.*, m.nim, m.nama, m.id AS mahasiswa_id, f.kode AS fakultas, p.nama AS prodi, jb.nama AS jenis, jb.kode AS jenis_kode,
            pb.komponen_ditanggung, m.bank_nama, m.bank_no_rekening
     FROM pencairan pc JOIN penerima_beasiswa pb ON pb.id = pc.penerima_id JOIN mahasiswa m ON m.id = pb.mahasiswa_id
     JOIN prodi p ON p.id = m.prodi_id JOIN fakultas f ON f.id = p.fakultas_id JOIN jenis_beasiswa jb ON jb.id = pb.jenis_beasiswa_id
     WHERE ${w.sql()} ORDER BY jb.urutan_rekap, jb.nama, f.urutan, m.nim LIMIT 5000`, w.params);
  if (q.format === 'csv') {
    return h.sendCsv(res, `pencairan-${periode.kode}-${h.isoDate()}.csv`, rows, [
      { key: 'nim', label: 'NPM' }, { key: 'nama', label: 'NAMA' }, { key: 'fakultas', label: 'FAKULTAS' }, { key: 'prodi', label: 'PROGRAM STUDI' },
      { key: 'jenis', label: 'JENIS BEASISWA' }, { key: 'komponen_ditanggung', label: 'KOMPONEN DITANGGUNG' }, { key: 'tahap', label: 'TAHAP' },
      { key: 'nominal_total', label: 'NOMINAL' }, { key: 'status', label: 'STATUS' }, { key: 'tanggal_cair', label: 'TANGGAL CAIR' },
      { key: 'nomor_referensi', label: 'REFERENSI' }, { key: 'bank_nama', label: 'BANK' }, { key: 'bank_no_rekening', label: 'NO REKENING' }]);
  }
  const ringkas = await db.query(
    `SELECT pc.status, COUNT(*)::int AS n, COALESCE(SUM(pc.nominal_total),0) AS total
     FROM pencairan pc JOIN penerima_beasiswa pb ON pb.id = pc.penerima_id
     WHERE pc.periode_id = $1 AND ($2::int IS NULL OR pb.jenis_beasiswa_id = $2) GROUP BY pc.status`, [periode.id, h.int(q.jenis)]);
  const jenisList = await db.query(
    `SELECT jb.id, jb.nama, jb.skema_pencairan,
       (SELECT COUNT(*) FROM penerima_beasiswa pb WHERE pb.jenis_beasiswa_id = jb.id AND pb.status IN ('aktif','peringatan'))::int AS aktif
     FROM jenis_beasiswa jb WHERE jb.aktif AND jb.kategori = 'beasiswa' ORDER BY jb.urutan_rekap, jb.nama`);
  res.render('pencairan/list', { title: 'Pencairan dana beasiswa', rows, periode, ringkas, jenisList,
    periodeList: await ak.semuaPeriode(), fakultasList: await db.query('SELECT * FROM fakultas ORDER BY urutan') });
}));

/** Generate pencairan untuk satu jenis beasiswa + periode */
router.post('/generate', opsOnly, wrap(async (req, res) => {
  const jenis = await db.one('SELECT * FROM jenis_beasiswa WHERE id = $1', [req.body.jenis_beasiswa_id]);
  if (!jenis) throw h.fail('Pilih jenis beasiswa.');
  if (jenis.kategori !== 'beasiswa') throw h.fail('Jalur afirmasi tidak memiliki pencairan dana.');
  const periode = await ak.getPeriode(req.body.periode_id);
  let tahap = 1; let bulan = null;
  if (jenis.skema_pencairan === 'bulanan') {
    if (!/^\d{4}-\d{2}$/.test(req.body.bulan || '')) throw h.fail('Pilih bulan pencairan.');
    bulan = `${req.body.bulan}-01`;
    if (bulan < periode.tanggal_mulai.slice(0, 7) + '-01' || bulan > periode.tanggal_selesai) throw h.fail('Bulan di luar periode.');
    const [y1, m1] = periode.tanggal_mulai.split('-').map(Number); const [y2, m2] = req.body.bulan.split('-').map(Number);
    tahap = (y2 - y1) * 12 + (m2 - m1) + 1;
  }
  const penerima = await db.query(
    `SELECT pb.* FROM penerima_beasiswa pb WHERE pb.jenis_beasiswa_id = $1 AND pb.status IN ('aktif','peringatan')
       AND pb.tanggal_mulai <= $2 AND NOT EXISTS (SELECT 1 FROM pencairan x WHERE x.penerima_id = pb.id AND x.periode_id = $3 AND x.tahap = $4)`,
    [jenis.id, periode.tanggal_selesai, periode.id, tahap]);
  let lolos = 0; let tunda = 0;
  for (const pb of penerima) {
    const syarat = await ak.cekSyaratPencairan(pb.id, periode.id);
    const nominal = await ak.komponenNominal(jenis.id, db, pb);
    await db.tx(async (c) => {
      const pc = await c.one(
        `INSERT INTO pencairan (penerima_id, periode_id, tahap, bulan, nominal_total, status, syarat, dibuat_oleh)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [pb.id, periode.id, tahap, bulan, nominal.total, syarat.lolos ? 'diajukan' : 'ditunda', JSON.stringify(syarat), req.user.id]);
      for (const k of nominal.rows) {
        await c.query('INSERT INTO pencairan_detail (pencairan_id, komponen, nominal, dibayar_ke) VALUES ($1,$2,$3,$4)', [pc.id, k.nama, k.nominal, k.dibayar_ke]);
      }
    });
    if (syarat.lolos) lolos++; else tunda++;
  }
  await audit(req, 'generate_pencairan', 'jenis_beasiswa', jenis.id, { periode: periode.id, tahap, lolos, tunda });
  req.flash(penerima.length ? 'success' : 'info', penerima.length
    ? `${penerima.length} pencairan dibuat: ${lolos} memenuhi syarat (diajukan), ${tunda} ditunda karena syarat belum lengkap.`
    : 'Tidak ada penerima baru yang perlu dibuatkan pencairan untuk tahap ini.');
  res.redirect(`/pencairan?periode=${periode.id}&jenis=${jenis.id}`);
}));

router.get('/:id(\\d+)', wrap(async (req, res) => {
  const pc = await db.one(
    `SELECT pc.*, m.nim, m.nama, m.id AS mahasiswa_id, m.bank_nama, m.bank_no_rekening, m.bank_atas_nama, jb.nama AS jenis,
            p.nama AS periode, pb.komponen_ditanggung, pb.nominal_sponsor, u1.nama AS pembuat, u2.nama AS penyetuju, u3.nama AS pencair
     FROM pencairan pc JOIN penerima_beasiswa pb ON pb.id = pc.penerima_id JOIN mahasiswa m ON m.id = pb.mahasiswa_id
     JOIN jenis_beasiswa jb ON jb.id = pb.jenis_beasiswa_id JOIN periode_akademik p ON p.id = pc.periode_id
     LEFT JOIN users u1 ON u1.id = pc.dibuat_oleh LEFT JOIN users u2 ON u2.id = pc.disetujui_oleh LEFT JOIN users u3 ON u3.id = pc.dicairkan_oleh
     WHERE pc.id = $1`, [req.params.id]);
  if (!pc) throw h.fail('Pencairan tidak ditemukan.');
  const detail = await db.query('SELECT * FROM pencairan_detail WHERE pencairan_id = $1 ORDER BY id', [pc.id]);
  res.render('pencairan/detail', { title: `Pencairan #${pc.id}`, pc, detail });
}));

async function ubahStatus(req, ids, aksi, data) {
  const hasil = { ok: 0, lewati: 0 };
  for (const id of ids) {
    const pc = await db.one(
      `SELECT pc.*, m.user_id FROM pencairan pc JOIN penerima_beasiswa pb ON pb.id = pc.penerima_id JOIN mahasiswa m ON m.id = pb.mahasiswa_id WHERE pc.id = $1`, [id]);
    if (!pc) { hasil.lewati++; continue; }
    if (aksi === 'setujui') {
      if (pc.status === 'ditunda' && !data.catatan) { hasil.lewati++; continue; }  // override wajib catatan
      if (!['diajukan', 'ditunda'].includes(pc.status)) { hasil.lewati++; continue; }
      await db.query(`UPDATE pencairan SET status = 'disetujui', disetujui_oleh = $1, disetujui_at = now(), catatan = COALESCE($2, catatan) WHERE id = $3`,
        [req.user.id, data.catatan, id]);
    } else if (aksi === 'cairkan') {
      if (pc.status !== 'disetujui') { hasil.lewati++; continue; }
      await db.query(`UPDATE pencairan SET status = 'dicairkan', dicairkan_oleh = $1, tanggal_cair = $2, nomor_referensi = $3 WHERE id = $4`,
        [req.user.id, data.tanggal_cair || h.isoDate(), data.referensi ? (ids.length > 1 ? `${data.referensi}/${id}` : data.referensi) : null, id]);
      await notify(pc.user_id, 'Dana beasiswa telah dicairkan', `Pencairan sebesar ${h.rp(pc.nominal_total)} telah diproses.`, '/mhs/pencairan');
    } else if (aksi === 'tolak') {
      if (['dicairkan', 'ditolak'].includes(pc.status) || !data.catatan) { hasil.lewati++; continue; }
      await db.query(`UPDATE pencairan SET status = 'ditolak', catatan = $1 WHERE id = $2`, [data.catatan, id]);
      await notify(pc.user_id, 'Pencairan beasiswa ditolak', data.catatan, '/mhs/pencairan');
    } else if (aksi === 'cek_ulang') {
      if (pc.status !== 'ditunda') { hasil.lewati++; continue; }
      const syarat = await ak.cekSyaratPencairan(pc.penerima_id, pc.periode_id);
      await db.query('UPDATE pencairan SET syarat = $1, status = $2 WHERE id = $3', [JSON.stringify(syarat), syarat.lolos ? 'diajukan' : 'ditunda', id]);
      if (!syarat.lolos) { hasil.lewati++; continue; }
    } else throw h.fail('Aksi tidak dikenal.');
    hasil.ok++;
  }
  await audit(req, `pencairan_${aksi}`, 'pencairan', ids.length === 1 ? +ids[0] : null, { ids, ...hasil });
  return hasil;
}

router.post('/:id(\\d+)/aksi', opsOnly, wrap(async (req, res) => {
  const r = await ubahStatus(req, [req.params.id], req.body.aksi, {
    catatan: h.str(req.body.catatan), tanggal_cair: req.body.tanggal_cair, referensi: h.str(req.body.referensi) });
  req.flash(r.ok ? 'success' : 'warning', r.ok ? 'Status pencairan diperbarui.' : 'Tidak ada perubahan (status tidak sesuai, syarat belum terpenuhi, atau catatan wajib diisi).');
  res.redirect(`/pencairan/${req.params.id}`);
}));

router.post('/batch', opsOnly, wrap(async (req, res) => {
  const ids = h.toArray(req.body.ids).map(Number).filter(Boolean);
  if (!ids.length) throw h.fail('Centang minimal satu pencairan.');
  const r = await ubahStatus(req, ids, req.body.aksi, {
    catatan: h.str(req.body.catatan), tanggal_cair: req.body.tanggal_cair, referensi: h.str(req.body.referensi) });
  req.flash(r.ok ? 'success' : 'warning', `${r.ok} diproses, ${r.lewati} dilewati (status tidak sesuai/syarat belum terpenuhi).`);
  res.redirect(req.get('Referer') || '/pencairan');
}));

module.exports = router;
