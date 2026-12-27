CREATE TABLE IF NOT EXISTS chat_rate_limit_events (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  attempted_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX IF NOT EXISTS chat_rate_limit_events_user_time_idx
  ON chat_rate_limit_events (user_id, attempted_at DESC);
