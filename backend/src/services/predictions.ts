import type { PoolClient, QueryResultRow } from "pg";
import type { MatchDatabase } from "../database/matches.js";

export type PredictionBucket = "0-5" | "6-10" | "11+";

export interface PredictionInput {
  innings: number;
  over: number;
  bucket: PredictionBucket;
}

export interface PredictionRecord {
  id: string;
  userId: string;
  matchId: string;
  innings: number;
  over: number;
  predictedBucket: PredictionBucket;
  actualBucket: PredictionBucket | null;
  pointsAwarded: number;
  status: "pending" | "scored";
  createdAt: Date;
  scoredAt: Date | null;
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  name: string;
  totalPoints: number;
  correctPredictions: number;
  totalPredictions: number;
  accuracyPercentage: number;
}

export class PredictionError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

const buckets: PredictionBucket[] = ["0-5", "6-10", "11+"];

export function bucketForRuns(runs: number): PredictionBucket {
  if (!Number.isInteger(runs) || runs < 0) {
    throw new Error("Runs must be a non-negative integer");
  }
  if (runs <= 5) return "0-5";
  if (runs <= 10) return "6-10";
  return "11+";
}

export function pointsForPrediction(predicted: PredictionBucket, actual: PredictionBucket): number {
  if (predicted === actual) return 10;
  return Math.abs(buckets.indexOf(predicted) - buckets.indexOf(actual)) === 1 ? 3 : 0;
}

interface MatchLimitRow extends QueryResultRow {
  overs_per_innings: number;
}

interface PredictionInningsRow extends QueryResultRow {
  innings_number: number;
  legal_balls: number;
  is_complete: boolean;
}

interface InsertedPredictionRow extends QueryResultRow {
  id: string;
  user_id: string;
  match_id: string;
  innings: number;
  over_number: number;
  predicted_bucket: PredictionBucket;
  actual_bucket: PredictionBucket | null;
  points_awarded: number;
  status: "pending" | "scored";
  created_at: Date;
  scored_at: Date | null;
}

interface PendingPredictionRow extends QueryResultRow {
  user_id: string;
  predicted_bucket: PredictionBucket;
  points_awarded: number;
}

function mapPrediction(row: InsertedPredictionRow): PredictionRecord {
  return {
    id: row.id,
    userId: row.user_id,
    matchId: row.match_id,
    innings: Number(row.innings),
    over: Number(row.over_number),
    predictedBucket: row.predicted_bucket,
    actualBucket: row.actual_bucket,
    pointsAwarded: Number(row.points_awarded),
    status: row.status,
    createdAt: row.created_at,
    scoredAt: row.scored_at,
  };
}

