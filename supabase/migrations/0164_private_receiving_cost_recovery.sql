-- 0152 deliberately revokes the executor's inheritable scope_authorizer grant.
-- Supabase retains a different grantor's ADMIN-only membership. Add exactly one
-- transaction-local installation grant owned by this executor, then remove only
-- that grantor's row. Never overwrite or revoke pre-existing membership/options.
DO $scope_install_admission$
BEGIN
 IF EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members member
   WHERE member.roleid='scope_authorizer'::regrole
     AND member.member=current_user::regrole AND member.grantor=current_user::regrole) THEN
   RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='SCOPE_0164_EXECUTOR_GRANT_ALREADY_PRESENT';
 END IF;
 EXECUTE pg_catalog.format(
   'GRANT scope_authorizer TO %I WITH SET FALSE, INHERIT TRUE, ADMIN FALSE GRANTED BY %I',
   current_user,current_user);
END
$scope_install_admission$;

-- Private receipt-cost recovery only. Existing stock/cost ledger semantics stay per_package.
create table public.pilot_receiving_cost_drafts (
 id uuid not null,owner_tenant_id uuid not null,venue_id uuid not null,actor_id uuid not null references public.actors(id) on delete restrict,
 revision integer not null check(revision between 1 and 2147483647),state text not null check(state in ('draft','prepared','recorded','abandoned')),
 draft jsonb not null check(jsonb_typeof(draft)='object' and octet_length(draft::text)<=32768),submission jsonb,
 created_at timestamptz not null,updated_at timestamptz not null,
 primary key(id,actor_id,owner_tenant_id,venue_id),
 foreign key(venue_id,owner_tenant_id) references public.venues(id,business_id) on delete restrict,
 check((state in ('draft','abandoned') and submission is null) or (state in ('prepared','recorded') and jsonb_typeof(submission)='object'))
);
create unique index pilot_receiving_cost_active_actor_idx on public.pilot_receiving_cost_drafts(actor_id,owner_tenant_id,venue_id) where state in ('draft','prepared');
create unique index pilot_receiving_cost_reserved_key_idx on public.pilot_receiving_cost_drafts(owner_tenant_id,venue_id,((submission->>'operationKey')::uuid)) where state in ('prepared','recorded');
create index pilot_receiving_cost_venue_idx on public.pilot_receiving_cost_drafts(venue_id,owner_tenant_id);
alter table public.pilot_receiving_cost_drafts enable row level security;
-- No direct API-role table/column access. Every read travels through an auth-rechecked RPC.
revoke all on public.pilot_receiving_cost_drafts from public,anon,authenticated,service_role;

-- Neutral admission contract shared explicitly by 0166 POS entrypoints. Both
-- directions are NONBLOCKING transaction locks: never wait holding row locks.
create function scope_internal.grant_membership_gate(p_exclusive boolean)
returns void language plpgsql volatile security definer set search_path='' as $$
declare admitted boolean;
begin
 if p_exclusive is null then raise exception using errcode='22023',message='SCOPE_GRANTS_GATE_INVALID';end if;
 if p_exclusive then admitted:=pg_catalog.pg_try_advisory_xact_lock(164,1);
 else admitted:=pg_catalog.pg_try_advisory_xact_lock_shared(164,1);end if;
 if not admitted then raise exception using errcode='40001',message='SCOPE_GRANTS_RETRY_TRANSACTION';end if;
end $$;
create function scope_internal.guard_scope_grant_membership()
returns trigger language plpgsql volatile security definer set search_path='' as $$
begin
 perform scope_internal.grant_membership_gate(true);
 return null;
end $$;
create trigger scope_grants_membership_gate before insert or update or delete or truncate on public.scope_grants
 for each statement execute function scope_internal.guard_scope_grant_membership();
alter table public.scope_grants enable always trigger scope_grants_membership_gate;
revoke all on function scope_internal.grant_membership_gate(boolean),scope_internal.guard_scope_grant_membership()
 from public,anon,authenticated,service_role;

