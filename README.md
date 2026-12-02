# eScholar — Sistem Informasi Manajemen Beasiswa Mahasiswa

Aplikasi web **Node.js (Express + EJS) + PostgreSQL** untuk mengelola beasiswa mahasiswa
Universitas Ibn Khaldun Bogor: jenis beasiswa, penerimaan (jalur PMB & rekomendasi Wakil Dekan III),
laporan semester mahasiswa (akademik, keuangan, tagihan perkuliahan), pencairan, pembinaan + presensi,
pemberhentian & pergantian penerima, laporan bulanan/semester/rekap per fakultas, dan database referensi desil DTSEN.

Data master & data awal penerima disesuaikan dengan workbook **PENERIMA_BEASISWA_PERIODE_GANJIL_2026-2027.xlsx**
(25 jenis beasiswa/afirmasi, 7 fakultas, 29 prodi, 2.030 data penerima, status KRS & IPK).

---

## 1. Instalasi

Prasyarat: **Node.js ≥ 18**, **PostgreSQL ≥ 13**.

```bash
# 1. dependensi
npm install

# 2. database
createuser -P escholar            # password: escholar (atau sesuai .env)
createdb -O escholar escholar

# 3. konfigurasi
cp .env.example .env              # sesuaikan DATABASE_URL, SESSION_SECRET, STUDENT_EMAIL_DOMAIN, BASE_URL

# 4. tabel + data master (fakultas, periode, 25 jenis beasiswa, akun staf)
npm run db:init

# 5. data penerima Ganjil 2026/2027 dari Excel BAAK (sudah dikonversi ke CSV)
npm run db:import -- data/penerima-20261.csv 20261

# 6. jalankan
npm start                          # http://localhost:3000
```

`npm run db:reset` menghapus seluruh data lalu membuat ulang tabel + master (hati-hati di produksi).

### Memperbarui data dari Excel BAAK setiap semester

```bash
pip install openpyxl
python3 scripts/excel-ke-csv.py PENERIMA_BEASISWA_PERIODE_GENAP_2026-2027.xlsx data/penerima-20262.csv
npm run db:import -- data/penerima-20262.csv 20262     # atau lewat menu Operator → Impor data penerima
```

Skrip membaca semua sheet per jenis beasiswa (NO PENDAFTARAN, NPM, NAMA, FAKULTAS, PROGRAM STUDI, JENIS BEASISWA,
KOMPONEN BIAYA YANG DITANGGUNG, JUMLAH UKT DARI SPONSOR, KETERANGAN, kolom catatan/sponsor), sheet **ALL Beasiswa**
(Status KRS, No HP), **NOHP** (jenis kelamin, kelas) dan **Belum KRS** (semester, SKS, IPS, IPK).
Sheet "ALL Beasiswa" yang disimpan sebagai CSV juga bisa langsung diimpor.
Impor bersifat *upsert*: aman diulang, tidak membuat data ganda. Penerima aktif yang tidak ada di file **hanya dilaporkan**
(untuk ditinjau pemberhentiannya), tidak dihentikan otomatis.

---

## 2. Akun & hak akses

| Peran | Akun awal | Hak akses |
|---|---|---|
| **Admin BAAK** | `admin` / `admin123` | Pengaturan sistem, jenis beasiswa (kuota, syarat, komponen, grup rekap), SK beasiswa, periode, fakultas/prodi, **manajemen pengguna**. Dapat melihat & menjalankan semua menu operator. |
| **Operator BAAK** | `operator` / `operator123` | Transaksi & proses bisnis: penerimaan (PMB, verifikasi rekomendasi), impor data, verifikasi laporan, pencairan, pembinaan & presensi, monitoring, SP, pemberhentian & pergantian, laporan, DTSEN. **Tidak** dapat mengubah pengaturan/jenis beasiswa/pengguna. |
| Wakil Dekan III | `wadek3.fai`, `wadek3.feb`, `wadek3.fh`, `wadek3.fikes`, `wadek3.fkip`, `wadek3.fts`, `wadek3.sps` / `wadek123` | Rekomendasi penerima (jalur WD III), melihat penerima & monitoring **fakultasnya**, mengusulkan pemberhentian, laporan. |
| Pembina | `pembina` / `pembina123` | Kegiatan pembinaan, buka presensi QR/kode, presensi manual, rekap kehadiran. |
| Pimpinan | `pimpinan` / `pimpinan123` | Hanya melihat dashboard & laporan. |
| **Mahasiswa** | **email** (atau NPM) / **`password123`** | Mengisi laporan semester (akademik, keuangan, **tagihan perkuliahan**), presensi pembinaan, izin/sakit, profil & rekening, riwayat pencairan, grafik kemajuan. |

