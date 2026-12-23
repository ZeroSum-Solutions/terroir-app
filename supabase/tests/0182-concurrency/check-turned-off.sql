-- After "creation first" with create-own.sql or invite.sql: account 2 got an actor and the deletion turned it off.
do $$begin
 if (select deleted_at from auth.users where id='f1829000-0000-4000-8000-000000000002') is null then raise exception 'RACE_0182_ACCOUNT_NOT_DELETED';end if;
 if (select count(*) from public.actors where auth_user_id='f1829000-0000-4000-8000-000000000002')<>1 then raise exception 'RACE_0182_ACTOR_MISSING';end if;
 if exists(select 1 from public.actors where auth_user_id='f1829000-0000-4000-8000-000000000002' and disabled_at is null) then raise exception 'RACE_0182_ACTOR_ON';end if;
end $$;
select 'created, then turned off' answer;
