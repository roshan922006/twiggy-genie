import "dotenv/config";
import express, { RequestHandler } from "express";
import cors from "cors";
import { createAuthRouter } from "./auth";
import { createChatRouter } from "./routes/chat";
import { createCommerceRouter } from "./routes/commerce";
import { createMcpHandler } from "./mcp";
import { createDatabasePool } from "./db/pool";

const app = express();
app.use(cors());
app.use(express.json());

const pool = createDatabasePool();

const { router: authRouter, requireAuth } = createAuthRouter(pool);
const authHandler: RequestHandler = (req, res, next) => {
  Promise.resolve(requireAuth(req, res, next)).catch(next);
};

app.get("/health", async (_req, res) => {
  try {
    await pool.query("SELECT 1");
    return res.json({ status: "ok", service: "twiggy-genie" });
  } catch (error) {
    console.error("Health check failed because the database is unavailable", error);
    return res.status(503).json({ status: "error", service: "twiggy-genie", dependency: "database" });
  }
});

app.use("/api", authRouter);
app.use("/api", createCommerceRouter(pool, requireAuth));
app.use("/api", createChatRouter(pool, requireAuth));
app.post("/mcp", authHandler, createMcpHandler(pool));

const port = Number(process.env.PORT || 3000);

async function startServer(): Promise<void> {
  try {
    await pool.query("SELECT 1");
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "28P01"
    ) {
      console.error(
        "PostgreSQL rejected the database credentials. Verify the username and password in SUPABASE_DATABASE_URL or DATABASE_URL."
      );
    } else {
      console.error("Could not connect to the configured PostgreSQL database", error);
    }
    await pool.end();
    process.exitCode = 1;
    return;
  }

  app.listen(port, () => {
    console.log(`Twiggy Genie server running on http://localhost:${port}`);
  });
}

void startServer();
