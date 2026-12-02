-- =====================================================================
--  Data master eScholar - Universitas Ibn Khaldun Bogor
--  Jalankan setelah schema.sql. Data penerima diimpor terpisah:
--     npm run db:import -- data/penerima-20261.csv 20261
--
--  Akun staf awal (WAJIB diganti setelah login pertama):
--    admin / admin123              Admin BAAK: pengaturan sistem, jenis beasiswa, manajemen pengguna
--    operator / operator123        Operator BAAK: transaksi & proses bisnis (penerimaan, verifikasi, pencairan, dll.)
--    wadek3.<fak> / wadek123       Wakil Dekan III, mis. wadek3.fai, wadek3.feb, wadek3.fts
--    pembina / pembina123          Pembina beasiswa
--    pimpinan / pimpinan123        Pimpinan (lihat laporan)
--  Akun mahasiswa dibuat saat impor: login = email (atau NPM), password awal = password123
-- =====================================================================
BEGIN;

INSERT INTO fakultas (id, kode, nama, urutan) VALUES
 (1,'SPS','Sekolah Pascasarjana',1),
 (2,'FAI','Fakultas Agama Islam',2),
 (3,'FEB','Fakultas Ekonomi dan Bisnis',3),
 (4,'FH','Fakultas Hukum',4),
 (5,'FIKES','Fakultas Ilmu Kesehatan',5),
 (6,'FKIP','Fakultas Keguruan dan Ilmu Pendidikan',6),
 (7,'FTS','Fakultas Teknik dan Sains',7);

INSERT INTO periode_akademik (id, kode, nama, tanggal_mulai, tanggal_selesai, aktif) VALUES
 (1,'20251','2025/2026 Ganjil','2025-09-01','2026-02-28',false),
 (2,'20252','2025/2026 Genap','2026-03-01','2026-08-31',false),
 (3,'20261','2026/2027 Ganjil','2026-09-01','2027-02-28',true);

INSERT INTO users (id, username, password_hash, nama, email, role, fakultas_id, wajib_ganti_password) VALUES
 (1,'admin','scrypt$a8642fe9fa574d698795b427d56f0b32$2100fa26172ca4dffd867f37ad428d3ef8dd39499690e0380bad4b85a61da86b419a68f83de0269c99f1028b537b04690fda0bc852e963f0f293cb48a2d57a78','Administrator BAAK',NULL,'admin',NULL,true),
 (2,'pembina','scrypt$f154617506f430ec3c703570e1e235bc$d72086c501d3c8de8d9c20a4b84add254ccead7629dbd0a4d30fd82c9f01b48352f1377d139b14e8ab74aba10e3ee19742f2843ab8111cf513c51a70e33f4224','Pembina Beasiswa',NULL,'pembina',NULL,true),
 (3,'pimpinan','scrypt$1170c1ae305a125593b443c43e2eea09$c496b29c648f7cc6c4c0084c0c68a9cde268e3ec58e3d600ecc9c1eb7589d1d68ba2f626056470d94467f51776b8347f5e2fcd9d749887911e78e05e47a19997','Wakil Rektor III',NULL,'pimpinan',NULL,true),
 (4,'operator','scrypt$3720fc88906bb7ddac2bd4907b3cc569$4b34fa94693b44e6d24c3b2d1ec86ccd03d78a88d1584d5bc79b9ad66ad8a97709a339ca9d7dff19656e274caaff9405147ed5e00f45518599158c7d79f3c6e0','Operator Beasiswa BAAK',NULL,'operator',NULL,true);
SELECT setval(pg_get_serial_sequence('users','id'), 10);
INSERT INTO users (username, password_hash, nama, role, fakultas_id, wajib_ganti_password)
SELECT 'wadek3.' || lower(kode),
 'scrypt$504cb97f768f2e2101ef344124a6bfda$cc3d57430ee5bd509eeb57f755ec37478d420f1d2430a10e78e8aebfc4ce90798254ba7d6b948c1a86f7e7b2324f11795512bb77737ad16c09456036310b77bc',
 CASE WHEN kode = 'SPS' THEN 'Wakil Direktur SPS' ELSE 'Wakil Dekan III ' || kode END, 'wadek3', id, true
