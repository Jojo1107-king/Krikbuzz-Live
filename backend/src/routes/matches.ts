import { Router } from "express";
import { z } from "zod";
import {
  fromDatabaseBall,
  getBalls,
  getMatch,
  getMatches,
  type MatchDatabase,
} from "../database/matches.js";

const matchIdSchema = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[a-zA-Z0-9_-]+$/);
const sinceSchema = z.coerce.number().int().min(0).safe();

export function createMatchesRouter(database: MatchDatabase): Router {
  const router = Router();

  router.get("/", async (_request, response) => {
    try {
      response.status(200).json({ matches: await getMatches(database) });
    } catch {
      response.status(500).json({
        error: { code: "internal_error", message: "Matches could not be loaded" },
      });
    }
  });

  router.get("/:id/balls", async (request, response) => {
    const id = matchIdSchema.safeParse(request.params.id);
    const since = sinceSchema.safeParse(request.query.since ?? 0);
    if (!id.success || !since.success) {
      response.status(400).json({
        error: { code: "validation_error", message: "Invalid match ID or sequence number" },
      });
      return;
    }

    try {
      const match = await getMatch(database, id.data);
      if (!match) {
        response.status(404).json({
          error: { code: "match_not_found", message: "Match not found" },
        });
        return;
      }
      const balls = await getBalls(database, id.data, since.data);
      response.status(200).json({ balls: balls.map(fromDatabaseBall) });
    } catch {
      response.status(500).json({
        error: { code: "internal_error", message: "Balls could not be loaded" },
      });
    }
  });

  router.get("/:id", async (request, response) => {
    const id = matchIdSchema.safeParse(request.params.id);
    if (!id.success) {
      response.status(400).json({
        error: { code: "validation_error", message: "Invalid match ID" },
      });
      return;
    }

    try {
      const match = await getMatch(database, id.data);
      if (!match) {
        response.status(404).json({
          error: { code: "match_not_found", message: "Match not found" },
        });
        return;
      }
      response.status(200).json({ match });
    } catch {
      response.status(500).json({
        error: { code: "internal_error", message: "Match could not be loaded" },
      });
    }
  });

  return router;
}
