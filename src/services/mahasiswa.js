const db = require('../db');
const h = require('../utils/helpers');
const config = require('../config');

const FIELDS = ['nim', 'no_pendaftaran', 'kelas', 'nik', 'no_kk', 'nama', 'jenis_kelamin', 'tempat_lahir', 'tanggal_lahir', 'prodi_id', 'angkatan', 'email',
  'no_hp', 'alamat', 'kelurahan', 'kecamatan', 'kabupaten_kota', 'provinsi', 'nama_ayah', 'nama_ibu', 'pekerjaan_ortu',
  'penghasilan_ortu', 'jumlah_tanggungan', 'nilai_rata_rapor', 'status_akademik', 'bank_nama', 'bank_no_rekening', 'bank_atas_nama'];

/** Bersihkan input form/CSV menjadi objek mahasiswa */
function fromInput(b) {
  const d = {};
  for (const f of FIELDS) if (b[f] !== undefined) d[f] = h.str(b[f]);
  if (d.prodi_id !== undefined) d.prodi_id = h.int(d.prodi_id);
  if (d.angkatan !== undefined) d.angkatan = h.int(d.angkatan);
  if (d.penghasilan_ortu !== undefined) d.penghasilan_ortu = h.num(d.penghasilan_ortu);
  if (d.jumlah_tanggungan !== undefined) d.jumlah_tanggungan = h.int(d.jumlah_tanggungan);
  if (d.nilai_rata_rapor !== undefined) d.nilai_rata_rapor = h.dec(d.nilai_rata_rapor);
  if (d.jenis_kelamin) d.jenis_kelamin = d.jenis_kelamin.toUpperCase().slice(0, 1);
  if (d.status_akademik === null) delete d.status_akademik;
  if (d.nik && !/^\d{16}$/.test(d.nik)) throw h.fail(`NIK ${d.nik} harus 16 digit angka.`);
  return d;
}

function emailDefault(nim) { return `${nim}@${config.mahasiswa.emailDomain}`.toLowerCase(); }

/** Buat mahasiswa + akun login (email; password awal dari konfigurasi, default password123) */
async function create(c, data) {
  if (!data.nim || !data.nama || !data.prodi_id || !data.angkatan) throw h.fail('NPM, nama, prodi, dan angkatan wajib diisi.');
  data.email = (data.email || emailDefault(data.nim)).toLowerCase();
  const dipakai = await c.one('SELECT id FROM users WHERE lower(email) = $1', [data.email]);
  if (dipakai) throw h.fail(`Email ${data.email} sudah dipakai akun lain.`);
  const user = await c.one(
    `INSERT INTO users (username, password_hash, nama, email, role, wajib_ganti_password)
     VALUES ($1,$2,$3,$4,'mahasiswa',$5) RETURNING id`,
    [data.nim, h.hashPassword(config.mahasiswa.passwordAwal), data.nama, data.email, config.mahasiswa.wajibGantiPassword]);
  const cols = Object.keys(data).filter((k) => data[k] !== undefined);
  const m = await c.one(
    `INSERT INTO mahasiswa (user_id, ${cols.join(',')}) VALUES ($1, ${cols.map((_, i) => `$${i + 2}`).join(',')}) RETURNING *`,
    [user.id, ...cols.map((k) => data[k])]);
  return m;
}

async function update(c, id, data) {
  const cols = Object.keys(data).filter((k) => data[k] !== undefined && k !== 'nim');
  if (!cols.length) return null;
  const m = await c.one(`UPDATE mahasiswa SET ${cols.map((k, i) => `${k} = $${i + 1}`).join(', ')} WHERE id = $${cols.length + 1} RETURNING *`,
    [...cols.map((k) => data[k]), id]);
  if (m && m.user_id && data.nama) {
    if (m.email) {
      const dipakai = await c.one('SELECT id FROM users WHERE lower(email) = lower($1) AND id <> $2', [m.email, m.user_id]);
      if (dipakai) throw h.fail(`Email ${m.email} sudah dipakai akun lain.`);
    }
    await c.query('UPDATE users SET nama = $1, email = COALESCE(lower($2), email) WHERE id = $3', [m.nama, m.email, m.user_id]);
  }
  return m;
}

