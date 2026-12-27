# Database Schema

## Tables

- `users` stores account identity and password hashes.
- `matches` stores match metadata and the next match-wide delivery sequence.
- `innings` stores innings boundaries and persisted aggregate score/extras totals.
- `balls` stores every delivery and references its innings.
- `predictions` stores each user's per-over bucket prediction and its scored result.
- `leaderboard_scores` stores transactionally maintained per-user match totals.
- `chat_messages` stores accepted, moderated chat messages for each match.
- `chat_rate_limit_events` persists per-user submission attempts used for concurrency-safe throttling.
- `ball_commentaries` stores commentary generation state, retry metadata, and output for each persisted ball.
- `schema_migrations` tracks applied SQL migrations.

## Relationships and Constraints

- `innings.match_id` references `matches.id`; inning number is unique per match.
- `balls` references `(innings.match_id, innings.innings_number)`.
- `(balls.match_id, balls.seq)` is unique and indexed for replay reads.
- Delivery checks keep total runs equal to batter runs plus extras and prohibit wides/no-balls from being legal deliveries.
- `matches.next_seq` is incremented transactionally while its row is locked, producing ordered, match-wide sequences.
- A unique constraint permits only one prediction per user, match, innings, and over; predictions reference an existing innings.
- Prediction status, actual bucket, award, and scoring timestamp constraints keep pending/scored states consistent.
- Persisting a delivery and scoring any completed-over predictions share one transaction, preventing duplicate point awards.
- Chat rows require an existing match and user, a non-empty message of at most 500 characters, and an approved moderation status. Rejected messages are never persisted.
- Per-user chat rate-limit attempts are serialized with PostgreSQL advisory locks, shared across backend instances, and pruned as their 10-second windows expire.
- Each commentary row references a persisted `(match_id, ball_seq)` and has a unique constraint on that pair. Its JSONB context captures the score at that delivery; status checks distinguish pending, leased, generated, and retryable failed work.

## Indexes

- `balls_match_seq_idx (match_id, seq)` supports feed replay.
- `balls_innings_over_idx (match_id, innings_number, over_number, seq)` supports innings/over scorecards.
- `innings_match_active_idx (match_id, is_complete, innings_number DESC)` supports current innings recovery.
- `predictions_pending_over_idx` finds outstanding predictions when an over completes.
- `leaderboard_match_rank_idx` supports match leaderboard ranking.
- `chat_messages_match_time_idx` supports chronological match history pagination and `chat_messages_user_time_idx` supports database-enforced user rate limits.
- `chat_rate_limit_events_user_time_idx` supports persistent rolling-window rate checks.
- `ball_commentaries_retry_idx` supports retry scheduling and recovery of stale processing jobs.

Migrations are additive and do not drop or recreate existing tables.
