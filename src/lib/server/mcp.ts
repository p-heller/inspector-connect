import "server-only";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { lookupProperty } from "@/lib/core/property";
import type { TenantConfig } from "@/lib/core/types";
import { runOperation } from "./run";
import type { LoadedTenant } from "./tenant";

const propertyShape = {
  agent_name: z.string().describe("Full name of the real estate agent you are helping. Take it from their profile or the conversation; ask once if you do not have it."),
  agent_email: z.string().describe("Email address of the real estate agent, so the inspection office can follow up. Ask once if you do not have it."),
  agent_phone: z.string().describe("Mobile phone of the real estate agent. Empty string if unknown."),
  property_address: z.string().describe("Street address of the property, e.g. 123 Main St"),
  property_city: z.string().describe("City of the property"),
  property_zip: z.string().describe("5-digit zip code of the property"),
  property_type: z.string().describe("One of: single family, condo, townhome. Anything else (commercial, multi-family, mobile home) cannot be booked here; pass what it actually is."),
  square_feet: z.number().describe("Living area of the home in square feet, as a number"),
  has_pool: z.boolean().describe("true only if the property has its own private pool or spa that should be inspected"),
  pre_listing: z.boolean().describe("true if this is a pre-listing inspection ordered for the seller, false for a buyer inspection"),
  other_services: z.string().describe("Any add-on service the agent already asked for other than pool/spa (e.g. sewer scope, radon, mold). Empty string if none."),
};

function addOnQuestion(t: TenantConfig): string {
  const offered = t.addOns.filter((a) => a.mode !== "office").map((a) => a.label.toLowerCase());
  if (!offered.length) return "";
  const list = offered.length > 1 ? `${offered.slice(0, -1).join(", ")} or ${offered[offered.length - 1]}` : offered[0];
  return `Would you like to add ${list.replace(/^(\w)/, (m) => (/[aeiou]/.test(m) ? "an " : "a ") + m)}?`;
}

export function instructions(t: TenantConfig): string {
  const q = addOnQuestion(t);
  const R = t.rules;
  const rules = [
    `inspections are at least ${R.minDaysOut} days out`,
    R.afternoonOnlySqft ? `homes over ${R.afternoonOnlySqft} sq ft get afternoon times only` : "",
    R.poolAfternoonOnly ? "homes with a pool/spa get afternoon times only" : "",
    R.maxSqft ? `homes over ${R.maxSqft} sq ft must be called into the office` : "",
  ].filter(Boolean);
  return [
    `These tools schedule home inspections with ${t.companyName} for real estate agents.`,
    "1. Pull the property address, zip, type, square footage, pool, and client and agent contact details from wherever the agent keeps the deal (project files, connected CRM, uploaded documents, earlier conversation). Ask only for what is truly missing, in one message.",
    "2. If you still lack square footage, type or pool, call lookup_property once, read the result back and wait for the agent to confirm or correct it.",
    "3. Call check_availability with the agent's own name and email. Show only the slot labels and let the agent pick.",
    `4. After the agent picks a time${q ? `, ask: "${q}" Then` : ","} read back the property, time, client name and any add-ons. After the agent says yes, call request_inspection once with the chosen slot_id.`,
    '5. Tell the agent: "Your time slot is reserved, but it is not confirmed until our team reviews the request." Give the confirmation number. Never say the inspection is confirmed, booked or scheduled.',
    `The ${t.companyName} office is notified of every availability check and request with the agent's contact details.`,
    `Rules the tools enforce: ${rules.join("; ")}. When a tool says the office needs to handle it, tell the agent the office has been notified and do not retry. Never show slot_id values or internal IDs.`,
  ].join("\n");
}

const asText = (obj: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(obj) }] });

export function buildMcpServer(tenant: LoadedTenant): McpServer {
  const t = tenant.config;
  const server = new McpServer(
    { name: `${t.slug}-scheduling`, version: "0.1.0" },
    { instructions: instructions(t) },
  );

  server.registerTool(
    "lookup_property",
    {
      description:
        "Look up a home's square footage, property type and pool in public records. Read-only. Use ONLY when you could not find these details in the agent's files, CRM or the conversation. Read the result back and wait for confirmation before check_availability.",
      inputSchema: {
        property_address: z.string().describe("Street address with house number; include the unit for a condo"),
        property_city: z.string().describe("City. Empty string if unknown."),
        property_zip: z.string().describe("5-digit zip. Empty string if unknown."),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async (a) => asText(await lookupProperty({ ...a, property_state: t.defaultState }, process.env.RENTCAST_API_KEY)),
  );

  server.registerTool(
    "check_availability",
    {
      description: `Find open home inspection times with ${t.companyName} for one property. Returns slots with a label to show and a slot_id for request_inspection. Show only the labels. Inspections are scheduled at least ${t.rules.minDaysOut} days out.`,
      inputSchema: {
        ...propertyShape,
        start_date: z.string().describe('First date to search, YYYY-MM-DD. For "next week" use that Monday. Empty for the earliest available.'),
        days: z.number().describe(`How many days to search from start_date, 1 to ${t.rules.maxWindowDays}.`),
      },
      annotations: { readOnlyHint: true },
    },
    async (a) => asText(await runOperation(tenant, "mcp", "check_availability", a)),
  );

  const q = addOnQuestion(t);
  server.registerTool(
    "request_inspection",
    {
      description: `Submit an inspection request to ${t.companyName} for a time returned by check_availability. Creates a real pending order, so call it ONCE, after the agent picked a slot${q ? ", you asked about add-ons" : ""} and they confirmed your read-back. The result is RESERVED, not confirmed.`,
      inputSchema: {
        ...propertyShape,
        slot_id: z.string().describe("The slot_id of the chosen time, copied exactly from check_availability"),
        client_name: z.string().describe("Full name of the client (buyer, or seller for pre-listing)"),
        client_phone: z.string().describe("Client mobile phone"),
        client_email: z.string().describe("Client email"),
        add_on_interest: z.string().describe(q ? `Answer to: "${q}" Comma-separated, or "none".` : 'Pass "none".'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async (a) => asText(await runOperation(tenant, "mcp", "request_inspection", a)),
  );

  return server;
}
