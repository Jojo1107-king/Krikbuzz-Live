import type { PersistedDelivery } from "../database/matches.js";
import type { BallMessage } from "./types.js";

export function toBallMessage(matchId: string, delivery: PersistedDelivery): BallMessage {
  return {
    type: "ball",
    seq: delivery.seq,
    matchId,
    ball: {
      id: delivery.id,
      inningsNumber: delivery.inningsNumber,
      overNumber: delivery.overNumber,
      ballNumber: delivery.ballNumber,
      batter: delivery.batter,
      bowler: delivery.bowler,
      batterRuns: delivery.batterRuns,
      extras: Object.values(delivery.extras).reduce((sum, value) => sum + value, 0),
      totalRuns: delivery.totalRuns,
      wicket: delivery.wicket,
      wicketType: delivery.wicketType,
      playerOut: delivery.playerOut,
      deliveryType: delivery.deliveryType,
      legalDelivery: delivery.legalDelivery,
      extrasBreakdown: {
        wides: delivery.extras.wides,
        noBalls: delivery.extras.noBalls,
        byes: delivery.extras.byes,
        legByes: delivery.extras.legByes,
        penalty: delivery.extras.penalty,
      },
      createdAt: delivery.createdAt.toISOString(),
    },
    score: delivery.score,
  };
}
