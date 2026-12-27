import assert from "node:assert/strict";
import express, { RequestHandler } from "express";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Pool } from "pg";
import { createAuthRouter, AuthUser } from "../src/auth";
import { createMcpHandler } from "../src/mcp";

const token = "mcp-protocol-smoke-token";
const user: AuthUser = {
  id: "mcp-protocol-smoke-user",
  email: "mcp-protocol-smoke@twiggy.local",
  name: "MCP Protocol Test",
  city: "Bengaluru",
  address: null,
  lat: null,
  lng: null,
  diet: "veg",
  allergens: [],
  default_budget: 500,
};

function getToolText(result: unknown): string {
  assert.ok(typeof result === "object" && result !== null && "content" in result);
  assert.ok(Array.isArray(result.content));
  const textItem = result.content.find(
    (item: unknown): item is { type: "text"; text: string } =>
      typeof item === "object" &&
      item !== null &&
      "type" in item &&
      item.type === "text" &&
      "text" in item &&
      typeof item.text === "string"
  );
  assert.ok(textItem);
  return textItem.text;
}

async function run(): Promise<void> {
  const cartItems: Record<string, unknown>[] = [{
    dish_id: "D001",
    quantity: 1,
    name: "Test dish",
    price: 2101,
    restaurant_id: "R001",
    veg_type: "veg",
    jain_friendly: true,
    allergens: [],
    restaurant_name: "Test restaurant",
    is_open: true,
  }];
  const orders: Record<string, unknown>[] = [];
  let confirmation: {
    confirmation_id: string;
    user_id: string;
    cart_hash: string;
    total_amount: number;
    expires_at: Date;
    user_confirmed_at: Date | null;
    used: boolean;
  } | null = null;

  const query = async (sql: string, values: unknown[] = []) => {
    if (sql.includes("FROM users WHERE api_token = $1")) {
      return { rows: values[0] === token ? [user] : [] };
    }
    if (sql.includes("FROM carts WHERE user_id = $1")) {
      return { rows: [{ user_id: user.id, restaurant_id: "R001" }] };
    }
    if (sql.includes("FROM cart_items ci")) {
      return { rows: cartItems };
    }
    if (sql.startsWith("INSERT INTO order_confirmations")) {
      confirmation = {
        confirmation_id: String(values[0]),
        user_id: String(values[1]),
        cart_hash: String(values[2]),
        total_amount: Number(values[3]),
        expires_at: new Date(String(values[4])),
        user_confirmed_at: null,
        used: false,
      };
      return { rows: [] };
    }
    if (sql.startsWith("SELECT * FROM order_confirmations")) {
      return {
        rows: confirmation && confirmation.confirmation_id === values[0] ? [confirmation] : [],
      };
    }
    if (sql.startsWith("SELECT is_open FROM restaurants")) {
      return { rows: [{ is_open: true }] };
    }
    if (/SET\s+user_confirmed_at\s*=\s*NOW\(\)/i.test(sql)) {
      if (confirmation) confirmation.user_confirmed_at = new Date();
      return { rows: [] };
    }
    if (sql.startsWith("UPDATE order_confirmations SET used")) {
      if (confirmation) confirmation.used = true;
      return { rows: [] };
    }
    if (sql.startsWith("INSERT INTO orders")) {
      const order = {
        id: String(values[0]),
        user_id: String(values[1]),
        restaurant_id: String(values[2]),
        items: JSON.parse(String(values[3])),
        total_amount: Number(values[4]),
        status: "PLACED",
        created_at: new Date(),
      };
      orders.push(order);
      return { rows: [order] };
    }
    if (sql.startsWith("DELETE FROM cart_items")) {
      cartItems.length = 0;
      return { rows: [] };
    }
    return { rows: [] };
  };
  const pool = {
    query,
    connect: async () => ({ query, release: () => undefined }),
  } as unknown as Pool;

  const app = express();
  app.use(express.json());
  const { router, requireAuth } = createAuthRouter(pool);
  app.use("/api", router);

  const authHandler: RequestHandler = (req, res, next) => {
    Promise.resolve(requireAuth(req, res, next)).catch(next);
  };
  app.post("/mcp", authHandler, createMcpHandler(pool));

  const httpServer = app.listen(0, "127.0.0.1");
  let client: Client | undefined;
  let transport: StreamableHTTPClientTransport | undefined;

  try {
    await new Promise<void>((resolve, reject) => {
      httpServer.once("listening", resolve);
      httpServer.once("error", reject);
    });
    const address = httpServer.address();
    assert.ok(address && typeof address !== "string");
    const endpoint = new URL(`http://127.0.0.1:${address.port}/mcp`);
    const initializeRequest = {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "twiggy-genie-smoke-test", version: "1.0.0" },
      },
    };

    const unauthenticated = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(initializeRequest),
    });
    assert.equal(unauthenticated.status, 401, "MCP initialize must require a Bearer token");

    const invalidAuthorization = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer invalid-token",
      },
      body: JSON.stringify(initializeRequest),
    });
    assert.equal(invalidAuthorization.status, 401, "invalid Bearer tokens must be rejected");

    transport = new StreamableHTTPClientTransport(endpoint, {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    });
    client = new Client({ name: "twiggy-genie-smoke-test", version: "1.0.0" });
    await client.connect(transport);

    const { tools } = await client.listTools();
    assert.deepEqual(
      tools.map((tool) => tool.name).sort(),
      [
        "add_to_cart",
        "cancel_order",
        "get_menu",
        "place_order",
        "preview_order",
        "search_restaurants",
        "track_order",
        "view_cart",
      ]
    );

    const placeOrder = tools.find((tool) => tool.name === "place_order");
    assert.ok(placeOrder);
    assert.equal(placeOrder.annotations?.destructiveHint, true);
    assert.deepEqual(placeOrder.inputSchema.required, ["confirmationId"]);
    assert.ok(placeOrder.inputSchema.properties?.highValueConfirmed);

    const invalidCall = await client.callTool({ name: "place_order", arguments: {} });
    assert.equal(invalidCall.isError, true, "place_order must reject calls without a preview confirmation ID");

    const preview = await client.callTool({ name: "preview_order", arguments: {} });
    assert.notEqual(preview.isError, true);
    const previewData = JSON.parse(getToolText(preview)) as { confirmation_id: string };

    const missingHighValueApproval = await client.callTool({
      name: "place_order",
      arguments: { confirmationId: previewData.confirmation_id, highValueConfirmed: false },
    });
    assert.equal(missingHighValueApproval.isError, true);
    assert.match(getToolText(missingHighValueApproval), /HIGH_VALUE_CONFIRMATION_REQUIRED/);
    assert.equal(orders.length, 0, "an unconfirmed high-value order must not be placed");

    const firstApproval = await client.callTool({
      name: "place_order",
      arguments: { confirmationId: previewData.confirmation_id, highValueConfirmed: true },
    });
    assert.equal(firstApproval.isError, true, "high-value orders must require reconfirmation");
    assert.match(getToolText(firstApproval), /HIGH_VALUE_RECONFIRM_REQUIRED/);
    assert.equal(orders.length, 0, "the first high-value confirmation must not place the order");

    const secondApproval = await client.callTool({
      name: "place_order",
      arguments: { confirmationId: previewData.confirmation_id, highValueConfirmed: true },
    });
    assert.notEqual(secondApproval.isError, true, getToolText(secondApproval));
    assert.equal(orders.length, 1, "the second confirmation should place exactly one order");

    const replay = await client.callTool({
      name: "place_order",
      arguments: { confirmationId: previewData.confirmation_id, highValueConfirmed: true },
    });
    assert.equal(replay.isError, true, "confirmation IDs must be single-use");
    assert.equal(orders.length, 1, "replaying a confirmation must not place another order");

    console.log("MCP protocol smoke test passed: auth, schemas, preview, reconfirmation, and single-use orders.");
  } finally {
    if (client) await client.close();
    else if (transport) await transport.close();
    if (httpServer.listening) {
      await new Promise<void>((resolve, reject) => {
        httpServer.close((error) => error ? reject(error) : resolve());
      });
    }
  }
}

run().catch((error: unknown) => {
  console.error("MCP protocol smoke test failed", error);
  process.exitCode = 1;
});