* Semua akun **wajib mengganti password** saat login pertama (`WAJIB_GANTI_PASSWORD_AWAL=true`).
* Akun mahasiswa dibuat otomatis saat impor/penetapan. Excel BAAK belum memuat email, sehingga email login dibuat
  `<NPM>@<STUDENT_EMAIL_DOMAIN>` (default `student.uika-bogor.ac.id` — **sesuaikan dengan domain resmi**).
  Bila data email resmi tersedia, isi kolom `email` pada CSV lalu impor ulang; email akun ikut diperbarui.
* Admin dapat menambah operator lain di **Administrasi → Manajemen pengguna**.

---

## 3. Modul & alur

### 3.1 Jenis beasiswa (Admin)
Kode, nama, **grup rekap** (BEASISWA HAFIDZ, BEASISWA KIP, JALUR AFIRMASI), kategori (beasiswa/afirmasi),
sumber dana & sponsor, **mekanisme penyaluran** (rekening Universitas / rekening mahasiswa / dibayar mahasiswa),
komponen biaya yang ditanggung (default), nominal default, kuota, durasi, syarat (IPK minimal, desil maksimal,
kehadiran minimal), kewajiban laporan (akademik, keuangan, tagihan) & KRS, jalur penerimaan yang dibuka, judul SK.
Nominal per mahasiswa dapat berbeda (kolom “JUMLAH UKT DARI SPONSOR” per penerima).

### 3.2 Penerimaan — dua jalur
1. **Jalur PMB** — operator menginput/mengimpor calon dari PMB (sekaligus membuat akun mahasiswa).
2. **Jalur rekomendasi Wakil Dekan III** — WD III mencari mahasiswa fakultasnya (NPM), memilih beasiswa,
   mengisi alasan + nomor surat, mengunggah surat rekomendasi.

Alur: `diajukan → diverifikasi → disetujui (SK) | cadangan | ditolak`. Halaman detail menampilkan pemeriksaan kelayakan
(status aktif, desil vs batas, IPK, kuota, potensi beasiswa ganda) dan **skor prioritas**:
ekonomi/desil (maks 60: `(11 − desil) × 6`) + akademik IPK/rapor (maks 25) + tanggungan keluarga (maks 15).
Bila kuota penuh, pengajuan dijadikan **cadangan** untuk pergantian.

### 3.3 Laporan semester mahasiswa (syarat pencairan)
* **Laporan akademik**: semester, IPS, IPK, SKS, prestasi, organisasi, kendala, rencana studi, unggah KHS.
  Operator dapat membandingkan dengan IPK SIAKAD hasil impor.
* **Laporan keuangan**: dana yang diterima (otomatis dari pencairan ke rekening mahasiswa; dapat diisi manual mis.
  biaya hidup KIP Kuliah dari Puslapdik), rincian penggunaan per kategori, bukti nota (1 PDF), pernyataan.
* **Laporan tagihan perkuliahan**: rincian tagihan SIAKAD per komponen (uang gedung, SPP, SKS, UAS, praktikum, HERR, UPM, UKT),
  bagian yang ditanggung beasiswa (terisi otomatis sesuai “komponen biaya yang ditanggung”), sisa & status bayar,
  bukti tagihan. Operator melihat selisih terhadap “UKT dari sponsor”.

