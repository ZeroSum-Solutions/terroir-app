-- 0190 operation lookup: lets a signed-in person ask whether their own stock entry with operation key K was recorded.
-- A browser that lost the answer to a write could only guess, because no caller may read stock_operations. One read-only
-- function, called directly through the data API, so every check is inside it. It changes no table, policy or write.
do $$begin
 if to_regclass('public.stock_operations') is null or to_regprocedure('scope_internal.current_actor_id()') is null
 or to_regprocedure('public.pilot_stock_scope_visible(uuid,uuid)') is null
 or not exists(select 1 from pg_catalog.pg_constraint c where c.conname='stock_operations_kind_check'
  and pg_catalog.pg_get_constraintdef(c.oid) like '%venue_sealed_batch_move%') then
 raise exception using errcode='55000',message='OPERATION_LOOKUP_REQUIRES_0178';end if;
end $$;

create function public.pilot_read_operation(p_business_id uuid,p_venue_id uuid,p_operation_key uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_answer jsonb;
begin
 if p_business_id is null or p_venue_id is null or p_operation_key is null then
  raise exception using errcode='22023',message='OPERATION_LOOKUP_INPUT_INVALID';
 end if;
 if public.pilot_stock_scope_visible(p_business_id,p_venue_id) then
  select jsonb_build_object('version',1,'status','recorded','kind',o.kind,
   'recordedAt',to_char(o.committed_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
   'payloadSha256',encode(o.payload_sha256,'hex')) into v_answer
  from public.stock_operations o
  where o.owner_tenant_id=p_business_id and o.venue_id=p_venue_id and o.operation_key=p_operation_key
  and o.actor_id=scope_internal.current_actor_id()
  -- The right that sending the same entry again asks for today, in one grant as the write commands ask it.
  and exists(select 1 from public.scope_grants g
   where g.actor_id=o.actor_id and g.tenant_id=o.owner_tenant_id and g.tenant_kind='business' and g.revoked_at is null
   and (g.scope_kind='business_all' or (g.scope_kind='venue' and g.venue_id=o.venue_id))
   and case
    when o.kind='receive' then g.can_receive
    when o.kind='reverse' then g.can_correct
    when o.kind='replace' then g.can_receive and g.can_correct
    when o.kind in ('physical_materialize','physical_service','bottle_disposal','pour_comp') then g.can_service
    when o.kind='physical_materialize_batch' then g.can_service or g.can_count or g.can_place_sealed
    when o.kind in ('count_session','physical_count') then g.can_count
    when o.kind in ('pos_observe','pos_link','pos_import','pos_import_v2','pos_mapping') then g.can_reconcile_pos
    when o.kind='venue_place_create' then g.can_manage_places
    when o.kind in ('venue_sealed_move','venue_sealed_batch_move') then g.can_place_sealed
    else false end
   -- A digest confirms a guessed price, so a delivery with a cost also asks for the cost rights.
   and (coalesce(o.canonical_payload#>'{4,cost}','null'::jsonb)='null'::jsonb or (g.enter_cost and g.view_cost)));
 end if;
 return coalesce(v_answer,jsonb_build_object('version',1,'status','not_recorded_yet'));
end $$;
revoke all on function public.pilot_read_operation(uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.pilot_read_operation(uuid,uuid,uuid) to authenticated;
comment on function public.pilot_read_operation(uuid,uuid,uuid) is
 'Operation lookup (0190). "recorded" is final: the caller''s own entry with this key at this venue is stored; payloadSha256 is '
 'sha256 of the stored request [1, business, venue, actor, command] as jsonb text, so the caller can prove it is the same entry. '
 '"not_recorded_yet" is true only at this moment: the request may still be on its way. No caller may take a new key or call the '
 'entry lost on it; only send the same entry again under the same key. Another person''s key, another venue or business, an '
 'unknown key and a caller without the access that entry''s write asks for today all get "not_recorded_yet".';
notify pgrst,'reload schema';
