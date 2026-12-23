-- Round trip of 0182, after its down file and before the migration runs again: the rule is gone, the policies have their
-- earlier text, and actors are on for accounts that are already unusable. Sent by scripts/db/sql-suites.mjs rollback,
-- inside its BEGIN ... ROLLBACK. Synthetic rows only.
do $$begin
 if exists(select 1 from pg_trigger where tgname in ('on_auth_account_unusable','actors_account_usable_trg'))
 or to_regprocedure('setup_internal.disable_actor_with_account()') is not null
 or to_regprocedure('setup_internal.keep_actor_off_without_account()') is not null then raise exception 'ROUNDTRIP_0182_RULE_LEFT';end if;
 if exists(select 1 from pg_proc where pronamespace='public'::regnamespace and prosrc like '%is_anonymous%'
  and proname in ('is_member','is_member_with_role','member_restaurant_ids','member_restaurant_ids_with_role')) then raise exception 'ROUNDTRIP_0182_FUNCTIONS_LEFT';end if;
 -- Compared without spaces: the text PostgreSQL prints for the policies of 0084 and 0148.
 if (select regexp_replace(string_agg(coalesce(qual,'')||'|'||coalesce(with_check,''),'#' order by policyname collate "C"),'\s','','g') from pg_policies where schemaname='public'
  and policyname in ('users can read memberships in their restaurants','authors update own wine_notes','authors and owners delete wine_notes'))
 is distinct from regexp_replace($policies$
((author_user_id = auth.uid()) OR (restaurant_id IN ( SELECT member_restaurant_ids_with_role('owner'::membership_role) AS member_restaurant_ids_with_role)))|
#(author_user_id = auth.uid())|((author_user_id = auth.uid()) AND (EXISTS ( SELECT 1 FROM wines w WHERE ((w.id = wine_notes.wine_id) AND (w.restaurant_id = wine_notes.restaurant_id)))))
#((user_id = auth.uid()) OR (restaurant_id IN ( SELECT member_restaurant_ids() AS member_restaurant_ids)))|
$policies$,'\s','','g') then raise exception 'ROUNDTRIP_0182_POLICIES_NOT_RESTORED';end if;
end $$;
-- 1 deleted, 2 anonymous, 3 deleted but already off, 4 live. Actor 5 has no account.
insert into auth.users(id,aud,role,email,created_at,updated_at) select ('f1824000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,'authenticated','authenticated','roundtrip-182-'||i||'@example.test',now(),now() from generate_series(1,4) i;
insert into public.actors(id,auth_user_id,disabled_at) select ('f1825000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,
 case when i<5 then ('f1824000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid end,case when i=3 then '2026-01-02T03:04:05Z'::timestamptz end from generate_series(1,5) i;
update auth.users set deleted_at=now() where id in ('f1824000-0000-4000-8000-000000000001','f1824000-0000-4000-8000-000000000003');
update auth.users set is_anonymous=true where id='f1824000-0000-4000-8000-000000000002';
do $$begin
 if (select count(*) from public.actors where id::text like 'f1825000-%' and disabled_at is null)<>4 then raise exception 'ROUNDTRIP_0182_SEED';end if;
end $$;
