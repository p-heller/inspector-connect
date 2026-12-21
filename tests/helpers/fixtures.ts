import type { TenantConfig } from "@/lib/core/types";

/** REIC's live settings from the n8n "Apply Scheduling Rules" CONFIG block, as a tenant. */
export const reic: TenantConfig = {
  id: "00000000-0000-0000-0000-000000000001",
  slug: "reic",
  companyName: "The Real Estate Inspection Company",
  timezone: "America/Los_Angeles",
  defaultState: "CA",
  officeEmail: "office@example.com",
  officeFallback: "Our scheduling team books this one directly. Please call the office.",
  isn: { companySlug: "sdinspect", officeUuid: "office-uuid" },
  rules: {
    minDaysOut: 3,
    defaultWindowDays: 5,
    maxWindowDays: 7,
    afternoonStartHour: 12,
    afternoonOnlySqft: 3000,
    poolAfternoonOnly: true,
    luxurySqft: 5000,
    maxSqft: 7000,
    durationMinutes: 180,
    maxSlotsReturned: 12,
    showInspectorNames: false,
    allowPreListing: true,
    propertyTypes: ["sfr", "condo", "townhome"],
  },
  services: {
    sfr: "svc-sfr",
    sfr_luxury: "svc-sfr-lux",
    condo: "svc-condo",
    townhome: "svc-th",
    pre_sfr: "svc-pre-sfr",
    pre_sfr_luxury: "svc-pre-sfr-lux",
    pre_condo: "svc-pre-condo",
    pre_townhome: "svc-pre-th",
    pool: "svc-pool",
    pool_luxury: "svc-pool-lux",
  },
  addOns: [
    { key: "sewer", label: "Sewer scope inspection", keywords: ["sewer", "lateral"], mode: "team_adds" },
    { key: "fire", label: "Home fire hardening inspection", keywords: ["fire", "harden", "wildfire", "defensible", "ember"], mode: "team_adds" },
    { key: "solar", label: "Solar system inspection", keywords: ["solar", "photovoltaic"], mode: "team_adds" },
  ],
  inspectors: [
    { isnUuid: "insp-a", name: "Alex Rivera", zips: ["92101", "92103"], active: true },
    { isnUuid: "insp-b", name: "Blake Chen", zips: ["92103"], active: true },
    { isnUuid: "insp-off", name: "Off Duty", zips: ["92101"], active: false },
  ],
};

/** Monday 01/04/2027 10:00 AM Pacific. Earliest bookable day = 01/07/2027. */
export const NOW = new Date("2027-01-04T18:00:00Z");

export const house = {
  property_address: "123 Main St",
  property_city: "San Diego",
  property_zip: "92103",
  property_type: "single family",
  square_feet: 2000,
  has_pool: false,
  pre_listing: false,
  other_services: "",
};

export const people = {
  agent_name: "Dana Smith",
  agent_email: "dana@realty.example",
  agent_phone: "619-555-0101",
  client_name: "Pat Buyer",
  client_phone: "619-555-0199",
  client_email: "pat@example.com",
};

type Route = (url: URL, init: RequestInit) => unknown | Promise<unknown>;

/** Fake fetch that routes ISN paths to handlers and records every call. */
export function fakeIsn(routes: Record<string, Route>) {
  const calls: Array<{ url: URL; init: RequestInit }> = [];
  const fetchImpl = async (input: string, init: RequestInit = {}) => {
    const url = new URL(input);
    calls.push({ url, init });
    const method = (init.method ?? "GET").toUpperCase();
    const path = url.pathname.replace(/^\/[^/]+\/rest/, "");
    const key = Object.keys(routes).find((k) => {
      const [m, p] = k.split(" ");
      return m === method && (p.endsWith("*") ? path.startsWith(p.slice(0, -1)) : path === p);
    });
    if (!key) return new Response(JSON.stringify({ message: "no route" }), { status: 404 });
    const body = await routes[key](url, init);
    return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  return { fetchImpl, calls };
}
