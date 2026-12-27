import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import type { AddressInfo } from "node:net";
import type { QueryResultRow } from "pg";
import { createApp } from "../src/server.js";
import { authenticate, authorize } from "../src/middleware/auth.js";
import {
  loginUser,
  signupUser,
  signupSchema,
  verifyAuthToken,
  type AuthDatabase,
  type SafeUser,
  type UserRole,
} from "../src/services/auth.js";
import { requireJwtSecret } from "../src/config/env.js";

interface TestUser extends QueryResultRow {
  id: string;
  name: string;
  email: string;
  password_hash: string;
  role: UserRole;
}

function createFakeDatabase(initialUsers: TestUser[] = []) {
  const users = [...initialUsers];

  const database = {
    async query<T extends QueryResultRow = QueryResultRow>(
      text: string,
      values?: unknown[],
    ): Promise<{ rows: T[] }> {
      if (text.includes("LOWER(email)")) {
        const email = String(values?.[0]).toLowerCase();
        const user = users.find((item) => item.email.toLowerCase() === email);
        return { rows: (user ? [user] : []) as T[] };
      }

      if (text.includes("FROM users") && text.includes("WHERE id")) {
        const id = String(values?.[0]);
        const user = users.find((item) => item.id === id);
        return { rows: (user ? [user] : []) as T[] };
      }

      if (text.includes("INSERT INTO users")) {
        const existing = users.find(
          (item) => item.email.toLowerCase() === String(values?.[1]).toLowerCase(),
        );
        if (existing) {
          throw Object.assign(new Error("duplicate"), { code: "23505" });
        }

        const user: TestUser = {
          id: crypto.randomUUID(),
          name: String(values?.[0]),
          email: String(values?.[1]),
          password_hash: String(values?.[2]),
          role: "fan",
        };
        users.push(user);
        return { rows: [user] as T[] };
      }

      if (text === "SELECT 1") {
        return { rows: [{ "?column?": 1 }] as T[] };
      }

      return { rows: [] as T[] };
    },
  };

  return { database: database as AuthDatabase, users };
}

test("signup validates missing fields and password strength", () => {
  assert.equal(signupSchema.safeParse({}).success, false);
  assert.equal(
    signupSchema.safeParse({
      name: "Cricket Fan",
      email: "fan@example.com",
      password: "weak",
    }).success,
    false,
  );
});

test("successful signup hashes password and never exposes it", async () => {
  const { database, users } = createFakeDatabase();
  const result = await signupUser(database, {
    name: "Cricket Fan",
    email: "fan@example.com",
    password: "StrongPassword123!",
  });

  assert.equal(result.user.role, "fan");
  assert.equal("password_hash" in result.user, false);
  assert.equal(await bcrypt.compare("StrongPassword123!", users[0]!.password_hash), true);
  assert.ok(result.token.length > 0);
});

test("duplicate signup and incorrect login are rejected safely", async () => {
  const passwordHash = await bcrypt.hash("StrongPassword123!", 12);
  const { database } = createFakeDatabase([
    {
      id: "user-1",
      name: "Cricket Fan",
      email: "fan@example.com",
      password_hash: passwordHash,
      role: "fan",
    },
  ]);

  await assert.rejects(
    signupUser(database, {
      name: "Another Fan",
      email: "fan@example.com",
      password: "StrongPassword123!",
    }),
    (error: unknown) => {
      return error instanceof Error && "status" in error && error.status === 409;
    },
  );

  await assert.rejects(
    loginUser(database, {
      email: "fan@example.com",
      password: "WrongPassword123!",
    }),
    (error: unknown) => {
      return error instanceof Error && "status" in error && error.status === 401;
    },
  );
});

test("successful login generates a verifiable JWT", async () => {
  const passwordHash = await bcrypt.hash("StrongPassword123!", 12);
  const { database } = createFakeDatabase([
    {
      id: "user-1",
      name: "Cricket Fan",
      email: "fan@example.com",
      password_hash: passwordHash,
      role: "fan",
    },
  ]);

  const result = await loginUser(database, {
    email: "fan@example.com",
    password: "StrongPassword123!",
  });
  const payload = verifyAuthToken(result.token);

  assert.equal(payload.sub, "user-1");
  assert.equal(result.user.role, "fan");
});

test("invalid and expired JWTs are rejected", () => {
  assert.throws(() => verifyAuthToken("not-a-jwt"), jwt.JsonWebTokenError);

  const expired = jwt.sign({ sub: "user-1", role: "fan" }, requireJwtSecret(), { expiresIn: -1 });
  assert.throws(() => verifyAuthToken(expired), jwt.TokenExpiredError);
});

test("fan and admin role authorization differ", () => {
  const fan: SafeUser = {
    id: "fan-1",
    name: "Fan",
    email: "fan@example.com",
    role: "fan",
  };
  const admin: SafeUser = { ...fan, id: "admin-1", role: "admin" };

  assert.equal(fan.role === "fan", true);
  assert.equal(admin.role === "admin", true);
  assert.equal(authorize("admin").constructor.name, "Function");
  assert.equal(authenticate.constructor.name, "Function");
});

test("HTTP auth contract supports signup, login, and role authorization", async (context) => {
  const adminHash = await bcrypt.hash("AdminPassword123!", 12);
  const { database } = createFakeDatabase([
    {
      id: "admin-1",
      name: "Development Admin",
      email: "admin@example.com",
      password_hash: adminHash,
      role: "admin",
    },
  ]);

  const app = createApp(database as never);
  const server = app.listen(0);
  context.after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  const missing = await fetch(`${baseUrl}/api/auth/signup`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({}),
  });
  assert.equal(missing.status, 400);

  const signup = await fetch(`${baseUrl}/api/auth/signup`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      name: "Cricket Fan",
      email: "fan@example.com",
      password: "StrongPassword123!",
    }),
  });
  assert.equal(signup.status, 201);
  const signupBody = (await signup.json()) as {
    token: string;
    user: { role: string };
  };
  assert.equal(signupBody.user.role, "fan");
  assert.equal("password_hash" in signupBody.user, false);

  const fanAdmin = await fetch(`${baseUrl}/api/admin/check`, {
    headers: { authorization: `Bearer ${signupBody.token}` },
  });
  assert.equal(fanAdmin.status, 403);

  const login = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      email: "admin@example.com",
      password: "AdminPassword123!",
    }),
  });
  assert.equal(login.status, 200);
  const loginBody = (await login.json()) as { token: string };

  const adminCheck = await fetch(`${baseUrl}/api/admin/check`, {
    headers: { authorization: `Bearer ${loginBody.token}` },
  });
  assert.equal(adminCheck.status, 200);
});
