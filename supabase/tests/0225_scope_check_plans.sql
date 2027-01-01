-- 0225: the access checks keep their plan. The new functions answer what the old ones did: the same question word for word, and the same
-- answer for each of 1,920 cases in a made-up world of ten accounts, three businesses and four personal collections.
-- The runner (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();
create function pg_temp.key(kind text,n integer) returns uuid language sql immutable as $$ select ('f225'||kind||'-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid $$;
create function pg_temp.asks(claim text,claims text) returns void language sql as $$ select set_config('request.jwt.claim.sub',claim,true),set_config('request.jwt.claims',claims,true) $$;
create function pg_temp.as_account(n integer) returns void language sql as $$ select pg_temp.asks('',jsonb_build_object('sub',pg_temp.key('1000',n),'role','authenticated')::text) $$;

-- The functions themselves.
create temporary view s_checks as select p.oid,p.procost,p.oid::regprocedure::text name,l.lanname,p.prosrc,p.proowner::regrole::text owner,p.proacl::text acl,p.provolatile,p.prosecdef,p.proconfig,p.proparallel,p.proleakproof,
 regexp_replace(regexp_replace(p.prosrc,'^\s*begin return \((.*)\);end\s*$','\1'),'\s+',' ','g') question
 from pg_proc p join pg_language l on l.oid=p.prolang where p.oid in ('public.pilot_stock_scope_visible(uuid,uuid)'::regprocedure,'scope_internal.current_actor_id()'::regprocedure,
 'scope_internal.scope_visible(uuid,uuid)'::regprocedure,'scope_internal.scope_capability(uuid,uuid,text)'::regprocedure);
select is((select string_agg(distinct concat_ws(' ',lanname,provolatile,prosecdef,proparallel,proleakproof,procost),',') from s_checks),'plpgsql s t u f 100','four functions that keep their plan, and that the planner treats as before');
select is((select string_agg(distinct (proconfig[1:1])::text||' '||cardinality(proconfig),',' order by (proconfig[1:1])::text||' '||cardinality(proconfig)) from s_checks),'{"search_path=\"\""} 1,{"search_path=\"\""} 2','each has no search path');
select is((select string_agg(name,', ' order by name) from s_checks where 'plan_cache_mode=force_generic_plan'=any(proconfig)),'pilot_stock_scope_visible(uuid,uuid), scope_internal.scope_capability(uuid,uuid,text), scope_internal.scope_visible(uuid,uuid)',
 'and those with arguments keep one plan, also inside pilot_stock_summary, which asks for a new one each time');
select is((select string_agg(name||' '||owner||' '||acl,E'\n' order by name) from s_checks),'pilot_stock_scope_visible(uuid,uuid) postgres {postgres=X/postgres,authenticated=X/postgres}
scope_internal.current_actor_id() scope_authorizer {scope_authorizer=X/scope_authorizer,authenticated=X/scope_authorizer}
scope_internal.scope_capability(uuid,uuid,text) scope_authorizer {scope_authorizer=X/scope_authorizer,authenticated=X/scope_authorizer}
scope_internal.scope_visible(uuid,uuid) scope_authorizer {scope_authorizer=X/scope_authorizer,authenticated=X/scope_authorizer}','the owners and the grants are the old ones');
select is((select string_agg(name||' '||md5(btrim(question)),E'\n' order by name) from s_checks),'pilot_stock_scope_visible(uuid,uuid) b3c7b31d5b4aee8c8f7a616f67e9c242
scope_internal.current_actor_id() b3b01368a6946b202e90bbaea07602a0
scope_internal.scope_capability(uuid,uuid,text) 7ecb9cfc60e5b93361f909abf940e791
scope_internal.scope_visible(uuid,uuid) 10006096bf284e3efa0bc50861b2e315','and each question is the old one, word for word');
select is((select count(*)::integer from pg_auth_members where roleid='scope_authorizer'::regrole),1,'the borrowed role is given back');

-- The old functions, made of the same questions, that ask each other and not the new ones.
do $$declare c record;q text;begin
 for c in select * from s_checks order by name loop
  q:=replace(replace(replace(regexp_replace(c.prosrc,'^\s*begin return \((.*)\);end\s*$','\1'),'scope_internal.current_actor_id','pg_temp.old_actor'),'scope_internal.scope_visible','pg_temp.old_visible'),'scope_internal.scope_capability','pg_temp.old_capability');
  if c.name like '%current_actor_id%' then execute format('create function pg_temp.old_actor() returns uuid language sql stable security definer set search_path='''' as %L',q);end if;end loop;
 for c in select * from s_checks where name not like '%current_actor_id%' order by name desc loop
  q:=replace(replace(replace(regexp_replace(c.prosrc,'^\s*begin return \((.*)\);end\s*$','\1'),'scope_internal.current_actor_id','pg_temp.old_actor'),'scope_internal.scope_visible','pg_temp.old_visible'),'scope_internal.scope_capability','pg_temp.old_capability');
  execute format('create function pg_temp.%s returns boolean language sql stable security definer set search_path='''' as %L',case when c.name like '%scope_capability%' then 'old_capability(p_tenant_id uuid,p_venue_id uuid,p_capability text)'
   when c.name like 'pilot%' then 'old_stock(p_tenant_id uuid,p_venue_id uuid)' else 'old_visible(p_tenant_id uuid,p_venue_id uuid)' end,q);end loop;
end $$;

-- Ten accounts: 9 is turned off, and 10 has no actor. Three businesses with three venues each: the third business and each third venue are
-- archived. Four collections: accounts 1, 2, 1 again and 9 own them, and the second is archived.
insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
 select pg_temp.key('1000',n),'authenticated','authenticated','scope-'||n||'@example.test','{}','{}',now(),now() from generate_series(1,10) n;
delete from public.actors where auth_user_id in (select pg_temp.key('1000',n) from generate_series(1,10) n);
insert into public.actors(id,auth_user_id,disabled_at) select pg_temp.key('2000',n),pg_temp.key('1000',n),case n when 9 then now() end from generate_series(1,9) n;
insert into public.operating_groups(id,name) values(pg_temp.key('3000',1),'Synthetic group');
insert into public.tenants(id,kind,name,archived_at) select pg_temp.key('4000',n),case when n<=3 then 'business' else 'personal' end,'Synthetic tenant '||n,case when n in (3,5) then now() end from generate_series(1,7) n;
insert into public.businesses(id,group_id) select pg_temp.key('4000',n),pg_temp.key('3000',1) from generate_series(1,3) n;
insert into public.personal_contexts(id,owner_actor_id) values(pg_temp.key('4000',4),pg_temp.key('2000',1)),(pg_temp.key('4000',5),pg_temp.key('2000',2)),(pg_temp.key('4000',6),pg_temp.key('2000',1)),(pg_temp.key('4000',7),pg_temp.key('2000',9));
insert into public.venues(id,business_id,name,archived_at) select pg_temp.key('5000',b*10+v),pg_temp.key('4000',b),'Synthetic venue '||v,case v when 3 then now() end from generate_series(1,3) b,generate_series(1,3) v;
-- Each account has another mix in each business: all of it, one venue, two, or nothing, with and without the catalog and its costs, and some
-- of it taken back.
insert into public.scope_grants(actor_id,tenant_id,tenant_kind,scope_kind,venue_id,role_label,can_view_catalog,view_cost,granted_by_actor_id,revoked_at,revoked_by_actor_id)
 select pg_temp.key('2000',a),pg_temp.key('4000',b),'business',case v when 0 then 'business_all' else 'venue' end,case when v>0 then pg_temp.key('5000',b*10+v) end,'staff',
  (a+b+v)%3<>0,(a+v)%2=0,pg_temp.key('2000',1),case when (a+2*b+v)%5=0 then now() end,case when (a+2*b+v)%5=0 then pg_temp.key('2000',1) end
 from generate_series(1,9) a,generate_series(1,3) b,generate_series(0,3) v where (a*7+b*5+v*3)%4<2;
insert into public.scope_grants(actor_id,tenant_id,tenant_kind,scope_kind,role_label,granted_by_actor_id,revoked_at,revoked_by_actor_id)
 select pg_temp.key('2000',a),pg_temp.key('4000',t),'personal','personal','owner',pg_temp.key('2000',a),case t when 6 then now() end,case t when 6 then pg_temp.key('2000',a) end from (values(1,4),(2,5),(1,6),(9,7)) o(a,t);

-- Every account asks about every tenant (8 is missing) with every venue (none, all nine and one that is missing), for each capability.
create temporary table s_answers(account integer,tenant integer,venue integer,ask text,new boolean,old boolean);
do $$begin for n in 1..10 loop
 perform pg_temp.as_account(n);
 insert into s_answers select n,t,v,'visible',scope_internal.scope_visible(pg_temp.key('4000',t),pg_temp.key('5000',v)),pg_temp.old_visible(pg_temp.key('4000',t),pg_temp.key('5000',v))
  from unnest(array[1,2,3,4,5,6,7,8]) t,unnest(array[null,11,12,13,21,31,99]) v
 union all select n,t,v,'stock',public.pilot_stock_scope_visible(pg_temp.key('4000',t),pg_temp.key('5000',v)),pg_temp.old_stock(pg_temp.key('4000',t),pg_temp.key('5000',v))
  from unnest(array[1,2,3,4,5,6,7,8]) t,unnest(array[null,11,12,13,21,31,99]) v
 union all select n,t,v,coalesce(c,'none'),scope_internal.scope_capability(pg_temp.key('4000',t),pg_temp.key('5000',v),c),pg_temp.old_capability(pg_temp.key('4000',t),pg_temp.key('5000',v),c)
  from unnest(array[1,2,3,4]) t,unnest(array[null,11,12,21,31]) v,unnest(array['catalog','catalog_cost','service',null]) c;end loop;end $$;
select is((select jsonb_agg(to_jsonb(a)) from s_answers a where a.new is distinct from a.old),null,'the same answer in every case');
select is((select string_agg(ask||' '||yes||' of '||total,', ' order by ask) from (select ask,count(*) filter(where new) yes,count(*) total from s_answers group by ask) q),'catalog 17 of 200, catalog_cost 8 of 200, none 0 of 200, service 0 of 200, stock 14 of 560, visible 33 of 560','of which some are yes, but none for a capability that nobody has');
select is((select count(*)::integer from s_answers where new is null),0,'and never "unknown"');
select is((select string_agg(distinct account::text,',') from s_answers where new and account>8),null,'an account that is turned off sees nothing, nor one without an actor');

-- Who asks: the older claim comes first, an empty one doesn't count, and what is no id stops both the same way.
create function pg_temp.who(claim text,claims text,old boolean) returns text language plpgsql as $$ begin
 perform pg_temp.asks(claim,claims);return coalesce((case when old then pg_temp.old_actor() else scope_internal.current_actor_id() end)::text,'nobody');exception when others then return sqlstate||' '||sqlerrm;end $$;
create temporary table s_who as select n,pg_temp.who(claim,claims,false) new,pg_temp.who(claim,claims,true) old from (values
 (1,pg_temp.key('1000',1)::text,''),(2,'',jsonb_build_object('sub',pg_temp.key('1000',2))::text),(3,pg_temp.key('1000',3)::text,jsonb_build_object('sub',pg_temp.key('1000',4))::text),(4,'','{}'),(5,'',''),(6,null,null),
 (7,'','{"sub":null}'),(8,'nobody',''),(9,'','{"sub":"nobody"}'),(10,'','{'),(11,pg_temp.key('1000',99)::text,''),(12,pg_temp.key('1000',9)::text,'')) c(n,claim,claims);
select is((select jsonb_agg(to_jsonb(w)) from s_who w where w.new is distinct from w.old),null,'every form of a claim finds the same person, or stops the same way');
select is((select string_agg(case when new like 'f2252000%' then right(new,1) else split_part(new,' ',1) end,' ' order by n) from s_who),'1 2 3 nobody nobody nobody nobody 22P02 22P02 22P02 nobody nobody','and it is who it should be');

-- A claim that is no id never gives a yes. It stopped every question before. Now it stops those that have to know the person, and "no" for
-- everybody can be the answer to the others. Asked on a connection that has kept its plans.
create function pg_temp.odd(claims text,ask text) returns text language plpgsql as $$ declare a boolean;begin perform pg_temp.asks('',claims);execute 'select '||ask into a;return coalesce(a::text,'unknown');exception when invalid_text_representation then return 'stopped';end $$;
select is((select string_agg(distinct pg_temp.odd(c,a),',') from unnest(array['{"sub":"nobody"}','{','{"sub":""}','{"sub":{}}']) c,unnest(array['scope_internal.scope_visible(pg_temp.key(''4000'',1),null)','scope_internal.scope_visible(pg_temp.key(''4000'',4),null)',
 'scope_internal.scope_capability(pg_temp.key(''4000'',1),pg_temp.key(''5000'',12),''catalog'')','public.pilot_stock_scope_visible(pg_temp.key(''4000'',1),pg_temp.key(''5000'',12))','public.pilot_stock_scope_visible(pg_temp.key(''4000'',4),null)']) a),'stopped','a claim that is no id stops each question about a tenant that is there');
select is((select string_agg(distinct pg_temp.odd('{"sub":"nobody"}',a),',') from unnest(array['scope_internal.scope_visible(pg_temp.key(''4000'',8),null)','scope_internal.scope_visible(null,null)','scope_internal.scope_capability(pg_temp.key(''4000'',4),null,''catalog'')',
 'scope_internal.scope_capability(pg_temp.key(''4000'',1),null,''service'')','public.pilot_stock_scope_visible(null,null)']) a where pg_temp.odd('{"sub":"nobody"}',a) not in ('false','stopped')),null,'and the others say no or stop');

-- The plan is kept, and not the answer: what changes counts at the next question of the same connection.
create function pg_temp.now_and_after(change text) returns text language plpgsql as $$ declare before text;after text;ask constant text:=
 $q$select concat_ws(' ',scope_internal.scope_visible(pg_temp.key('4000',1),pg_temp.key('5000',12)),scope_internal.scope_capability(pg_temp.key('4000',1),pg_temp.key('5000',12),'catalog'),public.pilot_stock_scope_visible(pg_temp.key('4000',1),pg_temp.key('5000',12)),
  public.pilot_stock_scope_visible(pg_temp.key('4000',4),null))$q$;
 begin perform pg_temp.as_account(1);for i in 1..12 loop execute ask into before;end loop;
 execute change;execute ask into after;raise exception using errcode='ZZ225',message=before||' > '||after;exception when sqlstate 'ZZ225' then return sqlerrm;end $$;
update public.scope_grants set can_view_catalog=true where actor_id=pg_temp.key('2000',1) and tenant_id=pg_temp.key('4000',1);
select is(pg_temp.now_and_after('select 1'),'t t t t > t t t t','account 1 may see this venue and their own collection');
select is(pg_temp.now_and_after($$update public.scope_grants set revoked_at=now(),revoked_by_actor_id=actor_id where actor_id=pg_temp.key('2000',1) and revoked_at is null$$),'t t t t > f f f f','a grant that is taken back counts at once');
select is(pg_temp.now_and_after($$update public.scope_grants set can_view_catalog=false where actor_id=pg_temp.key('2000',1)$$),'t t t t > t f f t','so does a grant that loses the catalog');
select is(pg_temp.now_and_after($$update public.tenants set archived_at=now() where id in (pg_temp.key('4000',1),pg_temp.key('4000',4))$$),'t t t t > f f f f','an archived business or collection');
select is(pg_temp.now_and_after($$update public.venues set archived_at=now() where id=pg_temp.key('5000',12)$$),'t t t t > f f f t','an archived venue');
select is(pg_temp.now_and_after($$update public.actors set disabled_at=now() where id=pg_temp.key('2000',1)$$),'t t t t > f f f f','an account that is turned off');
select is(pg_temp.now_and_after($$select pg_temp.as_account(8)$$),'t t t t > f f f f','and another person on the same connection');

-- Through row security, as somebody who is signed in.
select pg_temp.as_account(1);
set local role authenticated;
select is((select string_agg(right(id::text,1),',' order by id) from public.tenants where id::text like 'f2254000%'),'1,2,4','a signed-in person reads the tenants they may see');
select is((select string_agg(right(id::text,2),',' order by id) from public.venues where id::text like 'f2255000%'),'11,12,21','and the venues');
select throws_ok('select public.pilot_stock_scope_visible(null,null) from scope_internal.nothing','42P01',null,'the inner schema shows no table');
reset role;
set local role anon;
select throws_ok($$select public.pilot_stock_scope_visible(null,null)$$,'42501',null,'a visitor may not ask');
reset role;
select * from finish();
