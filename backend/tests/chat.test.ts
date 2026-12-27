import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import { WebSocket, type RawData } from "ws";
import { pool } from "../src/database/pool.js";
import { createApp } from "../src/server.js";
import { sanitizeChatName, sanitizeChatText } from "../src/services/chat.js";
import {
  createGeminiModerationService,
  fallbackModerate,
} from "../src/services/chat-moderation.js";
import { signAuthToken } from "../src/services/auth.js";
import { createWebSocketHub } from "../src/websocket/hub.js";
import type { ChatMessageEvent, RealtimeDataSource } from "../src/websocket/types.js";

test("Gemini moderation returns a decision and falls back safely on errors and timeouts", async () => {
  let receivedApiKey = "";
  let requestedUrl = "";
  const available = createGeminiModerationService({
    apiKey: "test-secret",
    fetchImpl: async (input, init) => {
      requestedUrl = String(input);
      receivedApiKey = new Headers(init?.headers).get("x-goog-api-key") ?? "";
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: JSON.stringify({ decision: "allow" }) }] } }],
        }),
        { status: 200 },
      );
    },
  });
  assert.deepEqual(await available("Good cricket!"), { action: "allow", source: "gemini" });
  assert.equal(receivedApiKey, "test-secret");
  assert.equal(requestedUrl.includes("test-secret"), false);

  const blockedByGemini = createGeminiModerationService({
    apiKey: "test-secret",
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: '{"decision":"block"}' }] } }],
        }),
        { status: 200 },
      ),
  });
  assert.deepEqual(await blockedByGemini("abusive content"), {
    action: "block",
    source: "gemini",
  });

  const unavailable = createGeminiModerationService({
    apiKey: "test-secret",
    fetchImpl: async () => new Response("unavailable", { status: 503 }),
  });
  assert.deepEqual(await unavailable("India needs a strong finish"), {
    action: "allow",
    source: "fallback",
  });

  const timeout = createGeminiModerationService({
    apiKey: "test-secret",
    timeoutMs: 5,
    fetchImpl: (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), {
          once: true,
        });
      }),
  });
  assert.deepEqual(await timeout("India needs a strong finish"), {
    action: "allow",
    source: "fallback",
  });
  const noApiKey = createGeminiModerationService({
    apiKey: "",
    fetchImpl: async () => {
      throw new Error("A request must not be made without a configured key");
    },
  });
  assert.deepEqual(await noApiKey("I will kill you"), {
    action: "block",
    source: "fallback",
  });
});

test("fallback moderation checks benign and abusive content", () => {
  assert.deepEqual(fallbackModerate("India needs a strong finish!"), {
    action: "allow",
    source: "fallback",
  });
  assert.deepEqual(fallbackModerate("I will kill you"), {
    action: "block",
    source: "fallback",
  });
  assert.deepEqual(fallbackModerate("You're an idiot"), {
    action: "block",
    source: "fallback",
  });
  assert.deepEqual(fallbackModerate("I hate all of them"), {
    action: "block",
    source: "fallback",
  });
  assert.equal(sanitizeChatText("<b>Safe text</b>"), "Safe text");
  assert.equal(sanitizeChatName("<b>Fan</b>"), "Fan");
});

