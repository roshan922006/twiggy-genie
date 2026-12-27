import { Pool } from "pg";

export function createDatabasePool(
  configuredConnectionString = process.env.SUPABASE_DATABASE_URL || process.env.DATABASE_URL
): Pool {
  const connectionString = configuredConnectionString?.trim();
  if (!connectionString || connectionString.includes("<YOUR_PASSWORD>")) {
    throw new Error("Set a valid DATABASE_URL in .env before accessing the database");
  }

  let databaseUrl: URL;
  try {
    databaseUrl = new URL(connectionString);
  } catch {
    throw new Error("DATABASE_URL must be a valid PostgreSQL connection URL");
  }

  if (databaseUrl.protocol !== "postgres:" && databaseUrl.protocol !== "postgresql:") {
    throw new Error("DATABASE_URL must use the postgres or postgresql protocol");
  }

  if (databaseUrl.searchParams.get("sslmode")?.toLowerCase() === "require") {
    databaseUrl.searchParams.set("sslmode", "verify-full");
  }

  const host = databaseUrl.hostname.toLowerCase();
  const isSupabase = host.endsWith(".supabase.co") || host.endsWith(".pooler.supabase.com");

  return new Pool({
    connectionString: databaseUrl.toString(),
    connectionTimeoutMillis: 5000,
    ...(isSupabase ? { ssl: { rejectUnauthorized: true } } : {}),
  });
}
