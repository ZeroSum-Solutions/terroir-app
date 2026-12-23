-- Backend C: an administrator turns the actor of account 3 on, as the header of 0182 says. Stays open: no COMMIT here.
begin;
select deleted_at is null account_is_live from auth.users where id='f1829000-0000-4000-8000-000000000003' for share;
update public.actors set disabled_at=null where auth_user_id='f1829000-0000-4000-8000-000000000003'
returning case when disabled_at is null then 'on' else 'stays off' end answer;
