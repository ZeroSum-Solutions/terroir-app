-- One first save of the fixture wine's level, from version 0, left open. psql variables: who (A or B), account (1 or 2).
-- Its answer is history once committed, so the controller always rolls it back.
begin;
select set_config('application_name','terroir-0183-'||:'who',true);
create temporary table t_0183 on commit drop as select a.business_id,a.venue_id,a.package_id from public.pilot_catalog_approvals a
 where a.approved_by='f1839000-0000-4000-8000-000000000001' and a.withdrawn_at is null;
grant select on t_0183 to authenticated;
set local role authenticated;
select set_config('request.jwt.claims',jsonb_build_object('sub','f1839000-0000-4000-8000-00000000000'||:'account','role','authenticated')::text,true);
select public.pilot_save_stock_level(gen_random_uuid(),business_id,venue_id,package_id,0,6)-'{businessId,venueId,packageId}'::text[] answer from t_0183;
