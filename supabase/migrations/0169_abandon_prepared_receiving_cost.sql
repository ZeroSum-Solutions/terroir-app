-- 0169: forward-only. Lets the owning actor abandon a PREPARED private receiving-cost draft whose commit can no longer succeed,
-- so it stops blocking new cost drafts in the venue. Same signature/ACL/security as 0164; 0164 is not edited. Abandoned rows drop the
-- submission (state check) and release the operation-key reservation. Refused once any stock_operations row uses the key.
create or replace function public.pilot_write_receiving_cost_draft(p_business_id uuid,p_venue_id uuid,p_id uuid,p_expected_revision integer,p_action text,p_value jsonb)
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
 elsif p_action='abandon' and r.state='abandoned' and r.revision in (p_expected_revision,p_expected_revision+1) and (p_value is null or p_value='null'::jsonb) then null;
 elsif p_action='abandon' and r.state='prepared' then
 -- 0169: release a stuck prepared draft (e.g. catalog approval withdrawn) only while NO ledger operation exists for its reserved key.
 if r.revision<>p_expected_revision or (p_value is not null and p_value is distinct from 'null'::jsonb) then raise exception using errcode='23505',message='STOCK_OPERATION_CONFLICT';end if;
 perform stock_internal.lock_receiving_cost_key(p_business_id,p_venue_id,(r.submission->>'operationKey')::uuid);
 if exists(select 1 from public.stock_operations o where o.owner_tenant_id=p_business_id and o.venue_id=p_venue_id and o.operation_key=(r.submission->>'operationKey')::uuid) then raise exception using errcode='23505',message='STOCK_OPERATION_CONFLICT';end if;
 update public.pilot_receiving_cost_drafts set submission=null,state='abandoned',revision=revision+1,updated_at=t where id=r.id and actor_id=a and owner_tenant_id=p_business_id and venue_id=p_venue_id returning * into r;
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
notify pgrst,'reload schema';