DO $scope_install_release$
BEGIN
 EXECUTE pg_catalog.format(
   'REVOKE scope_authorizer FROM %I GRANTED BY %I RESTRICT',current_user,current_user);
 IF EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members member
   WHERE member.roleid='scope_authorizer'::regrole
     AND member.member=current_user::regrole AND member.grantor=current_user::regrole) THEN
   RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='SCOPE_0164_EXECUTOR_GRANT_RETAINED';
 END IF;
END
$scope_install_release$;

-- Shared admission precedes actor SHARE, every covering grant UPDATE (venue
-- first, then UUID), and parents. Authorize ONLY tuples returned by this loop.
-- VOLATILE gives subsequent internal statements fresh READ COMMITTED snapshots.
create function stock_internal.lock_receiving_authority(p_tenant uuid,p_venue uuid)
returns table(actor_id uuid,private_grant_id uuid) language plpgsql volatile security definer set search_path='' as $$
declare a uuid;g public.scope_grants%rowtype;
begin
 if auth.role() is distinct from 'authenticated' or auth.uid() is null then raise exception using errcode='42501',message='STOCK_AUTH_REQUIRED';end if;
 if current_setting('transaction_isolation')<>'read committed' then raise exception using errcode='42501',message='STOCK_PERMISSION_DENIED';end if;
 perform scope_internal.grant_membership_gate(false);
 -- SHARE blocks disable/rebind, while permitting the actor-FK KEY SHARE lock.
 select x.id into a from public.actors x where x.auth_user_id=auth.uid() and x.disabled_at is null for share;
 if not found then raise exception using errcode='42501',message='STOCK_PERMISSION_DENIED';end if;
 actor_id:=a;private_grant_id:=null;
 for g in select sg.* from public.scope_grants sg where sg.actor_id=a and sg.tenant_id=p_tenant and sg.tenant_kind='business' and sg.revoked_at is null
 and (sg.scope_kind='business_all' or (sg.scope_kind='venue' and sg.venue_id=p_venue))
 order by case when sg.scope_kind='venue' then 0 else 1 end,sg.id for update loop
 if private_grant_id is null and g.can_receive and g.enter_cost and g.view_cost then private_grant_id:=g.id;end if;
 end loop;
 return next;
end $$;
create function stock_internal.lock_receiving_cost_scope(p_tenant uuid,p_venue uuid)
returns uuid language plpgsql volatile security definer set search_path='' as $$
declare a uuid;private_grant uuid;
begin
 select x.actor_id,x.private_grant_id into a,private_grant from stock_internal.lock_receiving_authority(p_tenant,p_venue) x;
 if private_grant is null then raise exception using errcode='42501',message='STOCK_PERMISSION_DENIED';end if;
 perform 1 from public.tenants t join public.businesses b on b.id=t.id where t.id=p_tenant and t.kind='business' and t.archived_at is null for update of t;
 if not found then raise exception using errcode='42501',message='STOCK_PERMISSION_DENIED';end if;
 perform 1 from public.venues v where v.id=p_venue and v.business_id=p_tenant and v.archived_at is null for update;
 if not found or a is distinct from scope_internal.current_actor_id() then raise exception using errcode='42501',message='STOCK_PERMISSION_DENIED';end if;
 return a;
end $$;
create function stock_internal.receiving_cost_minor(p_text text,p_currency text)
returns text language plpgsql immutable set search_path='' as $$
declare exponent integer;parts text[];n bigint;
begin
 exponent:=case p_currency when 'USD' then 2 when 'EUR' then 2 when 'GBP' then 2 when 'CAD' then 2 when 'AUD' then 2 when 'JPY' then 0 when 'KWD' then 3 else null end;
 if exponent is null or p_text is null or char_length(p_text)>24 then raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';end if;
 if p_text='' then return null;end if;
 if p_text!~'^[0-9]+(\.[0-9]+)?$' then raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';end if;
 parts:=string_to_array(p_text,'.');
 if char_length(coalesce(parts[2],''))>exponent or (exponent=0 and cardinality(parts)>1) then raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';end if;
 n:=(parts[1]||rpad(coalesce(parts[2],''),exponent,'0'))::bigint;
 if n<0 then raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';end if;
 return n::text;
