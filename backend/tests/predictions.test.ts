import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import type { AddressInfo } from "node:net";
import { pool } from "../src/database/pool.js";
import { ensureActiveInnings, persistDelivery } from "../src/database/matches.js";
import { createApp } from "../src/server.js";
import { signAuthToken } from "../src/services/auth.js";
import {
  bucketForRuns,
  pointsForPrediction,
  scoreCompletedOver,
  submitPrediction,
} from "../src/services/predictions.js";
import type { Delivery } from "../src/services/scoring.js";

function delivery(
  batterRuns: number,
  options: {
    type?: Delivery["deliveryType"];
    wicket?: boolean;
    legal?: boolean;
    wides?: number;
    noBalls?: number;
  } = {},
): Delivery {
  const extras = {
    wides: options.wides ?? 0,
    noBalls: options.noBalls ?? 0,
    byes: 0,
    legByes: 0,
    penalty: 0,
  };
  return {
    seq: 0,
    inningsNumber: 1,
    overNumber: 1,
    ballNumber: 1,
    batter: "Test Batter",
    bowler: "Test Bowler",
    batterRuns,
    extras,
    totalRuns: batterRuns + extras.wides + extras.noBalls,
    wicket: options.wicket ?? false,
    wicketType: options.wicket ? "bowled" : null,
    playerOut: options.wicket ? "Test Batter" : null,
    deliveryType: options.type ?? "single",
    legalDelivery: options.legal ?? true,
  };
}

test("prediction buckets award correct, adjacent, and incorrect scores", () => {
  assert.equal(bucketForRuns(0), "0-5");
  assert.equal(bucketForRuns(5), "0-5");
  assert.equal(bucketForRuns(6), "6-10");
  assert.equal(bucketForRuns(10), "6-10");
  assert.equal(bucketForRuns(11), "11+");
  assert.equal(pointsForPrediction("6-10", "6-10"), 10);
  assert.equal(pointsForPrediction("0-5", "6-10"), 3);
  assert.equal(pointsForPrediction("11+", "0-5"), 0);
});

test("prediction API authenticates, locks deliveries, scores persisted overs and ranks users", async (context) => {
  const matchId = `phase6-${randomUUID()}`;
  const names = ["Alice", "Bob", "Carol", "Dave", "Eve"];
  const users = names.map((name) => ({
    id: randomUUID(),
    name,
    email: `${name.toLowerCase()}-${randomUUID()}@example.com`,
    role: "fan" as const,
  }));
  context.after(async () => {
    await pool.query("DELETE FROM matches WHERE id = $1", [matchId]);
    await pool.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [
      users.map((user) => user.id),
    ]);
  });

  await pool.query(
    `INSERT INTO matches (id, home_team, away_team, overs_per_innings)
     VALUES ($1, 'Prediction A', 'Prediction B', 2)`,
    [matchId],
  );
  for (const user of users) {
    await pool.query(
      `INSERT INTO users (id, name, email, password_hash, role)
       VALUES ($1, $2, $3, 'test-hash', 'fan')`,
      [user.id, user.name, user.email],
    );
  }
  await ensureActiveInnings(pool, matchId);

  const app = createApp(pool);
  const server = app.listen(0);
  context.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}/api/matches/${matchId}`;
  const tokenFor = (index: number) => signAuthToken({ ...users[index]!, role: "fan" });
  const submit = (index: number, body: unknown) =>
    fetch(`${baseUrl}/predictions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${tokenFor(index)}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });

  const unauthorized = await fetch(`${baseUrl}/predictions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ innings: 1, over: 1, bucket: "6-10" }),
  });
  assert.equal(unauthorized.status, 401);
  assert.equal((await submit(0, { innings: 1, bucket: "6-10" })).status, 400);

  for (const [index, bucket] of [
    [0, "6-10"],
    [1, "0-5"],
    [2, "11+"],
  ] as const) {
    assert.equal((await submit(index, { innings: 1, over: 1, bucket })).status, 201);
  }
  assert.equal((await submit(0, { innings: 1, over: 1, bucket: "6-10" })).status, 409);
  const submittedCounts = await pool.query<{ total_predictions: number }>(
    `SELECT total_predictions FROM leaderboard_scores WHERE match_id = $1`,
    [matchId],
  );
  assert.equal(submittedCounts.rows.length, 3);
  assert.ok(submittedCounts.rows.every((row) => Number(row.total_predictions) === 1));
  const scoreLinks = await pool.query<{ user_id: string; score_user_id: string | null }>(
    `SELECT p.user_id, s.user_id AS score_user_id
     FROM predictions p LEFT JOIN leaderboard_scores s
       ON s.match_id = p.match_id AND s.user_id = p.user_id
     WHERE p.match_id = $1`,
    [matchId],
  );
  assert.ok(scoreLinks.rows.every((row) => row.user_id === row.score_user_id));

  await persistDelivery(pool, matchId, delivery(0, { type: "wide", legal: false, wides: 1 }));
  assert.equal(
    (await submit(4, { innings: 1, over: 1, bucket: "0-5" })).status,
    409,
    "a wide must lock the over",
  );
  await persistDelivery(pool, matchId, delivery(0, { type: "no_ball", legal: false, noBalls: 1 }));
  for (let index = 0; index < 6; index += 1) {
    await persistDelivery(pool, matchId, delivery(1));
  }

  const firstOver = await pool.query<{
    status: string;
    actual_bucket: string;
    points_awarded: number;
  }>(
    `SELECT status, actual_bucket, points_awarded
     FROM predictions WHERE match_id = $1 AND innings = 1 AND over_number = 1
     ORDER BY user_id`,
    [matchId],
  );
  assert.equal(firstOver.rows.length, 3);
  assert.ok(firstOver.rows.every((row) => row.status === "scored"));
  assert.ok(firstOver.rows.every((row) => row.actual_bucket === "6-10"));
  assert.deepEqual(
    firstOver.rows.map((row) => Number(row.points_awarded)).sort((a, b) => a - b),
    [3, 3, 10],
  );
  const scoringClient = await pool.connect();
  try {
    await scoringClient.query("BEGIN");
    assert.equal(await scoreCompletedOver(scoringClient, matchId, 1, 1, 8), 0);
    await scoringClient.query("COMMIT");
  } catch (error) {
    await scoringClient.query("ROLLBACK");
    throw error;
  } finally {
    scoringClient.release();
  }

  const secondOverSubmissions = await Promise.all([
    submit(0, { innings: 1, over: 2, bucket: "0-5" }),
    submit(1, { innings: 1, over: 2, bucket: "6-10" }),
    submit(2, { innings: 1, over: 2, bucket: "11+" }),
    submit(3, { innings: 1, over: 2, bucket: "11+" }),
    submit(3, { innings: 1, over: 2, bucket: "0-5" }),
  ]);
  assert.deepEqual(
    secondOverSubmissions.map((response) => response.status).sort((a, b) => a - b),
    [201, 201, 201, 201, 409],
  );
  for (let index = 0; index < 6; index += 1) {
    await persistDelivery(pool, matchId, delivery(2, { type: "double" }));
  }

  const leaderboardResponse = await fetch(`${baseUrl}/leaderboard`);
  assert.equal(leaderboardResponse.status, 200);
  const leaderboardBody = (await leaderboardResponse.json()) as {
    leaderboard: Array<{
      rank: number;
      userId: string;
      totalPoints: number;
      correctPredictions: number;
      totalPredictions: number;
      accuracyPercentage: number;
    }>;
  };
  const byId = new Map(leaderboardBody.leaderboard.map((entry) => [entry.userId, entry]));
  assert.equal(byId.get(users[0]!.id)?.totalPoints, 10);
  assert.equal(byId.get(users[0]!.id)?.correctPredictions, 1);
  assert.equal(byId.get(users[1]!.id)?.totalPoints, 6);
  assert.equal(byId.get(users[2]!.id)?.totalPoints, 13);
  assert.equal(byId.get(users[2]!.id)?.accuracyPercentage, 50);
  assert.equal(leaderboardBody.leaderboard[0]?.userId, users[2]!.id);
  assert.equal(leaderboardBody.leaderboard[0]?.rank, 1);

  const over2Count = await pool.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM predictions
     WHERE match_id = $1 AND innings = 1 AND over_number = 2 AND status = 'scored'`,
    [matchId],
  );
  assert.equal(Number(over2Count.rows[0]?.count), 4);
});

