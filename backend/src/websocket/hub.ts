import type { IncomingMessage, Server } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import type {
  BallMessage,
  ChatMessageEvent,
  CommentaryEvent,
  LeaderboardMessage,
  RealtimeDataSource,
} from "./types.js";

const MATCH_ID_PATTERN = /^[A-Za-z0-9_-]{1,80}$/;
const DEFAULT_REPLAY_PAGE_SIZE = 250;

interface HubClient {
  socket: WebSocket;
  matchId: string;
  lastSeq: number;
  highWater: number | null;
  replaying: boolean;
  draining: boolean;
  alive: boolean;
  liveBuffer: Map<number, BallMessage>;
  pendingLeaderboard: LeaderboardMessage | null;
}

export interface WebSocketHubOptions {
  heartbeatIntervalMs?: number;
  maxConnections?: number;
  maxConnectionsPerMatch?: number;
  maxConnectionsPerIpPerMinute?: number;
  maxReplayBuffer?: number;
  maxBufferedBytes?: number;
  replayPageSize?: number;
  allowedOrigins?: string[];
}

export interface WebSocketHub {
  publishBall(message: BallMessage): void;
  publishLeaderboard(message: LeaderboardMessage): void;
  publishChat(message: ChatMessageEvent): void;
  publishCommentary(message: CommentaryEvent): void;
  close(): Promise<void>;
  connectionCount(): number;
  connectionCountForMatch(matchId: string): number;
}