exception when numeric_value_out_of_range or invalid_text_representation then raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';end $$;
create function stock_internal.valid_receiving_cost_draft(p jsonb,p_tenant uuid,p_venue uuid)
returns boolean language plpgsql stable set search_path='' as $$
declare c jsonb;k text;
begin
 if jsonb_typeof(p) is distinct from 'object' or (select count(*) from jsonb_object_keys(p))<>9
 or not(p ?& array['version','scope','query','packageCount','sourceRef','attempt','costAmount','costCurrency','costConfirmed'])
 or p->'version' is distinct from '2'::jsonb or jsonb_typeof(p->'scope') is distinct from 'object'
 or (select count(*) from jsonb_object_keys(p->'scope'))<>3
 or (p->'scope'->>'actorUserId')::uuid is distinct from auth.uid() or (p->'scope'->>'businessId')::uuid is distinct from p_tenant or (p->'scope'->>'venueId')::uuid is distinct from p_venue
 or jsonb_typeof(p->'costConfirmed') is distinct from 'boolean' or octet_length(p::text)>32768 then return false;end if;
 foreach k in array array['query','packageCount','sourceRef','costAmount','costCurrency'] loop
 if jsonb_typeof(p->k) is distinct from 'string' then return false;end if;end loop;
 if char_length(p->>'query')>200 or char_length(p->>'packageCount')>10 or char_length(p->>'sourceRef')>400 or char_length(p->>'costAmount')>24
 or p->>'costCurrency' not in ('USD','EUR','GBP','CAD','AUD','JPY','KWD') then return false;end if;
 if p->'attempt'='null'::jsonb then return true;end if;
 if jsonb_typeof(p->'attempt') is distinct from 'object' or (select count(*) from jsonb_object_keys(p->'attempt'))<>2
 or not(p->'attempt' ?& array['candidate','operationKey']) or jsonb_typeof(p->'attempt'->'operationKey') is distinct from 'string' or (p->'attempt'->>'operationKey')!~'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then return false;end if;
 c:=p->'attempt'->'candidate';
 if jsonb_typeof(c) is distinct from 'object' or (select count(*) from jsonb_object_keys(c))<>10
 or not(c ?& array['approvalId','packageId','producerName','wineName','vintageKind','vintageYear','packageKind','volumeMl','countryCode','canonicalIdentity']) then return false;end if;
 foreach k in array array['approvalId','packageId','producerName','wineName','vintageKind','packageKind','canonicalIdentity'] loop
 if jsonb_typeof(c->k) is distinct from 'string' then return false;end if;end loop;
 if (c->>'approvalId')!~'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' or (c->>'packageId')!~'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
 or char_length(c->>'producerName')>1000 or char_length(c->>'wineName')>1000 or char_length(c->>'packageKind')>100 or char_length(c->>'canonicalIdentity')>2000
 or c->>'vintageKind' not in ('unknown','non_vintage','year') or not(c->'vintageYear'='null'::jsonb or (jsonb_typeof(c->'vintageYear')='number' and (c->>'vintageYear')~'^[0-9]{1,4}$'))
 or jsonb_typeof(c->'volumeMl') is distinct from 'number' or (c->>'volumeMl')!~'^[0-9]+$' or (c->>'volumeMl')::integer not between 50 and 30000
 or not(c->'countryCode'='null'::jsonb or jsonb_typeof(c->'countryCode')='string') then return false;end if;
 return true;
