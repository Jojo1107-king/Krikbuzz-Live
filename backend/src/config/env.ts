import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import dotenv from "dotenv";
import { randomBytes } from "node:crypto";

const envFile = resolve(dirname(fileURLToPath(import.meta.url)), "../../.env");
const developmentJwtSecret = randomBytes(48).toString("hex");

if (existsSync(envFile)) {
  dotenv.config({ path: envFile });
}

export function requireDatabaseUrl(): string {
  const databaseUrl = process.env.DATABASE_URL?.trim();

  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required");
  }

  return databaseUrl;
}

export const serverConfig = {
  port: Number.parseInt(process.env.PORT ?? "4000", 10),
  nodeEnv: process.env.NODE_ENV ?? "development",
};

export function getTrustProxy(): boolean | number {
  if (process.env.NODE_ENV !== "production") return false;
  const configured = process.env.TRUST_PROXY_HOPS?.trim();
  if (!configured) return 1;
  const hops = Number.parseInt(configured, 10);
  if (!Number.isInteger(hops) || hops < 0) {
    throw new Error("TRUST_PROXY_HOPS must be a non-negative integer");
  }
  return hops;
}

export function validateProductionEnvironment(): void {
  if (process.env.NODE_ENV !== "production") return;

  const required = ["DATABASE_URL", "JWT_SECRET", "FRONTEND_URL"];
  const missing = required.filter((name) => !process.env[name]?.trim());
  if (missing.length > 0) {
    throw new Error(`Missing required production environment variables: ${missing.join(", ")}`);
  }

  const jwtSecret = process.env.JWT_SECRET?.trim();
  if (
    !jwtSecret ||
    jwtSecret.length < 32 ||
    jwtSecret === "replace-with-a-long-random-secret-at-least-32-characters"
  ) {
    throw new Error("JWT_SECRET must contain at least 32 characters in production");
  }

  const port = serverConfig.port;
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error("PORT must be a valid TCP port in production");
  }

  for (const origin of process.env.FRONTEND_URL!.split(",")) {
    try {
      const url = new URL(origin.trim());
      if (!["https:"].includes(url.protocol)) {
        throw new Error("Production frontend origins must use HTTPS");
      }
    } catch {
      throw new Error("FRONTEND_URL contains an invalid production origin: HTTPS is required");
    }
  }
}

export function requireJwtSecret(): string {
  const secret = process.env.JWT_SECRET?.trim();

  if (secret && secret !== "replace-with-a-long-random-secret") {
    return secret;
  }

  if (process.env.NODE_ENV === "production") {
    throw new Error("JWT_SECRET is required in production");
  }

  return developmentJwtSecret;
}

export function getJwtExpiresIn(): string {
  return process.env.JWT_EXPIRES_IN?.trim() || "7d";
}
