import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import type { Delivery, DeliveryType, WicketType } from "../src/services/scoring.js";
import {
  applyDelivery,
  advanceBattingOrder,
  emptyInningsTotals,
  oversFromLegalBalls,
  runRate,
} from "../src/services/scoring.js";
import { pool } from "../src/database/pool.js";
import { createApp } from "../src/server.js";
import {
  ensureActiveInnings,
  getBalls,
  getMatch,
  persistDelivery,
} from "../src/database/matches.js";
import {
  createSeededRandom,
  DemoSimulator,
  generateDelivery,
  startDemoSimulator,
} from "../src/simulator/demo-simulator.js";

function ball(
  seq: number,
  deliveryType: DeliveryType,
  batterRuns: number,
  options: {
    extras?: Partial<Delivery["extras"]>;
    wicketType?: WicketType;
    legal?: boolean;
  } = {},
): Delivery {
  const extras = {
    wides: 0,
    noBalls: 0,
    byes: 0,
    legByes: 0,
    penalty: 0,
    ...options.extras,
  };
  const totalExtra = Object.values(extras).reduce((sum, value) => sum + value, 0);
  return {
    seq,
    inningsNumber: 1,
    overNumber: 1,
    ballNumber: 1,
    batter: "Batter One",
    bowler: "Bowler One",
    batterRuns,
    extras,
    totalRuns: batterRuns + totalExtra,
    wicket: options.wicketType !== undefined,
    wicketType: options.wicketType ?? null,
    playerOut: options.wicketType === undefined ? null : "Batter One",
    deliveryType,
    legalDelivery: options.legal ?? !["wide", "no_ball"].includes(deliveryType),
  };
}

test("scores runs, fours, sixes, batter and bowler statistics", () => {
  const totals = emptyInningsTotals();
  applyDelivery(totals, ball(1, "single", 1));
  applyDelivery(totals, ball(2, "double", 2));
  applyDelivery(totals, ball(3, "four", 4));
  applyDelivery(totals, ball(4, "six", 6));

  assert.equal(totals.runs, 13);
  assert.equal(totals.legalBalls, 4);
  assert.equal(totals.batters["Batter One"]?.runs, 13);
  assert.equal(totals.batters["Batter One"]?.balls, 4);
  assert.equal(totals.batters["Batter One"]?.fours, 1);
  assert.equal(totals.batters["Batter One"]?.sixes, 1);
  assert.equal(totals.bowlers["Bowler One"]?.runsConceded, 13);
});

test("wickets update innings, dismissal and bowler wicket counts", () => {
  const totals = emptyInningsTotals();
  applyDelivery(totals, ball(1, "wicket", 0, { wicketType: "bowled" }));

  assert.equal(totals.wickets, 1);
  assert.equal(totals.batters["Batter One"]?.dismissed, true);
  assert.equal(totals.bowlers["Bowler One"]?.wickets, 1);

  const runOutTotals = emptyInningsTotals();
  applyDelivery(runOutTotals, ball(1, "wicket", 0, { wicketType: "run_out" }));
  assert.equal(runOutTotals.bowlers["Bowler One"]?.wickets, 0);
});

test("strike rotates on odd runs, over end, and wicket replacement", () => {
  const order = { strikerIndex: 0, nonStrikerIndex: 1 };
  assert.deepEqual(advanceBattingOrder(order, ball(1, "single", 1), 0, 0), {
    strikerIndex: 1,
    nonStrikerIndex: 0,
  });
  assert.deepEqual(advanceBattingOrder(order, { ...ball(6, "single", 1), ballNumber: 6 }, 5, 0), {
    strikerIndex: 0,
    nonStrikerIndex: 1,
  });
  assert.deepEqual(
    advanceBattingOrder(order, ball(1, "wicket", 0, { wicketType: "bowled" }), 0, 1),
    { strikerIndex: 2, nonStrikerIndex: 1 },
  );
});

test("wides and no-balls add extras without advancing legal deliveries", () => {
  const totals = emptyInningsTotals();
  applyDelivery(totals, ball(1, "wide", 0, { extras: { wides: 2 }, legal: false }));
  applyDelivery(totals, ball(2, "no_ball", 4, { extras: { noBalls: 1 }, legal: false }));

  assert.equal(totals.runs, 7);
  assert.equal(totals.legalBalls, 0);
  assert.equal(totals.extras.wides, 2);
  assert.equal(totals.extras.noBalls, 1);
  assert.equal(totals.batters["Batter One"]?.balls, 1);
  assert.equal(totals.bowlers["Bowler One"]?.balls, 0);
  assert.equal(totals.bowlers["Bowler One"]?.runsConceded, 7);
});

