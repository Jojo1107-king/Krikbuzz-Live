import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { after, test } from "node:test";
import { WebSocket, type RawData } from "ws";
import { createWebSocketHub, type WebSocketHub } from "../src/websocket/hub.js";
import type { BallMessage, RealtimeDataSource } from "../src/websocket/types.js";
import type { LeaderboardMessage } from "../src/websocket/types.js";

function message(seq: number, matchId = "demo"): BallMessage {
  return {
    type: "ball",
    seq,
    matchId,
    ball: {
      id: `ball-${seq}`,
      inningsNumber: 1,
      overNumber: Math.floor((seq - 1) / 6) + 1,
      ballNumber: ((seq - 1) % 6) + 1,
      batter: "Batter",
      bowler: "Bowler",
      batterRuns: 1,
      extras: 0,
      totalRuns: 1,
      wicket: false,
      wicketType: null,
      playerOut: null,
      deliveryType: "single",
      legalDelivery: true,
      extrasBreakdown: { wides: 0, noBalls: 0, byes: 0, legByes: 0, penalty: 0 },
      createdAt: new Date(seq * 1_000).toISOString(),
    },
    score: {
      inningsNumber: 1,
      battingTeam: "India",
      runs: seq,
      wickets: 0,
      legalBalls: seq,
      overs: `${Math.floor(seq / 6)}.${seq % 6}`,
      runRate: 6,
      extras: { wides: 0, noBalls: 0, byes: 0, legByes: 0, penalty: 0 },
    },
  };
}

class FakeRealtimeSource implements RealtimeDataSource {
  events: BallMessage[];
  replayPageCalls = 0;
  deferReplay = false;
  replayStarted: Promise<void>;
  releaseReplay: () => void = () => {};
  private replayStartedResolve: () => void = () => {};
  private replayGate: Promise<void>;
  private releaseReplayGate: () => void = () => {};

  constructor(events: BallMessage[] = []) {
    this.events = events;
    this.replayStarted = new Promise((resolve) => {
      this.replayStartedResolve = resolve;
    });
    this.replayGate = new Promise((resolve) => {
      this.releaseReplayGate = resolve;
    });
    this.releaseReplay = () => this.releaseReplayGate();
  }

  async matchExists(matchId: string): Promise<boolean> {
    return matchId === "demo";
  }

  async getHighWater(matchId: string): Promise<number | null> {
    if (matchId !== "demo") return null;
    return this.events[this.events.length - 1]?.seq ?? 0;
  }

  async getReplayPage(
    matchId: string,
    afterSeq: number,
    throughSeq: number,
    limit: number,
  ): Promise<BallMessage[]> {
    this.replayPageCalls += 1;
    this.replayStartedResolve();
    if (this.deferReplay) await this.replayGate;
    return this.events
      .filter(
        (event) => event.matchId === matchId && event.seq > afterSeq && event.seq <= throughSeq,
      )
      .sort((left, right) => left.seq - right.seq)
      .slice(0, limit);
  }
}

interface TestServer {
  server: Server;
  hub: WebSocketHub;
  address: string;
  close(): Promise<void>;
}

