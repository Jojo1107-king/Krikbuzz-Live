import type { PoolClient, QueryResultRow } from "pg";
import {
  type Delivery,
  type InningsTotals,
  emptyInningsTotals,
  applyDelivery,
  advanceBattingOrder,
  runRate,
  oversFromLegalBalls,
  validateDelivery,
} from "../services/scoring.js";
import { scoreCompletedOver } from "../services/predictions.js";

export interface MatchDatabase {
  query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<{ rows: T[] }>;
  connect(): Promise<PoolClient>;
}

interface InningsRow extends QueryResultRow {
  match_id: string;
  innings_number: number;
  batting_team: string;
  bowling_team: string;
  runs: number;
  wickets: number;
  legal_balls: number;
  extras_wides: number;
  extras_no_balls: number;
  extras_byes: number;
  extras_leg_byes: number;
  extras_penalty: number;
  is_complete: boolean;
  striker_index: number;
  non_striker_index: number;
}

interface MatchRow extends QueryResultRow {
  id: string;
  home_team: string;
  away_team: string;
  status: string;
  overs_per_innings: number;
  next_seq: string | number;
}

export interface SimulationState extends QueryResultRow {
  id: string;
  next_seq: string | number;
  innings_number: number;
  legal_balls: number;
  wickets: number;
  bowling_team: string;
  striker_index: number;
  non_striker_index: number;
}

interface BallRow extends QueryResultRow {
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
}

export interface PersistedScore {
  inningsNumber: number;
  battingTeam: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  extras: {
    wides: number;
    noBalls: number;
    byes: number;
    legByes: number;
    penalty: number;
  };
}

export type PersistedDelivery = Delivery & {
  id: string;
  createdAt: Date;
  score: PersistedScore;
  scoredPredictions: number;
};

export interface MatchRecord {
  id: string;
  homeTeam: string;
  awayTeam: string;
  status: string;
  oversPerInnings: number;
  innings: Array<
    InningsRow & {
      overs: string;
      runRate: number;
      batters: InningsTotals["batters"];
      bowlers: InningsTotals["bowlers"];
    }
  >;
  currentInnings: MatchRecord["innings"][number] | null;
  nextSeq: number;
}

export const DEMO_MATCH = {
  id: "demo",
  homeTeam: "India",
  awayTeam: "Australia",
  oversPerInnings: 20,
};

export async function ensureMatch(database: MatchDatabase, id = DEMO_MATCH.id): Promise<void> {
  if (id !== DEMO_MATCH.id) return;
  await database.query(
    `INSERT INTO matches (id, home_team, away_team, overs_per_innings)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (id) DO NOTHING`,
    [DEMO_MATCH.id, DEMO_MATCH.homeTeam, DEMO_MATCH.awayTeam, DEMO_MATCH.oversPerInnings],
  );
  await ensureActiveInnings(database, id);
}

