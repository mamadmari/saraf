'use strict';

const fs = require('fs');
const path = require('path');
const db = require('../src/db');

async function main() {
  const dir = path.join(__dirname, '..', 'db');
  const files = fs.readdirSync(dir)
    .filter((f) => /^schema.*\.sql$/i.test(f))
    .sort((a, b) => {
      if (a === 'schema.sql') return -1;
      if (b === 'schema.sql') return 1;
      const na = Number((a.match(/v(\d+)/) || [])[1] || 0);
      const nb = Number((b.match(/v(\d+)/) || [])[1] || 0);
      return na - nb;
    });
  for (const file of files) {
    console.log('[migrate] applying', file);
    await db.query(fs.readFileSync(path.join(dir, file), 'utf8'));
  }
  // idempotent fixes for databases created by older versions
  await db.query('ALTER TABLE tickets ALTER COLUMN user_id DROP NOT NULL').catch(() => {});
  console.log('[migrate] done (' + files.length + ' files)');
  await db.pool.end();
}

main().catch((err) => {
  console.error('[migrate] failed:', err);
  process.exit(1);
});
