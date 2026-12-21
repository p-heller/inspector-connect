/**
 * Office notification for each tool call worth a follow-up. Ported from the
 * REIC "Build Office Email" node; wording adapts to the channel.
 */
import type { Channel, CheckAvailabilityInput, RequestInspectionInput, TenantConfig, ToolResult } from "./types";
import { str } from "./rules";

export interface OfficeNotice {
  to: string;
  subject: string;
  html: string;
  kind: string;
}

const esc = (v: unknown) => str(v).split("&").join("&amp;").split("<").join("&lt;").split(">").join("&gt;");
const yes = (v: unknown) => (v === true || str(v).toLowerCase() === "true" ? "Yes" : "No");

const SOURCE: Record<Channel, { prefix: string; who: string; footer: string }> = {
  mcp: { prefix: "Agent connector", who: "agent", footer: "an agent using an AI assistant (MCP connector)" },
  website_chat: { prefix: "Website chat", who: "visitor", footer: "your website chat widget" },
  voice: { prefix: "Voice agent", who: "caller", footer: "your AI phone agent" },
};

export function buildOfficeNotice(
  t: TenantConfig,
  channel: Channel,
  operation: "check_availability" | "request_inspection",
  inp: CheckAvailabilityInput & RequestInspectionInput,
  result: ToolResult,
): OfficeNotice | null {
  // Validation chatter (missing fields, stale slot) is not worth an email.
  if (result.missing_fields || result.retry_check_availability) return null;
  const src = SOURCE[channel];
  const addOns = result.add_ons_requested ?? [];

  let kind: string;
  let action: string;
  if (result.booked) {
    kind = addOns.length ? "Inspection request submitted + ADD-ONS REQUESTED" : "Inspection request submitted";
    action = `A pending order is in ISN (confirmation ${str(result.confirmation_number)}). The ${src.who} was told the slot is reserved but not confirmed until the team reviews it. Review it and confirm with the agent and client.`;
    if (addOns.length) action += ` ADD-ONS REQUESTED: ${addOns.join(", ")}. Add these to the order before confirming.`;
  } else if (operation === "request_inspection") {
    kind = "Booking attempt did not go through";
    action = `The ${src.who} tried to book and it failed. Please contact them to finish scheduling.`;
  } else if (result.bookable && (result.slot_count ?? 0) > 0) {
    kind = "Availability checked, no booking yet";
    action = `The ${src.who} was shown ${result.slot_count} open time(s). If they book, a second email will follow. If not, follow up.`;
  } else if (result.bookable) {
    kind = "Availability checked, no open times";
    action = "No times were open in the window requested. Please follow up.";
  } else {
    kind = "Needs office follow-up";
    action = "This request is outside what can be booked online. Please contact them.";
  }

  const agentEmail = str(inp.agent_email).endsWith(".invalid") ? "" : str(inp.agent_email);
  const rows: Array<[string, string]> = (
    [
      ["Agent", str(inp.agent_name)],
      ["Agent email", agentEmail],
      ["Agent phone", str(inp.agent_phone)],
      ["Property", [inp.property_address, inp.property_city, inp.property_state, inp.property_zip].map(str).filter(Boolean).join(", ")],
      ["Type", str(inp.property_type) + (yes(inp.pre_listing) === "Yes" ? " (pre-listing)" : "")],
      ["Square feet", str(inp.square_feet)],
      ["Pool/spa", yes(inp.has_pool)],
      ["ADD-ONS REQUESTED", addOns.join(", ")],
      ["Add-on answer", str(inp.add_on_interest)],
      ["Other services asked for", str(inp.other_services)],
      ["Client", str(inp.client_name)],
      ["Client phone", str(inp.client_phone)],
      ["Client email", str(inp.client_email)],
      ["Requested time", str(result.requested_time)],
      ["Search window", result.search_start ? `${result.search_start} for ${result.search_days} day(s)` : str(inp.start_date)],
      ["Times offered", (result.slots ?? []).map((s) => s.label).join("; ")],
      ["Afternoon only", result.afternoon_only ? "Yes" : ""],
      ["Agent profile", str(result.agent_profile).split("_").join(" ")],
      [`What the ${src.who} was told`, str(result.message)],
      ["Debug", str(result._debug)],
    ] as Array<[string, string]>
  ).filter((r) => r[1]);

  const where = [str(inp.property_address), str(inp.property_city)].filter(Boolean).join(", ") || `zip ${str(inp.property_zip)}`;
  const html =
    `<div><p><b>${esc(kind)}</b></p><p>${esc(action)}</p><table cellpadding=4>` +
    rows.map((r) => `<tr><td valign=top><b>${esc(r[0])}</b></td><td>${esc(r[1])}</td></tr>`).join("") +
    `</table><p><small>Sent by Inspector Connect for ${esc(t.companyName)}, from ${esc(src.footer)}.</small></p></div>`;

  return { to: t.officeEmail, subject: `${src.prefix}: ${kind} - ${where}`, html, kind };
}
