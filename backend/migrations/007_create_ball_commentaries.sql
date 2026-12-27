CREATE TABLE IF NOT EXISTS ball_commentaries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id TEXT NOT NULL,
  ball_seq BIGINT NOT NULL,
  context JSONB NOT NULL,
  status VARCHAR(12) NOT NULL DEFAULT 'pending',
  commentary TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  failure_code VARCHAR(32),
  retry_after TIMESTAMPTZ NOT NULL DEFAULT now(),
  processing_started_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  generated_at TIMESTAMPTZ,
  CONSTRAINT ball_commentaries_ball_fk FOREIGN KEY (match_id, ball_seq)
    REFERENCES balls(match_id, seq) ON DELETE CASCADE,
  CONSTRAINT ball_commentaries_ball_unique UNIQUE (match_id, ball_seq),
  CONSTRAINT ball_commentaries_sequence_positive CHECK (ball_seq > 0),
  CONSTRAINT ball_commentaries_attempts_nonnegative CHECK (attempt_count >= 0),
  CONSTRAINT ball_commentaries_state_valid CHECK (
    (status = 'pending' AND commentary IS NULL AND failure_code IS NULL
      AND processing_started_at IS NULL AND generated_at IS NULL)
    OR
    (status = 'processing' AND commentary IS NULL AND failure_code IS NULL
      AND processing_started_at IS NOT NULL AND generated_at IS NULL)
    OR
    (status = 'generated' AND commentary IS NOT NULL AND failure_code IS NULL
      AND processing_started_at IS NULL AND generated_at IS NOT NULL)
    OR
    (status = 'failed' AND commentary IS NULL AND failure_code IS NOT NULL
      AND processing_started_at IS NULL AND generated_at IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS ball_commentaries_retry_idx
  ON ball_commentaries (retry_after, created_at)
  WHERE status IN ('pending', 'failed', 'processing');