test("invalid wide/no-ball legality and run totals are rejected", () => {
  assert.throws(() => applyDelivery(emptyInningsTotals(), ball(1, "wide", 0)));
  assert.throws(() =>
    applyDelivery(emptyInningsTotals(), ball(1, "single", 1, { extras: { wides: 1 } })),
  );
  assert.throws(() =>
    applyDelivery(emptyInningsTotals(), { ...ball(1, "single", 1), totalRuns: 2 }),
  );
});

test("legal-ball formatting, over transition, and run rate are accurate", () => {
  assert.equal(oversFromLegalBalls(0), "0.0");
  assert.equal(oversFromLegalBalls(5), "0.5");
  assert.equal(oversFromLegalBalls(6), "1.0");
  assert.equal(runRate(12, 6), 12);

  const totals = emptyInningsTotals();
  for (let seq = 1; seq <= 6; seq += 1) {
    applyDelivery(totals, ball(seq, "single", 1));
  }
  assert.equal(totals.legalBalls, 6);
  assert.equal(oversFromLegalBalls(totals.legalBalls), "1.0");
});

test("simulator outcomes are deterministic and cover legal/illegal cricket events", () => {
  const firstRandom = createSeededRandom(1234);
  const secondRandom = createSeededRandom(1234);
  const firstOutcomes = Array.from({ length: 300 }, () => generateDelivery(firstRandom));
  const secondOutcomes = Array.from({ length: 300 }, () => generateDelivery(secondRandom));

  assert.deepEqual(firstOutcomes, secondOutcomes);
  for (const type of ["dot", "single", "double", "four", "six", "wide", "no_ball", "wicket"]) {
    assert.ok(
      firstOutcomes.some((outcome) => outcome.deliveryType === type),
      `missing ${type}`,
    );
  }
  for (const outcome of firstOutcomes) {
    assert.equal(outcome.legalDelivery, !["wide", "no_ball"].includes(outcome.deliveryType));
  }
});

test("simulator schedules one delivery interval, prevents overlap, and can stop", async () => {
  let scheduledDelay = 0;
  let callback: (() => void) | undefined;
  let clearCount = 0;
  const clock = {
    setInterval(handler: () => void, delayMs: number) {
      callback = handler;
      scheduledDelay = delayMs;
      return 1 as ReturnType<typeof globalThis.setInterval>;
    },
    clearInterval() {
      clearCount += 1;
    },
  };
  const database = {
    async query() {
      return { rows: [] };
    },
    async connect() {
      throw new Error("No database calls expected until tick");
    },
  };
  const simulator = new DemoSimulator(database, { clock });
  simulator.start();
  simulator.start();
  assert.equal(scheduledDelay, 2_500);
  assert.equal(typeof callback, "function");
  simulator.stop();
  simulator.stop();
  assert.equal(clearCount, 1);
});

