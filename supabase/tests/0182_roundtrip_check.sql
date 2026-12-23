-- Round trip of 0182, after the migration ran again over the rows of 0182_roundtrip_seed.sql: its one-time update turned
-- off the actors of the deleted and the anonymous account, and nobody else.
do $$
declare got text;
begin
 select string_agg(right(id::text,1)||' '||case when disabled_at is null then 'on' when disabled_at=now() then 'off now' when disabled_at='2026-01-02T03:04:05Z' then 'off before' else 'other' end,', ' order by id)
  into got from public.actors where id::text like 'f1825000-%';
 if got is distinct from '1 off now, 2 off now, 3 off before, 4 on, 5 on' then raise exception 'ROUNDTRIP_0182_ONE_TIME_UPDATE: %',got;end if;
 if (select count(*) from pg_trigger where tgenabled='O' and (tgrelid,tgname) in (('auth.users'::regclass,'on_auth_account_unusable'),('public.actors'::regclass,'actors_account_usable_trg')))<>2 then
  raise exception 'ROUNDTRIP_0182_TRIGGERS_MISSING';end if;
end $$;
