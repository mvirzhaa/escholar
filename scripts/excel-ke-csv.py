#!/usr/bin/env python3
"""
Konversi workbook "PENERIMA BEASISWA PERIODE ..." (format Biro Kemahasiswaan UIKA)
menjadi satu CSV ternormalisasi yang bisa diimpor eScholar.

Pemakaian:
  pip install openpyxl
  python3 scripts/excel-ke-csv.py PENERIMA_BEASISWA_PERIODE_GANJIL_2026-2027.xlsx data/penerima-20261.csv

Sumber yang dibaca:
  - sheet per jenis beasiswa (header baris "NO | NO PENDAFTARAN | NPM | NAMA | ...")
  - sheet "ALL Beasiswa" (Status KRS, No HP) dan "NOHP" (jenis kelamin, kelas, no HP)
  - sheet "Belum KRS ..." (semester, SKS, IPS, IPK dari SIAKAD)
"""
import sys, re, csv, string, warnings
import openpyxl
warnings.filterwarnings('ignore')

LEWATI = {'ALL Beasiswa', 'NOHP', 'Sheet10', 'Rekap Penerima Beasiswa', 'Sheet3', 'Sheet4'}

# nama jenis beasiswa di Excel -> nama kanonik (sesuai Rekap Penerima Beasiswa)
KANON = {
    'beasiswa cendekia baznas (bcb)': 'Beasiswa Cendekia BAZNAS (BCB)',
    'beasiswa pemerintah kab. belitung': 'Beasiswa Pemerintah Kab. Belitung',
    'beasiswa kabupaten belitung': 'Beasiswa Pemerintah Kab. Belitung',
    'beasiswa kip skema 2': 'Beasiswa KIP Kuliah Skema 2',
    'bantuan biaya pendidikan/kip skema 2': 'Beasiswa KIP Kuliah Skema 2',
    'beasiswa mentri esdm ri': 'Beasiswa Menteri ESDM RI',
    'beasiswa menteri energi dan sumber daya mineral republik indonesia': 'Beasiswa Menteri ESDM RI',
    'baznas jawa barat': 'Beasiswa Baznas Jawa Barat',
    "beasiswa hafidz qur'an mahasiswa asing": 'Beasiswa Hafidz Mahasiswa Asing',
    'beasiswa unggulan': 'Beasiswa Unggulan Kemdikbud',
    'beasiswa unggulan talenta': 'Beasiswa Unggulan Talenta UIKA',
}
FAK = [('pascasarjana', 'SPS', 'Sekolah Pascasarjana'), ('agama islam', 'FAI', 'Fakultas Agama Islam'),
       ('ekonomi', 'FEB', 'Fakultas Ekonomi dan Bisnis'), ('hukum', 'FH', 'Fakultas Hukum'),
       ('kesehatan', 'FIKES', 'Fakultas Ilmu Kesehatan'), ('keguruan', 'FKIP', 'Fakultas Keguruan dan Ilmu Pendidikan'),
       ('teknik', 'FTS', 'Fakultas Teknik dan Sains')]

def s(v):
    if v is None: return ''
    if isinstance(v, float) and v.is_integer(): v = int(v)
    return re.sub(r'\s+', ' ', str(v)).strip()

def npm(v):
    x = re.sub(r'\D', '', s(v))
    return x if len(x) >= 10 else ''

def rupiah(v):
    if v is None: return ''
    if isinstance(v, (int, float)): return str(int(v))
    d = re.sub(r'[^\d]', '', str(v))
    return d if d and len(d) >= 5 else ''

def kanon(nama):
    n = s(nama)
    return KANON.get(n.lower(), n)

def fakultas(nama):
    n = s(nama).lower()
    for key, sing, full in FAK:
        if key in n: return sing, full
    return '', s(nama)

PRODI_ALIAS = {
    "ekonomi syari'ah": 'Ekonomi Syariah',
    "ilmu al-qur'an & tafsir": "Ilmu Al-Qur'an dan Tafsir",
    'ahwal al syakshiyah': 'Hukum Keluarga Islam (Ahwal Syakhshiyah)',
    'hukum keluarga (ahwal syakhshiyah)': 'Hukum Keluarga Islam (Ahwal Syakhshiyah)',
    'hukum keluarga islam': 'Hukum Keluarga Islam (Ahwal Syakhshiyah)',
    'pendidikan vokasional desain fahsion': 'Pendidikan Vokasional Desain Fashion',
    'ilmu lingkungan (baik)': 'Ilmu Lingkungan',
    'perbankan dan keuangan digital (sarjana terapan)': 'Perbankan dan Keuangan Digital',
    'ilmu alquran dan tafsir': "Ilmu Al-Qur'an dan Tafsir",
}

def prodi_norm(p, fak=''):
    p = s(p).replace('`', "'")
    p = re.sub(r"Al-?Qur'?an", "Al-Qur'an", p, flags=re.I)
    p = re.sub(r'\bDan\b', 'dan', p)
    p = PRODI_ALIAS.get(p.lower(), p)
    if fak == 'SPS' and '(S2)' not in p: p += ' (S2)'
    return p

