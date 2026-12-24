import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema.ts';
import { buildPgPoolConfig } from './config.ts';

declare global {
  var _postgresPool: Pool | undefined;
}

export const createPool = (): Pool => {
  if (!global._postgresPool) {
    global._postgresPool = new Pool(buildPgPoolConfig());

    global._postgresPool.on('error', (err) => {
      if (isTransientDbConnectionError(err)) {
        console.log('[CloudSQL Pool] Idle connection closed by server; pool will reconnect on demand.');
      } else {
        console.error('[CloudSQL Pool Error]:', err.message);
      }
    });
  }
  return global._postgresPool;
};

const pool = createPool();

export const db = drizzle(pool, { schema });

const TRANSIENT_PG_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ENOENT',
  'ETIMEDOUT',
  'EPIPE',
  '57P01', // admin_shutdown
  '57P02', // crash_shutdown
  '57P03', // cannot_connect_now (starting up)
  '08000', // connection_exception
  '08003', // connection_does_not_exist
  '08006', // connection_failure
]);

const TRANSIENT_PG_MESSAGES = [
  'connection terminated unexpectedly',
  'connection terminated due to connection timeout',
  'the database system is starting up',
  'the database system is shutting down',
  'socket hang up',
  'connect enoent',
  'connect econnrefused',
  'read econnreset',
];

export function isTransientDbConnectionError(err: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = err;
  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current);
    const rec = current as { code?: unknown; message?: unknown; cause?: unknown };
    if (typeof rec.code === 'string' && TRANSIENT_PG_CODES.has(rec.code.toUpperCase())) {
      return true;
    }
    if (typeof rec.message === 'string') {
      const lower = rec.message.toLowerCase();
      if (TRANSIENT_PG_MESSAGES.some((pattern) => lower.includes(pattern))) {
        return true;
      }
    }
    current = rec.cause;
  }
  return false;
}

export async function withDbRetry<T>(
  operation: () => Promise<T>,
  options?: { retries?: number; baseDelayMs?: number }
): Promise<T> {
  const maxRetries = Math.max(0, Math.min(5, options?.retries ?? 3));
  const baseDelayMs = Math.max(100, options?.baseDelayMs ?? 600);

  let attempt = 0;
  while (true) {
    try {
      return await operation();
    } catch (err) {
      if (attempt >= maxRetries || !isTransientDbConnectionError(err)) {
        throw err;
      }
      const delay = baseDelayMs * Math.pow(2, attempt);
      attempt += 1;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}
