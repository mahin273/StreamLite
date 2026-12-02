import pg from 'pg';
const { types, Pool } = pg;
import { Kysely, PostgresDialect } from 'kysely';
import type { DB } from './types.js';

// Parse PostgreSQL int8 (OID 20) as JavaScript Number
types.setTypeParser(20, (val: string) => Number(val));

export const WATCH_DB = 'WATCH_DATABASE';
export const WATCH_POOL = 'WATCH_PG_POOL';
export type WatchDatabase = Kysely<DB>;

export interface DatabaseConfig {
  connectionString?: string | undefined;
  maxConnections?: number | undefined;
}

export function createWatchDatabase(config?: DatabaseConfig): {
  db: WatchDatabase;
  pool: pg.Pool;
} {
  const connectionString =
    config?.connectionString ||
    process.env['WATCH_DB_URL'] ||
    'postgres://watch:10273@localhost:5436/watch_db';

  const pool = new Pool({
    connectionString,
    max: config?.maxConnections ?? 10,
  });

  const dialect = new PostgresDialect({ pool });
  const db = new Kysely<DB>({ dialect });

  return { db, pool };
}
