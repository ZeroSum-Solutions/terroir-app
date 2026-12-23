-- 0176 write-offs, whole-bottle sales, their undo, comps and the losses read. All fixtures roll back.
-- The runner (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions,pg_catalog;
select no_plan();
\ir fixtures/0154_physical_stock.sql
set constraints all immediate;
set constraints all deferred;
create temporary table loss_results(key text primary key,result jsonb);
grant all on loss_results to authenticated;
create function pg_temp.k(n integer) returns uuid language sql as $$select ('f1768000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid$$;
create function pg_temp.r(p_key text) returns jsonb language sql as $$select result from loss_results where key=p_key$$;
create function pg_temp.bottle(n integer) returns uuid language sql as $$select (pg_temp.r('materialize')->'bottleIds'->>n)::uuid$$;
create function pg_temp.scope(n integer) returns jsonb language sql as $$select jsonb_build_object('version',1,'operationKey',pg_temp.k(n),
 'actorId','f1532000-0000-4000-8000-000000000001','tenantId','f1534000-0000-4000-8000-000000000001','venueId','f1535000-0000-4000-8000-000000000001')$$;
create function pg_temp.command(n integer,b integer,k text,extra jsonb default '{}') returns jsonb language sql as $$select
 pg_temp.scope(n)||jsonb_build_object('bottleId',s.bottle_id,'lotId',s.lot_id,'wineId',s.wine_id,'capturedCapacityMl',s.captured_capacity_ml,
 'expectedVersion',s.state_version,'expectedRemainingMl',s.remaining_ml,'expectedStatus',s.status,'kind',k)||extra
 from public.pilot_stock_bottles s where s.bottle_id=pg_temp.bottle(b)$$;
create function pg_temp.dispose(n integer,c jsonb) returns jsonb language sql as $$select public.pilot_commit_write_off('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),c)$$;
create function pg_temp.serve(n integer,b integer,k text,extra jsonb default '{}') returns jsonb language sql as $$select public.pilot_commit_physical_service('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),pg_temp.command(n,b,k,extra))$$;
create function pg_temp.comp(n integer,p_pour text,p_ml integer,p_reason text,p_note text default null) returns jsonb language sql as $$select
 public.pilot_commit_pour_comp('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),pg_temp.scope(n)||
 jsonb_build_object('bottleId',pg_temp.r(p_pour)->'postState'->'bottleId','pourEventId',pg_temp.r(p_pour)->'eventId','amountMl',p_ml,'kind','comp','reason',p_reason,'note',p_note))$$;
create function pg_temp.undo_extra(p_original integer,p_ml integer,p_status text) returns jsonb language sql as $$select
 jsonb_build_object('reversalOfOperationKey',pg_temp.k(p_original),'restoreMl',p_ml,'restoreStatus',p_status,'confirmsSameBottlePresent',true)$$;
create function pg_temp.pos(n integer,c jsonb) returns jsonb language sql as $$select public.pilot_commit_pos('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(n),c)$$;
create function pg_temp.sale(p_id text) returns jsonb language sql as $$select jsonb_build_object('version',1,'kind','observe','sourceSystem','synthetic_toast','sourceEventId',p_id,
 'sourceRevision','1','packageId','f1537300-0000-4000-8000-000000000001','quantityMl',375,'financialStatus','sale','occurredAt','2026-10-11T00:00:00Z','sourceRef','Synthetic sale','provenance','synthetic')$$;
create function pg_temp.losses(p_limit integer default 200) returns jsonb language sql as $$select public.pilot_read_losses('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',
 now()-interval '1 hour',now()+interval '1 day',p_limit)$$;
create function pg_temp.balance(p_kind text) returns bigint language sql security definer as $$select coalesce(sum(b.quantity),0)::bigint from public.stock_balances b
 join public.stock_accounts a on a.id=b.account_id where b.owner_tenant_id='f1534000-0000-4000-8000-000000000001' and a.kind=p_kind$$;
create function pg_temp.balances() returns text language sql as $$select concat_ws(' ',pg_temp.balance('available_sealed'),pg_temp.balance('opened_packages'),
 pg_temp.balance('opened_volume'),pg_temp.balance('waste'),pg_temp.balance('consumption'))$$;

select ok(not has_function_privilege('anon','public.pilot_commit_write_off(uuid,uuid,uuid,jsonb)','EXECUTE')
 and not has_function_privilege('service_role','public.pilot_commit_write_off(uuid,uuid,uuid,jsonb)','EXECUTE')
 and has_function_privilege('authenticated','public.pilot_commit_write_off(uuid,uuid,uuid,jsonb)','EXECUTE'),'only a signed-in person can execute a write-off');
select ok(not has_function_privilege('anon','public.pilot_commit_pour_comp(uuid,uuid,uuid,jsonb)','EXECUTE')
 and not has_function_privilege('service_role','public.pilot_commit_pour_comp(uuid,uuid,uuid,jsonb)','EXECUTE'),'only a signed-in person can execute a comp');
select ok(not has_function_privilege('anon','public.pilot_read_losses(uuid,uuid,timestamptz,timestamptz,integer)','EXECUTE'),'anonymous losses read denied');
select ok(not has_table_privilege('authenticated','public.pilot_pour_comps','INSERT,UPDATE,DELETE') and not has_table_privilege('anon','public.pilot_pour_comps','SELECT'),
 'comp rows are written by the command only');
select ok(not has_function_privilege('authenticated','stock_internal.check_operation(uuid)','EXECUTE')
 and not has_function_privilege('authenticated','stock_internal.check_operation_before_write_offs(uuid)','EXECUTE'),'integrity internals stay private');

set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f1531000-0000-4000-8000-000000000001","role":"authenticated"}',true);
insert into loss_results values('receive',public.pilot_commit_receipt('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(1),
 '{"version":1,"kind":"receive","source_ref":"Synthetic write-off fixture","approval_id":"f1537400-0000-4000-8000-000000000001","package_id":"f1537300-0000-4000-8000-000000000001","package_count":"8","cost":null}'));
insert into loss_results values('materialize',public.pilot_materialize_bottles('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.k(2),
 jsonb_build_object('version',1,'lotId',(select lot_id from public.stock_cellar where receipt_id=(pg_temp.r('receive')->>'receipt_id')::uuid))));
select is(pg_temp.balances(),'8 0 0 0 0','eight sealed bottles to start');

-- Sealed write-off, replay, conflicts and stale state.
insert into loss_results values('broken-command',pg_temp.command(10,0,'write_off','{"reason":"broken","note":null}'));
insert into loss_results values('broken',pg_temp.dispose(10,pg_temp.r('broken-command')));
select is(pg_temp.r('broken')->'postState'->>'status','closed','a written-off sealed bottle ends closed');
select is(pg_temp.r('broken')->'postState'->>'remainingMl','0','a written-off bottle ends empty');
select is(pg_temp.r('broken')->'postState'->>'stateVersion','1','one write-off is one state change');
select is(pg_temp.balances(),'7 1 0 375 0','a sealed write-off moves one package and all its wine to waste');
select is((select event_kind from public.physical_stock_events where id=(pg_temp.r('broken')->>'eventId')::uuid),'write_off','the history event says write-off');
select is((pg_temp.r('broken')->>'canonicalPayload')::jsonb->>'reason','broken','the receipt repeats the reason');
select ok((pg_temp.dispose(10,pg_temp.r('broken-command'))->>'replayed')::boolean,'a retried write-off returns its first receipt');
select is(pg_temp.balances(),'7 1 0 375 0','a retried write-off moves nothing');
select throws_ok($$select pg_temp.dispose(10,pg_temp.r('broken-command')||'{"reason":"corked"}'::jsonb)$$,'23505','PHYSICAL_OPERATION_CONFLICT','the same key with another reason is refused');
select throws_ok($$select pg_temp.dispose(11,pg_temp.r('broken-command')||jsonb_build_object('operationKey',pg_temp.k(11)))$$,'PT409','PHYSICAL_STALE_STATE','a stale version is a final conflict');
select throws_ok($$select pg_temp.dispose(11,pg_temp.command(11,0,'write_off','{"reason":"broken","note":null}'))$$,'22023','WRITE_OFF_UNAVAILABLE','a closed bottle cannot be written off again');

-- Undo needs the same bottle in hand and the exact earlier state.
select throws_ok($$select pg_temp.dispose(12,pg_temp.command(12,0,'undo',pg_temp.undo_extra(10,375,'sealed')||'{"confirmsSameBottlePresent":false}'))$$,'22023','PHYSICAL_COMMAND_INVALID','undo without the same-bottle confirmation is refused');
select throws_ok($$select pg_temp.dispose(12,pg_temp.command(12,0,'undo',pg_temp.undo_extra(10,374,'sealed')))$$,'22023','PHYSICAL_REVERSAL_INVALID','undo cannot restore another amount');
select throws_ok($$select pg_temp.dispose(12,pg_temp.command(12,0,'undo',pg_temp.undo_extra(10,375,'open')))$$,'22023','PHYSICAL_REVERSAL_INVALID','undo cannot restore another status');
select throws_ok($$select pg_temp.dispose(12,pg_temp.command(12,0,'undo',pg_temp.undo_extra(99,375,'sealed')))$$,'22023','PHYSICAL_REVERSAL_INVALID','undo of an unknown write-off is refused');
select throws_ok($$select pg_temp.serve(12,0,'undo',jsonb_build_object('reversalOfOperationKey',pg_temp.k(10),'restoreMl',375,'confirmsSameBottlePresent',true))$$,'22023','PHYSICAL_BOTTLE_NOT_OPEN','the glass undo cannot reverse a write-off');
insert into loss_results values('undo-command',pg_temp.command(12,0,'undo',pg_temp.undo_extra(10,375,'sealed')));
insert into loss_results values('undo',pg_temp.dispose(12,pg_temp.r('undo-command')));
select is(pg_temp.r('undo')->'postState'->>'status','sealed','undo restores the sealed bottle');
select is(pg_temp.balances(),'8 0 0 0 0','undo returns every package and every ml');
select ok((pg_temp.dispose(12,pg_temp.r('undo-command'))->>'replayed')::boolean,'a retried undo returns its first receipt');
select is(jsonb_array_length(pg_temp.losses()->'entries'),0,'an undone write-off is not a loss');
select throws_ok($$select pg_temp.dispose(13,pg_temp.command(13,0,'undo',pg_temp.undo_extra(10,375,'sealed')))$$,'22023','PHYSICAL_REVERSAL_INVALID','a write-off is undone once');

-- Reason and note rules.
select throws_ok($$select pg_temp.dispose(14,pg_temp.command(14,0,'write_off','{"reason":"other","note":null}'))$$,'22023','PHYSICAL_COMMAND_INVALID','other needs a note');
select throws_ok($$select pg_temp.dispose(14,pg_temp.command(14,0,'write_off','{"reason":"other","note":"  "}'))$$,'22023','PHYSICAL_COMMAND_INVALID','a blank note is not a note');
select throws_ok($$select pg_temp.dispose(14,pg_temp.command(14,0,'write_off','{"reason":"stolen","note":null}'))$$,'22023','PHYSICAL_COMMAND_INVALID','an unknown reason is refused');
select throws_ok($$select pg_temp.dispose(14,pg_temp.command(14,0,'write_off','{"reason":"broken"}'))$$,'22023','PHYSICAL_COMMAND_INVALID','a missing key is refused');
select throws_ok($$select pg_temp.dispose(14,pg_temp.command(14,0,'write_off','{"reason":"broken","note":null,"amountMl":1}'))$$,'22023','PHYSICAL_COMMAND_INVALID','an extra key is refused');
select throws_ok($$select pg_temp.dispose(14,pg_temp.command(14,0,'write_off','{"reason":"broken","note":null,"expectedRemainingMl":99999999999}'))$$,'22023','PHYSICAL_COMMAND_INVALID','an oversized number is refused in plain form');
insert into loss_results values('other',pg_temp.dispose(14,pg_temp.command(14,0,'write_off','{"reason":"other","note":"Synthetic label damage"}')));

-- Open bottle: pour, comp, write off the rest, undo.
insert into loss_results values('open',pg_temp.serve(20,1,'open','{"preservationMethod":"none"}'));
insert into loss_results values('pour',pg_temp.serve(21,1,'pour','{"amountMl":125}'));
insert into loss_results values('before-comp',to_jsonb(pg_temp.balances()));
insert into loss_results values('comp',pg_temp.comp(22,'pour',125,'guest'));
select is(pg_temp.r('comp')->>'stockEffect','none','a comp says it moves no stock');
select is(to_jsonb(pg_temp.balances()),pg_temp.r('before-comp'),'a comp moves no stock');
select is((select count(*) from public.pilot_pour_comps where pour_event_id=(pg_temp.r('pour')->>'eventId')::uuid),1::bigint,'the comp points at its pour');
select ok((pg_temp.comp(22,'pour',125,'guest')->>'replayed')::boolean,'a retried comp returns its first receipt');
select throws_ok($$select pg_temp.comp(23,'pour',125,'staff')$$,'22023','POUR_COMP_EXISTS','a pour is comped once');
select throws_ok($$select pg_temp.comp(23,'open',0,'guest')$$,'22023','POUR_COMP_UNAVAILABLE','only a pour can be comped');
select throws_ok($$select pg_temp.comp(23,'pour',124,'guest')$$,'22023','POUR_COMP_UNAVAILABLE','a comp must name the poured amount');
select throws_ok($$select pg_temp.comp(23,'pour',125,'other')$$,'22023','PHYSICAL_COMMAND_INVALID','an other comp needs a note');
select throws_ok($$select pg_temp.dispose(24,pg_temp.command(24,1,'sell_bottle'))$$,'22023','WRITE_OFF_UNAVAILABLE','an open bottle is not a whole-bottle sale');
insert into loss_results values('corked',pg_temp.dispose(24,pg_temp.command(24,1,'write_off','{"reason":"corked","note":null}')));
select is(pg_temp.balances(),'6 2 0 625 125','the rest of an open bottle goes to waste');
insert into loss_results values('mid',pg_temp.losses());
select is(pg_temp.r('mid')->'totals','[{"kind":"comp","reason":"guest","entries":1,"wholeBottles":0,"amountMl":125},{"kind":"write_off","reason":"corked","entries":1,"wholeBottles":0,"amountMl":250},{"kind":"write_off","reason":"other","entries":1,"wholeBottles":1,"amountMl":375}]'::jsonb,'losses total by reason in bottles and ml');
insert into loss_results values('corked-undo',pg_temp.dispose(25,pg_temp.command(25,1,'undo',pg_temp.undo_extra(24,250,'open'))));
select is(pg_temp.r('corked-undo')->'postState'->>'status','open','undo restores an open bottle as open');
select is(pg_temp.balances(),'6 2 250 375 125','undo returns the rest to the open bottle');
insert into loss_results values('pour-undo',pg_temp.serve(26,1,'undo',jsonb_build_object('reversalOfOperationKey',pg_temp.k(21),'restoreMl',125,'confirmsSameBottlePresent',true)));
select ok(not exists(select 1 from jsonb_array_elements(pg_temp.losses()->'totals') t where t->>'kind'='comp'),'the comp of an undone pour is ignored');
select throws_ok($$select pg_temp.comp(27,'pour',125,'guest')$$,'22023','POUR_COMP_UNDONE','an undone pour cannot be comped');

-- Whole-bottle sale: one step, one pour, open to POS matching unless it was comped.
insert into loss_results values('sale-command',pg_temp.command(30,2,'sell_bottle'));
insert into loss_results values('before-sale',jsonb_build_object('sealed',pg_temp.balance('available_sealed'),'waste',pg_temp.balance('waste'),'consumption',pg_temp.balance('consumption')));
insert into loss_results values('sale',pg_temp.dispose(30,pg_temp.r('sale-command')));
select is((select event_kind from public.physical_stock_events where id=(pg_temp.r('sale')->>'eventId')::uuid),'pour','a whole-bottle sale is one full pour');
select is(jsonb_build_object('sealed',pg_temp.balance('available_sealed')+1,'waste',pg_temp.balance('waste'),'consumption',pg_temp.balance('consumption')-375),pg_temp.r('before-sale'),'a whole-bottle sale consumes one package and all its wine');
select ok((pg_temp.dispose(30,pg_temp.r('sale-command'))->>'replayed')::boolean,'a retried sale returns its first receipt');
insert into loss_results values('pos',pg_temp.pos(31,pg_temp.sale('bottle-sale-1')));
insert into loss_results values('pos-link',pg_temp.pos(32,jsonb_build_object('version',1,'kind','link','observationId',pg_temp.r('pos')->'observationId','physicalEventId',pg_temp.r('sale')->'eventId')));
select is(pg_temp.r('pos-link')->>'stockEffect','none','a POS sale matches the whole-bottle sale');
select throws_ok($$select pg_temp.comp(33,'sale',375,'guest')$$,'22023','POUR_COMP_LINKED','a pour matched to a sale cannot be comped');
insert into loss_results values('sale-two',pg_temp.dispose(40,pg_temp.command(40,3,'sell_bottle')));
insert into loss_results values('comp-two',pg_temp.comp(41,'sale-two',375,'other','Synthetic house gift'));
insert into loss_results values('pos-two',pg_temp.pos(42,pg_temp.sale('bottle-sale-2')));
select throws_ok($$select pg_temp.pos(43,jsonb_build_object('version',1,'kind','link','observationId',pg_temp.r('pos-two')->'observationId','physicalEventId',pg_temp.r('sale-two')->'eventId'))$$,'22023','POS_MATCH_UNAVAILABLE','a comped pour cannot be matched to a sale');
select is((select t->>'wholeBottles' from jsonb_array_elements(pg_temp.losses()->'totals') t where t->>'kind'='comp'),'1','a comped whole bottle counts as a bottle');
insert into loss_results values('sale-two-undo',pg_temp.dispose(44,pg_temp.command(44,3,'undo',pg_temp.undo_extra(40,375,'sealed'))));
select is(pg_temp.r('sale-two-undo')->'postState'->>'status','sealed','undo of a sale restores the sealed bottle');
select ok(not exists(select 1 from jsonb_array_elements(pg_temp.losses()->'totals') t where t->>'kind'='comp'),'the comp of an undone sale is ignored');
-- A restored bottle is an ordinary sealed bottle again.
insert into loss_results values('reopened',pg_temp.serve(45,3,'open','{"preservationMethod":"none"}'));
select is(pg_temp.r('reopened')->'postState'->>'status','open','a restored bottle can be opened');
insert into loss_results values('waste',pg_temp.serve(46,3,'waste','{"amountMl":30,"reason":"Synthetic drip"}'));
insert into loss_results values('last-pour',pg_temp.serve(47,3,'pour','{"amountMl":345}'));
select throws_ok($$select pg_temp.dispose(48,pg_temp.command(48,3,'write_off','{"reason":"spilled","note":null}'))$$,'22023','WRITE_OFF_UNAVAILABLE','an empty bottle has nothing to write off');
insert into loss_results values('tasting',pg_temp.comp(48,'last-pour',345,'tasting'));

-- Losses read.
insert into loss_results values('losses',pg_temp.losses());
select is(pg_temp.r('losses')->'totals','[{"kind":"comp","reason":"tasting","entries":1,"wholeBottles":0,"amountMl":345},{"kind":"waste","reason":null,"entries":1,"wholeBottles":0,"amountMl":30},{"kind":"write_off","reason":"other","entries":1,"wholeBottles":1,"amountMl":375}]'::jsonb,'losses hold write-offs, waste and comps');
select is((select e->>'note' from jsonb_array_elements(pg_temp.r('losses')->'entries') e where e->>'kind'='write_off'),'Synthetic label damage','a write-off note is readable');
select is((select e->>'note' from jsonb_array_elements(pg_temp.r('losses')->'entries') e where e->>'kind'='waste'),'Synthetic drip','the words of an open-bottle waste are its note');
select is((select e->'identity'->>'wine_name' from jsonb_array_elements(pg_temp.r('losses')->'entries') e where e->>'kind'='write_off'),'Synthetic wine','each loss names its wine');
select is(jsonb_array_length(pg_temp.losses(1)->'entries'),1,'the entry list obeys its limit');
select is(pg_temp.losses(1)->>'entryCount','3','the count and totals cover the whole period');
select is(pg_temp.losses(1)->'totals',pg_temp.r('losses')->'totals','a short list keeps full totals');
select is(public.pilot_read_losses('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',now()-interval '2 days',now()-interval '1 day')->>'entryCount','0','another period is empty');
select throws_ok($$select public.pilot_read_losses('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',now(),now())$$,'22023','LOSSES_RANGE_INVALID','an empty period is refused');
select throws_ok($$select public.pilot_read_losses('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',now()-interval '500 days',now())$$,'22023','LOSSES_RANGE_INVALID','a period past 400 days is refused');
select is((select string_agg(event_kind,' ' order by recorded_at,id) from public.pilot_read_bottle_history('f1532000-0000-4000-8000-000000000001','f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',pg_temp.bottle(0))),
 'write_off undo write_off','the bottle history reads write-offs and their undo');

-- Wrong venue and missing capability.
select throws_ok($$select public.pilot_commit_write_off('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000002',pg_temp.k(60),pg_temp.command(60,4,'write_off','{"reason":"broken","note":null,"venueId":"f1535000-0000-4000-8000-000000000002"}'))$$,'42501','PHYSICAL_PERMISSION_DENIED','another venue is denied');
select throws_ok($$select pg_temp.dispose(60,pg_temp.command(60,4,'write_off','{"reason":"broken","note":null,"venueId":"f1535000-0000-4000-8000-000000000002"}'))$$,'22023','PHYSICAL_COMMAND_INVALID','a command for another venue is refused');
select throws_ok($$select public.pilot_read_losses('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000002',now()-interval '1 day',now())$$,'42501','LOSSES_DENIED','losses of another venue are denied');
insert into loss_results values('spare-command',pg_temp.command(61,4,'write_off','{"reason":"broken","note":null}'));
select set_config('request.jwt.claims','{"sub":"f1531000-0000-4000-8000-000000000004","role":"authenticated"}',true);
select throws_ok($$select pg_temp.dispose(61,pg_temp.r('spare-command'))$$,'42501','PHYSICAL_PERMISSION_DENIED','a person without service access cannot write off');
select throws_ok($$select pg_temp.dispose(10,pg_temp.r('broken-command'))$$,'42501','PHYSICAL_PERMISSION_DENIED','a replay still needs current access');
select throws_ok($$select pg_temp.comp(61,'last-pour',345,'guest')$$,'42501','PHYSICAL_PERMISSION_DENIED','a person without service access cannot comp');
select is(pg_temp.losses()->>'entryCount','3','a person who can see the cellar can read its losses');
select set_config('request.jwt.claims','{"sub":"f1531000-0000-4000-8000-000000000005","role":"authenticated"}',true);
select throws_ok($$select pg_temp.losses()$$,'42501','LOSSES_DENIED','a person without access cannot read losses');
select is((select count(*) from public.pilot_pour_comps),0::bigint,'a person without access sees no comps');
select set_config('request.jwt.claims','{"sub":"f1531000-0000-4000-8000-000000000001","role":"authenticated"}',true);

-- Integrity: a row that disagrees with its command cannot commit.
reset role;
create function pg_temp.corrupt() returns trigger language plpgsql as $$declare mode text:=current_setting('loss_test.corruption',true);begin
 if tg_table_name='stock_operations' and mode='result' then new.result:=new.result-'postState';
 elsif tg_table_name='stock_movements' and mode='reason' then new.reason_code:='spoiled';
 elsif tg_table_name='pilot_pour_comps' and mode='comp' then new.reason_code:='staff';
 elsif tg_table_name='stock_postings' and mode='posting' then
 if new.posting_ordinal in (3,4) then new.quantity_delta:=sign(new.quantity_delta)*100;end if;
 end if;return new;end $$;
create trigger a_loss_corrupt before insert on public.stock_operations for each row execute function pg_temp.corrupt();
create trigger a_loss_corrupt before insert on public.stock_movements for each row execute function pg_temp.corrupt();
create trigger a_loss_corrupt before insert on public.stock_postings for each row execute function pg_temp.corrupt();
create trigger a_loss_corrupt before insert on public.pilot_pour_comps for each row execute function pg_temp.corrupt();
select set_config('loss_test.corruption','result',true);
select throws_ok($$select pg_temp.dispose(61,pg_temp.r('spare-command'))$$,'23514','PHYSICAL_RESULT_BINDING','a receipt without its state cannot commit');
select set_config('loss_test.corruption','reason',true);
select throws_ok($$select pg_temp.dispose(61,pg_temp.r('spare-command'))$$,'23514','PHYSICAL_COMMAND_EFFECT_BINDING','a movement cannot carry another reason');
select set_config('loss_test.corruption','posting',true);
select throws_ok($$select pg_temp.dispose(61,pg_temp.r('spare-command'))$$,'23514','PHYSICAL_EFFECT_BINDING','a balanced posting of the wrong amount cannot commit');
select set_config('loss_test.corruption','',true);
insert into loss_results values('late-open',pg_temp.serve(70,5,'open','{"preservationMethod":"none"}'));
insert into loss_results values('late-pour',pg_temp.serve(71,5,'pour','{"amountMl":50}'));
select set_config('loss_test.corruption','comp',true);
select throws_ok($$select pg_temp.comp(72,'late-pour',50,'guest')$$,'23514','POUR_COMP_BINDING','a comp row cannot carry another reason');
select set_config('loss_test.corruption','',true);
drop trigger a_loss_corrupt on public.stock_operations;
drop trigger a_loss_corrupt on public.stock_movements;
drop trigger a_loss_corrupt on public.stock_postings;
drop trigger a_loss_corrupt on public.pilot_pour_comps;
select throws_ok($$insert into public.pilot_pour_comps(id,owner_tenant_id,venue_id,operation_id,pour_event_id,reason_code,note,recorded_at)
 select gen_random_uuid(),e.owner_tenant_id,e.venue_id,e.operation_id,e.id,'guest',null,e.recorded_at from public.physical_stock_events e where e.id=(pg_temp.r('late-pour')->>'eventId')::uuid;set constraints all immediate$$,
 '23514','PHYSICAL_UNEXPECTED_EFFECT','a comp cannot ride on another operation');
select throws_ok($$update public.pilot_pour_comps set reason_code='staff'$$,'23514','STOCK_HISTORY_IMMUTABLE','a comp row cannot change');
select throws_ok($$delete from public.pilot_pour_comps$$,'23514','STOCK_HISTORY_IMMUTABLE','a comp row cannot be deleted');

-- Every reason commits, not only the ones the cases above needed.
insert into loss_results values('spoiled',pg_temp.dispose(80,pg_temp.command(80,6,'write_off','{"reason":"spoiled","note":null}')));
select is(pg_temp.r('spoiled')->'postState'->>'status','closed','spoiled is a reason');
insert into loss_results values('spilled',pg_temp.dispose(81,pg_temp.command(81,5,'write_off','{"reason":"spilled","note":"Synthetic tray"}')));
select is(pg_temp.r('spilled')->'postState'->>'remainingMl','0','spilled is a reason, and any reason may carry a note');
insert into loss_results values('staff',pg_temp.comp(82,'late-pour',50,'staff'));
select is((select reason_code from public.pilot_pour_comps where pour_event_id=(pg_temp.r('late-pour')->>'eventId')::uuid),'staff','staff is a comp reason');

-- A person with service access in two venues still cannot reach one venue's bottles through the other.
insert into public.scope_grants(id,actor_id,tenant_id,tenant_kind,scope_kind,venue_id,role_label,can_service,granted_by_actor_id)
 select 'f1768000-0000-4000-8000-0000000000f2',actor_id,tenant_id,tenant_kind,scope_kind,'f1535000-0000-4000-8000-000000000002',role_label,true,granted_by_actor_id
 from public.scope_grants where id='f1536000-0000-4000-8000-000000000001';
create function pg_temp.elsewhere(n integer,c jsonb) returns jsonb language sql as $$select public.pilot_commit_write_off('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000002',pg_temp.k(n),
 c||'{"venueId":"f1535000-0000-4000-8000-000000000002"}'::jsonb)$$;
select is(stock_internal.lock_physical_scope('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000002','service') is null,false,'the person has service access in the second venue');
select throws_ok($$select pg_temp.elsewhere(90,pg_temp.command(90,7,'write_off','{"reason":"broken","note":null}'))$$,'22023','PHYSICAL_IDENTITY_MISMATCH','a bottle of another venue cannot be written off');
select throws_ok($$select pg_temp.elsewhere(91,pg_temp.command(91,6,'undo',pg_temp.undo_extra(80,375,'sealed')))$$,'22023','PHYSICAL_IDENTITY_MISMATCH','a write-off of another venue cannot be undone');
insert into loss_results values('other-venue-pour',pg_temp.dispose(92,pg_temp.command(92,7,'sell_bottle')));
select throws_ok($$select public.pilot_commit_pour_comp('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000002',pg_temp.k(93),pg_temp.scope(93)||
 jsonb_build_object('venueId','f1535000-0000-4000-8000-000000000002','bottleId',pg_temp.bottle(7),'pourEventId',pg_temp.r('other-venue-pour')->'eventId','amountMl',375,'kind','comp','reason','guest','note',null))$$,
 '22023','POUR_COMP_UNAVAILABLE','a pour of another venue cannot be comped');

-- The down migration refuses while rows exist. This is the guard of supabase/migrations/down/0176_service_write_offs.down.sql, word for word
-- (src/test/contracts/service-write-offs-migration.test.ts compares them). db:test:rollback runs the whole file on a database without rows.
select throws_ok($down$
do $$begin
 if exists(select 1 from public.pilot_pour_comps)
 or exists(select 1 from public.stock_operations where kind in ('bottle_disposal','pour_comp'))
 or exists(select 1 from public.stock_movements where kind='write_off')
 or exists(select 1 from public.physical_stock_events where event_kind='write_off') then
 raise exception using errcode='55000',message='WRITE_OFFS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;
$down$,'55000','WRITE_OFFS_DOWN_REQUIRES_NO_ROWS','the down migration never strands or deletes loss history');

-- Every posting of this suite's tenant balances, and every balance equals its postings.
select ok(not exists(select 1 from public.stock_postings where owner_tenant_id='f1534000-0000-4000-8000-000000000001' group by movement_id,lot_id,unit_kind having sum(quantity_delta::numeric)<>0),'every movement conserves packages and ml');
select ok(not exists(select 1 from public.stock_balances b where b.owner_tenant_id='f1534000-0000-4000-8000-000000000001' and b.quantity<>(select sum(p.quantity_delta::numeric) from public.stock_postings p where p.lot_id=b.lot_id and p.account_id=b.account_id)),'every balance equals its postings');
select lives_ok('set constraints all immediate','the complete commands pass deferred integrity');
select * from finish();
