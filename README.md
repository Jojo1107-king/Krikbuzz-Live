<<<<<<< HEAD
# Krikbuzz Live

Krikbuzz Live is a real-time cricket match centre built with React, Vite, Express, native WebSockets, PostgreSQL, and Gemini AI.

The repository includes the backend foundations, authentication, live cricket scoring, native WebSocket delivery, over predictions, persistent fan chat, and Gemini-powered match assistance. The frontend remains initialized for future development.

## Technology

- React, Vite, TypeScript, Tailwind CSS v4
- React Router, Axios, Lucide React
- Node.js, Express, TypeScript, native `ws`
- PostgreSQL with `pg`
- JWT authentication and bcrypt
- Gemini-powered moderation, ball commentary, and match questions

## Development Setup

```powershell
cd backend
npm install

cd ..\frontend
npm install
```

Copy both `.env.example` files to local environment files before later application phases.

## Root Scripts

```powershell
npm run dev:backend
npm run dev:frontend
npm run build
npm run typecheck
npm run lint
npm run format:check
```

## Phase 2 Database Setup

Create `backend/.env` using `backend/.env.example` as a placeholder template. Set `DATABASE_URL` to the local PostgreSQL database. Run migrations with:

```powershell
cd backend
npm run migrate
```

## Authentication

The backend provides:

- `POST /api/auth/signup`
- `POST /api/auth/login`
- Bearer JWT authentication middleware
- Fan/admin role authorization
- Development-only environment-based admin bootstrap

Set `JWT_SECRET` and `JWT_EXPIRES_IN` in `backend/.env` for deployments. Public signup always assigns the `fan` role.

Development admin bootstrap is enabled only when `NODE_ENV` is not `production` and both `DEV_ADMIN_EMAIL` and `DEV_ADMIN_PASSWORD` are set.

## Live Match Scoring

The backend creates or resumes the `demo` match at startup and simulates deliveries every 2.5 seconds. Each delivery is committed to PostgreSQL before it becomes available from the match API. Sequence numbers are allocated under a row lock, and a PostgreSQL advisory lock prevents multiple backend instances from simulating the same demo match.

Available match endpoints:

- `GET /api/matches`
- `GET /api/matches/:id`
- `GET /api/matches/:id/balls?since=<seq>`

Ball sequence numbers are match-wide and results are returned in ascending order. Innings, batting, bowling and extras totals are recovered from persisted deliveries; wides and no-balls do not count as legal deliveries.

## Native WebSocket Feed

Connect to `ws://localhost:4000/ws?matchId=demo&since=10`. The read-only WebSocket feed returns each ball as a JSON `ball` event with its match-wide sequence and score snapshot. On reconnect, send the last received sequence in `since`; the server replays missing deliveries before switching to live updates.

The hub registers subscribers before reading the replay high-water mark, buffers post-mark events during replay, and suppresses duplicates by sequence. PostgreSQL is read once per replay page, not once per connected client per live delivery. The hub publishes through an interface that can later be backed by Redis Pub/Sub for multi-instance broadcast.

## Predictions and Leaderboard

Authenticated fans can submit one run-bucket prediction for the upcoming over using `POST /api/matches/:id/predictions`. Deliveries persisted in an over—including wides and no-balls—lock further predictions for that over. The backend scores predictions from persisted run totals in the delivery transaction, then broadcasts a separate leaderboard WebSocket event. See [the API documentation](./docs/api-documentation.md) for the request, response, and error contracts.

## Fan Chat and Moderation

Authenticated fans can post moderated messages using `POST /api/matches/:id/chat`; match chat history is available through the paginated `GET /api/matches/:id/chat` endpoint. Gemini moderation uses `GEMINI_API_KEY` when configured, with a local conservative moderation fallback for unavailable service, and accepted messages are broadcast as a separate WebSocket `chat` event. Chat rate limits are stored and serialized in PostgreSQL, so reconnecting does not reset them.

## Frontend

The React frontend is served separately during development:

```powershell
cd frontend
npm install
npm run dev
```

Vite defaults to `http://localhost:5173`. Configure `frontend/.env` from `frontend/.env.example` so `VITE_API_URL` points to the backend and `VITE_WS_URL` points to its native WebSocket origin.

Frontend validation:

```powershell
cd frontend
npm test
npm run typecheck
npm run lint
npm run build
```

## Production Security

