import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { house, people, reic } from "./helpers/fixtures";

const inserts: unknown[] = [];
vi.mock("@/lib/server/supabase", () => ({
  supabaseAdmin: () => ({
    from: () => ({
      insert: async (row: unknown) => {
        inserts.push(row);
        return { error: null };
      },
    }),
  }),
}));

const { buildMcpServer, instructions } = await import("@/lib/server/mcp");

async function rpc(method: string, params: unknown, id = 1) {
  const server = buildMcpServer({ config: reic, creds: { accessKey: "ak", secretKey: "sk" } });
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  const res = await transport.handleRequest(
    new Request("http://localhost/mcp/reic", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    }),
  );
  return res.json() as Promise<{ result?: Record<string, unknown>; error?: unknown }>;
}

describe("MCP server", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-01-04T18:00:00Z"));
    inserts.length = 0;
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("initializes with tenant-specific instructions", async () => {
    const r = await rpc("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    });
    expect(r.result?.instructions).toContain("The Real Estate Inspection Company");
    expect(instructions(reic)).toContain(
      "Would you like to add a sewer scope inspection, home fire hardening inspection or solar system inspection?",
    );
  });

  it("lists the three tools", async () => {
    const r = await rpc("tools/list", {});
    const tools = (r.result?.tools as Array<{ name: string }>).map((t) => t.name).sort();
    expect(tools).toEqual(["check_availability", "lookup_property", "request_inspection"]);
  });

  it("runs check_availability end to end, logs the event and hides debug fields", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (String(url).includes("/availableslots")) {
          return new Response(JSON.stringify({ slots: [{ userid: "insp-a", start: "01/08/2027 13:00" }] }));
        }
        return new Response("{}", { status: 404 });
      }),
    );
    const r = await rpc("tools/call", {
      name: "check_availability",
      arguments: { ...house, ...people, start_date: "", days: 5 },
    });
    const content = (r.result?.content as Array<{ text: string }>)[0].text;
    const body = JSON.parse(content);
    expect(body.slots[0].label).toBe("Friday, January 8 at 1:00 PM");
    expect(body).not.toHaveProperty("_debug");
    expect(inserts[0]).toMatchObject({ channel: "mcp", operation: "check_availability", slot_count: 1, property_zip: "92103" });
  });
});
