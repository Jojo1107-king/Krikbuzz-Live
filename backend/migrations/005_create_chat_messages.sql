CREATE TABLE IF NOT EXISTS chat_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text VARCHAR(500) NOT NULL,
  moderation_status VARCHAR(24) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT chat_messages_text_valid CHECK (char_length(btrim(text)) BETWEEN 1 AND 500),
  CONSTRAINT chat_messages_moderation_status_valid CHECK (
    moderation_status IN ('approved_gemini', 'approved_fallback')
  )
);

CREATE INDEX IF NOT EXISTS chat_messages_match_time_idx
  ON chat_messages (match_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS chat_messages_user_time_idx
  ON chat_messages (user_id, created_at DESC);
