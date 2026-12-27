CREATE TABLE IF NOT EXISTS predictions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  match_id TEXT NOT NULL,
  innings INTEGER NOT NULL,
  over_number SMALLINT NOT NULL,
  predicted_bucket VARCHAR(4) NOT NULL,
  actual_bucket VARCHAR(4),
  points_awarded SMALLINT NOT NULL DEFAULT 0,
  status VARCHAR(12) NOT NULL DEFAULT 'pending',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  scored_at TIMESTAMPTZ,
  CONSTRAINT predictions_innings_fk FOREIGN KEY (match_id, innings)
    REFERENCES innings(match_id, innings_number) ON DELETE CASCADE,
  CONSTRAINT predictions_over_unique UNIQUE (user_id, match_id, innings, over_number),
  CONSTRAINT predictions_bucket_valid CHECK (predicted_bucket IN ('0-5', '6-10', '11+')),
  CONSTRAINT predictions_actual_bucket_valid CHECK (
    actual_bucket IS NULL OR actual_bucket IN ('0-5', '6-10', '11+')
  ),
  CONSTRAINT predictions_over_positive CHECK (over_number > 0),
  CONSTRAINT predictions_points_valid CHECK (points_awarded BETWEEN 0 AND 10),
  CONSTRAINT predictions_status_valid CHECK (status IN ('pending', 'scored')),
  CONSTRAINT predictions_scoring_state_valid CHECK (
    (status = 'pending' AND actual_bucket IS NULL AND points_awarded = 0 AND scored_at IS NULL)
    OR
    (status = 'scored' AND actual_bucket IS NOT NULL AND scored_at IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS predictions_pending_over_idx
  ON predictions (match_id, innings, over_number)
  WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS leaderboard_scores (
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  total_points INTEGER NOT NULL DEFAULT 0,
  correct_predictions INTEGER NOT NULL DEFAULT 0,
  total_predictions INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, user_id),
  CONSTRAINT leaderboard_points_nonnegative CHECK (total_points >= 0),
  CONSTRAINT leaderboard_counts_valid CHECK (
    correct_predictions >= 0
    AND total_predictions >= correct_predictions
  )
);

CREATE INDEX IF NOT EXISTS leaderboard_match_rank_idx
  ON leaderboard_scores (
    match_id,
    total_points DESC,
    correct_predictions DESC,
    user_id ASC
  );
