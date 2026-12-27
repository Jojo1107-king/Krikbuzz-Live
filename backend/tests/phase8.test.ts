import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import { WebSocket, type RawData } from "ws";
import { ensureActiveInnings, persistDelivery } from "../src/database/matches.js";
import { pool } from "../src/database/pool.js";
import { createApp } from "../src/server.js";
import { answerMatchQuestion, getAskMatchContext } from "../src/services/ask-match.js";
import { createCommentaryService, type CommentaryContext } from "../src/services/commentary.js";
import { GeminiRequestError, generateGeminiText } from "../src/services/gemini.js";
import { signAuthToken } from "../src/services/auth.js";
import type { Delivery, DeliveryType } from "../src/services/scoring.js";
import { createWebSocketHub } from "../src/websocket/hub.js";
import { toBallMessage } from "../src/websocket/serialize.js";
import type { BallMessage, CommentaryEvent, RealtimeDataSource } from "../src/websocket/types.js";

function ball(type: DeliveryType, batterRuns: number): Omit<Delivery, "seq"> {
  return {
    inningsNumber: 1,
    overNumber: 1,
    ballNumber: 1,
    batter: "Aarav Sharma",
    bowler: "Mitchell Starc",
    batterRuns,
    extras: { wides: 0, noBalls: 0, byes: 0, legByes: 0, penalty: 0 },
    totalRuns: batterRuns,
    wicket: false,
    wicketType: null,
    playerOut: null,
    deliveryType: type,
    legalDelivery: true,
  };
}

test("Gemini generation classifies unavailability, timeouts, rate limits, and valid responses", async () => {
  const available = await generateGeminiText(
    { systemInstruction: "test", prompt: "test" },
    {
      apiKey: "test-secret",
      fetchImpl: async (_input, init) => {
        assert.equal(new Headers(init?.headers).get("x-goog-api-key"), "test-secret");
        return new Response(
          JSON.stringify({ candidates: [{ content: { parts: [{ text: "Grounded answer." }] } }] }),
          { status: 200 },
        );
      },
    },
  );
  assert.equal(available, "Grounded answer.");

  await assert.rejects(
    generateGeminiText({ systemInstruction: "test", prompt: "test" }, { apiKey: "" }),
    (error: unknown) => error instanceof GeminiRequestError && error.code === "unavailable",
  );
  await assert.rejects(
    generateGeminiText(
      { systemInstruction: "test", prompt: "test" },
      {
        apiKey: "test-secret",
        timeoutMs: 5,
        fetchImpl: (_input, init) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), {
              once: true,
            });
          }),
      },
    ),
    (error: unknown) => error instanceof GeminiRequestError && error.code === "timeout",
  );
  await assert.rejects(
    generateGeminiText(
      { systemInstruction: "test", prompt: "test" },
      {
        apiKey: "test-secret",
        fetchImpl: async () => new Response("rate limited", { status: 429 }),
      },
    ),
    (error: unknown) => error instanceof GeminiRequestError && error.code === "rate_limited",
  );
});