export async function ensureActiveInnings(database: MatchDatabase, matchId: string): Promise<void> {
  const client = await database.connect();
  try {
    await client.query("BEGIN");
    const match = await client.query<MatchRow>("SELECT * FROM matches WHERE id = $1 FOR UPDATE", [
      matchId,
    ]);
    const found = match.rows[0];
    if (!found) {
      await client.query("ROLLBACK");
      return;
    }

    const latestResult = await client.query<InningsRow>(
      "SELECT * FROM innings WHERE match_id = $1 ORDER BY innings_number DESC LIMIT 1 FOR UPDATE",
      [matchId],
    );
    const latest = latestResult.rows[0];

    if (!latest) {
      await createInnings(client, found, 1);
    } else if (latest.is_complete) {
      await createInnings(client, found, latest.innings_number + 1);
    }

    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function createInnings(client: PoolClient, match: MatchRow, inningsNumber: number) {
  const battingTeam = inningsNumber % 2 === 1 ? match.home_team : match.away_team;
  const bowlingTeam = inningsNumber % 2 === 1 ? match.away_team : match.home_team;
  await client.query(
    `INSERT INTO innings (match_id, innings_number, batting_team, bowling_team)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (match_id, innings_number) DO NOTHING`,
    [match.id, inningsNumber, battingTeam, bowlingTeam],
  );
}

function mapInnings(row: InningsRow) {
  return {
    ...row,
    runs: Number(row.runs),
    wickets: Number(row.wickets),
    legal_balls: Number(row.legal_balls),
    overs: oversFromLegalBalls(Number(row.legal_balls)),
    runRate: runRate(Number(row.runs), Number(row.legal_balls)),
  };
}

export async function getMatches(database: MatchDatabase): Promise<MatchRecord[]> {
  const matches = await database.query<MatchRow>("SELECT * FROM matches ORDER BY created_at DESC");
  const records: MatchRecord[] = [];
  for (const match of matches.rows) {
    const record = await getMatch(database, match.id);
    if (record) records.push(record);
  }
  return records;
}

export async function getMatch(
  database: MatchDatabase,
  matchId: string,
): Promise<MatchRecord | null> {
  const matchResult = await database.query<MatchRow>("SELECT * FROM matches WHERE id = $1", [
    matchId,
  ]);
  const match = matchResult.rows[0];
  if (!match) return null;

  const inningsResult = await database.query<InningsRow>(
    "SELECT * FROM innings WHERE match_id = $1 ORDER BY innings_number",
    [matchId],
  );
  const innings: MatchRecord["innings"] = [];
  for (const row of inningsResult.rows) {
    const ballResult = await database.query<BallRow>(
      `SELECT * FROM balls
       WHERE match_id = $1 AND innings_number = $2
       ORDER BY seq`,
      [matchId, row.innings_number],
    );
    const totals = totalsFromRows(ballResult.rows);
    innings.push({
      ...mapInnings(row),
      batters: totals.batters,
      bowlers: totals.bowlers,
    });
  }
  const currentInnings = [...innings].reverse().find((item) => !item.is_complete) ?? null;

  return {
    id: match.id,
    homeTeam: match.home_team,
    awayTeam: match.away_team,
    status: match.status,
    oversPerInnings: Number(match.overs_per_innings),
    innings,
    currentInnings,
    nextSeq: Number(match.next_seq),
  };
}

export function totalsFromRows(rows: BallRow[]): InningsTotals {
  const totals = emptyInningsTotals();
  for (const row of rows) {
    applyDelivery(totals, {
      seq: Number(row.seq),
      inningsNumber: row.innings_number,
      overNumber: row.over_number,
      ballNumber: row.ball_number,
      batter: row.batter,
      bowler: row.bowler,
      batterRuns: Number(row.batter_runs),
      extras: {
        wides: Number(row.extras_wides),
        noBalls: Number(row.extras_no_balls),
        byes: Number(row.extras_byes),
        legByes: Number(row.extras_leg_byes),
        penalty: Number(row.extras_penalty),
      },
      totalRuns: Number(row.total_runs),
      wicket: row.wicket,
      wicketType: row.wicket_type as Delivery["wicketType"],
      playerOut: row.player_out,
      deliveryType: row.delivery_type as Delivery["deliveryType"],
      legalDelivery: row.legal_delivery,
    });
  }
  return totals;
}

export async function getBalls(
  database: MatchDatabase,
  matchId: string,
  since: number,
): Promise<BallRow[]> {
  const result = await database.query<BallRow>(
    `SELECT * FROM balls
     WHERE match_id = $1 AND seq > $2
     ORDER BY seq ASC`,
    [matchId, since],
  );
  return result.rows;
}

export async function getRecentBalls(
  database: MatchDatabase,
  matchId: string,
  limit: number,
): Promise<Array<ReturnType<typeof fromDatabaseBall>>> {
  const result = await database.query<BallRow>(
    `SELECT * FROM balls
     WHERE match_id = $1
     ORDER BY seq DESC
     LIMIT $2`,
    [matchId, limit],
  );
  return result.rows.reverse().map(fromDatabaseBall);
}

export async function getSimulationState(
  database: MatchDatabase,
  matchId: string,
): Promise<SimulationState | null> {
  const result = await database.query<SimulationState>(
    `SELECT m.id, m.next_seq, i.innings_number, i.legal_balls, i.wickets, i.bowling_team,
            i.striker_index, i.non_striker_index
     FROM matches m
     JOIN innings i ON i.match_id = m.id AND i.is_complete = false
     WHERE m.id = $1
     ORDER BY i.innings_number DESC
     LIMIT 1`,
    [matchId],
  );
  return result.rows[0] ?? null;
}

export async function persistDelivery(
  database: MatchDatabase,
  matchId: string,
  delivery: Omit<Delivery, "seq">,
): Promise<PersistedDelivery> {
  const client = await database.connect();
  try {
    await client.query("BEGIN");
    const matchResult = await client.query<MatchRow>(
      "SELECT * FROM matches WHERE id = $1 FOR UPDATE",
      [matchId],
    );
    const match = matchResult.rows[0];
    if (!match) throw new Error(`Match not found: ${matchId}`);

    let inningsResult = await client.query<InningsRow>(
      `SELECT * FROM innings
       WHERE match_id = $1 AND is_complete = false
       ORDER BY innings_number DESC LIMIT 1 FOR UPDATE`,
      [matchId],
    );
    let innings = inningsResult.rows[0];
    if (!innings) {
      const latest = await client.query<InningsRow>(
        "SELECT * FROM innings WHERE match_id = $1 ORDER BY innings_number DESC LIMIT 1",
        [matchId],
      );
      const number = (latest.rows[0]?.innings_number ?? 0) + 1;
      await createInnings(client, match, number);
      inningsResult = await client.query<InningsRow>(
        "SELECT * FROM innings WHERE match_id = $1 AND innings_number = $2 FOR UPDATE",
        [matchId, number],
      );
      innings = inningsResult.rows[0];
    }
    if (!innings) throw new Error("Unable to create active innings");

    const seq = Number(match.next_seq);
    const legalBalls = Number(innings.legal_balls);
    const finalized: Delivery = {
      ...delivery,
      seq,
      inningsNumber: Number(innings.innings_number),
      overNumber: Math.floor(legalBalls / 6) + 1,
      ballNumber: (legalBalls % 6) + 1,
    };
    validateDelivery(finalized);
    const extras = Object.values(finalized.extras).reduce((sum, value) => sum + value, 0);
    if (finalized.totalRuns !== finalized.batterRuns + extras) {
      throw new Error("Delivery run total does not match its components");
    }

    const inserted = await client.query<BallRow>(
      `INSERT INTO balls (
        match_id, innings_number, seq, over_number, ball_number, batter, bowler,
        batter_runs, extras, total_runs, wicket, wicket_type, player_out,
        delivery_type, legal_delivery, extras_wides, extras_no_balls,
        extras_byes, extras_leg_byes, extras_penalty
      ) VALUES (
        $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20
      )
      RETURNING id, created_at`,
      [
        matchId,
        finalized.inningsNumber,
        finalized.seq,
        finalized.overNumber,
        finalized.ballNumber,
        finalized.batter,
        finalized.bowler,
        finalized.batterRuns,
        extras,
        finalized.totalRuns,
        finalized.wicket,
        finalized.wicketType,
        finalized.playerOut,
        finalized.deliveryType,
        finalized.legalDelivery,
        finalized.extras.wides,
        finalized.extras.noBalls,
        finalized.extras.byes,
        finalized.extras.legByes,
        finalized.extras.penalty,
      ],
    );

    const newLegalBalls = legalBalls + Number(finalized.legalDelivery);
    const newWickets = Number(innings.wickets) + Number(finalized.wicket);
    const inningsComplete =
      newWickets >= 10 || newLegalBalls >= Number(match.overs_per_innings) * 6;
    const overComplete =
      inningsComplete || (finalized.legalDelivery && newLegalBalls > 0 && newLegalBalls % 6 === 0);
    const nextOrder = advanceBattingOrder(
      {
        strikerIndex: Number(innings.striker_index),
        nonStrikerIndex: Number(innings.non_striker_index),
      },
      finalized,
      legalBalls,
      newWickets,
    );
    await client.query(
      `UPDATE innings SET
        runs = runs + $3,
        wickets = $4,
        legal_balls = $5,
        extras_wides = extras_wides + $6,
        extras_no_balls = extras_no_balls + $7,
        extras_byes = extras_byes + $8,
        extras_leg_byes = extras_leg_byes + $9,
        extras_penalty = extras_penalty + $10,
        is_complete = $11,
        striker_index = $12,
        non_striker_index = $13,
        completed_at = CASE WHEN $11 THEN now() ELSE NULL END
       WHERE match_id = $1 AND innings_number = $2`,
      [
        matchId,
        finalized.inningsNumber,
        finalized.totalRuns,
        newWickets,
        newLegalBalls,
        finalized.extras.wides,
        finalized.extras.noBalls,
        finalized.extras.byes,
        finalized.extras.legByes,
        finalized.extras.penalty,
        inningsComplete,
        nextOrder.strikerIndex,
        nextOrder.nonStrikerIndex,
      ],
    );
    let scoredPredictions = 0;
    if (overComplete) {
      const overRuns = await client.query<{ runs: string | number }>(
        `SELECT COALESCE(SUM(total_runs), 0) AS runs
         FROM balls
         WHERE match_id = $1 AND innings_number = $2 AND over_number = $3`,
        [matchId, finalized.inningsNumber, finalized.overNumber],
      );
      scoredPredictions = await scoreCompletedOver(
        client,
        matchId,
        finalized.inningsNumber,
        finalized.overNumber,
        Number(overRuns.rows[0]?.runs ?? 0),
      );
    }
    if (inningsComplete) {
      await createInnings(client, match, Number(innings.innings_number) + 1);
    }
    await client.query(
      "UPDATE matches SET next_seq = next_seq + 1, updated_at = now() WHERE id = $1",
      [matchId],
    );
    const score: PersistedScore = {
      inningsNumber: finalized.inningsNumber,
      battingTeam: innings.batting_team,
      runs: Number(innings.runs) + finalized.totalRuns,
      wickets: newWickets,
      legalBalls: newLegalBalls,
      overs: oversFromLegalBalls(newLegalBalls),
      runRate: runRate(Number(innings.runs) + finalized.totalRuns, newLegalBalls),
      extras: {
        wides: Number(innings.extras_wides) + finalized.extras.wides,
        noBalls: Number(innings.extras_no_balls) + finalized.extras.noBalls,
        byes: Number(innings.extras_byes) + finalized.extras.byes,
        legByes: Number(innings.extras_leg_byes) + finalized.extras.legByes,
        penalty: Number(innings.extras_penalty) + finalized.extras.penalty,
      },
    };
    const commentaryContext = {
      ball: {
        seq: finalized.seq,
        inningsNumber: finalized.inningsNumber,
        overNumber: finalized.overNumber,
        ballNumber: finalized.ballNumber,
        batter: finalized.batter,
        bowler: finalized.bowler,
        batterRuns: finalized.batterRuns,
        extras: finalized.extras,
        totalRuns: finalized.totalRuns,
        wicket: finalized.wicket,
        wicketType: finalized.wicketType,
        playerOut: finalized.playerOut,
        deliveryType: finalized.deliveryType,
        legalDelivery: finalized.legalDelivery,
      },
      score,
    };
    await client.query(
      `INSERT INTO ball_commentaries (match_id, ball_seq, context)
       VALUES ($1, $2, $3::jsonb)
       ON CONFLICT (match_id, ball_seq) DO NOTHING`,
      [matchId, finalized.seq, JSON.stringify(commentaryContext)],
    );
    await client.query("COMMIT");

    const saved = inserted.rows[0];
    if (!saved) throw new Error("Ball insert returned no result");
    return {
      ...finalized,
      id: saved.id,
      createdAt: saved.created_at,
      scoredPredictions,
      score,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export function fromDatabaseBall(row: BallRow) {
  return {
    id: row.id,
    matchId: row.match_id,
    inningsNumber: Number(row.innings_number),
    seq: Number(row.seq),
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
    createdAt: row.created_at,
  };
}
