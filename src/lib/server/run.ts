import "server-only";
import { checkAvailability, publicResult, requestInspection } from "@/lib/core/booking";
import { buildOfficeNotice, type OfficeNotice } from "@/lib/core/notice";
import type { Channel, CheckAvailabilityInput, RequestInspectionInput, ToolResult } from "@/lib/core/types";
import type { LoadedTenant } from "./tenant";
import { supabaseAdmin } from "./supabase";

type Operation = "check_availability" | "request_inspection";

/**
 * Entry point for every channel: runs the core operation, logs the event
 * (no client PII), emails the office, and returns the AI-safe result.
 */
export async function runOperation(
  tenant: LoadedTenant,
  channel: Channel,
  operation: Operation,
  input: CheckAvailabilityInput & RequestInspectionInput,
): Promise<ToolResult> {
  const deps = { creds: tenant.creds };
  const result =
    operation === "check_availability"
      ? await checkAvailability(tenant.config, input, deps)
      : await requestInspection(tenant.config, input, deps);

  await Promise.allSettled([
    logEvent(tenant.config.id, channel, operation, input, result),
    notifyOffice(buildOfficeNotice(tenant.config, channel, operation, input, result), channel, operation, result),
  ]);
  return publicResult(result);
}

async function logEvent(
  tenantId: string,
  channel: Channel,
  operation: Operation,
  input: CheckAvailabilityInput,
  r: ToolResult,
) {
  const { error } = await supabaseAdmin().from("booking_events").insert({
    tenant_id: tenantId,
    channel,
    operation,
    bookable: r.bookable,
    booked: r.booked ?? null,
    office_followup: r.office_followup_needed,
    confirmation_number: r.confirmation_number ?? null,
    property_zip: String(input.property_zip ?? "").slice(0, 10) || null,
    slot_count: r.slot_count ?? null,
    debug: r._debug?.slice(0, 500) ?? null,
  });
  if (error) console.error("booking_events insert failed", error.message);
}

async function notifyOffice(notice: OfficeNotice | null, channel: Channel, operation: Operation, r: ToolResult) {
  if (!notice) return;
  // Chat visitors check availability constantly, so the office hears only about
  // chat booking attempts. (REIC's Hope chat also skips chat bookings because a
  // separate post-chat workflow emails them; new tenants don't have that.)
  if (channel === "website_chat" && operation === "check_availability") return;
  void r;
  const key = process.env.RESEND_API_KEY;
  const from = process.env.NOTIFY_FROM;
  if (!key || !from) {
    console.info("office notice (not sent: RESEND_API_KEY/NOTIFY_FROM unset)", notice.subject);
    return;
  }
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from, to: [notice.to], subject: notice.subject, html: notice.html }),
  });
  if (!res.ok) console.error("office notice failed", res.status, await res.text().catch(() => ""));
}
