import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { PoolClient } from "pg";
import { closeDatabasePool, pool } from "./pool.js";

export interface MigrationDatabase {
  connect(): Promise<PoolClient>;
  query?(text: string, values?: unknown[]): Promise<unknown>;
}

export interface MigrationSummary {
  applied: string[];
  alreadyApplied: string[];
}

export async function runMigrations(database: MigrationDatabase = pool): Promise<MigrationSummary> {
  const client = await database.connect();
  const applied: string[] = [];
  const alreadyApplied: string[] = [];

  try {
    await client.query("BEGIN");
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);

    const result = await client.query<{ name: string }>("SELECT name FROM schema_migrations");
    const completed = new Set(result.rows.map((row) => row.name));
    await client.query("COMMIT");

    const migrationDirectory = resolve(process.cwd(), "migrations");
    const names = (await readdir(migrationDirectory))
      .filter((name) => name.endsWith(".sql"))
      .sort((left, right) => left.localeCompare(right));

    for (const name of names) {
      if (completed.has(name)) {
        alreadyApplied.push(name);
        continue;
      }

      const migration = await readFile(resolve(migrationDirectory, name), "utf8");
      await client.query("BEGIN");
      await client.query(migration);
      await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [name]);
      await client.query("COMMIT");
      applied.push(name);
    }
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  return { applied, alreadyApplied };
}

if (process.argv[1]?.endsWith("migrate.ts") || process.argv[1]?.endsWith("migrate.js")) {
  runMigrations()
    .then((summary) => {
      console.log(
        JSON.stringify({
          applied: summary.applied,
          alreadyApplied: summary.alreadyApplied,
        }),
      );
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : "Migration failed";
      console.error(JSON.stringify({ error: message }));
      process.exitCode = 1;
    })
    .finally(async () => {
      await closeDatabasePool();
    });
}
