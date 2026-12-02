/**
 * Impor data penerima beasiswa dari CSV.
 *
 * Format yang diterima:
 *  (a) CSV hasil `scripts/excel-ke-csv.py` (kolom: npm, no_pendaftaran, nama, ..., ips, ipk), atau
 *  (b) sheet "ALL Beasiswa" yang disimpan sebagai CSV
 *      (NO, NPM, NAMA, FAKULTAS, PROGRAM STUDI, JENIS BEASISWA, KOMPONEN BIAYA YANG DITANGGUNG,
 *       JUMLAH UKT DARI SPONSOR, KETERANGAN, Status KRS [, No HP]).
 *
 * Proses (set-based agar cepat untuk ribuan baris):
 *  1. validasi & normalisasi baris -> tabel staging `impor_penerima`
 *  2. buat prodi / jenis beasiswa yang belum ada
 *  3. upsert mahasiswa, buat akun login (email + password awal)
 *  4. upsert penerima beasiswa aktif (komponen ditanggung, nominal UKT sponsor, keterangan)
 *  5. simpan status semester (status KRS, IPS, IPK) untuk periode impor
 *  Penerima aktif yang TIDAK ada di file hanya dilaporkan, tidak otomatis dihentikan.
 */
const crypto = require('crypto');
const db = require('../db');
const h = require('../utils/helpers');
const config = require('../config');

const KOLOM = ['npm', 'no_pendaftaran', 'nama', 'jenis_kelamin', 'kelas', 'fakultas', 'nama_fakultas', 'prodi', 'angkatan',
  'jenis_beasiswa', 'komponen_ditanggung', 'nominal_sponsor', 'keterangan', 'sponsor', 'catatan', 'status_krs', 'no_hp',
  'email', 'status_smt', 'semester', 'sks', 'total_sks', 'ips', 'ipk'];

// alias judul kolom (format sheet Excel) -> kolom standar
const ALIAS = {
  nim: 'npm', program_studi: 'prodi', komponen_biaya_yang_ditanggung: 'komponen_ditanggung',
  jumlah_ukt_dari_sponsor: 'nominal_sponsor', no_hp: 'no_hp', nohp: 'no_hp', mobile_phone: 'no_hp', 'e-mail': 'email',
};
const FAK = [['pascasarjana', 'SPS'], ['agama islam', 'FAI'], ['ekonomi', 'FEB'], ['hukum', 'FH'], ['kesehatan', 'FIKES'],
  ['keguruan', 'FKIP'], ['teknik', 'FTS']];
const KANON = {
  'beasiswa cendekia baznas (bcb)': 'Beasiswa Cendekia BAZNAS (BCB)',
  'beasiswa kabupaten belitung': 'Beasiswa Pemerintah Kab. Belitung',
  'beasiswa kip skema 2': 'Beasiswa KIP Kuliah Skema 2',
  'bantuan biaya pendidikan/kip skema 2': 'Beasiswa KIP Kuliah Skema 2',
  'beasiswa mentri esdm ri': 'Beasiswa Menteri ESDM RI',
  'beasiswa menteri energi dan sumber daya mineral republik indonesia': 'Beasiswa Menteri ESDM RI',
  'baznas jawa barat': 'Beasiswa Baznas Jawa Barat',
  "beasiswa hafidz qur'an mahasiswa asing": 'Beasiswa Hafidz Mahasiswa Asing',
  'beasiswa unggulan': 'Beasiswa Unggulan Kemdikbud',
  'beasiswa unggulan talenta': 'Beasiswa Unggulan Talenta UIKA',
};

function kanonJenis(n) {
  let s = String(n || '').replace(/\s+/g, ' ').trim();
  if (/^beasiswa cendekia baznas \(bcb\)/i.test(s)) s = 'Beasiswa Cendekia BAZNAS (BCB)';
  return KANON[s.toLowerCase()] || s;
}
function kodeFakultas(v) {
  const s = String(v || '').toLowerCase().trim();
  if (FAK.some(([, k]) => k.toLowerCase() === s)) return s.toUpperCase();
  const f = FAK.find(([key]) => s.includes(key));
  return f ? f[1] : null;
}
function digits(v) { return String(v ?? '').replace(/\.0+$/, '').replace(/\D/g, ''); }
function rupiah(v) {
  if (v === null || v === undefined || v === '') return null;
  const d = String(v).replace(/[.,]0+$/, '').replace(/[^\d]/g, '');
  return d.length >= 5 ? Number(d) : null;
}

