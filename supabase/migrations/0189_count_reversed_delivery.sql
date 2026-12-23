-- 0189: a count cannot put bottles back on a delivery that was taken back.
-- A reversed delivery keeps its retired bottle records, so a count started after the reversal could name it and raise it
-- from 0 to any number, with new bottles. A count started before the reversal was already refused as out of date.
-- Only a line that raises the number is refused. A line that keeps or lowers it still goes through, and so does any count
-- of the delivery that replaced it: a correction receives the bottles again as a new lot, which nothing has reversed.
-- The assistant's count runs this same function. The body is 0168's with one check added after its locks; a reversal
-- takes the same tenant and venue rows, so it cannot slip in between. Rights are unchanged.
create or replace function public.pilot_commit_count(p_tenant_id uuid,p_venue_id uuid,p_operation_key uuid,p_command jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare x public.pilot_count_exact_selectors%rowtype;g public.scope_grants%rowtype;
begin
 g:=stock_internal.lock_exact_count_scope(p_tenant_id,p_venue_id);
 if p_command->'version'='2'::jsonb then perform stock_internal.assert_exact_count_command(p_command,p_tenant_id,p_venue_id,g.actor_id,p_operation_key);end if;
 select * into x from public.pilot_count_exact_selectors where session_id=(p_command->>'sessionId')::uuid;
 if found and (x.owner_tenant_id is distinct from p_tenant_id or x.auth_user_id is distinct from auth.uid()) then
 raise exception using errcode='42501',message='PHYSICAL_PERMISSION_DENIED';end if;
 -- 0189: bottles cannot be counted back onto a delivery that was taken back. An answered key still gets its first answer.
 if jsonb_typeof(p_command->'sealedEntries')='array'
 and not exists(select 1 from public.stock_operations o where o.owner_tenant_id=p_tenant_id and o.operation_key=p_operation_key)
 and exists(select 1 from jsonb_array_elements(p_command->'sealedEntries') e
 join public.stock_postings p on p.lot_id=(e->>'lotId')::uuid and p.owner_tenant_id=p_tenant_id
 join public.stock_movements received on received.id=p.movement_id and received.kind='receive'
 join public.stock_movements undone on undone.reverses_movement_id=received.id and undone.kind='reverse'
 where (e->>'targetPackages')::numeric>(e->>'expectedPackages')::numeric) then
 raise exception using errcode='22023',message='PHYSICAL_COUNT_DELIVERY_REVERSED';end if;
 return stock_internal.pilot_commit_count_before_exact_slices(p_tenant_id,p_venue_id,p_operation_key,p_command);
exception when invalid_text_representation then raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';end $$;
