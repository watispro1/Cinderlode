import http, { type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { type FollowupSender, handleInteraction } from './discord/interactions.js';
import type { SqliteLedgerStore } from './storage/sqlite-store.js';

const MAX_BODY_BYTES = 1 << 20; // 1 MiB (defense-in-depth behind edge verifier)

export interface CoreServerOptions {
  readonly nowMs?: () => number;
  readonly rngInt?: (max: number) => number;
  readonly followupSender?: FollowupSender;
}

function sendJson(res: ServerResponse, status: number, body: string): void {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readBody(req: IncomingMessage, maxBytes: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    req.on('data', (chunk: Buffer) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        reject(new Error('BODY_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

/**
 * Creates the loopback-only HTTP server for Cinderlode Core.
 * Serves `GET /healthz` and `POST /interactions` behind the audited Go Ed25519 sidecar.
 */
export function createCoreServer(
  store: SqliteLedgerStore,
  opts: CoreServerOptions = {},
): Server {
  return http.createServer(async (req, res) => {
    try {
      const urlPath = (req.url ?? '/').split('?')[0];

      if (urlPath === '/healthz') {
        if (req.method !== 'GET') {
          sendJson(res, 405, JSON.stringify({ error: 'method not allowed' }));
          return;
        }
        if (!store.ping()) {
          sendJson(res, 503, JSON.stringify({ status: 'unhealthy' }));
          return;
        }
        sendJson(res, 200, JSON.stringify({ status: 'ok' }));
        return;
      }

      if (urlPath === '/interactions') {
        if (req.method !== 'POST') {
          sendJson(res, 405, JSON.stringify({ error: 'method not allowed' }));
          return;
        }
        let raw: string;
        try {
          raw = await readBody(req, MAX_BODY_BYTES);
        } catch (err) {
          if (err instanceof Error && err.message === 'BODY_TOO_LARGE') {
            sendJson(res, 413, JSON.stringify({ error: 'request body too large' }));
            return;
          }
          sendJson(res, 400, JSON.stringify({ error: 'failed to read body' }));
          return;
        }

        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch {
          sendJson(res, 400, JSON.stringify({ error: 'invalid json' }));
          return;
        }

        const result = handleInteraction(
          parsed,
          store,
          opts.nowMs,
          opts.rngInt,
          opts.followupSender,
        );
        sendJson(res, result.status, result.body);
        return;
      }

      sendJson(res, 404, JSON.stringify({ error: 'not found' }));
    } catch {
      if (!res.headersSent) {
        sendJson(res, 500, JSON.stringify({ error: 'internal server error' }));
      }
    }
  });
}
