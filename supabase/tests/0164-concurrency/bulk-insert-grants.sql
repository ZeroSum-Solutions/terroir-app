-- SOURCE ONLY: root runs on the manifest-verified synthetic target.
-- Distinct real authorized venues; both candidate IDs must be absent initially.
insert into public.scope_grants(id,actor_id,tenant_id,tenant_kind,scope_kind,venue_id,role_label,can_view_catalog,can_receive,enter_cost,view_cost,granted_by_actor_id)
select v.id,g.actor_id,g.tenant_id,g.tenant_kind,'venue',v.venue,'staff',g.can_view_catalog,true,true,true,g.granted_by_actor_id
from public.scope_grants g cross join lateral (select current_setting('terroir.c8.race')::jsonb f) x
cross join lateral (values ((f->>'candidateGrantId')::uuid,(f->>'venueId')::uuid),
 ((f->>'secondCandidateGrantId')::uuid,(f->>'secondVenueId')::uuid)) v(id,venue)
where g.id=(f->>'businessGrantId')::uuid;
