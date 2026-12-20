-- Down 0172: restore the exact 0170 functions and grants. History is kept: the count kind and its rows stay when any
-- count proposal exists; the kind check narrows back to receiving only when none does.
drop function public.pilot_agent_view_proposal(uuid,uuid,uuid);
drop function public.pilot_agent_list_proposals_by_kind(uuid,uuid,text[]);

create or replace function agent_internal.proposal_visible(p public.agent_proposals) returns boolean
language sql stable security definer set search_path='' as $$
 select case
  when p.kind='receive.commit_prepared_cost' then p.created_by_actor_id=scope_internal.current_actor_id()
   and p.created_by_auth_user_id=auth.uid() and scope_internal.scope_visible(p.owner_tenant_id,p.venue_id)
  when p.scope_kind='venue' then scope_internal.scope_visible(p.owner_tenant_id,p.venue_id)
  else scope_internal.scope_visible(p.owner_tenant_id,null) end $$;
create or replace function agent_internal.undo_eligible(p public.agent_proposals) returns boolean
language sql stable security definer set search_path='' as $$
 select p.status='executed' and p.undo_state='not_undone' and (p.result->>'receipt_id') is not null
  and not exists(select 1 from public.stock_movements m join public.stock_movements r on r.reverses_movement_id=m.id and r.owner_tenant_id=m.owner_tenant_id
   where m.receipt_id=(p.result->>'receipt_id')::uuid and m.kind='receive' and m.owner_tenant_id=p.owner_tenant_id)
  and not exists(select 1 from public.stock_movements m join public.stock_postings ps on ps.movement_id=m.id and ps.owner_tenant_id=m.owner_tenant_id
   left join public.stock_balances bl on bl.account_id=ps.account_id and bl.lot_id=ps.lot_id and bl.owner_tenant_id=ps.owner_tenant_id
   where m.receipt_id=(p.result->>'receipt_id')::uuid and m.kind='receive' and m.owner_tenant_id=p.owner_tenant_id
    and ps.quantity_delta>0 and coalesce(bl.quantity,0)<ps.quantity_delta)
  and not exists(select 1 from public.physical_bottles b join public.stock_lots l on l.id=b.lot_id
   join public.receipt_line_dispositions d on d.id=l.origin_disposition_id join public.receipt_lines rl on rl.id=d.receipt_line_id
   where b.owner_tenant_id=p.owner_tenant_id and b.venue_id=p.venue_id and not b.retired and b.status<>'sealed'
    and rl.owner_tenant_id=p.owner_tenant_id and rl.receipt_id=(p.result->>'receipt_id')::uuid) $$;
create or replace function agent_internal.view(p public.agent_proposals) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('version',1,'id',p.id,'kind',p.kind,'scopeKind',p.scope_kind,'businessId',p.owner_tenant_id,'venueId',p.venue_id,
  'proposer',p.proposer,'agentRole',p.agent_role,'operationKey',p.operation_key,'digest',p.digest,'status',p.status,
  'undoState',p.undo_state,'undoEligible',agent_internal.undo_eligible(p),'canUndo',agent_internal.can_undo(p),
  'failureCode',p.failure_code,'result',p.result,'undoResult',p.undo_result,'createdAt',p.created_at,
  'decidedAt',p.decided_at,'createdByMe',p.created_by_actor_id=scope_internal.current_actor_id(),
  'summary',jsonb_build_object(
   'approvalId',case when p.kind='receive.commit' then p.binding->>'approval_id' else p.binding->'submission'->>'approvalId' end,
   'packageId',case when p.kind='receive.commit' then p.binding->>'package_id' else p.binding->'submission'->>'packageId' end,
   'packageCount',case when p.kind='receive.commit' then p.binding->>'package_count' else p.binding->'submission'->>'packageCount' end,
   'sourceRef',case when p.kind='receive.commit' then p.binding->>'source_ref' else p.binding->'submission'->>'sourceRef' end,
   'hasCost',case when p.kind='receive.commit' then false else p.binding->'submission'->'cost' is distinct from 'null'::jsonb end,
   'producerName',p.basis->>'producerName',
   'wineName',p.basis->>'wineName',
   'vintageKind',p.basis->>'vintageKind',
   'vintageYear',(p.basis->>'vintageYear')::integer,
   'packageKind',p.basis->>'packageKind',
   'volumeMl',(p.basis->>'volumeMl')::integer,
   'venueName',p.basis->>'venueName'),
  'events',coalesce((select jsonb_agg(jsonb_build_object('kind',e.event_kind,'at',e.occurred_at) order by e.occurred_at,e.id)
   from public.agent_proposal_events e where e.proposal_id=p.id and e.owner_tenant_id=p.owner_tenant_id),'[]'::jsonb)) $$;
