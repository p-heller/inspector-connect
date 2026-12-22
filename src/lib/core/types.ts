/**
 * Shared types for the booking core.
 *
 * The core is channel-agnostic: the MCP connector (stage 1), the website
 * chat widget (stage 2) and the voice agent (stage 3) all call the same
 * checkAvailability / requestInspection functions with a TenantConfig.
 * Nothing in src/lib/core touches Next.js, Supabase or process.env, so it
 * can be unit-tested with a fake fetch and a fixed clock.
 */

export type Channel = "mcp" | "website_chat" | "voice";

/** Main inspection types the connector can book. */
export type PropertyTypeKey = "sfr" | "condo" | "townhome";

/**
 * ISN service ids for each bookable combination. Optional keys that are
 * missing mean "not offered online": the request goes to the office.
 */
export interface ServiceMap {
  sfr: string;
  condo?: string;
  townhome?: string;
  sfr_luxury?: string;
  pre_sfr?: string;
  pre_condo?: string;
  pre_townhome?: string;
  pre_sfr_luxury?: string;
  pool?: string;
  pool_luxury?: string;
}

/**
 * Add-on services (sewer scope, radon, mold ...).
 *  - team_adds: booking goes through; the office adds the service on review.
 *  - book:      added to the ISN order as a service (isnServiceId required).
 *  - office:    the office must schedule it; the request is not booked online.
 */
export interface AddOnService {
  key: string;
  label: string;
  /** Lower-case words that identify the add-on in free text. */
  keywords: string[];
  mode: "team_adds" | "book" | "office";
  isnServiceId?: string;
}

export interface Inspector {
  isnUuid: string;
  name: string;
  /** 5-digit zip codes this inspector covers for online booking. */
  zips: string[];
  active: boolean;
}

export interface SchedulingRules {
  /** First bookable day = today + minDaysOut (tenant time zone). */
  minDaysOut: number;
  defaultWindowDays: number;
  maxWindowDays: number;
  /** Slots at or after this hour count as afternoon. */
  afternoonStartHour: number;
  /** Over this living area = afternoon slots only. null = no rule. */
  afternoonOnlySqft: number | null;
  /** A pool/spa means afternoon slots only. */
  poolAfternoonOnly: boolean;
  /** Over this living area = luxury service (single family only). null = none. */
  luxurySqft: number | null;
  /** Over this living area = office books it. null = no limit. */
  maxSqft: number | null;
  durationMinutes: number;
  maxSlotsReturned: number;
  /** true: show "with Mike" on each slot; false: times only. */
  showInspectorNames: boolean;
  allowPreListing: boolean;
  propertyTypes: PropertyTypeKey[];
}

export interface TenantConfig {
  id: string;
  slug: string;
  companyName: string;
  timezone: string;
  /** Default state for addresses, e.g. "CA". */
  defaultState: string;
  officeEmail: string;
  officePhone?: string;
  /** Shown when something must go to the office. */
  officeFallback: string;
  isn: {
    /** The company part of https://4isn.com/<companySlug>/rest */
    companySlug: string;
    officeUuid: string;
  };
  rules: SchedulingRules;
  services: ServiceMap;
  addOns: AddOnService[];
  inspectors: Inspector[];
}

export interface IsnCredentials {
  accessKey: string;
  secretKey: string;
}

/** Input shared by both operations (what the agent/visitor/caller gave). */
export interface PropertyInput {
  property_address?: string;
  property_city?: string;
  property_state?: string;
  property_zip?: string;
  property_type?: string;
  square_feet?: number | string;
  has_pool?: boolean | string;
  pre_listing?: boolean | string;
  other_services?: string;
}

export interface ContactInput {
  agent_name?: string;
  agent_email?: string;
  agent_phone?: string;
  client_name?: string;
  client_phone?: string;
  client_email?: string;
}

export interface CheckAvailabilityInput extends PropertyInput, ContactInput {
  start_date?: string;
  days?: number | string;
}

export interface RequestInspectionInput extends PropertyInput, ContactInput {
  slot_id?: string;
  add_on_interest?: string;
}

export interface Slot {
  slot_id: string;
  date: string;
  day: string;
  time: string;
  label: string;
  inspector?: string;
}

/** What every tool returns to the AI. Never contains secrets or ISN ids other than slot_id. */
export interface ToolResult {
  bookable: boolean;
  booked?: boolean;
  office_followup_needed: boolean;
  message: string;
  missing_fields?: string[];
  retry_check_availability?: boolean;
  slots?: Slot[];
  slot_count?: number;
  search_start?: string;
  search_days?: number;
  afternoon_only?: boolean;
  note?: string;
  status?: string;
  confirmation_number?: string;
  property?: string;
  requested_time?: string;
  status_for_agent_and_client?: string;
  add_ons_requested?: string[];
  agent_profile?: string;
  /** Internal detail for logs and the office notice. Stripped before returning to the AI. */
  _debug?: string;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
