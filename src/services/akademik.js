/**
 * Layanan bersama: periode, kuota, skor seleksi, cek syarat pencairan.
 */
const db = require('../db');

// ---------------------------------------------------------------- Periode
async function periodeAktif(client = db) {
  return (await client.one('SELECT * FROM v_periode WHERE aktif'))
    || (await client.one('SELECT * FROM v_periode ORDER BY tanggal_mulai DESC LIMIT 1'));
}
async function semuaPeriode(client = db) {
  return client.query('SELECT * FROM v_periode ORDER BY tanggal_mulai DESC');
}
async function getPeriode(id, client = db) {
  return client.one('SELECT * FROM v_periode WHERE id = $1', [id]);
}
/** Periode yang memuat tanggal tertentu */
async function periodeUntukTanggal(tanggal, client = db) {
  return client.one('SELECT * FROM v_periode WHERE $1::date BETWEEN tanggal_mulai AND tanggal_selesai', [tanggal]);
}

// ---------------------------------------------------------------- Kuota
async function kuotaInfo(jenisId, client = db) {
  return client.one(
    `SELECT jb.id, jb.nama, jb.kuota,
            (SELECT COUNT(*) FROM penerima_beasiswa pb
              WHERE pb.jenis_beasiswa_id = jb.id AND pb.status IN ('aktif','peringatan'))::int AS terisi
     FROM jenis_beasiswa jb WHERE jb.id = $1`, [jenisId]);
}

// ---------------------------------------------------------------- Skor seleksi
/**
 * Skor 0-100 untuk mengurutkan calon (semakin tinggi semakin diprioritaskan):
 *   - Kondisi ekonomi (desil DTSEN)    : maks 60  -> (11 - desil) x 6 ; tidak terdata = 0
 *   - Akademik (IPK atau nilai rapor)  : maks 25  -> IPK/4 x 25  atau rapor/100 x 25
 *   - Jumlah tanggungan keluarga       : maks 15  -> min(tanggungan,5) x 3
 */
function hitungSkor({ desil, ipk, rapor, tanggungan }) {
  const sEkonomi = desil ? (11 - desil) * 6 : 0;
  const sAkademik = ipk ? (Number(ipk) / 4) * 25 : rapor ? (Number(rapor) / 100) * 25 : 0;
  const sTanggungan = Math.min(Number(tanggungan) || 0, 5) * 3;
  return {
    ekonomi: +sEkonomi.toFixed(2), akademik: +sAkademik.toFixed(2), tanggungan: +sTanggungan.toFixed(2),
    total: +(sEkonomi + sAkademik + sTanggungan).toFixed(2),
  };
}

// ---------------------------------------------------------------- Kehadiran
async function kehadiran(mahasiswaId, periodeId, client = db) {
  return client.one('SELECT * FROM v_rekap_kehadiran WHERE mahasiswa_id = $1 AND periode_id = $2', [mahasiswaId, periodeId]);
}

// ---------------------------------------------------------------- Syarat pencairan
/**
 * Logika syarat pencairan untuk periode P:
 *  1. Status penerima aktif / peringatan dan mahasiswa berstatus akademik aktif
 *  2. Tidak sedang dalam proses usulan pemberhentian
 *  3. Masih dalam masa beasiswa (durasi semester)
 *  4. Rekening bank terisi (jika ada komponen yang dibayar ke mahasiswa)
 *  5a. Sudah KRS pada periode P (data status semester dari SIAKAD/impor rekap), jika diwajibkan
 *  5b. Laporan tagihan perkuliahan periode P disetujui, jika diwajibkan
 *  Untuk penerima lama (mulai sebelum P), berdasarkan periode P-1:
 *  5. Laporan akademik P-1 sudah DISETUJUI
 *  6. IPK pada laporan P-1 >= IPK minimal jenis beasiswa
 *  7. Laporan keuangan P-1 sudah DISETUJUI (jika diwajibkan)
 *  8. Kehadiran pembinaan P-1 >= batas minimal
 *  Penerima baru (mulai di periode P) dikecualikan dari syarat 5-8.
 */
