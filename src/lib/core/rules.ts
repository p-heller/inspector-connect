/**
 * Scheduling rules, ported from the REIC "eXp Connect - ISN Core" n8n
 * workflow ("Apply Scheduling Rules" node) and made per-tenant: every
 * number, service id and add-on now comes from TenantConfig instead of a
 * hard-coded CONFIG block.
 *
 * Both operations pass through planRequest(), so availability and booking
 * can never disagree about what is allowed.
 */
import type {
  AddOnService,
  CheckAvailabilityInput,
  PropertyTypeKey,
  RequestInspectionInput,
  TenantConfig,
  ToolResult,
} from "./types";
import { dayDiff, isoDay, parseIsoDay, todayInZone } from "./dates";

const TYPE_ALIASES: Record<string, PropertyTypeKey> = {
  "single family": "sfr",
  "single family home": "sfr",
  "single-family": "sfr",
  "single family residence": "sfr",
  house: "sfr",
  home: "sfr",
  sfr: "sfr",
  detached: "sfr",
  condo: "condo",
  condominium: "condo",
  townhome: "townhome",
  townhouse: "townhome",
  "town home": "townhome",
};

const DECLINED = /^(none|no|nope|n\/a|na|no thanks|not now|declined)$/;
const EMAIL = /^[^@ ]+@[^@ ]+[.][^@ ]+$/;

export const str = (v: unknown): string =>
  v === undefined || v === null ? "" : String(v).trim();

const truthy = (v: unknown): boolean =>
  v === true || str(v).toLowerCase() === "true";

export function normalizePropertyType(raw: unknown): PropertyTypeKey | undefined {
  return TYPE_ALIASES[str(raw).toLowerCase()];
}

/** Splits free text like "sewer scope and radon" into known add-ons and anything else. */
export function classifyAddOns(
  text: unknown,
  addOns: AddOnService[],
): { found: AddOnService[]; other: string[] } {
  const found: AddOnService[] = [];
  const other: string[] = [];
  str(text)
    .toLowerCase()
    .split(/,|;|\+|\n| and | & /)
    .map((t) => t.trim())
    .filter((t) => t && !DECLINED.test(t))
    .forEach((t) => {
      const hit = addOns.find((a) => a.keywords.some((k) => t.includes(k)));
      if (hit) {
        if (!found.includes(hit)) found.push(hit);
      } else {
        other.push(t);
      }
    });
  return { found, other };
}

export interface BasePlan {
  zip: string;
  sqft: number;
  pool: boolean;
  preListing: boolean;
  typeKey: PropertyTypeKey;
  serviceIds: string[];
  inspectorIds: string[];
  afternoonOnly: boolean;
  earliestDate: string;
  /** Add-ons the office adds after review (labels). */
  teamAddOns: string[];
}

export interface AvailabilityPlan extends BasePlan {
  offset: number;
  daysAhead: number;
  searchStart: string;
  note: string;
}

export interface BookingPlan extends BasePlan {
  slotStart: string;
  slotInspector: string;
  agentName: string;
  agentFirst: string;
  agentLast: string;
  agentEmail: string;
  agentPhone: string;
  clientName: string;
  clientPhone: string;
  clientEmail: string;
  address: string;
  city: string;
  state: string;
}

export type Planned<T> = { ok: true; plan: T } | { ok: false; result: ToolResult };

function stop(message: string, extra: Partial<ToolResult> = {}): { ok: false; result: ToolResult } {
  return {
    ok: false,
    result: { bookable: false, booked: false, office_followup_needed: true, message, ...extra },
  };
}

function askFor(missing: string[]): { ok: false; result: ToolResult } {
  return {
    ok: false,
    result: {
      bookable: false,
      booked: false,
      office_followup_needed: false,
      missing_fields: missing,
      message:
        "More information is needed before this can proceed: " +
        missing.join(", ") +
        ". Look for it in the deal or CRM data first, then ask only for what is still missing.",
    },
  };
}

