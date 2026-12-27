import { resolve } from "node:path";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import cors from "cors";
import express from "express";
import helmet from "helmet";
import { getTrustProxy, serverConfig, validateProductionEnvironment } from "./config/env.js";
import { checkDatabaseHealth, closeDatabasePool, pool } from "./database/pool.js";
import { runMigrations } from "./database/migrate.js";
import { createAuthRouter } from "./routes/auth.js";
import { authenticate, authorize } from "./middleware/auth.js";
import { bootstrapDevelopmentAdmin } from "./services/admin-bootstrap.js";
import type { AuthDatabase } from "./services/auth.js";
import type { Pool } from "pg";
import { createMatchesRouter } from "./routes/matches.js";
import { createPredictionsRouter } from "./routes/predictions.js";
import { startDemoSimulator, type DemoSimulatorHandle } from "./simulator/demo-simulator.js";
import type { MatchDatabase } from "./database/matches.js";
import { createWebSocketHub } from "./websocket/hub.js";
import { createPostgresRealtimeSource } from "./websocket/postgres-source.js";
import { toBallMessage } from "./websocket/serialize.js";
import { getLeaderboard } from "./services/predictions.js";
import { createChatRouter } from "./routes/chat.js";
import { createAskRouter, type AskRouterOptions } from "./routes/ask.js";
import { createCommentaryService } from "./services/commentary.js";
import type { ChatMessageEvent } from "./websocket/types.js";

export interface AppOptions {
  moderateChat?: (
    text: string,
  ) => Promise<{ action: "allow" | "block"; source: "gemini" | "fallback" }>;
  publishChat?: (event: ChatMessageEvent) => void;
  ask?: AskRouterOptions;
}

export function createApp(
  database: AuthDatabase & MatchDatabase & Pick<Pool, "query">,
  options: AppOptions = {},
): express.Express {
  const app = express();

  app.set("trust proxy", getTrustProxy());
  app.disable("x-powered-by");
  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: "same-origin" },
      referrerPolicy: { policy: "no-referrer" },
    }),
  );
  const allowedOrigins = (process.env.FRONTEND_URL ?? "http://localhost:5173")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
  app.use(
    cors({
      origin(origin, callback) {
        if (!origin || allowedOrigins.includes(origin)) {
          callback(null, true);
          return;
        }
        callback(null, false);
      },
      methods: ["GET", "POST", "OPTIONS"],
      allowedHeaders: ["Authorization", "Content-Type"],
      maxAge: 600,
    }),
  );
  app.use(express.json({ limit: "100kb" }));
  app.use("/api/auth", createAuthRouter(database));
  app.use(
    "/api/matches",
    createChatRouter(database, {
      moderate: options.moderateChat,
      publishChat: options.publishChat,
    }),
  );
  app.use("/api/matches", createAskRouter(database, options.ask));
  app.use("/api/matches", createPredictionsRouter(database));
  app.use("/api/matches", createMatchesRouter(database));

  app.get("/api/health", async (_request, response) => {
    const health = await checkDatabaseHealth(database);
    response.status(health.ok ? 200 : 503).json({
      status: health.ok ? "ok" : "degraded",
    });
  });

  app.get("/api/health/database", async (_request, response) => {
    const health = await checkDatabaseHealth(database);
    response.status(health.ok ? 200 : 503).json(health);
  });

  app.get("/api/admin/check", authenticate(database), authorize("admin"), (_request, response) => {
    response.status(200).json({
      status: "admin",
    });
  });

  app.use((_request, response) => {
    response.status(404).json({
      error: {
        code: "not_found",
        message: "Route not found",
      },
    });
  });

  return app;
}

let activeChatPublisher: ((event: ChatMessageEvent) => void) | undefined;
export const app = createApp(pool, {
  publishChat: (event) => activeChatPublisher?.(event),
});

const isMainModule =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isMainModule) {
  validateProductionEnvironment();
  runMigrations()
    .then(() => bootstrapDevelopmentAdmin(pool))
    .then(async () => {
      const httpServer = createServer(app);
      const allowedOrigins = (process.env.FRONTEND_URL ?? "http://localhost:5173")
        .split(",")
        .map((origin) => origin.trim())
        .filter(Boolean);
      const hub = createWebSocketHub(httpServer, createPostgresRealtimeSource(pool), {
        allowedOrigins,
      });
      activeChatPublisher = (event) => hub.publishChat(event);
      const commentary = createCommentaryService(pool, {
        publish: (event) => hub.publishCommentary(event),
      });
      commentary.start();
      const simulator: DemoSimulatorHandle | null = await startDemoSimulator(pool, {
        onDelivery: (delivery) => {
          hub.publishBall(toBallMessage("demo", delivery));
          commentary.wake();
          if (delivery.scoredPredictions > 0) {
            void getLeaderboard(pool, "demo")
              .then((leaderboard) => {
                if (leaderboard) {
                  hub.publishLeaderboard({
                    type: "leaderboard",
                    matchId: "demo",
                    leaderboard,
                    updatedAt: new Date().toISOString(),
                  });
                }
              })
              .catch(() => {
                console.error(JSON.stringify({ event: "leaderboard_publish_error" }));
              });
          }
        },
        onError: (error) => {
          const message = error instanceof Error ? error.message : "Simulator delivery failed";
          console.error(JSON.stringify({ event: "simulator_error", message }));
        },
      });
      if (!simulator) {
        console.log(JSON.stringify({ event: "simulator_already_running" }));
      }

      httpServer.listen(serverConfig.port, () => {
        console.log(
          JSON.stringify({
            event: "server_started",
            port: serverConfig.port,
          }),
        );
      });

      let shutdownStarted = false;
      const shutdown = async (signal: string) => {
        if (shutdownStarted) return;
        shutdownStarted = true;
        console.log(JSON.stringify({ event: "server_shutdown", signal }));
        const forceExit = setTimeout(() => process.exit(1), 10_000);
        forceExit.unref();
        try {
          await simulator?.stop();
          await commentary.stop();
          await hub.close();
          await new Promise<void>((resolve) => httpServer.close(() => resolve()));
          await closeDatabasePool();
          clearTimeout(forceExit);
          process.exit(0);
        } catch {
          clearTimeout(forceExit);
          process.exit(1);
        }
      };

      process.once("SIGINT", () => void shutdown("SIGINT"));
      process.once("SIGTERM", () => void shutdown("SIGTERM"));
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : "Startup failed";
      console.error(JSON.stringify({ error: message }));
      void closeDatabasePool();
      process.exitCode = 1;
    });
}
