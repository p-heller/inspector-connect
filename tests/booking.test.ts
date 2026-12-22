import { describe, expect, it } from "vitest";
import { checkAvailability, formatSlots, matchAgent, publicResult, requestInspection } from "@/lib/core/booking";
import { buildOfficeNotice } from "@/lib/core/notice";
import { fakeIsn, house, NOW, people, reic } from "./helpers/fixtures";

const creds = { accessKey: "ak", secretKey: "sk" };

const raw = [
  { userid: "insp-a", start: "01/08/2027 09:00" },
  { userid: "insp-b", start: "01/08/2027 09:00" },
  { userid: "insp-b", start: "01/08/2027 13:30" },
  { userid: "insp-zz", start: "01/08/2027 15:00" }, // not covering this zip
  { userid: "insp-a", start: "01/09/2027 01:00 pm" },
  { userid: "insp-a", start: "bad" },
];

describe("formatSlots", () => {
  it("keeps covering inspectors, dedupes by time, and labels in plain English", () => {
    const s = formatSlots(reic, raw, { inspectorIds: ["insp-a", "insp-b"], afternoonOnly: false, zip: "92103" });
    expect(s.map((x) => x.label)).toEqual([
      "Friday, January 8 at 9:00 AM",
      "Friday, January 8 at 1:30 PM",
      "Saturday, January 9 at 1:00 PM",
    ]);
    expect(s[0].slot_id).toBe("2027-01-08T09:00~insp-a~92103");
  });

  it("drops morning slots when afternoon-only", () => {
    const s = formatSlots(reic, raw, { inspectorIds: ["insp-a", "insp-b"], afternoonOnly: true, zip: "92103" });
    expect(s.every((x) => !x.time.endsWith("AM"))).toBe(true);
  });

  it("shows inspector first names when the tenant wants them", () => {
    const t = { ...reic, rules: { ...reic.rules, showInspectorNames: true } };
    const s = formatSlots(t, raw, { inspectorIds: ["insp-a", "insp-b"], afternoonOnly: false, zip: "92103" });
    expect(s.slice(0, 2).map((x) => x.label)).toEqual([
      "Friday, January 8 at 9:00 AM with Alex",
      "Friday, January 8 at 9:00 AM with Blake",
    ]);
    expect(s[1].inspector).toBe("Blake Chen");
  });
});

describe("checkAvailability", () => {
  it("calls ISN availableslots with the tenant's company, services and inspectors", async () => {
    const isn = fakeIsn({ "GET /availableslots": () => ({ slots: raw }) });
    const r = await checkAvailability(reic, house, { creds, fetch: isn.fetchImpl, now: NOW });
    expect(r.bookable).toBe(true);
    expect(r.slot_count).toBe(3);
    const { url, init } = isn.calls[0];
    expect(url.origin + url.pathname).toBe("https://4isn.com/sdinspect/rest/availableslots");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      offset: "3",
      daysahead: "5",
      services: "svc-sfr",
      inspector: "insp-a,insp-b",
      zip: "92103",
    });
    expect((init.headers as Record<string, string>).Authorization).toBe("Basic " + btoa("ak:sk"));
  });

  it("degrades to an office message when ISN is unreachable", async () => {
    const isn = fakeIsn({});
    const r = await checkAvailability(reic, house, { creds, fetch: isn.fetchImpl, now: NOW });
    expect(r.bookable).toBe(false);
    expect(r.office_followup_needed).toBe(true);
    expect(publicResult(r)).not.toHaveProperty("_debug");
  });
});

describe("matchAgent", () => {
  it("matches one of several emails in an ISN field", () => {
    const m = matchAgent([{ id: "ag1", email: "old@x.com; Dana@Realty.example" }], {
      email: "dana@realty.example",
      last: "Smith",
      phone: "",
    });
    expect(m).toEqual({ agentUuid: "ag1", matchedBy: "email" });
  });

  it("falls back to last name + phone", () => {
    const m = matchAgent([{ id: "ag2", last: "Smith", mobilephone: "(619) 555-0101" }], {
      email: "new@x.com",
      last: "smith",
      phone: "+1 619 555 0101",
    });
    expect(m?.matchedBy).toBe("last name + phone");
  });
});

