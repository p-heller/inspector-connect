-- Test tenant: Bite Away's unused ISN account, set up as if it were a new client.
--
-- Run in the Supabase SQL editor (as postgres / service role) AFTER the
-- migration. Replace every <<...>> value first. The ISN keys are NOT in this
-- file: save them afterwards with
--   select public.set_tenant_isn_credentials('<tenant id>', '<access key>', '<secret>');
-- from the SQL editor (or, later, the setup portal), so they go straight
-- into Vault and never sit in a file or in git.
--
-- Where to find the ISN values (ISN > Admin):
--   isn_company_slug  the part after 4isn.com/ in the ISN address bar
--   isn_office_uuid   Settings > Offices (the office id)
--   inspector uuids   Users > inspectors (user id)
--   service ids       Settings > Services (service id)

with t as (
  insert into public.tenants (
    slug, company_name, owner_name, office_email, office_phone, website,
    timezone, default_state, office_fallback,
    isn_company_slug, isn_office_uuid, status
  ) values (
    'bite-away-test',
    'Bite Away (test client)',
    'Philippe Heller',
    '<<office email that should receive test notices>>',
    '<<office phone>>',
    'https://biteawaypest.com',
    'America/Los_Angeles',
    'CA',
    'Our scheduling team books this one directly. Please call the office.',
    '<<isn company slug>>',
    '<<isn office uuid>>',
    'testing'
  )
  returning id
),
rules as (
  insert into public.scheduling_rules (
    tenant_id, min_days_out, default_window_days, max_window_days,
    afternoon_start_hour, afternoon_only_sqft, pool_afternoon_only,
    luxury_sqft, max_sqft, duration_minutes, show_inspector_names,
    allow_pre_listing, property_types
  )
  select id, 2, 5, 7, 12, null, false, null, 6000, 180, true, true, array['sfr','condo','townhome']
  from t
  returning tenant_id
),
insp as (
  insert into public.inspectors (tenant_id, isn_uuid, name, zips)
  select id, '<<isn inspector uuid>>', '<<inspector name>>', array['92008','92009','92010','92011']
  from t
  returning tenant_id
),
svc as (
  insert into public.service_map (tenant_id, service_key, isn_service_id, label)
  select t.id, s.key, s.isn_id, s.label
  from t, (values
    ('sfr',      '<<isn service id: home inspection>>',  'Home inspection'),
    ('condo',    '<<isn service id: condo inspection>>', 'Condo inspection'),
    ('townhome', '<<isn service id: townhome inspection>>', 'Townhome inspection')
  ) as s(key, isn_id, label)
  returning tenant_id
)
insert into public.add_on_services (tenant_id, key, label, keywords, mode, isn_service_id, price_note, sort_order)
select t.id, a.key, a.label, a.keywords, a.mode::public.add_on_mode, a.isn_id, a.price_note, a.sort_order
from t, (values
  ('sewer', 'Sewer scope inspection', array['sewer','lateral'],          'team_adds', null, null,           1),
  ('radon', 'Radon test',             array['radon'],                    'team_adds', null, null,           2),
  ('mold',  'Mold inspection',        array['mold'],                     'office',    null, 'office quotes', 3),
  ('wdo',   'Termite (WDO) inspection', array['termite','wdo','pest'],   'team_adds', null, null,           4)
) as a(key, label, keywords, mode, isn_id, price_note, sort_order)
returning tenant_id;