function planBase(
  t: TenantConfig,
  inp: CheckAvailabilityInput | RequestInspectionInput,
  now: Date,
  addOnText: string,
): Planned<BasePlan> {
  const R = t.rules;
  const OFFICE = t.officeFallback;
  const zip = str(inp.property_zip);
  const typeKey = normalizePropertyType(inp.property_type);
  const sqft = Number(inp.square_feet);
  const pool = truthy(inp.has_pool);
  const preListing = truthy(inp.pre_listing);

  const missing: string[] = [];
  if (!/^[0-9]{5}$/.test(zip)) missing.push("property_zip (5 digits)");
  if (!str(inp.property_type)) missing.push("property_type");
  if (!(Number.isFinite(sqft) && sqft > 0)) missing.push("square_feet");
  if (missing.length) return askFor(missing);

  // Add-ons named in other_services and in the add-on answer.
  const svc = classifyAddOns(inp.other_services, t.addOns);
  const ans = classifyAddOns(addOnText, t.addOns);
  const all = [...svc.found, ...ans.found.filter((a) => !svc.found.includes(a))];
  const unknown = [...svc.other, ...ans.other];

  if (!typeKey || !R.propertyTypes.includes(typeKey)) {
    const names = R.propertyTypes
      .map((k) => ({ sfr: "single family homes", condo: "condos", townhome: "townhomes" })[k])
      .join(", ");
    return stop(`We only book ${names} through this connector. ${OFFICE}`);
  }
  if (unknown.length) {
    return stop(
      `These services are scheduled by our office so they fit the inspector schedule: ${unknown.join(", ")}. ${OFFICE}`,
    );
  }
  const officeOnly = all.filter((a) => a.mode === "office");
  if (officeOnly.length) {
    return stop(
      `${officeOnly.map((a) => a.label).join(", ")} must be scheduled by our office. ${OFFICE}`,
    );
  }
  if (preListing && !R.allowPreListing) {
    return stop(`Pre-listing inspections are scheduled by our office. ${OFFICE}`);
  }
  if (R.maxSqft !== null && sqft > R.maxSqft) {
    return stop(`Homes over ${R.maxSqft} sq ft need to be called into the office so we can plan the inspection. ${OFFICE}`);
  }
  const large = R.luxurySqft !== null && sqft > R.luxurySqft;
  if (large && typeKey !== "sfr") {
    return stop(`Condos and townhomes over ${R.luxurySqft} sq ft are scheduled by our office. ${OFFICE}`);
  }
  if (pool && typeKey !== "sfr") {
    return stop(`Pool/spa inspections are only booked online for single family homes. ${OFFICE}`);
  }

  // Services
  let mainKey: string = typeKey;
  if (typeKey === "sfr" && large) mainKey = "sfr_luxury";
  if (preListing) mainKey = "pre_" + mainKey;
  const mainId = (t.services as unknown as Record<string, string | undefined>)[mainKey];
  if (!mainId) {
    return stop(`This inspection type is scheduled by our office. ${OFFICE}`);
  }
  const serviceIds = [mainId];
  if (pool) {
    const poolId = large ? t.services.pool_luxury ?? t.services.pool : t.services.pool;
    if (!poolId) return stop(`Pool/spa inspections are scheduled by our office. ${OFFICE}`);
    serviceIds.push(poolId);
  }
  for (const a of all) {
    if (a.mode === "book" && a.isnServiceId) serviceIds.push(a.isnServiceId);
  }
  const teamAddOns = all.filter((a) => a.mode === "team_adds" || (a.mode === "book" && !a.isnServiceId)).map((a) => a.label);

  const afternoonOnly =
    (R.afternoonOnlySqft !== null && sqft > R.afternoonOnlySqft) || (pool && R.poolAfternoonOnly);

  const inspectorIds = t.inspectors
    .filter((i) => i.active && i.zips.map(String).includes(zip))
    .map((i) => i.isnUuid)
    .filter(Boolean);
  if (!inspectorIds.length) {
    return stop(`We do not have an inspector covering zip code ${zip} for online booking. ${OFFICE}`);
  }

  const today = todayInZone(now, t.timezone);
  const earliest = today + R.minDaysOut * 86_400_000;

  return {
    ok: true,
    plan: {
      zip,
      sqft,
      pool,
      preListing,
      typeKey,
      serviceIds,
      inspectorIds,
      afternoonOnly,
      earliestDate: isoDay(earliest),
      teamAddOns,
    },
  };
}