/** Normalisasi 1 baris CSV -> objek kolom standar (atau lempar error) */
function normalisasi(raw) {
  const r = {};
  for (const [k, v] of Object.entries(raw)) r[ALIAS[k] || k] = typeof v === 'string' ? v.trim() : v;
  const o = {};
  o.npm = digits(r.npm);
  if (o.npm.length < 10) throw new Error(`NPM "${r.npm || ''}" tidak valid`);
  o.nama = h.str(r.nama);
  if (!o.nama) throw new Error('Nama kosong');
  o.fakultas = kodeFakultas(r.fakultas || r.nama_fakultas);
  if (!o.fakultas) throw new Error(`Fakultas "${r.fakultas}" tidak dikenali`);
  o.prodi = h.str(r.prodi);
  if (!o.prodi) throw new Error('Program studi kosong');
  o.jenis_beasiswa = kanonJenis(r.jenis_beasiswa);
  if (!o.jenis_beasiswa) throw new Error('Jenis beasiswa kosong');
  o.no_pendaftaran = h.str(digits(r.no_pendaftaran) || r.no_pendaftaran);
  const jk = String(r.jenis_kelamin || '').toUpperCase();
  o.jenis_kelamin = jk.startsWith('L') ? 'L' : jk.startsWith('P') ? 'P' : null;
  o.kelas = h.str(r.kelas);
  o.nama_fakultas = h.str(r.nama_fakultas);
  o.angkatan = h.int(r.angkatan) || 2000 + parseInt(o.npm.slice(0, 2), 10);
  o.komponen_ditanggung = h.str(r.komponen_ditanggung) === '-' ? null : h.str(r.komponen_ditanggung);
  if (o.komponen_ditanggung && /^\d+(\.0+)?$/.test(o.komponen_ditanggung)) {
    o.komponen_ditanggung = `Biaya Pendidikan Sebesar ${h.rp(Number(o.komponen_ditanggung))}`;
  }
  o.nominal_sponsor = rupiah(r.nominal_sponsor);
  o.keterangan = h.str(r.keterangan);
  o.sponsor = h.str(r.sponsor);
  o.catatan = h.str(r.catatan);
  const krs = String(r.status_krs || '').toLowerCase();
  o.status_krs = krs.includes('belum') ? 'belum' : krs.includes('sudah') ? 'sudah' : null;
  let hp = digits(r.no_hp);
  if (hp && !hp.startsWith('0') && !hp.startsWith('62')) hp = '0' + hp;
  o.no_hp = hp || null;
  o.email = h.str(r.email) ? r.email.toLowerCase() : null;
  o.status_smt = h.str(r.status_smt);
  o.semester = h.int(r.semester);
  o.sks = h.int(r.sks);
  o.total_sks = h.int(r.total_sks);
  o.ips = h.dec(r.ips);
  o.ipk = h.dec(r.ipk);
  for (const k of ['ips', 'ipk']) if (o[k] !== null && (o[k] < 0 || o[k] > 4)) o[k] = null;
  return o;
}

function inisial(nama) {
  return nama.replace(/\(.*?\)/g, '').split(/\s+/).filter((w) => w && !/^(dan|&|of)$/i.test(w))
    .map((w) => w[0].toUpperCase()).join('').slice(0, 5) || 'P';
}

/**
 * @param rows  array objek hasil parseCsv
 * @param opts  { periodeId, userId, namaFile }
 */
