-- Run as postgres against exact manifest-bound fresh target; rollback-only fixtures.
-- SQL role/JWT claims prove DB boundary, not external Auth transport.
-- The runner (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select plan(40);
\ir fixtures/0153_stock_ledger.sql
set constraints all immediate;
set constraints all deferred;
create temporary table stock_test_results(key text primary key,result jsonb);
grant all on stock_test_results to authenticated;
create function pg_temp.stock_command(p_kind text default 'receive',p_package integer default 1,p_cost jsonb default null,p_receipt uuid default null)
returns jsonb language sql as $$ select
 jsonb_build_object('version',1,'kind',p_kind,'source_ref','Synthetic receiving')
 ||case when p_kind<>'reverse' then jsonb_build_object('approval_id','f1537400-0000-4000-8000-'||lpad(p_package::text,12,'0'),
 'package_id','f1537300-0000-4000-8000-'||lpad(p_package::text,12,'0'),'package_count','2','cost',p_cost) else '{}'::jsonb end
 ||case when p_kind<>'receive' then jsonb_build_object('receipt_id',p_receipt,'reason','Synthetic correction') else '{}'::jsonb end $$;
create function pg_temp.stock_call(p_key integer,p_command jsonb) returns jsonb language sql as $$
 select public.pilot_commit_receipt('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',
 ('f1538000-0000-4000-8000-'||lpad(p_key::text,12,'0'))::uuid,p_command) $$;
select ok(not has_table_privilege('authenticated','public.stock_operations','SELECT'),'private command payload has no client SELECT');
select ok(not has_table_privilege('service_role','public.stock_operations','SELECT'),'service_role has no payload ACL');
select ok(not has_function_privilege('anon','public.pilot_commit_receipt(uuid,uuid,uuid,jsonb)','EXECUTE'),'anon cannot execute stock command');
select ok(not has_function_privilege('service_role','public.pilot_commit_receipt(uuid,uuid,uuid,jsonb)','EXECUTE'),'service role cannot execute stock command');
select ok((select bool_and(not has_table_privilege('authenticated','public.'||t,'INSERT,UPDATE,DELETE')) from unnest(array['custody_locations','stock_operations','receipts','receipt_lines','receipt_line_dispositions','stock_lots','stock_accounts','stock_movements','stock_postings','stock_balances','receipt_money_components'])t),'all ledger tables deny direct mutation');
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f1531000-0000-4000-8000-000000000001","role":"authenticated"}',true);
insert into stock_test_results values('first',pg_temp.stock_call(1,pg_temp.stock_command('receive',1,'{"cost_minor":"0","currency":"USD"}')));
select is((select count(*) from public.stock_cellar),1::bigint,'received lot visible');
select is((select package_count from public.stock_cellar),2::bigint,'exact whole-package count');
select is((select package_volume_ml from public.stock_cellar),375,'package volume captured');
select is((select identity_snapshot->>'vintage_kind' from public.stock_cellar),'unknown','unknown vintage preserved');
select is((select amount_minor from public.stock_receipt_costs),0::bigint,'known zero is a cost fact');
select is(pg_temp.stock_call(1,pg_temp.stock_command('receive',1,'{"cost_minor":"0","currency":"USD"}')),(select result from stock_test_results where key='first'),'identical replay returns stored result');
select throws_ok($$select pg_temp.stock_call(1,pg_temp.stock_command('receive',2))$$,'23505','STOCK_OPERATION_CONFLICT','changed payload conflicts');
insert into stock_test_results values('second',pg_temp.stock_call(2,pg_temp.stock_command('receive',2,'{"cost_minor":"123","currency":"EUR"}')));
select is((select count(distinct currency) from public.stock_receipt_costs),2::bigint,'currencies retained separately');
select is((select count(*) from public.stock_cellar where identity_snapshot->>'vintage_kind'='non_vintage'),1::bigint,'NV stays distinct');
select set_config('request.jwt.claims','{"sub":"f1531000-0000-4000-8000-000000000002","role":"authenticated"}',true);
select is((select count(*) from public.stock_receipt_costs),0::bigint,'costless actor cannot read cost');
select throws_ok($$select pg_temp.stock_call(3,pg_temp.stock_command('receive',3,'{"cost_minor":"0","currency":"USD"}'))$$,'42501','STOCK_PERMISSION_DENIED','supplied zero requires both cost permissions');
insert into stock_test_results values('third',pg_temp.stock_call(3,pg_temp.stock_command('receive',3)));
select is((select count(*) from public.stock_cellar where package_volume_ml=1500),1::bigint,'costless 1500ml receipt succeeds');
select throws_ok($$select pg_temp.stock_call(4,pg_temp.stock_command('reverse',1,null,(select (result->>'receipt_id')::uuid from stock_test_results where key='third')))$$,'42501','STOCK_PERMISSION_DENIED','receive-only actor cannot correct');
select set_config('request.jwt.claims','{"sub":"f1531000-0000-4000-8000-000000000003","role":"authenticated"}',true);
select throws_ok($$select pg_temp.stock_call(4,pg_temp.stock_command('replace',1,null,(select (result->>'receipt_id')::uuid from stock_test_results where key='third')))$$,'42501','STOCK_PERMISSION_DENIED','correction-only actor cannot replace');
insert into stock_test_results values('reverse',pg_temp.stock_call(4,pg_temp.stock_command('reverse',1,null,(select (result->>'receipt_id')::uuid from stock_test_results where key='third'))));
select is((select count(*) from public.stock_cellar where package_volume_ml=1500),0::bigint,'reversal removes available quantity');
select throws_ok($$select pg_temp.stock_call(5,pg_temp.stock_command('reverse',1,null,(select (result->>'receipt_id')::uuid from stock_test_results where key='third')))$$,'23505','STOCK_ALREADY_REVERSED','second reversal blocked');
select set_config('request.jwt.claims','{"sub":"f1531000-0000-4000-8000-000000000001","role":"authenticated"}',true);
insert into stock_test_results values('replace',pg_temp.stock_call(5,pg_temp.stock_command('replace',3,null,(select (result->>'receipt_id')::uuid from stock_test_results where key='first'))));
select is((select count(*) from public.stock_receipt_costs c where c.receipt_id=(select (result->>'receipt_id')::uuid from stock_test_results where key='replace')),0::bigint,'replacement does not copy hidden historical cost');
select throws_ok($$select public.pilot_commit_receipt('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000002','f1538000-0000-4000-8000-000000000009',pg_temp.stock_command())$$,'42501','STOCK_PERMISSION_DENIED','same-business wrong venue denied');
select set_config('request.jwt.claims','{"sub":"f1531000-0000-4000-8000-000000000005","role":"authenticated"}',true);
select throws_ok($$select pg_temp.stock_call(6,pg_temp.stock_command())$$,'42501','STOCK_PERMISSION_DENIED','legacy membership grants no stock permission');
reset role;
update public.scope_grants set view_cost=false where id='f1536000-0000-4000-8000-000000000001';
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f1531000-0000-4000-8000-000000000001","role":"authenticated"}',true);
select throws_ok($$select pg_temp.stock_call(1,pg_temp.stock_command('receive',1,'{"cost_minor":"0","currency":"USD"}'))$$,'42501','STOCK_PERMISSION_DENIED','revoked cost permission denies replay');
reset role;
-- Scope for the next three: the fixture's business tenants, inserted by this transaction, so other runs' committed ledger rows never count.
-- Proves only this suite's five successful commands wrote operations; failures and replays wrote none.
select is((select count(*) from public.stock_operations where owner_tenant_id in ('f1534000-0000-4000-8000-000000000001','f1534000-0000-4000-8000-000000000002')),5::bigint,'failures and replays create no successful operation');
-- Proves every movement this suite made conserves each lot.
select ok(not exists(select 1 from public.stock_postings where owner_tenant_id in ('f1534000-0000-4000-8000-000000000001','f1534000-0000-4000-8000-000000000002') group by movement_id,lot_id,unit_kind having sum(quantity_delta::numeric)<>0),'all movements conserve each lot');
-- Proves every balance this suite produced equals the sum of its immutable postings.
select ok(not exists(select 1 from public.stock_balances b where b.owner_tenant_id in ('f1534000-0000-4000-8000-000000000001','f1534000-0000-4000-8000-000000000002') and b.quantity<>(select sum(p.quantity_delta::numeric) from public.stock_postings p where p.lot_id=b.lot_id and p.account_id=b.account_id)),'balances exactly project immutable postings');
select throws_ok($$update public.stock_postings set quantity_delta=quantity_delta+1$$,'23514','STOCK_HISTORY_IMMUTABLE','postings cannot be edited');
select throws_ok($$delete from public.stock_operations$$,'23514','STOCK_HISTORY_IMMUTABLE','successful operation history cannot be deleted');
-- Corruption probes are transaction-local test triggers, never production failpoints.
-- They alter freshly inserted facts before the actual deferred validator sees them.
create function pg_temp.stock_corrupt_insert() returns trigger language plpgsql as $$
begin
 if tg_table_name='stock_operations' then
   if current_setting('stock_test.corruption',true)='result' then
     new.result:=jsonb_set(new.result,'{operation_key}','"f1538000-0000-4000-8000-000000000099"'::jsonb);
   elsif current_setting('stock_test.corruption',true)='payload' then
     new.canonical_payload:=jsonb_set(new.canonical_payload,'{4,source_ref}','"Contradictory source"'::jsonb);
     new.payload_sha256:=pg_catalog.sha256(pg_catalog.convert_to(new.canonical_payload::text,'UTF8'));
   end if;
 elsif tg_table_name='receipts' then
   if current_setting('stock_test.corruption',true)='correction_target' and new.corrects_receipt_id is not null then
     new.corrects_receipt_id:=(select (result->>'receipt_id')::uuid from stock_test_results where key='first');
   end if;
 end if;
 return new;
end $$;
create trigger stock_test_corrupt_operation before insert on public.stock_operations for each row execute function pg_temp.stock_corrupt_insert();
create trigger stock_test_corrupt_receipt before insert on public.receipts for each row execute function pg_temp.stock_corrupt_insert();
select set_config('stock_test.corruption','result',true);
select throws_ok($$select pg_temp.stock_call(6,pg_temp.stock_command())$$,'23514','STOCK_COMMAND_RESULT_BINDING','contradictory result identity rejected');
select set_config('stock_test.corruption','payload',true);
select throws_ok($$select pg_temp.stock_call(6,pg_temp.stock_command())$$,'23514','STOCK_COMMAND_PAYLOAD_BINDING','self-hashed contradictory payload rejected');
select set_config('stock_test.corruption','correction_target',true);
select throws_ok($$select pg_temp.stock_call(6,pg_temp.stock_command('replace',1,null,(select (result->>'receipt_id')::uuid from stock_test_results where key='second')))$$,'23514','STOCK_CORRECTION_PROVENANCE','replacement must name the receipt actually reversed');
select set_config('stock_test.corruption','',true);
drop trigger stock_test_corrupt_operation on public.stock_operations;
drop trigger stock_test_corrupt_receipt on public.receipts;
-- Proves the deferred drift check rejects a zero phantom balance on one of this suite's own lots (not the stack's lowest lot id).
select throws_ok($$
 insert into public.stock_accounts(id,owner_tenant_id,custody_location_id,kind,unit_kind)
 select 'f153a000-0000-4000-8000-000000000001',tenant_id,id,'quarantine','package' from public.custody_locations
 where tenant_id='f1534000-0000-4000-8000-000000000001' and venue_id='f1535000-0000-4000-8000-000000000001';
 insert into public.stock_balances(owner_tenant_id,lot_id,account_id,unit_kind,quantity,posting_version,updated_at)
 select owner_tenant_id,id,'f153a000-0000-4000-8000-000000000001','package',0,1,now() from public.stock_lots where owner_tenant_id='f1534000-0000-4000-8000-000000000001' order by id limit 1;
 set constraints all immediate;
$$,'23514','STOCK_BALANCE_DRIFT','zero phantom balance with no postings rejected at deferred boundary');
select throws_ok($$insert into public.custody_locations(tenant_id,kind,name) values('f1534000-0000-4000-8000-000000000001','venue','Invalid venue-less root')$$,'23514',null,'venue root requires venue');
select throws_ok($$insert into public.custody_locations(tenant_id,venue_id,kind,name) values('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001','personal_cellar','Invalid personal venue')$$,'23514',null,'personal cellar cannot reference venue');
select throws_ok($$insert into public.custody_locations(tenant_id,kind,name) values('f1534000-0000-4000-8000-000000000001','personal_cellar','Invalid personal business')$$,'23514','STOCK_CUSTODY_KIND','personal cellar requires personal tenant');
insert into public.tenants(id,kind,name) values('f1534000-0000-4000-8000-000000000003','personal','Synthetic personal stock context');
insert into public.personal_contexts(id,owner_actor_id) values('f1534000-0000-4000-8000-000000000003','f1532000-0000-4000-8000-000000000001');
select lives_ok($$insert into public.custody_locations(tenant_id,kind,name) values('f1534000-0000-4000-8000-000000000003','personal_cellar','Valid personal root')$$,'personal tenant has venue-less personal root');
select lives_ok($$insert into public.custody_locations(tenant_id,venue_id,parent_location_id,kind,name)
 select tenant_id,venue_id,id,'room','Valid room' from public.custody_locations where kind='venue' and tenant_id='f1534000-0000-4000-8000-000000000001'$$,'room inherits exact parent scope');
select lives_ok('set constraints all immediate','deferred integrity passes complete transaction');
select * from finish();