export function planAvailability(
  t: TenantConfig,
  inp: CheckAvailabilityInput,
  now: Date = new Date(),
): Planned<AvailabilityPlan> {
  const base = planBase(t, inp, now, "");
  if (!base.ok) return base;
  const R = t.rules;
  const today = todayInZone(now, t.timezone);
  const earliest = parseIsoDay(base.plan.earliestDate)!;
  let start = parseIsoDay(inp.start_date) ?? earliest;
  let note = "";
  if (start < earliest) {
    start = earliest;
    note = `We schedule at least ${R.minDaysOut} days out, so the search starts on ${isoDay(earliest)}.`;
  }
  let days = Math.round(Number(inp.days));
  if (!(Number.isFinite(days) && days > 0)) days = R.defaultWindowDays;
  if (days > R.maxWindowDays) days = R.maxWindowDays;
  return {
    ok: true,
    plan: {
      ...base.plan,
      offset: dayDiff(start, today),
      daysAhead: days,
      searchStart: isoDay(start),
      note,
    },
  };
}

/** slot_id = <YYYY-MM-DDTHH:MM>~<inspector uuid>~<zip> (same format as the REIC connector). */
export function makeSlotId(isoStart: string, inspector: string, zip: string): string {
  return `${isoStart}~${inspector}~${zip}`;
}

export function planBooking(
  t: TenantConfig,
  inp: RequestInspectionInput,
  now: Date = new Date(),
): Planned<BookingPlan> {
  const base = planBase(t, inp, now, str(inp.add_on_interest));
  if (!base.ok) return base;
  const p = base.plan;
  const R = t.rules;

  const need: string[] = [];
  if (!str(inp.agent_name)) need.push("agent_name");
  if (!EMAIL.test(str(inp.agent_email))) need.push("agent_email");
  if (!str(inp.client_name)) need.push("client_name");
  if (!str(inp.client_phone)) need.push("client_phone");
  if (!EMAIL.test(str(inp.client_email))) need.push("client_email");
  if (!str(inp.property_address)) need.push("property_address");
  if (!str(inp.property_city)) need.push("property_city");
  if (!str(inp.slot_id)) need.push("slot_id (from check_availability)");
  if (!str(inp.add_on_interest) && t.addOns.length) {
    need.push(
      `add_on_interest (ask whether they want to add: ${t.addOns
        .filter((a) => a.mode !== "office")
        .map((a) => a.label.toLowerCase())
        .join(", ")}; pass "none" if not)`,
    );
  }
  if (need.length) return askFor(need);

  const [slotStart = "", slotInspector = "", slotZip = ""] = str(inp.slot_id).split("~");
  const sm = /^([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2})/.exec(slotStart);
  const retry = { office_followup_needed: false, retry_check_availability: true };
  if (!sm || !slotInspector) {
    return stop("That slot_id is not valid. Run check_availability again and use one of the slot_id values it returns.", retry);
  }
  if (slotZip !== p.zip) {
    return stop("That slot was checked for a different zip code. Run check_availability again for this property.", retry);
  }
  if (!p.inspectorIds.includes(slotInspector)) {
    return stop("That slot is no longer valid for this property. Run check_availability again.", retry);
  }
  const slotDay = Date.UTC(Number(sm[1]), Number(sm[2]) - 1, Number(sm[3]));
  if (slotDay < parseIsoDay(p.earliestDate)!) {
    return stop(`That time is less than ${R.minDaysOut} days out. Run check_availability again for a later date.`, retry);
  }
  if (p.afternoonOnly && Number(sm[4]) < R.afternoonStartHour) {
    return stop(
      "This home can only be scheduled in an afternoon slot (large home or pool/spa). Run check_availability again and choose an afternoon time.",
      retry,
    );
  }

  const agentName = str(inp.agent_name);
  const parts = agentName.split(" ").filter(Boolean);
  return {
    ok: true,
    plan: {
      ...p,
      slotStart: `${sm[1]}-${sm[2]}-${sm[3]}T${sm[4]}:${sm[5]}:00`,
      slotInspector,
      agentName,
      agentLast: parts[parts.length - 1] ?? "",
      agentFirst: parts.length > 1 ? parts.slice(0, -1).join(" ") : agentName,
      agentEmail: str(inp.agent_email).toLowerCase(),
      agentPhone: str(inp.agent_phone),
      clientName: str(inp.client_name),
      clientPhone: str(inp.client_phone),
      clientEmail: str(inp.client_email),
      address: str(inp.property_address),
      city: str(inp.property_city),
      state: str(inp.property_state) || t.defaultState,
    },
  };
}
