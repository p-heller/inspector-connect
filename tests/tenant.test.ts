import { describe, expect, it } from "vitest";
import { toTenantConfig } from "@/lib/server/tenant";

describe("toTenantConfig", () => {
  it("maps database rows to the core config", () => {
    const t = toTenantConfig(
      {
        id: "t1",
        slug: "bite-away-test",
        company_name: "Bite Away Test",
        timezone: "America/Los_Angeles",
        default_state: "CA",
        office_email: "office@example.com",
        office_fallback: "Call us.",
        isn_company_slug: "biteaway",
        isn_office_uuid: "off-1",
      },
      { min_days_out: 2, afternoon_only_sqft: null, show_inspector_names: true, property_types: ["sfr"] },
      [{ isn_uuid: "i1", name: "Sam Lee", zips: ["92008"], active: true }],
      [{ service_key: "sfr", isn_service_id: "s1" }],
      [
        { key: "radon", label: "Radon", keywords: ["Radon"], mode: "book", isn_service_id: "s9", sort_order: 2 },
        { key: "sewer", label: "Sewer scope", keywords: ["sewer"], mode: "team_adds", sort_order: 1 },
      ],
    );
    expect(t.rules.minDaysOut).toBe(2);
    expect(t.rules.afternoonOnlySqft).toBeNull();
    expect(t.rules.defaultWindowDays).toBe(5);
    expect(t.rules.showInspectorNames).toBe(true);
    expect(t.rules.propertyTypes).toEqual(["sfr"]);
    expect(t.services).toEqual({ sfr: "s1" });
    expect(t.addOns.map((a) => a.key)).toEqual(["sewer", "radon"]);
    expect(t.addOns[1].keywords).toEqual(["radon"]);
    expect(t.inspectors[0]).toEqual({ isnUuid: "i1", name: "Sam Lee", zips: ["92008"], active: true });
  });
});
