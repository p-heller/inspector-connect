-- Fixes from the Supabase security advisor on first deploy.
--  1. is_tenant_member() moves to a private schema so it is not callable
--     through /rest/v1/rpc. RLS policies still use it.
--  2. pgvector moves out of public into the extensions schema.
--  (set_tenant_isn_credentials stays callable by signed-in users on purpose:
--   the setup portal saves keys through it, and it checks membership.)

create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated, service_role;

create or replace function private.is_tenant_member(p_tenant uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from public.tenant_users
    where tenant_id = p_tenant and user_id = auth.uid()
  );
$$;
revoke all on function private.is_tenant_member(uuid) from public, anon;
grant execute on function private.is_tenant_member(uuid) to authenticated, service_role;

-- Re-point policies and the credentials function at the private helper.
drop policy if exists tenants_member_select on public.tenants;
create policy tenants_member_select on public.tenants
  for select to authenticated using (private.is_tenant_member(id));
drop policy if exists tenants_member_update on public.tenants;
create policy tenants_member_update on public.tenants
  for update to authenticated using (private.is_tenant_member(id)) with check (private.is_tenant_member(id));

do $$
declare t text;
begin
  foreach t in array array['scheduling_rules','inspectors','service_map','add_on_services','kb_documents'] loop
    execute format('drop policy if exists %I_member_all on public.%I', t, t);
    execute format(
      'create policy %I_member_all on public.%I for all to authenticated
         using (private.is_tenant_member(tenant_id)) with check (private.is_tenant_member(tenant_id))', t, t);
  end loop;
end $$;

drop policy if exists booking_events_member_select on public.booking_events;
create policy booking_events_member_select on public.booking_events
  for select to authenticated using (private.is_tenant_member(tenant_id));
drop policy if exists kb_chunks_member_select on public.kb_chunks;
create policy kb_chunks_member_select on public.kb_chunks
  for select to authenticated using (private.is_tenant_member(tenant_id));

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
  if auth.role() <> 'service_role' and not private.is_tenant_member(p_tenant) then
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

drop function if exists public.is_tenant_member(uuid);

-- pgvector out of public.
create schema if not exists extensions;
alter extension vector set schema extensions;

create or replace function public.match_kb_chunks(
  p_tenant uuid,
  p_query extensions.vector(1536),
  p_count int default 6
)
returns table (id bigint, document_id uuid, content text, similarity float)
language sql stable set search_path = public, extensions, pg_temp as $$
  select c.id, c.document_id, c.content, 1 - (c.embedding <=> p_query) as similarity
  from public.kb_chunks c
  where c.tenant_id = p_tenant
  order by c.embedding <=> p_query
  limit least(greatest(p_count, 1), 20);
$$;
revoke all on function public.match_kb_chunks(uuid, extensions.vector, int) from public, anon, authenticated;
grant execute on function public.match_kb_chunks(uuid, extensions.vector, int) to service_role;
