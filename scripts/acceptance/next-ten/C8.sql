-- C8 SOURCE FIXTURE. Root alone runs this on the manifest-verified synthetic target.
-- The connection must be owner SQL with actual authenticated JWT claims. SQL
-- impersonation is not Auth/PostgREST evidence; the HTTP matrix is still required.
-- Root supplies transaction-local terroir.c8.fixture and prepared_fixture JSON:
-- actorUserId, actorId, tenantId, venueId, privateRecordId, privateRevision,
-- canonicalSubmission; recorded fixture additionally has qualifyingGrantId,
-- receiptId, operationKey, costMinor, currency. The prepared fixture is NON-NULL
-- cost and has never committed. It must be distinct from the recorded fixture.
-- terroir.c8.abandon_fixture: actorUserId,tenantId and sqlNull/jsonNull/reject
-- objects {venueId,id,revision}. Each is a real unprepared record in a distinct
-- authorized venue: one active private record per exact scope remains enforced.
-- Missing fixtures must fail; this file does not seed or fabricate runtime proof.
-- Execute as one stop-on-error transaction; changes are rolled back below.
begin;
create function pg_temp.c8_fixture(p_key text) returns jsonb language sql stable as $$
 select nullif(current_setting('terroir.c8.'||p_key,true),'')::jsonb