test("Ask API is authenticated, validates questions, grounds answers, isolates matches, and rate limits", async (context) => {
  const matchA = `phase8-ask-a-${randomUUID()}`;
  const matchB = `phase8-ask-b-${randomUUID()}`;
  const users = ["Ask A", "Ask B", "Ask C"].map((name) => ({
    id: randomUUID(),
    name,
    email: `${randomUUID()}@example.com`,
  }));
  context.after(async () => {
    await pool.query("DELETE FROM matches WHERE id = ANY($1::text[])", [[matchA, matchB]]);
    await pool.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [
      users.map((user) => user.id),
    ]);
  });
  await pool.query(
    `INSERT INTO matches (id, home_team, away_team)
     VALUES ($1, 'India A', 'Australia A'), ($2, 'India B', 'England B')`,
    [matchA, matchB],
  );
  for (const user of users) {
    await pool.query(
      `INSERT INTO users (id, name, email, password_hash, role)
       VALUES ($1, $2, $3, 'test-hash', 'fan')`,
      [user.id, user.name, user.email],
    );
  }
  await ensureActiveInnings(pool, matchA);
  await ensureActiveInnings(pool, matchB);
  await persistDelivery(pool, matchA, ball("four", 4));
  await persistDelivery(pool, matchB, ball("six", 6));

  const contextA = await getAskMatchContext(pool, matchA);
  const contextB = await getAskMatchContext(pool, matchB);
  assert.equal(contextA?.currentInnings?.runs, 4);
  assert.equal(contextA?.currentInnings?.overs, "0.1");
  assert.equal(contextA?.recentEvents[0]?.event, "boundary (4 runs)");
  assert.equal(contextB?.currentInnings?.runs, 6);
  assert.equal(contextB?.match.homeTeam, "India B");

  const prompts: Array<{
    question: string;
    matchData: {
      match: { id: string };
      currentInnings: { runs: number; wickets: number; overs: string };
    };
  }> = [];
  const app = createApp(pool, {
    ask: {
      limit: 2,
      windowMs: 60_000,
      answer: async (database, matchId, question) =>
        answerMatchQuestion(database, matchId, question, {
          generate: async (prompt) => {
            const payload = JSON.parse(prompt.prompt) as (typeof prompts)[number];
            prompts.push(payload);
            if (payload.question.includes("win")) {
              return "I cannot establish a winner from the available match data.";
            }
            return `${payload.matchData.match.id}: ${payload.matchData.currentInnings.runs}/${payload.matchData.currentInnings.wickets} after ${payload.matchData.currentInnings.overs} overs.`;
          },
          logger: () => {},
        }),
    },
  });
  const server = app.listen(0);
  context.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}/api/matches`;
  const token = (index: number) => signAuthToken({ ...users[index]!, role: "fan" });
  const ask = (matchId: string, userIndex: number, body: unknown) =>
    fetch(`${baseUrl}/${matchId}/ask`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token(userIndex)}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });

  const unauthorized = await fetch(`${baseUrl}/${matchA}/ask`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ question: "Who is batting?" }),
  });
  assert.equal(unauthorized.status, 401);
  assert.equal((await ask(matchA, 2, {})).status, 400);

  const firstAnswer = await ask(matchA, 0, { question: "What is the current score?" });
  assert.equal(firstAnswer.status, 200);
  assert.deepEqual(await firstAnswer.json(), {
    answer: `${matchA}: 4/0 after 0.1 overs.`,
  });
  const unknownInformation = await ask(matchA, 0, { question: "Who will win?" });
  assert.equal(unknownInformation.status, 200);
  assert.match(
    ((await unknownInformation.json()) as { answer: string }).answer,
    /cannot establish/i,
  );
  assert.equal((await ask(matchA, 0, { question: "Who is batting?" })).status, 429);

  const isolatedAnswer = await ask(matchB, 1, { question: "What is the current score?" });
  assert.equal(isolatedAnswer.status, 200);
  assert.match(((await isolatedAnswer.json()) as { answer: string }).answer, /6\/0/);
  assert.equal(prompts.length, 3);
  assert.equal(prompts[0]?.matchData.match.id, matchA);
  assert.equal(prompts[1]?.matchData.match.id, matchA);
  assert.equal(prompts[2]?.matchData.match.id, matchB);
  assert.equal(prompts[0]?.matchData.currentInnings.runs, 4);
  assert.equal(prompts[2]?.matchData.currentInnings.runs, 6);

  const missingMatch = await ask("unknown-match", 2, { question: "What is the score?" });
  assert.equal(missingMatch.status, 404);

  const unavailableAnswer = await answerMatchQuestion(pool, matchA, "Who will win?", {
    generate: async () => {
      throw new GeminiRequestError("unavailable");
    },
    logger: () => {},
  });
  assert.match(unavailableAnswer, /can't establish/i);
  const groundedFallback = await answerMatchQuestion(pool, matchA, "What is the score?", {
    generate: async () => {
      throw new GeminiRequestError("timeout");
    },
    logger: () => {},
  });
  assert.match(groundedFallback, /4\/0/);
});

test("commentary is queued with a ball, does not block its broadcast, persists once, and broadcasts separately", async (context) => {
  const matchId = `phase8-commentary-${randomUUID()}`;
  context.after(async () => {
    await pool.query("DELETE FROM matches WHERE id = $1", [matchId]);
  });
  await pool.query(
    `INSERT INTO matches (id, home_team, away_team)
     VALUES ($1, 'Commentary A', 'Commentary B')`,
    [matchId],
  );
  await ensureActiveInnings(pool, matchId);
  const persisted = await persistDelivery(pool, matchId, ball("four", 4));
  const pending = await pool.query<{ status: string; context: CommentaryContext }>(
    "SELECT status, context FROM ball_commentaries WHERE match_id = $1 AND ball_seq = $2",
    [matchId, persisted.seq],
  );
  assert.equal(pending.rows[0]?.status, "pending");
  assert.equal(pending.rows[0]?.context.ball.batter, persisted.batter);
  assert.equal(pending.rows[0]?.context.score.runs, 4);

  const source: RealtimeDataSource = {
    async matchExists(id) {
      return id === matchId;
    },
    async getHighWater() {
      return 0;
    },
    async getReplayPage() {
      return [];
    },
  };
  const server = createServer();
  const hub = createWebSocketHub(server, source);
  server.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address() as AddressInfo;
  const socket = new WebSocket(`ws://127.0.0.1:${address.port}/ws?matchId=${matchId}&since=0`);
  const received: Array<BallMessage | CommentaryEvent> = [];
  const waiters: Array<() => void> = [];
  socket.on("message", (data: RawData) => {
    received.push(JSON.parse(data.toString()) as BallMessage | CommentaryEvent);
    waiters.splice(0).forEach((resolve) => resolve());
  });
  await new Promise<void>((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });

  let releaseGeneration = () => {};
  let generationStarted = () => {};
  const started = new Promise<void>((resolve) => {
    generationStarted = resolve;
  });
  const generationGate = new Promise<void>((resolve) => {
    releaseGeneration = resolve;
  });
  let generationCount = 0;
  const commentary = createCommentaryService(pool, {
    matchId,
    generate: async (commentaryContext) => {
      generationCount += 1;
      generationStarted();
      await generationGate;
      return `${commentaryContext.ball.batter} drives ${commentaryContext.ball.totalRuns} runs.`;
    },
    publish: (event) => hub.publishCommentary(event),
    pollIntervalMs: 60_000,
  });
  context.after(async () => {
    await commentary.stop();
    await hub.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  hub.publishBall(toBallMessage(matchId, persisted));
  commentary.start();
  commentary.wake();
  await new Promise<void>((resolve) => socket.once("message", () => resolve()));
  assert.equal(received[0]?.type, "ball");
  await started;
  assert.equal(received.length, 1, "AI generation should remain pending after the ball is sent");

  releaseGeneration();
  const deadline = Date.now() + 3_000;
  while (received.length < 2 && Date.now() < deadline) {
    await new Promise<void>((resolve) => {
      const timeout = setTimeout(resolve, 20);
      waiters.push(() => {
        clearTimeout(timeout);
        resolve();
      });
    });
  }
  assert.equal(received[1]?.type, "commentary");
  const commentaryEvent = received[1] as CommentaryEvent;
  assert.equal(commentaryEvent.seq, persisted.seq);
  assert.match(commentaryEvent.commentary.text, /4 runs/);

  commentary.wake();
  await commentary.stop();
  assert.equal(generationCount, 1);
  const generated = await pool.query<{
    status: string;
    commentary: string;
    attempt_count: number;
  }>(
    `SELECT status, commentary, attempt_count
     FROM ball_commentaries WHERE match_id = $1 AND ball_seq = $2`,
    [matchId, persisted.seq],
  );
  assert.equal(generated.rows.length, 1);
  assert.equal(generated.rows[0]?.status, "generated");
  assert.equal(generated.rows[0]?.commentary, commentaryEvent.commentary.text);
  assert.equal(Number(generated.rows[0]?.attempt_count), 1);
  socket.close();
});

