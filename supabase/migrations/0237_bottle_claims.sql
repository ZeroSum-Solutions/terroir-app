-- 0237: what an owner says of the past of a bottle: record_bottle_claim, for the Bottles lane (src/domains/pilot/bottles/port.ts). Additive:
-- one table, one function for the app. Requires 0236. Replaces bottle_lines of 0228, which gains the lines of the claims in the order of
-- `orderHistory` (rules.ts beside the port), and read_personal_bottle_history of 0212, which reads it.
--
-- A CLAIM is the owner's word: no stock, no slot, no other person's page and no other person's read comes from it. Each command is one row, and no
-- row ever changes. A correction and a taking back replace the row before them, and only one row can replace another. claim_id is the first row's
-- id, and holds the rows of one claim together. recorded_at rises within a claim, also when the clock went back, so it gives their order.
-- THE KEY is on the row, for each actor. So it outlives the profile, and a retry needs nothing else: the row says which command it was.
-- NO MEMBER NEEDED, as in 0212: no profile, no age, no consent, no allowance and no switch, because nobody else is shown any of it.
-- PAGES. The place to go on from is a row's id. A claim that was corrected since has another row, often with another date. Then the page goes
-- on from where the older row stood, which that row still says.
-- LOCKS: the account lock first and no other. The reference to the bottle waits for a stock command that runs on that bottle, and no stock
-- command asks for the account lock. No restaurant's bottle and nobody else's can be named, so no other person ever waits for this.
--
-- Refusals (SQLSTATE, message), in this order:
--   42501 SETUP_AUTH_REQUIRED, SETUP_ACTOR_DISABLED
--   22023 BOTTLES_REQUEST_INVALID
--   23505 BOTTLES_KEY_CONFLICT    this person used the key for another claim
--   42501 BOTTLES_NOT_FOUND       one answer for missing, somebody else's, a restaurant's, an archived collection and no grant
--   PT409 BOTTLES_CLAIM_CHANGED   corrected or taken back since, or no claim of this bottle
--   PT409 BOTTLES_CLAIMS_FULL     a hundred rows of this bottle say something
--   22023 BOTTLES_DATE_AHEAD      a date that has begun nowhere on earth
do $$begin
 if to_regprocedure('member_internal.event_standing(public.club_events,uuid)') is null then
  raise exception using errcode='55000',message='BOTTLE_CLAIMS_REQUIRES_0236';end if;
end $$;

-- A year, a month or a day, which exists.
create function member_internal.claim_date_ok(p text) returns boolean language sql immutable set search_path='' as $$
 select case when p ~ '^(1[89]|2[01])[0-9]{2}(-(0[1-9]|1[0-2]))?$' then true when p ~ '^(1[89]|2[01])[0-9]{2}-(0[1-9]|1[0-2])-[0-9]{2}$'
  then substr(p,9)::integer between 1 and extract(day from make_date(left(p,4)::integer,substr(p,6,2)::integer,1)+interval '1 month -1 day') else p is null end $$;
create table public.bottle_claims (
 entry_id uuid primary key default gen_random_uuid(),claim_id uuid not null,replaces uuid,bottle_id uuid not null,owner_tenant_id uuid not null,
 actor_id uuid not null references public.actors(id) on delete restrict,operation_key uuid not null,
 -- A row without a kind takes the claim back. said_when is as much of the date as the owner knows: a year, a month or a day.
 kind text check(kind in ('bought','gift','inherited','stored','inspected','other')),said_when text check(member_internal.claim_date_ok(said_when)),
 source text check(source in ('memory','paper','bottle','seller','someone','unknown')),confidence text check(confidence in ('sure','likely','unsure')),
 words text check(char_length(words) between 1 and 500),recorded_at timestamptz not null default clock_timestamp(),
 constraint bottle_claims_key_key unique(actor_id,operation_key),constraint bottle_claims_replaces_key unique(replaces),unique(entry_id,claim_id,bottle_id),
 foreign key(replaces,claim_id,bottle_id) references public.bottle_claims(entry_id,claim_id,bottle_id) on delete restrict,
 foreign key(bottle_id,owner_tenant_id) references public.physical_bottles(id,owner_tenant_id) on delete restrict,
 check((replaces is null)=(claim_id=entry_id)),
 check(case when kind is null then replaces is not null and num_nonnulls(said_when,source,confidence,words)=0 else num_nonnulls(source,confidence)=2 and (kind<>'other' or words is not null) end));