$$;
select plan(27);
select is(auth.role(),'authenticated','SQL claim context is authenticated; real Auth transport remains separate');
select ok(pg_temp.c8_fixture('fixture') ?& array['actorUserId','actorId','qualifyingGrantId','tenantId','venueId','privateRecordId','privateRevision','receiptId','operationKey','canonicalSubmission','costMinor','currency'] and auth.uid()=(pg_temp.c8_fixture('fixture')->>'actorUserId')::uuid,'complete recorded fixture and exact current account');
select ok(exists(select 1 from pg_catalog.pg_trigger where tgrelid='public.scope_grants'::regclass and tgname='scope_grants_membership_gate' and tgenabled='A' and tgtype=62),'ALWAYS BEFORE STATEMENT gate covers INSERT UPDATE DELETE TRUNCATE');
select ok(exists(select 1 from pg_catalog.pg_proc where oid='scope_internal.grant_membership_gate(boolean)'::regprocedure and prosecdef and provolatile='v'),'volatile definer: scope_internal.grant_membership_gate(boolean)');
select ok(exists(select 1 from pg_catalog.pg_proc where oid='stock_internal.lock_receiving_authority(uuid,uuid)'::regprocedure and prosecdef and provolatile='v'),'volatile definer: stock_internal.lock_receiving_authority(uuid,uuid)');
select ok(not exists(select 1 from unnest(array['anon','authenticated','service_role']) r cross join unnest(array['scope_internal.grant_membership_gate(boolean)','scope_internal.guard_scope_grant_membership()','stock_internal.lock_receiving_authority(uuid,uuid)']) fn where has_function_privilege(r,fn,'EXECUTE')),'all API roles denied internal admission and authority');
select ok(not exists(select 1 from unnest(array['anon','authenticated','service_role']) r where has_table_privilege(r,'public.pilot_receiving_cost_drafts','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')),'no API role has raw private table privilege');
select is((select actor_id::text from stock_internal.lock_receiving_authority((pg_temp.c8_fixture('fixture')->>'tenantId')::uuid,(pg_temp.c8_fixture('fixture')->>'venueId')::uuid)),pg_temp.c8_fixture('fixture')->>'actorId','authority returns the locked authenticated actor');
select is((select private_grant_id::text from stock_internal.lock_receiving_authority((pg_temp.c8_fixture('fixture')->>'tenantId')::uuid,(pg_temp.c8_fixture('fixture')->>'venueId')::uuid)),pg_temp.c8_fixture('fixture')->>'qualifyingGrantId','combined authority comes from one returned locked grant');
select lives_ok($test$do $c8$
declare f jsonb;r jsonb;money_count integer;
begin
 f:=nullif(current_setting('terroir.c8.fixture',true),'')::jsonb;
 if f is null or not(f ?& array['actorUserId','tenantId','venueId','privateRecordId','privateRevision','receiptId','operationKey','canonicalSubmission','costMinor','currency'])
 or auth.role() is distinct from 'authenticated' or auth.uid() is distinct from (f->>'actorUserId')::uuid then raise exception 'C8_FIXTURE_OR_AUTH_MISSING';end if;
 r:=public.pilot_read_receiving_cost_draft((f->>'tenantId')::uuid,(f->>'venueId')::uuid,(f->>'privateRecordId')::uuid);
 if r is null or r->>'state'<>'recorded' or (r->>'revision')::integer is distinct from (f->>'privateRevision')::integer
 or r->'submission' is distinct from f->'canonicalSubmission' or r->'submission'->>'operationKey' is distinct from f->>'operationKey' then raise exception 'C8_PRIVATE_CANONICAL_BINDING_MISMATCH';end if;
 select count(*) into money_count from public.stock_receipt_costs
 where owner_tenant_id=(f->>'tenantId')::uuid and receipt_id=(f->>'receiptId')::uuid
 and amount_minor::text=f->>'costMinor' and currency=f->>'currency' and basis='per_package';
 if f->'costMinor'='null'::jsonb then
   select count(*) into money_count from public.stock_receipt_costs where owner_tenant_id=(f->>'tenantId')::uuid and receipt_id=(f->>'receiptId')::uuid;
   if money_count<>0 then raise exception 'C8_NULL_COST_WAS_INVENTED';end if;
 elsif money_count<>1 then raise exception 'C8_EXACT_COST_COMPONENT_MISMATCH';end if;
 if has_table_privilege('authenticated','public.pilot_receiving_cost_drafts','select')
 or has_table_privilege('anon','public.pilot_receiving_cost_drafts','select')
 or has_table_privilege('service_role','public.pilot_receiving_cost_drafts','select') then raise exception 'C8_PRIVATE_RAW_TABLE_EXPOSED';end if;
end $c8$;$test$,'recorded recovery, canonical submission, immutable money and raw ACL assertions');
select is(public.pilot_read_receiving_cost_draft((pg_temp.c8_fixture('fixture')->>'tenantId')::uuid,(pg_temp.c8_fixture('fixture')->>'venueId')::uuid,(pg_temp.c8_fixture('fixture')->>'privateRecordId')::uuid)->>'state','recorded','private recovery is recorded after actual writer confirmation');
select ok(public.pilot_read_receiving_cost_draft((pg_temp.c8_fixture('fixture')->>'tenantId')::uuid,(pg_temp.c8_fixture('fixture')->>'venueId')::uuid,(pg_temp.c8_fixture('fixture')->>'privateRecordId')::uuid)->'submission' is not distinct from pg_temp.c8_fixture('fixture')->'canonicalSubmission','recovery retains the entire exact submission');
select is((select count(*) from public.stock_operations where owner_tenant_id=(pg_temp.c8_fixture('fixture')->>'tenantId')::uuid and venue_id=(pg_temp.c8_fixture('fixture')->>'venueId')::uuid and operation_key=(pg_temp.c8_fixture('fixture')->>'operationKey')::uuid),1::bigint,'one operation for the recorded scoped key');
select is((select count(*) from public.receipts r join public.stock_operations o on o.id=r.operation_id where r.id=(pg_temp.c8_fixture('fixture')->>'receiptId')::uuid and o.operation_key=(pg_temp.c8_fixture('fixture')->>'operationKey')::uuid and o.owner_tenant_id=(pg_temp.c8_fixture('fixture')->>'tenantId')::uuid),1::bigint,'acknowledged immutable receipt belongs to the original operation');
select is((select count(*) from public.receipt_lines where receipt_id=(pg_temp.c8_fixture('fixture')->>'receiptId')::uuid and owner_tenant_id=(pg_temp.c8_fixture('fixture')->>'tenantId')::uuid),1::bigint,'exactly one original receipt line');
select is((select count(*) from public.stock_operations where owner_tenant_id=(pg_temp.c8_fixture('prepared_fixture')->>'tenantId')::uuid and venue_id=(pg_temp.c8_fixture('prepared_fixture')->>'venueId')::uuid and operation_key=(pg_temp.c8_fixture('prepared_fixture')->'canonicalSubmission'->>'operationKey')::uuid),0::bigint,'negative fixture starts prepared with no operation');
select lives_ok($test$do $c8_prepared_negative$
declare f jsonb;r jsonb;s jsonb;command jsonb;mutated jsonb;patch jsonb;rejected boolean;
begin
 f:=nullif(current_setting('terroir.c8.prepared_fixture',true),'')::jsonb;
 if f is null then raise exception 'C8_PREPARED_NEGATIVE_FIXTURE_MISSING';end if;
 if auth.role() is distinct from 'authenticated' or auth.uid() is distinct from (f->>'actorUserId')::uuid then raise exception 'C8_PREPARED_NEGATIVE_AUTH_MISSING';end if;
 r:=public.pilot_read_receiving_cost_draft((f->>'tenantId')::uuid,(f->>'venueId')::uuid,(f->>'privateRecordId')::uuid);
 s:=f->'canonicalSubmission';
 if r->>'state' is distinct from 'prepared' or r->'submission' is distinct from s or s->'cost'='null'::jsonb then raise exception 'C8_FRESH_NON_NULL_PREPARATION_REQUIRED';end if;
 command:=jsonb_build_object('version',1,'kind','receive','source_ref',s->>'sourceRef','approval_id',s->>'approvalId','package_id',s->>'packageId',
 'package_count',(s->>'packageCount')::bigint::text,'cost',jsonb_build_object('cost_minor',s->'cost'->>'costMinor','currency',s->'cost'->>'currency'));
 for patch in select value from jsonb_array_elements(jsonb_build_array(
 jsonb_build_object('cost',jsonb_build_object('cost_minor',case when s->'cost'->>'costMinor'='1' then '2' else '1' end,'currency',s->'cost'->>'currency')),
 jsonb_build_object('cost',jsonb_build_object('cost_minor',s->'cost'->>'costMinor','currency',case when s->'cost'->>'currency'='USD' then 'EUR' else 'USD' end)),
 jsonb_build_object('source_ref','C8 rejected mutation'),jsonb_build_object('package_count',case when s->>'packageCount'='1' then '2' else '1' end))) loop
 rejected:=false;
 begin
  perform public.pilot_commit_receipt((f->>'tenantId')::uuid,(f->>'venueId')::uuid,(s->>'operationKey')::uuid,command||patch);
 exception when unique_violation then if sqlerrm='STOCK_OPERATION_CONFLICT' then rejected:=true;else raise;end if;end;
 if not rejected then raise exception 'C8_DIRECT_WRITER_DEFEATED_PREPARED_KEY';end if;
 end loop;
 -- The public prepared wrapper must also reject the full changed wire body.
 mutated:=jsonb_set(s,'{packageVolumeMl}',to_jsonb(case when (s->>'packageVolumeMl')::integer=750 then 1500 else 750 end));rejected:=false;
 begin
 perform public.pilot_commit_prepared_receiving_cost((f->>'tenantId')::uuid,(f->>'venueId')::uuid,(f->>'privateRecordId')::uuid,(f->>'privateRevision')::integer,mutated);
 exception when unique_violation then if sqlerrm='STOCK_OPERATION_CONFLICT' then rejected:=true;else raise;end if;end;
 if not rejected then raise exception 'C8_WRAPPER_ACCEPTED_CHANGED_VOLUME';end if;
 -- JSON null must fail the SQL validator, before the active-record unique index.
 rejected:=false;
 begin
 perform public.pilot_write_receiving_cost_draft((f->>'tenantId')::uuid,(f->>'venueId')::uuid,gen_random_uuid(),0,'save',jsonb_set(r->'draft','{attempt,operationKey}','null'::jsonb));
 exception when invalid_parameter_value then if sqlerrm='STOCK_COMMAND_INVALID' then rejected:=true;else raise;end if;end;
 if not rejected then raise exception 'C8_JSON_NULL_OPERATION_KEY_ACCEPTED';end if;
end $c8_prepared_negative$;$test$,'actual direct and prepared RPCs reject changed cost currency count reference volume and null key');
select is((select count(*) from public.stock_operations where owner_tenant_id=(pg_temp.c8_fixture('prepared_fixture')->>'tenantId')::uuid and venue_id=(pg_temp.c8_fixture('prepared_fixture')->>'venueId')::uuid and operation_key=(pg_temp.c8_fixture('prepared_fixture')->'canonicalSubmission'->>'operationKey')::uuid),0::bigint,'rejected prepared-key mutations create no operation');
select ok(public.pilot_read_receiving_cost_draft((pg_temp.c8_fixture('prepared_fixture')->>'tenantId')::uuid,(pg_temp.c8_fixture('prepared_fixture')->>'venueId')::uuid,(pg_temp.c8_fixture('prepared_fixture')->>'privateRecordId')::uuid)->'submission' is not distinct from pg_temp.c8_fixture('prepared_fixture')->'canonicalSubmission','negative calls preserve original prepared recovery');
select lives_ok($test$do $c8_abandon$
declare f jsonb;r jsonb;rejected boolean:=false;
begin
 f:=nullif(current_setting('terroir.c8.abandon_fixture',true),'')::jsonb;
 if f is null or auth.role() is distinct from 'authenticated'
 or auth.uid() is distinct from (f->>'actorUserId')::uuid then raise exception 'C8_ABANDON_FIXTURE_OR_AUTH_MISSING';end if;
 r:=public.pilot_write_receiving_cost_draft((f->>'tenantId')::uuid,(f->'sqlNull'->>'venueId')::uuid,
  (f->'sqlNull'->>'id')::uuid,(f->'sqlNull'->>'revision')::integer,'abandon',null);
 if r->>'state' is distinct from 'abandoned' or r->>'id' is distinct from f->'sqlNull'->>'id'
 then raise exception 'C8_SQL_NULL_ABANDON_REJECTED';end if;
 r:=public.pilot_write_receiving_cost_draft((f->>'tenantId')::uuid,(f->'jsonNull'->>'venueId')::uuid,
  (f->'jsonNull'->>'id')::uuid,(f->'jsonNull'->>'revision')::integer,'abandon','null'::jsonb);
 if r->>'state' is distinct from 'abandoned' or r->>'id' is distinct from f->'jsonNull'->>'id'
 then raise exception 'C8_JSON_NULL_ABANDON_REJECTED';end if;
 begin
  perform public.pilot_write_receiving_cost_draft((f->>'tenantId')::uuid,(f->'reject'->>'venueId')::uuid,
   (f->'reject'->>'id')::uuid,(f->'reject'->>'revision')::integer,'abandon','{}'::jsonb);
 exception when invalid_parameter_value then if sqlerrm='STOCK_COMMAND_INVALID' then rejected:=true;else raise;end if;end;
 if not rejected then raise exception 'C8_NON_NULL_ABANDON_ACCEPTED';end if;
 r:=public.pilot_read_receiving_cost_draft((f->>'tenantId')::uuid,(f->'reject'->>'venueId')::uuid,(f->'reject'->>'id')::uuid);
 if r->>'state' is distinct from 'draft' or r->>'revision' is distinct from f->'reject'->>'revision'
 then raise exception 'C8_REJECTED_ABANDON_CHANGED_DRAFT';end if;
end $c8_abandon$;$test$,'SQL null and JSON null abandon while non-null input preserves draft');
select is(public.pilot_read_receiving_cost_draft((pg_temp.c8_fixture('abandon_fixture')->>'tenantId')::uuid,(pg_temp.c8_fixture('abandon_fixture')->'sqlNull'->>'venueId')::uuid,(pg_temp.c8_fixture('abandon_fixture')->'sqlNull'->>'id')::uuid)->>'state','abandoned','sqlNull fixture retains correct lifecycle state');
select is(public.pilot_read_receiving_cost_draft((pg_temp.c8_fixture('abandon_fixture')->>'tenantId')::uuid,(pg_temp.c8_fixture('abandon_fixture')->'jsonNull'->>'venueId')::uuid,(pg_temp.c8_fixture('abandon_fixture')->'jsonNull'->>'id')::uuid)->>'state','abandoned','jsonNull fixture retains correct lifecycle state');
select is(public.pilot_read_receiving_cost_draft((pg_temp.c8_fixture('abandon_fixture')->>'tenantId')::uuid,(pg_temp.c8_fixture('abandon_fixture')->'reject'->>'venueId')::uuid,(pg_temp.c8_fixture('abandon_fixture')->'reject'->>'id')::uuid)->>'state','draft','reject fixture retains correct lifecycle state');
select is(stock_internal.receiving_cost_minor('','USD'),null::text,'blank amount stays null');
select is(stock_internal.receiving_cost_minor('0.00','USD'),'0','explicit zero remains distinct from blank');
select is(stock_internal.receiving_cost_minor('92233720368547758.07','USD'),'9223372036854775807','bigint maximum parsed exactly');
select throws_ok($test$select stock_internal.receiving_cost_minor('92233720368547758.08','USD')$test$,'22023','STOCK_COMMAND_INVALID','next minor unit beyond bigint is rejected');
select * from finish();
rollback;
-- Controlled multi-backend schedules: supabase/tests/0164-concurrency/README.md.
-- Exact-source Max review, real SQL/Auth/HTTP/browser and DOWN evidence remain pending.
