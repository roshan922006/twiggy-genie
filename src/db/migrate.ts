import "dotenv/config";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Pool, PoolClient } from "pg";
import { createDatabasePool } from "./pool";

const tables = [
  "restaurants",
  "dishes",
  "users",
  "carts",
  "cart_items",
  "order_confirmations",
  "orders",
] as const;

function quoteIdentifier(identifier: string): string {
  return `"${identifier.replace(/"/g, '""')}"`;
}

async function copyTable(
  source: Pool,
  destination: PoolClient,
  table: (typeof tables)[number]
): Promise<number> {
  const sourceRows = await source.query<Record<string, unknown>>(
    `SELECT * FROM ${quoteIdentifier(table)}`
  );
  const rows = sourceRows.rows;
  if (rows.length === 0) return 0;

  const columns = Object.keys(rows[0]);
  const quotedTable = quoteIdentifier(table);
  const quotedColumns = columns.map(quoteIdentifier).join(", ");
  const batchSize = 250;

  for (let offset = 0; offset < rows.length; offset += batchSize) {
    const batch = rows.slice(offset, offset + batchSize);
    const values: unknown[] = [];
    const tuples = batch.map((row, rowIndex) => {
      const firstParameter = rowIndex * columns.length + 1;
      values.push(...columns.map((column) => row[column]));
      return `(${columns.map((_, columnIndex) => `$${firstParameter + columnIndex}`).join(", ")})`;
    });

    await destination.query(
      `INSERT INTO ${quotedTable} (${quotedColumns}) VALUES ${tuples.join(", ")}`,
      values
    );
  }

  return rows.length;
}

async function migrate(): Promise<void> {
  const sourceUrl = process.env.DATABASE_URL?.trim();
  const destinationUrl = process.env.SUPABASE_DATABASE_URL?.trim();
  if (!sourceUrl || !destinationUrl) {
    throw new Error("Set both DATABASE_URL (source) and SUPABASE_DATABASE_URL (destination) in .env");
  }
  if (new URL(sourceUrl).href === new URL(destinationUrl).href) {
    throw new Error("DATABASE_URL and SUPABASE_DATABASE_URL must point to different databases");
  }

  const currentDirectory = dirname(fileURLToPath(import.meta.url));
  const schemaSql = await readFile(resolve(currentDirectory, "schema.sql"), "utf8");
  const source = createDatabasePool(sourceUrl);
  const destinationPool = createDatabasePool(destinationUrl);

  try {
    await source.query("SELECT 1");
    const client = await destinationPool.connect();
    try {
      await client.query("BEGIN");
      await client.query(schemaSql);

      for (const table of tables) {
        const result = await client.query<{ count: string }>(
          `SELECT COUNT(*) AS count FROM ${quoteIdentifier(table)}`
        );
        if (Number(result.rows[0].count) > 0) {
          throw new Error(
            `Supabase table "${table}" is not empty. Migration requires an empty destination database.`
          );
        }
      }

      const copied: Record<string, number> = {};
      for (const table of tables) {
        copied[table] = await copyTable(source, client, table);
      }

      await client.query("COMMIT");
      console.log("Database migration completed:", copied);
    } catch (error) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        console.error("Failed to roll back database migration", rollbackError);
      }
      throw error;
    } finally {
      client.release();
    }
  } finally {
    await Promise.all([source.end(), destinationPool.end()]);
  }
}

migrate().catch((error: unknown) => {
  console.error("Database migration failed", error);
  process.exitCode = 1;
});
