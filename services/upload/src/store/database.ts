import pg from 'pg';
const { types, Pool } = pg;
import { Kysely, PostgresDialect } from 'kysely';
import type { DB } from './types.js';

// Parse PostgreSQL int8 (OID 20) as JavaScript Number
types.setTypeParser(20, (val: string) => Number(val));

export const UPLOAD_DB = 'UPLOAD_DATABASE';
export const UPLOAD_POOL = 'UPLOAD_PG_POOL';
export type UploadDatabase = Kysely<DB>;

export interface DatabaseConfig {
  connectionString?: string | undefined;
  maxConnections?: number | undefined;
}

export function createUploadDatabase(config?: DatabaseConfig): {
  db: UploadDatabase;
  pool: pg.Pool;
} {
  const connectionString =
    config?.connectionString ||
    process.env['UPLOAD_DB_URL'] ||
    'postgres://upload:10273@localhost:5434/upload_db';

  const pool = new Pool({
    connectionString,
    max: config?.maxConnections ?? 10,
  });

  const dialect = new PostgresDialect({ pool });
  const db = new Kysely<DB>({ dialect });

  return { db, pool };
}
