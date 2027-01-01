-- 0228: the year of a wine in a personal collection can be corrected: correct_personal_wine_year, for the Bottles lane
-- (src/domains/pilot/bottles/port.ts). Additive. Requires 0227. It replaces check_operation of 0227 (it wraps it, as 0176 did),
-- bottle_lines of 0227, which gains the line of a correction, and three views: pilot_stock_bottles of 0154, stock_cellar of 0153
-- (pilot_stock_lots reads it) and pilot_receipt_history of 0159.
--
-- What a correction does. Bottles are added under a private package, and that package has one release row of its own (0157). The
-- release gets the new year, and collection_year_corrections one row that says what stood before and after. So a correction
-- counts for every bottle under that wine: finished ones, retired ones, and those added later. It is a stock operation of the kind
-- collection_year that moves nothing: no movement, no event, no new version of a bottle. What was typed stays as it was, in
-- collection_identity_assertions, receipt_lines and the stored answer to the command that added the wine. An "add" keeps copying that first record, which 0159 demands of it. So nothing that
-- names a wine to its owner may read the year from those three. src/adapters/pilot/collection-read.ts still does, for the saved wines: it has
-- to read collection_wines, which has the same three columns. The year that stands now is in pilot_releases and in the newest correction.
-- collection_wines and the views below show it to the owner alone: a function that works for somebody else, or without a signed-in person,
-- gets the typed year from them and has to read pilot_releases. check_wine_year compares them at each correction. Nothing watches a release that is
-- changed by hand, and after such a change every correction of that wine fails at that check, until the release has its year back.
--
-- corrected_at is later than the receipts of all bottles of the wine and than the correction before it, also when the clock went back. So a
-- bottle's history has it after the receipt, and a bottle that was added later doesn't have it. Known limit: after a correction that had to
-- lie ahead of the clock for this, a bottle that is added before the clock gets there has that correction in its history too. Its year is right.
--
-- Listings (0219) don't follow a corrected year yet: that comes with Market's own trigger on collection_year_corrections. For it the
-- release already has the new year, and a year that stays the same is refused, so it gives no row. No bottle is locked here.
--
-- Locks, in this order: the grant and the tenant (lock_physical_scope 'collection'), then the wine: its package, as an "add" does, and its
-- release. pilot_commit_collection takes the lot and the bottle after the tenant. This command changes neither, and the tenant already
-- keeps every other collection command out. So it leaves them alone. It never asks for the account lock, as 0227 doesn't.
--
-- Refusals (SQLSTATE, message), in this order:
--   42501 SETUP_AUTH_REQUIRED, SETUP_ACTOR_DISABLED
--   22023 BOTTLES_REQUEST_INVALID   other keys or types, a year outside 1800 to 2200, or the year that was seen
--   42501 BOTTLES_NOT_FOUND         one answer for missing, somebody else's, a restaurant's, an archived collection and no grant; a retry too
--   23505 BOTTLES_KEY_CONFLICT      the key is on another entry of this collection
--   PT409 BOTTLES_CHANGED           another year stands now than the one that was seen
--   22023 BOTTLES_DATE_AHEAD        a year that has begun nowhere on earth
-- The guard also stops when a kind of operation was added after 0227. The list below and the one in the down file need that kind too.
do $$begin
 if to_regprocedure('public.take_out_personal_bottle(uuid,jsonb)') is null
 or not exists(select 1 from pg_constraint where conname='stock_operations_kind_check' and pg_get_constraintdef(oid) like '%''collection_take_out''::text])))') then
  raise exception using errcode='55000',message='PERSONAL_WINE_YEAR_REQUIRES_0227';end if;
end $$;
alter table public.stock_operations drop constraint stock_operations_kind_check;
alter table public.stock_operations add constraint stock_operations_kind_check check(kind in
 ('receive','reverse','replace','physical_materialize','physical_service','physical_count','count_session',
 'collection_identity','collection_location','collection_move','collection_photo','personal_receive','pos_observe','pos_link',
 'pos_import','pos_import_v2','pos_mapping','venue_place_create','venue_sealed_move','bottle_disposal','pour_comp',
 'physical_materialize_batch','venue_sealed_batch_move','count_set_aside','count_carry','collection_take_out','collection_year'));

