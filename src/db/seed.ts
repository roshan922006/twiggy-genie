import "dotenv/config";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PoolClient } from "pg";
import { z } from "zod";
import { createDatabasePool } from "./pool";

const restaurantSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  city: z.string(),
  cuisine: z.string(),
  description: z.string(),
  lat: z.number(),
  lng: z.number(),
  rating: z.number(),
  open_hours: z.string(),
  is_open: z.boolean(),
  price_band: z.number().int(),
});

const dishSchema = z.object({
  id: z.string().min(1),
  restaurant_id: z.string().min(1),
  name: z.string(),
  veg_type: z.enum(["veg", "egg", "nonveg"]),
  jain_friendly: z.boolean(),
  spice_level: z.number().int(),
  allergens: z.array(z.string()),
  price: z.number().int(),
  prep_minutes: z.number().int(),
  rating: z.number(),
});

type Restaurant = z.infer<typeof restaurantSchema>;
type Dish = z.infer<typeof dishSchema>;

const restaurantColumns = [
  "id",
  "name",
  "city",
  "cuisine",
  "description",
  "lat",
  "lng",
  "rating",
  "open_hours",
  "is_open",
  "price_band",
] as const;

const dishColumns = [
  "id",
  "restaurant_id",
  "name",
  "veg_type",
  "jain_friendly",
  "spice_level",
  "allergens",
  "price",
  "prep_minutes",
  "rating",
] as const;

async function upsertRows<T>(
  client: PoolClient,
  table: "restaurants" | "dishes",
  columns: readonly string[],
  rows: T[],
  toValues: (row: T) => unknown[]
): Promise<void> {
  const batchSize = 250;
  const updateColumns = columns.filter((column) => column !== "id");

  for (let offset = 0; offset < rows.length; offset += batchSize) {
    const batch = rows.slice(offset, offset + batchSize);
    const values: unknown[] = [];
    const tuples = batch.map((row, rowIndex) => {
      const rowValues = toValues(row);
      values.push(...rowValues);
      const firstParameter = rowIndex * columns.length + 1;
      return `(${columns.map((_, columnIndex) => `$${firstParameter + columnIndex}`).join(", ")})`;
    });
    const updates = updateColumns.map((column) => `${column} = EXCLUDED.${column}`).join(", ");

    await client.query(
      `INSERT INTO ${table} (${columns.join(", ")})
       VALUES ${tuples.join(", ")}
       ON CONFLICT (id) DO UPDATE SET ${updates}`,
      values
    );
  }
}

async function seed(): Promise<void> {
  const currentDirectory = dirname(fileURLToPath(import.meta.url));
  const datasetDirectory = resolve(
    currentDirectory,
    "../../1797832421911-twiggy_genie_v1/twiggy_genie_v1"
  );
  const [schemaSql, restaurantsJson, dishesJson] = await Promise.all([
    readFile(resolve(currentDirectory, "schema.sql"), "utf8"),
    readFile(resolve(datasetDirectory, "restaurants.json"), "utf8"),
    readFile(resolve(datasetDirectory, "dishes.json"), "utf8"),
  ]);
  const restaurants = z.array(restaurantSchema).parse(JSON.parse(restaurantsJson)) as Restaurant[];
  const dishes = z.array(dishSchema).parse(JSON.parse(dishesJson)) as Dish[];

  const pool = createDatabasePool();
  try {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(schemaSql);
      await upsertRows(client, "restaurants", restaurantColumns, restaurants, (r) => [
        r.id,
        r.name,
        r.city,
        r.cuisine,
        r.description,
        r.lat,
        r.lng,
        r.rating,
        r.open_hours,
        r.is_open,
        r.price_band,
      ]);
      await upsertRows(client, "dishes", dishColumns, dishes, (d) => [
        d.id,
        d.restaurant_id,
        d.name,
        d.veg_type,
        d.jain_friendly,
        d.spice_level,
        d.allergens,
        d.price,
        d.prep_minutes,
        d.rating,
      ]);
      await client.query("COMMIT");
      console.log(`Initialized the database and seeded ${restaurants.length} restaurants and ${dishes.length} dishes.`);
    } catch (error) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        console.error("Failed to roll back database seed transaction", rollbackError);
      }
      throw error;
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}

seed().catch((error: unknown) => {
  console.error("Database seed failed", error);
  process.exitCode = 1;
});
