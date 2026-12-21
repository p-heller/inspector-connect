/**
 * The two operations every channel uses. Ported from the REIC n8n
 * "eXp Connect - ISN Core" workflow: same slot format, same agent matching
 * (email first, then last name + phone), same "reserved, not confirmed"
 * wording, same fallback when an agent can't be linked.
 */
import { IsnClient, type IsnAgent, type IsnOrder, type IsnRawSlot } from "./isn";
import { makeSlotId, planAvailability, planBooking } from "./rules";
import type {
  CheckAvailabilityInput,
  FetchLike,
  IsnCredentials,
  RequestInspectionInput,
  Slot,
  TenantConfig,
  ToolResult,
} from "./types";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const pad = (n: number) => String(n).padStart(2, "0");

/** Chat visitors without an agent use this address so no junk ISN agent is created. */
export const NO_AGENT_EMAIL = "none@website-chat.invalid";

export interface CoreDeps {
  creds: IsnCredentials;
  fetch?: FetchLike;
  now?: Date;
}

export function parseIsnStart(s: string) {
  const t = String(s || "").trim().split(" ").filter(Boolean);
  if (t.length < 2) return null;
  const d = t[0].split("/");
  const hm = t[1].split(":");
  if (d.length !== 3 || hm.length < 2) return null;
  let hour = Number(hm[0]);
  const minute = Number(hm[1]);
  const ap = (t[2] || "").toLowerCase();
  if (ap === "pm" && hour < 12) hour += 12;
  if (ap === "am" && hour === 12) hour = 0;
  const y = Number(d[2]);
  const mo = Number(d[0]);
  const da = Number(d[1]);
  if (![y, mo, da, hour, minute].every(Number.isFinite)) return null;
  return { y, mo, da, hour, minute };
}

export function formatSlots(
  t: TenantConfig,
  raw: IsnRawSlot[],
  opts: { inspectorIds: string[]; afternoonOnly: boolean; zip: string },
): Slot[] {
  const names = new Map(t.inspectors.map((i) => [i.isnUuid, i.name]));
  const seen = new Set<string>();
  const slots: Slot[] = [];
  for (const s of raw) {
    if (!opts.inspectorIds.includes(s.userid)) continue;
    const p = parseIsnStart(s.start);
    if (!p) continue;
    if (opts.afternoonOnly && p.hour < t.rules.afternoonStartHour) continue;
    const isoStart = `${p.y}-${pad(p.mo)}-${pad(p.da)}T${pad(p.hour)}:${pad(p.minute)}`;
    // Times only: one entry per start time. With names: one per inspector + time.
    const key = t.rules.showInspectorNames ? `${isoStart}|${s.userid}` : isoStart;
    if (seen.has(key)) continue;
    seen.add(key);
    const day = DAYS[new Date(Date.UTC(p.y, p.mo - 1, p.da)).getUTCDay()];
    const time = `${p.hour % 12 || 12}:${pad(p.minute)} ${p.hour >= 12 ? "PM" : "AM"}`;
    const inspector = t.rules.showInspectorNames ? names.get(s.userid) : undefined;
    slots.push({
      slot_id: makeSlotId(isoStart, s.userid, opts.zip),
      date: `${p.y}-${pad(p.mo)}-${pad(p.da)}`,
      day,
      time,
      label: `${day}, ${MONTHS[p.mo - 1]} ${p.da} at ${time}${inspector ? ` with ${inspector.split(" ")[0]}` : ""}`,
      ...(inspector ? { inspector } : {}),
    });
  }
  slots.sort((a, b) => (a.slot_id < b.slot_id ? -1 : 1));
  return slots.slice(0, t.rules.maxSlotsReturned);
}

export async function checkAvailability(
  t: TenantConfig,
  input: CheckAvailabilityInput,
  deps: CoreDeps,
): Promise<ToolResult> {
  const planned = planAvailability(t, input, deps.now);
  if (!planned.ok) return planned.result;
  const p = planned.plan;
  const isn = new IsnClient(t.isn.companySlug, deps.creds, deps.fetch);
  const { slots: raw, debug } = await isn.availableSlots({
    offset: p.offset,
    daysAhead: p.daysAhead,
    services: p.serviceIds,
    inspectors: p.inspectorIds,
    zip: p.zip,
  });
  if (!raw) {
    return {
      bookable: false,
      office_followup_needed: true,
      slots: [],
      message: `We could not reach the scheduling system just now. Please try again in a few minutes. ${t.officeFallback}`,
      _debug: debug,
    };
  }
  const slots = formatSlots(t, raw, p);
  let message: string;
  if (slots.length) {
    message =
      "Open inspection times are listed in slots. Show the labels only and ask which one they want. Then call request_inspection with the chosen slot_id.";
  } else if (p.afternoonOnly) {
    message = "No afternoon times are open in that window. Large homes and homes with a pool/spa can only be scheduled in the afternoon. Try a later start_date.";
  } else {
    message = "No times are open in that window. Try a later start_date.";
  }
  return {
    bookable: true,
    office_followup_needed: false,
    slots,
    slot_count: slots.length,
    search_start: p.searchStart,
    search_days: p.daysAhead,
    afternoon_only: p.afternoonOnly,
    note: p.note,
    message,
  };
}

