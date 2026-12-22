import "server-only";
import type { AddOnService, IsnCredentials, PropertyTypeKey, ServiceMap, TenantConfig } from "@/lib/core/types";
import { supabaseAdmin } from "./supabase";

export interface LoadedTenant {
  config: TenantConfig;
  creds: IsnCredentials;
}

type Row = Record<string, unknown>;
const n = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

/** Pure mapping from database rows to the core's TenantConfig (unit-tested). */
export function toTenantConfig(
  tenant: Row,
  rules: Row | null,
  inspectors: Row[],
  services: Row[],
  addOns: Row[],
): TenantConfig {
  const r = rules ?? {};
  const serviceMap = Object.fromEntries(services.map((s) => [String(s.service_key), String(s.isn_service_id)])) as unknown as ServiceMap;
  return {
    id: String(tenant.id),
    slug: String(tenant.slug),
    companyName: String(tenant.company_name),
    timezone: String(tenant.timezone ?? "America/Los_Angeles"),
    defaultState: String(tenant.default_state ?? "CA"),
    officeEmail: String(tenant.office_email),
    officePhone: tenant.office_phone ? String(tenant.office_phone) : undefined,
    officeFallback: String(tenant.office_fallback),
    isn: {
      companySlug: String(tenant.isn_company_slug ?? ""),
      officeUuid: String(tenant.isn_office_uuid ?? ""),
    },
    rules: {
      minDaysOut: n(r.min_days_out) ?? 3,
      defaultWindowDays: n(r.default_window_days) ?? 5,
      maxWindowDays: n(r.max_window_days) ?? 7,
      afternoonStartHour: n(r.afternoon_start_hour) ?? 12,
      afternoonOnlySqft: n(r.afternoon_only_sqft),
      poolAfternoonOnly: r.pool_afternoon_only === true,
      luxurySqft: n(r.luxury_sqft),
      maxSqft: n(r.max_sqft),
      durationMinutes: n(r.duration_minutes) ?? 180,
      maxSlotsReturned: n(r.max_slots_returned) ?? 12,
      showInspectorNames: r.show_inspector_names === true,
      allowPreListing: r.allow_pre_listing !== false,
      propertyTypes: (Array.isArray(r.property_types) ? r.property_types : ["sfr", "condo", "townhome"]) as PropertyTypeKey[],
    },
    services: serviceMap,
    addOns: addOns
      .sort((a, b) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0))
      .map(
        (a): AddOnService => ({
          key: String(a.key),
          label: String(a.label),
          keywords: (Array.isArray(a.keywords) ? a.keywords : []).map((k) => String(k).toLowerCase()),
          mode: a.mode as AddOnService["mode"],
          isnServiceId: a.isn_service_id ? String(a.isn_service_id) : undefined,
        }),
      ),
    inspectors: inspectors.map((i) => ({
      isnUuid: String(i.isn_uuid),
      name: String(i.name),
      zips: (Array.isArray(i.zips) ? i.zips : []).map(String),
      active: i.active !== false,
    })),
  };
}

/**
 * Loads a bookable tenant by slug. Returns null when the tenant does not
 * exist, is paused/draft, or has no ISN connection yet.
 */
export async function loadTenant(slug: string): Promise<LoadedTenant | null> {
  if (!/^[a-z0-9][a-z0-9-]{1,48}$/.test(slug)) return null;
  const db = supabaseAdmin();
  const { data: tenant } = await db
    .from("tenants")
    .select("*")
    .eq("slug", slug)
    .in("status", ["testing", "live"])
    .maybeSingle();
  if (!tenant || !tenant.isn_company_slug || !tenant.isn_office_uuid) return null;

  const [rules, inspectors, services, addOns, creds] = await Promise.all([
    db.from("scheduling_rules").select("*").eq("tenant_id", tenant.id).maybeSingle(),
    db.from("inspectors").select("*").eq("tenant_id", tenant.id),
    db.from("service_map").select("*").eq("tenant_id", tenant.id),
    db.from("add_on_services").select("*").eq("tenant_id", tenant.id),
    db.rpc("get_tenant_isn_credentials", { p_tenant: tenant.id }),
  ]);
  const c = creds.data as { accessKey?: string; secretKey?: string } | null;
  if (!c?.accessKey || !c?.secretKey) return null;

  return {
    config: toTenantConfig(tenant, rules.data, inspectors.data ?? [], services.data ?? [], addOns.data ?? []),
    creds: { accessKey: c.accessKey, secretKey: c.secretKey },
  };
}
