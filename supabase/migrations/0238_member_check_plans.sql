-- 0238: the small functions behind "may this person see this?" keep their plan, for every lane. Additive. Requires 0237. No rule, table or
-- grant changes. Each replaces the function of the same name (0199, 0201, 0202, 0204, 0214, 0216, 0219, 0222, 0232, 0235, 0236).
--
-- can_see is asked once for each row of a list, and it asks these 22. They were written in SQL. Postgres parses and plans such a function anew
-- at every call from another function: about 1 millisecond for a post and 2 for a listing, so a list that looks through 1,950 listings took
-- 4.6 seconds. PL/pgSQL keeps the plan of a query for the connection. The same checks take less than half of the time, and many an eighth, and that list
-- 0.6 seconds. It is what 0225 did for the checks of the cellar.
--
-- The questions are the old ones, word for word, inside "return (...)" or "return query", or with "into" and the names of the answers. Only
-- chats_of is put another way: "one chat, or all of them" is now two questions. What is kept is the plan and not the answer. Each call reads
-- the rows as the statement that asks sees them, as before.
--
-- "return (...)" would refuse a second row, where SQL took the first. There is none: each asks for one row by its key, or counts.
-- A replaced function keeps its owner and its grants. No table is locked, and a read that runs goes on: the old and the new functions agree.
do $$begin
 if to_regprocedure('public.record_bottle_claim(uuid,jsonb)') is null then raise exception using errcode='55000',message='MEMBER_CHECK_PLANS_REQUIRES_0237';end if;
end $$;

-- Who somebody is.
create or replace function member_internal.standing(p_member_id uuid,out joined boolean,out age_confirmed boolean,out consent_given boolean,out consent_withdrawn boolean)
language plpgsql stable security definer set search_path='' as $$ begin
 select exists(select 1 from public.member_profiles p join public.actors a on a.id=p.actor_id
    join auth.users u on u.id=a.auth_user_id and u.deleted_at is null
   where p.member_id=p_member_id and p.closed_at is null and a.disabled_at is null),
  coalesce(y.rule_version=r.age_version,false),coalesce(c.agreed and c.version=r.consent_version,false),coalesce(not c.agreed,false)
 into joined,age_confirmed,consent_given,consent_withdrawn from member_internal.rules() r
 left join lateral (select x.rule_version from public.age_confirmations x where x.member_id=p_member_id order by x.id desc limit 1) y on true
 left join lateral (select x.agreed,x.version from public.member_consents x where x.member_id=p_member_id and x.purpose=r.consent_purpose
  order by x.id desc limit 1) c on true;end $$;
create or replace function member_internal.actor_standing(p_actor uuid,out joined boolean,out age_confirmed boolean,out consent_given boolean,out consent_withdrawn boolean)
language plpgsql stable security definer set search_path='' as $$ begin
 select s.* into joined,age_confirmed,consent_given,consent_withdrawn from member_internal.standing((select p.member_id from public.member_profiles p where p.actor_id=p_actor and p.closed_at is null)) s;end $$;

-- What stands between two people, and what a moderator has hidden.
create or replace function member_internal.blocked_between(p_one uuid,p_other uuid) returns boolean
language plpgsql stable security definer set search_path='' as $$ begin return (
 select exists(select 1 from public.member_blocks b where (b.blocker_actor_id=p_one and b.blocked_actor_id=p_other) or (b.blocker_actor_id=p_other and b.blocked_actor_id=p_one))
);end $$;
create or replace function member_internal.is_hidden(p_kind text,p_item uuid) returns boolean
language plpgsql stable security definer set search_path='' as $$ begin return (
 select coalesce((select m.action='hide' from public.moderation_actions m where m.kind=p_kind and m.item_id=p_item and m.action in ('hide','restore') order by m.number desc limit 1),false)
);end $$;
create or replace function member_internal.suspensions(p_actor uuid) returns setof public.moderation_actions
language plpgsql stable security definer set search_path='' as $$ begin return query
 select m.* from public.moderation_actions m where m.author_actor_id=p_actor and m.action='suspend' and (m.until is null or m.until>clock_timestamp())
  and m.id>coalesce((select max(l.id) from public.moderation_actions l where l.author_actor_id=p_actor and l.action='lift'),0);end $$;
create or replace function member_internal.is_suspended(p_actor uuid) returns boolean
language plpgsql stable security definer set search_path='' as $$ begin return (
 select exists(select 1 from member_internal.suspensions(p_actor))
);end $$;

