# API Documentation

## Authentication

### POST /api/auth/signup

Creates a `fan` account.

Request:

```json
{
  "email": "fan@example.com",
  "password": "StrongPassword123!",
  "name": "Cricket Fan"
}
```

Success response: `201`

```json
{
  "token": "JWT_TOKEN",
  "user": {
    "id": "uuid",
    "name": "Cricket Fan",
    "email": "fan@example.com",
    "role": "fan"
  }
}
```

### POST /api/auth/login

Request:

```json
{
  "email": "fan@example.com",
  "password": "StrongPassword123!"
}
```

Success response: `200`

```json
{
  "token": "JWT_TOKEN",
  "user": {
    "id": "uuid",
    "name": "Cricket Fan",
    "email": "fan@example.com",
    "role": "fan"
  }
}
```

### Authentication Header

```text
Authorization: Bearer JWT_TOKEN
```

### Admin Check

`GET /api/admin/check`

- Requires authentication.
- Requires the `admin` role.
- Returns `200` for administrators and `403` for fans.

### Consistent Errors

```json
{
  "error": {
    "code": "validation_error",
    "message": "Invalid request",
    "details": []
  }
}
```

Authentication endpoints are limited to 20 requests per 10-minute window.

## Matches

### GET /api/matches

Returns all persisted matches with their innings summaries and current scorecard.

### GET /api/matches/:id

Returns match metadata, all innings summaries, current batter/bowler statistics, overs, and run rate.

### GET /api/matches/:id/balls?since=<seq>

Returns every persisted delivery with a match-wide sequence greater than `since`, in ascending order. `since` defaults to `0`.

```json
{
  "balls": [
    {
      "id": "uuid",
      "matchId": "demo",
      "inningsNumber": 1,
      "seq": 1,
      "overNumber": 1,
      "ballNumber": 1,
      "batter": "Aarav Sharma",
      "bowler": "Mitchell Starc",
      "batterRuns": 1,
      "extras": 0,
      "totalRuns": 1,
      "wicket": false,
      "wicketType": null,
      "playerOut": null,
      "deliveryType": "single",
      "legalDelivery": true,
      "extrasBreakdown": {
        "wides": 0,
        "noBalls": 0,
        "byes": 0,
        "legByes": 0,
        "penalty": 0
      },
      "createdAt": "timestamp"
    }
  ]
}
```

Match endpoints return `404` for an unknown match, `400` for invalid IDs or cursors, and consistent JSON errors for server failures.

## Predictions and Leaderboard

### POST /api/matches/:id/predictions

Requires `Authorization: Bearer JWT_TOKEN`. Submit one prediction for the next not-yet-started over in an existing innings:

```json
{
  "innings": 1,
  "over": 5,
  "bucket": "6-10"
}
```

Allowed buckets are `0-5`, `6-10`, and `11+`. Success returns `201` with the created prediction. Invalid input returns `400`; unknown match/innings returns `404`; duplicate submissions, completed innings, or locked/non-upcoming overs return `409`. A persisted delivery, including a wide or no-ball, locks its over.

When an over completes, actual runs are summed from persisted deliveries. Exact bucket matches award 10 points, adjacent buckets award 3, and other predictions award 0. Predictions are scored once in the same transaction that persists the completing delivery.

### GET /api/matches/:id/leaderboard

Returns ranked users with total points, correct and total predictions, and accuracy percentage:

```json
{
  "leaderboard": [
    {
      "rank": 1,
      "userId": "uuid",
      "name": "Cricket Fan",
      "totalPoints": 10,
      "correctPredictions": 1,
      "totalPredictions": 1,
      "accuracyPercentage": 100
    }
  ]
}
```

The ranking is deterministic: points, correct predictions, accuracy, then user ID.

## Fan Chat

### POST /api/matches/:id/chat

Requires `Authorization: Bearer JWT_TOKEN`. Messages are plain text, 1–500 characters, and must pass server-side moderation before they are stored or broadcast.

```json
{
  "text": "India needs a strong finish!"
}
```

Success returns `201`:

```json
{
  "message": {
    "id": "uuid",
    "matchId": "demo",
    "userId": "uuid",
    "name": "Cricket Fan",
    "text": "India needs a strong finish!",
    "createdAt": "timestamp"
  }
}
```

