import type { QueryResultRow } from "pg";
import { oversFromLegalBalls, runRate } from "../services/scoring.js";
import type { MatchDatabase } from "../database/matches.js";
import type { BallMessage, RealtimeDataSource } from "./types.js";

interface MatchStateRow extends QueryResultRow {
  next_seq: string | number;
}

interface ReplayRow extends QueryResultRow {
  id: string;
  match_id: string;
  innings_number: number;
  seq: string | number;
  over_number: number;
  ball_number: number;
  batter: string;
  bowler: string;
  batter_runs: number;
  extras: number;
  total_runs: number;
  wicket: boolean;
  wicket_type: string | null;
  player_out: string | null;
  delivery_type: string;
  legal_delivery: boolean;
  extras_wides: number;
  extras_no_balls: number;
  extras_byes: number;
  extras_leg_byes: number;
  extras_penalty: number;
  created_at: Date;
  batting_team: string;
  score_runs: string | number;
  score_wickets: string | number;
  score_legal_balls: string | number;
  score_wides: string | number;
  score_no_balls: string | number;
  score_byes: string | number;
  score_leg_byes: string | number;
  score_penalty: string | number;
}

export function createPostgresRealtimeSource(database: MatchDatabase): RealtimeDataSource {
  return {
    async matchExists(matchId) {
      const result = await database.query("SELECT 1 FROM matches WHERE id = $1", [matchId]);
      return result.rows.length > 0;
    },

    async getHighWater(matchId) {
      const result = await database.query<MatchStateRow>(
        "SELECT next_seq FROM matches WHERE id = $1",
        [matchId],
      );
      const row = result.rows[0];
      return row ? Number(row.next_seq) - 1 : null;
    },

    async getReplayPage(matchId, afterSeq, throughSeq, limit) {
      const result = await database.query<ReplayRow>(
        `WITH scored_balls AS (
          SELECT
            b.*,
            SUM(b.total_runs) OVER (
              PARTITION BY b.innings_number ORDER BY b.seq ROWS UNBOUNDED PRECEDING
            ) AS score_runs,
            SUM(b.wicket::int) OVER (
              PARTITION BY b.innings_number ORDER BY b.seq ROWS UNBOUNDED PRECEDING
            ) AS score_wickets,
            SUM(b.legal_delivery::int) OVER (
              PARTITION BY b.innings_number ORDER BY b.seq ROWS UNBOUNDED PRECEDING
            ) AS score_legal_balls,
            SUM(b.extras_wides) OVER (
              PARTITION BY b.innings_number ORDER BY b.seq ROWS UNBOUNDED PRECEDING
            ) AS score_wides,
            SUM(b.extras_no_balls) OVER (
              PARTITION BY b.innings_number ORDER BY b.seq ROWS UNBOUNDED PRECEDING
            ) AS score_no_balls,
            SUM(b.extras_byes) OVER (
              PARTITION BY b.innings_number ORDER BY b.seq ROWS UNBOUNDED PRECEDING
            ) AS score_byes,
            SUM(b.extras_leg_byes) OVER (
              PARTITION BY b.innings_number ORDER BY b.seq ROWS UNBOUNDED PRECEDING
            ) AS score_leg_byes,
            SUM(b.extras_penalty) OVER (
              PARTITION BY b.innings_number ORDER BY b.seq ROWS UNBOUNDED PRECEDING
            ) AS score_penalty
          FROM balls b
          WHERE b.match_id = $1 AND b.seq <= $3
        )
        SELECT scored_balls.*, i.batting_team
        FROM scored_balls
        JOIN innings i
          ON i.match_id = scored_balls.match_id
         AND i.innings_number = scored_balls.innings_number
        WHERE scored_balls.seq > $2
        ORDER BY scored_balls.seq ASC
        LIMIT $4`,
        [matchId, afterSeq, throughSeq, limit],
      );

      return result.rows.map(mapReplayRow);
    },
  };
}

function mapReplayRow(row: ReplayRow): BallMessage {
  const runs = Number(row.score_runs);
  const wickets = Number(row.score_wickets);
  const legalBalls = Number(row.score_legal_balls);

  return {
    type: "ball",
    seq: Number(row.seq),
    matchId: row.match_id,
    ball: {
      id: row.id,
      inningsNumber: Number(row.innings_number),
      overNumber: Number(row.over_number),
      ballNumber: Number(row.ball_number),
      batter: row.batter,
      bowler: row.bowler,
      batterRuns: Number(row.batter_runs),
      extras: Number(row.extras),
      totalRuns: Number(row.total_runs),
      wicket: row.wicket,
      wicketType: row.wicket_type,
      playerOut: row.player_out,
      deliveryType: row.delivery_type,
      legalDelivery: row.legal_delivery,
      extrasBreakdown: {
        wides: Number(row.extras_wides),
        noBalls: Number(row.extras_no_balls),
        byes: Number(row.extras_byes),
        legByes: Number(row.extras_leg_byes),
        penalty: Number(row.extras_penalty),
      },
      createdAt: row.created_at.toISOString(),
    },
    score: {
      inningsNumber: Number(row.innings_number),
      battingTeam: row.batting_team,
      runs,
      wickets,
      legalBalls,
      overs: oversFromLegalBalls(legalBalls),
      runRate: runRate(runs, legalBalls),
      extras: {
        wides: Number(row.score_wides),
        noBalls: Number(row.score_no_balls),
        byes: Number(row.score_byes),
        legByes: Number(row.score_leg_byes),
        penalty: Number(row.score_penalty),
      },
    },
  };
}
