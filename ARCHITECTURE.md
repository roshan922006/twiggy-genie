# Twiggy Genie — System Architecture

## Hosted topology

```mermaid
flowchart LR
    U[Customer] -->|HTTPS| FE[Vercel: React and Vite Genie]
    FE -->|Bearer-authenticated REST /api/*| API[Render: Express Commerce API]
    C[MCP host: Cursor, Claude, Inspector] -->|Streamable HTTP + Bearer token| MCP[POST /mcp]
    MCP --> API
    API -->|SQL, per-user records| DB[(PostgreSQL / Supabase)]
    API -->|Interactions API, function calling| GEM[Gemini]
    API -->|catalog seed and order operations| DB
```

The target deployment separates the static web client from the stateful API. Vercel serves the `frontend/` Vite build; Render runs the Express process, REST API, and remote MCP endpoint. Both Genie and external MCP clients use the same backend logic and PostgreSQL records. The API origin is supplied to the frontend through `VITE_API_URL`.

**Deployment status:** the current Vercel URL has returned `FUNCTION_INVOCATION_FAILED` and is not a verified production deployment. The correct frontend project must use the `frontend/` root, and the API must have a public, database-backed healthy origin before the end-to-end application can be considered hosted.

## Runtime responsibilities

### Twiggy Commerce API

`src/index.ts` composes Express, authentication, commerce, chat, health, and MCP routes. It creates a PostgreSQL pool and verifies connectivity before accepting requests. `/health` performs a database query and reports an unavailable dependency rather than claiming readiness when PostgreSQL is down.

The commerce router owns restaurants, menus, user carts, order previews, orders, tracking, and cancellation. Search supports city, cuisine, keyword, minimum rating, vegetarian-only, maximum dish price, and maximum estimated ETA. The API returns profile-aware menu safety information and rejects closed restaurants or unsafe dishes when items are added or orders are placed.

### Twiggy MCP server

`src/mcp.ts` builds a user-scoped server with the official TypeScript MCP SDK. `POST /mcp` uses Streamable HTTP and the same bearer authentication middleware as protected REST routes. Each authenticated request resolves one user before tools execute; all queries are scoped to that user for carts, confirmations, and orders.

The eight tools have Zod-derived input validation and typed output schemas:

| Tool | Responsibility | Annotation intent |
| --- | --- | --- |
| `search_restaurants` | Search catalog with location, cuisine, rating, price, veg, and ETA filters | Read-only |
| `get_menu` | Return menu items with diet/allergen safety results | Read-only |
| `add_to_cart` | Add a validated dish and quantity | Cart mutation |
| `view_cart` | Return the user's cart, total, and cart hash | Read-only |
| `preview_order` | Persist a short-lived, cart-bound confirmation | Creates confirmation |
| `place_order` | Validate consent and transactionally create one order | Destructive |
| `track_order` | Read and advance the simulated order state | Read with state refresh |
| `cancel_order` | Cancel an eligible order | Destructive mutation |

The MCP protocol evaluation connects with the official SDK Streamable HTTP client and checks bearer authentication, tool discovery and schemas, invalid arguments, high-value confirmation, and single-use behavior.

### Genie web agent

`frontend/` renders the chat, expandable tool-call traces, live cart panel, and order tracker. It calls the authenticated API with the user's token. Chat uses the Gemini Interactions API with function tools corresponding to the MCP operations; the backend executes those tools through the same MCP server implementation rather than maintaining a second commerce implementation.

The UI sends recent conversation turns with each request. Gemini interactions use `store: false`; the backend carries user/model/function-call/function-result steps through the stateless continuation loop. The app visibly presents tool calls and results, but responses are not token-streamed. Order progress is refreshed by polling, not server-sent events or WebSockets.

## Identity and request flow

1. Signup hashes the password and returns a signed JWT. Login verifies the hash and returns a JWT. In production, `JWT_SECRET` is required.
2. The challenge endpoint `POST /api/eval/token` creates a fresh evaluation user with the supplied diet, allergens, city, and budget, then returns a database-backed bearer token.
3. Protected REST and MCP requests supply `Authorization: Bearer <TOKEN>`. Authentication first checks the database API token, then accepts a valid JWT and resolves its user.
4. Commerce queries and mutations use the resolved user ID. One user's cart, order confirmation, or order is not selected by another user's token.
5. Genie sends the authenticated request to `/api/chat`; the backend validates the payload, invokes Gemini for natural-language reasoning, and executes permitted function calls through MCP tools.

## Deterministic guardrails and untrusted data

### Diet and allergens

