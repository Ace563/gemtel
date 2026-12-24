import type { PoolConfig } from 'pg';

export interface ResolvedSqlConnectionConfig {
  connectionString?: string;
  host?: string;
  port?: number;
  user?: string;
  password?: string;
  database?: string;
  ssl: boolean | { rejectUnauthorized: boolean };
  source: 'database_url' | 'discrete_vars';
}

function parseSslSetting(raw: string | undefined): boolean | { rejectUnauthorized: boolean } {
  if (!raw) return false;
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1' || normalized === 'require') {
    return { rejectUnauthorized: true };
  }
  if (normalized === 'no-verify') {
    return { rejectUnauthorized: false };
  }
  return false;
}

function parsePort(raw: string | undefined): number {
  const num = Number(raw);
  return Number.isInteger(num) && num > 0 && num <= 65535 ? num : 5432;
}

/**
 * Shared PostgreSQL connection resolver used by both the runtime server pool
 * and Drizzle Kit migrations.
 *
 * - Supports either DATABASE_URL or discrete SQL_HOST/SQL_PORT/SQL_USER/SQL_PASSWORD/SQL_DB_NAME.
 * - Optional SSL is controlled via SQL_SSL (defaults to false for local/managed proxy compatibility).
 * - For migrations (`preferAdmin: true`), SQL_ADMIN_USER/SQL_ADMIN_PASSWORD take priority when set.
 */
export function resolveSqlConnectionConfig(options?: {
  preferAdmin?: boolean;
  requireComplete?: boolean;
}): ResolvedSqlConnectionConfig {
  const preferAdmin = Boolean(options?.preferAdmin);
  const ssl = parseSslSetting(process.env.SQL_SSL);

  const adminUser = process.env.SQL_ADMIN_USER?.trim();
  const adminPassword = process.env.SQL_ADMIN_PASSWORD;
  const discreteHost = process.env.SQL_HOST?.trim();
  const discreteDb = process.env.SQL_DB_NAME?.trim();
  const discreteUser = process.env.SQL_USER?.trim();
  const discretePassword = process.env.SQL_PASSWORD;
  const port = parsePort(process.env.SQL_PORT);

  // If preferAdmin is requested and admin credentials + host/db exist, prioritize them
  // (keeps full compatibility with Cloud SQL automated schema updates).
  if (preferAdmin && discreteHost && discreteDb && adminUser && adminPassword) {
    return {
      host: discreteHost,
      port,
      user: adminUser,
      password: adminPassword,
      database: discreteDb,
      ssl,
      source: 'discrete_vars',
    };
  }

  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (databaseUrl) {
    return {
      connectionString: databaseUrl,
      ssl,
      source: 'database_url',
    };
  }

  const resolvedUser = preferAdmin ? adminUser || discreteUser : discreteUser;
  const resolvedPassword = preferAdmin ? adminPassword || discretePassword : discretePassword;

  if (options?.requireComplete) {
    if (!discreteHost) {
      throw new Error('SQL_HOST or DATABASE_URL must be set in environment variables.');
    }
    if (!discreteDb) {
      throw new Error('SQL_DB_NAME or DATABASE_URL must be set in environment variables.');
    }
    if (!resolvedUser) {
      throw new Error(
        preferAdmin
          ? 'SQL_ADMIN_USER (or SQL_USER / DATABASE_URL) must be set in environment variables.'
          : 'SQL_USER or DATABASE_URL must be set in environment variables.'
      );
    }
    if (!resolvedPassword) {
      throw new Error(
        preferAdmin
          ? 'SQL_ADMIN_PASSWORD (or SQL_PASSWORD / DATABASE_URL) must be set in environment variables.'
          : 'SQL_PASSWORD or DATABASE_URL must be set in environment variables.'
      );
    }
  }

  return {
    host: discreteHost,
    port,
    user: resolvedUser,
    password: resolvedPassword,
    database: discreteDb,
    ssl,
    source: 'discrete_vars',
  };
}

export function buildPgPoolConfig(): PoolConfig {
  const cfg = resolveSqlConnectionConfig({ preferAdmin: false, requireComplete: false });
  const base: PoolConfig = {
    max: 10,
    idleTimeoutMillis: 8_000,
    connectionTimeoutMillis: 15_000,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
    ssl: cfg.ssl,
  };

  if (cfg.source === 'database_url' && cfg.connectionString) {
    return {
      ...base,
      connectionString: cfg.connectionString,
    };
  }

  return {
    ...base,
    host: cfg.host,
    port: cfg.port,
    user: cfg.user,
    password: cfg.password,
    database: cfg.database,
  };
}
