-- 0191: a sealed count is refused when it can no longer be true.
-- 1. Stock of the same package at the same place moved after the count began, outside the counted deliveries (another
--    delivery recorded or reversed, a bottle opened, written off or moved, a count of a neighbouring delivery). The count's
--    own numbers still pass their own checks, so sending it would add the moved bottles a second time.
-- 2. A newer count of the same delivery at that place stands, including one that found no difference and posted nothing.
--    An assistant count that was undone, and the count that undid it, do not stand (the same rule as 0187).
-- Both leave nothing behind: no key kept, the session still open. The person starts a new count and sends a corrected number.
-- When the session began, one row keeps what the check later compares: the posting version of every other lot of the counted
-- packages at the counted places, and which counts of the counted deliveries stood, by session. Later the count is refused
-- when a count stands that is not among them. Their number would not do: a count that stood then can be undone since, and a
-- newer one would take its place in the number. A posting version only rises when something is posted, and it is read under
-- the venue lock that begin and every stock command take, so no clock is involved: a writer that took its time before it
-- waited for the lock, or stamped it earlier than the count began, is still seen.
-- Every session begun from now on gets its row, also one begun with a version 1 command: that one can hold deliveries too,
-- and a version 2 count can finish it.
-- The check runs after the 0168 command, which answers first for a wrong account, an invalid command, a used key or a replay;
-- when it refuses, everything that command wrote is undone with it. A session begun before 0191 has no row and is passed on untouched.
create table public.pilot_count_baselines (
 session_id uuid primary key,owner_tenant_id uuid not null,outside jsonb not null,standing uuid[] not null,
 foreign key(session_id,owner_tenant_id) references public.pilot_count_sessions(id,owner_tenant_id) on delete restrict
);
create trigger pilot_count_baselines_immutable before update or delete on public.pilot_count_baselines for each row execute function stock_internal.immutable_history();
alter table public.pilot_count_baselines enable row level security;
revoke all on public.pilot_count_baselines from public,anon,authenticated,service_role;

-- Other lots of the counted packages at the counted places, with the posting version of each.
create function stock_internal.count_outside(p_session uuid) returns jsonb language sql stable set search_path='' as $$
 select coalesce(jsonb_object_agg(b.lot_id::text||':'||b.account_id::text,b.posting_version),'{}'::jsonb)
 from public.stock_balances b join public.stock_lots o on o.id=b.lot_id
 where (o.package_id,b.account_id) in (select l.package_id,s.account_id from public.pilot_count_lot_snapshots s join public.stock_lots l on l.id=s.lot_id where s.session_id=p_session)
 and not exists(select 1 from public.pilot_count_lot_snapshots t where t.session_id=p_session and t.lot_id=b.lot_id and t.account_id=b.account_id) $$;
-- The other sessions whose count holds one of this session's deliveries and stands.
create function stock_internal.count_standing(p_session uuid) returns uuid[] language sql stable set search_path='' as $$
 select coalesce(array_agg(distinct r.session_id),'{}'::uuid[]) from public.pilot_count_lot_snapshots s
 join public.pilot_count_lot_snapshots t on t.lot_id=s.lot_id and t.account_id=s.account_id and t.session_id<>s.session_id
 join public.pilot_count_reconciliations r on r.session_id=t.session_id join public.stock_operations so on so.id=r.operation_id
 where s.session_id=p_session
 and not exists(select 1 from public.agent_proposals ap where ap.owner_tenant_id=so.owner_tenant_id and so.venue_id is not null and ap.venue_id=so.venue_id
 and ap.kind='count.commit' and ap.undo_state='undone' and so.operation_key in (ap.operation_key,ap.undo_operation_key)) $$;
revoke all on function stock_internal.count_outside(uuid),stock_internal.count_standing(uuid) from public,anon,authenticated,service_role;

alter function public.pilot_begin_count(uuid,uuid,uuid,jsonb) set schema stock_internal;
alter function stock_internal.pilot_begin_count(uuid,uuid,uuid,jsonb) rename to pilot_begin_count_before_moved_stock;
revoke all on function stock_internal.pilot_begin_count_before_moved_stock(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
create function public.pilot_begin_count(p_tenant_id uuid,p_venue_id uuid,p_operation_key uuid,p_command jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare result_value jsonb;
begin
 result_value:=stock_internal.pilot_begin_count_before_moved_stock(p_tenant_id,p_venue_id,p_operation_key,p_command);
 if result_value->'replayed'='false'::jsonb then
 insert into public.pilot_count_baselines values((result_value->>'sessionId')::uuid,p_tenant_id,
 stock_internal.count_outside((result_value->>'sessionId')::uuid),stock_internal.count_standing((result_value->>'sessionId')::uuid));
 end if;
 return result_value;
end $$;
revoke all on function public.pilot_begin_count(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.pilot_begin_count(uuid,uuid,uuid,jsonb) to authenticated;

alter function public.pilot_commit_count(uuid,uuid,uuid,jsonb) set schema stock_internal;
alter function stock_internal.pilot_commit_count(uuid,uuid,uuid,jsonb) rename to pilot_commit_count_before_moved_stock;
revoke all on function stock_internal.pilot_commit_count_before_moved_stock(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
create function public.pilot_commit_count(p_tenant_id uuid,p_venue_id uuid,p_operation_key uuid,p_command jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare result_value jsonb;base public.pilot_count_baselines%rowtype;
begin
 result_value:=stock_internal.pilot_commit_count_before_moved_stock(p_tenant_id,p_venue_id,p_operation_key,p_command);
 if result_value->'replayed'='false'::jsonb then
 select * into base from public.pilot_count_baselines where session_id=(p_command->>'sessionId')::uuid;
 if found then
 if not (stock_internal.count_standing(base.session_id) <@ base.standing) then raise exception using errcode='PT409',message='PHYSICAL_COUNT_SUPERSEDED'; end if;
 if stock_internal.count_outside(base.session_id) is distinct from base.outside then raise exception using errcode='PT409',message='PHYSICAL_COUNT_STOCK_MOVED'; end if;
 end if; end if;
 return result_value;
end $$;
revoke all on function public.pilot_commit_count(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.pilot_commit_count(uuid,uuid,uuid,jsonb) to authenticated;
notify pgrst,'reload schema';
