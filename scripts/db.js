#!/usr/bin/env node
/**
 * Utilitas database:
 *   node scripts/db.js init     -> buat tabel (schema.sql) + data master (seed.sql)
 *   node scripts/db.js reset    -> HAPUS semua data lalu init ulang
 *   node scripts/db.js import <file.csv> [kode_periode]   -> impor data penerima (mis. data/penerima-20261.csv 20261)
 */
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');
const config = require('../src/config');

async function runFile(pool, file) {
  const sql = fs.readFileSync(path.join(__dirname, '..', 'db', file), 'utf8');
  await pool.query(sql);
  console.log(`✓ ${file}`);
}

(async () => {
  const [cmd, arg1, arg2] = process.argv.slice(2);
  const pool = new Pool({ connectionString: config.databaseUrl });
  try {
    if (cmd === 'reset') { await runFile(pool, 'reset.sql'); }
    if (cmd === 'init' || cmd === 'reset') { await runFile(pool, 'schema.sql'); await runFile(pool, 'seed.sql'); }
    else if (cmd === 'import') {
      if (!arg1) throw new Error('Gunakan: node scripts/db.js import <file.csv> [kode_periode]');
      const db = require('../src/db');
      const h = require('../src/utils/helpers');
      const { imporPenerima } = require('../src/services/impor');
      const periode = arg2 ? await db.one('SELECT * FROM periode_akademik WHERE kode = $1', [arg2])
        : await db.one('SELECT * FROM periode_akademik WHERE aktif');
      if (!periode) throw new Error(`Periode ${arg2 || 'aktif'} tidak ditemukan`);
      const rows = h.parseCsv(fs.readFileSync(arg1, 'utf8'));
      const t = Date.now();
      const r = await imporPenerima(rows, { periodeId: periode.id, namaFile: path.basename(arg1) });
      console.log(`Impor ${path.basename(arg1)} -> ${periode.nama} (${((Date.now() - t) / 1000).toFixed(1)} dtk)`);
      console.log(`  baris valid ${r.valid}/${r.total}, gagal ${r.errors.length}`);
      if (r.ringkas) {
        const s = r.ringkas;
        console.log(`  mahasiswa baru ${s.mahasiswaBaru}, diperbarui ${s.mahasiswaDiperbarui}, akun baru ${s.akunBaru}`);
        console.log(`  penerima baru ${s.penerimaBaru}, diperbarui ${s.penerimaDiperbarui}, status KRS/IPK ${s.statusSemester}`);
        if (s.jenisBaru.length) console.log(`  jenis beasiswa baru: ${s.jenisBaru.join(', ')}`);
        if (s.tidakAdaDiFile.length) console.log(`  ${s.tidakAdaDiFile.length} penerima aktif tidak ada di file (tinjau di aplikasi)`);
      }
      r.errors.slice(0, 20).forEach((e) => console.log(`  ! baris ${e.baris} (${e.npm}): ${e.error}`));
      await db.pool.end();
    } else if (!['init', 'reset'].includes(cmd)) {
      console.log(fs.readFileSync(__filename, 'utf8').split('*/')[0]);
    }
  } catch (e) {
    console.error('✗', e.message);
    process.exitCode = 1;
  } finally { await pool.end(); }
})();
