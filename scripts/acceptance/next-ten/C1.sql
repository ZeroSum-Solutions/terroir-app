-- SOURCE ONLY / UNEXECUTED. Actual canonical synthetic fixture and JWT required.
begin;
select plan(18);
do $$declare f jsonb:=nullif(current_setting('test.c1.fixture',true),'')::jsonb;begin
 if current_setting('test.next_ten.owned_target',true) is distinct from 'reviewed_disposable' or f is null
 or not(f ?& array['actorUserId','actorId','tenantId','venueId','packageId','saleObservationId','voidObservationId','refundObservationId','ambiguousObservationIds','linkedObservationId','linkedPourId','reversedLinkedObservationId','reversedLinkedPourId','unmatchedPourId','foreignObservationId','foreignPourId','revokedActorUserId'])
 or auth.role() is distinct from 'authenticated' or auth.uid() is distinct from (f->>'actorUserId')::uuid
 or not exists(select 1 from public.actors actor where actor.id=(f->>'actorId')::uuid and actor.auth_user_id=auth.uid() and actor.disabled_at is null)
 then raise exception 'C1_ACTUAL_FIXTURE_OR_AUTH_MISSING';end if;
 if not exists(select 1 from public.actors actor where actor.auth_user_id=(f->>'revokedActorUserId')::uuid and actor.id<>(f->>'actorId')::uuid) then raise exception 'C1_ACTUAL_REVOKED_SUBJECT_MISSING';end if;end $$;
create function pg_temp.c1_counts() returns jsonb language sql security definer set search_path='' as $$
 select jsonb_build_array((select count(*) from public.stock_operations),(select count(*) from public.stock_movements),(select count(*) from public.stock_postings),(select count(*) from public.physical_stock_events),(select count(*) from public.physical_bottles),(select coalesce(sum(remaining_ml),0) from public.physical_bottles),(select coalesce(sum(state_version),0) from public.physical_bottles),(select coalesce(sum(posting_version),0) from public.stock_balances),(select count(*) from public.pilot_pos_observations),(select count(*) from public.pilot_pos_links))
$$;
revoke all on function pg_temp.c1_counts() from public,anon,service_role;
grant execute on function pg_temp.c1_counts() to authenticated;
select set_config('test.c1.before',pg_temp.c1_counts()::text,true);
-- All classification inputs must be real visible canonical evidence. No writer
-- or fabricated source revision ordering is introduced by this read fixture.
do $$declare f jsonb:=current_setting('test.c1.fixture')::jsonb;target uuid;begin
 for target in select value::uuid from jsonb_array_elements_text(jsonb_build_array(f->>'saleObservationId',f->>'voidObservationId',f->>'refundObservationId',f->>'linkedObservationId',f->>'reversedLinkedObservationId')||f->'ambiguousObservationIds') loop
 if not exists(select 1 from public.pilot_pos_observations obs where obs.id=target and obs.owner_tenant_id=(f->>'tenantId')::uuid and obs.venue_id=(f->>'venueId')::uuid) then raise exception 'C1_ACTUAL_OBSERVATION_MISSING';end if;end loop;
 for target in select value::uuid from jsonb_array_elements_text(jsonb_build_array(f->>'linkedPourId',f->>'reversedLinkedPourId',f->>'unmatchedPourId')) loop
 if not exists(select 1 from public.physical_stock_events event where event.id=target and event.owner_tenant_id=(f->>'tenantId')::uuid and event.venue_id=(f->>'venueId')::uuid and event.event_kind='pour') then raise exception 'C1_ACTUAL_POUR_MISSING';end if;end loop;
 if jsonb_array_length(f->'ambiguousObservationIds')<2 or not exists(select 1 from public.pilot_pos_observations where id=(f->>'foreignObservationId')::uuid and (owner_tenant_id,venue_id) is distinct from ((f->>'tenantId')::uuid,(f->>'venueId')::uuid)) or not exists(select 1 from public.physical_stock_events where id=(f->>'foreignPourId')::uuid and (owner_tenant_id,venue_id) is distinct from ((f->>'tenantId')::uuid,(f->>'venueId')::uuid)) then raise exception 'C1_ACTUAL_NEGATIVE_MATRIX_MISSING';end if;
end $$;
create temporary view c1_observations with(security_invoker=true) as
 select id,owner_tenant_id,venue_id,package_id,source_system,source_event_id,source_revision,quantity_ml,financial_status,occurred_at,recorded_at,source_ref,provenance
 from public.pilot_pos_observations where owner_tenant_id=(current_setting('test.c1.fixture')::jsonb->>'tenantId')::uuid and venue_id=(current_setting('test.c1.fixture')::jsonb->>'venueId')::uuid;
