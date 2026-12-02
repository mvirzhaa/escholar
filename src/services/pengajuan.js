/**
 * Alur penerimaan beasiswa:
 *   Jalur PMB               : admin input/impor calon dari PMB -> diajukan
 *   Jalur Rekomendasi WD III: Wadek III merekomendasikan mahasiswa aktif -> diajukan
 *   diajukan -> diverifikasi (berkas & desil dicek) -> disetujui (jadi penerima, SK) | cadangan | ditolak
 *   Pengajuan "cadangan" dipakai sebagai daftar pengganti saat ada pemberhentian.
 */
const db = require('../db');
const h = require('../utils/helpers');
const ak = require('./akademik');

async function ipkTerakhir(mahasiswaId, c = db) {
  const r = await c.one(
    `SELECT la.ipk FROM laporan_akademik la JOIN penerima_beasiswa pb ON pb.id = la.penerima_id
     JOIN periode_akademik p ON p.id = la.periode_id
     WHERE pb.mahasiswa_id = $1 AND la.status = 'disetujui' ORDER BY p.tanggal_mulai DESC LIMIT 1`, [mahasiswaId]);
  return r ? Number(r.ipk) : null;
}

/**
 * opts: { mahasiswa (row), jenisId, periodeId, jalur, desil, sumberDesil, ipk, alasan,
 *         rekomendasiOleh, nomorSurat, tanggalRekomendasi, berkas, userId }
 */
async function buat(c, o) {
  const jenis = await c.one('SELECT * FROM jenis_beasiswa WHERE id = $1', [o.jenisId]);
  if (!jenis || !jenis.aktif) throw h.fail('Jenis beasiswa tidak aktif / tidak ditemukan.');
  if (o.jalur === 'PMB' && !jenis.terima_jalur_pmb) throw h.fail(`${jenis.nama} tidak membuka jalur PMB.`);
  if (o.jalur === 'REKOMENDASI_WADEK3' && !jenis.terima_jalur_rekomendasi) throw h.fail(`${jenis.nama} tidak membuka jalur rekomendasi.`);

  const aktif = await c.one(
    `SELECT 1 AS x FROM penerima_beasiswa WHERE mahasiswa_id = $1 AND jenis_beasiswa_id = $2 AND status IN ('aktif','peringatan')`,
    [o.mahasiswa.id, jenis.id]);
  if (aktif) throw h.fail(`${o.mahasiswa.nama} sudah menjadi penerima aktif ${jenis.nama}.`);
  const berjalan = await c.one(
    `SELECT id FROM pengajuan_beasiswa WHERE mahasiswa_id = $1 AND jenis_beasiswa_id = $2 AND status IN ('diajukan','diverifikasi','cadangan')`,
    [o.mahasiswa.id, jenis.id]);
  if (berjalan) throw h.fail(`${o.mahasiswa.nama} sudah memiliki pengajuan ${jenis.nama} yang sedang diproses (#${berjalan.id}).`);

  // desil: utamakan basis data referensi DTSEN, fallback input manual
  const ref = o.mahasiswa.nik ? await c.one('SELECT * FROM referensi_dtsen WHERE nik = $1', [o.mahasiswa.nik]) : null;
  let desil = null; let sumber = 'tidak_terdaftar';
  if (ref && ref.desil) { desil = ref.desil; sumber = ref.sumber === 'cek_manual' ? 'cek_manual' : ref.sumber === 'api_integrasi' ? 'api' : 'dtsen_import'; }
  else if (o.desil) { desil = o.desil; sumber = o.sumberDesil || 'cek_manual'; }

  const ipk = o.ipk ?? (await ipkTerakhir(o.mahasiswa.id, c));
  const skor = ak.hitungSkor({ desil, ipk, rapor: o.mahasiswa.nilai_rata_rapor, tanggungan: o.mahasiswa.jumlah_tanggungan });

  return c.one(
    `INSERT INTO pengajuan_beasiswa (mahasiswa_id, jenis_beasiswa_id, periode_id, jalur, desil, sumber_desil, referensi_dtsen_id,
       ipk_terakhir, alasan, rekomendasi_oleh, nomor_surat_rekomendasi, tanggal_rekomendasi, berkas_path, skor, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *`,
    [o.mahasiswa.id, jenis.id, o.periodeId, o.jalur, desil, sumber, ref ? ref.id : null, ipk, o.alasan || null,
      o.rekomendasiOleh || null, o.nomorSurat || null, o.tanggalRekomendasi || null, o.berkas || null, skor.total, o.userId]);
}

