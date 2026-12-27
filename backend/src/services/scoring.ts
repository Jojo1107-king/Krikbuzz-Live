export type DeliveryType =
  "dot" | "single" | "double" | "triple" | "four" | "six" | "wide" | "no_ball" | "wicket";

export type WicketType = "bowled" | "caught" | "lbw" | "stumped" | "run_out" | "hit_wicket";

export interface ExtraRuns {
  wides: number;
  noBalls: number;
  byes: number;
  legByes: number;
  penalty: number;
}

export interface Delivery {
  seq: number;
  inningsNumber: number;
  overNumber: number;
  ballNumber: number;
  batter: string;
  bowler: string;
  batterRuns: number;
  extras: ExtraRuns;
  totalRuns: number;
  wicket: boolean;
  wicketType: WicketType | null;
  playerOut: string | null;
  deliveryType: DeliveryType;
  legalDelivery: boolean;
}

export interface BatterStats {
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  dismissed: boolean;
}

export interface BowlerStats {
  name: string;
  balls: number;
  runsConceded: number;
  wickets: number;
  wides: number;
  noBalls: number;
}

export interface InningsTotals {
  runs: number;
  wickets: number;
  legalBalls: number;
  extras: ExtraRuns;
  batters: Record<string, BatterStats>;
  bowlers: Record<string, BowlerStats>;
}

export interface BattingOrder {
  strikerIndex: number;
  nonStrikerIndex: number;
}

export function emptyInningsTotals(): InningsTotals {
  return {
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    extras: { wides: 0, noBalls: 0, byes: 0, legByes: 0, penalty: 0 },
    batters: {},
    bowlers: {},
  };
}

export function oversFromLegalBalls(legalBalls: number): string {
  return `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
}

export function runRate(runs: number, legalBalls: number): number {
  if (legalBalls === 0) return 0;
  return Math.round((runs * 6 * 100) / legalBalls) / 100;
}

export function applyDelivery(totals: InningsTotals, delivery: Delivery): InningsTotals {
  validateDelivery(delivery);
  const batter = (totals.batters[delivery.batter] ??= {
    name: delivery.batter,
    runs: 0,
    balls: 0,
    fours: 0,
    sixes: 0,
    dismissed: false,
  });
  const bowler = (totals.bowlers[delivery.bowler] ??= {
    name: delivery.bowler,
    balls: 0,
    runsConceded: 0,
    wickets: 0,
    wides: 0,
    noBalls: 0,
  });

  totals.runs += delivery.totalRuns;
  totals.wickets += Number(delivery.wicket);
  totals.legalBalls += Number(delivery.legalDelivery);
  totals.extras.wides += delivery.extras.wides;
  totals.extras.noBalls += delivery.extras.noBalls;
  totals.extras.byes += delivery.extras.byes;
  totals.extras.legByes += delivery.extras.legByes;
  totals.extras.penalty += delivery.extras.penalty;

  const batterFaced = delivery.deliveryType !== "wide";
  batter.runs += delivery.batterRuns;
  batter.balls += Number(batterFaced);
  batter.fours += Number(delivery.batterRuns === 4);
  batter.sixes += Number(delivery.batterRuns === 6);

  bowler.balls += Number(delivery.legalDelivery);
  bowler.runsConceded +=
    delivery.totalRuns - delivery.extras.byes - delivery.extras.legByes - delivery.extras.penalty;
  bowler.wides += delivery.extras.wides;
  bowler.noBalls += delivery.extras.noBalls;
  if (delivery.wicket && delivery.wicketType !== "run_out") {
    bowler.wickets += 1;
  }

  if (delivery.wicket && delivery.playerOut) {
    const dismissed = (totals.batters[delivery.playerOut] ??= {
      name: delivery.playerOut,
      runs: 0,
      balls: 0,
      fours: 0,
      sixes: 0,
      dismissed: false,
    });
    dismissed.dismissed = true;
  }

  return totals;
}

export function validateDelivery(delivery: Delivery): void {
  const extraValues = Object.values(delivery.extras);
  const extraTotal = extraValues.reduce((sum, value) => sum + value, 0);
  if (
    !Number.isInteger(delivery.batterRuns) ||
    delivery.batterRuns < 0 ||
    extraValues.some((value) => !Number.isInteger(value) || value < 0) ||
    delivery.totalRuns !== delivery.batterRuns + extraTotal ||
    !Number.isInteger(delivery.seq) ||
    delivery.seq < 1 ||
    !Number.isInteger(delivery.inningsNumber) ||
    delivery.inningsNumber < 1 ||
    !Number.isInteger(delivery.overNumber) ||
    delivery.overNumber < 1 ||
    !Number.isInteger(delivery.ballNumber) ||
    delivery.ballNumber < 1 ||
    delivery.ballNumber > 6
  ) {
    throw new Error("Invalid delivery totals");
  }

  if (delivery.deliveryType === "wide" && delivery.legalDelivery) {
    throw new Error("Wides are not legal deliveries");
  }
  if ((delivery.deliveryType === "wide") !== delivery.extras.wides > 0) {
    throw new Error("Wide extras must match the delivery type");
  }
  if ((delivery.deliveryType === "no_ball") !== delivery.extras.noBalls > 0) {
    throw new Error("No-ball extras must match the delivery type");
  }
  if (delivery.legalDelivery !== !["wide", "no_ball"].includes(delivery.deliveryType)) {
    throw new Error("Legal delivery flag does not match the delivery type");
  }
  if (delivery.wicket !== (delivery.wicketType !== null && delivery.playerOut !== null)) {
    throw new Error("Wicket information must be complete");
  }
}

export function advanceBattingOrder(
  order: BattingOrder,
  delivery: Delivery,
  legalBallsBefore: number,
  wicketsAfter: number,
): BattingOrder {
  let { strikerIndex, nonStrikerIndex } = order;
  const startingStriker = strikerIndex;
  const completedRuns =
    delivery.batterRuns +
    delivery.extras.byes +
    delivery.extras.legByes +
    Math.max(0, delivery.extras.wides - 1);

  if (completedRuns % 2 === 1) {
    [strikerIndex, nonStrikerIndex] = [nonStrikerIndex, strikerIndex];
  }
  if (delivery.legalDelivery && (legalBallsBefore + 1) % 6 === 0) {
    [strikerIndex, nonStrikerIndex] = [nonStrikerIndex, strikerIndex];
  }

  if (delivery.wicket && delivery.playerOut && wicketsAfter < 10) {
    const nextBatter = Math.min(wicketsAfter + 1, 10);
    if (delivery.playerOut === delivery.batter) {
      if (strikerIndex === startingStriker) strikerIndex = nextBatter;
      else nonStrikerIndex = nextBatter;
    } else if (strikerIndex === order.nonStrikerIndex) {
      strikerIndex = nextBatter;
    } else {
      nonStrikerIndex = nextBatter;
    }
  }

  return { strikerIndex, nonStrikerIndex };
}