create or replace function public.pilot_agent_propose(p_business_id uuid,p_venue_id uuid,p_id uuid,p_kind text,p_payload jsonb,p_proposer text,p_agent_role text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare au record;p public.agent_proposals%rowtype;prior public.agent_proposals%rowtype;d public.pilot_receiving_cost_drafts%rowtype;src text;n bigint;
begin
 if p_venue_id is null then raise exception using errcode='22023',message='AGENT_PROPOSAL_SCOPE_UNSUPPORTED';end if;
 select * into au from agent_internal.lock_venue_authority(p_business_id,p_venue_id);
 if p_id is null or p_kind is null or p_kind not in ('receive.commit','receive.commit_prepared_cost') or p_proposer is null or p_proposer not in ('agent','person')
 or p_agent_role is null or p_agent_role!~'^[a-z][a-z0-9_]{0,63}$' or jsonb_typeof(p_payload) is distinct from 'object' then
  raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';end if;
 p.id:=p_id;p.scope_kind:='venue';p.owner_tenant_id:=p_business_id;p.tenant_kind:='business';p.venue_id:=p_venue_id;p.kind:=p_kind;
 p.proposer:=p_proposer;p.agent_role:=p_agent_role;p.created_by_actor_id:=au.actor_id;p.created_by_auth_user_id:=auth.uid();
 p.status:='pending';p.undo_state:='not_undone';p.created_at:=clock_timestamp();
 if p_kind='receive.commit' then
  if not au.can_receive then raise exception using errcode='42501',message='STOCK_PERMISSION_DENIED';end if;
  if (select count(*) from jsonb_object_keys(p_payload))<>5 or not(p_payload ?& array['approvalId','packageId','packageCount','sourceRef','operationKey'])
  or jsonb_typeof(p_payload->'approvalId') is distinct from 'string' or jsonb_typeof(p_payload->'packageId') is distinct from 'string'
  or jsonb_typeof(p_payload->'operationKey') is distinct from 'string'
  or jsonb_typeof(p_payload->'packageCount') is distinct from 'string' or (p_payload->>'packageCount')!~'^[1-9][0-9]{0,9}$'
  or jsonb_typeof(p_payload->'sourceRef') is distinct from 'string' then raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';end if;
  src:=p_payload->>'sourceRef';n:=(p_payload->>'packageCount')::bigint;
  if src<>btrim(src) or char_length(src) not between 1 and 400 or src~'[[:cntrl:]]' or n>2147483647 then raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';end if;
  p.operation_key:=(p_payload->>'operationKey')::uuid;
  p.binding:=jsonb_build_object('version',1,'kind','receive','approval_id',(p_payload->>'approvalId')::uuid,'package_id',(p_payload->>'packageId')::uuid,
   'package_count',n::text,'source_ref',src,'cost',null);
  select * into prior from public.agent_proposals where id=p_id for update;
  if found then return agent_internal.replay_proposal(prior,p,null,null);end if;
  p.basis:=agent_internal.receive_basis(p_business_id,p_venue_id,(p_payload->>'approvalId')::uuid,(p_payload->>'packageId')::uuid);
  if p.basis->>'withdrawn' is distinct from 'false' then raise exception using errcode='22023',message='STOCK_APPROVAL_UNAVAILABLE';end if;
 else
  if not au.private_grant then raise exception using errcode='42501',message='STOCK_PERMISSION_DENIED';end if;
  if (select count(*) from jsonb_object_keys(p_payload))<>2 or not(p_payload ?& array['draftId','revision'])
  or jsonb_typeof(p_payload->'draftId') is distinct from 'string'
  or jsonb_typeof(p_payload->'revision') is distinct from 'number' then raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';end if;
  select * into prior from public.agent_proposals where id=p_id for update;
  if found then return agent_internal.replay_proposal(prior,p,(p_payload->>'draftId')::uuid,(p_payload->>'revision')::integer);end if;
  select * into d from public.pilot_receiving_cost_drafts x where x.id=(p_payload->>'draftId')::uuid and x.actor_id=au.actor_id
  and x.owner_tenant_id=p_business_id and x.venue_id=p_venue_id for update;
  if not found or (d.draft->'scope'->>'actorUserId')::uuid is distinct from auth.uid() then raise exception using errcode='42501',message='STOCK_PERMISSION_DENIED';end if;
  if d.state<>'prepared' or d.revision<>(p_payload->>'revision')::integer then raise exception using errcode='23505',message='STOCK_OPERATION_CONFLICT';end if;
  p.cost_draft_id:=d.id;p.cost_draft_revision:=d.revision;p.operation_key:=(d.submission->>'operationKey')::uuid;
  p.binding:=jsonb_build_object('draftId',d.id,'revision',d.revision,'authUserId',auth.uid(),'submission',d.submission);
  p.basis:=agent_internal.draft_basis(d);
  if p.basis->>'withdrawn' is distinct from 'false' then raise exception using errcode='22023',message='STOCK_APPROVAL_UNAVAILABLE';end if;
 end if;
 if exists(select 1 from public.stock_operations o where o.owner_tenant_id=p_business_id and o.venue_id=p_venue_id and o.operation_key=p.operation_key) then
  raise exception using errcode='23505',message='STOCK_OPERATION_CONFLICT';end if;
 p.digest:=agent_internal.digest(p);
 insert into public.agent_proposals select (p).*;
 perform agent_internal.event(p,'proposed',au.actor_id,jsonb_build_object('proposer',p.proposer,'agentRole',p.agent_role));
 return agent_internal.view(p);
exception when invalid_text_representation or numeric_value_out_of_range then raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';
 when unique_violation then raise exception using errcode='23505',message='STOCK_OPERATION_CONFLICT';end $$;
create or replace function public.pilot_agent_list_proposals(p_tenant_id uuid,p_venue_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 if auth.role() is distinct from 'authenticated' or auth.uid() is null then raise exception using errcode='42501',message='STOCK_AUTH_REQUIRED';end if;
 if p_tenant_id is null or not scope_internal.scope_visible(p_tenant_id,p_venue_id) then raise exception using errcode='42501',message='STOCK_PERMISSION_DENIED';end if;
 return coalesce((select jsonb_agg(v order by v->>'createdAt' desc,v->>'id') from (
  select agent_internal.view(p) v from public.agent_proposals p where p.owner_tenant_id=p_tenant_id and p.venue_id is not distinct from p_venue_id
  and p.scope_kind=case when p_venue_id is null then 'personal' else 'venue' end and agent_internal.proposal_visible(p)
  order by p.created_at desc limit 100) x),'[]'::jsonb);
end $$;
create or replace function public.pilot_agent_confirm(p_business_id uuid,p_venue_id uuid,p_id uuid,p_digest text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare au record;p public.agent_proposals%rowtype;d public.pilot_receiving_cost_drafts%rowtype;b jsonb;res jsonb;st text;msg text;
begin
 select * into au from agent_internal.lock_venue_authority(p_business_id,p_venue_id);
 select * into p from public.agent_proposals where id=p_id for update;
 perform agent_internal.authorize(p,p_business_id,p_venue_id,au.actor_id,au.private_grant,au.can_receive,p_digest);
 -- A repeat sees the outcome the first confirm produced; only a rejection closes it to confirm.
 if p.status in ('executed','stale','failed') then return agent_internal.view(p);end if;
 if p.status<>'pending' then raise exception using errcode='23505',message='AGENT_PROPOSAL_CLOSED';end if;
 if p.kind='receive.commit' then
  b:=agent_internal.receive_basis(p_business_id,p_venue_id,(p.binding->>'approval_id')::uuid,(p.binding->>'package_id')::uuid);
 else
  select * into d from public.pilot_receiving_cost_drafts x where x.id=p.cost_draft_id and x.actor_id=p.created_by_actor_id
  and x.owner_tenant_id=p_business_id and x.venue_id=p_venue_id for update;
  b:=case when found then agent_internal.draft_basis(d) else '{"available":false}'::jsonb end;
 end if;
 if b is distinct from p.basis then
  update public.agent_proposals set status='stale',decided_by_actor_id=au.actor_id,decided_at=clock_timestamp() where id=p.id returning * into p;
  perform agent_internal.event(p,'stale',au.actor_id);
  return agent_internal.view(p);
 end if;
 begin
  if p.kind='receive.commit' then res:=public.pilot_commit_receipt(p_business_id,p_venue_id,p.operation_key,p.binding);
  else res:=public.pilot_commit_prepared_receiving_cost(p_business_id,p_venue_id,p.cost_draft_id,p.cost_draft_revision,p.binding->'submission');end if;
 exception when others then
  get stacked diagnostics st=returned_sqlstate,msg=message_text;
  if not agent_internal.is_refusal(st,msg) then raise;end if;
  update public.agent_proposals set status='failed',failure_code=left(msg,200),decided_by_actor_id=au.actor_id,decided_at=clock_timestamp() where id=p.id returning * into p;
  perform agent_internal.event(p,'failed',au.actor_id,jsonb_build_object('sqlstate',st,'code',left(msg,200)));
  return agent_internal.view(p);
 end;
 update public.agent_proposals set status='executed',result=res,decided_by_actor_id=au.actor_id,decided_at=clock_timestamp() where id=p.id returning * into p;
 perform agent_internal.event(p,'executed',au.actor_id,jsonb_build_object('operationId',res->>'operation_id'));
 return agent_internal.view(p);
end $$;
create or replace function public.pilot_agent_reject(p_business_id uuid,p_venue_id uuid,p_id uuid,p_digest text,p_reason text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare au record;p public.agent_proposals%rowtype;
begin
 select * into au from agent_internal.lock_venue_authority(p_business_id,p_venue_id);
 select * into p from public.agent_proposals where id=p_id for update;
 perform agent_internal.authorize(p,p_business_id,p_venue_id,au.actor_id,au.private_grant,au.can_receive,p_digest);
 if p.status='rejected' then return agent_internal.view(p);end if;
 if p.status<>'pending' then raise exception using errcode='23505',message='AGENT_PROPOSAL_CLOSED';end if;
 if p_reason is null or p_reason<>btrim(p_reason) or char_length(p_reason) not between 1 and 1000 or p_reason~'[[:cntrl:]]' then
  raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';end if;
 update public.agent_proposals set status='rejected',decided_by_actor_id=au.actor_id,decided_at=clock_timestamp() where id=p.id returning * into p;
 perform agent_internal.event(p,'rejected',au.actor_id,jsonb_build_object('reason',p_reason));
 return agent_internal.view(p);
end $$;
create or replace function public.pilot_agent_undo(p_business_id uuid,p_venue_id uuid,p_id uuid,p_digest text,p_undo_key uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare au record;p public.agent_proposals%rowtype;receipt uuid;res jsonb;src text;
begin
 select * into au from agent_internal.lock_venue_authority(p_business_id,p_venue_id);
 select * into p from public.agent_proposals where id=p_id for update;
 perform agent_internal.authorize(p,p_business_id,p_venue_id,au.actor_id,au.private_grant,true,p_digest);
 if not au.can_correct then raise exception using errcode='42501',message='STOCK_PERMISSION_DENIED';end if;
 if p_undo_key is null then raise exception using errcode='22023',message='STOCK_COMMAND_INVALID';end if;
 if p.undo_state='undone' then
  if p.undo_operation_key=p_undo_key then return agent_internal.view(p);end if;
  raise exception using errcode='23505',message='AGENT_PROPOSAL_ALREADY_UNDONE';end if;
 if p.status<>'executed' then raise exception using errcode='23505',message='AGENT_PROPOSAL_NOT_EXECUTED';end if;
 receipt:=(p.result->>'receipt_id')::uuid;
 if exists(select 1 from public.stock_movements m join public.stock_movements r on r.reverses_movement_id=m.id and r.owner_tenant_id=m.owner_tenant_id
  where m.receipt_id=receipt and m.kind='receive' and m.owner_tenant_id=p_business_id) then
  raise exception using errcode='23505',message='STOCK_ALREADY_REVERSED';end if;
 -- Every bottle must still sit in the account the receipt posted it to.
 if exists(select 1 from public.stock_movements m join public.stock_postings ps on ps.movement_id=m.id and ps.owner_tenant_id=m.owner_tenant_id
  left join public.stock_balances bl on bl.account_id=ps.account_id and bl.lot_id=ps.lot_id and bl.owner_tenant_id=ps.owner_tenant_id
  where m.receipt_id=receipt and m.kind='receive' and m.owner_tenant_id=p_business_id and ps.quantity_delta>0 and coalesce(bl.quantity,0)<ps.quantity_delta) then
  raise exception using errcode='22023',message='STOCK_REVERSAL_UNAVAILABLE';end if;
 src:=coalesce(p.binding->>'source_ref',p.binding->'submission'->>'sourceRef');
 res:=public.pilot_commit_receipt(p_business_id,p_venue_id,p_undo_key,
  jsonb_build_object('version',1,'kind','reverse','receipt_id',receipt,'source_ref',src,'reason',coalesce(p_reason,'Undo of agent proposal')));
 update public.agent_proposals set undo_state='undone',undo_operation_key=p_undo_key,undo_result=res,undone_by_actor_id=au.actor_id,undone_at=clock_timestamp()
  where id=p.id returning * into p;
 perform agent_internal.event(p,'undone',au.actor_id,jsonb_build_object('operationId',res->>'operation_id'));
 return agent_internal.view(p);
end $$;

drop function agent_internal.count_propose(uuid,uuid,uuid,jsonb,text,text);
drop function agent_internal.count_confirm(uuid,uuid,uuid,text);
drop function agent_internal.count_reject(uuid,uuid,uuid,text,text);
drop function agent_internal.count_undo(uuid,uuid,uuid,text,uuid,text);
drop function agent_internal.receipt_counted(uuid,uuid);
drop function agent_internal.count_authorize(public.agent_proposals,uuid,uuid,uuid,text);
drop function agent_internal.count_view(public.agent_proposals,boolean);
drop function agent_internal.count_can_undo(public.agent_proposals);
drop function agent_internal.count_undo_eligible(public.agent_proposals);
drop function agent_internal.count_command(uuid,uuid,uuid,uuid,jsonb,jsonb,jsonb,text);
drop function agent_internal.count_basis(uuid,uuid,jsonb);
drop function agent_internal.count_visible(uuid,uuid);
drop function agent_internal.count_authorized(uuid,uuid,uuid);
drop function agent_internal.count_touches(uuid,jsonb);
drop function agent_internal.count_state(jsonb,jsonb);

do $$begin
 if not exists(select 1 from public.agent_proposals where kind='count.commit') then
  alter table public.agent_proposals drop constraint agent_proposals_count_shape_check;
  alter table public.agent_proposals drop constraint agent_proposals_kind_check;
  alter table public.agent_proposals add constraint agent_proposals_kind_check check(kind in ('receive.commit','receive.commit_prepared_cost'));
 else
  raise notice 'AGENT_COUNT_PROPOSALS_KEPT: count proposal rows exist, so the count kind and shape checks stay';
 end if;
end $$;

revoke all on all functions in schema agent_internal from public,anon,authenticated,service_role;
revoke all on function public.pilot_agent_propose(uuid,uuid,uuid,text,jsonb,text,text),public.pilot_agent_list_proposals(uuid,uuid),
 public.pilot_agent_read_proposal_cost(uuid,uuid,uuid),public.pilot_agent_confirm(uuid,uuid,uuid,text),
 public.pilot_agent_reject(uuid,uuid,uuid,text,text),public.pilot_agent_undo(uuid,uuid,uuid,text,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.pilot_agent_propose(uuid,uuid,uuid,text,jsonb,text,text),public.pilot_agent_list_proposals(uuid,uuid),
 public.pilot_agent_read_proposal_cost(uuid,uuid,uuid),public.pilot_agent_confirm(uuid,uuid,uuid,text),
 public.pilot_agent_reject(uuid,uuid,uuid,text,text),public.pilot_agent_undo(uuid,uuid,uuid,text,uuid,text) to authenticated;
comment on table public.agent_proposals is 'Agent receiving proposals. Private: no API-role table access; binding may hold cost. Reads through pilot_agent_list_proposals (no cost) and pilot_agent_read_proposal_cost (creator, private cost grant).';
do $$declare f text;begin
 foreach f in array array['public.pilot_agent_propose(uuid,uuid,uuid,text,jsonb,text,text)','public.pilot_agent_list_proposals(uuid,uuid)',
  'public.pilot_agent_read_proposal_cost(uuid,uuid,uuid)','public.pilot_agent_confirm(uuid,uuid,uuid,text)',
  'public.pilot_agent_reject(uuid,uuid,uuid,text,text)','public.pilot_agent_undo(uuid,uuid,uuid,text,uuid,text)'] loop
  if not has_function_privilege('authenticated',f,'EXECUTE') or has_function_privilege('anon',f,'EXECUTE')
  or has_function_privilege('service_role',f,'EXECUTE') then
   raise exception using errcode='55000',message='AGENT_PROPOSALS_GRANTS_NOT_RESTORED';end if;
 end loop;
end $$;
notify pgrst,'reload schema';
