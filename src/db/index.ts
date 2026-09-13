import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "@/db/schema";

export type Database = ReturnType<typeof drizzle<typeof schema>>;

const globalForDb = globalThis as typeof globalThis & {
  __arenaNextJsPostgresqlPool?: Pool;
  __arenaNextJsPostgresqlDb?: Database;
};

/**
 * Returns the shared connection pool.
 *
 * IMPORTANT: This is lazy — it must only be called from request handlers,
 * never at module load. This lets the Next.js build succeed even when
 * DATABASE_URL is not present in the build environment (e.g. Netlify).
 */
export function getPool(): Pool {
  if (globalForDb.__arenaNextJsPostgresqlPool) {
    return globalForDb.__arenaNextJsPostgresqlPool;
  }

  const databaseUrl = process.env.DATABASE_URL;

  if (!databaseUrl) {
    throw new Error(
      "DATABASE_URL is required. Set it in the deployment environment (e.g. Netlify → Site configuration → Environment variables).",
    );
  }

  globalForDb.__arenaNextJsPostgresqlPool = new Pool({ connectionString: databaseUrl });
  return globalForDb.__arenaNextJsPostgresqlPool;
}

/**
 * Returns a drizzle instance bound to the shared pool.
 * Must be called from within a request handler or server action — never at
 * module scope — so the build does not attempt to connect.
 */
export function getDb(): Database {
  if (!globalForDb.__arenaNextJsPostgresqlDb) {
    globalForDb.__arenaNextJsPostgresqlDb = drizzle(getPool(), { schema });
  }
  return globalForDb.__arenaNextJsPostgresqlDb;
}

/** True when a database is actually configured (DATABASE_URL present). */
export function isDbConfigured(): boolean {
  return Boolean(process.env.DATABASE_URL);
}

/**
 * Like `getDb()`, but returns `null` instead of throwing when the database is
 * not configured. Used by API routes that must degrade gracefully — running
 * locally without Postgres should yield a neutral payload, not a 500 that
 * floods the browser console on every poll.
 */
export function tryGetDb(): Database | null {
  if (!isDbConfigured()) return null;
  try {
    return getDb();
  } catch {
    return null;
  }
}