/** Data lengkap untuk halaman detail & grafik kemajuan */
async function profil(id) {
  const m = await db.one(
    `SELECT m.*, p.nama AS prodi, p.fakultas_id, f.nama AS fakultas, r.desil, r.program_bansos, r.sumber AS sumber_desil,
            r.status_verifikasi AS desil_verifikasi, r.id AS dtsen_id
     FROM mahasiswa m JOIN prodi p ON p.id = m.prodi_id JOIN fakultas f ON f.id = p.fakultas_id
     LEFT JOIN referensi_dtsen r ON r.nik = m.nik WHERE m.id = $1`, [id]);
  if (!m) return null;
  const [penerima, akademik, kehadiran, pencairan, peringatan] = await Promise.all([
    db.query(`SELECT pb.*, jb.nama AS jenis, jb.kode, jb.min_ipk, pm.nama AS periode_mulai
              FROM penerima_beasiswa pb JOIN jenis_beasiswa jb ON jb.id = pb.jenis_beasiswa_id
              JOIN periode_akademik pm ON pm.id = pb.periode_mulai_id WHERE pb.mahasiswa_id = $1 ORDER BY pb.tanggal_mulai DESC`, [id]),
    db.query(`SELECT DISTINCT ON (la.periode_id) la.*, p.nama AS periode, p.kode AS periode_kode
              FROM laporan_akademik la JOIN penerima_beasiswa pb ON pb.id = la.penerima_id
              JOIN periode_akademik p ON p.id = la.periode_id
              WHERE pb.mahasiswa_id = $1 ORDER BY la.periode_id, (la.status = 'disetujui') DESC, la.id DESC`, [id]),
    db.query(`SELECT k.*, p.nama AS periode, p.kode AS periode_kode FROM v_rekap_kehadiran k
              JOIN periode_akademik p ON p.id = k.periode_id WHERE k.mahasiswa_id = $1 ORDER BY p.tanggal_mulai`, [id]),
    db.query(`SELECT pc.*, jb.nama AS jenis, p.nama AS periode FROM pencairan pc
              JOIN penerima_beasiswa pb ON pb.id = pc.penerima_id JOIN jenis_beasiswa jb ON jb.id = pb.jenis_beasiswa_id
              JOIN periode_akademik p ON p.id = pc.periode_id
              WHERE pb.mahasiswa_id = $1 ORDER BY COALESCE(pc.tanggal_cair, pc.created_at::date) DESC, pc.id DESC`, [id]),
    db.query(`SELECT pr.*, jb.nama AS jenis, p.nama AS periode FROM peringatan pr
              JOIN penerima_beasiswa pb ON pb.id = pr.penerima_id JOIN jenis_beasiswa jb ON jb.id = pb.jenis_beasiswa_id
              JOIN periode_akademik p ON p.id = pr.periode_id WHERE pb.mahasiswa_id = $1 ORDER BY pr.created_at DESC`, [id]),
  ]);
  // tambahkan IPS/IPK dari SIAKAD (hasil impor) untuk periode yang belum ada laporannya
  const siakad = await db.query(
    `SELECT s.periode_id, s.semester AS semester_ke, s.ips, s.ipk, s.sks AS sks_semester, s.total_sks AS sks_kumulatif,
            'siakad' AS status, p.nama AS periode, p.kode AS periode_kode
     FROM status_semester s JOIN periode_akademik p ON p.id = s.periode_id WHERE s.mahasiswa_id = $1 AND s.ipk IS NOT NULL`, [id]);
  for (const s of siakad) if (!akademik.some((a) => a.periode_id === s.periode_id)) akademik.push(s);
  akademik.sort((a, b) => String(a.periode_kode).localeCompare(String(b.periode_kode)));
  const semester = await db.query(
    `SELECT s.*, p.nama AS periode FROM status_semester s JOIN periode_akademik p ON p.id = s.periode_id
     WHERE s.mahasiswa_id = $1 ORDER BY p.tanggal_mulai DESC`, [id]);
  const totalDiterima = pencairan.filter((p) => p.status === 'dicairkan').reduce((s, p) => s + Number(p.nominal_total), 0);
  return { m, penerima, akademik, kehadiran, pencairan, peringatan, totalDiterima, semester };
}

module.exports = { emailDefault, FIELDS, fromInput, create, update, profil };