create index bottle_claims_bottle_idx on public.bottle_claims(bottle_id,owner_tenant_id);
create trigger bottle_claims_immutable before update or delete on public.bottle_claims for each row execute function member_internal.append_only();
alter table public.bottle_claims enable row level security;
revoke all on public.bottle_claims from public,anon,authenticated,service_role;

-- `claimCommandSchema`: exact keys, a date that exists, and words without a space at either end. "Something else" needs words.
create function member_internal.claim_command_ok(p jsonb) returns boolean language sql immutable set search_path='' as $$
 select coalesce(case when jsonb_typeof(p)<>'object' or not member_internal.id_ok(p->'bottleId') then false
  when p->>'kind'='take_back_claim' then member_internal.keys_are(p,array['kind','bottleId','entryId']) and member_internal.id_ok(p->'entryId')
  when case p->>'kind' when 'add_claim' then member_internal.keys_are(p,array['kind','bottleId','claim'])
    when 'correct_claim' then member_internal.keys_are(p,array['kind','bottleId','entryId','claim']) and member_internal.id_ok(p->'entryId') end
   then (select member_internal.keys_are(c,array['kind','when','source','confidence','words']) and c->>'kind' in ('bought','gift','inherited','stored','inspected','other')
     and c->>'source' in ('memory','paper','bottle','seller','someone','unknown') and c->>'confidence' in ('sure','likely','unsure')
     and case jsonb_typeof(c->'when') when 'null' then true when 'string' then member_internal.claim_date_ok(c->>'when') else false end
     and case jsonb_typeof(c->'words') when 'null' then c->>'kind'<>'other'
       when 'string' then member_internal.words_ok(c->>'words',500) and c->>'words' !~ replace('^[[:space:]_]|[[:space:]_]$','_',chr(65279)) else false end
    from (select p->'claim' c) x) end,false) $$;
-- What a row says, as `claimRow`, and the command that wrote it.
create function member_internal.claim_row(x public.bottle_claims) returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object('entryId',x.entry_id,'at',member_internal.moment(x.recorded_at),'said',jsonb_build_object('kind',x.kind,'when',x.said_when,'source',x.source,'confidence',x.confidence,'words',x.words)) $$;
create function member_internal.claim_command(x public.bottle_claims) returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object('kind',case when x.kind is null then 'take_back_claim' when x.replaces is null then 'add_claim' else 'correct_claim' end,'bottleId',x.bottle_id)
  ||case when x.replaces is null then '{}' else jsonb_build_object('entryId',x.replaces) end||case when x.kind is null then '{}' else jsonb_build_object('claim',member_internal.claim_row(x)->'said') end $$;

