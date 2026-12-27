import { Pool, type PoolConfig, type QueryResult, type QueryResultRow } from "pg";
import { requireDatabaseUrl } from "../config/env.js";

export function buildPoolConfig(databaseUrl: string): PoolConfig {
  const productionMax = Number.parseInt(process.env.DATABASE_POOL_MAX ?? "5", 10);
  const max =
    process.env.NODE_ENV === "production" && Number.isInteger(productionMax) && productionMax > 0
      ? productionMax
      : 20;
  return {
    connectionString: databaseUrl,
    max,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  };
}

export const pool = new Pool(buildPoolConfig(requireDatabaseUrl()));

export interface DatabaseHealth {
  ok: boolean;
  latencyMs: number;
  error?: "database_unavailable";
}

export async function checkDatabaseHealth(
  database: Pick<Pool, "query"> = pool,
): Promise<DatabaseHealth> {
  const startedAt = process.hrtime.bigint();

  try {
    await database.query("SELECT 1");
    const latencyMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000;
    return { ok: true, latencyMs: Math.round(latencyMs * 100) / 100 };
  } catch {
    const latencyMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000;
    return {
      ok: false,
      latencyMs: Math.round(latencyMs * 100) / 100,
      error: "database_unavailable",
    };
  }
}

export async function closeDatabasePool(): Promise<void> {
  await pool.end();
}

export async function query<T extends QueryResultRow = QueryResultRow>(
  text: string,
  values?: unknown[],
): Promise<QueryResult<T>> {
  return pool.query<T>(text, values);
}