exception when invalid_text_representation or numeric_value_out_of_range then return false;end $$;
create function stock_internal.valid_receiving_cost_submission(d jsonb,s jsonb)
returns boolean language plpgsql stable set search_path='' as $$
declare c jsonb;minor text;k text;
begin
 if jsonb_typeof(s) is distinct from 'object' or (select count(*) from jsonb_object_keys(s))<>8
 or not(s ?& array['operationKey','approvalId','packageId','packageCount','packageVolumeMl','sourceRef','expectedActorUserId','cost'])
 or d->'costConfirmed' is distinct from 'true'::jsonb or d->'attempt'='null'::jsonb then return false;end if;
 foreach k in array array['expectedActorUserId','operationKey','approvalId','packageId'] loop
 if jsonb_typeof(s->k) is distinct from 'string' or (s->>k)!~'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then return false;end if;end loop;
 if (s->>'expectedActorUserId')::uuid is distinct from auth.uid() or (s->>'operationKey')::uuid is distinct from (d->'attempt'->>'operationKey')::uuid
 or (s->>'approvalId')::uuid is distinct from (d->'attempt'->'candidate'->>'approvalId')::uuid
 or (s->>'packageId')::uuid is distinct from (d->'attempt'->'candidate'->>'packageId')::uuid
 or jsonb_typeof(s->'packageCount') is distinct from 'number' or (s->>'packageCount')!~'^[1-9][0-9]{0,9}$'
 or (s->>'packageCount')::bigint not between 1 and 2147483647 or (s->>'packageCount')::bigint is distinct from (d->>'packageCount')::bigint
 or s->'packageVolumeMl' is distinct from d->'attempt'->'candidate'->'volumeMl'
 or jsonb_typeof(s->'sourceRef') is distinct from 'string' or s->>'sourceRef' is distinct from btrim(d->>'sourceRef')
 or char_length(s->>'sourceRef') not between 1 and 400 or s->>'sourceRef' ~ '[[:cntrl:]]' then return false;end if;
 minor:=stock_internal.receiving_cost_minor(d->>'costAmount',d->>'costCurrency');c:=s->'cost';
 if minor is null then return c='null'::jsonb;end if;
 return jsonb_typeof(c)='object' and (select count(*) from jsonb_object_keys(c))=3
 and c=jsonb_build_object('costMinor',minor,'currency',d->>'costCurrency','basis','per_package');
exception when invalid_text_representation or numeric_value_out_of_range then return false;end $$;
-- The raw account binding is retained with the private record. Reusing an actors.id
-- after auth-user reassignment never transfers an earlier account's cost recovery.
create function stock_internal.receiving_cost_response(r public.pilot_receiving_cost_drafts)
returns jsonb language plpgsql stable set search_path='' as $$ begin
 if (r.draft->'scope'->>'actorUserId')::uuid is distinct from auth.uid() or r.actor_id is distinct from scope_internal.current_actor_id() then
 raise exception using errcode='42501',message='STOCK_PERMISSION_DENIED';end if;
 return jsonb_build_object('version',1,'id',r.id,'revision',r.revision,'state',r.state,
 'scope',jsonb_build_object('actorUserId',auth.uid(),'businessId',r.owner_tenant_id,'venueId',r.venue_id),'draft',r.draft,'submission',r.submission);
end $$;
create function stock_internal.receiving_cost_payload(a uuid,t uuid,v uuid,s jsonb)
returns jsonb language sql immutable set search_path='' as $$ select jsonb_build_array(1,t,v,a,jsonb_build_object('version',1,'kind','receive',
 'source_ref',s->>'sourceRef','approval_id',(s->>'approvalId')::uuid,'package_id',(s->>'packageId')::uuid,'package_count',(s->>'packageCount')::bigint::text,
 'cost',case when s->'cost'='null'::jsonb then 'null'::jsonb else jsonb_build_object('cost_minor',s->'cost'->>'costMinor','currency',s->'cost'->>'currency') end)) $$;