create function public.record_bottle_claim(p_operation_key uuid,p_command jsonb) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare a uuid;home uuid;bottle uuid;c jsonb:=p_command->'claim';was public.bottle_claims%rowtype;made public.bottle_claims%rowtype;said_at timestamptz;answer jsonb;
begin
 perform member_internal.lock_account();a:=member_internal.own_actor();
 if p_operation_key is null or not member_internal.claim_command_ok(p_command) then raise exception using errcode='22023',message='BOTTLES_REQUEST_INVALID';end if;
 bottle:=(p_command->>'bottleId')::uuid;
 answer:=jsonb_build_object('version',1,'operationKey',p_operation_key,'replayed',false,'command',p_command,'state',null);
 select x.* into made from public.bottle_claims x where x.actor_id=a and x.operation_key=p_operation_key;
 if found then
  if member_internal.claim_command(made)<>p_command then raise exception using errcode='23505',message='BOTTLES_KEY_CONFLICT';end if;
  return answer||jsonb_build_object('entryId',made.entry_id,'replayed',true);
 end if;
 select b.tenant_id into home from member_internal.own_bottle(a,bottle) b;
 if not found then raise exception using errcode='42501',message='BOTTLES_NOT_FOUND';end if;
 if p_command->>'kind'<>'add_claim' then
  select x.* into was from public.bottle_claims x where x.entry_id=(p_command->>'entryId')::uuid and x.bottle_id=bottle and x.kind is not null
   and not exists(select 1 from public.bottle_claims y where y.replaces=x.entry_id);
  if not found then raise exception using errcode='PT409',message='BOTTLES_CLAIM_CHANGED';end if;
 end if;
 said_at:=clock_timestamp();
 if c is not null then
  if (select count(*) from public.bottle_claims x where x.bottle_id=bottle and x.kind is not null)>=100 then raise exception using errcode='PT409',message='BOTTLES_CLAIMS_FULL';end if;
  if c->>'when'>left(to_char((said_at at time zone 'UTC')+interval '14 hours','YYYY-MM-DD'),char_length(c->>'when')) collate "C" then
   raise exception using errcode='22023',message='BOTTLES_DATE_AHEAD';end if;
 end if;
 made.entry_id:=gen_random_uuid();
 insert into public.bottle_claims(entry_id,claim_id,replaces,bottle_id,owner_tenant_id,actor_id,operation_key,kind,said_when,source,confidence,words,recorded_at)
  values(made.entry_id,coalesce(was.claim_id,made.entry_id),was.entry_id,bottle,home,a,p_operation_key,c->>'kind',c->>'when',c->>'source',c->>'confidence',c->>'words',
   greatest(said_at,was.recorded_at+interval '1 microsecond'));
 return answer||jsonb_build_object('entryId',made.entry_id);
end $$;

-- As in 0228, with the claims. A claim stands where its date begins in UTC, one without a date before everything, and none later than the moment
-- its owner first gave that date. A row that was corrected keeps its place too, as `replaced`, for a page that ended on it; its entry is null.
drop function member_internal.bottle_lines(public.physical_bottles);
create function member_internal.bottle_lines(b public.physical_bottles) returns table(n bigint,id uuid,replaced boolean,entry jsonb) language sql stable security definer set search_path='' as $$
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
  from recorded r join public.stock_lots k on k.id=b.lot_id join public.collection_year_corrections y on y.owner_tenant_id=b.owner_tenant_id and y.package_id=k.package_id and y.corrected_at>r.at where r.entry->>'kind'='added'),
 told as (select x.entry_id,x.recorded_at,x.claim_id,char_length(x.said_when) known,coalesce((x.said_when||substr('0000-01-01',char_length(x.said_when)+1))::timestamp at time zone 'UTC','-infinity') begins,
   min(x.recorded_at) over(partition by x.claim_id,x.said_when) given,member_internal.claim_row(x) says,y.kind is null ended,y.recorded_at ended_at
  from public.bottle_claims x left join public.bottle_claims y on y.replaces=x.entry_id where x.bottle_id=b.id and x.kind is not null),
 claims as (select -1,row_number() over(order by x.begins,coalesce(x.known,0),x.recorded_at,x.entry_id),least(x.begins,x.given),x.recorded_at,x.entry_id,case when x.ended then x.says||jsonb_build_object('kind','claim',
   'takenBackAt',member_internal.moment(x.ended_at),'earlier',(select coalesce(jsonb_agg(y.says order by y.recorded_at),'[]') from told y where y.claim_id=x.claim_id and y.recorded_at<x.recorded_at)) end from told x)
 select row_number() over(order by l.moment,l.later,l.k,l.id),l.id,l.later<0 and l.entry is null,l.entry||jsonb_build_object('entryId',l.id,'at',member_internal.moment(l.at))
 from (select * from recorded union all select * from years union all select * from claims) l $$;