test("early innings completion scores the current over and creates the next innings", async (context) => {
  const matchId = `phase6-innings-${randomUUID()}`;
  const user = {
    id: randomUUID(),
    name: "Early End",
    email: `early-${randomUUID()}@example.com`,
  };
  context.after(async () => {
    await pool.query("DELETE FROM matches WHERE id = $1", [matchId]);
    await pool.query("DELETE FROM users WHERE id = $1", [user.id]);
  });

  await pool.query(
    `INSERT INTO matches (id, home_team, away_team, overs_per_innings)
     VALUES ($1, 'Early A', 'Early B', 20)`,
    [matchId],
  );
  await pool.query(
    `INSERT INTO users (id, name, email, password_hash, role)
     VALUES ($1, $2, $3, 'test-hash', 'fan')`,
    [user.id, user.name, user.email],
  );
  await ensureActiveInnings(pool, matchId);
  for (let index = 0; index < 6; index += 1) {
    await persistDelivery(pool, matchId, delivery(0, { type: "wicket", wicket: true }));
  }

  const prediction = await submitPrediction(pool, user.id, matchId, {
    innings: 1,
    over: 2,
    bucket: "11+",
  });
  assert.equal(prediction.status, "pending");
  for (let index = 0; index < 4; index += 1) {
    await persistDelivery(pool, matchId, delivery(0, { type: "wicket", wicket: true }));
  }

  const scored = await pool.query<{
    status: string;
    actual_bucket: string;
  }>(
    `SELECT status, actual_bucket FROM predictions
     WHERE match_id = $1 AND innings = 1 AND over_number = 2`,
    [matchId],
  );
  assert.deepEqual(scored.rows, [{ status: "scored", actual_bucket: "0-5" }]);
  const innings = await pool.query<{ innings_number: number }>(
    `SELECT innings_number FROM innings WHERE match_id = $1 ORDER BY innings_number`,
    [matchId],
  );
  assert.deepEqual(
    innings.rows.map((row) => Number(row.innings_number)),
    [1, 2],
  );
});

after(async () => {
  await pool.end();
});
