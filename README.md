# Twiggy Genie

Twiggy Genie is a food-ordering assistant with a React/Vite frontend, an authenticated Express API, PostgreSQL persistence, a Gemini Interactions API chat route, and eight MCP tools.

## Status and verification

- Local frontend: `http://localhost:5173`
- Local API: `http://localhost:3000`; database-backed health check: `GET /health`
- Local MCP endpoint: `http://localhost:3000/mcp`
- Hosted URLs: not deployed from this workspace
- MCP protocol smoke test: passed locally
- Gemini Interactions protocol test: passed with a mocked provider (no external request)
- Eval dataset validation: 30 intents validated
- Live Gemini eval metrics: not run; see [Evals](#evals)

## Local setup

Requirements: Node.js and a reachable PostgreSQL database.

1. Install the backend and frontend dependencies:

   ```sh
   npm install
   npm install --prefix frontend
   ```

2. Create a local `.env` file and set the variables listed below. Never commit an environment file or paste its values into issue trackers or chat.

   - Set `DATABASE_URL` to your PostgreSQL URL, or set `SUPABASE_DATABASE_URL`. If both are set, runtime and seed commands prefer `SUPABASE_DATABASE_URL`.
   - Set `GEMINI_API_KEY` for chat. `GEMINI_MODEL` is optional and defaults to `gemini-4-hydrogen`.
   - `JWT_SECRET` is required in production. Local development uses a built-in development fallback if it is omitted.
   - `PORT` is optional locally; the default is `3000`.

3. Initialize the schema and catalog, then start the backend:

   ```sh
   npm run seed
   npm start
   ```

   Seeding applies `src/db/schema.sql` and upserts the bundled restaurants and dishes. It does not erase user, cart, or order records. The API checks database connectivity before listening; it does not automatically create the schema on startup.

4. In a second terminal, start the frontend:

   ```sh
   npm --prefix frontend run dev
   ```

   The frontend defaults to `http://localhost:3000` for its API. To point it elsewhere, set `VITE_API_URL` before starting Vite. In PowerShell:

   ```powershell
   $env:VITE_API_URL = "https://<backend-host>"
   npm --prefix frontend run dev
   ```

### Optional database migration

Use `npm run db:migrate` only when copying an existing PostgreSQL database into a new, empty Supabase database. Configure `DATABASE_URL` as the source and `SUPABASE_DATABASE_URL` as the destination. The command creates/applies the schema and copies restaurants, dishes, users, carts, cart items, order confirmations, and orders in one transaction. It refuses to copy if any destination table already contains rows and does not run automatically during startup or deployment. For a new empty database, use `npm run seed` instead.

## Eval-user token and protected API

`POST /api/eval/token` is an unauthenticated, evaluation-only endpoint that creates a persistent eval user and returns its bearer token. Example request:

```sh
curl -X POST http://localhost:3000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

The response shape is `{"token":"<TOKEN>"}`. Use that token for protected endpoints:

```sh
curl http://localhost:3000/api/cart \
  -H "Authorization: Bearer <TOKEN>"
```

The eval runner creates a separate user for each intent and does not clean those users up afterward; use a test database. Do not expose eval tokens in logs or source control.

## MCP client

The authenticated Streamable HTTP endpoint is `/mcp`. Obtain a bearer token as above, then connect with a client that supports Streamable HTTP and custom headers. For example, MCP Inspector can connect to `http://localhost:3000/mcp` with:

```text
Authorization: Bearer <TOKEN>
```

A generic remote-server configuration (client-specific formats may differ) looks like:

```json
{
  "mcpServers": {
    "twiggy-genie": {
      "type": "http",
      "url": "http://localhost:3000/mcp",
      "headers": {
        "Authorization": "Bearer <TOKEN>"
      }
    }
  }
}
```

The server registers `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, and `cancel_order`. The `place_order` tool is marked destructive. Clients should ask for approval after showing the preview; orders above ₹2,000 require a second explicit user confirmation. The protocol test uses the official MCP SDK client and checks authentication, tool schemas, preview, reconfirmation, and single-use orders.

## Evals and tests

Validate the bundled intent data without contacting the backend or Gemini:

```sh
npx tsx eval/run_evals.ts --validate-only
```

Run the live eval after the API, seeded database, and Gemini configuration are available. In PowerShell:

```powershell
$env:API_BASE = "http://localhost:3000"
npx tsx eval/run_evals.ts
```

For a hosted API, replace the `API_BASE` value with its HTTPS origin. The runner evaluates the first 30 intents (at least 25), prints per-intent checks and aggregate metrics, and only evaluates expectations present in the dataset. Latency is measured; provider cost is not. A live run uses the configured Gemini provider and creates persistent eval users, so it may consume provider quota and should use a test database.

| Check | Result |
| --- | --- |
| `npm run build` (backend TypeScript) | Pass |
| `npm --prefix frontend run build` | Pass |
| `npm --prefix frontend run lint` | Pass |
| `npm run test:mcp` | Pass |
| `npm run test:gemini` | Pass; mocked, no external request |
| `npx tsx eval/run_evals.ts --validate-only` | Pass; 30 intents |
| Live Gemini eval metrics | Not run; requires configured API, database, and provider credentials |

Run the local MCP and Gemini protocol checks with `npm run test:mcp` and `npm run test:gemini`.

## Deployment

No hosted deployment or public GitHub push has been performed from this workspace.

### Render backend

- Create a Web Service from the repository root.
- Build command: `npm install && npm run build`
- Start command: `npm start`
- Health-check path: `/health` (returns success only when PostgreSQL is reachable)
- Configure `DATABASE_URL` or `SUPABASE_DATABASE_URL`, `JWT_SECRET`, and `GEMINI_API_KEY`; `GEMINI_MODEL` is optional. Render supplies `PORT`.
- Initialize a new database once with `npm run seed`, or use the optional one-time migration above. Do not run migration or seeding as an every-deploy/start command.

### Vercel frontend

- Import the same repository with the project root set to `frontend`.
- Use the Vite build command `npm run build` and output directory `dist`.
- Set `VITE_API_URL` to the backend HTTPS origin. It is a public frontend setting; do not put credentials in any `VITE_*` variable.
- Verify signup/login, chat, cart, and order tracking against the deployed API.

### UptimeRobot

Create an HTTP(S) monitor for `https://<render-host>/health` at a plan-supported interval (for example, five minutes). Confirm the monitor reports success after the database and backend are deployed. Monitoring is not a substitute for checking the hosting provider's sleep and availability policies.

### Git and environment-file hygiene

`.gitignore` ignores `.env` and `.env.*` files, including `.env.example`. Before pushing, verify that no environment file is staged or tracked and that no credentials appear in commit history.
