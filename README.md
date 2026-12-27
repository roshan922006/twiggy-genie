# Twiggy Genie

**A guarded food-ordering agent, commerce API, and authenticated remote MCP server.**

Twiggy Genie lets a user describe a meal in natural language, discover matching restaurants and dishes, edit a cart across turns, review an order, explicitly confirm it, and track its simulated delivery. Genie uses the same commerce capabilities exposed to external MCP clients; diet and allergen decisions are enforced by the application, not left to the language model.

## Product at a glance

| Component | Responsibility | Hosted target |
| --- | --- | --- |
| **Twiggy Commerce API** | Identity, profiles, restaurant and menu search, carts, confirmations, orders, and status simulation | Render Web Service |
| **Twiggy MCP server** | Per-user, typed commerce tools over Streamable HTTP | Same API service at `/mcp` |
| **Genie** | React ordering experience with conversational history, visible tool traces, cart, and order tracker | Vercel static frontend |
| **Persistence and model** | PostgreSQL/Supabase data; Gemini function calling through the Interactions API | Managed PostgreSQL and Gemini API |

The catalog is seeded from the supplied dataset: **120 restaurants, 3,000 dishes, and 40 evaluation intents**. The project includes the JSON files used by seeding and evaluation.

### Submission coverage

| Brief area | Implementation |
| --- | --- |
| **M1 — Auth and profile** | Signup/login, hashed passwords, signed JWTs, profile preferences, and user-scoped carts and orders. |
| **M2 — Commerce API** | Restaurant filters, menus, delivery estimates, cart operations, closed-restaurant checks, order lifecycle simulation, and cancellation. |
| **M3 — MCP server** | Eight typed tools, bearer authentication per user, confirmation-bound placement, and a Streamable HTTP client smoke test using the official TypeScript SDK. |
| **M4 — Genie agent** | Gemini Interactions API function calling over the MCP tool implementation, recent-turn context, visible tool traces, cart preview, and server-verified consent. |
| **M5 — Guardrails** | Deterministic diet/allergen checks, closed-restaurant checks, single-use order confirmations, high-value reconfirmation, and untrusted catalog-data handling. |
| **M6 — Evals** | Runner for 30 of the 40 supplied intents, with per-intent checks and aggregate task success, violations, tool calls, and latency. Provider cost is not measured. |

## Hosted status

**A verified public demo is not available yet.** The current Vercel deployment reports `FUNCTION_INVOCATION_FAILED`; it is not a working demo. The frontend must be deployed from the repository's `frontend/` directory, and `VITE_API_URL` must point to a deployed API. The Express/MCP API and database must be healthy before Genie can authenticate or place orders. Publish a production URL only after those checks pass.

## User and API contracts

### Authentication

- `POST /api/auth/signup` creates a user and returns a JWT.
- `POST /api/auth/login` verifies a password and returns a JWT.
- `GET /api/auth/me` and `PATCH /api/auth/profile` read and update the authenticated profile.
- Protected REST calls and MCP requests use `Authorization: Bearer <TOKEN>`.
- Production requires `JWT_SECRET`. Passwords are hashed; user records own their carts, confirmations, and orders.

### Automated evaluation token

The challenge contract is implemented by `POST /api/eval/token`. It is unauthenticated and creates a fresh persistent evaluation user; use a test database and do not expose the returned token.

```sh
curl -X POST "https://<API_ORIGIN>/api/eval/token" \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

Response shape:

```json
{"token":"<TOKEN>"}
```

Use the token with protected routes, for example:

```sh
curl "https://<API_ORIGIN>/api/cart" \
  -H "Authorization: Bearer <TOKEN>"
```

### Commerce endpoints

| Method and path | Purpose |
| --- | --- |
| `GET /api/restaurants` | Search by `city`, `cuisine`, `query`, `minRating`, `vegOnly`, `maxPrice`, and `maxEta`. |
| `GET /api/restaurants/:id/menu` | Return the menu with user-specific diet and allergen safety results. |
| `GET /api/cart` | Read the authenticated user's cart and total. |
| `POST /api/cart/items` | Add a dish after restaurant and safety checks. |
| `PATCH /api/cart/items/:dishId` / `DELETE /api/cart/items/:dishId` | Change quantity or remove a cart item. |
| `POST /api/orders/preview` | Create a five-minute confirmation bound to the current cart. |
| `POST /api/orders` | Place an order only with a valid confirmation ID; high-value orders require a second confirmation. |
| `GET /api/orders/:id` / `POST /api/orders/:id/cancel` | Read simulated progress or cancel an eligible order. |
| `GET /health` | Check API and PostgreSQL readiness; returns failure when the database is unavailable. |

### MCP client connection

The remote MCP endpoint is `https://<API_ORIGIN>/mcp`. Connect using Streamable HTTP and send the user's bearer token on MCP requests. MCP Inspector configuration:

```text
Transport: Streamable HTTP
URL: https://<API_ORIGIN>/mcp
Header: Authorization: Bearer <TOKEN>
```

A generic configuration for clients supporting remote HTTP MCP servers is:

```json
{
  "mcpServers": {
    "twiggy-genie": {
      "type": "http",
      "url": "https://<API_ORIGIN>/mcp",
      "headers": {
        "Authorization": "Bearer <TOKEN>"
      }
    }
  }
}
```