test("PostgreSQL persists ordered deliveries and recovers a new innings", async (context) => {
  const matchId = `phase4-test-${randomUUID()}`;
  context.after(async () => {
    await pool.query("DELETE FROM matches WHERE id = $1", [matchId]);
  });

  await pool.query(
    `INSERT INTO matches (id, home_team, away_team, overs_per_innings)
     VALUES ($1, 'Test A', 'Test B', 1)`,
    [matchId],
  );
  await ensureActiveInnings(pool, matchId);

  const persisted: Array<Delivery & { id: string }> = [];
  const samples = [
    ball(1, "single", 1),
    ball(2, "double", 2),
    ball(3, "four", 4),
    ball(4, "six", 6),
    ball(5, "wicket", 0, { wicketType: "bowled" }),
    ball(6, "wide", 0, { extras: { wides: 1 }, legal: false }),
    ball(7, "no_ball", 1, { extras: { noBalls: 1 }, legal: false }),
    ball(8, "dot", 0),
  ];

  for (const sample of samples) {
    persisted.push(
      await persistDelivery(pool, matchId, {
        ...sample,
        inningsNumber: 1,
        overNumber: 1,
        ballNumber: 1,
      }),
    );
  }

  assert.deepEqual(
    persisted.map((item) => item.seq),
    [1, 2, 3, 4, 5, 6, 7, 8],
  );
  assert.equal(persisted[7]?.overNumber, 1);
  assert.equal(persisted[7]?.ballNumber, 6);

  const storedBalls = await getBalls(pool, matchId, 3);
  assert.deepEqual(
    storedBalls.map((item) => Number(item.seq)),
    [4, 5, 6, 7, 8],
  );
  assert.equal(storedBalls[2]?.legal_delivery, false);
  assert.equal(storedBalls[3]?.legal_delivery, false);

  const match = await getMatch(pool, matchId);
  assert.equal(match?.innings[0]?.runs, 16);
  assert.equal(match?.innings[0]?.wickets, 1);
  assert.equal(match?.innings[0]?.legal_balls, 6);
  assert.equal(match?.innings[0]?.runRate, 16);
  assert.equal(match?.innings[0]?.batters["Batter One"]?.fours, 1);
  assert.equal(match?.innings[0]?.bowlers["Bowler One"]?.wickets, 1);

  const next = await persistDelivery(pool, matchId, {
    ...ball(9, "dot", 0),
    inningsNumber: 1,
    overNumber: 1,
    ballNumber: 1,
  });
  assert.equal(next.inningsNumber, 2);
  assert.equal(next.overNumber, 1);
  assert.equal(next.ballNumber, 1);

  await ensureActiveInnings(pool, matchId);
  const recovered = await getMatch(pool, matchId);
  assert.equal(recovered?.innings.length, 2);
  assert.equal(recovered?.innings[0]?.is_complete, true);
  assert.equal(recovered?.innings[0]?.batters["Batter One"]?.fours, 1);
  assert.equal(recovered?.currentInnings?.innings_number, 2);
  assert.equal(recovered?.nextSeq, 10);

  const app = createApp(pool);
  const server = app.listen(0);
  context.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const matchResponse = await fetch(`http://127.0.0.1:${address.port}/api/matches/${matchId}`);
  assert.equal(matchResponse.status, 200);
  const matchBody = (await matchResponse.json()) as { match: { id: string } };
  assert.equal(matchBody.match.id, matchId);

  const listResponse = await fetch(`http://127.0.0.1:${address.port}/api/matches`);
  assert.equal(listResponse.status, 200);
  const listBody = (await listResponse.json()) as { matches: Array<{ id: string }> };
  assert.ok(listBody.matches.some((item) => item.id === matchId));

  const ballsResponse = await fetch(
    `http://127.0.0.1:${address.port}/api/matches/${matchId}/balls?since=8`,
  );
  assert.equal(ballsResponse.status, 200);
  const ballsBody = (await ballsResponse.json()) as { balls: Array<{ seq: number }> };
  assert.deepEqual(
    ballsBody.balls.map((item) => item.seq),
    [9],
  );
});

test("simulator tick persists one delivery and resumes from stored sequence", async (context) => {
  const matchId = `phase4-simulator-${randomUUID()}`;
  context.after(async () => {
    await pool.query("DELETE FROM matches WHERE id = $1", [matchId]);
  });
  await pool.query(
    `INSERT INTO matches (id, home_team, away_team, overs_per_innings)
     VALUES ($1, 'Simulator A', 'Simulator B', 20)`,
    [matchId],
  );
  await ensureActiveInnings(pool, matchId);

  let scheduledCallback: (() => void) | undefined;
  const clock = {
    setInterval(callback: () => void) {
      scheduledCallback = callback;
      return 1;
    },
    clearInterval() {},
  };
  const errors: unknown[] = [];
  const simulator = new DemoSimulator(pool, {
    matchId,
    clock,
    onError: (error) => errors.push(error),
  });
  simulator.start();
  assert.ok(scheduledCallback);
  scheduledCallback();

  for (let attempt = 0; attempt < 30; attempt += 1) {
    const current = await getMatch(pool, matchId);
    if (current?.nextSeq === 2) break;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }

  const afterFirst = await getMatch(pool, matchId);
  assert.equal(afterFirst?.nextSeq, 2);
  assert.equal(errors.length, 0);
  simulator.stop();

  const recoveredSimulator = new DemoSimulator(pool, { matchId });
  await recoveredSimulator.tick();
  const afterRestart = await getMatch(pool, matchId);
  assert.equal(afterRestart?.nextSeq, 3);
  assert.equal((await getBalls(pool, matchId, 0)).length, 2);
});

test("PostgreSQL advisory lock prevents duplicate demo simulators", async (context) => {
  const clock = {
    setInterval() {
      return 1;
    },
    clearInterval() {},
  };
  const first = await startDemoSimulator(pool, { clock });
  const second = await startDemoSimulator(pool, { clock });
  assert.ok(!(first && second));

  context.after(async () => {
    await first?.stop();
    await second?.stop();
  });
});

after(async () => {
  await pool.end();
});
