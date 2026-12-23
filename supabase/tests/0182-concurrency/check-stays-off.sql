-- After turn-on.sql in either order: the actor of account 3 is off, with a newer time than the fixture gave it.
do $$begin
 if (select deleted_at from auth.users where id='f1829000-0000-4000-8000-000000000003') is null then raise exception 'RACE_0182_ACCOUNT_NOT_DELETED';end if;
 if (select disabled_at from public.actors where auth_user_id='f1829000-0000-4000-8000-000000000003') is not distinct from null then raise exception 'RACE_0182_ACTOR_ON';end if;
 if (select disabled_at from public.actors where auth_user_id='f1829000-0000-4000-8000-000000000003')='2026-01-02T03:04:05Z' then raise exception 'RACE_0182_ACTOR_NOT_WRITTEN';end if;
end $$;
select 'off' answer;