Set `NODE_ENV=production`, `DATABASE_URL`, `JWT_SECRET`, and `FRONTEND_URL` before startup. In production, `JWT_SECRET` must contain at least 32 characters and `FRONTEND_URL` must contain an HTTPS origin (multiple origins may be comma-separated). Frontend and WebSocket origins are validated against this allowlist.

The backend never exposes database errors or stack traces. `GEMINI_API_KEY` is optional for availability fallback mode, but is required for live Gemini moderation and AI answers. Terminate the HTTPS frontend and reverse proxy separately; configure TLS on the proxy and set WebSocket upgrade forwarding to port 4000.

## AI Commentary and Ask the Match

Persisted deliveries are queued for asynchronous Gemini commentary. Commentary is stored per match/ball sequence and sent over WebSockets as a separate `commentary` event; provider failures are retried without delaying scoring or ball broadcasts. Authenticated fans can ask match questions through `POST /api/matches/:id/ask`. Answers use PostgreSQL-derived scorecards, player statistics, and recent deliveries; when Gemini is unavailable, supported questions receive deterministic answers and unsupported questions receive an explicit unknown-information response. Configure `GEMINI_API_KEY` and optionally adjust `GEMINI_COMMENTARY_TIMEOUT_MS` and `GEMINI_ASK_TIMEOUT_MS` in `backend/.env`.

See [the API documentation](./docs/api-documentation.md) for the Ask request contract, rate limit, commentary event, and retry behavior.

## Production Architecture

- Frontend: Vercel from the `frontend` directory
- Backend: Render Web Service from the `backend` directory
- Database: Neon PostgreSQL
- Source: GitHub

The frontend calls the backend through `VITE_API_URL` and connects native WebSockets through `VITE_WS_URL`. The backend serves HTTP and WebSocket traffic on the same Node.js HTTP server and reads Render's `PORT`.

## Environment Variables

Backend:

```text
DATABASE_URL=<Neon PostgreSQL pooled connection string>
DATABASE_POOL_MAX=5
JWT_SECRET=<32-plus-character secret>
JWT_EXPIRES_IN=7d
NODE_ENV=production
PORT=<provided by Render>
FRONTEND_URL=https://your-project.vercel.app
GEMINI_API_KEY=<Gemini API key>
GEMINI_MODEL=gemini-1.5-flash
GEMINI_REQUEST_TIMEOUT_MS=5000
GEMINI_MODERATION_TIMEOUT_MS=1500
GEMINI_COMMENTARY_TIMEOUT_MS=5000
GEMINI_ASK_TIMEOUT_MS=8000
TRUST_PROXY_HOPS=1
```

Frontend:

```text
VITE_API_URL=https://your-render-service.onrender.com
VITE_WS_URL=wss://your-render-service.onrender.com
```

Use the Neon pooled connection string with `sslmode=require`. Never commit real credentials.

## Deploying

### Neon

1. Create a Neon project and database.
2. Copy the pooled PostgreSQL connection string.
3. Before deployment, back up the target database.
4. Use the connection string as Render's `DATABASE_URL`.

### Render

The repository includes [render.yaml](./render.yaml). Configure or create the Web Service with:

- Root/build directory: `backend`
- Build: `npm ci && npm run build`
- Start: `npm run migrate && npm start`
- Health check: `/api/health`

Set `NODE_ENV=production`, `DATABASE_URL`, `JWT_SECRET`, `FRONTEND_URL`, and Gemini settings in Render. Render supplies `PORT`; do not hardcode it in source.

Migrations are additive and tracked by `schema_migrations`. Run migrations against the production database only after confirming a backup:

```powershell
cd backend
npm run migrate
```

Do not reset or drop the database. The current migration runner does not drop existing tables.

### Vercel

Set the project root to `frontend` and add:

- `VITE_API_URL=https://your-render-service.onrender.com`
- `VITE_WS_URL=wss://your-render-service.onrender.com`

The frontend includes [vercel.json](./frontend/vercel.json) to preserve React Router refreshes.

The production backend must allow the exact Vercel origin through `FRONTEND_URL`. WebSocket traffic must use `wss://` when the frontend uses HTTPS.

## Production Health and Shutdown

- HTTP health: `GET /api/health`
- Database health: `GET /api/health/database`
- Shutdown signals: `SIGTERM` and `SIGINT`

On deployment shutdown, the backend stops the simulator, commentary worker, WebSocket hub, HTTP listener and PostgreSQL pool in order.
=======
# Krikbuzz-Live
Real-time cricket match centre with love scoring, WebSockets, AI commentary, predictions and fan chat
>>>>>>> be6404b57023313ca28561fb005210cdc163ac3c
