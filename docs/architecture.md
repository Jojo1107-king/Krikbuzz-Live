# Architecture

The backend uses Express with a PostgreSQL connection pool. `src/database/migrate.ts` applies additive SQL migrations before startup.

## Match Scoring

Each simulator delivery is persisted inside a transaction. The match row is locked to allocate its next global sequence; the ball row and innings totals are committed together. The delivery is not exposed by the API until the transaction completes. Legal-ball totals increment only for legal deliveries, so wides and no-balls do not advance the over.

The simulator uses the persisted `matches.next_seq` and current innings totals to recover after process restarts. Outcomes are seeded from the next sequence so retries/restarts produce deterministic outcomes for a given sequence. A PostgreSQL advisory lock held for the simulator lifetime prevents a second backend instance from running a concurrent demo simulator.

The match read API reconstructs batter and bowler scorecards from persisted balls. Innings totals remain stored for efficient scoreboard reads and are updated transactionally.

## Native WebSockets

The HTTP server upgrades `/ws` connections to `ws`. On subscription, the hub registers the client first, then captures the match's committed sequence high-water mark and replays persisted deliveries in pages. Live events at or below the high-water mark are covered by replay; later events are buffered. The hub flushes buffered events in ascending sequence order and suppresses already delivered sequence numbers. Replay events include cumulative score snapshots computed from PostgreSQL window aggregates.

The simulator broadcasts only after the delivery transaction commits. Live fanout shares a single serialized message and performs no per-client database query. Heartbeats remove dead connections; connection, per-IP, replay-buffer and socket-backpressure limits bound resource use. The `RealtimeDataSource` and `publishBall` boundary can be adapted to Redis Pub/Sub when broadcasting between backend instances is needed.

Later, a WebSocket layer can publish these committed persisted delivery records. Redis Pub/Sub can distribute committed events across multiple application instances.
