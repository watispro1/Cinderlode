import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { SqliteLedgerStore } from './storage/sqlite-store.js';

/**
 * CLI online backup + integrity verification tool (`npm run backup`).
 * Usage:
 *   node dist/backup.js [destination-path]
 * Uses `DB_URL` (default `./data/cinderlode.db`).
 */
function main(): void {
  const dbUrl = process.env['DB_URL'] ?? './data/cinderlode.db';
  if (!fs.existsSync(dbUrl)) {
    console.error(`Database file not found: ${dbUrl}`);
    process.exit(1);
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const destPath =
    process.argv[2] ??
    path.join(path.dirname(path.resolve(dbUrl)), 'backups', `cinderlode-${stamp}.db`);

  const store = SqliteLedgerStore.open(dbUrl);
  try {
    store.backupTo(destPath);
  } finally {
    store.close();
  }

  // Verify the backup can be opened read-only and passes SQLite integrity_check
  const verifyDb = new Database(destPath, { readonly: true });
  try {
    const check = verifyDb.pragma('integrity_check', { simple: true });
    if (check !== 'ok') {
      console.error(`Backup integrity_check failed: ${String(check)}`);
      process.exit(1);
    }
  } finally {
    verifyDb.close();
  }

  const size = fs.statSync(destPath).size;
  console.log(`Backup verified: ${path.resolve(destPath)} (${size} bytes, integrity_check=ok)`);
}

main();
