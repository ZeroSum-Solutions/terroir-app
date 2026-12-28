-- 0210: maps of a person's own racks, fridges and bins, and which bottle is in which slot. The contract is
-- src/domains/pilot/storage/port.ts and the grid rules are in rules.ts beside it. This has the tables and the commands. The reads
-- (read_storage) come in the next migration of this lane.
-- Additive. Requires 0209.
--
-- A map says where a sealed bottle of a personal cellar is, and changes no stock. When the ledger moves, opens, finishes or
-- retires a bottle, a trigger empties its slot in the same transaction. Nothing puts one back by itself.
--
-- Locks: lock_linker (the account, the gate for grants, the caller), the grant and the cellar as the collection takes them, the
-- bottles in order of id, the unit, its photos. Everything that writes a personal cellar holds the cellar, so two storage
-- commands, or a storage and a stock command, wait for each other. The trigger runs with its bottle locked and takes the slot.
--
-- Refusals: the codes of STORAGE_REFUSALS, and those of assert_can_act and attach_media. `arrange` gives the bottle as DETAIL.
do $$begin
 if to_regprocedure('member_internal.lock_linker()') is null then
  raise exception using errcode='55000',message='STORAGE_MAPS_REQUIRES_0209';end if;
end $$;

-- 1. The shape of a request. Each answers false, never an error, whatever it is given.
create function member_internal.whole_between(p jsonb,p_least integer,p_most integer) returns boolean language sql immutable set search_path='' as $$
 select coalesce(case when jsonb_typeof(p)='number' and p::text ~ '^-?(0|[1-9][0-9]{0,4})$' then p::text::integer between p_least and p_most else false end,false) $$;
create function member_internal.id_ok(p jsonb) returns boolean language sql immutable set search_path='' as $$
 select coalesce(p::text ~ '^"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}"$',false) $$;
-- An object with these keys, all of them and no other.
create function member_internal.has_keys(p jsonb,p_keys text[]) returns boolean language sql immutable set search_path='' as $$
 select coalesce(case when jsonb_typeof(p)='object' then p ?& p_keys and p-p_keys='{}' else false end,false) $$;

