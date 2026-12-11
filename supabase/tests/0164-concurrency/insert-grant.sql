-- SOURCE ONLY: root executes only on the manifest-verified disposable target.
-- Privileged owner M. Original business grant remains; add qualifying venue V.
-- On conflicting receiver admission the actual statement raises40001 immediately.
insert into public.scope_grants(id,actor_id,tenant_id,tenant_kind,scope_kind,venue_id,role_label,can_view_catalog,can_receive,enter_cost,view_cost,granted_by_actor_id)
select (f->>'candidateGrantId')::uuid,g.actor_id,g.tenant_id,g.tenant_kind,'venue',(f->>'venueId')::uuid,'staff',g.can_view_catalog,true,true,true,g.granted_by_actor_id
from public.scope_grants g cross join lateral (select current_setting('terroir.c8.race')::jsonb f) x
where g.id=(f->>'businessGrantId')::uuid;
