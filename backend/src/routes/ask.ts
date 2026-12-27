import { Router } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import { z } from "zod";
import type { MatchDatabase } from "../database/matches.js";
import { authenticate, sendAuthError } from "../middleware/auth.js";
import { answerMatchQuestion, AskMatchError } from "../services/ask-match.js";

const matchIdSchema = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[a-zA-Z0-9_-]+$/);
const questionSchema = z
  .object({
    question: z.string().trim().min(1).max(500),
  })
  .strict();

export interface AskRouterOptions {
  answer?: (database: MatchDatabase, matchId: string, question: string) => Promise<string>;
  windowMs?: number;
  limit?: number;
}

export function createAskRouter(database: MatchDatabase, options: AskRouterOptions = {}): Router {
  const router = Router();
  const askLimiter = rateLimit({
    windowMs: options.windowMs ?? 60_000,
    limit: options.limit ?? 10,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    keyGenerator: (request) => request.authUser?.id ?? ipKeyGenerator(request.ip ?? "unknown"),
    handler: (_request, response) => {
      sendAuthError(response, 429, "rate_limited", "Ask the Match rate limit exceeded");
    },
  });

  router.post("/:id/ask", authenticate(database), askLimiter, async (request, response) => {
    const matchId = matchIdSchema.safeParse(request.params.id);
    const input = questionSchema.safeParse(request.body);
    if (!matchId.success || !input.success) {
      const details = input.success
        ? undefined
        : input.error.issues.map((issue) => ({
            field: issue.path.join("."),
            message: issue.message,
          }));
      sendAuthError(response, 400, "validation_error", "Invalid match question", details);
      return;
    }

    try {
      const answer = await (options.answer ?? answerMatchQuestion)(
        database,
        matchId.data,
        input.data.question,
      );
      response.status(200).json({ answer });
    } catch (error) {
      if (error instanceof AskMatchError) {
        sendAuthError(response, error.status, error.code, error.message);
        return;
      }
      sendAuthError(response, 500, "internal_error", "Question could not be answered");
    }
  });

  return router;
}
