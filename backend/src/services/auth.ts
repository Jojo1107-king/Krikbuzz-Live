import bcrypt from "bcryptjs";
import jwt, { type JwtPayload, type SignOptions } from "jsonwebtoken";
import type { QueryResultRow } from "pg";
import { z } from "zod";
import { getJwtExpiresIn, requireJwtSecret } from "../config/env.js";

export type UserRole = "fan" | "admin";

export interface SafeUser {
  id: string;
  name: string;
  email: string;
  role: UserRole;
}

export interface AuthDatabase {
  query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<{ rows: T[] }>;
}

interface StoredUser extends QueryResultRow {
  id: string;
  name: string;
  email: string;
  password_hash: string;
  role: UserRole;
}

export const signupSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "Name must be at least 2 characters")
    .max(100, "Name must be at most 100 characters"),
  email: z.string().trim().toLowerCase().email("A valid email address is required").max(320),
  password: z
    .string()
    .min(8, "Password must be at least 8 characters")
    .max(128, "Password must be at most 128 characters")
    .regex(/[a-z]/, "Password must contain a lowercase letter")
    .regex(/[A-Z]/, "Password must contain an uppercase letter")
    .regex(/[0-9]/, "Password must contain a number")
    .regex(/[^A-Za-z0-9]/, "Password must contain a special character"),
});

export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email("A valid email address is required").max(320),
  password: z.string().min(1, "Password is required").max(128),
});

export function toSafeUser(user: {
  id: string;
  name: string;
  email: string;
  role: UserRole;
}): SafeUser {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
  };
}

export function signAuthToken(user: SafeUser): string {
  const options: SignOptions = {
    expiresIn: getJwtExpiresIn() as SignOptions["expiresIn"],
    algorithm: "HS256",
    issuer: "krikbuzz-live",
    audience: "krikbuzz-live-api",
  };

  return jwt.sign(
    {
      sub: user.id,
      role: user.role,
    },
    requireJwtSecret(),
    options,
  );
}

export function verifyAuthToken(token: string): JwtPayload {
  const payload = jwt.verify(token, requireJwtSecret(), {
    algorithms: ["HS256"],
    issuer: "krikbuzz-live",
    audience: "krikbuzz-live-api",
  });

  if (typeof payload === "string" || typeof payload.sub !== "string") {
    throw new jwt.JsonWebTokenError("Invalid token");
  }

  return payload;
}

export async function findUserByEmail(
  database: AuthDatabase,
  email: string,
): Promise<StoredUser | null> {
  const result = await database.query<StoredUser>(
    `SELECT id, name, email, password_hash, role
     FROM users
     WHERE LOWER(email) = LOWER($1)
     LIMIT 1`,
    [email],
  );

  return result.rows[0] ?? null;
}

export async function findUserById(database: AuthDatabase, id: string): Promise<StoredUser | null> {
  const result = await database.query<StoredUser>(
    `SELECT id, name, email, password_hash, role
     FROM users
     WHERE id = $1
     LIMIT 1`,
    [id],
  );

  return result.rows[0] ?? null;
}

export async function signupUser(
  database: AuthDatabase,
  input: z.infer<typeof signupSchema>,
): Promise<{ token: string; user: SafeUser }> {
  const existing = await findUserByEmail(database, input.email);
  if (existing) {
    throw new AuthError("email_in_use", "An account already exists for this email", 409);
  }

  const passwordHash = await bcrypt.hash(input.password, 12);
  let result;

  try {
    result = await database.query<StoredUser>(
      `INSERT INTO users (name, email, password_hash, role)
       VALUES ($1, $2, $3, 'fan')
       RETURNING id, name, email, password_hash, role`,
      [input.name, input.email, passwordHash],
    );
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "23505") {
      throw new AuthError("email_in_use", "An account already exists for this email", 409);
    }
    throw error;
  }

  const stored = result.rows[0];
  if (!stored) {
    throw new Error("User insert returned no result");
  }

  const user = toSafeUser(stored);
  return { token: signAuthToken(user), user };
}

export async function loginUser(
  database: AuthDatabase,
  input: z.infer<typeof loginSchema>,
): Promise<{ token: string; user: SafeUser }> {
  const stored = await findUserByEmail(database, input.email);
  if (!stored) {
    throw new AuthError("invalid_credentials", "Invalid email or password", 401);
  }

  const passwordMatches = await bcrypt.compare(input.password, stored.password_hash);
  if (!passwordMatches) {
    throw new AuthError("invalid_credentials", "Invalid email or password", 401);
  }

  const user = toSafeUser(stored);
  return { token: signAuthToken(user), user };
}

export class AuthError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}
