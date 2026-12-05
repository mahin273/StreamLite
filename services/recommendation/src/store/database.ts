import pg from 'pg';
const { types, Pool } = pg;
import { Kysely, PostgresDialect } from 'kysely';
import type { DB } from './types.js';

// Parse PostgreSQL int8 (OID 20) as JavaScript Number
types.setTypeParser(20, (val: string) => Number(val));

export const RECO_DB = 'RECO_DATABASE';
export const RECO_POOL = 'RECO_PG_POOL';
export type RecoDatabase = Kysely<DB>;

export interface DatabaseConfig {
  connectionString?: string | undefined;
  maxConnections?: number | undefined;
}

export function createRecoDatabase(config?: DatabaseConfig): {
  db: RecoDatabase;
  pool: pg.Pool;
} {
  const connectionString =
    config?.connectionString ||
    process.env['RECO_DB_URL'] ||
    'postgres://reco:10273@localhost:5437/reco_db';

  const pool = new Pool({
    connectionString,
    max: config?.maxConnections ?? 10,
  });

  const dialect = new PostgresDialect({ pool });
  const db = new Kysely<DB>({ dialect });

  return { db, pool };
}