Alur tiap laporan: `draft → diajukan → disetujui | revisi (dengan catatan)`; laporan yang diajukan terkunci.

**Syarat pencairan periode P** (dicek otomatis saat *generate*, dapat di-*override* operator dengan catatan):
1. Penerima aktif/peringatan, mahasiswa berstatus aktif, tidak dalam usulan pemberhentian, masih dalam masa beasiswa.
2. Sudah **KRS** periode P (dari impor) — bila diwajibkan.
3. **Laporan tagihan perkuliahan** periode P disetujui — bila diwajibkan.
4. Rekening terisi bila ada dana ke rekening mahasiswa.
5. Untuk penerima lama: **laporan akademik** & **laporan keuangan** periode P−1 disetujui, **IPK ≥ minimal**
   (laporan disetujui; bila belum ada memakai IPK SIAKAD), **kehadiran pembinaan** P−1 ≥ minimal.
   Penerima baru (mulai di P) dikecualikan dari butir 5.

### 3.4 Pencairan
Generate per jenis & periode (bulan untuk skema bulanan) → `diajukan` / `ditunda` (dengan daftar syarat yang kurang)
→ `disetujui` → `dicairkan` (tanggal & nomor referensi), proses massal dengan centang. Jalur afirmasi tidak memiliki pencairan.

### 3.5 Pembinaan & presensi
Kegiatan (sasaran semua penerima atau jenis tertentu; wajib/tidak). Presensi:
**QR/kode** (pembina membuka sesi N menit, layar QR untuk proyektor; mahasiswa memindai atau mengetik kode),
**manual** oleh pembina, **izin/sakit** oleh mahasiswa sebelum kegiatan (sakit wajib surat).
Kehadiran = (hadir + sakit) ÷ kegiatan wajib yang sudah berlangsung; peserta tanpa catatan = alpa.
Mahasiswa jalur afirmasi bukan peserta pembinaan.

### 3.6 Pemberhentian & pergantian
**Monitoring** menandai otomatis: IPK < syarat, belum KRS, non-aktif/cuti di SIAKAD, kehadiran kurang,
laporan semester lalu belum disetujui. Operator menerbitkan **SP1 → SP2 → SP3** (status “peringatan”).
Pemberhentian: usulan (operator/WD III, alasan + bukti) → keputusan (SK, tanggal efektif) → penerima dihentikan,
pencairan yang belum cair dibatalkan → **pergantian**: pilih calon cadangan (skor tertinggi) atau NPM langsung,
dapat dimasukkan ke jenis “… Pengganti” (mis. KIP Kuliah Pengganti), SK pergantian tercatat.

### 3.7 Laporan
* **Rekap per fakultas** — format lampiran surat BAAK (Lampiran/Nomor/Perihal, grup Hafidz/KIP/Afirmasi,
  kolom SPS–FTS, total, lampiran SK, blok tanda tangan) siap cetak & CSV; klik jenis → **data penerima per jenis**
  dengan kolom sama seperti sheet Excel BAAK.
* **Laporan bulanan** — per jenis: penerima aktif, baru, berhenti, jumlah & nilai pencairan, kegiatan pembinaan, tren 12 bulan.
* **Laporan akhir semester** — per jenis: penerima, baru/berhenti, belum KRS, rata-rata IPS/IPK & sebaran, kehadiran,
  kepatuhan laporan, nilai UKT sponsor, dana dicairkan, penggunaan dana per kategori, rekap tagihan.
* **Kemajuan akademik** — grafik rata-rata IPK per semester per jenis + daftar per mahasiswa (Δ IPK);
  halaman mahasiswa menampilkan grafik IPS/IPK & kehadiran individual.
* **Data peserta** — filter jenis/status/jalur/fakultas/prodi/angkatan/KRS, ekspor CSV format BAAK.

