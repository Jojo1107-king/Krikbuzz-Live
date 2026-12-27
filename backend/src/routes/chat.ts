import { Router } from "express";
import { z } from "zod";
import type { MatchDatabase } from "../database/matches.js";
import { authenticate, sendAuthError } from "../middleware/auth.js";
import { ChatError, getChatHistory, submitChatMessage } from "../services/chat.js";
import { moderateChatText } from "../services/chat-moderation.js";
import type { ChatMessageEvent } from "../websocket/types.js";

const matchIdSchema = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[a-zA-Z0-9_-]+$/);
const chatRequestSchema = z
  .object({
    text: z.string().trim().min(1).max(500),
  })
  .strict();
const limitSchema = z.coerce.number().int().min(1).max(100);
const cursorSchema = z.string().uuid();

export interface ChatRouterOptions {
  moderate?: typeof moderateChatText;
  publishChat?: (event: ChatMessageEvent) => void;
}

export function createChatRouter(database: MatchDatabase, options: ChatRouterOptions = {}): Router {
  const router = Router();
  const moderate = options.moderate ?? moderateChatText;

  router.get("/:id/chat", async (request, response) => {
    const matchId = matchIdSchema.safeParse(request.params.id);
    const limit = limitSchema.safeParse(request.query.limit ?? "50");
    const cursorValue = request.query.before;
    const cursor = cursorValue === undefined ? undefined : cursorSchema.safeParse(cursorValue);
    if (!matchId.success || !limit.success || (cursor !== undefined && !cursor.success)) {
      sendAuthError(response, 400, "validation_error", "Invalid match ID or chat pagination");
      return;
    }

    try {
      const page = await getChatHistory(database, matchId.data, limit.data, cursor?.data);
      if (!page) {
        sendAuthError(response, 404, "match_not_found", "Match not found");
        return;
      }
      response.status(200).json(page);
    } catch (error) {
      if (error instanceof ChatError) {
        sendAuthError(response, error.status, error.code, error.message);
        return;
      }
      sendAuthError(response, 500, "internal_error", "Chat history could not be loaded");
    }
  });

  router.post("/:id/chat", authenticate(database), async (request, response) => {
    const matchId = matchIdSchema.safeParse(request.params.id);
    const input = chatRequestSchema.safeParse(request.body);
    if (!matchId.success || !input.success) {
      const details = input.success
        ? undefined
        : input.error.issues.map((issue) => ({
            field: issue.path.join("."),
            message: issue.message,
          }));
      sendAuthError(response, 400, "validation_error", "Invalid chat message", details);
      return;
    }

    try {
      const message = await submitChatMessage(
        database,
        request.authUser!.id,
        request.authUser!.name,
        matchId.data,
        input.data.text,
        moderate,
      );
      options.publishChat?.({
        type: "chat",
        matchId: message.matchId,
        message: {
          id: message.id,
          userId: message.userId,
          name: message.name,
          text: message.text,
          createdAt: message.createdAt.toISOString(),
        },
      });
      response.status(201).json({ message });
    } catch (error) {
      if (error instanceof ChatError) {
        if (error.retryAfterSeconds !== undefined) {
          response.setHeader("Retry-After", error.retryAfterSeconds);
        }
        sendAuthError(response, error.status, error.code, error.message);
        return;
      }
      sendAuthError(response, 500, "internal_error", "Chat message could not be sent");
    }
  });

  return router;
}
