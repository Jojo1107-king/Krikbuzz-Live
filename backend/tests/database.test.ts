import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import type { PoolClient, QueryResult } from "pg";
import { requireDatabaseUrl } from "../src/config/env.js";
import { buildPoolConfig, checkDatabaseHealth } from "../src/database/pool.js";
import { runMigrations } from "../src/database/migrate.js";

test("DATABASE_URL is loaded securely from the backend environment", () => {
  const databaseUrl = requireDatabaseUrl();
  assert.equal(databaseUrl, process.env.DATABASE_URL);
  assert.ok(databaseUrl.length > 0);
});

test("buildPoolConfig uses pg connection settings without exposing credentials", () => {
  const databaseUrl = "postgresql://postgres:example@localhost:5432/krikbuzz_live";
  const config = buildPoolConfig(databaseUrl);

  assert.equal(config.connectionString, databaseUrl);
  assert.equal(config.max, 20);
  assert.equal(config.connectionTimeoutMillis, 5_000);
});

test("hosted PostgreSQL pool uses a bounded production pool size", () => {
  const previousNodeEnv = process.env.NODE_ENV;
  const previousPoolMax = process.env.DATABASE_POOL_MAX;
  process.env.NODE_ENV = "production";
  process.env.DATABASE_POOL_MAX = "5";
  try {
    const config = buildPoolConfig(
      "postgresql://neon_user:example@host-pooler.neon.tech/krikbuzz_live?sslmode=require",
    );
    assert.equal(config.max, 5);
    assert.equal(config.connectionTimeoutMillis, 5_000);
  } finally {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
    if (previousPoolMax === undefined) delete process.env.DATABASE_POOL_MAX;
    else process.env.DATABASE_POOL_MAX = previousPoolMax;
  }
});

test("database health returns an availability result", async () => {
  const healthy = await checkDatabaseHealth({
    query: async () => ({ rows: [{ "?column?": 1 }] }) as QueryResult,
  });
  assert.equal(healthy.ok, true);

  const unhealthy = await checkDatabaseHealth({
    query: async () => {
      throw new Error("connection refused");
    },
  });
  assert.equal(unhealthy.ok, false);
  assert.equal(unhealthy.error, "database_unavailable");
});

test("initial users migration creates constraints and indexes", async () => {
  const sql = await readFile("migrations/001_create_users.sql", "utf8");

  assert.match(sql, /id UUID PRIMARY KEY/);
  assert.match(sql, /email VARCHAR\(320\) NOT NULL/);
  assert.match(sql, /password_hash TEXT NOT NULL/);
  assert.match(sql, /DEFAULT 'fan'/);
  assert.match(sql, /users_email_unique/);
  assert.match(sql, /users_role_valid/);
  assert.match(sql, /users_email_lower_uidx/);
});

test("predictions migration enforces one prediction per user and a consistent scored state", async () => {
  const sql = await readFile("migrations/004_create_predictions.sql", "utf8");

  assert.match(sql, /predictions_over_unique UNIQUE \(user_id, match_id, innings, over_number\)/);
  assert.match(sql, /predictions_bucket_valid/);
  assert.match(sql, /predictions_scoring_state_valid/);
  assert.match(sql, /leaderboard_scores/);
  assert.match(sql, /leaderboard_match_rank_idx/);
});

test("chat migration restricts stored messages to moderated match and user records", async () => {
  const sql = await readFile("migrations/005_create_chat_messages.sql", "utf8");

  assert.match(sql, /REFERENCES matches\(id\) ON DELETE CASCADE/);
  assert.match(sql, /REFERENCES users\(id\) ON DELETE CASCADE/);
  assert.match(sql, /chat_messages_text_valid/);
  assert.match(sql, /chat_messages_moderation_status_valid/);
  assert.match(sql, /chat_messages_match_time_idx/);
  assert.match(sql, /chat_messages_user_time_idx/);
});

test("migration runner records and applies SQL migrations once", async () => {
  const statements: string[] = [];
  let selectedRows: Array<{ name: string }> = [];

  const client = {
    release() {},
    async query(text: string, values?: unknown[]) {
      statements.push(text.trim());

      if (text.includes("SELECT name FROM schema_migrations")) {
        return { rows: selectedRows };
      }

      if (text.includes("INSERT INTO schema_migrations")) {
        const name = values?.[0];
        if (typeof name === "string") {
          selectedRows = [...selectedRows, { name }];
        }
      }

      return { rows: [] };
    },
  } as unknown as PoolClient;

  const database = {
    async connect() {
      return client;
    },
  };

  const first = await runMigrations(database);
  assert.deepEqual(first.applied, [
    "001_create_users.sql",
    "002_create_cricket_tables.sql",
    "003_track_batting_ends.sql",
    "004_create_predictions.sql",
    "005_create_chat_messages.sql",
    "006_create_chat_rate_limit_events.sql",
    "007_create_ball_commentaries.sql",
  ]);

  const second = await runMigrations(database);
  assert.deepEqual(second.applied, []);
  assert.deepEqual(second.alreadyApplied, [
    "001_create_users.sql",
    "002_create_cricket_tables.sql",
    "003_track_batting_ends.sql",
    "004_create_predictions.sql",
    "005_create_chat_messages.sql",
    "006_create_chat_rate_limit_events.sql",
    "007_create_ball_commentaries.sql",
  ]);

  assert.ok(
    statements.some((statement) => statement.startsWith("CREATE TABLE IF NOT EXISTS users")),
  );
  assert.ok(
    statements.some((statement) => statement.startsWith("CREATE TABLE IF NOT EXISTS matches")),
  );
  assert.ok(statements.some((statement) => statement.includes("INSERT INTO schema_migrations")));
});

test("chat rate-limit migration uses persistent per-user events", async () => {
  const sql = await readFile("migrations/006_create_chat_rate_limit_events.sql", "utf8");

  assert.match(sql, /user_id UUID NOT NULL REFERENCES users\(id\)/);
  assert.match(sql, /attempted_at TIMESTAMPTZ NOT NULL/);
  assert.match(sql, /chat_rate_limit_events_user_time_idx/);
});

test("ball commentary migration guarantees one persistent retryable record per delivery", async () => {
  const sql = await readFile("migrations/007_create_ball_commentaries.sql", "utf8");

  assert.match(sql, /REFERENCES balls\(match_id, seq\) ON DELETE CASCADE/);
  assert.match(sql, /ball_commentaries_ball_unique UNIQUE \(match_id, ball_seq\)/);
  assert.match(sql, /context JSONB NOT NULL/);
  assert.match(sql, /status = 'pending'/);
  assert.match(sql, /status = 'processing'/);
  assert.match(sql, /status = 'generated'/);
  assert.match(sql, /status = 'failed'/);
  assert.match(sql, /ball_commentaries_retry_idx/);
});