FROM fakultas ORDER BY id;

INSERT INTO pengaturan (kunci, nilai) VALUES
 ('institusi', 'Universitas Ibn Khaldun Bogor'),
 ('perihal_rekap', 'Penyampaian Data Penerima Beasiswa dan Mahasiswa Jalur Afirmasi'),
 ('kota_ttd', 'Bogor'),
 ('jabatan_ttd', 'Rektor,'),
 ('nama_ttd', 'Prof. Dr. H. E. Mujahidin, M.Si.'),
 ('nip_ttd', 'NIDN. 0430046902'),
 ('nomor_surat_rekap', '');

INSERT INTO jenis_beasiswa (id, kode, nama, grup, kategori, urutan_rekap, sumber_dana, penyelenggara, mekanisme_penyaluran,
  komponen_ditanggung_default, judul_sk, skema_pencairan, kuota, durasi_semester, min_ipk, max_desil, min_kehadiran_pembinaan,
  wajib_laporan_akademik, wajib_laporan_keuangan, wajib_laporan_tagihan, wajib_krs, terima_jalur_pmb, terima_jalur_rekomendasi) VALUES
 (1,'BANTUAN-UIKA','Bantuan Pendidikan UIKA',NULL,'beasiswa',1,'internal','Universitas Ibn Khaldun Bogor','rekening_universitas',
  'Bebas Seluruh Biaya Pendidikan','SK Penerima Bantuan Biaya Pendidikan','semesteran',69,8,2.75,NULL,75,true,true,true,true,true,true),
 (2,'ADIK','Beasiswa ADiK Disabilitas',NULL,'beasiswa',2,'pemerintah','Kemendiktisaintek (Puslapdik)','rekening_universitas',
  'Bebas Seluruh Biaya Pendidikan','SK Penerima Beasiswa ADiK Disabilitas','semesteran',8,8,2.75,NULL,75,true,true,true,true,true,true),
 (3,'BCB','Beasiswa Cendekia BAZNAS (BCB)',NULL,'beasiswa',3,'zakat','BAZNAS RI','rekening_universitas',
  'Biaya Pendidikan Sebesar Rp 4.000.000','SK Penerima Beasiswa BCB Angkatan 7 & 8','semesteran',20,8,2.75,NULL,75,true,true,true,true,true,true),
 (4,'HAFIDZ-ASING','Beasiswa Hafidz Mahasiswa Asing','BEASISWA HAFIDZ','beasiswa',4,'yayasan','Universitas Ibn Khaldun Bogor','rekening_universitas',
  'Bebas Seluruh Biaya Pendidikan','SK Penerima Beasiswa Hafidz Qur''an Mahasiswa Asing','semesteran',11,8,2.75,NULL,75,true,true,true,true,true,true),
 (5,'HAFIDZ-DIAMOND','Beasiswa Hafidz Skema Diamond','BEASISWA HAFIDZ','beasiswa',5,'yayasan','Universitas Ibn Khaldun Bogor','rekening_universitas',
  'Bebas Seluruh Biaya Pendidikan','SK Penerima Beasiswa Hafidz Al-Qur''an 30 Juz','semesteran',33,8,2.75,NULL,75,true,true,true,true,true,true),
 (6,'HAFIDZ-GOLD','Beasiswa Hafidz Skema Gold','BEASISWA HAFIDZ','beasiswa',6,'yayasan','Universitas Ibn Khaldun Bogor','rekening_universitas',
  'Bebas Uang Gedung, SPP, SKS','SK Penerima Beasiswa Hafidz Al-Qur''an 30 Juz','semesteran',39,8,2.75,NULL,75,true,true,true,true,true,true),
 (7,'HAFIDZ-PLATINUM','Beasiswa Hafidz Skema Platinum','BEASISWA HAFIDZ','beasiswa',7,'yayasan','Universitas Ibn Khaldun Bogor','rekening_universitas',
  'Bebas Uang Gedung, SPP, SKS, UAS, dan Praktikum','SK Penerima Beasiswa Hafidz Al-Qur''an 30 Juz','semesteran',32,8,2.75,NULL,75,true,true,true,true,true,true),
 (8,'HAFIDZ-SILVER','Beasiswa Hafidz Skema Silver','BEASISWA HAFIDZ','beasiswa',8,'yayasan','Universitas Ibn Khaldun Bogor','rekening_universitas',
  'Bebas Uang Gedung dan SPP','SK Penerima Beasiswa Hafidz Al-Qur''an 30 Juz','semesteran',35,8,2.75,NULL,75,true,true,true,true,true,true),
 (9,'KS-ALAMAL','Beasiswa Kerjasama Ma''had Al-Amal',NULL,'beasiswa',9,'swasta','Ma''had Al-Amal','rekening_universitas',
  NULL,'SK Penerima Beasiswa Kerjasama Ma''had Al-Amal','semesteran',28,8,2.75,NULL,75,true,true,true,true,true,true),
 (10,'KS-PMAT','Beasiswa Kerjasama Prodi Pendidikan Matematika',NULL,'beasiswa',10,'swasta','Klinik Pendidikan MIPA','rekening_universitas',
  NULL,'SK Penerima Beasiswa Kerjasama Klinik Pendidikan MIPA','semesteran',23,8,2.75,NULL,75,true,true,true,true,true,true),
 (11,'KIPK','Beasiswa KIP Kuliah','BEASISWA KIP','beasiswa',11,'pemerintah','Kemendiktisaintek (Puslapdik)','rekening_universitas',
  'Bebas Seluruh Biaya Pendidikan','SK Penerima Beasiswa KIP Kuliah','semesteran',1268,8,2.75,NULL,75,true,true,true,true,true,true),
 (12,'KIPK-S2','Beasiswa KIP Kuliah Skema 2','BEASISWA KIP','beasiswa',12,'pemerintah','Kemendiktisaintek (Puslapdik)','rekening_universitas',
  'Bebas Seluruh Biaya Pendidikan','SK Penerima Beasiswa KIP Skema 2','semesteran',24,8,2.75,NULL,75,true,true,true,true,true,true),
 (13,'KIPK-PGT','Beasiswa KIP Kuliah Pengganti','BEASISWA KIP','beasiswa',13,'pemerintah','Kemendiktisaintek (Puslapdik)','rekening_universitas',
  'Bebas Seluruh Biaya Pendidikan','SK Penerima Beasiswa KIP Kuliah Pengganti','semesteran',19,8,2.75,NULL,75,true,true,true,true,true,true),
 (14,'ESDM','Beasiswa Menteri ESDM RI',NULL,'beasiswa',14,'pemerintah','Kementerian ESDM RI','rekening_universitas',
  'Biaya Pendidikan Sebesar Rp.4.500.000','SK Penerima Beasiswa Menteri ESDM','semesteran',1,8,2.75,NULL,75,true,true,true,true,true,true),
 (15,'OTA','Beasiswa Orang Tua Asuh',NULL,'beasiswa',15,'perorangan','Donatur Orang Tua Asuh','rekening_universitas',
  'Bebas biaya UKT','SK Penerima Beasiswa Orang Tua Asuh','semesteran',10,8,2.75,NULL,75,true,true,true,true,true,true),
 (16,'BELITUNG','Beasiswa Pemerintah Kab. Belitung',NULL,'beasiswa',16,'pemerintah','Pemerintah Kabupaten Belitung','rekening_universitas',
  'Bebas Seluruh Biaya Pendidikan','SK Penerima Beasiswa Pemerintah Kab. Belitung','semesteran',30,8,2.75,NULL,75,true,true,true,true,true,true),
 (17,'KOTABOGOR','Beasiswa Pemerintah Kota Bogor',NULL,'beasiswa',17,'pemerintah','Pemerintah Kota Bogor','rekening_universitas',
  'Bebas Seluruh Biaya Pendidikan','SK Penerima Beasiswa Pemerintah Kota Bogor','semesteran',20,8,2.75,NULL,75,true,true,true,true,true,true),
 (18,'BU','Beasiswa Unggulan Kemdikbud',NULL,'beasiswa',18,'pemerintah','Kemendikdasmen (Beasiswa Unggulan)','rekening_mahasiswa',
  'Biaya Pendidikan Sebesar Rp.13.098.000','SK Penerima Beasiswa Unggulan','semesteran',2,8,2.75,NULL,75,true,true,true,true,true,true),
 (19,'TALENTA','Beasiswa Unggulan Talenta UIKA',NULL,'beasiswa',19,'internal','Universitas Ibn Khaldun Bogor','rekening_universitas',
  'Bebas Seluruh Biaya Pendidikan','SK Penerima Beasiswa Unggulan Talenta','semesteran',14,8,2.75,NULL,75,true,true,true,true,true,true),
 (20,'UPZ','Beasiswa UPZ UIKA Bogor',NULL,'beasiswa',20,'zakat','Unit Pengumpul Zakat UIKA','rekening_universitas',
  'SPP-HERR-UPM-SKS-UAS','SK Penerima Beasiswa UPZ UIKA','semesteran',22,8,2.75,NULL,75,true,true,true,true,true,true),
 (21,'BAZNAS-JABAR','Beasiswa Baznas Jawa Barat',NULL,'beasiswa',21,'zakat','BAZNAS Provinsi Jawa Barat','rekening_universitas',
  'Biaya Pendidikan Sebesar Rp. 4.000.000','SK Penerima Beasiswa BAZNAS Jabar','semesteran',5,8,2.75,NULL,75,true,true,true,true,true,true),
 (22,'BSI','Beasiswa BSI Maslahat',NULL,'beasiswa',22,'swasta','BSI Maslahat','rekening_universitas',
  'Biaya Pendidikan Sebesar Rp. 3.000.000','SK Penerima Beasiswa BSI Scholarship','semesteran',4,8,2.75,NULL,75,true,true,true,true,true,true),
 (23,'BAZNAS-DKI','BAZNAS (BAZIS) Provinsi DKI Jakarta',NULL,'beasiswa',23,'zakat','BAZNAS (BAZIS) Provinsi DKI Jakarta','rekening_universitas',
  NULL,'SK Penerima Beasiswa MDJ','semesteran',1,8,2.75,NULL,75,true,true,true,true,true,true),
 (24,'AFIRMASI-1','Jalur Afirmasi 1','JALUR AFIRMASI','afirmasi',24,'internal','Universitas Ibn Khaldun Bogor','dibayar_mahasiswa',
  NULL,'SK Mahasiswa Jalur Afirmasi 1 dan 2','semesteran',118,8,0,NULL,0,false,false,false,true,true,false),
 (25,'AFIRMASI-2','Jalur Afirmasi 2','JALUR AFIRMASI','afirmasi',25,'internal','Universitas Ibn Khaldun Bogor','dibayar_mahasiswa',
  NULL,'SK Mahasiswa Jalur Afirmasi 1 dan 2','semesteran',194,8,0,NULL,0,false,false,false,true,true,false);