test("commentary Gemini failures are persisted for retry", async (context) => {
  const matchId = `phase8-failure-${randomUUID()}`;
  context.after(async () => {
    await pool.query("DELETE FROM matches WHERE id = $1", [matchId]);
  });
  await pool.query(
    `INSERT INTO matches (id, home_team, away_team)
     VALUES ($1, 'Failure A', 'Failure B')`,
    [matchId],
  );
  await ensureActiveInnings(pool, matchId);
  const persisted = await persistDelivery(pool, matchId, ball("single", 1));
  const logs: Array<Record<string, string | number>> = [];
  const commentary = createCommentaryService(pool, {
    matchId,
    generate: async () => {
      throw new GeminiRequestError("timeout");
    },
    logger: (entry) => logs.push(entry),
    pollIntervalMs: 60_000,
    retryBaseMs: 60_000,
  });
  commentary.start();

  const deadline = Date.now() + 3_000;
  let failed:
    { status: string; failure_code: string; retry_after: Date; attempt_count: number } | undefined;
  while (Date.now() < deadline) {
    const result = await pool.query<{
      status: string;
      failure_code: string;
      retry_after: Date;
      attempt_count: number;
    }>(
      `SELECT status, failure_code, retry_after, attempt_count
       FROM ball_commentaries WHERE match_id = $1 AND ball_seq = $2`,
      [matchId, persisted.seq],
    );
    failed = result.rows[0];
    if (failed?.status === "failed") break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  await commentary.stop();
  assert.equal(failed?.status, "failed");
  assert.equal(failed?.failure_code, "timeout");
  assert.ok(failed && failed.retry_after.getTime() > Date.now());
  assert.equal(Number(failed?.attempt_count), 1);
  assert.equal(logs[0]?.event, "commentary_generation_failed");
  assert.equal(logs[0]?.seq, persisted.seq);
});

after(async () => {
  await pool.end();
});
