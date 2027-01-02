import { parentPort, workerData } from 'node:worker_threads';
import Database from 'better-sqlite3';
import { runGuildAuditOnDb } from './audit-core.js';

interface AuditWorkerData {
  readonly dbPath: string;
  readonly guildId: string;
}

const data = workerData as AuditWorkerData;
const db = new Database(data.dbPath, { readonly: true, fileMustExist: true });
try {
  db.defaultSafeIntegers(true);
  db.pragma('busy_timeout = 5000');
  const report = runGuildAuditOnDb(db, data.guildId);
  parentPort?.postMessage(report);
} finally {
  db.close();
}
