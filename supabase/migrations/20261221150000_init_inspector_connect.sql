-- Inspector Connect: initial schema
--
-- One row in `tenants` per inspection company. Everything the booking core
-- needs (rules, inspectors, ISN service ids, add-ons) hangs off tenant_id,
-- so the MCP connector, the chat widget and the voice agent all read the
-- same settings.
--
-- Design choices worth flagging:
--   * ISN access key + secret live in Supabase Vault, never in a table.
--     tenants.isn_secret_id points at the vault row. Only the service role
--     (server code) can read them back, through get_tenant_isn_credentials().
--     Portal users can write them through set_tenant_isn_credentials() but
--     can never read them again.
--   * booking_events keeps an audit trail of every tool call WITHOUT client
--     names, phones or emails. Those go to the office notice only.
--   * kb_documents / kb_chunks (pgvector) are for stage 2 (chat widget
--     knowledge base) and replace Hope's Pinecone index. Same embedding
--     model as Callback-HQ: text-embedding-3-small, 1536 dims.
--   * Portal users are linked to tenants through tenant_users (a user can
--     manage more than one company, e.g. TMH staff).

create extension if not exists "pgcrypto";
create extension if not exists "vector";
create extension if not exists "supabase_vault";

------------------------------------------------------------
-- Enums
------------------------------------------------------------
do $$ begin
  create type public.tenant_status as enum ('draft', 'testing', 'live', 'paused');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.tenant_role as enum ('owner', 'admin', 'tmh_staff');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.add_on_mode as enum ('team_adds', 'book', 'office');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.booking_channel as enum ('mcp', 'website_chat', 'voice');
exception when duplicate_object then null; end $$;

------------------------------------------------------------
-- updated_at helper
------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

------------------------------------------------------------
-- Tenants (inspection companies)
------------------------------------------------------------
create table if not exists public.tenants (
  id                 uuid primary key default gen_random_uuid(),
  slug               text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{1,48}$'),
  company_name       text not null,
  owner_name         text,
  office_email       text not null,
  office_phone       text,
  website            text,
  logo_url           text,
  timezone           text not null default 'America/Los_Angeles',
  default_state      text not null default 'CA' check (char_length(default_state) = 2),
  office_address     text,
  -- Shown to agents whenever something must go to the office.
  office_fallback    text not null default 'Our scheduling team books this one directly. Please call the office.',
  -- Free text the AI may read to agents (company description, booking notes).
  agent_facing_notes text,
  isn_company_slug   text check (isn_company_slug ~ '^[A-Za-z0-9_-]+$'),
  isn_office_uuid    text,
  isn_secret_id      uuid,           -- vault.secrets.id; never exposed to clients
  isn_verified_at    timestamptz,     -- last successful "Test connection"
  status             public.tenant_status not null default 'draft',
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

drop trigger if exists tenants_updated_at on public.tenants;
create trigger tenants_updated_at before update on public.tenants
  for each row execute function public.set_updated_at();

create table if not exists public.tenant_users (
  tenant_id  uuid not null references public.tenants(id) on delete cascade,
  user_id    uuid not null references auth.users(id) on delete cascade,
  role       public.tenant_role not null default 'owner',
  created_at timestamptz not null default now(),
  primary key (tenant_id, user_id)
);
create index if not exists tenant_users_user_idx on public.tenant_users (user_id);

-- SECURITY DEFINER so RLS policies can call it without recursing into tenant_users' own policy.
create or replace function public.is_tenant_member(p_tenant uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from public.tenant_users
    where tenant_id = p_tenant and user_id = auth.uid()
  );
$$;

------------------------------------------------------------
-- Scheduling rules (one row per tenant)
------------------------------------------------------------
create table if not exists public.scheduling_rules (
  tenant_id             uuid primary key references public.tenants(id) on delete cascade,
  min_days_out          int  not null default 3  check (min_days_out between 0 and 30),
  default_window_days   int  not null default 5  check (default_window_days between 1 and 14),
  max_window_days       int  not null default 7  check (max_window_days between 1 and 14),
  afternoon_start_hour  int  not null default 12 check (afternoon_start_hour between 0 and 23),
  afternoon_only_sqft   int  check (afternoon_only_sqft > 0),
  pool_afternoon_only   boolean not null default false,
  luxury_sqft           int  check (luxury_sqft > 0),
  max_sqft              int  check (max_sqft > 0),
  duration_minutes      int  not null default 180 check (duration_minutes between 30 and 600),
  max_slots_returned    int  not null default 12  check (max_slots_returned between 1 and 50),
  show_inspector_names  boolean not null default false,
  allow_pre_listing     boolean not null default true,
  property_types        text[] not null default array['sfr','condo','townhome']
                          check (property_types <@ array['sfr','condo','townhome']),
  updated_at            timestamptz not null default now(),
  check (default_window_days <= max_window_days)
);

drop trigger if exists scheduling_rules_updated_at on public.scheduling_rules;
create trigger scheduling_rules_updated_at before update on public.scheduling_rules
  for each row execute function public.set_updated_at();

------------------------------------------------------------
-- Inspectors (by ISN inspector uuid)
------------------------------------------------------------
create table if not exists public.inspectors (
  id         uuid primary key default gen_random_uuid(),
  tenant_id  uuid not null references public.tenants(id) on delete cascade,
  isn_uuid   text not null,
  name       text not null,
  zips       text[] not null default '{}',
  active     boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, isn_uuid)
);
create index if not exists inspectors_tenant_idx on public.inspectors (tenant_id);