### 3.8 Database referensi desil (DTSEN)
`cekbansos.kemensos.go.id` hanya menyediakan pencarian per NIK lewat formulir ber-captcha dan **tidak memiliki API publik**,
sehingga tidak diintegrasikan secara otomatis (scraping/membobol captcha tidak dibenarkan). Solusi yang disediakan:
1. **Impor data Dinas Sosial** (disarankan) — melalui kerja sama dengan Dinsos Kota/Kab. (pemegang akun SIKS-NG yang dapat melihat desil),
   unggah CSV `nik, nama, desil, program_bansos, wilayah, …` di menu *Impor data Dinsos*.
2. **Cek manual terverifikasi** — operator membuka cekbansos / Cek DTSEN BPS, mencatat desil + program + **tangkapan layar**.
3. **Adapter API resmi** — bila kampus memperoleh akses (mis. melalui SPLP Komdigi / Pusdatin Kemensos), isi
   `DESIL_PROVIDER=api`, `DTSEN_API_URL`, `DTSEN_API_KEY`; sesuaikan pemetaan respons di `src/services/desil.js`.

Database dapat difilter per **desil**, wilayah, program bansos, sumber, dan status (mahasiswa/belum menerima beasiswa/penerima),
dan otomatis dicocokkan ke mahasiswa berdasarkan NIK untuk skor seleksi. Catatan: Excel BAAK belum memuat NIK,
sehingga pencocokan desil memerlukan pengisian NIK mahasiswa (form mahasiswa / impor).

---

## 4. Struktur proyek

```
db/schema.sql            tabel, indeks, view (v_peserta_kegiatan, v_rekap_kehadiran, v_ipk, v_penerima_periode)
db/seed.sql              data master UIKA (fakultas, periode, 25 jenis beasiswa, status SK, akun staf, pengaturan)
data/penerima-20261.csv  data penerima Ganjil 2026/2027 hasil konversi Excel (berisi data pribadi — jangan dipublikasikan)
scripts/excel-ke-csv.py  konversi workbook rekap BAAK -> CSV
scripts/db.js            init / reset / import
src/routes/              auth, dashboard, master, mahasiswa, penerimaan, rekomendasi, impor, penerima, verifikasi,
                         pencairan, pembinaan, presensi, pemberhentian(+monitoring), laporan, dtsen, mhs, notifikasi
src/services/            akademik (syarat pencairan, skor, nominal), pengajuan, impor, desil, mahasiswa
src/views/               tampilan EJS + Bootstrap 5 + Chart.js
```

## 5. Catatan produksi
* Ganti semua password awal, set `SESSION_SECRET` acak, `NODE_ENV=production`, jalankan di balik HTTPS (nginx) — `BASE_URL` dipakai untuk isi QR presensi.
* Berkas unggahan tersimpan di `UPLOAD_DIR` (hanya dapat diunduh pengguna yang login; mahasiswa hanya berkasnya sendiri). Sertakan dalam backup bersama database.
* Formulir dilindungi token CSRF, password di-hash (scrypt), percobaan login dibatasi, seluruh aksi penting tercatat di `audit_log`.
* Tampilan memakai Bootstrap, Bootstrap Icons, Chart.js dan qrcodejs dari CDN; untuk jaringan tertutup unduh ke `public/` dan ubah tautannya di `src/views/partials/header.ejs`.

## 6. Hal yang perlu dikonfirmasi BAAK
Nilai berikut diisi default dan dapat diubah Admin di menu Jenis beasiswa: **kuota** (diisi = jumlah penerima saat ini),
**IPK minimal 2,75** dan **kehadiran minimal 75%** untuk semua beasiswa, desil maksimal (belum dibatasi),
kewajiban laporan keuangan/tagihan & KRS (aktif untuk semua beasiswa), nominal default per jenis (modus data Excel),
serta domain email mahasiswa.
