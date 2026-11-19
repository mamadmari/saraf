'use strict';

const fs = require('fs');
const path = require('path');
const db = require('../src/db');

async function main() {
  const file = path.join(__dirname, '..', 'db', 'schema.sql');
  const file2 = path.join(__dirname, '..', 'db', 'schema_v2.sql');
  const file3 = path.join(__dirname, '..', 'db', 'schema_v3.sql');
  const sql = fs.readFileSync(file, 'utf8');
  console.log('[migrate] applying', file);
  await db.query(sql);
  if (fs.existsSync(file2)) {
    console.log('[migrate] applying', file2);
    await db.query(fs.readFileSync(file2, 'utf8'));
  }
  if (fs.existsSync(file3)) {
    console.log('[migrate] applying', file3);
    await db.query(fs.readFileSync(file3, 'utf8'));
  }
  const file4 = path.join(__dirname, '..', 'db', 'schema_v4.sql');
  if (fs.existsSync(file4)) {
    console.log('[migrate] applying', file4);
    await db.query(fs.readFileSync(file4, 'utf8'));
  }
  const file5 = path.join(__dirname, '..', 'db', 'schema_v5.sql');
  if (fs.existsSync(file5)) {
    console.log('[migrate] applying', file5);
    await db.query(fs.readFileSync(file5, 'utf8'));
  }
  const file6 = path.join(__dirname, '..', 'db', 'schema_v6.sql');
  if (fs.existsSync(file6)) {
    console.log('[migrate] applying', file6);
    await db.query(fs.readFileSync(file6, 'utf8'));
  }
  const file7 = path.join(__dirname, '..', 'db', 'schema_v7.sql');
  if (fs.existsSync(file7)) {
    console.log('[migrate] applying', file7);
    await db.query(fs.readFileSync(file7, 'utf8'));
  }
  // idempotent fixes for databases created by older versions
  await db.query('ALTER TABLE tickets ALTER COLUMN user_id DROP NOT NULL').catch(() => {});
  console.log('[migrate] done');
  await db.pool.end();
}

main().catch((err) => {
  console.error('[migrate] failed:', err);
  process.exit(1);
});