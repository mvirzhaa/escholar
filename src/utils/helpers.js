const crypto = require('crypto');

// ---------------- Password (scrypt bawaan Node, tanpa dependensi) ----------------
function hashPassword(plain) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(plain), salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}
function verifyPassword(plain, stored) {
  if (!stored || !stored.startsWith('scrypt$')) return false;
  const [, salt, hash] = stored.split('$');
  const test = crypto.scryptSync(String(plain), salt, 64);
  const ref = Buffer.from(hash, 'hex');
  return ref.length === test.length && crypto.timingSafeEqual(ref, test);
}

// ---------------- Format ----------------
const BULAN = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus',
  'September', 'Oktober', 'November', 'Desember'];

function rp(n) {
  if (n === null || n === undefined || n === '') return '-';
  return 'Rp ' + Math.round(Number(n)).toLocaleString('id-ID');
}
function angka(n, d = 0) {
  if (n === null || n === undefined || n === '') return '-';
  return Number(n).toLocaleString('id-ID', { minimumFractionDigits: d, maximumFractionDigits: d });
}
function toDate(d) {
  if (!d) return null;
  if (d instanceof Date) return d;
  if (/^\d{4}-\d{2}-\d{2}$/.test(d)) { const [y, m, dd] = d.split('-').map(Number); return new Date(y, m - 1, dd); }
  return new Date(d);
}
function tgl(d) {
  const x = toDate(d);
  if (!x || isNaN(x)) return '-';
  return `${x.getDate()} ${BULAN[x.getMonth()]} ${x.getFullYear()}`;
}
function tglJam(d) {
  const x = toDate(d);
  if (!x || isNaN(x)) return '-';
  return `${tgl(x)} ${String(x.getHours()).padStart(2, '0')}:${String(x.getMinutes()).padStart(2, '0')}`;
}
function isoDate(d) {
  const x = toDate(d) || new Date();
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
}
function namaBulan(ym) { // '2026-11' -> 'November 2026'
  const [y, m] = String(ym).split('-').map(Number);
  return `${BULAN[m - 1]} ${y}`;
}

// ---------------- Label & badge ----------------
const LABEL = {
  role: { admin: 'Admin BAAK', operator: 'Operator BAAK', wadek3: 'Wakil Dekan III', pembina: 'Pembina', pimpinan: 'Pimpinan', mahasiswa: 'Mahasiswa' },
  jalur: { PMB: 'Penerimaan Mahasiswa Baru', REKOMENDASI_WADEK3: 'Rekomendasi Wadek III', IMPOR: 'Data awal (impor rekap BAAK)', PENGGANTI: 'Penerima pengganti' },
  jalurPendek: { PMB: 'PMB', REKOMENDASI_WADEK3: 'Rekomendasi WD III', IMPOR: 'Data awal', PENGGANTI: 'Pengganti' },
  skema: { bulanan: 'Bulanan', semesteran: 'Per semester', sekali: 'Sekali bayar' },
  sumberDana: { pemerintah: 'Pemerintah', yayasan: 'Yayasan', swasta: 'Swasta/CSR/Kerjasama', zakat: 'Lembaga zakat (BAZNAS/UPZ)', alumni: 'Alumni', perorangan: 'Perorangan (Orang Tua Asuh)', internal: 'Internal kampus' },
  kategoriBelanja: {
    ukt: 'UKT / biaya kuliah', buku_alat: 'Buku & alat kuliah', transportasi: 'Transportasi',
    tempat_tinggal: 'Tempat tinggal / kos', konsumsi: 'Konsumsi', kesehatan: 'Kesehatan',
    internet_pulsa: 'Internet & pulsa', kegiatan_akademik: 'Kegiatan akademik', lainnya: 'Lainnya',
  },
  jenisKegiatan: {
    mentoring: 'Mentoring', seminar: 'Seminar', pelatihan_softskill: 'Pelatihan soft skill',
    kajian_keagamaan: 'Kajian keagamaan', kewirausahaan: 'Kewirausahaan', pengabdian: 'Pengabdian masyarakat', lainnya: 'Lainnya',
  },
  alasanBerhenti: {
    ipk_tidak_memenuhi: 'IPK tidak memenuhi syarat', kehadiran_pembinaan: 'Kehadiran pembinaan kurang',
    tidak_lapor: 'Tidak menyampaikan laporan', lulus: 'Lulus', mengundurkan_diri: 'Mengundurkan diri',
    cuti_akademik: 'Cuti akademik', drop_out: 'Drop out', meninggal_dunia: 'Meninggal dunia',
    pelanggaran_etik: 'Pelanggaran etik/disiplin', menerima_beasiswa_lain: 'Menerima beasiswa lain (ganda)',
    masa_berakhir: 'Masa beasiswa berakhir', lainnya: 'Lainnya',
  },
  statusAkademik: { aktif: 'Aktif', cuti: 'Cuti', lulus: 'Lulus', drop_out: 'Drop out', mengundurkan_diri: 'Mengundurkan diri', meninggal: 'Meninggal' },
  mekanisme: {
    rekening_universitas: 'Disalurkan melalui rekening Universitas',
    rekening_mahasiswa: 'Disalurkan ke rekening mahasiswa (mahasiswa menyetor biaya ke Universitas)',
    dibayar_mahasiswa: 'Biaya dibayar langsung oleh mahasiswa (jalur afirmasi)',
  },
  komponenTagihan: {
    uang_gedung: 'Uang gedung', spp: 'SPP', sks: 'Biaya SKS', uas: 'UAS', praktikum: 'Praktikum',
    herr: 'Her-registrasi', upm: 'UPM', ukt: 'UKT (paket)', lainnya: 'Lainnya',
  },
  krs: { sudah: 'Sudah KRS', belum: 'Belum KRS' },
  program: ['PKH', 'BPNT', 'PBI-JK', 'PIP', 'KIP-K', 'BLT', 'Lainnya'],
};