-- A year has begun once it is the first of January in the first place on earth, 14 hours before UTC.
create function stock_internal.vintage_begun(p_year smallint,p_at timestamptz) returns boolean language sql immutable set search_path='' as $$
 select p_year<=extract(year from (p_at at time zone 'UTC')+interval '14 hours') $$;
-- Nobody reads this table: corrected_years below gives a person the years of their own wines. The unique index finds the newest of a
-- wine. A year that was typed when the wine was added may lie ahead, so only the new one is held to the date.
create table public.collection_year_corrections (
 id uuid primary key default gen_random_uuid(),
 owner_tenant_id uuid not null,
 package_id uuid not null,
 actor_ref uuid not null references public.actors(id) on delete restrict,
 operation_id uuid not null unique references public.stock_operations(id) on delete restrict,
 before_kind text not null check(before_kind in ('unknown','non_vintage','year')),
 before_year smallint check(before_year between 1800 and 2200),
 after_kind text not null check(after_kind in ('unknown','non_vintage','year')),
 after_year smallint check(after_year>=1800 and stock_internal.vintage_begun(after_year,corrected_at)),
 corrected_at timestamptz not null,
 check((before_kind='year')=(before_year is not null)),
 check((after_kind='year')=(after_year is not null)),
 check((before_kind,before_year) is distinct from (after_kind,after_year)),
 constraint collection_year_corrections_newest_key unique(owner_tenant_id,package_id,corrected_at),
 foreign key(owner_tenant_id,package_id) references public.collection_identity_assertions(owner_tenant_id,package_id) on delete restrict
);
create index collection_year_corrections_actor_idx on public.collection_year_corrections(actor_ref);
create trigger collection_year_corrections_immutable before update or delete on public.collection_year_corrections
 for each row execute function stock_internal.immutable_history();
alter table public.collection_year_corrections enable row level security;
revoke all on public.collection_year_corrections from public,anon,authenticated,service_role;

-- A year as the port writes it, and the whole command: exact keys, and another year than the one that was seen.
create function stock_internal.vintage_ok(p_kind jsonb,p_year jsonb) returns boolean language sql immutable set search_path='' as $$
 select coalesce(case when p_kind='"year"' then p_year::text ~ '^((1[89]|2[01])[0-9]{2}|2200)$'
  else p_kind in ('"non_vintage"','"unknown"') and p_year='null' end,false) $$;
