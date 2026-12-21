/**
 * Minimal ISN REST client: only the calls the REIC workflows already use.
 * Base URL: https://4isn.com/<companySlug>/rest, HTTP Basic auth with the
 * client's own ISN access key + secret.
 *
 * Every call returns parsed JSON or { __error } and never throws, so a
 * failed ISN call turns into a polite "call the office" tool result.
 */
import type { FetchLike, IsnCredentials } from "./types";

export interface IsnRawSlot {
  userid: string;
  start: string; // "MM/DD/YYYY HH:MM" (24h); an am/pm suffix is tolerated
  [k: string]: unknown;
}

export interface IsnAgent {
  id: string;
  show?: string;
  modified?: string;
  last?: string;
  mobilephone?: string;
  mobilephone2?: string;
  mobilephone3?: string;
  workphone?: string;
  homephone?: string;
  [k: string]: unknown;
}

export interface IsnOrder {
  officeuuid: string;
  datetime: string;
  duration: number;
  inspector1uuid: string;
  address1: string;
  city: string;
  state: string;
  zip: string;
  squarefeet: string;
  services: string[];
  client: Array<Record<string, string>>;
  buyersagentuuid?: string;
}

type Json = Record<string, unknown> & { __error?: string; __status?: number };

export class IsnClient {
  private readonly base: string;
  private readonly auth: string;

  constructor(
    companySlug: string,
    creds: IsnCredentials,
    private readonly fetchImpl: FetchLike = fetch,
  ) {
    if (!/^[a-z0-9_-]+$/i.test(companySlug)) throw new Error("Invalid ISN company slug");
    this.base = `https://4isn.com/${companySlug}/rest`;
    this.auth = "Basic " + btoa(`${creds.accessKey}:${creds.secretKey}`);
  }

  private async call(path: string, init: RequestInit = {}, retries = 2): Promise<Json> {
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await this.fetchImpl(this.base + path, {
          ...init,
          headers: {
            Authorization: this.auth,
            Accept: "application/json",
            ...(init.body ? { "Content-Type": "application/json" } : {}),
            ...(init.headers ?? {}),
          },
        });
        const text = await res.text();
        let body: Json;
        try {
          body = text ? (JSON.parse(text) as Json) : {};
        } catch {
          body = { __error: "non-JSON response" };
        }
        if (!res.ok) {
          // Retry only GETs on 5xx; never retry a POST that may have landed.
          if (res.status >= 500 && (init.method ?? "GET") === "GET" && attempt < retries) continue;
          return { ...body, __error: `HTTP ${res.status}`, __status: res.status };
        }
        return body;
      } catch (e) {
        if ((init.method ?? "GET") === "GET" && attempt < retries) continue;
        return { __error: e instanceof Error ? e.message : String(e) };
      }
    }
  }

  async availableSlots(q: {
    offset: number;
    daysAhead: number;
    services: string[];
    inspectors: string[];
    zip: string;
  }): Promise<{ slots: IsnRawSlot[] | null; debug?: string }> {
    const params = new URLSearchParams({
      offset: String(q.offset),
      daysahead: String(q.daysAhead),
      services: q.services.join(","),
      inspector: q.inspectors.join(","),
      zip: q.zip,
    });
    const api = await this.call(`/availableslots?${params}`);
    const data = api.data as Json | undefined;
    const raw =
      api.slots ?? api.availableslots ?? api.availableSlots ?? api.appointments ?? data?.slots ?? data?.availableslots ?? null;
    if (!Array.isArray(raw)) {
      return { slots: null, debug: `keys=${Object.keys(api).join(",")} err=${api.__error ?? ""}` };
    }
    return { slots: raw as IsnRawSlot[] };
  }

  async searchAgents(lastName: string): Promise<IsnAgent[]> {
    const res = await this.call(`/agents/search?${new URLSearchParams({ q: lastName })}`);
    return Array.isArray(res.agents) ? (res.agents as IsnAgent[]) : [];
  }

  async getAgent(id: string): Promise<IsnAgent | null> {
    const res = await this.call(`/agent/${encodeURIComponent(id)}`);
    if (res.__error) return null;
    const a = (res.agent as IsnAgent | undefined) ?? (res as unknown as IsnAgent);
    return a && a.id ? a : null;
  }

  async createAgent(a: { first: string; last: string; email: string; phone: string }): Promise<string> {
    const res = await this.call(
      "/agent",
      {
        method: "POST",
        body: JSON.stringify({
          firstname: a.first,
          lastname: a.last,
          email: a.email,
          emailaddress: a.email,
          mobilephone: a.phone,
          cellphone: a.phone,
          show: true,
        }),
      },
      0,
    );
    const agent = res.agent as Json | undefined;
    return String(res.id ?? res.uuid ?? agent?.id ?? "");
  }

  async createOrder(order: IsnOrder): Promise<{ orderId: string; error?: string }> {
    const res = await this.call("/order", { method: "POST", body: JSON.stringify(order) }, 0);
    const orderId = String(res.oid ?? res.orderuuid ?? res.id ?? "");
    if (res.__error || res.status !== "ok" || !orderId) {
      const err = (res.error as Json | undefined)?.message ?? res.message ?? res.__error ?? "order id missing";
      return { orderId: "", error: String(err).slice(0, 300) };
    }
    return { orderId };
  }
}
