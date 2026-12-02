-- =====================================================================
--  eScholar - Sistem Informasi Manajemen Beasiswa Mahasiswa
--  Skema PostgreSQL (>= 13)
-- =====================================================================
-- Jalankan pada database KOSONG. Untuk mengosongkan ulang: psql -f db/reset.sql
BEGIN;

-- ---------------------------------------------------------------------
-- 0. Sesi (dipakai connect-pg-simple)
-- ---------------------------------------------------------------------
CREATE TABLE "session" (
  sid    varchar NOT NULL PRIMARY KEY,
  sess   json NOT NULL,
  expire timestamp(6) NOT NULL
);
CREATE INDEX idx_session_expire ON "session"(expire);

-- ---------------------------------------------------------------------
-- 1. Master organisasi & akademik
-- ---------------------------------------------------------------------
CREATE TABLE fakultas (
  id     serial PRIMARY KEY,
  kode   varchar(10) UNIQUE NOT NULL,      -- singkatan: SPS, FAI, FEB, FH, FIKES, FKIP, FTS
  nama   varchar(150) NOT NULL,
  urutan int NOT NULL DEFAULT 99           -- urutan kolom pada rekap per fakultas
);

CREATE TABLE prodi (
  id          serial PRIMARY KEY,
  fakultas_id int NOT NULL REFERENCES fakultas(id),
  kode        varchar(12) UNIQUE NOT NULL,
  nama        varchar(150) NOT NULL,
  jenjang     varchar(5) NOT NULL DEFAULT 'S1',
  UNIQUE (fakultas_id, nama)
);

-- Periode = semester akademik (mis. 20261 = 2026/2027 Ganjil)
CREATE TABLE periode_akademik (
  id              serial PRIMARY KEY,
  kode            varchar(5) UNIQUE NOT NULL,
  nama            varchar(60) NOT NULL,
  tanggal_mulai   date NOT NULL,
  tanggal_selesai date NOT NULL,
  aktif           boolean NOT NULL DEFAULT false,
  CHECK (tanggal_selesai > tanggal_mulai)
);
CREATE UNIQUE INDEX uq_periode_aktif ON periode_akademik(aktif) WHERE aktif;

-- ---------------------------------------------------------------------
-- 2. Pengguna & mahasiswa
-- ---------------------------------------------------------------------
CREATE TABLE users (
  id                   serial PRIMARY KEY,
  username             varchar(50) UNIQUE NOT NULL,      -- mahasiswa: NPM
  password_hash        text NOT NULL,
  nama                 varchar(150) NOT NULL,
  email                varchar(150),
  role                 varchar(20) NOT NULL
                       CHECK (role IN ('admin','operator','wadek3','pembina','pimpinan','mahasiswa')),
  fakultas_id          int REFERENCES fakultas(id),         -- untuk wadek3
  aktif                boolean NOT NULL DEFAULT true,
  wajib_ganti_password boolean NOT NULL DEFAULT false,
  last_login_at        timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now()
);
-- login dapat memakai email (mahasiswa) atau username
CREATE UNIQUE INDEX uq_users_email ON users (lower(email)) WHERE email IS NOT NULL;

