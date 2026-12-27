import type { QueryResultRow } from "pg";
import type { MatchDatabase } from "../database/matches.js";
import type { ModerationResult } from "./chat-moderation.js";

export type ChatModerationStatus = "approved_gemini" | "approved_fallback";

export interface ChatMessage {
  id: string;
  matchId: string;
  userId: string;
  name: string;
  text: string;
  createdAt: Date;
}

export interface ChatHistoryPage {
  messages: ChatMessage[];
  hasMore: boolean;
  nextCursor: string | null;
}

export class ChatError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
  }
}

interface MatchRow extends QueryResultRow {
  id: string;
}

interface RateLimitRow extends QueryResultRow {
  message_count: number;
  oldest_attempt: Date | null;
}

interface MessageRateLimitRow extends QueryResultRow {
  message_count: number;
  oldest_message: Date | null;
}

interface ChatRow extends QueryResultRow {
  id: string;
  match_id: string;
  user_id: string;
  name: string;
  text: string;
  created_at: Date;
}

export function sanitizeChatText(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/\p{Cc}/gu, "")
    .replace(/[\u202A-\u202E\u2066-\u2069]/g, "")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/[<>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function sanitizeChatName(name: string): string {
  return sanitizeChatText(name).slice(0, 100) || "Fan";
}

function mapChatRow(row: ChatRow): ChatMessage {
  return {
    id: row.id,
    matchId: row.match_id,
    userId: row.user_id,
    name: sanitizeChatName(row.name),
    text: row.text,
    createdAt: row.created_at,
  };
}

async function reserveChatAttempt(database: MatchDatabase, userId: string): Promise<void> {
  const client = await database.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended('krikbuzz-chat:' || $1, 0))",
      [userId],
    );
    await client.query(
      `DELETE FROM chat_rate_limit_events
       WHERE user_id = $1
         AND attempted_at <= clock_timestamp() - INTERVAL '10 seconds'`,
      [userId],
    );
    const rateLimit = await client.query<RateLimitRow>(
      `SELECT COUNT(*)::integer AS message_count, MIN(attempted_at) AS oldest_attempt
       FROM chat_rate_limit_events
       WHERE user_id = $1
         AND attempted_at > clock_timestamp() - INTERVAL '10 seconds'`,
      [userId],
    );
    const count = rateLimit.rows[0]?.message_count ?? 0;
    if (count >= 5) {
      const oldest = rateLimit.rows[0]?.oldest_attempt;
      const retryAfterSeconds = oldest
        ? Math.max(1, Math.ceil((oldest.getTime() + 10_000 - Date.now()) / 1_000))
        : 10;
      throw new ChatError("rate_limited", "Message rate limit exceeded", 429, retryAfterSeconds);
    }

    await client.query("INSERT INTO chat_rate_limit_events (user_id) VALUES ($1)", [userId]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function submitChatMessage(
  database: MatchDatabase,
  userId: string,
  name: string,
  matchId: string,
  text: string,
  moderate: (text: string) => Promise<ModerationResult>,
): Promise<ChatMessage> {
  const cleanText = sanitizeChatText(text);
  if (!cleanText || cleanText.length > 500) {
    throw new ChatError("validation_error", "Message text must contain 1 to 500 characters", 400);
  }

  const matchExists = await database.query<MatchRow>("SELECT id FROM matches WHERE id = $1", [
    matchId,
  ]);
  if (matchExists.rows.length === 0) {
    throw new ChatError("match_not_found", "Match not found", 404);
  }

  await reserveChatAttempt(database, userId);
  const moderation = await moderate(cleanText);
  if (moderation.action === "block") {
    throw new ChatError("message_blocked", "Message was blocked by moderation", 422);
  }
  const moderationStatus: ChatModerationStatus =
    moderation.source === "gemini" ? "approved_gemini" : "approved_fallback";

  const client = await database.connect();
  try {
    await client.query("BEGIN");
    const lockedMatch = await client.query<MatchRow>(
      "SELECT id FROM matches WHERE id = $1 FOR KEY SHARE",
      [matchId],
    );
    if (lockedMatch.rows.length === 0) {
      throw new ChatError("match_not_found", "Match not found", 404);
    }

    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended('krikbuzz-chat:' || $1, 0))",
      [userId],
    );
    const inserted = await client.query<ChatRow>(
      `INSERT INTO chat_messages (match_id, user_id, text, moderation_status)
       VALUES ($1, $2, $3, $4)
       RETURNING id, match_id, user_id, text, created_at`,
      [matchId, userId, cleanText, moderationStatus],
    );
    const row = inserted.rows[0];
    if (!row) throw new Error("Chat message insert returned no row");

    const recentMessages = await client.query<MessageRateLimitRow>(
      `SELECT COUNT(*)::integer AS message_count, MIN(created_at) AS oldest_message
       FROM chat_messages
       WHERE user_id = $1
         AND created_at > clock_timestamp() - INTERVAL '10 seconds'`,
      [userId],
    );
    const count = recentMessages.rows[0]?.message_count ?? 0;
    if (count > 5) {
      const oldest = recentMessages.rows[0]?.oldest_message;
      const retryAfterSeconds = oldest
        ? Math.max(1, Math.ceil((oldest.getTime() + 10_000 - Date.now()) / 1_000))
        : 10;
      throw new ChatError("rate_limited", "Message rate limit exceeded", 429, retryAfterSeconds);
    }

    await client.query("COMMIT");
    return mapChatRow({ ...row, name: sanitizeChatName(name) });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function getChatHistory(
  database: MatchDatabase,
  matchId: string,
  limit: number,
  before?: string,
): Promise<ChatHistoryPage | null> {
  const matchExists = await database.query<MatchRow>("SELECT id FROM matches WHERE id = $1", [
    matchId,
  ]);
  if (matchExists.rows.length === 0) return null;

  if (before) {
    const cursorExists = await database.query(
      "SELECT 1 FROM chat_messages WHERE id = $1 AND match_id = $2",
      [before, matchId],
    );
    if (cursorExists.rows.length === 0) {
      throw new ChatError("invalid_cursor", "Chat cursor does not belong to this match", 400);
    }
  }

  const result = await database.query<ChatRow>(
    `SELECT message.id, message.match_id, message.user_id, users.name, message.text,
            message.created_at
     FROM chat_messages AS message
     JOIN users ON users.id = message.user_id
     WHERE message.match_id = $1
       AND (
         $2::uuid IS NULL
         OR (message.created_at, message.id) < (
           SELECT cursor_message.created_at, cursor_message.id
           FROM chat_messages AS cursor_message
           WHERE cursor_message.id = $2::uuid AND cursor_message.match_id = $1
         )
       )
     ORDER BY message.created_at DESC, message.id DESC
     LIMIT $3`,
    [matchId, before ?? null, limit + 1],
  );

  const hasMore = result.rows.length > limit;
  const page = result.rows.slice(0, limit);
  const chronological = page.reverse().map(mapChatRow);
  return {
    messages: chronological,
    hasMore,
    nextCursor: hasMore ? (chronological[0]?.id ?? null) : null,
  };
}
