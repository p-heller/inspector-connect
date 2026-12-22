-- Setup helper: lets an operator (service role / postgres only) read a tenant's
-- ISN data (offices, users, services, availableslots) without the ISN keys
-- ever leaving the database. Approved by Philippe 12/21/2026. GET only.
create extension if not exists http with schema extensions;

create or replace function private.isn_admin_get(p_tenant uuid, p_path text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_slug text; v_secret jsonb; v_resp extensions.http_response;
begin
  select t.isn_company_slug, ds.decrypted_secret::jsonb
    into v_slug, v_secret
  from public.tenants t
  join vault.decrypted_secrets ds on ds.id = t.isn_secret_id
  where t.id = p_tenant;
  if v_slug is null then raise exception 'tenant or credentials missing'; end if;
  select * into v_resp from extensions.http((
    'GET',
    'https://4isn.com/' || v_slug || '/rest/' || p_path,
    array[extensions.http_header('Authorization', 'Basic ' ||
      translate(encode(convert_to((v_secret->>'accessKey') || ':' || (v_secret->>'secretKey'), 'UTF8'), 'base64'), E'\n', ''))],
    null, null)::extensions.http_request);
  return jsonb_build_object('status', v_resp.status,
    'body', case when v_resp.content ~ '^\s*[\[{]' then v_resp.content::jsonb else to_jsonb(left(v_resp.content, 300)) end);
end $$;

revoke all on function private.isn_admin_get(uuid, text) from public, anon, authenticated;
