/**
 * lookup_property: public-records fallback (RentCast), read-only. Mirrors
 * the REIC "Inspection Connect - Property Lookup" sub-workflow. One
 * platform-wide RentCast key; nothing is saved and the office is not notified.
 */
import type { FetchLike } from "./types";

export interface PropertyLookupResult {
  found: boolean;
  square_feet?: number;
  property_type?: string;
  has_pool?: boolean | null;
  year_built?: number;
  message: string;
}

const TYPE_MAP: Record<string, string> = {
  "single family": "single family",
  condo: "condo",
  townhouse: "townhome",
  "multi-family": "multi-family",
  apartment: "multi-family",
  manufactured: "mobile home",
  land: "land",
};

export async function lookupProperty(
  q: { property_address: string; property_city?: string; property_state?: string; property_zip?: string },
  apiKey: string | undefined,
  fetchImpl: FetchLike = fetch,
): Promise<PropertyLookupResult> {
  const notFound: PropertyLookupResult = {
    found: false,
    message: "No public record was found. Ask for the square footage, property type and whether there is a pool.",
  };
  if (!apiKey || !q.property_address?.trim()) return notFound;
  const address = [q.property_address, q.property_city, [q.property_state, q.property_zip].filter(Boolean).join(" ")]
    .map((s) => (s ?? "").trim())
    .filter(Boolean)
    .join(", ");
  try {
    const res = await fetchImpl(`https://api.rentcast.io/v1/properties?${new URLSearchParams({ address })}`, {
      headers: { "X-Api-Key": apiKey, Accept: "application/json" },
    });
    if (!res.ok) return notFound;
    const body = (await res.json()) as unknown;
    const rec = (Array.isArray(body) ? body[0] : body) as Record<string, unknown> | undefined;
    if (!rec || typeof rec !== "object") return notFound;
    const features = (rec.features ?? {}) as Record<string, unknown>;
    const rawType = String(rec.propertyType ?? "").toLowerCase();
    const sqft = Number(rec.squareFootage);
    const pool = typeof features.pool === "boolean" ? features.pool : null;
    const type = TYPE_MAP[rawType] ?? (rawType || undefined);
    const bits = [
      Number.isFinite(sqft) && sqft > 0 ? `${sqft.toLocaleString("en-US")} sq ft` : null,
      type,
      pool === true ? "pool listed" : pool === false ? "no pool listed" : "pool unknown",
    ].filter(Boolean);
    return {
      found: true,
      square_feet: Number.isFinite(sqft) && sqft > 0 ? sqft : undefined,
      property_type: type,
      has_pool: pool,
      year_built: Number(rec.yearBuilt) || undefined,
      message: `Records show ${bits.join(", ")}. Public records can be out of date: read this back and wait for a confirmation or correction before checking availability.`,
    };
  } catch {
    return notFound;
  }
}
