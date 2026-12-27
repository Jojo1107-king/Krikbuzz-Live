import bcrypt from "bcryptjs";
import type { AuthDatabase } from "./auth.js";

export async function bootstrapDevelopmentAdmin(database: AuthDatabase): Promise<boolean> {
  if (process.env.NODE_ENV === "production") {
    return false;
  }

  const email = process.env.DEV_ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.DEV_ADMIN_PASSWORD;

  if (!email || !password) {
    return false;
  }
  if (password.length < 12) {
    throw new Error("DEV_ADMIN_PASSWORD must contain at least 12 characters");
  }

  const passwordHash = await bcrypt.hash(password, 12);
  await database.query(
    `INSERT INTO users (name, email, password_hash, role)
     VALUES ('Development Admin', $1, $2, 'admin')
     ON CONFLICT (email) DO UPDATE
     SET password_hash = EXCLUDED.password_hash,
         role = 'admin',
         updated_at = now()`,
    [email, passwordHash],
  );

  return true;
}
