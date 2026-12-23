-- Puts the 0168 count command back, word for word. Its rights never changed and no stored row does.
create or replace function public.pilot_commit_count(p_tenant_id uuid,p_venue_id uuid,p_operation_key uuid,p_command jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare x public.pilot_count_exact_selectors%rowtype;g public.scope_grants%rowtype;
begin
 g:=stock_internal.lock_exact_count_scope(p_tenant_id,p_venue_id);
 if p_command->'version'='2'::jsonb then perform stock_internal.assert_exact_count_command(p_command,p_tenant_id,p_venue_id,g.actor_id,p_operation_key);end if;
 select * into x from public.pilot_count_exact_selectors where session_id=(p_command->>'sessionId')::uuid;
 if found and (x.owner_tenant_id is distinct from p_tenant_id or x.auth_user_id is distinct from auth.uid()) then
 raise exception using errcode='42501',message='PHYSICAL_PERMISSION_DENIED';end if;
 return stock_internal.pilot_commit_count_before_exact_slices(p_tenant_id,p_venue_id,p_operation_key,p_command);
exception when invalid_text_representation then raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';end $$;
