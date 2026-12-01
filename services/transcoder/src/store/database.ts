import pg from 'pg';
const { types, Pool } = pg;
import { Kysely, PostgresDialect } from 'kysely';
import type { DB } from './types.js';

// Parse PostgreSQL int8 (OID 20) as JavaScript Number
types.setTypeParser(20, (val: string) => Number(val));

export const TRANSCODER_DB = 'TRANSCODER_DATABASE';
export const TRANSCODER_POOL = 'TRANSCODER_PG_POOL';
export type TranscoderDatabase = Kysely<DB>;

export interface DatabaseConfig {
  connectionString?: string | undefined;
  maxConnections?: number | undefined;
}

export function createTranscoderDatabase(config?: DatabaseConfig): {
  db: TranscoderDatabase;
  pool: pg.Pool;
} {
  const connectionString =
    config?.connectionString ||
    process.env['TRANSCODER_DB_URL'] ||
    'postgres://transcoder:10273@localhost:5439/transcoder_db';

  const pool = new Pool({
    connectionString,
    max: config?.maxConnections ?? 10,
  });

  const dialect = new PostgresDialect({ pool });
  const db = new Kysely<DB>({ dialect });

  return { db, pool };
}
