/**
 * Penyedia data desil (DTSEN).
 *
 * cekbansos.kemensos.go.id adalah layanan publik berbasis formulir NIK + captcha dan
 * TIDAK menyediakan API publik. Mengotomasi/scraping situs tersebut (apalagi melewati
 * captcha) tidak dibenarkan. Karena itu sistem memakai tiga sumber data yang sah:
 *
 *  1. Basis data lokal `referensi_dtsen` - diisi dari impor file resmi Dinas Sosial
 *     (ekspor SIKS-NG/DTSEN by name by address hasil kerja sama/MoU) -> sumber utama.
 *  2. Cek manual terverifikasi - petugas membuka cekbansos.kemensos.go.id, mencatat
 *     desil + mengunggah tangkapan layar sebagai bukti.
 *  3. Adapter API (opsional) - bila kampus memperoleh akses resmi (mis. via SPLP Komdigi /
 *     Pusdatin Kemensos / Dinsos), isi DESIL_PROVIDER=api + DTSEN_API_URL/KEY. Format
 *     respons dinormalisasi di fungsi `normalisasi()` agar mudah disesuaikan.
 */
const db = require('../db');
const config = require('../config');

const CEKBANSOS_URL = 'https://cekbansos.kemensos.go.id/';
const CEK_DTSEN_BPS_URL = 'https://dtsen-form.bps.go.id/';

/** Cari di basis data lokal */
async function cariLokal(nik) {
  if (!nik) return null;
  return db.one('SELECT * FROM referensi_dtsen WHERE nik = $1', [String(nik).trim()]);
}

/** Normalisasi respons API eksternal ke bentuk standar. Sesuaikan dengan spesifikasi API resmi. */
function normalisasi(data) {
  const d = data && (data.data || data.result || data);
  if (!d) return null;
  return {
    nik: d.nik || d.NIK,
    nama: d.nama || d.NAMA || d.nama_lengkap,
    desil: Number(d.desil || d.DESIL || d.desil_nasional) || null,
    program_bansos: d.program || d.bansos || d.program_bansos || [],
    kabupaten_kota: d.kabupaten || d.kab_kota || null,
    kecamatan: d.kecamatan || null,
    desa_kelurahan: d.kelurahan || d.desa || null,
  };
}

/** Panggil API resmi (hanya bila DESIL_PROVIDER=api) */
async function cariApi(nik) {
  const { apiUrl, apiKey, timeoutMs } = config.desil;
  if (config.desil.provider !== 'api' || !apiUrl) {
    throw new Error('Integrasi API DTSEN belum dikonfigurasi (DESIL_PROVIDER=api, DTSEN_API_URL).');
  }
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ nik }),
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`API DTSEN merespons ${res.status}`);
    return normalisasi(await res.json());
  } finally { clearTimeout(t); }
}

/** Simpan / perbarui data referensi */
async function simpan(data, userId, client = db) {
  const program = Array.isArray(data.program_bansos) ? data.program_bansos
    : String(data.program_bansos || '').split(/[|;,]/).map((s) => s.trim()).filter(Boolean);
  return client.one(
    `INSERT INTO referensi_dtsen (nik, no_kk, nama, jenis_kelamin, tanggal_lahir, alamat, desa_kelurahan, kecamatan,
        kabupaten_kota, provinsi, desil, program_bansos, sumber, periode_data, tanggal_cek, bukti_file,
        status_verifikasi, diverifikasi_oleh, catatan)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
     ON CONFLICT (nik) DO UPDATE SET
        no_kk = COALESCE(EXCLUDED.no_kk, referensi_dtsen.no_kk),
        nama = EXCLUDED.nama,
        jenis_kelamin = COALESCE(EXCLUDED.jenis_kelamin, referensi_dtsen.jenis_kelamin),
        tanggal_lahir = COALESCE(EXCLUDED.tanggal_lahir, referensi_dtsen.tanggal_lahir),
        alamat = COALESCE(EXCLUDED.alamat, referensi_dtsen.alamat),
        desa_kelurahan = COALESCE(EXCLUDED.desa_kelurahan, referensi_dtsen.desa_kelurahan),
        kecamatan = COALESCE(EXCLUDED.kecamatan, referensi_dtsen.kecamatan),
        kabupaten_kota = COALESCE(EXCLUDED.kabupaten_kota, referensi_dtsen.kabupaten_kota),
        provinsi = COALESCE(EXCLUDED.provinsi, referensi_dtsen.provinsi),
        desil = EXCLUDED.desil,
        program_bansos = EXCLUDED.program_bansos,
        sumber = EXCLUDED.sumber,
        periode_data = COALESCE(EXCLUDED.periode_data, referensi_dtsen.periode_data),
        tanggal_cek = COALESCE(EXCLUDED.tanggal_cek, referensi_dtsen.tanggal_cek),
        bukti_file = COALESCE(EXCLUDED.bukti_file, referensi_dtsen.bukti_file),
        status_verifikasi = EXCLUDED.status_verifikasi,
        diverifikasi_oleh = COALESCE(EXCLUDED.diverifikasi_oleh, referensi_dtsen.diverifikasi_oleh),
        catatan = COALESCE(EXCLUDED.catatan, referensi_dtsen.catatan),
        updated_at = now()
     RETURNING *`,
    [data.nik, data.no_kk || null, data.nama, data.jenis_kelamin || null, data.tanggal_lahir || null, data.alamat || null,
      data.desa_kelurahan || null, data.kecamatan || null, data.kabupaten_kota || null, data.provinsi || null,
      data.desil || null, program, data.sumber || 'cek_manual', data.periode_data || null, data.tanggal_cek || null,
      data.bukti_file || null, data.status_verifikasi || 'belum', data.status_verifikasi === 'valid' ? userId : null,
      data.catatan || null]);
}

module.exports = { CEKBANSOS_URL, CEK_DTSEN_BPS_URL, cariLokal, cariApi, simpan, normalisasi };