create function stock_internal.lock_receiving_cost_key(t uuid,v uuid,k uuid)
returns void language sql volatile set search_path='' as $$ select pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(t::text||':'||v::text||':'||k::text,164)) $$;
-- Check the immutable ORIGINAL receipt on replay, never mutable catalog metadata.
create function stock_internal.assert_receiving_cost_result(a uuid,t uuid,v uuid,s jsonb,result jsonb)
returns void language plpgsql security definer set search_path='' as $$
declare op public.stock_operations%rowtype;r public.receipts%rowtype;l public.receipt_lines%rowtype;c jsonb;money_count integer;matched integer;
begin
 select * into op from public.stock_operations where id=(assert_receiving_cost_result.result->>'operation_id')::uuid and owner_tenant_id=t and venue_id=v;
 if not found or op.actor_id is distinct from a or op.kind<>'receive' or op.operation_key is distinct from (s->>'operationKey')::uuid
 or op.canonical_payload is distinct from stock_internal.receiving_cost_payload(a,t,v,s) or op.result is distinct from result
 or result->>'kind' is distinct from 'receive' or result->>'operation_key' is distinct from op.operation_key::text then raise exception using errcode='23505',message='STOCK_OPERATION_CONFLICT';end if;
 select * into r from public.receipts where id=(assert_receiving_cost_result.result->>'receipt_id')::uuid and operation_id=op.id and owner_tenant_id=t and venue_id=v;
 if not found or r.received_by_actor_id is distinct from a or r.source_ref is distinct from s->>'sourceRef' then raise exception using errcode='23505',message='STOCK_OPERATION_CONFLICT';end if;
 if (select count(*) from public.receipt_lines where receipt_id=r.id and owner_tenant_id=t)<>1 then raise exception using errcode='23505',message='STOCK_OPERATION_CONFLICT';end if;
 select * into l from public.receipt_lines where receipt_id=r.id and owner_tenant_id=t and venue_id=v;
 if not found or l.approval_id is distinct from (s->>'approvalId')::uuid or l.received_package_id is distinct from (s->>'packageId')::uuid
 or l.received_packages is distinct from (s->>'packageCount')::bigint or l.package_volume_ml is distinct from (s->>'packageVolumeMl')::integer
 or l.identity_snapshot->>'package_id' is distinct from l.received_package_id::text or (l.identity_snapshot->>'volume_ml')::integer is distinct from l.package_volume_ml then raise exception using errcode='23505',message='STOCK_OPERATION_CONFLICT';end if;
 c:=s->'cost';select count(*) into money_count from public.receipt_money_components where receipt_id=r.id and owner_tenant_id=t;
 if c='null'::jsonb then
 if money_count<>0 then raise exception using errcode='23505',message='STOCK_OPERATION_CONFLICT';end if;
 else
 select count(*) into matched from public.receipt_money_components where receipt_id=r.id and receipt_line_id=l.id and owner_tenant_id=t
 and component_kind='product' and amount_minor::text=c->>'costMinor' and currency=c->>'currency' and basis='per_package'
 and source_amount_text=c->>'costMinor' and normalization_status='normalized' and normalization_version='minor_integer_v1';
 if money_count<>1 or matched<>1 then raise exception using errcode='23505',message='STOCK_OPERATION_CONFLICT';end if;
 end if;