export function createWebSocketHub(
  server: Server,
  source: RealtimeDataSource,
  options: WebSocketHubOptions = {},
): WebSocketHub {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 1_024,
    perMessageDeflate: false,
  });
  const clients = new Map<WebSocket, HubClient>();
  const matchClients = new Map<string, Set<HubClient>>();
  const ipRequests = new Map<string, number[]>();
  const pendingPerMatch = new Map<string, number>();
  let pendingConnections = 0;
  const lastLiveSequence = new Map<string, number>();
  const maxConnections = options.maxConnections ?? 2_000;
  const maxConnectionsPerMatch = options.maxConnectionsPerMatch ?? 500;
  const maxRequestsPerIp = options.maxConnectionsPerIpPerMinute ?? 120;
  const maxReplayBuffer = options.maxReplayBuffer ?? 2_000;
  const maxBufferedBytes = options.maxBufferedBytes ?? 1_048_576;
  const replayPageSize = options.replayPageSize ?? DEFAULT_REPLAY_PAGE_SIZE;
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? 30_000;
  const allowedOrigins =
    options.allowedOrigins ??
    (process.env.FRONTEND_URL ?? "http://localhost:5173")
      .split(",")
      .map((origin) => origin.trim())
      .filter(Boolean);

  const rejectUpgrade = (socket: import("node:net").Socket, status: number, reason: string) => {
    if (socket.destroyed) return;
    socket.write(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    socket.destroy();
  };

  function allowIp(remoteAddress: string): boolean {
    const now = Date.now();
    const recent = (ipRequests.get(remoteAddress) ?? []).filter((time) => now - time < 60_000);
    if (
      recent.length >= maxRequestsPerIp ||
      (ipRequests.size >= 10_000 && !ipRequests.has(remoteAddress))
    ) {
      if (recent.length > 0) ipRequests.set(remoteAddress, recent);
      return false;
    }

    recent.push(now);
    ipRequests.delete(remoteAddress);
    ipRequests.set(remoteAddress, recent);
    for (const [address, requests] of ipRequests) {
      if (requests.every((time) => now - time >= 60_000)) ipRequests.delete(address);
    }
    return true;
  }

  function removeClient(client: HubClient): void {
    clients.delete(client.socket);
    const subscribers = matchClients.get(client.matchId);
    subscribers?.delete(client);
    if (subscribers?.size === 0) matchClients.delete(client.matchId);
    client.liveBuffer.clear();
  }

  function closeClient(client: HubClient, code: number, reason: string): void {
    removeClient(client);
    if (client.socket.readyState === WebSocket.OPEN) {
      client.socket.close(code, reason);
    } else {
      client.socket.terminate();
    }
  }

  function send(client: HubClient, message: BallMessage): boolean {
    if (message.seq <= client.lastSeq) return true;
    if (client.socket.readyState !== WebSocket.OPEN) {
      removeClient(client);
      return false;
    }
    if (client.socket.bufferedAmount > maxBufferedBytes) {
      closeClient(client, 1013, "Client is too slow; reconnect to replay");
      return false;
    }
    if (message.seq !== client.lastSeq + 1) return false;

    try {
      client.socket.send(JSON.stringify(message), (error) => {
        if (error) closeClient(client, 1011, "Delivery failed");
      });
      client.lastSeq = message.seq;
      return true;
    } catch {
      closeClient(client, 1011, "Delivery failed");
      return false;
    }
  }

  async function replay(client: HubClient): Promise<void> {
    const highWater = await source.getHighWater(client.matchId);
    if (highWater === null) {
      closeClient(client, 1008, "Unknown match");
      return;
    }
    if (client.lastSeq > highWater) {
      closeClient(client, 1008, "Sequence is ahead of the match");
      return;
    }
    client.highWater = highWater;

    let cursor = client.lastSeq;
    while (cursor < highWater && client.socket.readyState === WebSocket.OPEN) {
      const page = await source.getReplayPage(client.matchId, cursor, highWater, replayPageSize);
      if (client.socket.readyState !== WebSocket.OPEN) {
        removeClient(client);
        return;
      }
      if (page.length === 0) {
        closeClient(client, 1011, "Replay history is incomplete");
        return;
      }

      for (const message of page) {
        if (message.seq <= cursor || message.seq > highWater) continue;
        if (message.seq !== cursor + 1) {
          closeClient(client, 1011, "Replay sequence is incomplete");
          return;
        }
        if (!send(client, message)) return;
        cursor = message.seq;
      }
    }

    if (client.socket.readyState !== WebSocket.OPEN) {
      removeClient(client);
      return;
    }
    if (cursor !== highWater) {
      closeClient(client, 1011, "Replay did not reach its high-water mark");
      return;
    }

    client.replaying = false;
    await drainLiveBuffer(client);
  }

  async function drainLiveBuffer(client: HubClient): Promise<void> {
    if (client.draining || client.replaying) return;
    client.draining = true;
    try {
      while (client.socket.readyState === WebSocket.OPEN) {
        for (const seq of client.liveBuffer.keys()) {
          if (seq <= client.lastSeq) client.liveBuffer.delete(seq);
        }
        const next = [...client.liveBuffer.values()]
          .filter((message) => message.seq > client.lastSeq)
          .sort((left, right) => left.seq - right.seq)[0];
        if (!next) break;

        if (next.seq > client.lastSeq + 1) {
          let cursor = client.lastSeq;
          while (cursor < next.seq - 1) {
            const page = await source.getReplayPage(
              client.matchId,
              cursor,
              next.seq - 1,
              replayPageSize,
            );
            if (page.length === 0) {
              closeClient(client, 1011, "Live sequence gap");
              return;
            }
            for (const missing of page) {
              if (missing.seq <= cursor || missing.seq >= next.seq) continue;
              if (missing.seq !== cursor + 1) {
                closeClient(client, 1011, "Live sequence gap");
                return;
              }
              if (!send(client, missing)) return;
              cursor = missing.seq;
            }
          }
          continue;
        }

        client.liveBuffer.delete(next.seq);
        if (!send(client, next)) return;
      }
    } finally {
      client.draining = false;
      flushLeaderboard(client);
      if (
        client.liveBuffer.size > 0 &&
        !client.replaying &&
        client.socket.readyState === WebSocket.OPEN
      ) {
        void drainLiveBuffer(client);
      }
    }
  }

  function flushLeaderboard(client: HubClient): void {
    if (client.replaying || client.draining || !client.pendingLeaderboard) return;
    const message = client.pendingLeaderboard;
    client.pendingLeaderboard = null;
    sendLeaderboard(client, message);
  }

  function sendLeaderboard(client: HubClient, message: LeaderboardMessage): void {
    if (client.socket.readyState !== WebSocket.OPEN) {
      removeClient(client);
      return;
    }
    if (client.socket.bufferedAmount > maxBufferedBytes) {
      closeClient(client, 1013, "Client is too slow; reconnect to refresh leaderboard");
      return;
    }
    try {
      client.socket.send(JSON.stringify(message), (error) => {
        if (error) closeClient(client, 1011, "Leaderboard delivery failed");
      });
    } catch {
      closeClient(client, 1011, "Leaderboard delivery failed");
    }
  }

  function sendChat(client: HubClient, message: ChatMessageEvent): void {
    if (client.socket.readyState !== WebSocket.OPEN) {
      removeClient(client);
      return;
    }
    if (client.socket.bufferedAmount > maxBufferedBytes) {
      closeClient(client, 1013, "Client is too slow; reconnect to retrieve chat history");
      return;
    }
    try {
      client.socket.send(JSON.stringify(message), (error) => {
        if (error) closeClient(client, 1011, "Chat delivery failed");
      });
    } catch {
      closeClient(client, 1011, "Chat delivery failed");
    }
  }

  function sendCommentary(client: HubClient, message: CommentaryEvent): void {
    if (client.socket.readyState !== WebSocket.OPEN) {
      removeClient(client);
      return;
    }
    if (client.socket.bufferedAmount > maxBufferedBytes) {
      closeClient(client, 1013, "Client is too slow; reconnect to retrieve commentary");
      return;
    }
    try {
      client.socket.send(JSON.stringify(message), (error) => {
        if (error) closeClient(client, 1011, "Commentary delivery failed");
      });
    } catch {
      closeClient(client, 1011, "Commentary delivery failed");
    }
  }

  async function registerClient(socket: WebSocket, matchId: string, since: number): Promise<void> {
    const client: HubClient = {
      socket,
      matchId,
      lastSeq: since,
      highWater: null,
      replaying: true,
      draining: false,
      alive: true,
      liveBuffer: new Map(),
      pendingLeaderboard: null,
    };
    clients.set(socket, client);
    const subscribers = matchClients.get(matchId) ?? new Set<HubClient>();
    subscribers.add(client);
    matchClients.set(matchId, subscribers);

    socket.on("pong", () => {
      client.alive = true;
    });
    socket.on("message", () => {
      closeClient(client, 1008, "This endpoint is read-only");
    });
    socket.on("close", () => removeClient(client));
    socket.on("error", () => removeClient(client));

    try {
      await replay(client);
    } catch {
      closeClient(client, 1011, "Replay failed");
    }
  }

  async function upgrade(
    request: IncomingMessage,
    socket: import("node:net").Socket,
    head: Buffer,
  ) {
    const requestUrl = new URL(request.url ?? "/", "http://localhost");
    if (requestUrl.pathname !== "/ws") {
      rejectUpgrade(socket, 404, "Not Found");
      return;
    }
    const origin = request.headers.origin;
    if (origin && !allowedOrigins.includes(origin)) {
      rejectUpgrade(socket, 403, "Forbidden");
      return;
    }

    const remoteAddress = request.socket.remoteAddress ?? "unknown";
    if (!allowIp(remoteAddress)) {
      rejectUpgrade(socket, 429, "Too Many Requests");
      return;
    }
    const matchIds = requestUrl.searchParams.getAll("matchId");
    const sinceValues = requestUrl.searchParams.getAll("since");
    const matchId = matchIds[0] ?? "";
    const sinceValue = sinceValues[0] ?? "0";
    if (
      matchIds.length !== 1 ||
      !MATCH_ID_PATTERN.test(matchId) ||
      sinceValues.length > 1 ||
      !/^\d{1,16}$/.test(sinceValue)
    ) {
      rejectUpgrade(socket, 400, "Bad Request");
      return;
    }

    const since = Number(sinceValue);
    if (!Number.isSafeInteger(since)) {
      rejectUpgrade(socket, 400, "Bad Request");
      return;
    }

    if (clients.size + pendingConnections >= maxConnections) {
      rejectUpgrade(socket, 503, "Service Unavailable");
      return;
    }
    if (
      (matchClients.get(matchId)?.size ?? 0) + (pendingPerMatch.get(matchId) ?? 0) >=
      maxConnectionsPerMatch
    ) {
      rejectUpgrade(socket, 503, "Service Unavailable");
      return;
    }

    pendingConnections += 1;
    pendingPerMatch.set(matchId, (pendingPerMatch.get(matchId) ?? 0) + 1);
    let reservationReleased = false;
    const releaseReservation = () => {
      if (reservationReleased) return;
      reservationReleased = true;
      pendingConnections -= 1;
      const remaining = (pendingPerMatch.get(matchId) ?? 1) - 1;
      if (remaining === 0) pendingPerMatch.delete(matchId);
      else pendingPerMatch.set(matchId, remaining);
    };

    try {
      if (!(await source.matchExists(matchId))) {
        releaseReservation();
        rejectUpgrade(socket, 404, "Not Found");
        return;
      }
    } catch {
      releaseReservation();
      rejectUpgrade(socket, 503, "Service Unavailable");
      return;
    }

    if (socket.destroyed) {
      releaseReservation();
      return;
    }
    try {
      wss.handleUpgrade(request, socket, head, (webSocket) => {
        releaseReservation();
        void registerClient(webSocket, matchId, since);
      });
    } catch {
      releaseReservation();
      rejectUpgrade(socket, 400, "Bad Request");
    }
  }

  const onUpgrade = (request: IncomingMessage, socket: import("node:net").Socket, head: Buffer) => {
    void upgrade(request, socket, head).catch(() =>
      rejectUpgrade(socket, 500, "Internal Server Error"),
    );
  };
  server.on("upgrade", onUpgrade);

  const heartbeat = setInterval(() => {
    for (const client of clients.values()) {
      if (!client.alive) {
        client.socket.terminate();
        removeClient(client);
        continue;
      }
      client.alive = false;
      if (client.socket.readyState === WebSocket.OPEN) client.socket.ping();
      else removeClient(client);
    }
  }, heartbeatIntervalMs);
  heartbeat.unref();

  return {
    publishBall(message) {
      const previous = lastLiveSequence.get(message.matchId) ?? 0;
      if (message.seq <= previous) return;
      lastLiveSequence.set(message.matchId, message.seq);

      const subscribers = matchClients.get(message.matchId);
      if (!subscribers) return;
      for (const client of [...subscribers]) {
        if (message.seq <= client.lastSeq) continue;
        if (client.replaying) {
          if (client.highWater !== null && message.seq <= client.highWater) continue;
          if (client.liveBuffer.size >= maxReplayBuffer) {
            closeClient(client, 1013, "Replay buffer full; reconnect to replay");
            continue;
          }
          client.liveBuffer.set(message.seq, message);
          continue;
        }
        client.liveBuffer.set(message.seq, message);
        if (client.liveBuffer.size > maxReplayBuffer) {
          closeClient(client, 1013, "Client is too slow; reconnect to replay");
          continue;
        }
        void drainLiveBuffer(client);
      }
    },
    publishLeaderboard(message) {
      const subscribers = matchClients.get(message.matchId);
      if (!subscribers) return;
      for (const client of [...subscribers]) {
        if (client.replaying || client.draining) {
          client.pendingLeaderboard = message;
        } else {
          sendLeaderboard(client, message);
        }
      }
    },
    publishChat(message) {
      const subscribers = matchClients.get(message.matchId);
      if (!subscribers) return;
      for (const client of [...subscribers]) sendChat(client, message);
    },
    publishCommentary(message) {
      const subscribers = matchClients.get(message.matchId);
      if (!subscribers) return;
      for (const client of [...subscribers]) sendCommentary(client, message);
    },
    close() {
      clearInterval(heartbeat);
      server.off("upgrade", onUpgrade);
      for (const client of [...clients.values()]) {
        closeClient(client, 1001, "Server shutting down");
      }
      return new Promise<void>((resolve) => {
        wss.close(() => resolve());
      });
    },
    connectionCount() {
      return clients.size;
    },
    connectionCountForMatch(matchId) {
      return matchClients.get(matchId)?.size ?? 0;
    },
  };
}
