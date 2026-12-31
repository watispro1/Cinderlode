import { createCoreServer } from './server.js';
import { SqliteLedgerStore } from './storage/sqlite-store.js';

function parseBind(bind: string): { host: string; port: number } {
  const idx = bind.lastIndexOf(':');
  if (idx <= 0 || idx === bind.length - 1) {
    return { host: '127.0.0.1', port: 8080 };
  }
  const port = Number.parseInt(bind.slice(idx + 1), 10);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    return { host: '127.0.0.1', port: 8080 };
  }
  // Enforce loopback binding by default; Core must stay behind the audited Go edge sidecar.
  return { host: '127.0.0.1', port };
}

const bindEnv = process.env['INTERNAL_BIND'] ?? '127.0.0.1:8080';
const dbUrl = process.env['DB_URL'] ?? './data/cinderlode.db';
const { host, port } = parseBind(bindEnv);

const store = SqliteLedgerStore.open(dbUrl);
const server = createCoreServer(store);

server.listen(port, host, () => {
  console.log(`cinderlode core listening on http://${host}:${port} (db=${dbUrl})`);
});

let shuttingDown = false;
function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`cinderlode core received ${signal}, draining...`);
  server.close(() => {
    store.close();
    process.exit(0);
  });
  setTimeout(() => {
    store.close();
    process.exit(0);
  }, 5_000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