drop trigger if exists inspectors_updated_at on public.inspectors;
create trigger inspectors_updated_at before update on public.inspectors
  for each row execute function public.set_updated_at();

------------------------------------------------------------
-- Main inspection services -> ISN service ids
------------------------------------------------------------
create table if not exists public.service_map (
  tenant_id      uuid not null references public.tenants(id) on delete cascade,
  service_key    text not null check (service_key in (
                   'sfr','condo','townhome','sfr_luxury',
                   'pre_sfr','pre_condo','pre_townhome','pre_sfr_luxury',
                   'pool','pool_luxury')),
  isn_service_id text not null,
  label          text,
  primary key (tenant_id, service_key)
);

------------------------------------------------------------
-- Add-on services (the "service guide": radon, sewer scope, mold ...)
------------------------------------------------------------
create table if not exists public.add_on_services (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       uuid not null references public.tenants(id) on delete cascade,
  key             text not null check (key ~ '^[a-z0-9_]+$'),
  label           text not null,
  keywords        text[] not null default '{}',
  mode            public.add_on_mode not null default 'team_adds',
  isn_service_id  text,
  price_note      text,     -- e.g. "$195" or "office quotes"
  scheduling_note text,     -- e.g. "adds 30 minutes", "afternoon only"
  sort_order      int not null default 0,
  created_at      timestamptz not null default now(),
  unique (tenant_id, key),
  check (mode <> 'book' or isn_service_id is not null)
);

------------------------------------------------------------
-- Audit trail (no client PII)
------------------------------------------------------------
create table if not exists public.booking_events (
  id                  bigint generated always as identity primary key,
  tenant_id           uuid not null references public.tenants(id) on delete cascade,
  channel             public.booking_channel not null,
  operation           text not null,
  bookable            boolean,
  booked              boolean,
  office_followup     boolean,
  confirmation_number text,
  property_zip        text,
  slot_count          int,
  debug               text,
  created_at          timestamptz not null default now()
);
create index if not exists booking_events_tenant_created_idx on public.booking_events (tenant_id, created_at desc);