const digits10 = (v: unknown) => {
  const d = String(v ?? "").replace(/[^0-9]/g, "").slice(-10);
  return d.length === 10 ? d : "";
};

/** Email match first (ISN may hold "a@x.com; b@y.com"), then last name + phone. */
export function matchAgent(
  agents: IsnAgent[],
  want: { email: string; last: string; phone: string },
): { agentUuid: string; matchedBy: string } | null {
  const email = want.email.trim().toLowerCase();
  for (const a of agents) {
    const emails = Object.keys(a)
      .filter((k) => k.toLowerCase().includes("email") && typeof a[k] === "string")
      .flatMap((k) => String(a[k]).toLowerCase().split(/[;,\s]+/))
      .filter(Boolean);
    if (email && emails.includes(email)) return { agentUuid: a.id, matchedBy: "email" };
  }
  const phone = digits10(want.phone);
  const last = want.last.trim().toLowerCase();
  if (phone && last) {
    for (const a of agents) {
      const phones = [a.mobilephone, a.mobilephone2, a.mobilephone3, a.workphone, a.homephone].map(digits10).filter(Boolean);
      if (String(a.last ?? "").trim().toLowerCase() === last && phones.includes(phone)) {
        return { agentUuid: a.id, matchedBy: "last name + phone" };
      }
    }
  }
  return null;
}

export async function requestInspection(
  t: TenantConfig,
  input: RequestInspectionInput,
  deps: CoreDeps,
): Promise<ToolResult> {
  const planned = planBooking(t, input, deps.now);
  if (!planned.ok) return planned.result;
  const p = planned.plan;
  const isn = new IsnClient(t.isn.companySlug, deps.creds, deps.fetch);

  // Link the buyer's agent: match an active ISN agent, else create one.
  let agentUuid = "";
  let agentSource = "no_agent_linked";
  if (!p.agentEmail.endsWith(".invalid")) {
    const candidates = (await isn.searchAgents(p.agentLast))
      .filter((a) => a.show === "yes")
      .sort((a, b) => new Date(b.modified ?? 0).getTime() - new Date(a.modified ?? 0).getTime())
      .slice(0, 10);
    const details = (await Promise.all(candidates.map((c) => isn.getAgent(c.id)))).filter(
      (a): a is IsnAgent => a !== null,
    );
    const m = matchAgent(details, { email: p.agentEmail, last: p.agentLast, phone: p.agentPhone });
    if (m) {
      agentUuid = m.agentUuid;
      agentSource = "existing_agent";
    } else {
      agentUuid = await isn.createAgent({ first: p.agentFirst, last: p.agentLast, email: p.agentEmail, phone: p.agentPhone });
      if (agentUuid) agentSource = "new_agent_created";
    }
  }

  const parts = p.clientName.split(" ").filter(Boolean);
  const order: IsnOrder = {
    officeuuid: t.isn.officeUuid,
    datetime: p.slotStart,
    duration: t.rules.durationMinutes,
    inspector1uuid: p.slotInspector,
    address1: p.address,
    city: p.city,
    state: p.state,
    zip: p.zip,
    squarefeet: String(p.sqft),
    services: p.serviceIds,
    client: [
      {
        firstname: parts[0] ?? "",
        lastname: parts.slice(1).join(" "),
        name: p.clientName,
        email: p.clientEmail,
        mobile: p.clientPhone,
        mobilephone: p.clientPhone,
      },
    ],
  };
  if (agentUuid) order.buyersagentuuid = agentUuid;

  const { orderId, error } = await isn.createOrder(order);
  const addOns = p.teamAddOns;
  if (!orderId) {
    return {
      bookable: true,
      booked: false,
      office_followup_needed: true,
      add_ons_requested: addOns,
      message: `The request could not be submitted to our scheduling system. Nothing was reserved. ${t.officeFallback}`,
      _debug: error,
    };
  }
  const statusLine =
    "Your time slot is reserved, but it is not confirmed until our team reviews the request. We will follow up with you and your client to confirm.";
  let message =
    `The request is in and the time slot is RESERVED, but it is NOT confirmed. Say plainly, using these words or very close to them: "${statusLine}" ` +
    "Ask them to let their client know the time is reserved but not yet confirmed. Give the confirmation number. Never describe the inspection as confirmed, booked or scheduled.";
  if (addOns.length) {
    message += ` They asked to add: ${addOns.join(", ")}. Tell them the team has been notified and will add these when it reviews and confirms the request.`;
  }
  return {
    bookable: true,
    booked: true,
    office_followup_needed: false,
    status: "reserved_pending_team_review",
    confirmation_number: orderId,
    property: `${p.address}, ${p.city}`,
    requested_time: p.slotStart,
    status_for_agent_and_client: statusLine,
    add_ons_requested: addOns,
    agent_profile: agentSource,
    message,
  };
}

/** Removes internal fields before a result goes back to an AI client. */
export function publicResult(r: ToolResult): ToolResult {
  const { _debug, ...rest } = r;
  void _debug;
  return rest;
}
