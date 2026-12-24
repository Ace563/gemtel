import { defineConfig } from 'drizzle-kit';
import * as dotenv from 'dotenv';
import { resolveSqlConnectionConfig } from './config.ts';

dotenv.config();

const cfg = resolveSqlConnectionConfig({
  preferAdmin: true,
  requireComplete: true,
});

const dbCredentials =
  cfg.source === 'database_url' && cfg.connectionString
    ? {
        url: cfg.connectionString,
        ssl: cfg.ssl,
      }
    : {
        host: cfg.host!,
        port: cfg.port,
        user: cfg.user!,
        password: cfg.password!,
        database: cfg.database!,
        ssl: cfg.ssl,
      };

export default defineConfig({
  schema: './src/db/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  schemaFilter: ['public'],
  dbCredentials,
  verbose: true,
});