export async function submitPrediction(
  database: MatchDatabase,
  userId: string,
  matchId: string,
  input: PredictionInput,
): Promise<PredictionRecord> {
  const client = await database.connect();
  try {
    await client.query("BEGIN");

    const matchResult = await client.query<MatchLimitRow>(
      "SELECT overs_per_innings FROM matches WHERE id = $1 FOR UPDATE",
      [matchId],
    );
    const match = matchResult.rows[0];
    if (!match) {
      throw new PredictionError("match_not_found", "Match not found", 404);
    }

    const inningsResult = await client.query<PredictionInningsRow>(
      `SELECT innings_number, legal_balls, is_complete
       FROM innings
       WHERE match_id = $1 AND innings_number = $2
       FOR UPDATE`,
      [matchId, input.innings],
    );
    const innings = inningsResult.rows[0];
    if (!innings) {
      throw new PredictionError("innings_not_found", "Innings not found", 404);
    }

    const duplicate = await client.query(
      `SELECT 1 FROM predictions
       WHERE user_id = $1 AND match_id = $2 AND innings = $3 AND over_number = $4`,
      [userId, matchId, input.innings, input.over],
    );
    if (duplicate.rows.length > 0) {
      throw new PredictionError("duplicate_prediction", "Prediction already submitted", 409);
    }

    if (input.over > Number(match.overs_per_innings)) {
      throw new PredictionError("invalid_over", "Over is outside this match innings", 400);
    }

    if (innings.is_complete) {
      throw new PredictionError("innings_complete", "Innings has already ended", 409);
    }

    const started = await client.query(
      `SELECT 1 FROM balls
       WHERE match_id = $1 AND innings_number = $2 AND over_number = $3
       LIMIT 1`,
      [matchId, input.innings, input.over],
    );
    if (started.rows.length > 0) {
      throw new PredictionError("over_started", "Predictions are locked once the over starts", 409);
    }

    const nextOver = Math.floor(Number(innings.legal_balls) / 6) + 1;
    if (input.over !== nextOver) {
      throw new PredictionError("not_upcoming_over", "Predict only for the next over", 409);
    }

    const result = await client.query<InsertedPredictionRow>(
      `INSERT INTO predictions (user_id, match_id, innings, over_number, predicted_bucket)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (user_id, match_id, innings, over_number) DO NOTHING
       RETURNING id, user_id, match_id, innings, over_number, predicted_bucket,
                 actual_bucket, points_awarded, status, created_at, scored_at`,
      [userId, matchId, input.innings, input.over, input.bucket],
    );
    const row = result.rows[0];
    if (!row) {
      throw new PredictionError("duplicate_prediction", "Prediction already submitted", 409);
    }

    await client.query(
      `INSERT INTO leaderboard_scores (match_id, user_id, total_predictions)
       VALUES ($1, $2, 1)
       ON CONFLICT (match_id, user_id) DO UPDATE
       SET total_predictions = leaderboard_scores.total_predictions + 1,
           updated_at = now()`,
      [matchId, userId],
    );

    await client.query("COMMIT");
    return mapPrediction(row);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function scoreCompletedOver(
  client: Pick<PoolClient, "query">,
  matchId: string,
  innings: number,
  over: number,
  actualRuns: number,
): Promise<number> {
  const actualBucket = bucketForRuns(actualRuns);
  const result = await client.query<PendingPredictionRow>(
    `UPDATE predictions
     SET actual_bucket = $4::varchar,
         points_awarded = CASE
           WHEN predicted_bucket = $4::varchar THEN 10
           WHEN ABS(
             array_position(ARRAY['0-5', '6-10', '11+']::varchar[], predicted_bucket)
             - array_position(ARRAY['0-5', '6-10', '11+']::varchar[], $4::varchar)
           ) = 1 THEN 3
           ELSE 0
         END,
         status = 'scored',
         scored_at = now()
     WHERE match_id = $1
       AND innings = $2
       AND over_number = $3
       AND status = 'pending'
     RETURNING user_id, predicted_bucket, points_awarded`,
    [matchId, innings, over, actualBucket],
  );

  for (const prediction of result.rows) {
    await client.query(
      `INSERT INTO leaderboard_scores (
         match_id, user_id, total_points, correct_predictions, total_predictions
       )
       VALUES ($1, $2, $3, $4, 1)
       ON CONFLICT (match_id, user_id) DO UPDATE
       SET total_points = leaderboard_scores.total_points + EXCLUDED.total_points,
           correct_predictions = leaderboard_scores.correct_predictions
             + EXCLUDED.correct_predictions,
           updated_at = now()`,
      [
        matchId,
        prediction.user_id,
        Number(prediction.points_awarded),
        Number(prediction.predicted_bucket === actualBucket),
      ],
    );
  }

  return result.rows.length;
}

export async function getLeaderboard(
  database: MatchDatabase,
  matchId: string,
): Promise<LeaderboardEntry[] | null> {
  const exists = await database.query("SELECT 1 FROM matches WHERE id = $1", [matchId]);
  if (exists.rows.length === 0) return null;

  const result = await database.query<{
    rank: number;
    user_id: string;
    name: string;
    total_points: number;
    correct_predictions: number;
    total_predictions: number;
    accuracy_percentage: number;
  }>(
    `SELECT
       ROW_NUMBER() OVER (
         ORDER BY s.total_points DESC,
                  s.correct_predictions DESC,
                  CASE WHEN s.total_predictions = 0 THEN 0
                       ELSE s.correct_predictions::numeric * 100 / s.total_predictions END DESC,
                  s.user_id ASC
       ) AS rank,
       s.user_id,
       u.name,
       s.total_points,
       s.correct_predictions,
       s.total_predictions,
       CASE WHEN s.total_predictions = 0 THEN 0
            ELSE ROUND(s.correct_predictions::numeric * 100 / s.total_predictions, 2) END
         AS accuracy_percentage
     FROM leaderboard_scores s
     JOIN users u ON u.id = s.user_id
     WHERE s.match_id = $1
     ORDER BY rank`,
    [matchId],
  );

  return result.rows.map((row) => ({
    rank: Number(row.rank),
    userId: row.user_id,
    name: row.name,
    totalPoints: Number(row.total_points),
    correctPredictions: Number(row.correct_predictions),
    totalPredictions: Number(row.total_predictions),
    accuracyPercentage: Number(row.accuracy_percentage),
  }));
}