async function cekSyaratPencairan(penerimaId, periodeId, client = db) {
  const pb = await client.one(
    `SELECT pb.*, jb.nama AS jenis_nama, jb.min_ipk, jb.min_kehadiran_pembinaan, jb.durasi_semester,
            jb.wajib_laporan_akademik, jb.wajib_laporan_keuangan, jb.wajib_laporan_tagihan, jb.wajib_krs, jb.kategori,
            m.status_akademik, m.bank_no_rekening, m.id AS mhs_id,
            pm.tanggal_mulai AS periode_mulai_tgl
     FROM penerima_beasiswa pb
     JOIN jenis_beasiswa jb ON jb.id = pb.jenis_beasiswa_id
     JOIN mahasiswa m ON m.id = pb.mahasiswa_id
     JOIN periode_akademik pm ON pm.id = pb.periode_mulai_id
     WHERE pb.id = $1`, [penerimaId]);
  const per = await getPeriode(periodeId, client);
  if (!pb || !per) throw new Error('Penerima atau periode tidak ditemukan');

  const items = [];
  const add = (kode, label, ok, nilai, ket) => items.push({ kode, label, ok: !!ok, nilai: nilai ?? null, ket: ket || null });

  add('status_penerima', 'Status penerima aktif', ['aktif', 'peringatan'].includes(pb.status), pb.status);
  add('status_akademik', 'Mahasiswa berstatus akademik aktif', pb.status_akademik === 'aktif', pb.status_akademik);

  const usul = await client.one(`SELECT id FROM pemberhentian WHERE penerima_id = $1 AND status = 'diusulkan'`, [penerimaId]);
  add('tidak_diusulkan_berhenti', 'Tidak dalam proses usulan pemberhentian', !usul, usul ? 'ada usulan' : 'tidak ada');

  const ke = await client.one(
    `SELECT COUNT(*)::int AS n FROM periode_akademik WHERE tanggal_mulai >= $1 AND tanggal_mulai <= $2`,
    [pb.periode_mulai_tgl, per.tanggal_mulai]);
  add('masa_beasiswa', `Masih dalam masa beasiswa (maks. ${pb.durasi_semester} semester)`, ke.n <= pb.durasi_semester, `semester beasiswa ke-${ke.n}`);

  const perluRek = await client.one(
    `SELECT 1 AS ada FROM komponen_beasiswa WHERE jenis_beasiswa_id = $1 AND dibayar_ke = 'mahasiswa' LIMIT 1`, [pb.jenis_beasiswa_id]);
  if (perluRek) add('rekening', 'Data rekening bank mahasiswa lengkap', !!pb.bank_no_rekening, pb.bank_no_rekening ? 'terisi' : 'kosong');

  if (pb.wajib_krs) {
    const ss = await client.one('SELECT status_krs FROM status_semester WHERE mahasiswa_id = $1 AND periode_id = $2', [pb.mhs_id, per.id]);
    add('krs', `Sudah KRS ${per.nama}`, ss && ss.status_krs === 'sudah', ss && ss.status_krs ? (ss.status_krs === 'sudah' ? 'sudah KRS' : 'belum KRS') : 'data KRS belum ada');
  }
  if (pb.wajib_laporan_tagihan) {
    const lt = await client.one('SELECT status FROM laporan_tagihan WHERE penerima_id = $1 AND periode_id = $2', [penerimaId, per.id]);
    add('laporan_tagihan', `Laporan tagihan perkuliahan ${per.nama} disetujui`, lt && lt.status === 'disetujui', lt ? lt.status : 'belum ada');
  }

  const penerimaBaru = pb.periode_mulai_id === per.id || !per.periode_sebelumnya_id
    || new Date(pb.periode_mulai_tgl) > new Date(per.tanggal_mulai);
  let periodeAcuan = null;

  if (penerimaBaru) {
    add('penerima_baru', 'Penerima baru: laporan & kehadiran periode sebelumnya tidak dipersyaratkan', true, 'dikecualikan');
  } else {
    periodeAcuan = await getPeriode(per.periode_sebelumnya_id, client);
    const la = await client.one('SELECT * FROM laporan_akademik WHERE penerima_id = $1 AND periode_id = $2', [penerimaId, periodeAcuan.id]);
    if (pb.wajib_laporan_akademik) {
      add('laporan_akademik', `Laporan akademik ${periodeAcuan.nama} disetujui`, la && la.status === 'disetujui',
        la ? la.status : 'belum ada');
    }
    // IPK: dari laporan akademik yang disetujui; bila belum ada, gunakan IPK SIAKAD hasil impor (sebagai acuan sementara)
    const sia = await client.one('SELECT ipk FROM status_semester WHERE mahasiswa_id = $1 AND periode_id = $2 AND ipk IS NOT NULL', [pb.mhs_id, periodeAcuan.id]);
    const ipkAcuan = la && la.status === 'disetujui' ? Number(la.ipk) : sia ? Number(sia.ipk) : null;
    add('ipk', `IPK minimal ${Number(pb.min_ipk).toFixed(2)}`, ipkAcuan !== null && ipkAcuan >= Number(pb.min_ipk),
      ipkAcuan !== null ? ipkAcuan.toFixed(2) + (la && la.status === 'disetujui' ? '' : ' (SIAKAD)') : '-');

    if (pb.wajib_laporan_keuangan) {
      const lk = await client.one('SELECT status FROM laporan_keuangan WHERE penerima_id = $1 AND periode_id = $2', [penerimaId, periodeAcuan.id]);
      add('laporan_keuangan', `Laporan keuangan ${periodeAcuan.nama} disetujui`, lk && lk.status === 'disetujui', lk ? lk.status : 'belum ada');
    }
    const kh = await kehadiran(pb.mhs_id, periodeAcuan.id, client);
    if (kh && kh.total_kegiatan > 0) {
      add('kehadiran', `Kehadiran pembinaan minimal ${Number(pb.min_kehadiran_pembinaan)}%`,
        Number(kh.persentase) >= Number(pb.min_kehadiran_pembinaan),
        `${Number(kh.persentase)}% (${kh.hadir + kh.sakit}/${kh.total_kegiatan})`);
    } else {
      add('kehadiran', 'Kehadiran pembinaan', true, 'tidak ada kegiatan wajib');
    }
  }

  return {
    lolos: items.every((i) => i.ok),
    items,
    periode: { id: per.id, nama: per.nama },
    periode_acuan: periodeAcuan ? { id: periodeAcuan.id, nama: periodeAcuan.nama } : null,
    dicek_pada: new Date().toISOString(),
  };
}

