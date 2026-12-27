import assert from "node:assert/strict";
import express from "express";
import type { AddressInfo } from "node:net";
import type { AuthUser } from "../src/auth";
import { createChatRouter } from "../src/routes/chat";
import type { Pool } from "pg";

const user: AuthUser = {
  id: "interactions-test-user",
  email: "interactions-test@twiggy.local",
  name: "Interactions Test",
  city: "Bengaluru",
  address: null,
  lat: null,
  lng: null,
  diet: "veg",
  allergens: [],
  default_budget: 500,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function run(): Promise<void> {
  const pool = {
    query: async (sql: string) => {
      if (sql.includes("SELECT AVG(lat)")) {
        return { rows: [{ lat: 12.97, lng: 77.59 }] };
      }
      if (sql.includes("FROM restaurants r")) {
        return {
          rows: [{
            id: "R001",
            name: "Test Restaurant",
            city: "Bengaluru",
            cuisine: "South Indian",
            rating: 4.7,
            open_hours: "09:00-22:00",
            is_open: true,
            price_band: 2,
            lat: 12.97,
            lng: 77.59,
            prep_minutes: 15,
            description: "Test catalog description",
          }],
        };
      }
      return { rows: [] };
    },
  } as unknown as Pool;

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = user;
    next();
  });
  app.use("/api", createChatRouter(pool, (_req, _res, next) => next()));

  const server = app.listen(0, "127.0.0.1");
  const originalFetch = globalThis.fetch;
  const clientFetch = originalFetch.bind(globalThis);
  let interactionCallCount = 0;
  globalThis.fetch = async (request, init) => {
    interactionCallCount += 1;
    const url = new URL(request.toString());
    const headers = new Headers(init?.headers);
    const body: unknown = JSON.parse(String(init?.body));

    assert.equal(url.origin, "https://generativelanguage.googleapis.com");
    assert.equal(url.pathname, "/v1beta/interactions");
    assert.equal(url.search, "", "the API key must not be sent in the URL");
    assert.equal(headers.get("x-goog-api-key") === process.env.GEMINI_API_KEY, true);
    assert.equal(headers.has("x-goog-api-key"), true);
    assert.ok(isRecord(body));
    assert.equal(
      body.model === (process.env.GEMINI_MODEL || "gemini-4-hydrogen"),
      true,
      "the configured model must be used"
    );
    assert.equal(body.store, false);
    assert.equal(typeof body.system_instruction, "string");
    assert.ok(Array.isArray(body.tools));
    assert.ok(body.tools.every((tool) => isRecord(tool) && tool.type === "function"));

    if (interactionCallCount === 1) {
      assert.ok(Array.isArray(body.input));
      assert.deepEqual(
        body.input.map((step: unknown) => isRecord(step) ? step.type : undefined),
        ["user_input", "model_output", "user_input"]
      );
      return new Response(JSON.stringify({
        id: "interaction-smoke-test",
        status: "requires_action",
        steps: [{
          type: "function_call",
          id: "search-call-1",
          name: "search_restaurants",
          arguments: { city: "Bengaluru" },
        }],
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }

    assert.equal(interactionCallCount, 2, "one tool result should continue the same stateless interaction");
    assert.ok(Array.isArray(body.input));
    const functionCall = body.input.find(
      (step: unknown) => isRecord(step) && step.type === "function_call"
    );
    const functionResult = body.input.find(
      (step: unknown) => isRecord(step) && step.type === "function_result"
    );
    assert.ok(isRecord(functionCall));
    assert.ok(isRecord(functionResult));
    assert.equal(functionResult.call_id, "search-call-1");
    assert.equal(functionResult.name, "search_restaurants");
    return new Response(JSON.stringify({
      id: "interaction-smoke-test-2",
      status: "completed",
      steps: [{
        type: "model_output",
        content: [{ type: "text", text: "Found a restaurant." }],
      }],
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };

  try {
    await new Promise<void>((resolve, reject) => {
      server.once("listening", resolve);
      server.once("error", reject);
    });
    const address = server.address() as AddressInfo;
    const response = await clientFetch(`http://127.0.0.1:${address.port}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "Find dosa in Bengaluru",
        history: [
          { role: "user", content: "I want South Indian food." },
          { role: "assistant", content: "Which city?" },
        ],
      }),
    });
    assert.equal(response.status, 200);
    const result: unknown = await response.json();
    assert.ok(isRecord(result));
    assert.equal(result.reply, "Found a restaurant.");
    assert.equal(interactionCallCount, 2);
    console.log("Gemini Interactions API protocol test passed without an external request.");
  } finally {
    globalThis.fetch = originalFetch;
    if (server.listening) {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
      });
    }
  }
}

run().catch((error: unknown) => {
  console.error("Gemini Interactions API protocol test failed", error);
  process.exitCode = 1;
});
