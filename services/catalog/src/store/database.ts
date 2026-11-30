import pg from 'pg';
const { types, Pool } = pg;
import { Kysely, PostgresDialect } from 'kysely';
import type { DB } from './types.js';

// Parse PostgreSQL int8 (OID 20) as JavaScript Number
types.setTypeParser(20, (val: string) => Number(val));

export const CATALOG_DB = 'CATALOG_DATABASE';
export const CATALOG_POOL = 'CATALOG_PG_POOL';
export type CatalogDatabase = Kysely<DB>;

export interface DatabaseConfig {
  connectionString?: string | undefined;
  maxConnections?: number | undefined;
}

export function createCatalogDatabase(config?: DatabaseConfig): {
  db: CatalogDatabase;
  pool: pg.Pool;
} {
  const connectionString =
    config?.connectionString ||
    process.env['CATALOG_DB_URL'] ||
    'postgres://catalog:10273@localhost:5433/catalog_db';

  const pool = new Pool({
    connectionString,
    max: config?.maxConnections ?? 10,
  });

  const dialect = new PostgresDialect({ pool });
  const db = new Kysely<DB>({ dialect });

  return { db, pool };
}
