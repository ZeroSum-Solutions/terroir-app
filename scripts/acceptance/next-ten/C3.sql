-- SOURCE ONLY / UNEXECUTED. Root's initializer and per-session binder must
-- supply actual canonical synthetic fixture IDs and authenticated JWT claims.
begin;
select plan(21);
do $$declare f jsonb:=nullif(current_setting('test.c3.fixture',true),'')::jsonb;begin
 if current_setting('test.next_ten.owned_target',true) is distinct from 'reviewed_disposable' or f is null
 or not(f ?& array['actorUserId','actorId','tenantId','venueId','bottleId','foreignTenantId','foreignVenueId','foreignBottleId','foreignActorId','personalTenantId','personalBottleId','originalEventId','originalOperationKey','reversalEventId','restoreMl','originalBefore','originalAfter'])
 or auth.role() is distinct from 'authenticated' or auth.uid() is distinct from (f->>'actorUserId')::uuid
 or not exists(select 1 from public.actors actor where actor.id=(f->>'actorId')::uuid and actor.auth_user_id=auth.uid() and actor.disabled_at is null)
 then raise exception 'C3_ACTUAL_FIXTURE_OR_AUTH_MISSING';end if;
 if not exists(select 1 from public.actors where id=(f->>'foreignActorId')::uuid and id<>(f->>'actorId')::uuid)
 or not exists(select 1 from public.physical_bottles where id=(f->>'foreignBottleId')::uuid and owner_tenant_id=(f->>'foreignTenantId')::uuid and venue_id=(f->>'foreignVenueId')::uuid)
 or not exists(select 1 from public.physical_bottles where id=(f->>'personalBottleId')::uuid and owner_tenant_id=(f->>'personalTenantId')::uuid and venue_id is null)
 then raise exception 'C3_ACTUAL_FOREIGN_PERSONAL_IDENTITIES_REQUIRED';end if;
end $$;
create temporary table c3_checks(label text not null,passed boolean not null) on commit drop;
create function pg_temp.c3_assert(ok boolean,label text) returns void language plpgsql security definer set search_path='' as $$begin
 insert into pg_temp.c3_checks values(label,ok is true);
 if ok is distinct from true then raise exception 'C3 assertion failed: %',label;end if;end $$;
create function pg_temp.c3_counts() returns jsonb language sql security definer set search_path='' as $$
 select jsonb_build_array((select count(*) from public.stock_operations),(select count(*) from public.stock_movements),
 (select count(*) from public.stock_postings),(select count(*) from public.physical_stock_events),
 (select count(*) from public.physical_bottles),(select coalesce(sum(remaining_ml),0) from public.physical_bottles),
 (select coalesce(sum(state_version),0) from public.physical_bottles),
 (select coalesce(sum(posting_version),0) from public.stock_balances))
$$;
create function pg_temp.c3_expect_denied(a uuid,t uuid,v uuid,b uuid) returns void language plpgsql as $$
declare denied boolean:=false;begin
 begin perform * from public.pilot_read_bottle_history(a,t,v,b);
 exception when insufficient_privilege then denied:=true;end;
 perform pg_temp.c3_assert(denied,'direct authenticated RPC denied');
end $$;
revoke all on function pg_temp.c3_assert(boolean,text),pg_temp.c3_counts(),pg_temp.c3_expect_denied(uuid,uuid,uuid,uuid) from public,anon,service_role;
grant execute on function pg_temp.c3_assert(boolean,text),pg_temp.c3_counts(),pg_temp.c3_expect_denied(uuid,uuid,uuid,uuid) to authenticated;
-- Initial JWT claims come only from the per-session binder.
set local role authenticated;
do $read$
declare f jsonb:=current_setting('test.c3.fixture')::jsonb; a uuid;t uuid;v uuid;b uuid;
 h record;seen uuid[]:='{}';cursor_at text;cursor_id uuid;before_counts jsonb;failed boolean;n bigint;
