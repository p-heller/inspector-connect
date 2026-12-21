import { describe, expect, it } from "vitest";
import { classifyAddOns, planAvailability, planBooking } from "@/lib/core/rules";
import { house, NOW, people, reic } from "./helpers/fixtures";

describe("planAvailability", () => {
  it("asks for missing basics instead of guessing", () => {
    const r = planAvailability(reic, { property_zip: "921", property_type: "", square_feet: 0 }, NOW);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.result.missing_fields).toEqual(["property_zip (5 digits)", "property_type", "square_feet"]);
      expect(r.result.office_followup_needed).toBe(false);
    }
  });

  it("plans a normal single family search from the earliest day", () => {
    const r = planAvailability(reic, house, NOW);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.plan.serviceIds).toEqual(["svc-sfr"]);
    expect(r.plan.inspectorIds).toEqual(["insp-a", "insp-b"]);
    expect(r.plan.earliestDate).toBe("2027-01-07");
    expect(r.plan.offset).toBe(3);
    expect(r.plan.daysAhead).toBe(5);
    expect(r.plan.afternoonOnly).toBe(false);
  });

  it("clamps an early start date and an oversized window", () => {
    const r = planAvailability(reic, { ...house, start_date: "2027-01-05", days: 30 }, NOW);
    expect(r.ok && r.plan.searchStart).toBe("2027-01-07");
    expect(r.ok && r.plan.daysAhead).toBe(7);
    expect(r.ok && r.plan.note).toMatch(/at least 3 days out/);
  });

  it("uses luxury + pool services and afternoon-only for a big home with a pool", () => {
    const r = planAvailability(reic, { ...house, square_feet: 6000, has_pool: true }, NOW);
    expect(r.ok && r.plan.serviceIds).toEqual(["svc-sfr-lux", "svc-pool-lux"]);
    expect(r.ok && r.plan.afternoonOnly).toBe(true);
  });

  it("maps pre-listing to the pre_ services", () => {
    const r = planAvailability(reic, { ...house, property_type: "condo", pre_listing: "true" }, NOW);
    expect(r.ok && r.plan.serviceIds).toEqual(["svc-pre-condo"]);
  });

  it.each([
    [{ square_feet: 7500 }, /over 7000 sq ft/],
    [{ property_type: "duplex" }, /only book/],
    [{ property_type: "condo", square_feet: 5500 }, /Condos and townhomes over 5000/],
    [{ property_type: "townhome", has_pool: true }, /only booked online for single family/],
    [{ property_zip: "90210" }, /no inspector|do not have an inspector/i],
    [{ other_services: "mold" }, /scheduled by our office/],
  ])("sends %o to the office", (patch, msg) => {
    const r = planAvailability(reic, { ...house, ...patch }, NOW);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.result.office_followup_needed).toBe(true);
      expect(r.result.message).toMatch(msg);
    }
  });

  it("ignores inactive inspectors", () => {
    const r = planAvailability(reic, { ...house, property_zip: "92101" }, NOW);
    expect(r.ok && r.plan.inspectorIds).toEqual(["insp-a"]);
  });

  it("honors a tenant that turns pre-listing off", () => {
    const t = { ...reic, rules: { ...reic.rules, allowPreListing: false } };
    const r = planAvailability(t, { ...house, pre_listing: true }, NOW);
    expect(r.ok).toBe(false);
  });
});

describe("classifyAddOns", () => {
  it("splits known add-ons from unknown ones and ignores declines", () => {
    const { found, other } = classifyAddOns("sewer scope and solar, radon", reic.addOns);
    expect(found.map((a) => a.key)).toEqual(["sewer", "solar"]);
    expect(other).toEqual(["radon"]);
    expect(classifyAddOns("none", reic.addOns)).toEqual({ found: [], other: [] });
  });

  it("books an add-on as an ISN service when mode is book", () => {
    const t = {
      ...reic,
      addOns: [...reic.addOns, { key: "radon", label: "Radon test", keywords: ["radon"], mode: "book" as const, isnServiceId: "svc-radon" }],
    };
    const r = planBooking(
      t,
      { ...house, ...people, slot_id: "2027-01-08T13:00~insp-a~92103", add_on_interest: "radon, sewer" },
      NOW,
    );
    expect(r.ok && r.plan.serviceIds).toEqual(["svc-sfr", "svc-radon"]);
    expect(r.ok && r.plan.teamAddOns).toEqual(["Sewer scope inspection"]);
  });
});

describe("planBooking", () => {
  const ok = { ...house, ...people, slot_id: "2027-01-08T09:00~insp-a~92103", add_on_interest: "none" };

  it("accepts a valid slot", () => {
    const r = planBooking(reic, ok, NOW);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.plan.slotStart).toBe("2027-01-08T09:00:00");
    expect(r.plan.agentFirst).toBe("Dana");
    expect(r.plan.agentLast).toBe("Smith");
    expect(r.plan.state).toBe("CA");
  });

  it("requires the add-on question to be asked", () => {
    const r = planBooking(reic, { ...ok, add_on_interest: "" }, NOW);
    expect(!r.ok && r.result.missing_fields?.[0]).toMatch(/^add_on_interest/);
  });

  it.each([
    ["garbage", /not valid/],
    ["2027-01-08T09:00~insp-a~92101", /different zip/],
    ["2027-01-08T09:00~insp-zz~92103", /no longer valid/],
    ["2027-01-05T09:00~insp-a~92103", /less than 3 days/],
  ])("rejects slot %s", (slot_id, msg) => {
    const r = planBooking(reic, { ...ok, slot_id }, NOW);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.result.retry_check_availability).toBe(true);
      expect(r.result.message).toMatch(msg);
    }
  });

  it("rejects a morning slot for an afternoon-only home", () => {
    const r = planBooking(reic, { ...ok, square_feet: 3500 }, NOW);
    expect(!r.ok && r.result.message).toMatch(/afternoon/);
  });
});
