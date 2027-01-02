-- 0241: readers don't notice a suspension that was decided on something without its writer's name. It is Safety's rule for what src/domains/pilot/safety/port.ts
-- and src/domains/pilot/market/rules.ts show. Two functions, and two that ask them: report_outcome of 0232 and listing_state of 0238. No table and no row.
-- Additive. Requires 0240.
--
-- NO NAME. Readers never learn who wrote a page's post or added a price, nor which profile a former member has now. Whoever reported such an item reads
-- `acted` and when. Until now every suspension paused the person's listings, which carry their name, at that very moment. Its lift opened them again and
-- turned the report to `reversed` in the same moment.
-- NOW. A suspension that was decided on such an item leaves the listings open, and its lift turns no report: 0232 said so for a page's post, and here it
-- holds for all of them. Buyers can ask and offer. The seller can decline an offer and end the listing, as market/port.ts has it, and nothing else until it
-- ends. One that was decided on something with the name on it pauses the listings as before. Of two that run at once, that one decides.
-- Whether the writer has left is asked at each read and not at the decision. That is safe: nobody can join again while they are suspended. For a lift it is
-- asked as of that lift, so what was told before they left stays told.
-- STAYS. Photos on posts don't change with a suspension at all. And a block by a suspended organiser of a club ends their own place where another one could
-- run the club (0235), on purpose: that can hint at a suspension after an act of their own, and not at the moment of the decision.
-- A migration that lets readers notice a suspension in another place asks suspended_by_name, and one whose readers don't see who wrote an item adds that
-- to is_unsigned.
do $$begin
 if to_regprocedure('public.read_my_bottle_records(text)') is null then
  raise exception using errcode='55000',message='UNSIGNED_ITEMS_REQUIRES_0240';end if;
end $$;

-- Whether readers saw this item at a moment without the name of whoever wrote it, and a moderator can still suspend that person over it. 'infinity' is now. A
-- report keeps who wrote an item that is gone. Somebody who has left is "Former member", also on what they wrote before.
create function member_internal.is_unsigned(p_kind text,p_item uuid,p_at timestamptz) returns boolean
language plpgsql stable security definer set search_path='' as $$
begin
 return p_kind='wine_price' or (p_kind='post' and exists(select 1 from public.posts t where t.post_id=p_item and t.page_id is not null))
  or exists(select 1 from public.content_reports r join public.member_profiles w on w.member_id=r.author_member_id where r.kind=p_kind and r.item_id=p_item and w.closed_at<=p_at);
end $$;
-- Whether others may notice now that this person is suspended.
create function member_internal.suspended_by_name(p_actor uuid) returns boolean
language plpgsql stable security definer set search_path='' as $$
begin
 return exists(select 1 from member_internal.suspensions(p_actor) s where not member_internal.is_unsigned(s.kind,s.item_id,'infinity'));
end $$;

-- 0232's. A lift takes nothing back for what has no name on it: two things that turn at one moment would name its writer.
create or replace function member_internal.report_outcome(r public.content_reports,out outcome text,out decided_at timestamptz)
language plpgsql stable security definer set search_path='' as $$
declare c public.moderation_actions%rowtype;taken_back boolean;
begin
 select * into c from public.moderation_actions m where m.kind=r.kind and m.item_id=r.item_id and m.action in ('dismiss','hide','warn','suspend') and m.reports_seen>=r.number
  order by m.number limit 1;
 if not found then outcome:='waiting';return;end if;
 decided_at:=c.created_at;
 taken_back:=case c.action
  when 'hide' then exists(select 1 from public.moderation_actions m where m.kind=r.kind and m.item_id=r.item_id and m.number>c.number and m.action='restore')
  when 'suspend' then exists(select 1 from public.moderation_actions m where m.author_actor_id=c.author_actor_id and m.id>c.id and m.action='lift' and (c.until is null or m.created_at<c.until)
   and not member_internal.is_unsigned(r.kind,r.item_id,m.created_at))
  else false end;
 outcome:=case when member_internal.is_hidden(r.kind,r.item_id) or (c.action<>'dismiss' and not taken_back) then 'acted' when taken_back then 'reversed' else 'not_acted' end;
end $$;

-- 0238's. Somebody whose account is turned off is away too.
create or replace function member_internal.listing_state(l public.listings) returns text
language plpgsql stable security definer set search_path='' as $$ begin return (
 select member_internal.listing_state_of(l.outcome is not null,exists(select 1 from public.listing_offers o where o.listing_id=l.listing_id and o.state='accepted'),l.bottle_gone,
  (select member_internal.suspended_by_name(p.actor_id) or not (member_internal.standing(p.member_id)).joined from public.member_profiles p where p.member_id=l.seller_id),l.expires_at<=clock_timestamp())
);end $$;

revoke all on function member_internal.is_unsigned(text,uuid,timestamptz),member_internal.suspended_by_name(uuid) from public,anon,authenticated,service_role;
notify pgrst,'reload schema';
