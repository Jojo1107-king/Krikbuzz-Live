CREATE TABLE IF NOT EXISTS matches (
  id TEXT PRIMARY KEY,
  home_team VARCHAR(100) NOT NULL,
  away_team VARCHAR(100) NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'live',
  overs_per_innings SMALLINT NOT NULL DEFAULT 20,
  next_seq BIGINT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT matches_distinct_teams CHECK (home_team <> away_team),
  CONSTRAINT matches_status_valid CHECK (status IN ('live', 'completed')),
  CONSTRAINT matches_overs_valid CHECK (overs_per_innings BETWEEN 1 AND 90),
  CONSTRAINT matches_next_seq_positive CHECK (next_seq > 0)
);

CREATE TABLE IF NOT EXISTS innings (
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  innings_number INTEGER NOT NULL,
  batting_team VARCHAR(100) NOT NULL,
  bowling_team VARCHAR(100) NOT NULL,
  runs INTEGER NOT NULL DEFAULT 0,
  wickets SMALLINT NOT NULL DEFAULT 0,
  legal_balls INTEGER NOT NULL DEFAULT 0,
  extras_wides INTEGER NOT NULL DEFAULT 0,
  extras_no_balls INTEGER NOT NULL DEFAULT 0,
  extras_byes INTEGER NOT NULL DEFAULT 0,
  extras_leg_byes INTEGER NOT NULL DEFAULT 0,
  extras_penalty INTEGER NOT NULL DEFAULT 0,
  is_complete BOOLEAN NOT NULL DEFAULT false,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ,
  PRIMARY KEY (match_id, innings_number),
  CONSTRAINT innings_number_positive CHECK (innings_number > 0),
  CONSTRAINT innings_teams_distinct CHECK (batting_team <> bowling_team),
  CONSTRAINT innings_runs_nonnegative CHECK (runs >= 0),
  CONSTRAINT innings_wickets_valid CHECK (wickets BETWEEN 0 AND 10),
  CONSTRAINT innings_balls_nonnegative CHECK (legal_balls >= 0),
  CONSTRAINT innings_extras_nonnegative CHECK (
    extras_wides >= 0 AND extras_no_balls >= 0 AND extras_byes >= 0
    AND extras_leg_byes >= 0 AND extras_penalty >= 0
  )
);

CREATE INDEX IF NOT EXISTS innings_match_active_idx
  ON innings (match_id, is_complete, innings_number DESC);

CREATE TABLE IF NOT EXISTS balls (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id TEXT NOT NULL,
  innings_number INTEGER NOT NULL,
  seq BIGINT NOT NULL,
  over_number INTEGER NOT NULL,
  ball_number SMALLINT NOT NULL,
  batter VARCHAR(100) NOT NULL,
  bowler VARCHAR(100) NOT NULL,
  batter_runs SMALLINT NOT NULL DEFAULT 0,
  extras SMALLINT NOT NULL DEFAULT 0,
  total_runs SMALLINT NOT NULL,
  wicket BOOLEAN NOT NULL DEFAULT false,
  wicket_type VARCHAR(30),
  player_out VARCHAR(100),
  delivery_type VARCHAR(20) NOT NULL,
  legal_delivery BOOLEAN NOT NULL,
  extras_wides SMALLINT NOT NULL DEFAULT 0,
  extras_no_balls SMALLINT NOT NULL DEFAULT 0,
  extras_byes SMALLINT NOT NULL DEFAULT 0,
  extras_leg_byes SMALLINT NOT NULL DEFAULT 0,
  extras_penalty SMALLINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT balls_innings_fk FOREIGN KEY (match_id, innings_number)
    REFERENCES innings(match_id, innings_number) ON DELETE CASCADE,
  CONSTRAINT balls_match_seq_unique UNIQUE (match_id, seq),
  CONSTRAINT balls_seq_positive CHECK (seq > 0),
  CONSTRAINT balls_over_positive CHECK (over_number > 0),
  CONSTRAINT balls_ball_number_valid CHECK (ball_number BETWEEN 1 AND 6),
  CONSTRAINT balls_runs_nonnegative CHECK (
    batter_runs >= 0 AND extras >= 0 AND total_runs >= 0
    AND extras_wides >= 0 AND extras_no_balls >= 0 AND extras_byes >= 0
    AND extras_leg_byes >= 0 AND extras_penalty >= 0
  ),
  CONSTRAINT balls_total_runs_consistent CHECK (total_runs = batter_runs + extras),
  CONSTRAINT balls_delivery_type_valid CHECK (
    delivery_type IN ('dot', 'single', 'double', 'triple', 'four', 'six', 'wide', 'no_ball', 'wicket')
  ),
  CONSTRAINT balls_wicket_valid CHECK (NOT wicket OR (wicket_type IS NOT NULL AND player_out IS NOT NULL)),
  CONSTRAINT balls_wide_illegal CHECK (delivery_type <> 'wide' OR NOT legal_delivery),
  CONSTRAINT balls_no_ball_illegal CHECK (delivery_type <> 'no_ball' OR NOT legal_delivery),
  CONSTRAINT balls_wide_extra CHECK (extras_wides = 0 OR delivery_type = 'wide'),
  CONSTRAINT balls_no_ball_extra CHECK (extras_no_balls = 0 OR delivery_type = 'no_ball')
);

CREATE INDEX IF NOT EXISTS balls_match_seq_idx
  ON balls (match_id, seq);

CREATE INDEX IF NOT EXISTS balls_innings_over_idx
  ON balls (match_id, innings_number, over_number, seq);
