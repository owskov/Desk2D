// A tiny in-memory stand-in for the Cloudflare D1 binding, for tests and the local preview server only.
// It accepts exactly the two statements lib/site-count.js sends and keeps the totals in a Map, so a test can
// read back everything that would have been stored.
import { SCHEMA_SQL, UPSERT_SQL } from '../lib/site-count.js';

export function createFakeD1({ fail = false } = {}) {
  const rows = new Map(); // "day|metric|key" -> n
  const statements = [];
  let tableCreated = false;
  const db = {
    rows,
    statements,
    prepare(sql) {
      if (sql !== SCHEMA_SQL && sql !== UPSERT_SQL) throw new Error(`unexpected SQL: ${sql}`);
      return {
        sql,
        args: [],
        bind(...args) { return { sql, args }; },
      };
    },
    async batch(list) {
      if (fail) throw new Error('D1 unavailable (simulated)');
      for (const st of list) {
        statements.push({ sql: st.sql, args: [...st.args] });
        if (st.sql === SCHEMA_SQL) { tableCreated = true; continue; }
        if (!tableCreated) throw new Error('no such table: site_counts');
        if (st.args.length !== 3) throw new Error('upsert needs day, metric, key');
        const id = st.args.join('|');
        rows.set(id, (rows.get(id) || 0) + 1);
      }
      return list.map(() => ({ success: true }));
    },
    // Everything that would be stored, as plain text: used to prove that no request detail is kept.
    dump() {
      return JSON.stringify({ rows: [...rows], statements });
    },
    totals() {
      return Object.fromEntries(rows);
    },
  };
  return db;
}