const BADGE = {
  diajukan: 'primary', diverifikasi: 'info', cadangan: 'secondary', disetujui: 'success', ditolak: 'danger',
  aktif: 'success', peringatan: 'warning', dihentikan: 'danger', selesai: 'dark',
  draft: 'secondary', revisi: 'warning', ditunda: 'warning', dicairkan: 'success',
  terjadwal: 'primary', berlangsung: 'info', dibatalkan: 'danger',
  hadir: 'success', izin: 'info', sakit: 'secondary', alpa: 'danger',
  siakad: 'light', sudah: 'success', belum: 'danger',
  diusulkan: 'primary', valid: 'success', tidak_valid: 'danger', belum: 'secondary',
};
function badge(status, teks) {
  const s = status || '-';
  return `<span class="badge text-bg-${BADGE[s] || 'light'}">${escapeHtml(teks || s.replace(/_/g, ' '))}</span>`;
}
function desilBadge(d) {
  if (!d) return '<span class="badge text-bg-light border">tidak terdata</span>';
  const cls = d <= 2 ? 'danger' : d <= 4 ? 'warning' : d <= 6 ? 'info' : 'secondary';
  return `<span class="badge text-bg-${cls}">Desil ${d}</span>`;
}
function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---------------- Input ----------------
function toArray(v) {
  if (v === undefined || v === null || v === '') return [];
  return Array.isArray(v) ? v : [v];
}
function num(v, def = null) {
  if (v === undefined || v === null || String(v).trim() === '') return def;
  const n = Number(String(v).replace(/\./g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : def;
}
/** Angka desimal dengan koma/titik (IPK 3,45 atau 3.45) */
function dec(v, def = null) {
  if (v === undefined || v === null || String(v).trim() === '') return def;
  const n = Number(String(v).trim().replace(',', '.'));
  return Number.isFinite(n) ? n : def;
}
function int(v, def = null) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : def;
}
function str(v) {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  return s === '' ? null : s;
}
function bool(v) { return v === 'on' || v === 'true' || v === '1' || v === true; }

// ---------------- CSV ----------------
function csvEscape(v) {
  if (v === null || v === undefined) return '';
  const s = Array.isArray(v) ? v.join('|') : (v instanceof Date ? v.toISOString() : String(v));
  return /[",;\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
/** columns: [{key, label}] */
function toCsv(rows, columns) {
  const head = columns.map((c) => csvEscape(c.label)).join(',');
  const body = rows.map((r, i) => columns.map((c) => csvEscape(typeof c.key === 'function' ? c.key(r, i) : r[c.key])).join(','));
  return '﻿' + [head, ...body].join('\r\n');
}
function sendCsv(res, filename, rows, columns) {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(toCsv(rows, columns));
}
/** Parser CSV sederhana (mendukung tanda kutip, pemisah , atau ;) -> array objek */
function parseCsv(text) {
  text = String(text).replace(/^﻿/, '');
  const firstLine = text.split(/\r?\n/)[0] || '';
  const sep = (firstLine.match(/;/g) || []).length > (firstLine.match(/,/g) || []).length ? ';' : ',';
  const rows = [];
  let row = [], field = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') q = false;
      else field += c;
    } else if (c === '"') q = true;
    else if (c === sep) { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  const nonEmpty = rows.filter((r) => r.some((x) => String(x).trim() !== ''));
  if (!nonEmpty.length) return [];
  const header = nonEmpty[0].map((h) => h.trim().toLowerCase().replace(/\s+/g, '_'));
  return nonEmpty.slice(1).map((r) => Object.fromEntries(header.map((h, i) => [h, (r[i] ?? '').trim()])));
}

function randomToken(len = 6) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // tanpa 0/O/1/I agar mudah diketik
  const bytes = crypto.randomBytes(len);
  return Array.from(bytes, (b) => chars[b % chars.length]).join('');
}

/** JSON aman untuk disisipkan di dalam <script> */
function json(v) {
  return JSON.stringify(v === undefined ? null : v).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

/** Error validasi yang ditampilkan ke pengguna (flash + kembali ke form) */
function fail(message) {
  const e = new Error(message);
  e.status = 400;
  return e;
}

module.exports = {
  fail, json, hashPassword, verifyPassword, rp, angka, tgl, tglJam, isoDate, namaBulan, BULAN, LABEL, badge, desilBadge,
  escapeHtml, toArray, num, dec, int, str, bool, toCsv, sendCsv, parseCsv, randomToken,
};