async function createTestServer(
  source: RealtimeDataSource,
  options: Parameters<typeof createWebSocketHub>[2] = {},
): Promise<TestServer> {
  const server = createServer();
  const hub = createWebSocketHub(server, source, options);
  server.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return {
    server,
    hub,
    address: `ws://127.0.0.1:${address.port}`,
    async close() {
      await hub.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

interface TestClient {
  socket: WebSocket;
  messages: BallMessage[];
  waitForCount(count: number): Promise<BallMessage[]>;
}

async function connectClient(url: string): Promise<TestClient> {
  const socket = new WebSocket(url);
  const messages: BallMessage[] = [];
  const waiters: Array<() => void> = [];
  socket.on("message", (data: RawData) => {
    messages.push(JSON.parse(data.toString()) as BallMessage);
    waiters.splice(0).forEach((resolve) => resolve());
  });
  await new Promise<void>((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });
  return {
    socket,
    messages,
    async waitForCount(count) {
      const timeout = Date.now() + 3_000;
      while (messages.length < count && Date.now() < timeout) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 25);
          waiters.push(() => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
      assert.ok(messages.length >= count, `expected ${count} messages, got ${messages.length}`);
      return messages.slice(0, count);
    },
  };
}

function waitForClose(socket: WebSocket): Promise<number> {
  return new Promise((resolve) => {
    socket.once("close", (code) => resolve(code));
  });
}

async function expectUpgradeStatus(url: string, expectedStatus: number): Promise<void> {
  const socket = new WebSocket(url);
  const status = await new Promise<number>((resolve, reject) => {
    socket.once("unexpected-response", (_request, response) => {
      response.resume();
      resolve(response.statusCode ?? 0);
    });
    socket.once("open", () => reject(new Error("Expected WebSocket upgrade rejection")));
    socket.once("error", (error) => {
      if (socket.readyState !== WebSocket.CONNECTING) return;
      reject(error);
    });
  });
  assert.equal(status, expectedStatus);
}

async function waitForConnectionCount(hub: WebSocketHub, expected: number): Promise<void> {
  const timeout = Date.now() + 2_000;
  while (hub.connectionCount() !== expected && Date.now() < timeout) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(hub.connectionCount(), expected);
}

test("two clients receive identical ordered live ball messages", async (context) => {
  const source = new FakeRealtimeSource();
  const testServer = await createTestServer(source);
  context.after(() => testServer.close());
  const first = await connectClient(`${testServer.address}/ws?matchId=demo&since=0`);
  const second = await connectClient(`${testServer.address}/ws?matchId=demo&since=0`);

  for (let seq = 1; seq <= 3; seq += 1) {
    source.events.push(message(seq));
    testServer.hub.publishBall(message(seq));
  }

  const [firstMessages, secondMessages] = await Promise.all([
    first.waitForCount(3),
    second.waitForCount(3),
  ]);
  assert.deepEqual(
    firstMessages.map((event) => event.seq),
    [1, 2, 3],
  );
  assert.deepEqual(secondMessages, firstMessages);
  assert.equal(firstMessages[0]?.type, "ball");
  assert.equal(firstMessages[0]?.matchId, "demo");
  assert.equal(source.replayPageCalls, 0, "live fanout must not query PostgreSQL per client");
  first.socket.close();
  second.socket.close();
});

test("leaderboard updates use a separate WebSocket event without changing ball messages", async (context) => {
  const source = new FakeRealtimeSource();
  const testServer = await createTestServer(source);
  context.after(() => testServer.close());

  const socket = new WebSocket(`${testServer.address}/ws?matchId=demo&since=0`);
  const events: unknown[] = [];
  socket.on("message", (data: RawData) => events.push(JSON.parse(data.toString()) as unknown));
  await new Promise<void>((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });

  const leaderboard: LeaderboardMessage = {
    type: "leaderboard",
    matchId: "demo",
    leaderboard: [
      {
        rank: 1,
        userId: "user-1",
        name: "Fan",
        totalPoints: 10,
        correctPredictions: 1,
        totalPredictions: 1,
        accuracyPercentage: 100,
      },
    ],
    updatedAt: new Date(0).toISOString(),
  };
  testServer.hub.publishBall(message(1));
  testServer.hub.publishLeaderboard(leaderboard);
  const timeout = Date.now() + 2_000;
  while (events.length < 2 && Date.now() < timeout) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  assert.equal(events.length, 2);
  assert.deepEqual(events[0], message(1));
  assert.deepEqual(events[1], leaderboard);
  socket.close();
});

test("reconnection replays every missed ball in ascending sequence order", async (context) => {
  const source = new FakeRealtimeSource([message(1), message(2), message(3), message(4)]);
  const testServer = await createTestServer(source, { replayPageSize: 2 });
  context.after(() => testServer.close());

  const client = await connectClient(`${testServer.address}/ws?matchId=demo&since=1`);
  const messages = await client.waitForCount(3);
  assert.deepEqual(
    messages.map((event) => event.seq),
    [2, 3, 4],
  );
  assert.equal(messages[2]?.score.runs, 4);
  client.socket.close();
});

test("balls arriving during replay are buffered, de-duplicated, and flushed in order", async (context) => {
  const source = new FakeRealtimeSource([message(1)]);
  source.deferReplay = true;
  const testServer = await createTestServer(source);
  context.after(() => testServer.close());

  const client = await connectClient(`${testServer.address}/ws?matchId=demo&since=0`);
  await source.replayStarted;
  testServer.hub.publishBall(message(1));
  source.events.push(message(2));
  testServer.hub.publishBall(message(2));
  source.events.push(message(3));
  testServer.hub.publishBall(message(3));
  source.releaseReplay();

  const messages = await client.waitForCount(3);
  assert.deepEqual(
    messages.map((event) => event.seq),
    [1, 2, 3],
  );
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(
    client.messages.map((event) => event.seq),
    [1, 2, 3],
  );
  client.socket.close();
});

test("50 simultaneous clients receive the same live delivery", async (context) => {
  const source = new FakeRealtimeSource();
  const testServer = await createTestServer(source);
  context.after(() => testServer.close());
  const clients = await Promise.all(
    Array.from({ length: 50 }, () =>
      connectClient(`${testServer.address}/ws?matchId=demo&since=0`),
    ),
  );

  assert.equal(testServer.hub.connectionCountForMatch("demo"), 50);
  source.events.push(message(1));
  testServer.hub.publishBall(message(1));
  await Promise.all(clients.map((client) => client.waitForCount(1)));
  assert.ok(clients.every((client) => client.messages[0]?.seq === 1));
  clients.forEach((client) => client.socket.close());
});

test("disconnect cleanup and heartbeat remove stale connections", async (context) => {
  const source = new FakeRealtimeSource();
  const testServer = await createTestServer(source, { heartbeatIntervalMs: 20 });
  context.after(() => testServer.close());
  const client = await connectClient(`${testServer.address}/ws?matchId=demo&since=0`);
  assert.equal(testServer.hub.connectionCount(), 1);

  await new Promise<void>((resolve) => client.socket.once("ping", () => resolve()));
  assert.equal(testServer.hub.connectionCount(), 1);
  client.socket.terminate();
  await waitForConnectionCount(testServer.hub, 0);
});

test("invalid match IDs, unknown matches, and invalid sequence numbers are rejected", async (context) => {
  const source = new FakeRealtimeSource();
  const testServer = await createTestServer(source);
  context.after(() => testServer.close());

  await expectUpgradeStatus(`${testServer.address}/ws?matchId=../demo&since=0`, 400);
  await expectUpgradeStatus(`${testServer.address}/ws?matchId=unknown&since=0`, 404);
  await expectUpgradeStatus(`${testServer.address}/ws?matchId=demo&since=-1`, 400);
  await expectUpgradeStatus(`${testServer.address}/ws?matchId=demo&since=1.5`, 400);

  const future = await connectClient(`${testServer.address}/ws?matchId=demo&since=1`);
  assert.equal(await waitForClose(future.socket), 1008);
});

test("buffer overflow disconnects the slow replaying client", async (context) => {
  const source = new FakeRealtimeSource([message(1)]);
  source.deferReplay = true;
  const testServer = await createTestServer(source, { maxReplayBuffer: 1 });
  context.after(() => testServer.close());
  const client = await connectClient(`${testServer.address}/ws?matchId=demo&since=0`);
  await source.replayStarted;

  source.events.push(message(2));
  source.events.push(message(3));
  testServer.hub.publishBall(message(2));
  testServer.hub.publishBall(message(3));
  const closePromise = waitForClose(client.socket);
  source.releaseReplay();
  assert.equal(await closePromise, 1013);
});
