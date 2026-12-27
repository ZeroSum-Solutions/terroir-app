-- 0196: an assistant's count is not recorded when stock moved, or a newer count stood, between proposing and confirming it.
-- The number is counted when the proposal is made, but its count session begins only when a person confirms it. 0191 compares
-- stock with the start of the session, so it cannot see what happened in between: a delivery recorded meanwhile was added a
-- second time, and a newer count that found no difference was overwritten. 0172 compares only the counted items themselves.
-- The proposal now keeps the two facts 0191 keeps for a session, read under the venue lock when it is made: the posting version
-- of every other lot of the counted packages at the counted places, and which counts of the counted deliveries stood, by
-- session. Confirm compares them under the same lock before anything is written. A proposal that can no longer be true becomes
-- stale, as one whose own bottles moved does already: no session, no stock change and no used key, and the event names the reason.
-- A proposal made before 0196 has no row and is confirmed as before. Undo is not checked this way: it puts back the numbers
-- from before the count, and is refused by its own rule once a counted item was touched.
-- Needs 0191. The two reads in count_facts are those of stock_internal.count_outside and count_standing, over a proposal's
-- lots in place of a session's: change them together.
create table public.agent_count_baselines (
 proposal_id uuid primary key,owner_tenant_id uuid not null,outside jsonb not null,standing uuid[] not null,
 foreign key(proposal_id,owner_tenant_id) references public.agent_proposals(id,owner_tenant_id) on delete restrict
);
create trigger agent_count_baselines_immutable before update or delete on public.agent_count_baselines for each row execute function agent_internal.immutable_event();
alter table public.agent_count_baselines enable row level security;
revoke all on public.agent_count_baselines from public,anon,authenticated,service_role;

create function agent_internal.count_facts(p public.agent_proposals,out outside jsonb,out standing uuid[]) language sql stable set search_path='' as $$
 with counted as (select b.lot_id,b.account_id,l.package_id from jsonb_array_elements(p.basis->'lots') x
  join public.stock_lots l on l.id=(x->>'lotId')::uuid and l.owner_tenant_id=p.owner_tenant_id
  join public.stock_balances b on b.lot_id=l.id
  join public.stock_accounts a on a.id=b.account_id and a.kind='available_sealed' and a.unit_kind='package' and a.custody_location_id=(x->>'custodyLocationId')::uuid)
 select (select coalesce(jsonb_object_agg(b.lot_id::text||':'||b.account_id::text,b.posting_version),'{}'::jsonb)
  from public.stock_balances b join public.stock_lots o on o.id=b.lot_id
  where (o.package_id,b.account_id) in (select c.package_id,c.account_id from counted c)
  and not exists(select 1 from counted c where c.lot_id=b.lot_id and c.account_id=b.account_id)),
 (select coalesce(array_agg(distinct r.session_id),'{}'::uuid[]) from counted c
  join public.pilot_count_lot_snapshots t on t.lot_id=c.lot_id and t.account_id=c.account_id
  join public.pilot_count_reconciliations r on r.session_id=t.session_id join public.stock_operations so on so.id=r.operation_id
  where not exists(select 1 from public.agent_proposals ap where ap.owner_tenant_id=so.owner_tenant_id and so.venue_id is not null and ap.venue_id=so.venue_id
  and ap.kind='count.commit' and ap.undo_state='undone' and so.operation_key in (ap.operation_key,ap.undo_operation_key))) $$;

alter function agent_internal.count_propose(uuid,uuid,uuid,jsonb,text,text) rename to count_propose_before_baseline;
create function agent_internal.count_propose(p_business_id uuid,p_venue_id uuid,p_id uuid,p_payload jsonb,p_proposer text,p_agent_role text)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare known boolean;answer jsonb;
begin
 perform agent_internal.lock_venue_authority(p_business_id,p_venue_id);
 -- A replay keeps the row of its first answer, and a proposal from before 0196 gets none now: it would be too young.
 perform 1 from public.agent_proposals where id=p_id for update;
 known:=found;
 answer:=agent_internal.count_propose_before_baseline(p_business_id,p_venue_id,p_id,p_payload,p_proposer,p_agent_role);
 if not known then
  insert into public.agent_count_baselines select p.id,p.owner_tenant_id,f.outside,f.standing from public.agent_proposals p,agent_internal.count_facts(p) f where p.id=p_id;
 end if;
 return answer;
end $$;

alter function agent_internal.count_confirm(uuid,uuid,uuid,text) rename to count_confirm_before_baseline;
create function agent_internal.count_confirm(p_business_id uuid,p_venue_id uuid,p_id uuid,p_digest text)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare au record;p public.agent_proposals%rowtype;base public.agent_count_baselines%rowtype;f record;reason text;
begin
 select * into au from agent_internal.lock_venue_authority(p_business_id,p_venue_id);
 select * into p from public.agent_proposals where id=p_id for update;
 -- Who may decide, and on which proposal, is answered before anything about stock, in the same words as before.
 perform agent_internal.count_authorize(p,p_business_id,p_venue_id,au.actor_id,p_digest);
 select * into base from public.agent_count_baselines where proposal_id=p_id;
 if found and p.status='pending' then
  select * into f from agent_internal.count_facts(p);
  reason:=case when not (f.standing <@ base.standing) then 'PHYSICAL_COUNT_SUPERSEDED' when f.outside is distinct from base.outside then 'PHYSICAL_COUNT_STOCK_MOVED' end;
  if reason is not null then
   update public.agent_proposals set status='stale',decided_by_actor_id=au.actor_id,decided_at=clock_timestamp() where id=p.id returning * into p;
   perform agent_internal.event(p,'stale',au.actor_id,jsonb_build_object('sqlstate','PT409','code',reason));
   return agent_internal.count_view(p,true);
  end if;
 end if;
 return agent_internal.count_confirm_before_baseline(p_business_id,p_venue_id,p_id,p_digest);
end $$;
revoke all on function agent_internal.count_facts(public.agent_proposals),agent_internal.count_propose(uuid,uuid,uuid,jsonb,text,text),
 agent_internal.count_confirm(uuid,uuid,uuid,text) from public,anon,authenticated,service_role;
notify pgrst,'reload schema';