------------------------------------------------------------
-- Knowledge base (stage 2: chat widget). Replaces Pinecone.
------------------------------------------------------------
create table if not exists public.kb_documents (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null references public.tenants(id) on delete cascade,
  title        text not null,
  source_url   text,
  content_hash text,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists kb_documents_tenant_idx on public.kb_documents (tenant_id);

create table if not exists public.kb_chunks (
  id          bigint generated always as identity primary key,
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  document_id uuid not null references public.kb_documents(id) on delete cascade,
  chunk_index int  not null,
  content     text not null,
  embedding   vector(1536) not null,
  metadata    jsonb not null default '{}',
  created_at  timestamptz not null default now(),
  unique (document_id, chunk_index)
);
create index if not exists kb_chunks_tenant_idx on public.kb_chunks (tenant_id);
create index if not exists kb_chunks_embedding_idx on public.kb_chunks
  using hnsw (embedding vector_cosine_ops);

create or replace function public.match_kb_chunks(
  p_tenant uuid,
  p_query vector(1536),
  p_count int default 6
)
returns table (id bigint, document_id uuid, content text, similarity float)
language sql stable set search_path = public, pg_temp as $$
  select c.id, c.document_id, c.content, 1 - (c.embedding <=> p_query) as similarity
  from public.kb_chunks c
  where c.tenant_id = p_tenant
  order by c.embedding <=> p_query
  limit least(greatest(p_count, 1), 20);
$$;
revoke all on function public.match_kb_chunks(uuid, vector, int) from public, anon, authenticated;
grant execute on function public.match_kb_chunks(uuid, vector, int) to service_role;

------------------------------------------------------------
-- ISN credentials in Vault
------------------------------------------------------------
-- Portal: a tenant owner/admin saves keys. Write-only from the client's side.
create or replace function public.set_tenant_isn_credentials(
  p_tenant uuid,
  p_access_key text,
  p_secret_key text
)
returns void language plpgsql security definer set search_path = public, vault, pg_temp as $$
declare
  v_secret_id uuid;
  v_payload   text;
begin
  if auth.role() <> 'service_role' and not public.is_tenant_member(p_tenant) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if coalesce(trim(p_access_key), '') = '' or coalesce(trim(p_secret_key), '') = '' then
    raise exception 'access key and secret are required';
  end if;
  v_payload := json_build_object('accessKey', trim(p_access_key), 'secretKey', trim(p_secret_key))::text;
  select isn_secret_id into v_secret_id from public.tenants where id = p_tenant for update;
  if v_secret_id is null then
    v_secret_id := vault.create_secret(v_payload, 'isn_' || p_tenant::text, 'ISN API credentials');
    update public.tenants set isn_secret_id = v_secret_id, isn_verified_at = null where id = p_tenant;
  else
    perform vault.update_secret(v_secret_id, v_payload);
    update public.tenants set isn_verified_at = null where id = p_tenant;
  end if;
end;
$$;
revoke all on function public.set_tenant_isn_credentials(uuid, text, text) from public, anon;
grant execute on function public.set_tenant_isn_credentials(uuid, text, text) to authenticated, service_role;

-- Server only.
create or replace function public.get_tenant_isn_credentials(p_tenant uuid)
returns jsonb language sql stable security definer set search_path = public, vault, pg_temp as $$
  select ds.decrypted_secret::jsonb
  from public.tenants t
  join vault.decrypted_secrets ds on ds.id = t.isn_secret_id
  where t.id = p_tenant;
$$;
revoke all on function public.get_tenant_isn_credentials(uuid) from public, anon, authenticated;
grant execute on function public.get_tenant_isn_credentials(uuid) to service_role;

------------------------------------------------------------
-- Row level security
------------------------------------------------------------
alter table public.tenants          enable row level security;
alter table public.tenant_users     enable row level security;
alter table public.scheduling_rules enable row level security;
alter table public.inspectors       enable row level security;
alter table public.service_map      enable row level security;
alter table public.add_on_services  enable row level security;
alter table public.booking_events   enable row level security;
alter table public.kb_documents     enable row level security;
alter table public.kb_chunks        enable row level security;

-- Members read their tenant; they can edit settings but not status or vault pointers
-- (column privileges below). New tenants are created by server code (service role).
drop policy if exists tenants_member_select on public.tenants;
create policy tenants_member_select on public.tenants
  for select to authenticated using (public.is_tenant_member(id));
drop policy if exists tenants_member_update on public.tenants;
create policy tenants_member_update on public.tenants
  for update to authenticated using (public.is_tenant_member(id)) with check (public.is_tenant_member(id));

revoke update on public.tenants from authenticated;
grant update (company_name, owner_name, office_email, office_phone, website, logo_url, timezone,
              default_state, office_address, office_fallback, agent_facing_notes,
              isn_company_slug, isn_office_uuid)
  on public.tenants to authenticated;

drop policy if exists tenant_users_self_select on public.tenant_users;
create policy tenant_users_self_select on public.tenant_users
  for select to authenticated using (user_id = auth.uid());

-- Settings tables: full CRUD for members of the tenant.
do $$
declare t text;
begin
  foreach t in array array['scheduling_rules','inspectors','service_map','add_on_services','kb_documents'] loop
    execute format('drop policy if exists %I_member_all on public.%I', t, t);
    execute format(
      'create policy %I_member_all on public.%I for all to authenticated
         using (public.is_tenant_member(tenant_id)) with check (public.is_tenant_member(tenant_id))', t, t);
  end loop;
end $$;

-- Read-only for members; written by server code only.
drop policy if exists booking_events_member_select on public.booking_events;
create policy booking_events_member_select on public.booking_events
  for select to authenticated using (public.is_tenant_member(tenant_id));
drop policy if exists kb_chunks_member_select on public.kb_chunks;
create policy kb_chunks_member_select on public.kb_chunks
  for select to authenticated using (public.is_tenant_member(tenant_id));