async function imporPenerima(rows, { periodeId, userId, namaFile }) {
  const periode = await db.one('SELECT * FROM periode_akademik WHERE id = $1', [periodeId]);
  if (!periode) throw h.fail('Periode impor tidak ditemukan.');
  const valid = []; const errors = [];
  rows.forEach((raw, i) => {
    try { valid.push({ baris: i + 2, ...normalisasi(raw) }); } catch (e) { errors.push({ baris: i + 2, npm: raw.npm || raw.nim, error: e.message }); }
  });
  if (!valid.length) return { total: rows.length, errors, ringkas: null };

  const batch = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const cols = ['batch_id', 'baris', ...KOLOM];
  const ringkas = await db.tx(async (c) => {
    // 1. staging
    for (let i = 0; i < valid.length; i += 400) {
      const chunk = valid.slice(i, i + 400);
      const params = [];
      const tuples = chunk.map((v) => {
        const vals = [batch, v.baris, ...KOLOM.map((k) => (v[k] === undefined ? null : v[k]))];
        return `(${vals.map((x) => { params.push(x); return `$${params.length}`; }).join(',')})`;
      });
      await c.query(`INSERT INTO impor_penerima (${cols.join(',')}) VALUES ${tuples.join(',')}`, params);
    }

    // 2a. prodi baru
    const prodiBaru = await c.query(
      `SELECT DISTINCT f.id AS fakultas_id, f.kode AS fak, i.prodi FROM impor_penerima i JOIN fakultas f ON f.kode = i.fakultas
       WHERE i.batch_id = $1 AND NOT EXISTS (SELECT 1 FROM prodi p WHERE p.fakultas_id = f.id AND lower(p.nama) = lower(i.prodi))`, [batch]);
    const kodeAda = new Set((await c.query('SELECT kode FROM prodi')).map((p) => p.kode));
    for (const p of prodiBaru) {
      let kode = `${p.fak}-${inisial(p.prodi)}`; let n = 2;
      while (kodeAda.has(kode)) kode = `${p.fak}-${inisial(p.prodi)}${n++}`;
      kodeAda.add(kode);
      await c.query('INSERT INTO prodi (fakultas_id, kode, nama, jenjang) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING',
        [p.fakultas_id, kode, p.prodi, /\(S2\)|magister/i.test(p.prodi) ? 'S2' : 'S1']);
    }

    // 2b. jenis beasiswa baru (default; admin melengkapi syarat & nominal di menu Jenis beasiswa)
    const jenisBaru = await c.query(
      `SELECT DISTINCT i.jenis_beasiswa AS nama FROM impor_penerima i WHERE i.batch_id = $1
       AND NOT EXISTS (SELECT 1 FROM jenis_beasiswa j WHERE lower(j.nama) = lower(i.jenis_beasiswa))`, [batch]);
    for (const j of jenisBaru) {
      const afirmasi = /afirmasi/i.test(j.nama);
      const kode = `${inisial(j.nama)}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
      const row = await c.one(
        `INSERT INTO jenis_beasiswa (kode, nama, kategori, sumber_dana, kuota, min_ipk, min_kehadiran_pembinaan,
           wajib_laporan_akademik, wajib_laporan_keuangan, wajib_laporan_tagihan, mekanisme_penyaluran)
         VALUES ($1,$2,$3,'internal',0,$4,$5,$6,$6,$6,$7) RETURNING id`,
        [kode, j.nama, afirmasi ? 'afirmasi' : 'beasiswa', afirmasi ? 0 : 2.75, afirmasi ? 0 : 75, !afirmasi,
          afirmasi ? 'dibayar_mahasiswa' : 'rekening_universitas']);
      if (!afirmasi) await c.query(`INSERT INTO komponen_beasiswa (jenis_beasiswa_id, nama, nominal, dibayar_ke) VALUES ($1,'Biaya pendidikan (UKT) dari sponsor',0,'kampus')`, [row.id]);
    }

    // 3. mahasiswa
    const mhs = await c.query(
      `INSERT INTO mahasiswa (nim, no_pendaftaran, nama, jenis_kelamin, kelas, prodi_id, angkatan, no_hp, email)
       SELECT DISTINCT ON (i.npm) i.npm, i.no_pendaftaran, i.nama, i.jenis_kelamin, i.kelas, p.id, i.angkatan, i.no_hp, i.email
       FROM impor_penerima i JOIN fakultas f ON f.kode = i.fakultas
       JOIN prodi p ON p.fakultas_id = f.id AND lower(p.nama) = lower(i.prodi)
       WHERE i.batch_id = $1 ORDER BY i.npm, i.baris
       ON CONFLICT (nim) DO UPDATE SET
         nama = EXCLUDED.nama,
         no_pendaftaran = COALESCE(EXCLUDED.no_pendaftaran, mahasiswa.no_pendaftaran),
         jenis_kelamin = COALESCE(EXCLUDED.jenis_kelamin, mahasiswa.jenis_kelamin),
         kelas = COALESCE(EXCLUDED.kelas, mahasiswa.kelas),
         prodi_id = EXCLUDED.prodi_id,
         no_hp = COALESCE(EXCLUDED.no_hp, mahasiswa.no_hp),
         email = COALESCE(EXCLUDED.email, mahasiswa.email)
       RETURNING (xmax = 0) AS baru`, [batch]);

    // 3b. akun login mahasiswa: username NPM, email, password awal
    const hash = h.hashPassword(config.mahasiswa.passwordAwal);
    const akun = await c.query(
      `INSERT INTO users (username, password_hash, nama, email, role, wajib_ganti_password)
       SELECT m.nim, $2, m.nama, lower(COALESCE(m.email, m.nim || '@' || $3)), 'mahasiswa', $4
       FROM mahasiswa m WHERE m.user_id IS NULL AND m.nim IN (SELECT npm FROM impor_penerima WHERE batch_id = $1)
       ON CONFLICT DO NOTHING RETURNING id`, [batch, hash, config.mahasiswa.emailDomain, config.mahasiswa.wajibGantiPassword]);
    await c.query(
      `UPDATE mahasiswa m SET user_id = u.id, email = COALESCE(m.email, u.email)
       FROM users u WHERE u.username = m.nim AND u.role = 'mahasiswa' AND m.user_id IS NULL`);
    // sinkronkan email akun bila file membawa email baru
    await c.query(
      `UPDATE users u SET email = lower(i.email) FROM impor_penerima i JOIN mahasiswa m ON m.nim = i.npm
       WHERE i.batch_id = $1 AND i.email IS NOT NULL AND u.id = m.user_id AND u.email IS DISTINCT FROM lower(i.email)
         AND NOT EXISTS (SELECT 1 FROM users x WHERE lower(x.email) = lower(i.email) AND x.id <> u.id)`, [batch]);

    // 4. penerima: perbarui yang sudah aktif, tambah yang belum
    const diperbarui = await c.query(
      `UPDATE penerima_beasiswa pb SET komponen_ditanggung = COALESCE(i.komponen_ditanggung, pb.komponen_ditanggung),
         nominal_sponsor = COALESCE(i.nominal_sponsor, pb.nominal_sponsor), keterangan = COALESCE(i.keterangan, pb.keterangan),
         sponsor = COALESCE(i.sponsor, pb.sponsor), catatan = COALESCE(i.catatan, pb.catatan)
       FROM impor_penerima i JOIN mahasiswa m ON m.nim = i.npm JOIN jenis_beasiswa j ON lower(j.nama) = lower(i.jenis_beasiswa)
       WHERE i.batch_id = $1 AND pb.mahasiswa_id = m.id AND pb.jenis_beasiswa_id = j.id AND pb.status IN ('aktif','peringatan')
       RETURNING pb.id`, [batch]);
    const baru = await c.query(
      `INSERT INTO penerima_beasiswa (mahasiswa_id, jenis_beasiswa_id, jalur, nomor_sk, periode_mulai_id, tanggal_mulai, pengganti,
          komponen_ditanggung, nominal_sponsor, sponsor, keterangan, catatan)
       SELECT DISTINCT ON (m.id, j.id) m.id, j.id, 'IMPOR', sk.nomor_sk, $2, $3, j.nama ILIKE '%pengganti%',
          COALESCE(i.komponen_ditanggung, j.komponen_ditanggung_default), i.nominal_sponsor, i.sponsor, i.keterangan, i.catatan
       FROM impor_penerima i JOIN mahasiswa m ON m.nim = i.npm JOIN jenis_beasiswa j ON lower(j.nama) = lower(i.jenis_beasiswa)
       LEFT JOIN sk_beasiswa sk ON sk.jenis_beasiswa_id = j.id AND sk.periode_id = $2
       WHERE i.batch_id = $1 AND NOT EXISTS (SELECT 1 FROM penerima_beasiswa x WHERE x.mahasiswa_id = m.id
             AND x.jenis_beasiswa_id = j.id AND x.status IN ('aktif','peringatan'))
       ORDER BY m.id, j.id, i.baris
       RETURNING id`, [batch, periode.id, periode.tanggal_mulai]);

    // 5. status semester (KRS, IPS, IPK) periode impor
    const st = await c.query(
      `INSERT INTO status_semester (mahasiswa_id, periode_id, status_krs, status_smt, semester, sks, total_sks, ips, ipk, sumber)
       SELECT DISTINCT ON (m.id) m.id, $2, i.status_krs, i.status_smt, i.semester, i.sks, i.total_sks, i.ips, i.ipk, 'impor_excel'
       FROM impor_penerima i JOIN mahasiswa m ON m.nim = i.npm
       WHERE i.batch_id = $1 AND (i.status_krs IS NOT NULL OR i.ipk IS NOT NULL)
       ORDER BY m.id, i.baris
       ON CONFLICT (mahasiswa_id, periode_id) DO UPDATE SET
         status_krs = COALESCE(EXCLUDED.status_krs, status_semester.status_krs), status_smt = COALESCE(EXCLUDED.status_smt, status_semester.status_smt),
         semester = COALESCE(EXCLUDED.semester, status_semester.semester), sks = COALESCE(EXCLUDED.sks, status_semester.sks),
         total_sks = COALESCE(EXCLUDED.total_sks, status_semester.total_sks), ips = COALESCE(EXCLUDED.ips, status_semester.ips),
         ipk = COALESCE(EXCLUDED.ipk, status_semester.ipk), updated_at = now()
       RETURNING mahasiswa_id`, [batch, periode.id]);

    // 6. penerima aktif yang tidak tercantum di file (untuk ditinjau)
    const tidakAda = await c.query(
      `SELECT pb.id, m.nim, m.nama, j.nama AS jenis FROM penerima_beasiswa pb
       JOIN mahasiswa m ON m.id = pb.mahasiswa_id JOIN jenis_beasiswa j ON j.id = pb.jenis_beasiswa_id
       WHERE pb.status IN ('aktif','peringatan')
         AND j.id IN (SELECT j2.id FROM jenis_beasiswa j2 JOIN impor_penerima i ON lower(i.jenis_beasiswa) = lower(j2.nama) WHERE i.batch_id = $1)
         AND NOT EXISTS (SELECT 1 FROM impor_penerima i WHERE i.batch_id = $1 AND i.npm = m.nim AND lower(i.jenis_beasiswa) = lower(j.nama))
       ORDER BY j.nama, m.nim`, [batch]);

    await c.query('DELETE FROM impor_penerima WHERE batch_id = $1', [batch]);
    return {
      prodiBaru: prodiBaru.length, jenisBaru: jenisBaru.map((j) => j.nama),
      mahasiswaBaru: mhs.filter((x) => x.baru).length, mahasiswaDiperbarui: mhs.filter((x) => !x.baru).length,
      akunBaru: akun.length, penerimaBaru: baru.length, penerimaDiperbarui: diperbarui.length,
      statusSemester: st.length, tidakAdaDiFile: tidakAda,
    };
  });

  await db.query(
    'INSERT INTO import_log (jenis, nama_file, jumlah_baris, berhasil, gagal, error_detail, diimport_oleh) VALUES ($1,$2,$3,$4,$5,$6,$7)',
    ['penerima', namaFile || null, rows.length, valid.length, errors.length,
      JSON.stringify({ errors: errors.slice(0, 200), ringkas: { ...ringkas, tidakAdaDiFile: ringkas.tidakAdaDiFile.length } }), userId || null]);
  return { total: rows.length, valid: valid.length, errors, ringkas };
}

module.exports = { imporPenerima, normalisasi, KOLOM };
