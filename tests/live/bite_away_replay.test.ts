import { describe, expect, it } from "vitest";
import { checkAvailability } from "@/lib/core/booking";
import { toTenantConfig } from "@/lib/server/tenant";
import { fakeIsn, people } from "../helpers/fixtures";

// Rows and the ISN availableslots body below were captured on 12/21/2026 from the
// Bite Away test tenant (Supabase) and its live ISN account. No secrets.
const tenant = {
  id: "2f5a57fd-7e64-44d3-9c0f-1e34c0bf4b77", slug: "bite-away-test", status: "testing",
  company_name: "Bite Away (test client)", timezone: "America/Los_Angeles", default_state: "CA",
  office_email: "pheller@biteawaypest.com", isn_company_slug: "biteawaypest",
  isn_office_uuid: "d7c9795d-548a-11ed-9e48-0a4ef934752f",
  office_fallback: "Our scheduling team books this one directly. Please call the office.",
};
const rules = {
  max_sqft: 6000, luxury_sqft: null, min_days_out: 2, property_types: ["sfr", "condo", "townhome"],
  max_window_days: 5, duration_minutes: 180, allow_pre_listing: true, max_slots_returned: 12,
  afternoon_only_sqft: null, default_window_days: 5, pool_afternoon_only: false,
  afternoon_start_hour: 12, show_inspector_names: true,
};
const insp = (name: string, isn_uuid: string, zips: string[]) => ({ name, isn_uuid, zips, active: true });
const inspectors = [
  insp("Craig Fortes", "3dc73949-4e5f-4d3a-9f0b-b79b7734efc2", ["92126"]),
  insp("Ace Lapitan", "83380d01-8fb3-4f9f-b9b4-d784f2c19f64", ["92057"]),
];
const services = ["sfr", "condo", "townhome", "sfr_luxury", "pool", "pool_luxury"].map((service_key) => ({
  service_key, isn_service_id: "d7cf5a70-548a-11ed-9e48-0a4ef934752f", label: "Termite Inspection",
}));
const ACE = "83380d01-8fb3-4f9f-b9b4-d784f2c19f64";
const s = (day: string, h: string) => ({
  start: `12/${day}/2026 ${h}:00`, end: "", userid: ACE, userfirst: "Ace", userlast: "Lapitan ", userdisplay: "Ace Lapitan ",
});
const liveBody = {
  zip: "92057", count: 11, offset: 2, status: "ok", message: "", services: [], daysahead: 5,
  slots: [s("23", "10"), s("23", "12"), s("23", "14"), s("24", "09"), s("24", "11"), s("24", "13"), s("24", "15"),
    s("25", "09"), s("25", "11"), s("25", "13"), s("25", "15")],
};

describe("Bite Away live replay", () => {
  it("turns the real ISN response into agent-facing slots", async () => {
    const t = toTenantConfig(tenant, rules, inspectors, services, []);
    const isn = fakeIsn({ "GET /availableslots": () => liveBody });
    const r = await checkAvailability(
      t,
      { property_address: "1 Test St", property_city: "Oceanside", property_zip: "92057",
        property_type: "single family", square_feet: 1800, has_pool: false, ...people },
      { creds: { accessKey: "x", secretKey: "y" }, fetch: isn.fetchImpl, now: new Date("2026-12-21T16:45:00Z") },
    );
    const q = Object.fromEntries(isn.calls[0].url.searchParams);
    expect(isn.calls[0].url.pathname).toBe("/biteawaypest/rest/availableslots");
    expect(q).toMatchObject({ offset: "2", daysahead: "5", services: "d7cf5a70-548a-11ed-9e48-0a4ef934752f", inspector: ACE, zip: "92057" });
    expect(r.bookable).toBe(true);
    expect(r.slot_count).toBe(11);
  });
});