begin
 perform pg_temp.c3_assert(f ?& array['actorId','foreignTenantId','foreignVenueId','foreignBottleId','personalTenantId','personalBottleId'],'complete real synthetic matrix');
 a:=(f->>'actorId')::uuid;t:=(f->>'tenantId')::uuid;v:=(f->>'venueId')::uuid;b:=(f->>'bottleId')::uuid;
 before_counts:=pg_temp.c3_counts();
 perform pg_temp.c3_assert(not has_table_privilege('authenticated','public.stock_operations','SELECT'),'private operation table stays unreadable');
 perform pg_temp.c3_assert(has_function_privilege('authenticated','public.pilot_read_bottle_history(uuid,uuid,uuid,uuid,text,uuid,integer)','EXECUTE')
 and not has_function_privilege('anon','public.pilot_read_bottle_history(uuid,uuid,uuid,uuid,text,uuid,integer)','EXECUTE')
 and not has_function_privilege('service_role','public.pilot_read_bottle_history(uuid,uuid,uuid,uuid,text,uuid,integer)','EXECUTE'),'exact function ACL');
 -- Every event survives the full microsecond timestamp/id cursor. Limit 1
 -- exercises continuation even for a small fixture; full pages remain bounded.
 loop
  select * into h from public.pilot_read_bottle_history(a,t,v,b,cursor_at,cursor_id,1);
  exit when not found;
  perform pg_temp.c3_assert(not(h.id=any(seen)),'no duplicate or stalled cursor');
  perform pg_temp.c3_assert(to_jsonb(h)-array['id','owner_tenant_id','venue_id','bottle_id','lot_id','custody_location_id','event_kind','actor_ref','before_state','after_state','occurred_at','recorded_at','reverses_event_id','operation_key']='{}'::jsonb,'safe RPC row allowlist');
  perform pg_temp.c3_assert(h.before_state-array['tenantId','venueId','bottleId','lotId','wineId','capturedCapacityMl','remainingMl','stateVersion','status']='{}'::jsonb
   and h.after_state-array['tenantId','venueId','bottleId','lotId','wineId','capturedCapacityMl','remainingMl','stateVersion','status']='{}'::jsonb,'SQL state allowlists');
  perform pg_temp.c3_assert(exists(select 1 from public.physical_stock_events e where e.id=h.id and e.bottle_id=b
   and e.owner_tenant_id=t and e.venue_id=v and e.recorded_at=h.recorded_at::timestamptz
   and to_char(e.recorded_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')=h.recorded_at),'full microsecond exact event timestamp');
  if h.id=(f->>'originalEventId')::uuid then perform set_config('terroir.c3.original_key',h.operation_key::text,true);end if;
  seen:=array_append(seen,h.id);cursor_at:=h.recorded_at;cursor_id:=h.id;
  perform pg_temp.c3_assert(cardinality(seen)<=10000,'whole history bound');
 end loop;
 select count(*) into n from public.physical_stock_events e where e.bottle_id=b and e.owner_tenant_id=t and e.venue_id=v;
 perform pg_temp.c3_assert(cardinality(seen)=n and n>=2,'complete nonempty timeline after reload');
 perform pg_temp.c3_expect_denied((f->>'foreignActorId')::uuid,t,v,b);
 perform pg_temp.c3_expect_denied(a,t,v,(f->>'foreignBottleId')::uuid);
 perform pg_temp.c3_expect_denied(a,(f->>'foreignTenantId')::uuid,(f->>'foreignVenueId')::uuid,(f->>'foreignBottleId')::uuid);
 perform pg_temp.c3_expect_denied(a,(f->>'personalTenantId')::uuid,null,(f->>'personalBottleId')::uuid);
 for n in 0..3 loop
  failed:=false;
  begin
   perform * from public.pilot_read_bottle_history(a,t,v,b,
    case n when 0 then null when 1 then '2026-10-14T12:00:00.000Z' else cursor_at end,
    case n when 0 then gen_random_uuid() when 1 then cursor_id when 2 then gen_random_uuid() else cursor_id end,
    case n when 3 then 1001 else 1000 end);
  exception when invalid_parameter_value then failed:=true;end;
  perform pg_temp.c3_assert(failed,'exact cursor and page bound validation');
 end loop;
 perform pg_temp.c3_assert(pg_temp.c3_counts()=before_counts,'history reads do not change stock/event/audit state');
 -- Keep an exact cursor for fresh-authority negative cases below.
 perform set_config('terroir.c3.cursor_at',cursor_at,true);perform set_config('terroir.c3.cursor_id',cursor_id::text,true);
end $read$;

-- C3 post-operation assertion fixture, NOT EXECUTED by the source task.
-- Root's guarded owned-runtime harness supplies JWT claims and transaction-local
-- test.c3.fixture JSON after exercising the existing service RPC with synthetic
-- actors. This file creates no writer or schema and never seeds arbitrary stock.
-- Required fixture keys: actorUserId, actorId, tenantId, venueId, bottleId, originalEventId,
-- originalOperationKey, reversalEventId, restoreMl, originalBefore, originalAfter.
-- Direct read denial cases below are source fixtures. Undo race/lost-ack HTTP cases remain root-owned.
do $c3$
declare fixture jsonb; original public.physical_stock_events%rowtype; reversal public.physical_stock_events%rowtype;
  original_key uuid; reversal_count integer;
begin
  fixture := nullif(current_setting('test.c3.fixture', true), '')::jsonb;
  if fixture is null or not (fixture ?& array['actorUserId','actorId','tenantId','venueId','bottleId','originalEventId','originalOperationKey','reversalEventId','restoreMl','originalBefore','originalAfter'])
    or coalesce(fixture->>'restoreMl','') !~ '^[1-9][0-9]{0,9}$'
    or auth.role() is distinct from 'authenticated'
    or auth.uid() is distinct from (fixture->>'actorUserId')::uuid then
    raise exception 'C3_FIXTURE_OR_AUTH_MISSING';
  end if;
  select * into original from public.physical_stock_events
    where id=(fixture->>'originalEventId')::uuid and owner_tenant_id=(fixture->>'tenantId')::uuid
      and venue_id=(fixture->>'venueId')::uuid and bottle_id=(fixture->>'bottleId')::uuid;
  if not found or original.event_kind not in ('pour','waste')
    or original.before_state is distinct from fixture->'originalBefore'
    or original.after_state is distinct from fixture->'originalAfter' then
    raise exception 'C3_ORIGINAL_EVENT_NOT_PRESERVED';
  end if;
  original_key:=nullif(current_setting('terroir.c3.original_key',true),'')::uuid;
  if original_key is distinct from (fixture->>'originalOperationKey')::uuid then raise exception 'C3_ORIGINAL_OPERATION_MISMATCH'; end if;
  select * into reversal from public.physical_stock_events
    where id=(fixture->>'reversalEventId')::uuid and reverses_event_id=original.id
      and owner_tenant_id=original.owner_tenant_id and venue_id=original.venue_id and bottle_id=original.bottle_id;
  if not found or reversal.event_kind<>'undo'
    or (reversal.after_state->>'remainingMl')::bigint-(reversal.before_state->>'remainingMl')::bigint <> (fixture->>'restoreMl')::bigint
    or (fixture->>'restoreMl')::bigint <> (original.before_state->>'remainingMl')::bigint-(original.after_state->>'remainingMl')::bigint then
    raise exception 'C3_REVERSAL_EFFECT_MISMATCH';
  end if;
  select count(*) into reversal_count from public.physical_stock_events where reverses_event_id=original.id;
  if reversal_count<>1 then raise exception 'C3_REVERSAL_NOT_EXACTLY_ONCE'; end if;
  perform pg_temp.c3_assert(original_key=(fixture->>'originalOperationKey')::uuid and reversal_count=1 and original.before_state=fixture->'originalBefore' and original.after_state=fixture->'originalAfter','original evidence and exactly-once undo remain preserved');
end $c3$;


reset role;
create function pg_temp.c3_authority_case(mode text) returns boolean language plpgsql as $$
declare f jsonb:=current_setting('test.c3.fixture')::jsonb;denied boolean:=false;visible_count integer:=0;before_counts jsonb:=pg_temp.c3_counts();begin
 begin
 if mode='viewer' then update public.scope_grants set can_service=false where actor_id=(f->>'actorId')::uuid and tenant_id=(f->>'tenantId')::uuid;
 elsif mode='no_catalog' then update public.scope_grants set can_view_catalog=false where actor_id=(f->>'actorId')::uuid and tenant_id=(f->>'tenantId')::uuid;
 elsif mode='revoked' then update public.scope_grants set revoked_at=clock_timestamp(),revoked_by_actor_id=(f->>'actorId')::uuid where actor_id=(f->>'actorId')::uuid and tenant_id=(f->>'tenantId')::uuid and revoked_at is null;
 elsif mode='disabled' then update public.actors set disabled_at=clock_timestamp() where id=(f->>'actorId')::uuid;
 elsif mode='archived_venue' then update public.venues set archived_at=clock_timestamp() where id=(f->>'venueId')::uuid;
 elsif mode='archived_business' then update public.tenants set archived_at=clock_timestamp() where id=(f->>'tenantId')::uuid;
 else raise exception 'C3_UNKNOWN_AUTHORITY_CASE';end if;
 set local role authenticated;
 begin
 if mode='viewer' then select count(*) into visible_count from public.pilot_read_bottle_history((f->>'actorId')::uuid,(f->>'tenantId')::uuid,(f->>'venueId')::uuid,(f->>'bottleId')::uuid);
 else perform * from public.pilot_read_bottle_history((f->>'actorId')::uuid,(f->>'tenantId')::uuid,(f->>'venueId')::uuid,(f->>'bottleId')::uuid,current_setting('terroir.c3.cursor_at'),current_setting('terroir.c3.cursor_id')::uuid,1000);end if;
 exception when insufficient_privilege then denied:=true;end;
 raise exception using errcode='PZ001',message='C3_ROLLBACK_AUTHORITY_CASE';
 exception when sqlstate 'PZ001' then null;end;
 return (case when mode='viewer' then visible_count>0 and not denied else denied end) and pg_temp.c3_counts()=before_counts;
end $$;
revoke all on function pg_temp.c3_authority_case(text) from public,anon,authenticated,service_role;
select ok(pg_temp.c3_authority_case('viewer'),'catalog viewer reads history without service authority');
select ok(pg_temp.c3_authority_case('no_catalog'),'catalog revocation denies history');
select ok(pg_temp.c3_authority_case('revoked'),'revocation denies continuation, including empty final page');
select ok(pg_temp.c3_authority_case('disabled'),'disabled authenticated actor denied');
select ok(pg_temp.c3_authority_case('archived_venue'),'archived venue denied');
select ok(pg_temp.c3_authority_case('archived_business'),'archived business denied');
grant execute on function pg_temp.c3_assert(boolean,text) to anon,service_role;
-- Actual SQL roles, not only spoofed JWT claim text. No helper definer bypass.
set local role anon;
do $$declare denied boolean:=false;f jsonb:=current_setting('test.c3.fixture')::jsonb;begin
 begin perform * from public.pilot_read_bottle_history((f->>'actorId')::uuid,(f->>'tenantId')::uuid,(f->>'venueId')::uuid,(f->>'bottleId')::uuid);
 exception when insufficient_privilege then denied:=true;end;
 perform pg_temp.c3_assert(denied,'anonymous role execute denied');
end $$;
set local role service_role;
do $$declare denied boolean:=false;f jsonb:=current_setting('test.c3.fixture')::jsonb;begin
 begin perform * from public.pilot_read_bottle_history((f->>'actorId')::uuid,(f->>'tenantId')::uuid,(f->>'venueId')::uuid,(f->>'bottleId')::uuid);
 exception when insufficient_privilege then denied:=true;end;
 perform pg_temp.c3_assert(denied,'service role execute denied');
end $$;
reset role;
-- Fixed inventory: a missing scenario/zero loop iteration fails, never skips.
select ok(coalesce(bool_and(actual.passed),false) and count(actual.label)>=expected.minimum,expected.label)
from (values
 (1,'direct authenticated RPC denied',4),
 (2,'complete real synthetic matrix',1),
 (3,'private operation table stays unreadable',1),
 (4,'exact function ACL',1),
 (5,'no duplicate or stalled cursor',2),
 (6,'safe RPC row allowlist',2),
 (7,'SQL state allowlists',2),
 (8,'full microsecond exact event timestamp',2),
 (9,'whole history bound',2),
 (10,'complete nonempty timeline after reload',1),
 (11,'exact cursor and page bound validation',4),
 (12,'history reads do not change stock/event/audit state',1),
 (13,'original evidence and exactly-once undo remain preserved',1),
 (14,'anonymous role execute denied',1),
 (15,'service role execute denied',1)) expected(ordinal,label,minimum)
left join pg_temp.c3_checks actual on actual.label=expected.label
group by expected.ordinal,expected.label,expected.minimum order by expected.ordinal;
select * from finish();
rollback;
-- Root must additionally bind/execute equal-timestamp >1000-event fixtures,
-- >10000 whole-history refusal and concurrent read/service/revoke HTTP cases.
-- Source fixtures and mocked reads do not establish PostgREST/RLS/runtime proof.
