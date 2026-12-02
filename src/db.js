const { Pool, types } = require('pg');
const config = require('./config');

// numeric -> Number, date -> string 'YYYY-MM-DD' (hindari geser zona waktu)
types.setTypeParser(1700, (v) => (v === null ? null : parseFloat(v)));
types.setTypeParser(20, (v) => (v === null ? null : parseInt(v, 10)));
types.setTypeParser(1082, (v) => v);

const pool = new Pool({ connectionString: config.databaseUrl, max: 10 });

pool.on('error', (err) => console.error('[pg] idle client error', err));

/** Jalankan query, kembalikan rows */
async function query(text, params = []) {
  const res = await pool.query(text, params);
  return res.rows;
}

/** Ambil satu baris atau null */
async function one(text, params = []) {
  const rows = await query(text, params);
  return rows[0] || null;
}

/** Jalankan fungsi dalam transaksi. fn menerima client dengan .query/.one */
async function tx(fn) {
  const client = await pool.connect();
  const c = {
    query: async (t, p = []) => (await client.query(t, p)).rows,
    one: async (t, p = []) => (await client.query(t, p)).rows[0] || null,
  };
  try {
    await client.query('BEGIN');
    const result = await fn(c);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { pool, query, one, tx };
