-- After "deletion first" with create-own.sql or invite.sql: the refusal left no actor for account 2, on or off.
do $$begin
 if (select deleted_at from auth.users where id='f1829000-0000-4000-8000-000000000002') is null then raise exception 'RACE_0182_ACCOUNT_NOT_DELETED';end if;
 if exists(select 1 from public.actors where auth_user_id='f1829000-0000-4000-8000-000000000002') then raise exception 'RACE_0182_ACTOR_LEFT';end if;
end $$;
select 'refused, no actor' answer;
