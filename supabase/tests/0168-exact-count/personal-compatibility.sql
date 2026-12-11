-- SOURCE ONLY. Separate registered actual personal fixture; no business substitute.
-- Root injects terroir.c10.personal_fixture {actorUserId,actorId,tenantId,lotId,placeId}.
-- Actual prepared sealed lot/place at a personal tenant; caller has can_count.
begin;
create function pg_temp.c10_pf() returns jsonb language sql stable as $$select nullif(current_setting('terroir.c10.personal_fixture',true),'')::jsonb$$;
select plan(4);
select ok(pg_temp.c10_pf() ?& array['actorUserId','actorId','tenantId','lotId','placeId'] and auth.uid()=(pg_temp.c10_pf()->>'actorUserId')::uuid and exists(select 1 from public.tenants where id=(pg_temp.c10_pf()->>'tenantId')::uuid and kind='personal'),'actual personal fixture and authenticated identity');
create temp table c10_personal_begin as select public.pilot_begin_count((pg_temp.c10_pf()->>'tenantId')::uuid,null,gen_random_uuid(),jsonb_build_object('version',2,'bottleIds','[]'::jsonb,'lotLocations',jsonb_build_array(jsonb_build_object('lotId',pg_temp.c10_pf()->>'lotId','custodyLocationId',pg_temp.c10_pf()->>'placeId')))) result;
select ok((select result->'scope'->'venueId'='null'::jsonb and result->'lots'->0->>'lotId'=pg_temp.c10_pf()->>'lotId' from c10_personal_begin),'exact begin supports personal null venue without expanding the selector');
create temp table c10_personal_command as select k,jsonb_build_object('version',2,'kind','physical_count','actorId',result->'scope'->'actorId','tenantId',result->'scope'->'tenantId','venueId',null,'operationKey',k,'sessionId',result->'sessionId','entries','[]'::jsonb,'sealedEntries',jsonb_build_array(jsonb_build_object('lotId',result->'lots'->0->'lotId','custodyLocationId',result->'lots'->0->'custodyLocationId','expectedPostingVersion',result->'lots'->0->'postingVersion','expectedPackages',result->'lots'->0->'packageCount','targetPackages',result->'lots'->0->'packageCount','note',null))) command from c10_personal_begin cross join (select gen_random_uuid() k) keys;
create temp table c10_personal_count as select public.pilot_commit_count((pg_temp.c10_pf()->>'tenantId')::uuid,null,k,command) result from c10_personal_command;
select ok((select result->'venueId'='null'::jsonb and result->'replayed'='false'::jsonb from c10_personal_count),'ordinary unchanged count writer accepts exact personal cutoff');
select ok((select public.pilot_commit_count((pg_temp.c10_pf()->>'tenantId')::uuid,null,k,command)->'replayed'='true'::jsonb from c10_personal_command),'personal identical count replay preserves operation identity');
select * from finish();
rollback;
