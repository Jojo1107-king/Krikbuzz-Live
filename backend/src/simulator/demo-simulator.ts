import type { PoolClient } from "pg";
import { pool } from "../database/pool.js";
import {
  DEMO_MATCH,
  ensureMatch,
  ensureActiveInnings,
  getSimulationState,
  persistDelivery,
  type PersistedDelivery,
  type MatchDatabase,
} from "../database/matches.js";
import type { Delivery, DeliveryType, WicketType } from "../services/scoring.js";

const batters = [
  "Aarav Sharma",
  "Vivaan Patel",
  "Aditya Rao",
  "Arjun Singh",
  "Ishaan Kumar",
  "Reyansh Mehta",
  "Krishna Nair",
  "Kabir Das",
  "Rohan Iyer",
  "Dev Malhotra",
  "Yash Verma",
];

const bowlers = ["Mitchell Starc", "Pat Cummins", "Josh Hazlewood", "Adam Zampa", "Glenn Maxwell"];
const wicketTypes: WicketType[] = ["bowled", "caught", "lbw", "stumped", "run_out"];

export interface SimulatorClock {
  setInterval(callback: () => void, delayMs: number): number | NodeJS.Timeout;
  clearInterval(handle: number | NodeJS.Timeout): void;
}

export interface SimulatorOptions {
  intervalMs?: number;
  matchId?: string;
  clock?: SimulatorClock;
  onDelivery?: (delivery: PersistedDelivery) => void;
  onError?: (error: unknown) => void;
}

export function createSeededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

export function generateDelivery(
  random: () => number,
): Omit<
  Delivery,
  "seq" | "inningsNumber" | "overNumber" | "ballNumber" | "batter" | "bowler" | "playerOut"
> {
  const roll = random();
  let deliveryType: DeliveryType;
  let batterRuns = 0;
  let wides = 0;
  let noBalls = 0;
  let wicket = false;
  let wicketType: WicketType | null = null;

  if (roll < 0.27) deliveryType = "dot";
  else if (roll < 0.55) {
    deliveryType = "single";
    batterRuns = 1;
  } else if (roll < 0.68) {
    deliveryType = "double";
    batterRuns = 2;
  } else if (roll < 0.8) {
    deliveryType = "four";
    batterRuns = 4;
  } else if (roll < 0.85) {
    deliveryType = "six";
    batterRuns = 6;
  } else if (roll < 0.89) {
    deliveryType = "wide";
    wides = 1 + Math.floor(random() * 3);
  } else if (roll < 0.94) {
    deliveryType = "no_ball";
    noBalls = 1;
    const batOutcome = random();
    batterRuns = batOutcome < 0.55 ? 0 : batOutcome < 0.82 ? 1 : batOutcome < 0.95 ? 4 : 6;
  } else {
    deliveryType = "wicket";
    wicket = true;
    wicketType = wicketTypes[Math.floor(random() * wicketTypes.length)] ?? "bowled";
  }

  const extras = { wides, noBalls, byes: 0, legByes: 0, penalty: 0 };
  const extraRuns = Object.values(extras).reduce((sum, value) => sum + value, 0);

  return {
    batterRuns,
    extras,
    totalRuns: batterRuns + extraRuns,
    wicket,
    wicketType,
    deliveryType,
    legalDelivery: deliveryType !== "wide" && deliveryType !== "no_ball",
  };
}

export class DemoSimulator {
  private timer: number | NodeJS.Timeout | undefined;
  private inFlight = false;
  private started = false;

  constructor(
    private readonly database: MatchDatabase,
    private readonly options: SimulatorOptions = {},
  ) {}

  start(): void {
    if (this.started) return;
    this.started = true;
    const clock = this.options.clock ?? globalThis;
    const intervalMs = this.options.intervalMs ?? 2_500;

    this.timer = clock.setInterval(() => {
      void this.tick();
    }, intervalMs);
  }

  stop(): void {
    if (!this.started) return;
    this.started = false;
    if (this.timer !== undefined) {
      (this.options.clock ?? globalThis).clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  async tick(): Promise<void> {
    if (this.inFlight) return;
    this.inFlight = true;
    try {
      const matchId = this.options.matchId ?? DEMO_MATCH.id;
      if (matchId === DEMO_MATCH.id) {
        await ensureMatch(this.database, matchId);
      } else {
        await ensureActiveInnings(this.database, matchId);
      }
      const state = await getSimulationState(this.database, matchId);
      if (!state) throw new Error("Demo match has no active innings");

      const seq = Number(state.next_seq);
      const random = createSeededRandom(seq);
      const generated = generateDelivery(random);
      const batter = batters[Number(state.striker_index)]!;
      const bowlerIndex = Math.floor(Number(state.legal_balls) / 6) % bowlers.length;
      const bowler = bowlers[bowlerIndex]!;
      const delivery = await persistDelivery(this.database, matchId, {
        ...generated,
        inningsNumber: Number(state.innings_number),
        overNumber: Math.floor(Number(state.legal_balls) / 6) + 1,
        ballNumber: (Number(state.legal_balls) % 6) + 1,
        batter,
        bowler,
        playerOut: generated.wicket ? batter : null,
      });
      this.options.onDelivery?.(delivery);
    } catch (error) {
      this.options.onError?.(error);
    } finally {
      this.inFlight = false;
    }
  }
}

export interface DemoSimulatorHandle {
  stop(): Promise<void>;
}

export async function startDemoSimulator(
  database: MatchDatabase = pool,
  options: SimulatorOptions = {},
): Promise<DemoSimulatorHandle | null> {
  const lockClient = await database.connect();
  let locked = false;

  try {
    const result = await lockClient.query<{ locked: boolean }>(
      "SELECT pg_try_advisory_lock(hashtext($1)) AS locked",
      ["krikbuzz-live-demo-simulator"],
    );
    locked = result.rows[0]?.locked === true;
    if (!locked) {
      lockClient.release();
      return null;
    }

    await ensureMatch(database);
    const simulator = new DemoSimulator(database, options);
    simulator.start();
    return {
      async stop() {
        simulator.stop();
        await unlockAndRelease(lockClient);
      },
    };
  } catch (error) {
    if (locked) await unlockAndRelease(lockClient);
    else lockClient.release();
    throw error;
  }
}

async function unlockAndRelease(client: PoolClient): Promise<void> {
  try {
    await client.query("SELECT pg_advisory_unlock(hashtext($1))", ["krikbuzz-live-demo-simulator"]);
  } finally {
    client.release();
  }
}