grant select on pg_temp.c1_observations to authenticated;
set local role authenticated;
select ok(exists(select 1 from public.scope_grants grant_row where actor_id=(current_setting('test.c1.fixture')::jsonb->>'actorId')::uuid and tenant_id=(current_setting('test.c1.fixture')::jsonb->>'tenantId')::uuid and revoked_at is null and can_reconcile_pos and can_view_catalog and (scope_kind='business_all' or scope_kind='venue' and venue_id=(current_setting('test.c1.fixture')::jsonb->>'venueId')::uuid)),'one current covering POS/catalog grant');
select is((select financial_status from pg_temp.c1_observations where id=(current_setting('test.c1.fixture')::jsonb->>'saleObservationId')::uuid),'sale','unlinked sale retains commercial classification');
select is((select financial_status from pg_temp.c1_observations where id=(current_setting('test.c1.fixture')::jsonb->>'voidObservationId')::uuid),'void','void stays distinct from sale');
select is((select financial_status from pg_temp.c1_observations where id=(current_setting('test.c1.fixture')::jsonb->>'refundObservationId')::uuid),'refund','refund stays distinct from sale');
select ok(not exists(select 1 from public.pilot_pos_links where observation_id=(current_setting('test.c1.fixture')::jsonb->>'saleObservationId')::uuid),'unlinked sale has no inferred correction/link');
select ok((select count(distinct source_revision)>=2 and count(distinct jsonb_build_array(case when source_system in('synthetic_csv_v1','synthetic_csv_v2') then 'synthetic_csv' else source_system end,source_event_id))=1 from pg_temp.c1_observations where id in(select value::uuid from jsonb_array_elements_text(current_setting('test.c1.fixture')::jsonb->'ambiguousObservationIds'))),'opaque revisions remain one unresolved source family without ordering');
select ok(exists(select 1 from public.pilot_pos_links where observation_id=(current_setting('test.c1.fixture')::jsonb->>'linkedObservationId')::uuid and physical_event_id=(current_setting('test.c1.fixture')::jsonb->>'linkedPourId')::uuid),'link uses exact observation and physical event IDs');
select ok(exists(select 1 from public.pilot_pos_links link join public.physical_stock_events original on original.id=link.physical_event_id join public.physical_stock_events reversal on reversal.reverses_event_id=link.physical_event_id and reversal.event_kind='undo' and reversal.owner_tenant_id=link.owner_tenant_id and reversal.venue_id=link.venue_id and reversal.bottle_id=original.bottle_id and reversal.lot_id=original.lot_id where link.observation_id=(current_setting('test.c1.fixture')::jsonb->>'reversedLinkedObservationId')::uuid and link.physical_event_id=(current_setting('test.c1.fixture')::jsonb->>'reversedLinkedPourId')::uuid),'reversed physical link remains explicit immutable evidence');
select ok(exists(select 1 from public.physical_stock_events event where event.id=(current_setting('test.c1.fixture')::jsonb->>'unmatchedPourId')::uuid and event.event_kind='pour') and not exists(select 1 from public.pilot_pos_links where physical_event_id=(current_setting('test.c1.fixture')::jsonb->>'unmatchedPourId')::uuid),'unmatched pour remains available independently of sales');
select ok(not exists(select 1 from public.pilot_pos_observations where id=(current_setting('test.c1.fixture')::jsonb->>'foreignObservationId')::uuid) and not exists(select 1 from public.physical_stock_events where id=(current_setting('test.c1.fixture')::jsonb->>'foreignPourId')::uuid),'actual foreign observation and pour denied by authenticated RLS');
select ok(not exists(select 1 from pg_temp.c1_observations item where to_jsonb(item)-array['id','owner_tenant_id','venue_id','package_id','source_system','source_event_id','source_revision','quantity_ml','financial_status','occurred_at','recorded_at','source_ref','provenance']<>'{}'::jsonb),'read projection omits raw operation/source hashes/costs');
select throws_ok($$select canonical_payload from public.stock_operations limit 1$$,'42501',null,'private operation payload is unreadable');
select ok((select count(*)>0 and count(*)=count(distinct id) from pg_temp.c1_observations),'reload source read contains exact unique IDs');
select ok(pg_temp.c1_counts()=current_setting('test.c1.before')::jsonb,'view/filter/reload create no ledger or physical effects');
select set_config('request.jwt.claims',jsonb_build_object('sub',current_setting('test.c1.fixture')::jsonb->>'revokedActorUserId','role','authenticated')::text,true),set_config('request.jwt.claim.sub',current_setting('test.c1.fixture')::jsonb->>'revokedActorUserId',true),set_config('request.jwt.claim.role','authenticated',true);
select is((select count(*) from pg_temp.c1_observations),0::bigint,'revoked real JWT cannot read selected venue observations');
select is((select count(*) from public.physical_stock_events where owner_tenant_id=(current_setting('test.c1.fixture')::jsonb->>'tenantId')::uuid and venue_id=(current_setting('test.c1.fixture')::jsonb->>'venueId')::uuid),0::bigint,'revoked real JWT cannot read selected venue pour evidence');
select set_config('request.jwt.claims',jsonb_build_object('sub',current_setting('test.c1.fixture')::jsonb->>'actorUserId','role','authenticated')::text,true),set_config('request.jwt.claim.sub',current_setting('test.c1.fixture')::jsonb->>'actorUserId',true),set_config('request.jwt.claim.role','authenticated',true);
select ok(exists(select 1 from pg_temp.c1_observations where id=(current_setting('test.c1.fixture')::jsonb->>'saleObservationId')::uuid),'restored original JWT recovers original immutable evidence');
reset role;
select ok(pg_temp.c1_counts()=current_setting('test.c1.before')::jsonb,'all scoped/denied reads leave operations/postings/state untouched');
select * from finish();
rollback;
-- UI/domain filter classification is proven by actual-code C1 source tests and
-- root HTTP/browser gates. No SQL copy of the UI classifier or writer is added.
