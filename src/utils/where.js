/**
 * Penyusun klausa WHERE dengan parameter aman.
 *   const w = where(); w.add('m.nama ILIKE ? OR m.nim ILIKE ?', `%${q}%`);  // semua '?' -> parameter yang sama
 *   db.query(`SELECT ... WHERE ${w.sql()}`, w.params)
 */
module.exports = function where() {
  const params = [];
  const parts = ['TRUE'];
  return {
    params,
    add(sql, value) {
      if (value === undefined || value === null || value === '') return this;
      params.push(value);
      const n = params.length;
      parts.push(`(${sql.replace(/\?/g, () => `$${n}`)})`);
      return this;
    },
    raw(sql) { parts.push(`(${sql})`); return this; },
    sql() { return parts.join(' AND '); },
  };
};