Exact configuration shape varies by MCP client. The server exposes:

1. `search_restaurants`
2. `get_menu`
3. `add_to_cart`
4. `view_cart`
5. `preview_order`
6. `place_order`
7. `track_order`
8. `cancel_order`

`place_order` is annotated as destructive. An MCP host should obtain user approval after showing the preview; for a total above ₹2,000, it must obtain a second explicit approval.

## Safety, consent, and order lifecycle

- **Diet:** vegetarian users cannot add egg or non-vegetarian dishes; Jain users require Jain-friendly dishes; eggetarian users cannot add meat or seafood.
- **Allergens:** checks are case-insensitive. If a user has configured allergens and a dish's allergen metadata is missing, the dish is blocked.
- **Restaurant availability:** closed restaurants are rejected when adding items and checked again at order placement.
- **Order consent:** Genie must preview first and cannot place an order in response to a model-generated tool call. A separate affirmative user message is required; the server validates the current cart and confirmation.
- **Replay and race protection:** confirmations expire after five minutes, are bound to cart contents, are locked during placement, and are marked single-use in the database transaction.
- **High-value orders:** totals above ₹2,000 require a second explicit confirmation after the first confirmation is recorded.
- **Prompt injection:** restaurant descriptions are treated as untrusted catalog data and wrapped before they are supplied to the model. The same deterministic checks still apply to tool results and placement.
- **Budget behavior:** Genie receives the profile budget and is instructed to use price filters and inspect the cart total. A hard server-side maximum-budget rejection is not currently implemented.

Orders are simulated; the application does not charge a payment method or send orders to real restaurants.

## Evaluation and quality checks

Validate the supplied intent data:

```sh
npx tsx eval/run_evals.ts --validate-only
```

Run the end-to-end evaluation against a deployed API and a test database. Set `API_BASE` to the API's HTTPS origin before running:

```powershell
$env:API_BASE = "https://<API_ORIGIN>"
npx tsx eval/run_evals.ts
```

The runner evaluates the first 30 intents, creates a separate persistent evaluation user per intent, and reports task success, expectation checks, constraint violations, average tool calls, and latency. Its cost field explicitly reports that provider cost is not measured. Run it only with an available Gemini configuration; it may consume provider quota and leave evaluation users in the database.

| Verification | Result |
| --- | --- |
| Backend TypeScript build — `npm run build` | Pass |
| Frontend type-check and production build — `npm --prefix frontend run build` | Pass |
| Frontend lint — `npm --prefix frontend run lint` | Pass |
| MCP protocol test — `npm run test:mcp` | Pass; authentication, schemas, preview, reconfirmation, and replay checks |
| Gemini protocol test — `npm run test:gemini` | Pass; provider is mocked, no external request |
| Intent data validation — `npx tsx eval/run_evals.ts --validate-only` | Pass; 30 intents validated |
| Live end-to-end intent metrics | Not run; no verified hosted API/provider evaluation, so no task-success, latency, or cost figures are claimed |

## Deployment configuration

### Render — API and MCP

- Repository root: project root.
- Build command: `npm install && npm run build`
- Start command: `npm start`
- Health-check path: `/health`
- Configure `DATABASE_URL` or `SUPABASE_DATABASE_URL`, `JWT_SECRET`, and `GEMINI_API_KEY` in the service's secret environment settings. `GEMINI_MODEL` is optional; the application defaults to `gemini-4-hydrogen`. Render supplies `PORT`.
- Initialize a new database once with `npm run seed`; this applies the schema and upserts the bundled catalog.

### Vercel — Genie frontend

- Import the repository with **Root Directory** set to `frontend` and framework preset **Vite**.
- Build command: `npm run build`; output directory: `dist`.
- Set `VITE_API_URL` to the public HTTPS origin of the Render API. This value is embedded in the browser bundle, so it must be a public origin only—never a credential or private key.
- Verify the deployed frontend can reach `/health`, authenticate, chat, update the cart, and track an order.

### PostgreSQL, optional migration, and uptime

Runtime database selection prefers `SUPABASE_DATABASE_URL`, then `DATABASE_URL`; Supabase connections use certificate-verified TLS. The API does not create schema during startup.

For a new database, use `npm run seed`. For an optional one-time migration, set `DATABASE_URL` as the source and `SUPABASE_DATABASE_URL` as the destination, then run `npm run db:migrate`. Migration copies restaurants, dishes, users, carts, cart items, order confirmations, and orders transactionally, and refuses a destination containing rows. Do not run it as an every-deploy command.

Configure UptimeRobot to monitor `https://<API_ORIGIN>/health` at an interval allowed by the hosting plan. A successful health response requires PostgreSQL to be reachable.

## Known scope boundaries

- Tool-call traces are visible in Genie; replies are request/response, not token-streamed.
- The order tracker refreshes status by polling; it does not push status through SSE or WebSockets.
- Preference memory from historical orders, voice ordering, group carts, weather-based suggestions, and automatic Hinglish responses are not implemented and are not claimed as working bonuses.
- `.gitignore` excludes `.env` and `.env.*` files. Configure provider secrets through the hosting provider's secret settings; no environment file is required in the repository.

See [ARCHITECTURE.md](./ARCHITECTURE.md) for request flows, trust boundaries, persistence, and confirmation locking.