exception when invalid_text_representation or numeric_value_out_of_range then raise exception using errcode='23505',message='STOCK_OPERATION_CONFLICT';end $$;
create function public.pilot_read_receiving_cost_draft(p_business_id uuid,p_venue_id uuid,p_id uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare a uuid;r public.pilot_receiving_cost_drafts%rowtype;
begin
 a:=stock_internal.lock_receiving_cost_scope(p_business_id,p_venue_id);
 select * into r from public.pilot_receiving_cost_drafts where actor_id=a and owner_tenant_id=p_business_id and venue_id=p_venue_id
 and ((p_id is not null and id=p_id) or (p_id is null and state in ('draft','prepared'))) order by created_at desc limit 1 for update;
 if not found then return null;end if;
 return stock_internal.receiving_cost_response(r);
end $$;
create function public.pilot_write_receiving_cost_draft(p_business_id uuid,p_venue_id uuid,p_id uuid,p_expected_revision integer,p_action text,p_value jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare a uuid;r public.pilot_receiving_cost_drafts%rowtype;t timestamptz:=clock_timestamp();old_op public.stock_operations%rowtype;
begin
 a:=stock_internal.lock_receiving_cost_scope(p_business_id,p_venue_id);
 if p_id is null or p_expected_revision is null or p_expected_revision not between 0 and 2147483646 or p_action is null or p_action not in ('save','prepare','abandon') then raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';end if;
 select * into r from public.pilot_receiving_cost_drafts where id=p_id and actor_id=a and owner_tenant_id=p_business_id and venue_id=p_venue_id for update;
 if found and (r.draft->'scope'->>'actorUserId')::uuid is distinct from auth.uid() then raise exception using errcode='42501',message='STOCK_PERMISSION_DENIED';end if;
 if r.id is null then
 if p_action<>'save' or p_expected_revision<>0 or not stock_internal.valid_receiving_cost_draft(p_value,p_business_id,p_venue_id) then raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';end if;
 insert into public.pilot_receiving_cost_drafts values(p_id,p_business_id,p_venue_id,a,1,'draft',p_value,null,t,t) returning * into r;
 elsif p_action='prepare' and r.state in ('prepared','recorded') then
 if r.submission is distinct from p_value or r.revision not in (p_expected_revision,p_expected_revision+1) then raise exception using errcode='23505',message='STOCK_OPERATION_CONFLICT';end if;
 elsif p_action='save' and r.state='draft' and r.draft=p_value and r.revision in (p_expected_revision,p_expected_revision+1) then null;
 else
 if r.revision<>p_expected_revision or r.state<>'draft' then raise exception using errcode='23505',message='STOCK_OPERATION_CONFLICT';end if;
 if p_action='save' then
 if not stock_internal.valid_receiving_cost_draft(p_value,p_business_id,p_venue_id) then raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';end if;
 update public.pilot_receiving_cost_drafts set draft=p_value,revision=revision+1,updated_at=t where id=r.id and actor_id=a and owner_tenant_id=p_business_id and venue_id=p_venue_id returning * into r;
 elsif p_action='prepare' then
 if not stock_internal.valid_receiving_cost_submission(r.draft,p_value) then raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';end if;
 perform stock_internal.lock_receiving_cost_key(p_business_id,p_venue_id,(p_value->>'operationKey')::uuid);
 if exists(select 1 from public.pilot_receiving_cost_drafts x where x.owner_tenant_id=p_business_id and x.venue_id=p_venue_id
 and x.state in ('prepared','recorded') and (x.submission->>'operationKey')::uuid=(p_value->>'operationKey')::uuid and (x.id<>r.id or x.actor_id<>a)) then raise exception using errcode='23505',message='STOCK_OPERATION_CONFLICT';end if;
 select * into old_op from public.stock_operations where owner_tenant_id=p_business_id and venue_id=p_venue_id and operation_key=(p_value->>'operationKey')::uuid;
 if found then
 if old_op.canonical_payload is distinct from stock_internal.receiving_cost_payload(a,p_business_id,p_venue_id,p_value) then raise exception using errcode='23505',message='STOCK_OPERATION_CONFLICT';end if;
 perform stock_internal.assert_receiving_cost_result(a,p_business_id,p_venue_id,p_value,old_op.result);
 end if;
 update public.pilot_receiving_cost_drafts set submission=p_value,state='prepared',revision=revision+1,updated_at=t where id=r.id and actor_id=a and owner_tenant_id=p_business_id and venue_id=p_venue_id returning * into r;
 else
 if p_value is not null and p_value is distinct from 'null'::jsonb then raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';end if;
 update public.pilot_receiving_cost_drafts set state='abandoned',revision=revision+1,updated_at=t where id=r.id and actor_id=a and owner_tenant_id=p_business_id and venue_id=p_venue_id returning * into r;
 end if;end if;
 return stock_internal.receiving_cost_response(r);
exception when invalid_text_representation or numeric_value_out_of_range then raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';end $$;
create function public.pilot_commit_prepared_receiving_cost(p_business_id uuid,p_venue_id uuid,p_id uuid,p_revision integer,p_submission jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare a uuid;r public.pilot_receiving_cost_drafts%rowtype;command jsonb;result jsonb;c jsonb;
begin
 a:=stock_internal.lock_receiving_cost_scope(p_business_id,p_venue_id);
 select * into r from public.pilot_receiving_cost_drafts where id=p_id and actor_id=a and owner_tenant_id=p_business_id and venue_id=p_venue_id for update;
 if found and (r.draft->'scope'->>'actorUserId')::uuid is distinct from auth.uid() then raise exception using errcode='42501',message='STOCK_PERMISSION_DENIED';end if;
 if r.id is null or r.state not in ('prepared','recorded') or r.revision is distinct from p_revision or r.submission is distinct from p_submission then raise exception using errcode='23505',message='STOCK_OPERATION_CONFLICT';end if;
 if not stock_internal.valid_receiving_cost_submission(r.draft,p_submission) then raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';end if;
 c:=p_submission->'cost';
 command:=jsonb_build_object('version',1,'kind','receive','source_ref',p_submission->>'sourceRef','approval_id',(p_submission->>'approvalId')::uuid,
 'package_id',(p_submission->>'packageId')::uuid,'package_count',(p_submission->>'packageCount')::bigint::text,
 'cost',case when c='null'::jsonb then 'null'::jsonb else jsonb_build_object('cost_minor',c->>'costMinor','currency',c->>'currency') end);
 result:=public.pilot_commit_receipt(p_business_id,p_venue_id,(p_submission->>'operationKey')::uuid,command);
 perform stock_internal.assert_receiving_cost_result(a,p_business_id,p_venue_id,p_submission,result);
 -- State advances once after the canonical writer confirms; recorded replay preserves every draft byte.
 update public.pilot_receiving_cost_drafts set state='recorded',updated_at=clock_timestamp() where id=r.id and actor_id=a and owner_tenant_id=p_business_id and venue_id=p_venue_id and state='prepared';
 return result;
end $$;
-- Preserve the existing receipt/physical-retirement writer body. This small
-- entry wrapper takes shared membership admission and actor SHARE before ANY
-- delegated grant/parent locks, including a direct legacy replay which performs no new insert.
alter function public.pilot_commit_receipt(uuid,uuid,uuid,jsonb) set schema stock_internal;
alter function stock_internal.pilot_commit_receipt(uuid,uuid,uuid,jsonb) rename to pilot_commit_receipt_before_cost_recovery;
create function public.pilot_commit_receipt(p_business_id uuid,p_venue_id uuid,p_operation_key uuid,p_command jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare a uuid;private_grant uuid;r public.pilot_receiving_cost_drafts%rowtype;result jsonb;
begin
 select x.actor_id,x.private_grant_id into a,private_grant from stock_internal.lock_receiving_authority(p_business_id,p_venue_id) x;
 -- Holding the complete grant set makes reservation presence stable against a
 -- concurrent prepare, without taking a key advisory lock before grant/parents.
 select * into r from public.pilot_receiving_cost_drafts where owner_tenant_id=p_business_id and venue_id=p_venue_id
 and state in ('prepared','recorded') and (submission->>'operationKey')::uuid=p_operation_key;
 if found then
 if r.actor_id is distinct from a or (r.draft->'scope'->>'actorUserId')::uuid is distinct from auth.uid() then raise exception using errcode='42501',message='STOCK_PERMISSION_DENIED';end if;
 -- Null-cost private preparation still requires the combined private capability.
 if private_grant is null then raise exception using errcode='42501',message='STOCK_PERMISSION_DENIED';end if;
 end if;
 result:=stock_internal.pilot_commit_receipt_before_cost_recovery(p_business_id,p_venue_id,p_operation_key,p_command);
 if r.id is not null then perform stock_internal.assert_receiving_cost_result(a,p_business_id,p_venue_id,r.submission,result);end if;
 return result;
end $$;
-- Every existing canonical writer still inserts stock_operations. Reserve there,
-- not only in the new wrapper, so direct authenticated RPCs cannot defeat prepare.
create function stock_internal.guard_receiving_cost_reservation()
returns trigger language plpgsql security definer set search_path='' as $$
declare r public.pilot_receiving_cost_drafts%rowtype;
begin
 if new.venue_id is null then return new;end if;
 perform scope_internal.grant_membership_gate(false);
 perform stock_internal.lock_receiving_cost_key(new.owner_tenant_id,new.venue_id,new.operation_key);
 select * into r from public.pilot_receiving_cost_drafts where owner_tenant_id=new.owner_tenant_id and venue_id=new.venue_id
 and state in ('prepared','recorded') and (submission->>'operationKey')::uuid=new.operation_key;
 if found and (new.actor_id is distinct from r.actor_id or new.canonical_payload is distinct from stock_internal.receiving_cost_payload(r.actor_id,r.owner_tenant_id,r.venue_id,r.submission)) then
 raise exception using errcode='23505',message='STOCK_OPERATION_CONFLICT';end if;
 if found then
 if (r.draft->'scope'->>'actorUserId')::uuid is distinct from auth.uid() then raise exception using errcode='42501',message='STOCK_PERMISSION_DENIED';end if;
 perform 1 from public.actors x where x.id=new.actor_id and x.auth_user_id=auth.uid() and x.disabled_at is null for share;
 if not found then raise exception using errcode='42501',message='STOCK_PERMISSION_DENIED';end if;
 end if;
 return new;
end $$;
create trigger stock_receiving_cost_reservation before insert on public.stock_operations for each row execute function stock_internal.guard_receiving_cost_reservation();
create function stock_internal.check_receiving_cost_reservation()
returns trigger language plpgsql security definer set search_path='' as $$
declare r public.pilot_receiving_cost_drafts%rowtype;
begin
 select * into r from public.pilot_receiving_cost_drafts where owner_tenant_id=new.owner_tenant_id and venue_id=new.venue_id
 and state in ('prepared','recorded') and (submission->>'operationKey')::uuid=new.operation_key;
 if found then perform stock_internal.assert_receiving_cost_result(r.actor_id,r.owner_tenant_id,r.venue_id,r.submission,new.result);end if;
 return null;
end $$;
create constraint trigger stock_receiving_cost_prepared_integrity after insert on public.stock_operations
 deferrable initially deferred for each row execute function stock_internal.check_receiving_cost_reservation();
revoke all on function stock_internal.pilot_commit_receipt_before_cost_recovery(uuid,uuid,uuid,jsonb),stock_internal.receiving_cost_payload(uuid,uuid,uuid,jsonb),stock_internal.lock_receiving_cost_key(uuid,uuid,uuid),
 stock_internal.assert_receiving_cost_result(uuid,uuid,uuid,jsonb,jsonb),stock_internal.guard_receiving_cost_reservation(),stock_internal.check_receiving_cost_reservation(),
 stock_internal.lock_receiving_authority(uuid,uuid),stock_internal.lock_receiving_cost_scope(uuid,uuid),stock_internal.receiving_cost_minor(text,text),
 stock_internal.valid_receiving_cost_draft(jsonb,uuid,uuid),stock_internal.valid_receiving_cost_submission(jsonb,jsonb),
 stock_internal.receiving_cost_response(public.pilot_receiving_cost_drafts) from public,anon,authenticated,service_role;
revoke all on function public.pilot_commit_receipt(uuid,uuid,uuid,jsonb),public.pilot_read_receiving_cost_draft(uuid,uuid,uuid),public.pilot_write_receiving_cost_draft(uuid,uuid,uuid,integer,text,jsonb),
 public.pilot_commit_prepared_receiving_cost(uuid,uuid,uuid,integer,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.pilot_commit_receipt(uuid,uuid,uuid,jsonb),public.pilot_read_receiving_cost_draft(uuid,uuid,uuid),public.pilot_write_receiving_cost_draft(uuid,uuid,uuid,integer,text,jsonb),
 public.pilot_commit_prepared_receiving_cost(uuid,uuid,uuid,integer,jsonb) to authenticated;
notify pgrst,'reload schema';
