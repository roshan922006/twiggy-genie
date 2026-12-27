import { Pool } from "pg";
import { AuthUser } from "./auth";
import type { Coordinates } from "./simulator";

export async function resolveUserCoordinates(
  pool: Pool,
  user: Pick<AuthUser, "city" | "lat" | "lng">
): Promise<Coordinates | null> {
  if (
    typeof user.lat === "number" &&
    typeof user.lng === "number" &&
    Number.isFinite(user.lat) &&
    Number.isFinite(user.lng)
  ) {
    return { lat: user.lat, lng: user.lng };
  }

  const { rows } = await pool.query<{ lat: number | null; lng: number | null }>(
    `SELECT AVG(lat) AS lat, AVG(lng) AS lng
     FROM restaurants
     WHERE LOWER(city) = LOWER($1)`,
    [user.city]
  );
  const location = rows[0];
  if (
    !location ||
    typeof location.lat !== "number" ||
    typeof location.lng !== "number" ||
    !Number.isFinite(location.lat) ||
    !Number.isFinite(location.lng)
  ) {
    return null;
  }
  return { lat: location.lat, lng: location.lng };
}