test("persistent chat, rate limits, moderation, history and match-scoped WebSocket delivery", async (context) => {
  const matchA = `phase7-a-${randomUUID()}`;
  const matchB = `phase7-b-${randomUUID()}`;
  const users = ["Alice", "Bob"].map((name) => ({
    id: randomUUID(),
    name,
    email: `${name.toLowerCase()}-${randomUUID()}@example.com`,
  }));
  context.after(async () => {
    await pool.query("DELETE FROM matches WHERE id = ANY($1::text[])", [[matchA, matchB]]);
    await pool.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [
      users.map((user) => user.id),
    ]);
  });

  await pool.query(
    `INSERT INTO matches (id, home_team, away_team)
     VALUES ($1, 'Chat A', 'Chat A Opponent'), ($2, 'Chat B', 'Chat B Opponent')`,
    [matchA, matchB],
  );
  for (const user of users) {
    await pool.query(
      `INSERT INTO users (id, name, email, password_hash, role)
       VALUES ($1, $2, $3, 'test-hash', 'fan')`,
      [user.id, user.name, user.email],
    );
  }

  const source: RealtimeDataSource = {
    async matchExists(id) {
      return id === matchA || id === matchB;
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
  const moderator = async (text: string) => ({
    action: text.includes("block-me") ? ("block" as const) : ("allow" as const),
    source: text.includes("separate") ? ("fallback" as const) : ("gemini" as const),
  });
  server.on(
    "request",
    createApp(pool, {
      moderateChat: moderator,
      publishChat: (event) => hub.publishChat(event),
    }),
  );
  server.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address() as AddressInfo;
  const httpBase = `http://127.0.0.1:${address.port}/api/matches`;
  const wsBase = `ws://127.0.0.1:${address.port}/ws?matchId=`;
  const tokens = users.map((user) => signAuthToken({ ...user, role: "fan" as const }));
  const post = (matchId: string, userIndex: number, text: string) =>
    fetch(`${httpBase}/${matchId}/chat`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${tokens[userIndex]}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ text }),
    });

  async function connect(matchId: string) {
    const socket = new WebSocket(`${wsBase}${matchId}&since=0`);
    const events: ChatMessageEvent[] = [];
    const waiters: Array<() => void> = [];
    socket.on("message", (data: RawData) => {
      events.push(JSON.parse(data.toString()) as ChatMessageEvent);
      waiters.splice(0).forEach((resolve) => resolve());
    });
    await new Promise<void>((resolve, reject) => {
      socket.once("open", resolve);
      socket.once("error", reject);
    });
    return {
      socket,
      events,
      async waitForCount(count: number) {
        const deadline = Date.now() + 2_000;
        while (events.length < count && Date.now() < deadline) {
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, 20);
            waiters.push(() => {
              clearTimeout(timer);
              resolve();
            });
          });
        }
        assert.ok(
          events.length >= count,
          `expected ${count} chat events, received ${events.length}`,
        );
      },
    };
  }

  context.after(async () => {
    await hub.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const fanA = await connect(matchA);
  const anotherFanA = await connect(matchA);
  const fanB = await connect(matchB);

  const unauthorized = await fetch(`${httpBase}/${matchA}/chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text: "Hello" }),
  });
  assert.equal(unauthorized.status, 401);

  const blocked = await post(matchA, 1, "block-me");
  assert.equal(blocked.status, 422);
  const missingMatch = await post("unknown-match", 1, "Hello");
  assert.equal(missingMatch.status, 404);

  const concurrentMessages = await Promise.all(
    Array.from({ length: 6 }, (_, index) => post(matchA, 0, `India update ${index}`)),
  );
  assert.deepEqual(
    concurrentMessages.map((response) => response.status).sort((a, b) => a - b),
    [201, 201, 201, 201, 201, 429],
  );
  const retryLimited = concurrentMessages.find((response) => response.status === 429);
  assert.ok(Number(retryLimited?.headers.get("retry-after")) >= 1);

  await Promise.all([fanA.waitForCount(5), anotherFanA.waitForCount(5)]);
  assert.ok(fanA.events.every((event) => event.type === "chat" && event.matchId === matchA));
  assert.ok(fanA.events.every((event) => event.message.text !== "block-me"));
  assert.deepEqual(
    fanA.events.map((event) => event.message.text),
    anotherFanA.events.map((event) => event.message.text),
  );
  assert.equal(fanB.events.length, 0);

  const historyFirst = await fetch(`${httpBase}/${matchA}/chat?limit=2`);
  assert.equal(historyFirst.status, 200);
  const firstPage = (await historyFirst.json()) as {
    messages: Array<{ id: string; text: string; createdAt: string }>;
    hasMore: boolean;
    nextCursor: string | null;
  };
  assert.equal(firstPage.messages.length, 2);
  assert.equal(firstPage.hasMore, true);
  assert.ok(firstPage.nextCursor);
  assert.ok(
    firstPage.messages[0]!.createdAt <= firstPage.messages[1]!.createdAt,
    "chat history must be chronological",
  );

  fanA.socket.close();
  anotherFanA.socket.close();
  await Promise.all([
    new Promise<void>((resolve) => fanA.socket.once("close", () => resolve())),
    new Promise<void>((resolve) => anotherFanA.socket.once("close", () => resolve())),
  ]);
  assert.equal((await post(matchA, 0, "Reconnect does not reset limits")).status, 429);

  const historySecond = await fetch(
    `${httpBase}/${matchA}/chat?limit=2&before=${firstPage.nextCursor}`,
  );
  const secondPage = (await historySecond.json()) as {
    messages: Array<{ id: string; text: string }>;
    hasMore: boolean;
  };
  assert.equal(secondPage.messages.length, 2);
  assert.equal(secondPage.hasMore, true);

  const messageInOtherMatch = await post(matchB, 1, "A separate match conversation");
  assert.equal(messageInOtherMatch.status, 201);
  await fanB.waitForCount(1);
  assert.equal(fanB.events[0]?.matchId, matchB);
  assert.equal(fanB.events[0]?.message.name, "Bob");

  const storedCounts = await pool.query<{ match_id: string; count: number }>(
    `SELECT match_id, COUNT(*)::integer AS count FROM chat_messages
     WHERE match_id = ANY($1::text[]) GROUP BY match_id`,
    [[matchA, matchB]],
  );
  assert.deepEqual(
    storedCounts.rows.map((row) => [row.match_id, Number(row.count)]).sort(),
    [
      [matchA, 5],
      [matchB, 1],
    ].sort(),
  );
  const moderationStatuses = await pool.query<{ moderation_status: string; count: number }>(
    `SELECT moderation_status, COUNT(*)::integer AS count
     FROM chat_messages
     WHERE match_id = $1
     GROUP BY moderation_status`,
    [matchA],
  );
  assert.deepEqual(
    moderationStatuses.rows
      .map((row) => [row.moderation_status, Number(row.count)])
      .sort(([left], [right]) => String(left).localeCompare(String(right))),
    [["approved_gemini", 5]],
  );
  const fallbackStatus = await pool.query<{ moderation_status: string }>(
    "SELECT moderation_status FROM chat_messages WHERE match_id = $1",
    [matchB],
  );
  assert.deepEqual(fallbackStatus.rows, [{ moderation_status: "approved_fallback" }]);

  const invalidCursor = await fetch(`${httpBase}/${matchB}/chat?before=${firstPage.nextCursor}`);
  assert.equal(invalidCursor.status, 400);
});

after(async () => {
  await pool.end();
});
