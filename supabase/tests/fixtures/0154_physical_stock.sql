-- Synthetic fixture; caller owns rollback. No hosted/retained data.
\ir 0153_stock_ledger.sql
update public.scope_grants set can_service=true,can_count=true,can_reconcile_pos=true where id='f1536000-0000-4000-8000-000000000001';
insert into public.tenants(id,kind,name) values('f1544000-0000-4000-8000-000000000001','personal','Synthetic private collection');
insert into public.personal_contexts(id,owner_actor_id) values('f1544000-0000-4000-8000-000000000001','f1532000-0000-4000-8000-000000000001');
insert into public.scope_grants(id,actor_id,tenant_id,tenant_kind,scope_kind,role_label,can_manage_collection,granted_by_actor_id)
values('f1546000-0000-4000-8000-000000000001','f1532000-0000-4000-8000-000000000001','f1544000-0000-4000-8000-000000000001','personal','personal','owner',true,'f1532000-0000-4000-8000-000000000001');
