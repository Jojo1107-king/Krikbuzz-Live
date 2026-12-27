import type { LeaderboardEntry } from "../services/predictions.js";

export interface BallMessage {
  type: "ball";
  seq: number;
  matchId: string;
  ball: {
    id: string;
    inningsNumber: number;
    overNumber: number;
    ballNumber: number;
    batter: string;
    bowler: string;
    batterRuns: number;
    extras: number;
    totalRuns: number;
    wicket: boolean;
    wicketType: string | null;
    playerOut: string | null;
    deliveryType: string;
    legalDelivery: boolean;
    extrasBreakdown: {
      wides: number;
      noBalls: number;
      byes: number;
      legByes: number;
      penalty: number;
    };
    createdAt: string;
  };
  score: {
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
  };
}

export interface LeaderboardMessage {
  type: "leaderboard";
  matchId: string;
  leaderboard: LeaderboardEntry[];
  updatedAt: string;
}

export interface ChatMessageEvent {
  type: "chat";
  matchId: string;
  message: {
    id: string;
    userId: string;
    name: string;
    text: string;
    createdAt: string;
  };
}

export interface CommentaryEvent {
  type: "commentary";
  matchId: string;
  seq: number;
  commentary: {
    id: string;
    text: string;
    createdAt: string;
  };
}

export interface RealtimeDataSource {
  matchExists(matchId: string): Promise<boolean>;
  getHighWater(matchId: string): Promise<number | null>;
  getReplayPage(
    matchId: string,
    afterSeq: number,
    throughSeq: number,
    limit: number,
  ): Promise<BallMessage[]>;
}
