# Architecture

```text
 React/Vite frontend
 (VITE_API_URL)
       │ Bearer token on /api/*
       ▼
┌──────────────────────────── Express API ────────────────────────────┐
│ /health  /api/auth/*  /api/* commerce  /api/chat  POST /mcp         │
│ JWT or database API-token auth   │   deterministic guardrails       │
└────────────────┬─────────────────┴───────────────┬──────────────────┘
                 │                                 │
                 ▼                                 ▼
       PostgreSQL / Supabase              Gemini Interactions API
       users, catalog, carts,             model function calls
       confirmations, orders
                 ▲
                 │ authenticated Streamable HTTP
          MCP clients (8 tools)
```

## Startup, configuration, and persistence

`src/index.ts` loads dotenv before creating the API and database pool. Runtime database selection is `SUPABASE_DATABASE_URL` first, then `DATABASE_URL`; Supabase hosts use verified TLS. Startup performs a database connection check before listening. `GET /health` also checks PostgreSQL and returns a dependency failure when it is unavailable. Startup does not create tables or seed data.

The `npm run seed` command applies `src/db/schema.sql` and upserts only the bundled restaurant and dish catalog. `npm run db:migrate` is an optional one-time copy from `DATABASE_URL` to `SUPABASE_DATABASE_URL`: it applies the schema and copies restaurants, dishes, users, carts, cart items, order confirmations, and orders in a transaction. It rejects identical source/destination URLs and any non-empty destination table; it is not part of runtime startup.

## Authentication and interfaces

- Signup and login return a signed JWT. In production, `JWT_SECRET` is mandatory; local development has a development-only fallback.
- `POST /api/eval/token` creates a persistent evaluation user and returns a database-backed bearer token. It is unauthenticated and intended for evaluation, not regular account creation.
- Protected REST routes and `POST /mcp` use the same bearer authentication middleware. MCP is served over Streamable HTTP and exposes eight tools: restaurant search, menu, cart add/view, order preview/place, order tracking, and cancellation.
- The frontend sends authenticated requests to the configured `VITE_API_URL`; the default is `http://localhost:3000`.
- Chat calls Gemini's Interactions API using `GEMINI_API_KEY` in the request header and `GEMINI_MODEL` (default `gemini-4-hydrogen`). The request is stateless (`store: false`); the backend carries the conversation/tool steps through function results and invokes the same MCP server tools internally.

## Guardrails and consent

Diet and allergen checks are deterministic application logic, not model-only instructions. They are applied to menu results, cart additions, and again before order placement. Missing allergen metadata fails closed when the user has configured allergens. Closed restaurants are rejected when adding items and rechecked during placement. Dataset descriptions are marked as untrusted content before being passed to the chat model.

`preview_order` persists a random confirmation ID, cart hash, amount, expiry, and single-use state in PostgreSQL. Previews expire after five minutes. Placement verifies the current cart hash, expiry, restaurant status, and item safety. REST and MCP placement run in a database transaction and lock the confirmation row with `FOR UPDATE`; successful placement marks it used and inserts the order in that transaction, preventing replay and concurrent duplicate placement.

The chat handler ignores model requests to call `place_order`. A separate explicit affirmative user message is required after preview; the server then revalidates the preview and routes placement through the MCP tool. Totals above ₹2,000 require a second explicit affirmative confirmation after the first high-value confirmation is recorded.

## Restaurant search and delivery estimates

Search filters include city, cuisine, keyword, minimum rating, vegetarian availability, maximum dish price, and maximum ETA. ETA is estimated as average menu preparation time plus four minutes per kilometer using Haversine distance. Signup/profile coordinates are used when present; otherwise the backend estimates a city center from restaurant coordinates. Free-text addresses are stored but are not geocoded.

## Order status simulator

Order status is derived from persisted `created_at` and current time: `PLACED` before 15 seconds, `ACCEPTED` before 35 seconds, `PREPARING` before 65 seconds, `OUT_FOR_DELIVERY` before 100 seconds, then `DELIVERED`. Status progression survives process restarts; `CANCELLED` is terminal.