-- nominal default per semester (nominal per mahasiswa dapat berbeda: kolom penerima_beasiswa.nominal_sponsor)
INSERT INTO komponen_beasiswa (jenis_beasiswa_id, nama, nominal, dibayar_ke, urutan) VALUES
 (1,'Biaya pendidikan (UKT) dari sponsor',0,'kampus',1),
 (2,'Biaya pendidikan (UKT) dari sponsor',4000000,'kampus',1),
 (3,'Biaya pendidikan (UKT) dari sponsor',4000000,'kampus',1),
 (4,'Biaya pendidikan (UKT) dari sponsor',0,'kampus',1),
 (5,'Biaya pendidikan (UKT) dari sponsor',0,'kampus',1),
 (6,'Biaya pendidikan (UKT) dari sponsor',0,'kampus',1),
 (7,'Biaya pendidikan (UKT) dari sponsor',0,'kampus',1),
 (8,'Biaya pendidikan (UKT) dari sponsor',0,'kampus',1),
 (9,'Biaya pendidikan (UKT) dari sponsor',0,'kampus',1),
 (10,'Biaya pendidikan (UKT) dari sponsor',0,'kampus',1),
 (11,'Biaya pendidikan (UKT) dari sponsor',8000000,'kampus',1),
 (12,'Biaya pendidikan (UKT) dari sponsor',2400000,'kampus',1),
 (13,'Biaya pendidikan (UKT) dari sponsor',8000000,'kampus',1),
 (14,'Biaya pendidikan (UKT) dari sponsor',4500000,'kampus',1),
 (15,'Biaya pendidikan (UKT) dari sponsor',0,'kampus',1),
 (16,'Biaya pendidikan (UKT) dari sponsor',13735000,'kampus',1),
 (17,'Biaya pendidikan (UKT) dari sponsor',8000000,'kampus',1),
 (18,'Biaya pendidikan (UKT) dari sponsor',13098000,'mahasiswa',1),
 (19,'Biaya pendidikan (UKT) dari sponsor',0,'kampus',1),
 (20,'Biaya pendidikan (UKT) dari sponsor',2300000,'kampus',1),
 (21,'Biaya pendidikan (UKT) dari sponsor',4000000,'kampus',1),
 (22,'Biaya pendidikan (UKT) dari sponsor',3000000,'kampus',1),
 (23,'Biaya pendidikan (UKT) dari sponsor',0,'kampus',1);