describe("requestInspection", () => {
  const input = { ...house, ...people, slot_id: "2027-01-08T09:00~insp-a~92103", add_on_interest: "sewer scope" };

  it("links an existing agent and creates a pending order", async () => {
    let orderBody: Record<string, unknown> = {};
    const isn = fakeIsn({
      "GET /agents/search": () => ({ agents: [{ id: "ag1", show: "yes", modified: "2026-01-01" }] }),
      "GET /agent/*": () => ({ agent: { id: "ag1", email: "dana@realty.example" } }),
      "POST /order": (_u, init) => {
        orderBody = JSON.parse(String(init.body));
        return { status: "ok", oid: "ORD-1" };
      },
    });
    const r = await requestInspection(reic, input, { creds, fetch: isn.fetchImpl, now: NOW });
    expect(r.booked).toBe(true);
    expect(r.confirmation_number).toBe("ORD-1");
    expect(r.agent_profile).toBe("existing_agent");
    expect(r.add_ons_requested).toEqual(["Sewer scope inspection"]);
    expect(r.message).toMatch(/NOT confirmed/);
    expect(orderBody).toMatchObject({
      officeuuid: "office-uuid",
      datetime: "2027-01-08T09:00:00",
      duration: 180,
      inspector1uuid: "insp-a",
      services: ["svc-sfr"],
      buyersagentuuid: "ag1",
      zip: "92103",
    });
    expect(isn.calls.some((c) => c.url.pathname.endsWith("/agent") && c.init.method === "POST")).toBe(false);
  });

  it("creates the agent in ISN when no match is found", async () => {
    const isn = fakeIsn({
      "GET /agents/search": () => ({ agents: [] }),
      "POST /agent": () => ({ id: "ag-new" }),
      "POST /order": () => ({ status: "ok", oid: "ORD-2" }),
    });
    const r = await requestInspection(reic, input, { creds, fetch: isn.fetchImpl, now: NOW });
    expect(r.agent_profile).toBe("new_agent_created");
  });

  it("skips agent lookup for chat visitors without an agent", async () => {
    const isn = fakeIsn({ "POST /order": () => ({ status: "ok", oid: "ORD-3" }) });
    const r = await requestInspection(
      reic,
      { ...input, agent_email: "none@website-chat.invalid" },
      { creds, fetch: isn.fetchImpl, now: NOW },
    );
    expect(r.agent_profile).toBe("no_agent_linked");
    expect(isn.calls).toHaveLength(1);
  });

  it("never retries a failed order and says nothing was reserved", async () => {
    const isn = fakeIsn({
      "GET /agents/search": () => ({ agents: [] }),
      "POST /agent": () => ({ id: "ag-new" }),
      "POST /order": () => ({ status: "error", message: "slot taken" }),
    });
    const r = await requestInspection(reic, input, { creds, fetch: isn.fetchImpl, now: NOW });
    expect(r.booked).toBe(false);
    expect(r.message).toMatch(/Nothing was reserved/);
    expect(isn.calls.filter((c) => c.init.method === "POST" && c.url.pathname.endsWith("/order"))).toHaveLength(1);
  });
});

describe("buildOfficeNotice", () => {
  it("flags add-ons in the subject and skips validation chatter", () => {
    const n = buildOfficeNotice(reic, "mcp", "request_inspection", { ...house, ...people }, {
      bookable: true,
      booked: true,
      office_followup_needed: false,
      message: "ok",
      confirmation_number: "ORD-1",
      add_ons_requested: ["Sewer scope inspection"],
    });
    expect(n?.subject).toBe("Agent connector: Inspection request submitted + ADD-ONS REQUESTED - 123 Main St, San Diego");
    expect(n?.html).toContain("ORD-1");
    expect(
      buildOfficeNotice(reic, "mcp", "check_availability", house, {
        bookable: false,
        office_followup_needed: false,
        message: "",
        missing_fields: ["x"],
      }),
    ).toBeNull();
  });

  it("escapes HTML from user input", () => {
    const n = buildOfficeNotice(reic, "voice", "check_availability", { ...house, agent_name: "<script>" }, {
      bookable: false,
      office_followup_needed: true,
      message: "",
    });
    expect(n?.html).toContain("&lt;script&gt;");
    expect(n?.subject.startsWith("Voice agent:")).toBe(true);
  });
});
