-- SOURCE ONLY: root executes only on the manifest-verified disposable target.
-- Exercise INSERT and UPDATE statement trigger paths in one existing-key UPSERT.
insert into public.scope_grants(id,actor_id,tenant_id,tenant_kind,scope_kind,venue_id,role_label,granted_at,granted_by_actor_id)
select id,actor_id,tenant_id,tenant_kind,scope_kind,venue_id,role_label,granted_at,granted_by_actor_id
from public.scope_grants where id=(current_setting('terroir.c8.race')::jsonb->>'businessGrantId')::uuid
on conflict(id) do update set can_receive=public.scope_grants.can_receive;