CREATE TABLE mahasiswa (
  id                 serial PRIMARY KEY,
  user_id            int UNIQUE REFERENCES users(id) ON DELETE SET NULL,
  nim                varchar(20) UNIQUE NOT NULL,            -- NPM
  no_pendaftaran     varchar(30),                            -- nomor pendaftaran PMB
  kelas              varchar(30),                            -- REGULER_A, REGULER_B, ...
  nik                varchar(16),
  no_kk              varchar(16),
  nama               varchar(150) NOT NULL,
  jenis_kelamin      char(1) CHECK (jenis_kelamin IN ('L','P')),
  tempat_lahir       varchar(80),
  tanggal_lahir      date,
  prodi_id           int NOT NULL REFERENCES prodi(id),
  angkatan           int NOT NULL,
  email              varchar(150),
  no_hp              varchar(20),
  alamat             text,
  kelurahan          varchar(80),
  kecamatan          varchar(80),
  kabupaten_kota     varchar(80),
  provinsi           varchar(80),
  nama_ayah          varchar(150),
  nama_ibu           varchar(150),
  pekerjaan_ortu     varchar(100),
  penghasilan_ortu   numeric(14,0),
  jumlah_tanggungan  int,
  nilai_rata_rapor   numeric(5,2),                 -- untuk jalur PMB (belum punya IPK)
  status_akademik    varchar(20) NOT NULL DEFAULT 'aktif'
                     CHECK (status_akademik IN ('aktif','cuti','lulus','drop_out','mengundurkan_diri','meninggal')),
  bank_nama          varchar(60),
  bank_no_rekening   varchar(40),
  bank_atas_nama     varchar(150),
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_mahasiswa_nik ON mahasiswa(nik) WHERE nik IS NOT NULL;
CREATE INDEX idx_mahasiswa_prodi ON mahasiswa(prodi_id);

-- ---------------------------------------------------------------------
-- 3. Jenis beasiswa (diatur admin) + komponen dana
-- ---------------------------------------------------------------------
CREATE TABLE jenis_beasiswa (
  id                          serial PRIMARY KEY,
  kode                        varchar(20) UNIQUE NOT NULL,
  nama                        varchar(150) NOT NULL,
  deskripsi                   text,
  grup                        varchar(60),          -- pengelompokan di rekap: BEASISWA HAFIDZ, BEASISWA KIP, JALUR AFIRMASI
  kategori                    varchar(10) NOT NULL DEFAULT 'beasiswa' CHECK (kategori IN ('beasiswa','afirmasi')),
  urutan_rekap                int NOT NULL DEFAULT 99,
  sumber_dana                 varchar(20) NOT NULL DEFAULT 'pemerintah'
                              CHECK (sumber_dana IN ('pemerintah','yayasan','swasta','zakat','alumni','perorangan','internal')),
  penyelenggara               varchar(150),         -- sponsor / pemberi beasiswa
  mekanisme_penyaluran        varchar(25) NOT NULL DEFAULT 'rekening_universitas'
                              CHECK (mekanisme_penyaluran IN ('rekening_universitas','rekening_mahasiswa','dibayar_mahasiswa')),
  komponen_ditanggung_default text,                 -- mis. "Bebas Seluruh Biaya Pendidikan"
  judul_sk                    varchar(200),         -- judul lampiran SK pada rekap
  skema_pencairan             varchar(12) NOT NULL DEFAULT 'semesteran'
                              CHECK (skema_pencairan IN ('bulanan','semesteran','sekali')),
  kuota                       int NOT NULL DEFAULT 0 CHECK (kuota >= 0),
  durasi_semester             int NOT NULL DEFAULT 8,
  min_ipk                     numeric(3,2) NOT NULL DEFAULT 2.75,
  max_desil                   smallint CHECK (max_desil BETWEEN 1 AND 10),
  min_kehadiran_pembinaan     numeric(5,2) NOT NULL DEFAULT 75,
  wajib_laporan_akademik      boolean NOT NULL DEFAULT true,
  wajib_laporan_keuangan      boolean NOT NULL DEFAULT true,
  wajib_laporan_tagihan       boolean NOT NULL DEFAULT true,
  wajib_krs                   boolean NOT NULL DEFAULT true,
  terima_jalur_pmb            boolean NOT NULL DEFAULT true,
  terima_jalur_rekomendasi    boolean NOT NULL DEFAULT true,
  aktif                       boolean NOT NULL DEFAULT true,
  created_at                  timestamptz NOT NULL DEFAULT now()
);

-- Contoh KIP-K: "Biaya hidup" dibayar ke mahasiswa, "UKT" dibayar ke kampus
CREATE TABLE komponen_beasiswa (
  id                serial PRIMARY KEY,
  jenis_beasiswa_id int NOT NULL REFERENCES jenis_beasiswa(id) ON DELETE CASCADE,
  nama              varchar(100) NOT NULL,
  nominal           numeric(14,0) NOT NULL CHECK (nominal >= 0),
  dibayar_ke        varchar(10) NOT NULL DEFAULT 'mahasiswa' CHECK (dibayar_ke IN ('mahasiswa','kampus')),
  urutan            int NOT NULL DEFAULT 1
);

-- ---------------------------------------------------------------------
-- 4. Database referensi DTSEN (desil) - rujukan seleksi
-- ---------------------------------------------------------------------
CREATE TABLE referensi_dtsen (
  id              serial PRIMARY KEY,
  nik             varchar(16) UNIQUE NOT NULL,
  no_kk           varchar(16),
  nama            varchar(150) NOT NULL,
  jenis_kelamin   char(1),
  tanggal_lahir   date,
  alamat          text,
  desa_kelurahan  varchar(80),
  kecamatan       varchar(80),
  kabupaten_kota  varchar(80),
  provinsi        varchar(80),
  desil           smallint CHECK (desil BETWEEN 1 AND 10),
  program_bansos  text[] NOT NULL DEFAULT '{}',  -- PKH, BPNT, PBI-JK, PIP, KIP-K, BLT ...
  sumber          varchar(20) NOT NULL DEFAULT 'import_dinsos'
                  CHECK (sumber IN ('import_dinsos','cek_manual','api_integrasi','pmb')),
  periode_data    varchar(20),                    -- mis. "2026-Q3"
  tanggal_cek     date,
  bukti_file      text,                           -- screenshot hasil cekbansos
  status_verifikasi varchar(12) NOT NULL DEFAULT 'belum'
                  CHECK (status_verifikasi IN ('belum','valid','tidak_valid')),
  diverifikasi_oleh int REFERENCES users(id),
  catatan         text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_dtsen_desil ON referensi_dtsen(desil);
CREATE INDEX idx_dtsen_wilayah ON referensi_dtsen(kabupaten_kota, kecamatan);

CREATE TABLE import_log (
  id            serial PRIMARY KEY,
  jenis         varchar(30) NOT NULL,       -- dtsen | pmb
  nama_file     text,
  jumlah_baris  int NOT NULL DEFAULT 0,
  berhasil      int NOT NULL DEFAULT 0,
  gagal         int NOT NULL DEFAULT 0,
  error_detail  jsonb NOT NULL DEFAULT '[]',
  diimport_oleh int REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------
-- 5. Penerimaan: pengajuan (jalur PMB / rekomendasi Wadek 3) -> penerima
-- ---------------------------------------------------------------------
CREATE TABLE pengajuan_beasiswa (
  id                       serial PRIMARY KEY,
  mahasiswa_id             int NOT NULL REFERENCES mahasiswa(id),
  jenis_beasiswa_id        int NOT NULL REFERENCES jenis_beasiswa(id),
  periode_id               int NOT NULL REFERENCES periode_akademik(id),
  jalur                    varchar(20) NOT NULL CHECK (jalur IN ('PMB','REKOMENDASI_WADEK3','PENGGANTI')),
  desil                    smallint CHECK (desil BETWEEN 1 AND 10),
  sumber_desil             varchar(20) CHECK (sumber_desil IN ('dtsen_import','cek_manual','api','tidak_terdaftar')),
  referensi_dtsen_id       int REFERENCES referensi_dtsen(id),
  ipk_terakhir             numeric(3,2),
  alasan                   text,
  -- khusus jalur rekomendasi
  rekomendasi_oleh         int REFERENCES users(id),
  nomor_surat_rekomendasi  varchar(80),
  tanggal_rekomendasi      date,
  berkas_path              text,
  skor                     numeric(6,2),
  status                   varchar(12) NOT NULL DEFAULT 'diajukan'
                           CHECK (status IN ('diajukan','diverifikasi','cadangan','disetujui','ditolak')),
  catatan_verifikasi       text,
  diverifikasi_oleh        int REFERENCES users(id),
  diverifikasi_at          timestamptz,
  diputuskan_oleh          int REFERENCES users(id),
  diputuskan_at            timestamptz,
  created_by               int REFERENCES users(id),
  created_at               timestamptz NOT NULL DEFAULT now(),
  CHECK (jalur <> 'REKOMENDASI_WADEK3' OR rekomendasi_oleh IS NOT NULL)
);
CREATE INDEX idx_pengajuan_status ON pengajuan_beasiswa(jenis_beasiswa_id, status);
-- mencegah pengajuan ganda yang masih berjalan
CREATE UNIQUE INDEX uq_pengajuan_berjalan ON pengajuan_beasiswa(mahasiswa_id, jenis_beasiswa_id)
  WHERE status IN ('diajukan','diverifikasi','cadangan');

CREATE TABLE penerima_beasiswa (
  id                       serial PRIMARY KEY,
  mahasiswa_id             int NOT NULL REFERENCES mahasiswa(id),
  jenis_beasiswa_id        int NOT NULL REFERENCES jenis_beasiswa(id),
  pengajuan_id             int REFERENCES pengajuan_beasiswa(id),
  jalur                    varchar(20) NOT NULL,
  nomor_sk                 varchar(80),
  tanggal_sk               date,
  periode_mulai_id         int NOT NULL REFERENCES periode_akademik(id),
  tanggal_mulai            date NOT NULL DEFAULT current_date,
  status                   varchar(12) NOT NULL DEFAULT 'aktif'
                           CHECK (status IN ('aktif','peringatan','dihentikan','selesai')),
  tanggal_berhenti         date,
  alasan_berhenti          text,
  menggantikan_penerima_id int REFERENCES penerima_beasiswa(id),
  pengganti                boolean NOT NULL DEFAULT false,   -- penerima pengganti (mis. KIP Kuliah Pengganti)
  komponen_ditanggung      text,                             -- "Bebas Uang Gedung, SPP, SKS", dll.
  nominal_sponsor          numeric(14,0),                    -- JUMLAH UKT DARI SPONSOR per semester
  sponsor                  varchar(150),                     -- bila berbeda dari penyelenggara jenis
  keterangan               text,                             -- mekanisme penyaluran dana
  catatan                  text,                             -- MABA, angkatan BCB, dll.
  created_at               timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_penerima_aktif ON penerima_beasiswa(mahasiswa_id, jenis_beasiswa_id)
  WHERE status IN ('aktif','peringatan');
CREATE INDEX idx_penerima_jenis ON penerima_beasiswa(jenis_beasiswa_id, status);

-- ---------------------------------------------------------------------
-- 6. Laporan akademik & keuangan (syarat pencairan)
-- ---------------------------------------------------------------------
CREATE TABLE laporan_akademik (
  id                   serial PRIMARY KEY,
  penerima_id          int NOT NULL REFERENCES penerima_beasiswa(id) ON DELETE CASCADE,
  periode_id           int NOT NULL REFERENCES periode_akademik(id),
  semester_ke          int NOT NULL CHECK (semester_ke BETWEEN 1 AND 14),
  ips                  numeric(3,2) NOT NULL CHECK (ips BETWEEN 0 AND 4),
  ipk                  numeric(3,2) NOT NULL CHECK (ipk BETWEEN 0 AND 4),
  sks_semester         int NOT NULL CHECK (sks_semester BETWEEN 0 AND 30),
  sks_kumulatif        int NOT NULL CHECK (sks_kumulatif BETWEEN 0 AND 200),
  prestasi             text,
  organisasi           text,
  kendala              text,
  rencana_studi        text,
  file_khs             text,
  status               varchar(10) NOT NULL DEFAULT 'draft'
                       CHECK (status IN ('draft','diajukan','revisi','disetujui')),
  catatan_verifikator  text,
  diverifikasi_oleh    int REFERENCES users(id),
  diverifikasi_at      timestamptz,
  submitted_at         timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (penerima_id, periode_id)
);

CREATE TABLE laporan_keuangan (
  id                   serial PRIMARY KEY,
  penerima_id          int NOT NULL REFERENCES penerima_beasiswa(id) ON DELETE CASCADE,
  periode_id           int NOT NULL REFERENCES periode_akademik(id),
  total_diterima       numeric(14,0) NOT NULL DEFAULT 0,   -- diisi otomatis dari pencairan
  sumber_dana_lain     numeric(14,0) NOT NULL DEFAULT 0,   -- kiriman ortu/kerja paruh waktu
  catatan              text,
  pernyataan           boolean NOT NULL DEFAULT false,     -- pernyataan kebenaran data
  file_bukti           text,                               -- scan kuitansi/nota digabung 1 PDF
  status               varchar(10) NOT NULL DEFAULT 'draft'
                       CHECK (status IN ('draft','diajukan','revisi','disetujui')),
  catatan_verifikator  text,
  diverifikasi_oleh    int REFERENCES users(id),
  diverifikasi_at      timestamptz,
  submitted_at         timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (penerima_id, periode_id)
);

CREATE TABLE laporan_keuangan_item (
  id                  serial PRIMARY KEY,
  laporan_keuangan_id int NOT NULL REFERENCES laporan_keuangan(id) ON DELETE CASCADE,
  kategori            varchar(20) NOT NULL CHECK (kategori IN
                      ('ukt','buku_alat','transportasi','tempat_tinggal','konsumsi',
                       'kesehatan','internet_pulsa','kegiatan_akademik','lainnya')),
  uraian              varchar(200) NOT NULL,
  tanggal             date,
  jumlah              numeric(14,0) NOT NULL CHECK (jumlah >= 0)
);


-- ---------------------------------------------------------------------
-- 6b. Status semester dari SIAKAD (status KRS, IPS, IPK) - hasil impor
-- ---------------------------------------------------------------------
CREATE TABLE status_semester (
  mahasiswa_id  int NOT NULL REFERENCES mahasiswa(id) ON DELETE CASCADE,
  periode_id    int NOT NULL REFERENCES periode_akademik(id),
  status_krs    varchar(6) CHECK (status_krs IN ('sudah','belum')),
  status_smt    varchar(2),            -- A=aktif, N=non-aktif, C=cuti (kode SIAKAD)
  semester      int,
  sks           int,
  total_sks     int,
  ips           numeric(3,2),
  ipk           numeric(3,2),
  sumber        varchar(20) NOT NULL DEFAULT 'impor_siakad',
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (mahasiswa_id, periode_id)
);

-- ---------------------------------------------------------------------
-- 6c. Laporan tagihan perkuliahan (diisi mahasiswa tiap semester)
-- ---------------------------------------------------------------------
CREATE TABLE laporan_tagihan (
  id                   serial PRIMARY KEY,
  penerima_id          int NOT NULL REFERENCES penerima_beasiswa(id) ON DELETE CASCADE,
  periode_id           int NOT NULL REFERENCES periode_akademik(id),
  status_bayar         varchar(12) NOT NULL DEFAULT 'belum_lunas'
                       CHECK (status_bayar IN ('lunas','belum_lunas','dicicil')),
  dibayar_mahasiswa    numeric(14,0) NOT NULL DEFAULT 0,   -- porsi yang sudah dibayar sendiri
  file_tagihan         text,                               -- cetak tagihan dari SIAKAD/keuangan
  file_bukti_bayar     text,
  catatan              text,
  status               varchar(10) NOT NULL DEFAULT 'draft'
                       CHECK (status IN ('draft','diajukan','revisi','disetujui')),
  catatan_verifikator  text,
  diverifikasi_oleh    int REFERENCES users(id),
  diverifikasi_at      timestamptz,
  submitted_at         timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (penerima_id, periode_id)
);
CREATE TABLE laporan_tagihan_item (
  id                  serial PRIMARY KEY,
  laporan_tagihan_id  int NOT NULL REFERENCES laporan_tagihan(id) ON DELETE CASCADE,
  komponen            varchar(20) NOT NULL CHECK (komponen IN
                      ('uang_gedung','spp','sks','uas','praktikum','herr','upm','ukt','lainnya')),
  uraian              varchar(150),
  jumlah_tagihan      numeric(14,0) NOT NULL DEFAULT 0 CHECK (jumlah_tagihan >= 0),
  jumlah_ditanggung   numeric(14,0) NOT NULL DEFAULT 0 CHECK (jumlah_ditanggung >= 0)
);

-- ---------------------------------------------------------------------
-- 6d. SK penetapan per jenis beasiswa per periode (lampiran rekap)
-- ---------------------------------------------------------------------
CREATE TABLE sk_beasiswa (
  id                serial PRIMARY KEY,
  jenis_beasiswa_id int NOT NULL REFERENCES jenis_beasiswa(id) ON DELETE CASCADE,
  periode_id        int NOT NULL REFERENCES periode_akademik(id),
  nomor_sk          varchar(120),
  tanggal_sk        date,
  status            varchar(10) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','terbit','perbarui')),
  file_sk           text,
  catatan           text,
  UNIQUE (jenis_beasiswa_id, periode_id)
);

-- ---------------------------------------------------------------------
-- 6e. Pengaturan (kop rekap, penandatangan, domain email, dll.)
-- ---------------------------------------------------------------------
CREATE TABLE pengaturan (
  kunci  varchar(50) PRIMARY KEY,
  nilai  text
);

-- ---------------------------------------------------------------------
-- 6f. Staging impor penerima (diisi lalu diproses set-based)
-- ---------------------------------------------------------------------
CREATE TABLE impor_penerima (
  batch_id            varchar(40) NOT NULL,
  baris               int NOT NULL,
  npm                 varchar(20), no_pendaftaran varchar(30), nama varchar(150), jenis_kelamin varchar(1),
  kelas               varchar(30), fakultas varchar(10), nama_fakultas varchar(150), prodi varchar(150),
  angkatan            int, jenis_beasiswa varchar(150), komponen_ditanggung text, nominal_sponsor numeric(14,0),
  keterangan          text, sponsor varchar(150), catatan text, status_krs varchar(6), no_hp varchar(20),
  email               varchar(150), status_smt varchar(2), semester int, sks int, total_sks int,
  ips                 numeric(3,2), ipk numeric(3,2)
);

-- ---------------------------------------------------------------------
-- 7. Pencairan
-- ---------------------------------------------------------------------
CREATE TABLE pencairan (
  id                 serial PRIMARY KEY,
  penerima_id        int NOT NULL REFERENCES penerima_beasiswa(id),
  periode_id         int NOT NULL REFERENCES periode_akademik(id),
  tahap              int NOT NULL DEFAULT 1,            -- bulan ke-n utk skema bulanan
  bulan              date,                              -- tgl 1 bulan pencairan (skema bulanan)
  nominal_total      numeric(14,0) NOT NULL DEFAULT 0,
  status             varchar(10) NOT NULL DEFAULT 'diajukan'
                     CHECK (status IN ('diajukan','ditunda','disetujui','dicairkan','ditolak')),
  syarat             jsonb NOT NULL DEFAULT '{}',       -- snapshot hasil cek syarat
  catatan            text,
  nomor_referensi    varchar(80),                       -- no. transfer/SP2D
  tanggal_cair       date,
  dibuat_oleh        int REFERENCES users(id),
  disetujui_oleh     int REFERENCES users(id),
  disetujui_at       timestamptz,
  dicairkan_oleh     int REFERENCES users(id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (penerima_id, periode_id, tahap)
);
CREATE INDEX idx_pencairan_status ON pencairan(status);
CREATE INDEX idx_pencairan_tgl ON pencairan(tanggal_cair);

CREATE TABLE pencairan_detail (
  id            serial PRIMARY KEY,
  pencairan_id  int NOT NULL REFERENCES pencairan(id) ON DELETE CASCADE,
  komponen      varchar(100) NOT NULL,
  nominal       numeric(14,0) NOT NULL,
  dibayar_ke    varchar(10) NOT NULL
);

-- ---------------------------------------------------------------------
-- 8. Pembinaan & presensi
-- ---------------------------------------------------------------------
CREATE TABLE kegiatan_pembinaan (
  id                serial PRIMARY KEY,
  periode_id        int NOT NULL REFERENCES periode_akademik(id),
  judul             varchar(200) NOT NULL,
  jenis             varchar(25) NOT NULL DEFAULT 'mentoring' CHECK (jenis IN
                    ('mentoring','seminar','pelatihan_softskill','kajian_keagamaan',
                     'kewirausahaan','pengabdian','lainnya')),
  deskripsi         text,
  tanggal           date NOT NULL,
  jam_mulai         time NOT NULL,
  jam_selesai       time NOT NULL,
  lokasi            varchar(200),
  mode              varchar(8) NOT NULL DEFAULT 'luring' CHECK (mode IN ('luring','daring','hybrid')),
  link_daring       text,
  narasumber        varchar(200),
  pembina_id        int REFERENCES users(id),
  sasaran           varchar(10) NOT NULL DEFAULT 'semua' CHECK (sasaran IN ('semua','jenis')),
  wajib             boolean NOT NULL DEFAULT true,
  status            varchar(12) NOT NULL DEFAULT 'terjadwal'
                    CHECK (status IN ('terjadwal','berlangsung','selesai','dibatalkan')),
  token_presensi    varchar(12),
  token_expires_at  timestamptz,
  presensi_dibuka   boolean NOT NULL DEFAULT false,
  created_by        int REFERENCES users(id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  CHECK (jam_selesai > jam_mulai)
);
CREATE UNIQUE INDEX uq_token_presensi ON kegiatan_pembinaan(token_presensi) WHERE token_presensi IS NOT NULL;

CREATE TABLE kegiatan_sasaran (
  kegiatan_id       int NOT NULL REFERENCES kegiatan_pembinaan(id) ON DELETE CASCADE,
  jenis_beasiswa_id int NOT NULL REFERENCES jenis_beasiswa(id),
  PRIMARY KEY (kegiatan_id, jenis_beasiswa_id)
);

CREATE TABLE presensi (
  id              serial PRIMARY KEY,
  kegiatan_id     int NOT NULL REFERENCES kegiatan_pembinaan(id) ON DELETE CASCADE,
  mahasiswa_id    int NOT NULL REFERENCES mahasiswa(id),
  status          varchar(6) NOT NULL CHECK (status IN ('hadir','izin','sakit','alpa')),
  metode          varchar(8) NOT NULL DEFAULT 'manual' CHECK (metode IN ('qr','kode','manual')),
  waktu_presensi  timestamptz NOT NULL DEFAULT now(),
  keterangan      text,
  file_izin       text,
  ip_address      varchar(64),
  dicatat_oleh    int REFERENCES users(id),
  UNIQUE (kegiatan_id, mahasiswa_id)
);

-- ---------------------------------------------------------------------
-- 9. Peringatan, pemberhentian, pergantian
-- ---------------------------------------------------------------------
CREATE TABLE peringatan (
  id           serial PRIMARY KEY,
  penerima_id  int NOT NULL REFERENCES penerima_beasiswa(id) ON DELETE CASCADE,
  periode_id   int NOT NULL REFERENCES periode_akademik(id),
  tingkat      smallint NOT NULL CHECK (tingkat BETWEEN 1 AND 3),   -- SP1..SP3
  alasan       text NOT NULL,
  nomor_surat  varchar(80),
  dibuat_oleh  int REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE pemberhentian (
  id                 serial PRIMARY KEY,
  penerima_id        int NOT NULL REFERENCES penerima_beasiswa(id),
  alasan_kategori    varchar(25) NOT NULL CHECK (alasan_kategori IN
                     ('ipk_tidak_memenuhi','kehadiran_pembinaan','tidak_lapor','lulus',
                      'mengundurkan_diri','cuti_akademik','drop_out','meninggal_dunia',
                      'pelanggaran_etik','menerima_beasiswa_lain','masa_berakhir','lainnya')),
  uraian             text NOT NULL,
  file_bukti         text,
  perlu_pengganti    boolean NOT NULL DEFAULT true,
  status             varchar(10) NOT NULL DEFAULT 'diusulkan'
                     CHECK (status IN ('diusulkan','disetujui','ditolak')),
  diusulkan_oleh     int REFERENCES users(id),
  diusulkan_at       timestamptz NOT NULL DEFAULT now(),
  diputuskan_oleh    int REFERENCES users(id),
  diputuskan_at      timestamptz,
  nomor_sk           varchar(80),
  tanggal_efektif    date,
  catatan_keputusan  text
);
CREATE UNIQUE INDEX uq_pemberhentian_berjalan ON pemberhentian(penerima_id) WHERE status = 'diusulkan';

CREATE TABLE pergantian (
  id                  serial PRIMARY KEY,
  pemberhentian_id    int NOT NULL UNIQUE REFERENCES pemberhentian(id),
  penerima_lama_id    int NOT NULL REFERENCES penerima_beasiswa(id),
  penerima_baru_id    int NOT NULL REFERENCES penerima_beasiswa(id),
  pengajuan_id        int REFERENCES pengajuan_beasiswa(id),
  nomor_sk            varchar(80),
  tanggal             date NOT NULL DEFAULT current_date,
  catatan             text,
  dibuat_oleh         int REFERENCES users(id),
  created_at          timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------
-- 10. Notifikasi & audit
-- ---------------------------------------------------------------------
CREATE TABLE notifikasi (
  id          serial PRIMARY KEY,
  user_id     int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  judul       varchar(150) NOT NULL,
  pesan       text,
  link        text,
  dibaca      boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_notif_user ON notifikasi(user_id, dibaca);

CREATE TABLE audit_log (
  id          bigserial PRIMARY KEY,
  user_id     int REFERENCES users(id) ON DELETE SET NULL,
  aksi        varchar(60) NOT NULL,
  entitas     varchar(40),
  entitas_id  int,
  detail      jsonb,
  ip_address  varchar(64),
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- =====================================================================
-- VIEW untuk perhitungan
-- =====================================================================

-- Urutan periode (untuk mencari periode sebelumnya)
CREATE VIEW v_periode AS
SELECT p.*,
       LAG(p.id) OVER (ORDER BY p.tanggal_mulai) AS periode_sebelumnya_id,
       ROW_NUMBER() OVER (ORDER BY p.tanggal_mulai) AS urutan
FROM periode_akademik p;

-- Peserta wajib tiap kegiatan = penerima aktif (pada tanggal kegiatan) yang menjadi sasaran
CREATE VIEW v_peserta_kegiatan AS
SELECT DISTINCT k.id AS kegiatan_id, pb.mahasiswa_id
FROM kegiatan_pembinaan k
JOIN penerima_beasiswa pb
  ON pb.tanggal_mulai <= k.tanggal
 AND (pb.tanggal_berhenti IS NULL OR pb.tanggal_berhenti > k.tanggal)
JOIN jenis_beasiswa jb ON jb.id = pb.jenis_beasiswa_id AND jb.kategori = 'beasiswa'   -- jalur afirmasi bukan peserta pembinaan
WHERE k.status <> 'dibatalkan'
  AND (k.sasaran = 'semua'
       OR EXISTS (SELECT 1 FROM kegiatan_sasaran ks
                  WHERE ks.kegiatan_id = k.id AND ks.jenis_beasiswa_id = pb.jenis_beasiswa_id));

-- Rekap kehadiran per mahasiswa per periode (hanya kegiatan wajib yang sudah lewat)
-- Persentase = (hadir + sakit) / jumlah kegiatan wajib. Sakit dianggap dispensasi; izin & alpa tidak.
CREATE VIEW v_rekap_kehadiran AS
SELECT k.periode_id,
       vp.mahasiswa_id,
       COUNT(*)                                                 AS total_kegiatan,
       COUNT(*) FILTER (WHERE pr.status = 'hadir')              AS hadir,
       COUNT(*) FILTER (WHERE pr.status = 'izin')               AS izin,
       COUNT(*) FILTER (WHERE pr.status = 'sakit')              AS sakit,
       COUNT(*) FILTER (WHERE pr.status IS NULL OR pr.status = 'alpa') AS alpa,
       ROUND(100.0 * COUNT(*) FILTER (WHERE pr.status IN ('hadir','sakit')) / NULLIF(COUNT(*),0), 2)
                                                                AS persentase
FROM v_peserta_kegiatan vp
JOIN kegiatan_pembinaan k ON k.id = vp.kegiatan_id
LEFT JOIN presensi pr ON pr.kegiatan_id = k.id AND pr.mahasiswa_id = vp.mahasiswa_id
WHERE k.wajib AND k.tanggal <= current_date
GROUP BY k.periode_id, vp.mahasiswa_id;

-- IPS/IPK per mahasiswa per periode: utamakan laporan akademik yang disetujui, lalu data SIAKAD hasil impor
CREATE VIEW v_ipk AS
SELECT DISTINCT ON (mahasiswa_id, periode_id) mahasiswa_id, periode_id, semester_ke, ips, ipk, sumber
FROM (
  SELECT pb.mahasiswa_id, la.periode_id, la.semester_ke, la.ips, la.ipk, 'laporan' AS sumber, 1 AS prio
  FROM laporan_akademik la JOIN penerima_beasiswa pb ON pb.id = la.penerima_id WHERE la.status = 'disetujui'
  UNION ALL
  SELECT mahasiswa_id, periode_id, semester, ips, ipk, 'siakad', 2 FROM status_semester WHERE ipk IS NOT NULL
) x
ORDER BY mahasiswa_id, periode_id, prio;

-- Penerima yang berstatus aktif pada suatu periode (untuk rekap per periode)
CREATE VIEW v_penerima_periode AS
SELECT p.id AS periode_id, pb.*
FROM periode_akademik p
JOIN penerima_beasiswa pb ON pb.tanggal_mulai <= p.tanggal_selesai
 AND (pb.tanggal_berhenti IS NULL OR pb.tanggal_berhenti > p.tanggal_mulai);

COMMIT;