-- Profiles and posts.
create or replace function member_internal.relation(p_viewer uuid,p_member_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$ begin return (
 select jsonb_build_object('iFollow',coalesce(max(f.state) filter(where f.followed_id=p_member_id),'no'),
  'followsMe',coalesce(max(f.state) filter(where f.follower_id=p_member_id),'no'))
 from public.member_profiles me join public.member_follows f on (f.follower_id=me.member_id and f.followed_id=p_member_id) or (f.follower_id=p_member_id and f.followed_id=me.member_id)
 where me.actor_id=p_viewer and me.closed_at is null
);end $$;
create or replace function member_internal.profile_access(p_viewer uuid,p_member_id uuid) returns text
language plpgsql stable security definer set search_path='' as $$ begin return (
 select case when p.audience='everyone' or (p.audience='members' and v.reads) then 'full'
   when p.audience='followers' and v.reads then case when member_internal.relation(p_viewer,p_member_id)->>'iFollow'='yes' then 'full' else 'name_only' end end
 from public.member_profiles p cross join lateral member_internal.standing(p.member_id) s
  cross join lateral (select t.joined and t.age_confirmed reads from member_internal.actor_standing(p_viewer) t) v
 where p.member_id=p_member_id and s.joined and not s.consent_withdrawn and not member_internal.blocked_between(p_viewer,p.actor_id)
  and not member_internal.is_hidden('member_profile',p_member_id)
);end $$;
create or replace function member_internal.page_shows(p_viewer uuid,p_page uuid,p_team uuid) returns boolean
language plpgsql stable security definer set search_path='' as $$ begin return (
 select member_internal.can_see(p_viewer,'producer_page',p_page) and not exists(select 1 from public.producer_claims c where c.claim_id=p_team and c.state='taken_away')
);end $$;
create or replace function member_internal.post_opens(p_viewer uuid,p_post uuid,p_report boolean) returns boolean
language plpgsql stable security definer set search_path='' as $$ begin return (
 select coalesce((select not member_internal.is_hidden('post',p.post_id) and case when p.page_id is not null then member_internal.page_shows(p_viewer,p.page_id,p.team_id) and (p.audience='everyone'
   or (v.joined and ((v.age_confirmed and p.audience='members') or (a.actor_id=p_viewer and member_internal.post_part(a.member_id,p)='writer'))))
  else (coalesce(a.actor_id=p_viewer and s.joined,false) or (
   (p_report or not (member_internal.blocked_between(p_viewer,a.actor_id) or s.consent_withdrawn or (a.closed_at is null and not s.joined)))
   and (p.audience='everyone' or (v.joined and v.age_confirmed and (p.audience='members'
    or (p.audience='followers' and (p_report or member_internal.relation(p_viewer,a.member_id)->>'iFollow'='yes'))))))) end
  from public.posts p join public.member_profiles a on a.member_id=p.author_member_id
   cross join lateral member_internal.standing(a.member_id) s cross join lateral member_internal.actor_standing(p_viewer) v
  where p.post_id=p_post),false)
);end $$;
create or replace function member_internal.writer_opens(p_viewer uuid,p_writer uuid,p_post uuid) returns boolean
language plpgsql stable security definer set search_path='' as $$ begin return (
 select coalesce((select (t.page_id is not null or not member_internal.blocked_between(a.actor_id,w.actor_id)) and (coalesce(a.actor_id=p_viewer and s.joined,false)
   or not (member_internal.blocked_between(p_viewer,a.actor_id) or s.consent_withdrawn or (a.closed_at is null and not s.joined)))
  from public.member_profiles a cross join lateral member_internal.standing(a.member_id) s
   join public.posts t on t.post_id=p_post join public.member_profiles w on w.member_id=t.author_member_id
  where a.member_id=p_writer),false)
);end $$;
create or replace function member_internal.comment_opens(p_viewer uuid,c public.comments,p_report boolean) returns boolean
language plpgsql stable security definer set search_path='' as $$ begin return (
 select coalesce(c.deleted_at is null and not member_internal.is_hidden('comment',c.comment_id)
  and (p_report or member_internal.writer_opens(p_viewer,c.author_member_id,c.post_id)),false)
);end $$;

-- Chats. One question for one chat and one for all of them: a plan that has to serve both reads every chat of the person for each message.
create or replace function member_internal.chats_of(p_member uuid,p_chat uuid) returns table(chat_id uuid,at timestamptz,opened bigint,other_id uuid,other_actor uuid,joined boolean,left_at timestamptz,
 seen_at timestamptz,other_joined boolean,other_left_at timestamptz,other_seen_at timestamptz,other_open boolean,silent boolean,state text)
language plpgsql stable security definer set search_path='' as $$ begin
 if p_chat is null then return query
 select c.chat_id,c.at,c.opened,m.other_id,them.actor_id,m.joined,m.left_at,m.seen_at,o.joined,o.left_at,o.seen_at,them.closed_at is null,s.consent_withdrawn,
  case when m.joined or exists(select 1 from public.messages t where t.chat_id=c.chat_id and t.deleted_at is null and not member_internal.is_hidden('message',t.message_id))
   then member_internal.chat_state(m.joined,m.left_at is not null,o.joined,o.left_at is not null,
    me.closed_at is null and them.closed_at is null and member_internal.blocked_between(me.actor_id,them.actor_id),not s.joined or s.consent_withdrawn) end
 from public.conversation_members m join public.conversations c on c.chat_id=m.chat_id join public.conversation_members o on o.chat_id=m.chat_id and o.member_id=m.other_id
  join public.member_profiles me on me.member_id=m.member_id join public.member_profiles them on them.member_id=m.other_id
  cross join lateral member_internal.standing(m.other_id) s
 where m.member_id=p_member;
 else return query
 select c.chat_id,c.at,c.opened,m.other_id,them.actor_id,m.joined,m.left_at,m.seen_at,o.joined,o.left_at,o.seen_at,them.closed_at is null,s.consent_withdrawn,
  case when m.joined or exists(select 1 from public.messages t where t.chat_id=c.chat_id and t.deleted_at is null and not member_internal.is_hidden('message',t.message_id))
   then member_internal.chat_state(m.joined,m.left_at is not null,o.joined,o.left_at is not null,
    me.closed_at is null and them.closed_at is null and member_internal.blocked_between(me.actor_id,them.actor_id),not s.joined or s.consent_withdrawn) end
 from public.conversation_members m join public.conversations c on c.chat_id=m.chat_id join public.conversation_members o on o.chat_id=m.chat_id and o.member_id=m.other_id
  join public.member_profiles me on me.member_id=m.member_id join public.member_profiles them on them.member_id=m.other_id
  cross join lateral member_internal.standing(m.other_id) s
 where m.member_id=p_member and m.chat_id=p_chat;end if;end $$;

-- Reviews and prices.
create or replace function member_internal.review_opens(p_viewer uuid,r public.wine_reviews,p_report boolean) returns boolean
language plpgsql stable security definer set search_path='' as $$ begin return (
 select coalesce((select not member_internal.is_hidden('wine_review',r.review_id) and (coalesce(a.actor_id=p_viewer and s.joined,false) or (
   (p_report or not (member_internal.blocked_between(p_viewer,a.actor_id) or s.consent_withdrawn or not s.joined))
   and (r.audience='everyone' or (v.joined and v.age_confirmed and (r.audience='members'
    or (r.audience='followers' and (p_report or member_internal.relation(p_viewer,a.member_id)->>'iFollow'='yes')))))))
  from public.member_profiles a cross join lateral member_internal.standing(a.member_id) s cross join lateral member_internal.actor_standing(p_viewer) v
  where a.member_id=r.member_id),false)
);end $$;
create or replace function member_internal.price_opens(c public.wine_prices,p_report boolean) returns boolean
language plpgsql stable security definer set search_path='' as $$ begin return (
 select not member_internal.is_hidden('wine_price',c.price_id) and (p_report or coalesce((select s.joined and not s.consent_withdrawn from member_internal.standing(c.member_id) s),false))
);end $$;

-- Listings and enquiries.
create or replace function member_internal.listing_state(l public.listings) returns text
language plpgsql stable security definer set search_path='' as $$ begin return (
 select member_internal.listing_state_of(l.outcome is not null,exists(select 1 from public.listing_offers o where o.listing_id=l.listing_id and o.state='accepted'),l.bottle_gone,
  (select member_internal.is_suspended(p.actor_id) or not (member_internal.standing(p.member_id)).joined from public.member_profiles p where p.member_id=l.seller_id),l.expires_at<=clock_timestamp())
);end $$;
create or replace function member_internal.listing_opens(p_viewer uuid,l public.listings,p_report boolean) returns boolean
language plpgsql stable security definer set search_path='' as $$ begin return (
 select coalesce((select l.wiped_at is null and not member_internal.is_hidden('listing',l.listing_id) and v.joined and case when a.actor_id=p_viewer then not p_report else v.age_confirmed
   and (p_report or not (member_internal.blocked_between(p_viewer,a.actor_id) or (member_internal.standing(a.member_id)).consent_withdrawn or not (member_internal.standing(a.member_id)).joined))
   and (n.state='open' or ((p_report or n.state<>'paused') and exists(select 1 from public.listing_enquiries q join public.member_profiles b on b.member_id=q.buyer_id
    where q.listing_id=l.listing_id and q.deleted_at is null and b.actor_id=p_viewer and b.closed_at is null))) end
  from public.member_profiles a cross join lateral member_internal.actor_standing(p_viewer) v cross join lateral (select member_internal.listing_state(l) state) n
  where a.member_id=l.seller_id),false)
);end $$;
create or replace function member_internal.enquiry_opens(p_viewer uuid,q public.listing_enquiries,p_report boolean) returns boolean
language plpgsql stable security definer set search_path='' as $$ begin return (
 select coalesce((select q.deleted_at is null and not member_internal.is_hidden('listing_enquiry',q.enquiry_id) and v.joined and case when b.actor_id=p_viewer then not p_report
   else a.actor_id=p_viewer and a.closed_at is null and v.age_confirmed and (p_report or not (member_internal.blocked_between(p_viewer,b.actor_id) or (member_internal.standing(b.member_id)).consent_withdrawn or not (member_internal.standing(b.member_id)).joined)) end
  from public.listings l join public.member_profiles a on a.member_id=l.seller_id join public.member_profiles b on b.member_id=q.buyer_id
   cross join lateral member_internal.actor_standing(p_viewer) v where l.listing_id=q.listing_id),false)
);end $$;

-- Clubs and tastings.
create or replace function member_internal.club_apart(p_club uuid,p_actor uuid,p_new public.member_blocks default null) returns boolean
language plpgsql stable security definer set search_path='' as $$ begin return (
 select exists(select 1 from public.club_members o join public.member_blocks b on (b.blocker_actor_id=p_actor and b.blocked_actor_id=o.actor_id) or (b.blocker_actor_id=o.actor_id and b.blocked_actor_id=p_actor)
  where o.club_id=p_club and o.place='organiser' and o.organiser_since<coalesce((select m.organiser_since from public.club_members m where m.club_id=p_club and m.actor_id=p_actor),'infinity')
   and (b.blocker_actor_id,b.member_id) is distinct from ((p_new).blocker_actor_id,(p_new).member_id))
);end $$;
create or replace function member_internal.club_place(p_actor uuid,p_club uuid,out place text,out since timestamptz)
language plpgsql stable security definer set search_path='' as $$ begin
 select coalesce(m.place,case when r.club_id is not null then 'removed' else 'none' end),coalesce(m.since,r.since) into place,since from (select 1) x
  left join public.club_members m on m.club_id=p_club and m.actor_id=p_actor and not member_internal.club_apart(p_club,p_actor)
  left join public.club_removals r on r.club_id=p_club and r.actor_id=p_actor;end $$;
create or replace function member_internal.club_opens(p_viewer uuid,c public.clubs) returns boolean
language plpgsql stable security definer set search_path='' as $$ begin return (
 select not member_internal.is_hidden('club',c.club_id) and ((c.closed_at is null and c.access<>'private')
  or exists(select 1 from member_internal.actor_standing(p_viewer) v cross join member_internal.club_place(p_viewer,c.club_id) m
   where v.joined and v.age_confirmed and (m.place in ('member','organiser') or (m.place='invited' and c.closed_at is null))))
);end $$;
create or replace function member_internal.note_opens(p_viewer uuid,n public.event_notes,p_report boolean) returns boolean
language plpgsql stable security definer set search_path='' as $$ begin return (
 select coalesce((select v.joined and (n.actor_id=p_viewer or (v.age_confirmed and w.shown_at is not null and (member_internal.event_standing(e,p_viewer)).takes_part
   and (p_report or not (member_internal.blocked_between(p_viewer,n.actor_id) or (member_internal.standing(n.member_id)).consent_withdrawn))))
  from public.event_wines w join public.club_events e on e.event_id=w.event_id cross join lateral member_internal.actor_standing(p_viewer) v where w.pour_id=n.pour_id),false)
);end $$;

notify pgrst,'reload schema';
