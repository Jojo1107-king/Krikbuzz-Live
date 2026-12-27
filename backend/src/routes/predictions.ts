import { Router } from "express";
import { z } from "zod";
import { authenticate, sendAuthError } from "../middleware/auth.js";
import type { MatchDatabase } from "../database/matches.js";
import { getLeaderboard, PredictionError, submitPrediction } from "../services/predictions.js";

const matchIdSchema = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[a-zA-Z0-9_-]+$/);

const predictionSchema = z
  .object({
    innings: z.number().int().min(1),
    over: z.number().int().min(1),
    bucket: z.enum(["0-5", "6-10", "11+"]),
  })
  .strict();

export function createPredictionsRouter(database: MatchDatabase): Router {
  const router = Router();

  router.get("/:id/leaderboard", async (request, response) => {
    const matchId = matchIdSchema.safeParse(request.params.id);
    if (!matchId.success) {
      sendAuthError(response, 400, "validation_error", "Invalid match ID");
      return;
    }

    try {
      const leaderboard = await getLeaderboard(database, matchId.data);
      if (!leaderboard) {
        sendAuthError(response, 404, "match_not_found", "Match not found");
        return;
      }
      response.status(200).json({ leaderboard });
    } catch {
      sendAuthError(response, 500, "internal_error", "Leaderboard could not be loaded");
    }
  });

  router.post("/:id/predictions", authenticate(database), async (request, response) => {
    const matchId = matchIdSchema.safeParse(request.params.id);
    const prediction = predictionSchema.safeParse(request.body);
    if (!matchId.success || !prediction.success) {
      const details = prediction.success
        ? undefined
        : prediction.error.issues.map((issue) => ({
            field: issue.path.join("."),
            message: issue.message,
          }));
      sendAuthError(response, 400, "validation_error", "Invalid prediction", details);
      return;
    }

    try {
      const result = await submitPrediction(
        database,
        request.authUser!.id,
        matchId.data,
        prediction.data,
      );
      response.status(201).json({ prediction: result });
    } catch (error) {
      if (error instanceof PredictionError) {
        sendAuthError(response, error.status, error.code, error.message);
        return;
      }
      sendAuthError(response, 500, "internal_error", "Prediction could not be submitted");
    }
  });

  return router;
}