Invalid input returns `400`, unknown matches return `404`, blocked content returns `422`, and users who exceed five chat submissions per rolling 10 seconds receive `429` with a `Retry-After` header. Blocked submissions count toward the limit. Gemini moderation is attempted when configured; the local fallback policy is applied on timeout or service failure and its use is recorded with accepted messages.

### GET /api/matches/:id/chat

Returns public chat history in chronological order. `limit` defaults to 50 and may be set from 1 to 100. When `hasMore` is true, use the returned UUID `nextCursor` as `before` to fetch the preceding page:

```text
GET /api/matches/demo/chat?limit=50&before=<nextCursor>
```

### WebSocket Chat Event

Connected fans watching the same match receive accepted messages as:

```json
{
  "type": "chat",
  "matchId": "demo",
  "message": {
    "id": "uuid",
    "userId": "uuid",
    "name": "Cricket Fan",
    "text": "India needs a strong finish!",
    "createdAt": "timestamp"
  }
}
```

Chat is a separate event type and does not alter ball events. Reconnecting clients can retrieve missed messages using the history endpoint.

## AI Commentary and Ask the Match

### POST /api/matches/:id/ask

Requires `Authorization: Bearer JWT_TOKEN`. Ask a question about persisted match information:

```json
{
  "question": "Who is currently batting?"
}
```

Questions must contain 1–500 characters. Success returns `200`:

```json
{
  "answer": "The batting team is India. Recorded not-out batters: Aarav Sharma, ... ."
}
```

Unknown matches return `404`, invalid input returns `400`, and authenticated users are limited to 10 questions per minute (`429`). The answer is generated from the match, innings scorecards and statistics, and the latest 12 persisted deliveries. If Gemini is unavailable, the API gives a deterministic answer for supported score, run-rate, batter, bowler, and recent-delivery questions, and says when other information cannot be established.

### Commentary WebSocket Event

After a persisted delivery is broadcast, commentary may arrive as a separate event:

```json
{
  "type": "commentary",
  "matchId": "demo",
  "seq": 11,
  "commentary": {
    "id": "uuid",
    "text": "Aarav Sharma drives through the covers for four.",
    "createdAt": "timestamp"
  }
}
```

Commentary is generated asynchronously and stored in `ball_commentaries`, keyed uniquely by match and ball sequence. Provider failures are recorded and retried with exponential backoff; they do not delay scoring or the `ball` event. Commentary is live-only on WebSockets; no commentary history endpoint is currently provided.

## WebSocket Feed

### `ws://localhost:4000/ws?matchId=demo&since=10`

This read-only native WebSocket endpoint accepts one valid match ID and an optional non-negative integer `since` sequence (defaults to `0`). Unknown matches and invalid parameters are rejected during the HTTP upgrade.

Each committed delivery is broadcast as:

```json
{
  "type": "ball",
  "seq": 11,
  "matchId": "demo",
  "ball": {
    "id": "uuid",
    "inningsNumber": 1,
    "overNumber": 2,
    "ballNumber": 1,
    "batter": "Batter Name",
    "bowler": "Bowler Name",
    "batterRuns": 1,
    "extras": 0,
    "totalRuns": 1,
    "wicket": false,
    "wicketType": null,
    "playerOut": null,
    "deliveryType": "single",
    "legalDelivery": true,
    "extrasBreakdown": {
      "wides": 0,
      "noBalls": 0,
      "byes": 0,
      "legByes": 0,
      "penalty": 0
    },
    "createdAt": "timestamp"
  },
  "score": {
    "inningsNumber": 1,
    "battingTeam": "India",
    "runs": 101,
    "wickets": 2,
    "legalBalls": 61,
    "overs": "10.1",
    "runRate": 9.93,
    "extras": {
      "wides": 2,
      "noBalls": 1,
      "byes": 0,
      "legByes": 0,
      "penalty": 0
    }
  }
}
```

After reconnecting, set `since` to the last sequence the client received. The server replays all subsequent persisted balls in order, then flushes buffered live balls. Slow or abusive connections are closed and can resume from their last received sequence.

After prediction scoring, connected clients also receive a separate `leaderboard` event containing the current leaderboard snapshot. This does not change the `ball` event format.
