export type OrderStatus =
  | "PLACED"
  | "ACCEPTED"
  | "PREPARING"
  | "OUT_FOR_DELIVERY"
  | "DELIVERED"
  | "CANCELLED";

export interface Coordinates {
  lat: number;
  lng: number;
}

export function distanceKm(from: Coordinates, to: Coordinates): number {
  const radians = (degrees: number) => degrees * (Math.PI / 180);
  const latDelta = radians(to.lat - from.lat);
  const lngDelta = radians(to.lng - from.lng);
  const haversine = Math.min(1, Math.max(0,
    Math.sin(latDelta / 2) ** 2 +
    Math.cos(radians(from.lat)) * Math.cos(radians(to.lat)) * Math.sin(lngDelta / 2) ** 2
  ));
  return 6371 * 2 * Math.atan2(Math.sqrt(haversine), Math.sqrt(1 - haversine));
}

/**
 * Time-based lifecycle simulator so order progression survives restarts.
 */
export function computeOrderStatus(createdAt: Date | string, currentStatus: string): OrderStatus {
  if (currentStatus === "CANCELLED") {
    return "CANCELLED";
  }

  const createdMs = new Date(createdAt).getTime();
  const elapsedSec = Math.max(0, Math.floor((Date.now() - createdMs) / 1000));

  if (elapsedSec < 15) return "PLACED";
  if (elapsedSec < 35) return "ACCEPTED";
  if (elapsedSec < 65) return "PREPARING";
  if (elapsedSec < 100) return "OUT_FOR_DELIVERY";
  return "DELIVERED";
}

export function estimateEtaMinutes(
  prepTimeBase: number,
  distanceKm: number | string | null | undefined
): number {
  const dist = Number(distanceKm ?? 2);
  const safeDist = Number.isFinite(dist) && dist >= 0 ? dist : 2;
  const prep = Number(prepTimeBase);
  const safePrep = Number.isFinite(prep) && prep >= 0 ? prep : 20;
  return Math.round(safePrep + safeDist * 4);
}