create function stock_internal.wine_year_ok(p jsonb) returns boolean language sql immutable set search_path='' as $$
 select coalesce(case when jsonb_typeof(p)='object' and jsonb_typeof(p->'seen')='object' then
  p-array['kind','bottleId','vintageKind','vintageYear','seen']='{}' and p->'kind'='"correct_year"'
  and (p->'bottleId')::text ~ '^"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}"$'
  and stock_internal.vintage_ok(p->'vintageKind',p->'vintageYear') and (p->'seen')-array['vintageKind','vintageYear']='{}'
  and stock_internal.vintage_ok(p#>'{seen,vintageKind}',p#>'{seen,vintageYear}') and p-array['kind','bottleId','seen']<>p->'seen' end,false) $$;

create function public.correct_personal_wine_year(p_operation_key uuid,p_command jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare a uuid;answer jsonb;done public.stock_operations%rowtype;w record;g public.scope_grants%rowtype;stands jsonb;at_time timestamptz;
 op uuid:=gen_random_uuid();entry uuid:=gen_random_uuid();new_year smallint;
begin
 a:=member_internal.own_actor();
 if p_operation_key is null or not stock_internal.wine_year_ok(p_command) then
  raise exception using errcode='22023',message='BOTTLES_REQUEST_INVALID';end if;
 -- None of this ever changes for a bottle, so it is read before the locks. lock_physical_scope refuses a collection that isn't this
 -- person's own, a restaurant's, and the nulls of no row.
 select b.owner_tenant_id as tenant,l.package_id,p.release_id into w from public.physical_bottles b join public.stock_lots l on l.id=b.lot_id
  join public.pilot_packages p on p.id=l.package_id and p.private_owner_tenant_id=b.owner_tenant_id where b.id=(p_command->>'bottleId')::uuid;
 begin
  g:=stock_internal.lock_physical_scope(w.tenant,null,'collection');
 exception when insufficient_privilege then
  if sqlerrm<>'PHYSICAL_PERMISSION_DENIED' then raise;end if;
  perform member_internal.own_actor(); -- The account may have been turned off while this waited, and that is said first.
  raise exception using errcode='42501',message='BOTTLES_NOT_FOUND';end;
 -- Looked up with the collection locked, so an entry that another command wrote there meanwhile is seen.
 select o.* into done from public.stock_operations o where o.owner_tenant_id=w.tenant and o.venue_id is null and o.operation_key=p_operation_key;
 if found then
  if done.kind<>'collection_year' or done.canonical_payload->4<>p_command then
   raise exception using errcode='23505',message='BOTTLES_KEY_CONFLICT';end if;
  return done.result||jsonb_build_object('replayed',true);
 end if;
 select jsonb_build_object('vintageKind',r.vintage_kind,'vintageYear',r.vintage_year) into stands
  from public.pilot_packages p join public.pilot_releases r on r.id=p.release_id where p.id=w.package_id for update;
 if stands is distinct from p_command->'seen' then raise exception using errcode='PT409',message='BOTTLES_CHANGED';end if;
 at_time:=clock_timestamp();new_year:=(p_command->>'vintageYear')::smallint;
 if not stock_internal.vintage_begun(new_year,at_time) then raise exception using errcode='22023',message='BOTTLES_DATE_AHEAD';end if;
 at_time:=greatest(at_time,(select max(x.at)+interval '1 microsecond' from (select y.corrected_at from public.collection_year_corrections y
   where y.owner_tenant_id=w.tenant and y.package_id=w.package_id union all select r.received_at from public.receipt_lines l
   join public.receipts r on r.id=l.receipt_id where l.received_package_id=w.package_id) x(at)));
 answer:=jsonb_build_object('version',1,'operationKey',p_operation_key,'replayed',false,'command',p_command,'entryId',entry,'state',null,
  'bottles',(select count(*) from public.stock_lots l join public.physical_bottles b on b.lot_id=l.id where l.package_id=w.package_id));
 perform stock_internal.save_physical_operation(op,w.tenant,null,p_operation_key,g,'collection_year',
  stock_internal.command_payload(w.tenant,null,a,p_command),answer,at_time);
 update public.pilot_releases r set vintage_kind=p_command->>'vintageKind',vintage_year=new_year where r.id=w.release_id;
 insert into public.collection_year_corrections(id,owner_tenant_id,package_id,actor_ref,operation_id,before_kind,before_year,after_kind,after_year,corrected_at)
  values(entry,w.tenant,w.package_id,a,op,stands->>'vintageKind',(stands->>'vintageYear')::smallint,p_command->>'vintageKind',new_year,at_time);
 perform stock_internal.check_operation(op);
 return answer;
end $$;

-- Integrity, at commit as for every stock operation. One correction, which is what the command said and nothing else. The corrections of a
-- wine are a chain: what was typed, then what each made of it, is what each started from, then what the release has.
create function stock_internal.check_wine_year(o public.stock_operations) returns void
language plpgsql stable security definer set search_path='' as $$
declare c jsonb:=o.canonical_payload->4;y public.collection_year_corrections%rowtype;chained boolean;
begin
 select * into y from public.collection_year_corrections x where x.operation_id=o.id;
 select jsonb_build_array(jsonb_build_array(a.identity_snapshot->'vintage_kind',a.identity_snapshot->'vintage_year'))||x.after
  =x.before||jsonb_build_array(jsonb_build_array(r.vintage_kind,r.vintage_year)) into chained
  from (select jsonb_agg(jsonb_build_array(z.before_kind,z.before_year) order by z.corrected_at) before,
   jsonb_agg(jsonb_build_array(z.after_kind,z.after_year) order by z.corrected_at) after
   from public.collection_year_corrections z where z.owner_tenant_id=y.owner_tenant_id and z.package_id=y.package_id) x,
  public.collection_identity_assertions a join public.pilot_packages p on p.id=a.package_id
  join public.pilot_releases r on r.id=p.release_id where a.owner_tenant_id=y.owner_tenant_id and a.package_id=y.package_id;
 if chained is not true or not stock_internal.wine_year_ok(c)
 or o.canonical_payload is distinct from stock_internal.command_payload(o.owner_tenant_id,null,o.actor_id,c)
 or y.owner_tenant_id<>o.owner_tenant_id or y.actor_ref<>o.actor_id or y.corrected_at<>o.committed_at
 or c->'seen' is distinct from jsonb_build_object('vintageKind',y.before_kind,'vintageYear',y.before_year)
 or c-array['kind','bottleId','seen'] is distinct from jsonb_build_object('vintageKind',y.after_kind,'vintageYear',y.after_year)
 or not exists(select 1 from public.physical_bottles b join public.stock_lots l on l.id=b.lot_id
  where b.id=(c->>'bottleId')::uuid and l.package_id=y.package_id)
 -- An event without a movement is already refused.
 or exists(select 1 from public.stock_movements where operation_id=o.id) or exists(select 1 from public.receipts where operation_id=o.id)
 -- Bottles can be added later, and none ever goes.
 or (o.result->'bottles')::text !~ '^[1-9][0-9]{0,8}$' or (o.result->>'bottles')::bigint>
  (select count(*) from public.stock_lots l join public.physical_bottles b on b.lot_id=l.id where l.package_id=y.package_id)
 or o.result is distinct from jsonb_build_object('version',1,'operationKey',o.operation_key,'replayed',false,'command',c,'entryId',y.id,
  'state',null,'bottles',o.result->'bottles') then
  raise exception using errcode='23514',message='COLLECTION_YEAR_BINDING';end if;
end $$;
alter function stock_internal.check_operation(uuid) rename to check_operation_before_wine_years;
create function stock_internal.check_operation(p_id uuid) returns void language plpgsql volatile security definer set search_path='' as $$
declare o public.stock_operations%rowtype;
begin
 perform stock_internal.check_operation_before_wine_years(p_id);
 select * into o from public.stock_operations where id=p_id;
 if not found then return;end if;
 if o.kind='collection_year' then perform stock_internal.check_wine_year(o);
 elsif exists(select 1 from public.collection_year_corrections where operation_id=o.id) then
  raise exception using errcode='23514',message='COLLECTION_YEAR_BINDING';end if;
end $$;
create function stock_internal.wine_year_changed() returns trigger language plpgsql volatile security definer set search_path='' as $$
begin perform stock_internal.check_operation(new.operation_id);return null;end $$;
create constraint trigger collection_year_corrections_integrity after insert on public.collection_year_corrections
 deferrable initially deferred for each row execute function stock_internal.wine_year_changed();

-- The newest corrected year of each wine in the collections that the reader owns and may see, as personal_contexts shows them, by package:
-- {"<package_id>": {"vintage_kind", "vintage_year"}}. The views below run as their reader, who reads neither pilot_releases nor the
-- corrections. So each asks this, once in a query, and finds each wine in it. It is a function and not a policy on the table: "create
-- policy" also locks the tables of sign-in, files and live updates here, and waits for them.
create function public.corrected_years() returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_object_agg(n.package_id,jsonb_build_object('vintage_kind',n.after_kind,'vintage_year',n.after_year)) from (
  select distinct on (y.owner_tenant_id,y.package_id) y.package_id,y.after_kind,y.after_year from public.personal_contexts pc
   join public.collection_year_corrections y on y.owner_tenant_id=pc.id
   where pc.owner_actor_id=scope_internal.current_actor_id() and scope_internal.scope_visible(pc.id,null)
   order by y.owner_tenant_id,y.package_id,y.corrected_at desc) n $$;
-- Every view that names a wine to its owner: what was typed, with the corrected year. For a restaurant's row the "case" asks nothing more
-- than whether it has a venue. pilot_stock_summary, pilot_stock_live_bottles and pilot_read_losses only answer for a venue, so they stay
-- as they are.
create view public.collection_wines with(security_invoker=true,security_barrier=true) as
 select a.owner_tenant_id,a.package_id,coalesce(a.identity_snapshot||((select public.corrected_years())->a.package_id::text),a.identity_snapshot) identity_snapshot
 from public.collection_identity_assertions a;
create or replace view public.pilot_stock_bottles with(security_invoker=true,security_barrier=true) as
 select b.id bottle_id,b.owner_tenant_id,b.venue_id,b.lot_id,b.wine_id,l.package_id,b.captured_capacity_ml,
 b.remaining_ml,b.state_version,b.status,b.custody_location_id,c.name location_label,
 coalesce(case when b.venue_id is null then rl.identity_snapshot||((select public.corrected_years())->l.package_id::text) end,rl.identity_snapshot) identity_snapshot
 from public.physical_bottles b join public.stock_lots l on l.id=b.lot_id
 join public.receipt_line_dispositions d on d.id=l.origin_disposition_id join public.receipt_lines rl on rl.id=d.receipt_line_id
 join public.custody_locations c on c.id=b.custody_location_id where not b.retired;
create or replace view public.stock_cellar with(security_invoker=true,security_barrier=true) as
select l.id as lot_id,r.id as receipt_id,r.owner_tenant_id,r.venue_id,a.custody_location_id,
  l.package_id,l.package_volume_ml,
  coalesce(case when r.venue_id is null then rl.identity_snapshot||((select public.corrected_years())->l.package_id::text) end,rl.identity_snapshot) as identity_snapshot,
  l.condition_state,b.quantity as package_count,
  b.posting_version,r.received_at,r.source_ref
from public.stock_lots l join public.receipt_line_dispositions d on d.id=l.origin_disposition_id
join public.receipt_lines rl on rl.id=d.receipt_line_id join public.receipts r on r.id=rl.receipt_id
join public.stock_balances b on b.lot_id=l.id join public.stock_accounts a on a.id=b.account_id
where a.kind='available_sealed' and b.quantity>0;
create or replace view public.pilot_receipt_history with(security_invoker=true,security_barrier=true) as
 select r.id receipt_id,r.owner_tenant_id,r.venue_id,r.source_ref,r.received_at,r.corrects_receipt_id,
 rl.received_package_id package_id,rl.received_packages package_count,rl.package_volume_ml,
 coalesce(case when r.venue_id is null then rl.identity_snapshot||((select public.corrected_years())->rl.received_package_id::text) end,rl.identity_snapshot) identity_snapshot,
 (m.id is not null) reversed,m.occurred_at reversed_at,m.id correction_event_id
 from public.receipts r join public.receipt_lines rl on rl.receipt_id=r.id
 left join public.stock_movements m on m.receipt_id=r.id and m.kind='reverse';

-- As 0227 left it, with the line of a corrected year.
create or replace function member_internal.bottle_lines(b public.physical_bottles) returns table(n bigint,entry jsonb) language sql stable security definer set search_path='' as $$
 with lines as (
  select 0::bigint version,0 slot,r.received_at at,0 placed,r.id,jsonb_build_object('kind','added','count',l.received_packages,'place',member_internal.bottle_place(b.owner_tenant_id,r.destination_location_id),'note',r.source_ref) entry
  from public.stock_lots k join public.receipt_line_dispositions d on d.id=k.origin_disposition_id and d.owner_tenant_id=k.owner_tenant_id
   join public.receipt_lines l on l.id=d.receipt_line_id and l.owner_tenant_id=k.owner_tenant_id and l.venue_id is null
   join public.receipts r on r.id=l.receipt_id and r.owner_tenant_id=k.owner_tenant_id and r.venue_id is null
  where k.id=b.lot_id and k.owner_tenant_id=b.owner_tenant_id
  union all
  select x.version,0,e.recorded_at,0,e.id,jsonb_build_object('kind',e.event_kind,'version',x.version)||case when o.id is null then null
    when e.event_kind='open' then jsonb_build_object('preservation',x.command->'preservationMethod')
    when e.event_kind in ('pour','waste') then jsonb_build_object('amountMl',x.was-x.is_now,'remainingMl',x.is_now,'operationKey',o.operation_key,
     'undone',exists(select 1 from public.physical_stock_events u where u.reverses_event_id=e.id))||case e.event_kind when 'waste' then jsonb_build_object('reason',x.command->'reason') else '{}' end
    when e.event_kind='take_out' then jsonb_build_object('operationKey',o.operation_key,'undone',exists(select 1 from public.physical_stock_events u where u.reverses_event_id=e.id),'reason',x.command->'reason','note',x.command->'note')
    when e.event_kind='undo' and x.command->>'kind'='put_back' then jsonb_build_object('kind','put_back','undoes',e.reverses_event_id)
    when e.event_kind='undo' then jsonb_build_object('amountMl',x.is_now-x.was,'remainingMl',x.is_now,'undoes',e.reverses_event_id)
    when e.event_kind='close' then '{}'
    when e.event_kind='count' then jsonb_build_object('remainingMl',x.is_now)
    when e.event_kind='move' then jsonb_build_object('from',member_internal.bottle_place(b.owner_tenant_id,(e.before_state->>'custodyLocationId')::uuid),
     'to',member_internal.bottle_place(b.owner_tenant_id,(e.after_state->>'custodyLocationId')::uuid)) end
  from public.physical_stock_events e left join public.stock_operations o on o.id=e.operation_id and o.owner_tenant_id=b.owner_tenant_id and o.venue_id is null
   cross join lateral (select (e.after_state->>'stateVersion')::bigint version,(e.before_state->>'remainingMl')::integer was,(e.after_state->>'remainingMl')::integer is_now,o.canonical_payload->4 command) x
  where e.bottle_id=b.id
  union all
  select s.bottle_version,1,s.at,(s.kind='placed')::integer,s.event_id,jsonb_build_object('kind',s.kind,'version',s.bottle_version,'unitId',s.unit_id,'unitName',s.unit_name,'slotName',s.slot_name)
   ||case s.kind when 'left' then jsonb_build_object('reason',s.reason) else '{}' end
  from public.slot_events s where s.bottle_id=b.id),
 -- A correction raises no version and stands on every bottle that was there, so it goes by its time. The others keep their own order: one
 -- that the clock put before the line above it counts as no earlier than that.
 recorded as (select 0 later,row_number() over w k,max(l.at) over w moment,l.at,l.id,l.entry from lines l window w as (order by l.version,l.slot,l.at,l.placed,l.id)),
 years as (select 1,0::bigint,y.corrected_at,y.corrected_at,y.id,jsonb_build_object('kind','year','before',jsonb_build_object('vintageKind',y.before_kind,'vintageYear',y.before_year),'after',jsonb_build_object('vintageKind',y.after_kind,'vintageYear',y.after_year))
  from recorded r join public.stock_lots k on k.id=b.lot_id join public.collection_year_corrections y on y.owner_tenant_id=b.owner_tenant_id and y.package_id=k.package_id and y.corrected_at>r.at where r.entry->>'kind'='added')
 select row_number() over(order by l.moment,l.later,l.k,l.id),l.entry||jsonb_build_object('entryId',l.id,'at',member_internal.moment(l.at)) from (select * from recorded union all select * from years) l $$;

revoke all on public.collection_wines from public,anon,authenticated,service_role;
grant select on public.collection_wines to authenticated;
revoke all on function public.correct_personal_wine_year(uuid,jsonb),public.corrected_years(),stock_internal.vintage_begun(smallint,timestamptz),
 stock_internal.vintage_ok(jsonb,jsonb),stock_internal.wine_year_ok(jsonb),
 stock_internal.check_wine_year(public.stock_operations),
 stock_internal.check_operation_before_wine_years(uuid),stock_internal.check_operation(uuid),stock_internal.wine_year_changed()
 from public,anon,authenticated,service_role;
grant execute on function public.correct_personal_wine_year(uuid,jsonb),public.corrected_years() to authenticated;
notify pgrst,'reload schema';