create or replace function public.read_personal_bottle_history(p_bottle_id uuid,p_after text default null) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare a uuid;b public.physical_bottles%rowtype;serves boolean;lines jsonb[];after_n integer;known boolean;answer jsonb;
begin
 a:=member_internal.own_actor();
 if p_bottle_id is null or (p_after is not null and not member_internal.id_ok(to_jsonb(p_after))) then raise exception using errcode='22023',message='BOTTLES_REQUEST_INVALID';end if;
 -- The same terms as in read_storage. One answer for a bottle that is missing, somebody else's or a restaurant's.
 select x.* into b from public.physical_bottles x where x.id=p_bottle_id and x.venue_id is null;
 select g.can_service into serves from public.personal_contexts c join public.tenants t on t.id=c.id and t.archived_at is null
  join public.scope_grants g on g.tenant_id=c.id and g.actor_id=c.owner_actor_id and g.scope_kind='personal' and g.can_manage_collection and g.revoked_at is null
  where c.id=b.owner_tenant_id and c.owner_actor_id=a;
 if not found then raise exception using errcode='42501',message='BOTTLES_NOT_FOUND';end if;
 with l as materialized(select * from member_internal.bottle_lines(b)) select array_agg(l.entry order by l.n) filter(where not l.replaced),
  count(*) filter(where not l.replaced and l.n<=(select x.n from l x where x.id=p_after::uuid)),p_after is null or bool_or(l.id=p_after::uuid) into lines,after_n,known from l;
 -- Each stock event raises the version by one, from 1 on. A gap means that a line is missing. A slot event has no such number, so one
 -- that was lost can't be seen here. The version of a bottle that is gone can be past its last event, never before it.
 if (select coalesce(min((e.after_state->>'stateVersion')::bigint),1)<>1 or count(*)<>coalesce(max((e.after_state->>'stateVersion')::bigint),0) or count(*)<>count(distinct e.after_state->>'stateVersion') or case when b.retired then count(*)>b.state_version else count(*)<>b.state_version end
   from public.physical_stock_events e where e.bottle_id=b.id)
  or (select x.entry->>'kind' from unnest(lines) with ordinality x(entry,n) where x.entry->>'kind'<>'claim' order by x.n limit 1) is distinct from 'added' or array_position(lines,null) is not null then
  raise exception using errcode='XX000',message='BOTTLE_HISTORY_INCOMPLETE';end if;
 -- What was recorded is only ever added, and never before a line that is there. So the last line of a page is the place to go on from, and for
 -- a claim that was corrected since it is the place of the row that the page showed.
 if not known then raise exception using errcode='22023',message='BOTTLES_REQUEST_INVALID';end if;
 select jsonb_build_object('bottle',jsonb_build_object('bottleId',b.id,
    'wine',jsonb_build_object('producerName',m.name,'wineName',w.name,'vintageKind',r.vintage_kind,'vintageYear',r.vintage_year),
    'capacityMl',b.captured_capacity_ml,'state',jsonb_build_object('status',b.status,'remainingMl',b.remaining_ml,'version',b.state_version),'gone',b.retired,'canService',serves,
    'place',member_internal.bottle_place(b.owner_tenant_id,b.custody_location_id),'slot',member_internal.bottle_spot(b.id)-array['row','column','place'],
    'page',(select jsonb_build_object('wineId',p.wine_id,'editionId',p.edition_id) from member_internal.linked_wine(b.owner_tenant_id,r.id) p)),
   'sameWine',(select count(*) from public.physical_bottles x where x.owner_tenant_id=b.owner_tenant_id and x.wine_id=b.wine_id and x.venue_id is null)) into strict answer
  from public.stock_lots l join public.pilot_packages k on k.id=l.package_id join public.pilot_releases r on r.id=k.release_id join public.pilot_wines w on w.id=r.wine_id
   join public.pilot_producers m on m.id=w.producer_id where l.id=b.lot_id;
 return answer||jsonb_build_object('rows',to_jsonb(lines[after_n+1:after_n+100]),'next',case when cardinality(lines)>after_n+100 then lines[after_n+100]->>'entryId' end);
end $$;

revoke all on function member_internal.claim_date_ok(text),member_internal.claim_command_ok(jsonb),member_internal.claim_row(public.bottle_claims),member_internal.claim_command(public.bottle_claims),member_internal.bottle_lines(public.physical_bottles),
 public.record_bottle_claim(uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.record_bottle_claim(uuid,jsonb) to authenticated;
notify pgrst,'reload schema';