-- The rows of a unit, or with p_change the rows of a change, which say what each was before.
create function member_internal.grid_ok(p jsonb,p_change boolean) returns boolean language plpgsql immutable set search_path='' as $$
declare r jsonb;gap jsonb;last integer;slots integer:=0;used jsonb:='[]';
begin
 if jsonb_typeof(p) is distinct from 'array' then return false;end if;
 if jsonb_array_length(p) not between 1 and 40 then return false;end if;
 for r in select x from jsonb_array_elements(p) x loop
  if not member_internal.has_keys(r,array['columns','holds','pile','missing','height']||case when p_change then array['from'] else '{}'::text[] end) then return false;end if;
  if jsonb_typeof(r->'pile')<>'boolean' or jsonb_typeof(r->'missing')<>'array' or not member_internal.whole_between(r->'columns',1,40)
   or not member_internal.whole_between(r->'height',2,100) then return false;end if;
  if not member_internal.whole_between(r->'holds',case when (r->'pile')::boolean then 2 else 1 end,case when (r->'pile')::boolean then 100 else 3 end)
   or jsonb_array_length(r->'missing')>=(r->'columns')::integer then return false;end if;
  last:=0;
  for gap in select x from jsonb_array_elements(r->'missing') x loop
   if not member_internal.whole_between(gap,last+1,(r->'columns')::integer) then return false;end if;
   last:=gap::integer;
  end loop;
  slots:=slots+((r->'columns')::integer-jsonb_array_length(r->'missing'))*(r->'holds')::integer;
  if p_change and r->'from'<>'null' then
   if not member_internal.has_keys(r->'from',array['row','shift']) then return false;end if;
   if not member_internal.whole_between(r#>'{from,row}',1,40) or not member_internal.whole_between(r#>'{from,shift}',-39,39) or used @> (r#>'{from,row}') then return false;end if;
   used:=used||(r#>'{from,row}');
  end if;
 end loop;
 return slots<=1200;
end $$;

-- Four corners, clockwise from the top left, each a turn of at least 2% by 2% of the photo.
create function member_internal.corners_ok(p jsonb) returns boolean language plpgsql immutable set search_path='' as $$
begin
 if jsonb_typeof(p) is distinct from 'array' then return false;end if;
 if jsonb_array_length(p)<>4 or exists(select 1 from jsonb_array_elements(p) c where not member_internal.has_keys(c,array['x','y'])
  or not member_internal.whole_between(c->'x',-10000,20000) or not member_internal.whole_between(c->'y',-10000,20000)) then return false;end if;
 return (select bool_and((n.x-c.x)*(l.y-n.y)-(n.y-c.y)*(l.x-n.x)>=40000) from generate_series(0,3) i
  cross join lateral (select (p#>>array[i::text,'x'])::bigint x,(p#>>array[i::text,'y'])::bigint y) c
  cross join lateral (select (p#>>array[((i+1)%4)::text,'x'])::bigint x,(p#>>array[((i+1)%4)::text,'y'])::bigint y) n
  cross join lateral (select (p#>>array[((i+2)%4)::text,'x'])::bigint x,(p#>>array[((i+2)%4)::text,'y'])::bigint y) l);
end $$;

-- A slot: its row, its column, and its place from the front, or null in a pile.
create function member_internal.address_ok(p jsonb) returns boolean language sql immutable set search_path='' as $$
 select member_internal.whole_between(p->'row',1,40) and member_internal.whole_between(p->'column',1,40) and coalesce(p->'place'='null' or member_internal.whole_between(p->'place',1,3),false) $$;

create function member_internal.storage_command_ok(p jsonb) returns boolean language plpgsql immutable set search_path='' as $$
declare k text;m jsonb;said constant text[]:=array['name','look','placeId','photo','rows'];
begin
 if jsonb_typeof(p) is distinct from 'object' or jsonb_typeof(p->'kind') is distinct from 'string' then return false;end if;
 k:=p->>'kind';
 if not member_internal.has_keys(p,array['kind']||case k when 'create_unit' then said when 'change_unit' then said||array['unitId','expectedVersion','takesOut']
  when 'delete_unit' then array['unitId','expectedVersion','takesOut'] when 'arrange' then array['unitId','expectedVersion','moves'] end) then return false;end if;
 if k<>'create_unit' then
  if not member_internal.id_ok(p->'unitId') or jsonb_typeof(p->'expectedVersion')<>'number' or p->>'expectedVersion' !~ '^[1-9][0-9]{0,15}$' then return false;end if;
  if (p->>'expectedVersion')::bigint>9007199254740990 then return false;end if;
 end if;
 if k in ('change_unit','delete_unit') and not member_internal.whole_between(p->'takesOut',0,1200) then return false;end if;
 if k in ('create_unit','change_unit') then
  if jsonb_typeof(p->'name')<>'string' or not stock_internal.venue_place_name(p->>'name') or char_length(p->>'name')>80
   or jsonb_typeof(p->'look')<>'string' or p->>'look' not in ('rack','diamond','fridge','case','other') or not member_internal.id_ok(p->'placeId')
   or not member_internal.grid_ok(p->'rows',k='change_unit') then return false;end if;
  if p->'photo'<>'null' then
   if not member_internal.has_keys(p->'photo',array['mediaId','description','corners']) or not member_internal.id_ok(p#>'{photo,mediaId}') then return false;end if;
   if p#>'{photo,description}'<>'null' and (jsonb_typeof(p#>'{photo,description}')<>'string' or not member_internal.photo_text_ok(p#>>'{photo,description}')) then return false;end if;
   if p#>'{photo,corners}'<>'null' and not member_internal.corners_ok(p#>'{photo,corners}') then return false;end if;
  end if;
 end if;
 if k<>'arrange' then return true;end if;
 if jsonb_typeof(p->'moves')<>'array' then return false;end if;
 if jsonb_array_length(p->'moves') not between 1 and 100 then return false;end if;
 for m in select x from jsonb_array_elements(p->'moves') x loop
  if not member_internal.has_keys(m,array['bottleId','from','to']) then return false;end if;
  if not member_internal.id_ok(m->'bottleId') or (m->'from'='null' and m->'to'='null') then return false;end if;
  if m->'from'<>'null' then
   if not member_internal.has_keys(m->'from',array['unitId','row','column','place']) or not member_internal.id_ok(m#>'{from,unitId}') or not member_internal.address_ok(m->'from') then return false;end if;
   -- Only this unit's own bottles are taken out, and a move goes somewhere.
   if m#>'{from,unitId}'=p->'unitId' then if (m->'from')-'unitId'=m->'to' then return false;end if;
   elsif m->'to'='null' then return false;end if;
  end if;
  if m->'to'<>'null' then
   if not member_internal.has_keys(m->'to',array['row','column','place']) or not member_internal.address_ok(m->'to') then return false;end if;
  end if;
 end loop;
 -- No bottle twice, and no two bottles from or to one numbered slot.
 return (select count(distinct x->'bottleId')=count(*) and count(distinct x->'to') filter(where x#>'{to,place}'<>'null')=count(*) filter(where x#>'{to,place}'<>'null')
  and count(distinct x->'from') filter(where x#>'{from,place}'<>'null')=count(*) filter(where x#>'{from,place}'<>'null') from jsonb_array_elements(p->'moves') x);
end $$;

-- 2. The grid: hasSlot and slotName of rules.ts.
create function member_internal.has_slot(p_rows jsonb,p_row integer,p_column integer,p_place integer) returns boolean language sql immutable set search_path='' as $$
 select coalesce(p_row>=1 and p_column between 1 and (r->>'columns')::integer and not r->'missing' @> to_jsonb(p_column)
  and case when (r->>'pile')::boolean then p_place is null else p_place between 1 and (r->>'holds')::integer end,false) from (select p_rows->(p_row-1) r) x $$;
create function member_internal.slot_name(p_rows jsonb,p_row integer,p_column integer,p_place integer) returns text language sql immutable set search_path='' as $$
 select 'Row '||p_row||', column '||p_column||coalesce(', '||case when (r->>'pile')::boolean then null when r->>'holds'='2' then (array['front','back'])[p_place]
  when r->>'holds'='3' then (array['front','middle','back'])[p_place] end,'') from (select p_rows->(p_row-1) r) x $$;

-- 3. The tables.
create table public.storage_units (
 unit_id uuid primary key default gen_random_uuid(),
 owner_tenant_id uuid not null references public.personal_contexts(id) on delete restrict,
 place_id uuid not null,
 version bigint not null default 1 check(version between 1 and 9007199254740991),
 name text not null check(stock_internal.venue_place_name(name) and char_length(name)<=80),
 look text not null check(look in ('rack','diamond','fridge','case','other')),
 rows jsonb not null check(member_internal.grid_ok(rows,false)),
 -- The photo that the corners were set on. Media may have deleted it since, so it is no foreign key.
 photo_id uuid,
 corners jsonb check(corners is null or (photo_id is not null and member_internal.corners_ok(corners))),
 made_at timestamptz not null default clock_timestamp(),
 unique(unit_id,owner_tenant_id),
 foreign key(place_id,owner_tenant_id) references public.custody_locations(id,tenant_id) on delete restrict
);
create index storage_units_owner_idx on public.storage_units(owner_tenant_id,made_at,unit_id);
create index storage_units_place_idx on public.storage_units(place_id,owner_tenant_id);

create table public.slot_placements (
 bottle_id uuid primary key,
 owner_tenant_id uuid not null,
 unit_id uuid not null,
 row_number integer not null,
 column_number integer not null,
 -- In a pile only a number that no other bottle in it has. Nobody is told it.
 place_number integer not null,
 -- Deferrable, so that one update can give a whole unit new numbers.
 unique(unit_id,row_number,column_number,place_number) deferrable initially immediate,
 foreign key(bottle_id,owner_tenant_id) references public.physical_bottles(id,owner_tenant_id) on delete restrict,
 foreign key(unit_id,owner_tenant_id) references public.storage_units(unit_id,owner_tenant_id) on delete restrict
);

create table public.slot_events (
 event_id uuid primary key default gen_random_uuid(),
 bottle_id uuid not null,
 owner_tenant_id uuid not null,
 kind text not null check(kind in ('placed','left')),
 -- As they were then. The unit may be gone.
 unit_id uuid not null,
 unit_name text not null,
 slot_name text not null,
 reason text check(reason in ('owner','unit_changed','unit_deleted','moved','opened','finished','retired')),
 bottle_version bigint not null,
 at timestamptz not null,
 check((kind='placed')=(reason is null)),
 foreign key(bottle_id,owner_tenant_id) references public.physical_bottles(id,owner_tenant_id) on delete restrict
);
create index slot_events_bottle_idx on public.slot_events(bottle_id,at,kind);
create trigger slot_events_immutable before update or delete on public.slot_events for each row execute function stock_internal.immutable_history();

-- 4. Leaving a slot. Each event is later than the bottle's one before it, also when the server's clock went back.
create function member_internal.leave_slots(p_bottles uuid[],p_reason text,p_at timestamptz) returns void
language sql volatile security definer set search_path='' as $$
 with gone as (delete from public.slot_placements s where s.bottle_id=any(p_bottles) returning s.*)
 insert into public.slot_events(bottle_id,owner_tenant_id,kind,unit_id,unit_name,slot_name,reason,bottle_version,at)
 select g.bottle_id,g.owner_tenant_id,'left',g.unit_id,u.name,member_internal.slot_name(u.rows,g.row_number,g.column_number,g.place_number),p_reason,b.state_version,
  greatest(p_at,(select max(e.at)+interval '1 microsecond' from public.slot_events e where e.bottle_id=g.bottle_id))
 from gone g join public.storage_units u on u.unit_id=g.unit_id join public.physical_bottles b on b.id=g.bottle_id $$;

create function member_internal.empty_slot() returns trigger language plpgsql volatile security definer set search_path='' as $$
begin
 perform member_internal.leave_slots(array[new.id],case when new.retired then 'retired' when new.status='closed' then 'finished' when new.status<>'sealed' then 'opened' else 'moved' end,clock_timestamp());
 return null;
end $$;
-- Only personal cellars have maps. A pour names the status too, so the values are compared.
create trigger physical_bottles_empty_slot_trg after update on public.physical_bottles for each row
 when (new.venue_id is null and (old.custody_location_id,old.status,old.retired) is distinct from (new.custody_location_id,new.status,new.retired))
 execute function member_internal.empty_slot();

-- Where a bottle is now, or null. The caller has asked whose it is.
create function member_internal.bottle_spot(p_bottle_id uuid) returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('unitId',u.unit_id,'unitName',u.name,'slotName',member_internal.slot_name(u.rows,s.row_number,s.column_number,s.place_number),'row',s.row_number,'column',s.column_number,
  'place',case when (u.rows#>>array[(s.row_number-1)::text,'pile'])::boolean then null else s.place_number end)
 from public.slot_placements s join public.storage_units u on u.unit_id=s.unit_id where s.bottle_id=p_bottle_id $$;

-- slotAfter of rules.ts for every bottle in a unit: its new slot, or nulls when it loses it. The places in a pile count from 1 again.
create function member_internal.slots_after(p_unit_id uuid,p_rows jsonb) returns table(bottle_id uuid,row_number integer,column_number integer,place_number integer,too_many boolean)
language sql stable security definer set search_path='' as $$
 select x.bottle_id,case when x.stays then x.r end,case when x.stays then x.c end,
  case when x.stays then case when x.pile then x.n else x.place_number end end,x.stays and x.pile and x.n>(x.x->>'holds')::integer
 from (select s.bottle_id,s.place_number,a.x,a.r,a.c,a.pile,row_number() over(partition by a.r,a.c order by s.place_number)::integer n,
   coalesce((a.pile or not (u.rows#>>array[(s.row_number-1)::text,'pile'])::boolean) and member_internal.has_slot(p_rows,a.r,a.c,case when a.pile then null else s.place_number end),false) stays
  from public.slot_placements s join public.storage_units u on u.unit_id=s.unit_id
   left join lateral (select e.x,e.i::integer r,s.column_number+(e.x#>>'{from,shift}')::integer c,(e.x->>'pile')::boolean pile
    from jsonb_array_elements(p_rows) with ordinality e(x,i) where (e.x#>>'{from,row}')::integer=s.row_number) a on true
  where s.unit_id=p_unit_id) x $$;

-- 5. The commands.
create function member_internal.assert_storage_place(p_tenant_id uuid,p_place_id uuid) returns void language plpgsql stable security definer set search_path='' as $$
begin
 if not exists(select 1 from public.custody_locations l where l.id=p_place_id and l.tenant_id=p_tenant_id and l.venue_id is null and l.active) then
  raise exception using errcode='42501',message='STORAGE_NOT_FOUND';end if;
end $$;

-- `arrange`, for a unit that is locked: all of it or nothing.
create function member_internal.arrange_bottles(u public.storage_units,p_moves jsonb,p_at timestamptz) returns void language plpgsql volatile security definer set search_path='' as $$
declare m jsonb;b public.physical_bottles%rowtype;spot jsonb;place integer;
begin
 if exists(select 1 from jsonb_array_elements(p_moves) x where x->'to'<>'null' and not member_internal.has_slot(u.rows,(x#>>'{to,row}')::integer,(x#>>'{to,column}')::integer,(x#>>'{to,place}')::integer)) then
  raise exception using errcode='22023',message='STORAGE_REQUEST_INVALID';end if;
 for m in select x from jsonb_array_elements(p_moves) with ordinality l(x,n) order by n loop
  select * into b from public.physical_bottles x where x.id=(m->>'bottleId')::uuid and x.owner_tenant_id=u.owner_tenant_id and not x.retired;
  if not found then raise exception using errcode='42501',message='STORAGE_NOT_FOUND',detail=m->>'bottleId';end if;
  spot:=member_internal.bottle_spot(b.id)-array['unitName','slotName'];
  if coalesce(spot,'null')<>m->'from' then raise exception using errcode='PT409',message='STORAGE_BOTTLE_MOVED',detail=b.id::text;end if;
  if m->'to'<>'null' then
   if b.status<>'sealed' then raise exception using errcode='PT409',message='STORAGE_BOTTLE_NOT_SEALED',detail=b.id::text;end if;
   if b.custody_location_id<>u.place_id then raise exception using errcode='PT409',message='STORAGE_BOTTLE_ELSEWHERE',detail=b.id::text;end if;
  end if;
 end loop;
 perform member_internal.leave_slots(array(select (x->>'bottleId')::uuid from jsonb_array_elements(p_moves) x),'owner',p_at);
 for m in select x from jsonb_array_elements(p_moves) with ordinality l(x,n) where x->'to'<>'null' order by n loop
  -- The place that was asked for, or in a pile the first free one.
  select min(n) into place from generate_series(coalesce((m#>>'{to,place}')::integer,1),coalesce((m#>>'{to,place}')::integer,(u.rows#>>array[((m#>>'{to,row}')::integer-1)::text,'holds'])::integer)) n
   where not exists(select 1 from public.slot_placements s where s.unit_id=u.unit_id and s.row_number=(m#>>'{to,row}')::integer and s.column_number=(m#>>'{to,column}')::integer and s.place_number=n);
  if place is null then raise exception using errcode='PT409',message='STORAGE_SLOT_TAKEN';end if;
  insert into public.slot_placements(bottle_id,owner_tenant_id,unit_id,row_number,column_number,place_number)
   values((m->>'bottleId')::uuid,u.owner_tenant_id,u.unit_id,(m#>>'{to,row}')::integer,(m#>>'{to,column}')::integer,place);
  -- One moment for the "left" and the "placed" of a move.
  insert into public.slot_events(bottle_id,owner_tenant_id,kind,unit_id,unit_name,slot_name,bottle_version,at)
   select x.id,x.owner_tenant_id,'placed',u.unit_id,u.name,member_internal.slot_name(u.rows,(m#>>'{to,row}')::integer,(m#>>'{to,column}')::integer,place),x.state_version,
    greatest(p_at,(select max(e.at)+case when m->'from'='null' then interval '1 microsecond' else interval '0' end from public.slot_events e where e.bottle_id=x.id))
   from public.physical_bottles x where x.id=(m->>'bottleId')::uuid;
 end loop;
end $$;

create function public.run_storage_command(p_tenant_id uuid,p_operation_key uuid,p_command jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare a uuid;k text:=p_command->>'kind';request jsonb:=jsonb_build_object('tenantId',p_tenant_id,'command',p_command);prior jsonb;u public.storage_units%rowtype;moment timestamptz;
 photo jsonb:=nullif(p_command->'photo','null');marked jsonb:=nullif(p_command#>'{photo,corners}','null');leaving uuid[];staying integer;too_many boolean;
begin
 if p_tenant_id is null or p_operation_key is null or not member_internal.storage_command_ok(p_command) then raise exception using errcode='22023',message='STORAGE_REQUEST_INVALID';end if;
 a:=member_internal.lock_linker();
 if a is null then
  -- Also when the account was turned off during the wait: then this says so.
  perform member_internal.own_actor();
  raise exception using errcode='42501',message='STORAGE_CELLAR_CLOSED';
 end if;
 begin
  perform stock_internal.lock_physical_scope(p_tenant_id,null,'collection');
 exception when insufficient_privilege then raise exception using errcode='42501',message='STORAGE_CELLAR_CLOSED';end;
 prior:=member_internal.replay('STORAGE',a,'storage_map',p_operation_key,request);
 if prior is not null then return prior;end if;
 if k='create_unit' then
  perform member_internal.assert_can_act(a,'storage_map',null);
  perform member_internal.assert_storage_place(p_tenant_id,(p_command->>'placeId')::uuid);
  if (select count(*) from public.storage_units x where x.owner_tenant_id=p_tenant_id)>=100 then raise exception using errcode='PT409',message='STORAGE_TOO_MANY_UNITS';end if;
  insert into public.storage_units(owner_tenant_id,place_id,name,look,rows,photo_id,corners)
   values(p_tenant_id,(p_command->>'placeId')::uuid,p_command->>'name',p_command->>'look',p_command->'rows',(photo->>'mediaId')::uuid,marked) returning * into u;
 else
  perform 1 from public.physical_bottles b where b.owner_tenant_id=p_tenant_id and (b.id in (select s.bottle_id from public.slot_placements s where k<>'arrange' and s.unit_id=(p_command->>'unitId')::uuid)
   or b.id in (select (m->>'bottleId')::uuid from jsonb_array_elements(p_command->'moves') m)) order by b.id for share;
  select * into u from public.storage_units x where x.unit_id=(p_command->>'unitId')::uuid and x.owner_tenant_id=p_tenant_id for update;
  if not found then raise exception using errcode='42501',message='STORAGE_NOT_FOUND';end if;
  if k='change_unit' then perform member_internal.assert_can_act(a,'storage_map',null);end if;
  if u.version<>(p_command->>'expectedVersion')::bigint then raise exception using errcode='PT409',message='STORAGE_UNIT_STALE';end if;
 end if;
 moment:=clock_timestamp();
 if k='change_unit' then
  if exists(select 1 from jsonb_array_elements(p_command->'rows') r where (r#>>'{from,row}')::integer>jsonb_array_length(u.rows)) then raise exception using errcode='22023',message='STORAGE_REQUEST_INVALID';end if;
  if u.place_id<>(p_command->>'placeId')::uuid then perform member_internal.assert_storage_place(p_tenant_id,(p_command->>'placeId')::uuid);end if;
  select coalesce(array_agg(n.bottle_id) filter(where n.row_number is null),'{}'),count(n.row_number),coalesce(bool_or(n.too_many),false) into leaving,staying,too_many
   from member_internal.slots_after(u.unit_id,p_command->'rows') n;
  if too_many then raise exception using errcode='PT409',message='STORAGE_PILE_TOO_SMALL';end if;
  if cardinality(leaving)<>(p_command->>'takesOut')::integer then raise exception using errcode='PT409',message='STORAGE_COUNT_CHANGED';end if;
  if staying>0 and u.place_id<>(p_command->>'placeId')::uuid then raise exception using errcode='PT409',message='STORAGE_PLACE_IN_USE';end if;
  perform member_internal.leave_slots(leaving,'unit_changed',moment);
  update public.slot_placements s set row_number=n.row_number,column_number=n.column_number,place_number=n.place_number
   from member_internal.slots_after(u.unit_id,p_command->'rows') n where s.bottle_id=n.bottle_id;
  update public.storage_units x set version=x.version+1,name=p_command->>'name',look=p_command->>'look',place_id=(p_command->>'placeId')::uuid,photo_id=(photo->>'mediaId')::uuid,corners=marked,
   rows=(select jsonb_agg(r-'from' order by n) from jsonb_array_elements(p_command->'rows') with ordinality l(r,n)) where x.unit_id=u.unit_id;
 elsif k='delete_unit' then
  leaving:=array(select s.bottle_id from public.slot_placements s where s.unit_id=u.unit_id);
  if cardinality(leaving)<>(p_command->>'takesOut')::integer then raise exception using errcode='PT409',message='STORAGE_COUNT_CHANGED';end if;
  perform member_internal.leave_slots(leaving,'unit_deleted',moment);
  perform member_internal.detach_media('storage_unit',u.unit_id);
  delete from public.storage_units x where x.unit_id=u.unit_id;
 elsif k='arrange' then
  perform member_internal.arrange_bottles(u,p_command->'moves',moment);
 end if;
 if k in ('create_unit','change_unit') then
  -- `u` still has the photo from before a change. As the one that was seen, it goes when it isn't this one.
  perform member_internal.attach_media(a,'storage_unit',u.unit_id,jsonb_build_object('photos',case when photo is null then '[]' else jsonb_build_array(photo-'corners') end,
   'shown',case when k='create_unit' or u.photo_id is null then '[]' else jsonb_build_array(u.photo_id) end));
 end if;
 return member_internal.remember(a,'storage_map',p_operation_key,request,jsonb_build_object('version',1,'operationKey',p_operation_key,'kind',k,'unitId',u.unit_id,
  'unitVersion',case k when 'delete_unit' then null when 'change_unit' then u.version+1 else u.version end));
end $$;

insert into public.write_allowances(action,hourly) values('storage_map',60);

-- 6. 0208's with storage units.
create or replace function member_internal.can_see(p_viewer uuid,p_kind text,p_item uuid) returns boolean
language plpgsql stable security definer set search_path='' as $$
begin
 if p_kind='member_profile' then
  return not member_internal.is_hidden(p_kind,p_item) and (
   coalesce((select p.actor_id=p_viewer and (member_internal.standing(p.member_id)).joined from public.member_profiles p where p.member_id=p_item),false)
   or coalesce(member_internal.profile_access(p_viewer,p_item)='full',false));
 end if;
 -- Everyone, while the page itself stands. One that was merged is gone: a lane asks wine_now first.
 if p_kind='wine_page' then return exists(select 1 from member_internal.wine_now(p_item,null) n where n.wine_id=p_item);end if;
 -- Its owner, on the same terms as the commands and the reads. Anyone else gets a no: the photo may be on a post too.
 if p_kind='storage_unit' then return exists(select 1 from public.storage_units u join public.personal_contexts c on c.id=u.owner_tenant_id
  join public.tenants t on t.id=c.id and t.archived_at is null join public.scope_grants g on g.tenant_id=c.id and g.actor_id=c.owner_actor_id
  and g.scope_kind='personal' and g.can_manage_collection and g.revoked_at is null where u.unit_id=p_item and c.owner_actor_id=p_viewer);end if;
 raise exception using errcode='42501',message='SAFETY_NOT_OPEN';
end $$;

-- 0209's, which keeps the answers of these commands too while the account stays: they hold only ids and versions.
create or replace function member_internal.end_membership(p_actor uuid,p_account_goes boolean) returns boolean
language plpgsql volatile security definer set search_path='' as $$
declare gone uuid;
begin
 update public.member_profiles p set closed_at=greatest(clock_timestamp(),p.joined_at),display_name=null,version=p.version+1
  where p.actor_id=p_actor and p.closed_at is null returning p.member_id into gone;
 if p_account_goes then perform member_internal.remove_member_media(p_actor);end if;
 delete from member_internal.requests x where x.actor_id=p_actor and (p_account_goes or x.kind not in ('upload_media','delete_media','link_wine','unlink_wine','storage_map'));
 return gone is not null;
end $$;

alter table public.storage_units enable row level security;
alter table public.slot_placements enable row level security;
alter table public.slot_events enable row level security;
revoke all on public.storage_units,public.slot_placements,public.slot_events from public,anon,authenticated,service_role;
revoke all on all functions in schema member_internal from public,anon,authenticated,service_role;
revoke all on function public.run_storage_command(uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.run_storage_command(uuid,uuid,jsonb) to authenticated;
notify pgrst,'reload schema';