/**
 * Rincian nominal pencairan untuk satu penerima.
 * Jika penerima memiliki nominal_sponsor (kolom "JUMLAH UKT DARI SPONSOR"), nominal itu dipakai;
 * selain itu memakai komponen default jenis beasiswa.
 */
async function komponenNominal(jenisId, client = db, penerima = null) {
  const jenis = await client.one('SELECT mekanisme_penyaluran FROM jenis_beasiswa WHERE id = $1', [jenisId]);
  if (penerima && penerima.nominal_sponsor) {
    const ke = jenis && jenis.mekanisme_penyaluran === 'rekening_mahasiswa' ? 'mahasiswa' : 'kampus';
    const rows = [{ nama: 'Biaya pendidikan (UKT) dari sponsor', nominal: Number(penerima.nominal_sponsor), dibayar_ke: ke }];
    return { rows, total: rows[0].nominal };
  }
  const rows = await client.query('SELECT nama, nominal, dibayar_ke FROM komponen_beasiswa WHERE jenis_beasiswa_id = $1 ORDER BY urutan, id', [jenisId]);
  return { rows, total: rows.reduce((s, r) => s + Number(r.nominal), 0) };
}

/** Komponen tagihan yang ditanggung berdasarkan teks "KOMPONEN BIAYA YANG DITANGGUNG" */
function komponenDitanggung(teks) {
  const t = String(teks || '').toLowerCase();
  if (!t) return { semua: false, set: new Set() };
  if (/seluruh|bebas biaya ukt|bebas ukt/.test(t)) return { semua: true, set: new Set() };
  const set = new Set();
  const peta = { uang_gedung: /gedung/, spp: /spp/, sks: /sks/, uas: /uas/, praktikum: /praktikum/, herr: /herr|her-?reg/, upm: /upm/, ukt: /\bukt\b/ };
  for (const [k, re] of Object.entries(peta)) if (re.test(t)) set.add(k);
  return { semua: false, set, nominal: /sebesar|rp/.test(t) };
}

module.exports = {
  periodeAktif, semuaPeriode, getPeriode, periodeUntukTanggal, kuotaInfo, hitungSkor, kehadiran,
  cekSyaratPencairan, komponenNominal, komponenDitanggung,
};
