# Inspector Connect

Multi-tenant booking connector for home inspection companies that schedule in ISN. Sold by TMH Consulting, Inc.

Each inspection company (tenant) gets its own MCP connector link that real estate agents add to Claude or ChatGPT:

```
https://<host>/mcp/<tenant-slug>
```

Tools: `lookup_property`, `check_availability`, `request_inspection`. Requests land in the tenant's ISN as **pending** orders that the office reviews and completes.

The booking logic is a port of REIC's working n8n workflows (`eXp Connect - ISN Core`, `Inspection Connect - Property Lookup`), with every REIC-specific value moved into per-tenant settings in Supabase.

## Three stages, one core

```
                ┌──────────────────────────────┐
 Stage 1  MCP ──┤                              │
 Stage 2  Chat ─┤  src/lib/core  (rules, ISN,  ├──► ISN (tenant's own keys)
 Stage 3  Voice ┤  slots, booking, notices)    │
                └──────────────┬───────────────┘
                               │
                 Supabase: tenants, rules, inspectors,
                 services, add-ons, Vault keys, audit log,
                 kb_chunks (pgvector) for the chat widget
```

- `src/lib/core/` is pure TypeScript (no Next.js, Supabase or env). Every channel calls `checkAvailability()` / `requestInspection()` with a `TenantConfig`.
- `src/lib/server/run.ts` wraps a core call with the audit log and the office email. Channels only differ in the `channel` value they pass (`mcp`, `website_chat`, `voice`).
- Stage 2 adds `/api/chat/[slug]` (widget) + knowledge base search over `kb_chunks`. Stage 3 adds a VAPI tool webhook. Both reuse `runOperation()`.

## Layout

| Path | What |
|---|---|
| `src/lib/core/rules.ts` | Scheduling rules (min days out, sq ft limits, pool/afternoon, luxury, pre-listing, zip coverage, add-ons) |
| `src/lib/core/isn.ts` | ISN REST client (`availableslots`, agent search/create, order) |
| `src/lib/core/booking.ts` | `checkAvailability`, `requestInspection`, agent matching, slot labels |
| `src/lib/core/notice.ts` | Office email (channel-aware wording) |
| `src/lib/core/property.ts` | RentCast public-records lookup |
| `src/lib/server/tenant.ts` | Loads a tenant + ISN keys (Vault) by slug |
| `src/lib/server/mcp.ts` | MCP server with tenant-specific instructions and tool text |
| `src/app/mcp/[slug]/route.ts` | Stateless Streamable HTTP endpoint |
| `supabase/migrations/` | Schema, RLS, Vault functions, pgvector |
| `supabase/seed/bite_away_test_tenant.sql` | Test tenant using Bite Away's unused ISN account |

## Setup

1. Create a Supabase project (or reuse one) and run the migration in `supabase/migrations/` (SQL editor or `supabase db push`).
2. Fill in and run `supabase/seed/bite_away_test_tenant.sql`.
3. Save the ISN keys into Vault from the SQL editor:
   ```sql
   select public.set_tenant_isn_credentials('<tenant id>', '<ISN access key>', '<ISN secret>');
   ```
4. Copy `.env.example` to `.env.local` and set `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and optionally `RESEND_API_KEY` / `NOTIFY_FROM` (office emails) and `RENTCAST_API_KEY` (property lookup).
5. `npm install && npm run dev`, then add `http://localhost:3000/mcp/bite-away-test` to an MCP client (or deploy to Vercel and use the public URL).

## Scripts

- `npm test`: unit + MCP end-to-end tests (ISN is faked; no network)
- `npm run typecheck`
- `npm run build`

## Safety rules (carried over from REIC)

- Orders are created **pending**; the AI must say "reserved, not confirmed".
- `request_inspection` is never retried after a POST (no double orders).
- Validation problems ask for missing fields; anything outside the rules goes to the office with a notice.
- Client names/phones/emails are never stored in `booking_events`; they only go to the office email.
- ISN secrets live in Supabase Vault; portal users can set them but never read them back.

## Not built yet

- Client setup portal (spec: section 4b of the Inspector AI package doc)
- Stage 2 chat widget + knowledge base ingestion
- Stage 3 voice agent webhook
- Rate limiting on the public MCP endpoint