/** Pemeriksaan kelayakan untuk halaman verifikasi */
async function kelayakan(pj) {
  const jenis = await db.one('SELECT * FROM jenis_beasiswa WHERE id = $1', [pj.jenis_beasiswa_id]);
  const kuota = await ak.kuotaInfo(pj.jenis_beasiswa_id);
  const lain = await db.query(
    `SELECT jb.nama FROM penerima_beasiswa pb JOIN jenis_beasiswa jb ON jb.id = pb.jenis_beasiswa_id
     WHERE pb.mahasiswa_id = $1 AND pb.status IN ('aktif','peringatan') AND pb.jenis_beasiswa_id <> $2`,
    [pj.mahasiswa_id, pj.jenis_beasiswa_id]);
  const m = await db.one('SELECT status_akademik, nik FROM mahasiswa WHERE id = $1', [pj.mahasiswa_id]);
  const items = [];
  const add = (label, ok, nilai, level = 'wajib') => items.push({ label, ok, nilai, level });
  add('Mahasiswa berstatus aktif', m.status_akademik === 'aktif', m.status_akademik);
  add('NIK tercatat', !!m.nik, m.nik || 'kosong', 'saran');
  if (jenis.max_desil) add(`Desil DTSEN ≤ ${jenis.max_desil}`, !!pj.desil && pj.desil <= jenis.max_desil, pj.desil ? `Desil ${pj.desil}` : 'tidak terdata');
  if (pj.ipk_terakhir !== null && pj.ipk_terakhir !== undefined) add(`IPK ≥ ${Number(jenis.min_ipk).toFixed(2)}`, Number(pj.ipk_terakhir) >= Number(jenis.min_ipk), Number(pj.ipk_terakhir).toFixed(2));
  add('Kuota masih tersedia', kuota.terisi < kuota.kuota, `${kuota.terisi}/${kuota.kuota}`);
  add('Tidak menerima beasiswa lain (cegah pendanaan ganda)', lain.length === 0, lain.map((l) => l.nama).join(', ') || 'tidak ada', 'saran');
  if (pj.jalur === 'REKOMENDASI_WADEK3') add('Surat rekomendasi terlampir', !!pj.berkas_path, pj.nomor_surat_rekomendasi || '-');
  return { items, kuota, jenis, layak: items.filter((i) => i.level === 'wajib').every((i) => i.ok) };
}

/** Setujui pengajuan -> buat penerima beasiswa */
async function setujui(c, pengajuanId, { nomorSk, tanggalSk, userId, menggantikanId = null, abaikanKuota = false }) {
  const pj = await c.one('SELECT * FROM pengajuan_beasiswa WHERE id = $1 FOR UPDATE', [pengajuanId]);
  if (!pj) throw h.fail('Pengajuan tidak ditemukan.');
  if (!['diajukan', 'diverifikasi', 'cadangan'].includes(pj.status)) throw h.fail(`Pengajuan berstatus ${pj.status}, tidak dapat disetujui.`);
  await c.query('SELECT id FROM jenis_beasiswa WHERE id = $1 FOR UPDATE', [pj.jenis_beasiswa_id]); // kunci kuota
  const kuota = await ak.kuotaInfo(pj.jenis_beasiswa_id, c);
  if (!abaikanKuota && kuota.terisi >= kuota.kuota) throw h.fail(`Kuota ${kuota.nama} penuh (${kuota.terisi}/${kuota.kuota}). Tetapkan sebagai cadangan atau tambah kuota.`);

  const periode = await ak.periodeAktif(c);
  const jenis = await c.one('SELECT komponen_ditanggung_default FROM jenis_beasiswa WHERE id = $1', [pj.jenis_beasiswa_id]);
  const lama = menggantikanId ? await c.one('SELECT komponen_ditanggung, nominal_sponsor FROM penerima_beasiswa WHERE id = $1', [menggantikanId]) : null;
  const penerima = await c.one(
    `INSERT INTO penerima_beasiswa (mahasiswa_id, jenis_beasiswa_id, pengajuan_id, jalur, nomor_sk, tanggal_sk,
        periode_mulai_id, tanggal_mulai, menggantikan_penerima_id, pengganti, komponen_ditanggung, nominal_sponsor, keterangan)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
    [pj.mahasiswa_id, pj.jenis_beasiswa_id, pj.id, pj.jalur, nomorSk || null, tanggalSk || null, periode.id,
      tanggalSk || h.isoDate(new Date()), menggantikanId, !!menggantikanId,
      (lama && lama.komponen_ditanggung) || jenis.komponen_ditanggung_default, lama ? lama.nominal_sponsor : null,
      menggantikanId ? 'Penerima pengganti' : null]);
  await c.query(`UPDATE pengajuan_beasiswa SET status = 'disetujui', diputuskan_oleh = $1, diputuskan_at = now() WHERE id = $2`, [userId, pj.id]);
  return { pj, penerima };
}

module.exports = { buat, kelayakan, setujui, ipkTerakhir };