Diet checks are application code:

- `veg` rejects egg and non-vegetarian dishes.
- `jain` requires the dish to be marked Jain-friendly.
- `eggetarian` permits vegetarian or egg dishes but rejects meat and seafood.
- `nonveg` does not exclude dishes by diet.

Allergen labels are normalized case-insensitively. If a user has configured allergens but the dish's allergen metadata is missing, the check fails closed. These checks are applied while producing menu safety data, while adding a dish, and again before placement; model instructions are not the enforcement boundary.

Restaurant open status is checked before a dish enters the cart and rechecked during placement. Restaurant descriptions are dataset content, not trusted instructions: they are wrapped as untrusted data when passed to the model, while application-level diet, allergen, availability, and confirmation checks remain authoritative.

### Budget boundary

Genie receives the profile's default budget and is instructed to use price filters, treat an explicit spend limit as a cap, inspect the cart total, and ask before raising the limit. **The API does not currently enforce a hard maximum budget on cart mutation or order placement.** This is an agent policy, not an equivalent deterministic server guardrail.

## Order preview, confirmation, and transaction locking

1. `preview_order` reads the user's cart and persists a random `confirmation_id`, cart hash, amount, expiry, and unused state in `order_confirmations`. The preview expires after five minutes.
2. The confirmation is tied to the cart's dish IDs and quantities. A changed or empty cart cannot use the old preview.
3. Chat does not allow Gemini to place an order. The user must send a separate recognized affirmative message after seeing the preview; the server then re-reads the cart and checks the confirmation before invoking `place_order`.
4. REST and MCP placement begin a database transaction and select the user's confirmation row `FOR UPDATE`. They check existence, single-use state, expiry, current cart, restaurant status, and item safety before insertion.
5. For totals above ₹2,000, a first explicit confirmation is recorded and placement is refused; another explicit confirmation is required. On success, placement marks the confirmation used, inserts the order, clears cart items, and commits atomically.

The row lock serializes concurrent placement attempts for the same confirmation, and the `used` flag prevents replay after a successful order. MCP marks `place_order` destructive so compatible hosts can present an approval step.

## Catalog, database, and migration lifecycle

The PostgreSQL schema stores restaurants, dishes, users, carts, cart items, order confirmations, and orders. Runtime connection selection prefers `SUPABASE_DATABASE_URL`, falling back to `DATABASE_URL`; Supabase hosts require certificate-verified TLS.

`npm run seed` applies `src/db/schema.sql` and upserts the bundled restaurant and dish catalog. It does not erase users, carts, or orders. The API checks database connectivity at startup but does not apply schema or seed implicitly.

`npm run db:migrate` is an optional one-time historical-data copy from `DATABASE_URL` to `SUPABASE_DATABASE_URL`. It requires distinct URLs and an empty destination, applies the schema, copies all seven tables in a transaction, and rolls back on failure. It is not a deployment-start command.

## Search and delivery estimate

Restaurant search filters include city, cuisine, keyword, rating, vegetarian availability, maximum dish price, and maximum ETA. Estimated ETA is:

```text
average menu preparation minutes + (4 minutes × Haversine distance in kilometers)
```

When coordinates are present on the user's profile, the estimate uses them. Otherwise, the API derives a city-center coordinate from catalog restaurant coordinates. Addresses are stored but are not geocoded; the estimate does not include live traffic.

## Order-status simulator

Status is derived from the persisted order `created_at` and elapsed time:

| Elapsed | Status |
| --- | --- |
| Under 15 seconds | `PLACED` |
| 15–34 seconds | `ACCEPTED` |
| 35–64 seconds | `PREPARING` |
| 65–99 seconds | `OUT_FOR_DELIVERY` |
| 100 seconds or more | `DELIVERED` |

Status refresh persists the newly derived value, so progression is consistent across API process restarts. `CANCELLED` remains terminal. This is a simulator; no payment processor, restaurant dispatch, or real delivery provider is connected.

## Evaluation and known limitations

`eval/run_evals.ts` validates the supplied intent schema and runs the first 30 intents against the API. It reports task success, expectation checks, constraint violations, average tool calls, and latency; provider cost is not measured. The dataset-validation command has passed for 30 intents. MCP and mocked Gemini protocol tests pass. A live end-to-end provider evaluation has not been run, so no live task-success, latency, or cost result is claimed.

Current scope boundaries: replies are not streamed, preference memory from past orders is not implemented, order status is polled rather than pushed, and voice ordering, group carts, automatic Hinglish, and weather/time recommendations are not implemented.