-- status SK periode Ganjil 2026/2027 (sesuai kolom LAMPIRAN SK BEASISWA pada rekap)
INSERT INTO sk_beasiswa (jenis_beasiswa_id, periode_id, nomor_sk, status) VALUES
 (1,3,NULL,'draft'),
 (2,3,NULL,'terbit'),
 (3,3,'SK 5217 Ketua BAZNAS - Penetapan Peserta BCB Dalam Negeri Tahun 2026','terbit'),
 (4,3,NULL,'draft'),
 (5,3,NULL,'draft'),
 (6,3,NULL,'draft'),
 (7,3,NULL,'draft'),
 (8,3,NULL,'draft'),
 (9,3,NULL,'draft'),
 (10,3,NULL,'draft'),
 (11,3,NULL,'draft'),
 (12,3,NULL,'draft'),
 (13,3,NULL,'draft'),
 (14,3,NULL,'terbit'),
 (15,3,NULL,'perbarui'),
 (16,3,NULL,'draft'),
 (17,3,NULL,'draft'),
 (18,3,NULL,'terbit'),
 (19,3,NULL,'draft'),
 (20,3,NULL,'draft'),
 (21,3,NULL,'draft'),
 (22,3,NULL,'draft'),
 (23,3,NULL,'draft'),
 (24,3,NULL,'draft'),
 (25,3,NULL,'draft');

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['fakultas','periode_akademik','users','jenis_beasiswa','komponen_beasiswa','sk_beasiswa'] LOOP
    EXECUTE format('SELECT setval(pg_get_serial_sequence(%L,''id''), GREATEST((SELECT COALESCE(MAX(id),0) FROM %I),1))', t, t);
  END LOOP;
END $$;

COMMIT;
