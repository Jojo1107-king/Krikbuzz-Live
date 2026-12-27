export interface BatterStats {
  name: string
  runs: number
  balls: number
  fours: number
  sixes: number
  dismissed: boolean
}

export interface BowlerStats {
  name: string
  balls: number
  runsConceded: number
  wickets: number
  wides: number
  noBalls: number
}

export interface Innings {
  match_id: string
  innings_number: number
  batting_team: string
  bowling_team: string
  runs: number
  wickets: number
  legal_balls: number
  extras_wides: number
  extras_no_balls: number
  extras_byes: number
  extras_leg_byes: number
  extras_penalty: number
  is_complete: boolean
  overs: string
  runRate: number
  batters: Record<string, BatterStats>
  bowlers: Record<string, BowlerStats>
}

export interface Match {
  id: string
  homeTeam: string
  awayTeam: string
  status: 'live' | 'completed'
  oversPerInnings: number
  innings: Innings[]
  currentInnings: Innings | null
  nextSeq: number
}

export interface Ball {
  id: string
  matchId: string
  inningsNumber: number
  seq: number
  overNumber: number
  ballNumber: number
  batter: string
  bowler: string
  batterRuns: number
  extras: number
  totalRuns: number
  wicket: boolean
  wicketType: string | null
  playerOut: string | null
  deliveryType: string
  legalDelivery: boolean
  extrasBreakdown: {
    wides: number
    noBalls: number
    byes: number
    legByes: number
    penalty: number
  }
  createdAt: string
}

export interface BallEvent {
  type: 'ball'
  seq: number
  matchId: string
  ball: Ball
  score: {
    inningsNumber: number
    battingTeam: string
    runs: number
    wickets: number
    legalBalls: number
    overs: string
    runRate: number
  }
}

export interface CommentaryEvent {
  type: 'commentary'
  matchId: string
  seq: number
  commentary: { id: string; text: string; createdAt: string }
}

export interface ChatEvent {
  type: 'chat'
  matchId: string
  message: {
    id: string
    userId: string
    name: string
    text: string
    createdAt: string
  }
}

export interface LeaderboardEntry {
  rank: number
  userId: string
  name: string
  totalPoints: number
  correctPredictions: number
  totalPredictions: number
  accuracyPercentage: number
}

export interface LeaderboardEvent {
  type: 'leaderboard'
  matchId: string
  leaderboard: LeaderboardEntry[]
  updatedAt: string
}