def main(src, dst):
    wb = openpyxl.load_workbook(src, data_only=True)
    # ---- info tambahan
    hp, jk, kelas = {}, {}, {}
    if 'NOHP' in wb.sheetnames:
        for r in wb['NOHP'].iter_rows(min_row=2, values_only=True):
            k = npm(r[1])
            if not k: continue
            kelas[k] = s(r[2]); jk[k] = 'L' if s(r[4]).upper().startswith('LAKI') else ('P' if s(r[4]) else '')
            if r[6]: hp[k] = '0' + s(r[6]).lstrip('0')
    krs = {}
    if 'ALL Beasiswa' in wb.sheetnames:
        for r in wb['ALL Beasiswa'].iter_rows(min_row=2, values_only=True):
            k = npm(r[1])
            if not k: continue
            krs[k] = 'belum' if 'BELUM' in s(r[9]).upper() else ('sudah' if s(r[9]) else '')
            if len(r) > 10 and r[10] and str(r[10]) not in ('#N/A',): hp.setdefault(k, '0' + s(r[10]).lstrip('0'))
    akad = {}
    for name in wb.sheetnames:
        if name.lower().startswith('belum krs'):
            for r in wb[name].iter_rows(min_row=2, values_only=True):
                k = npm(r[1])
                if k: akad[k] = dict(angkatan=s(r[4]), status_smt=s(r[5]), semester=s(r[6]), sks=s(r[7]),
                                     total_sks=s(r[9]), ips=s(r[10]), ipk=s(r[11]))
    # ---- sheet per jenis beasiswa
    out, seen = [], set()
    for ws in wb.worksheets:
        if ws.title in LEWATI or ws.title.lower().startswith('belum krs'): continue
        hdr_row, hdr = None, None
        for i, r in enumerate(ws.iter_rows(min_row=1, max_row=10, values_only=True), start=1):
            if s(r[0]).upper() == 'NO' and any(s(x).upper() == 'NPM' for x in r):
                hdr_row, hdr = i, [s(x).upper() for x in r]
                break
        if not hdr: continue
        def col(name, row):
            return row[hdr.index(name)] if name in hdr and hdr.index(name) < len(row) else None
        for r in ws.iter_rows(min_row=hdr_row + 1, values_only=True):
            k = npm(col('NPM', r))
            if not k: continue
            jenis = kanon(col('JENIS BEASISWA', r))
            prodi_raw = col('PROGRAM STUDI', r)
            if not jenis and col('SINGKATAN', r) and len(s(col('SINGKATAN', r))) > 8:
                # baris bergeser satu kolom (mis. sheet BAZNAS DKI tanpa kolom singkatan)
                jenis, prodi_raw = kanon(col('PROGRAM STUDI', r)), col('SINGKATAN', r)
                r = list(r)
                r[hdr.index('KOMPONEN BIAYA YANG DITANGGUNG')] = None
                r[hdr.index('JUMLAH UKT DARI SPONSOR')] = None
            if not jenis: continue
            key = (k, jenis)
            if key in seen: continue
            seen.add(key)
            sing, fak_full = fakultas(col('FAKULTAS', r))
            komponen = s(col('KOMPONEN BIAYA YANG DITANGGUNG', r))
            nominal = rupiah(col('JUMLAH UKT DARI SPONSOR', r))
            if not nominal and re.search(r'sebesar\s*rp', komponen, re.I):  # "Biaya Pendidikan Sebesar Rp. 4.000.000"
                nominal = rupiah(komponen)
            if komponen.replace('.', '').isdigit():
                komponen = 'Biaya Pendidikan Sebesar Rp ' + f"{int(float(komponen)):,}".replace(',', '.')
            ket = s(col('KETERANGAN', r))
            # kolom tanpa judul setelah KETERANGAN berisi catatan (sponsor, MABA, angkatan BCB, desil, dll.)
            extra = [s(x) for x in r[len([h for h in hdr if h]):] if s(x)]
            sponsor = ''
            catatan = []
            for e in extra:
                if e.lower().startswith('sponsor'): sponsor = e.split(':', 1)[-1].strip()
                elif e.lower() not in ('belum ada', 'aktif'): catatan.append(e)
            if jenis.startswith('Jalur Afirmasi') and (not komponen or komponen == '-'):
                komponen = ''
            a = akad.get(k, {})
            out.append({
                'npm': k, 'no_pendaftaran': npm(col('NO PENDAFTARAN', r)) or s(col('NO PENDAFTARAN', r)),
                'nama': string.capwords(s(col('NAMA', r)).replace('`', "'").lower()) if s(col('NAMA', r)).isupper() else s(col('NAMA', r)).replace('`', "'"),
                'jenis_kelamin': jk.get(k, ''), 'kelas': kelas.get(k, ''),
                'fakultas': sing, 'nama_fakultas': fak_full, 'prodi': prodi_norm(prodi_raw, sing),
                'angkatan': '20' + k[:2],
                'jenis_beasiswa': jenis, 'komponen_ditanggung': komponen, 'nominal_sponsor': nominal,
                'keterangan': ket, 'sponsor': sponsor, 'catatan': ' | '.join(catatan),
                'status_krs': krs.get(k, 'belum' if a else ''), 'no_hp': hp.get(k, ''),
                'status_smt': a.get('status_smt', ''), 'semester': a.get('semester', ''), 'sks': a.get('sks', ''),
                'total_sks': a.get('total_sks', ''), 'ips': a.get('ips', ''), 'ipk': a.get('ipk', ''),
            })
    cols = list(out[0].keys())
    with open(dst, 'w', newline='', encoding='utf-8') as f:
        w = csv.DictWriter(f, fieldnames=cols)
        w.writeheader(); w.writerows(out)
    from collections import Counter
    print(f'{len(out)} baris ditulis ke {dst}')
    for j, n in sorted(Counter(o["jenis_beasiswa"] for o in out).items()): print(f'  {n:5d}  {j}')

if __name__ == '__main__':
    if len(sys.argv) < 3:
        print(__doc__); sys.exit(1)
    main(sys.argv[1], sys.argv[2])
