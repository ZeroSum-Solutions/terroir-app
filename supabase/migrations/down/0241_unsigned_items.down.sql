-- Down 0241: 0240 as it was. 0241 stores no row, so nothing is lost and nothing is refused. Every suspension pauses the person's listings again, and a report
-- about a price or a former member reads `reversed` again when the suspension over it was lifted early.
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
  when 'suspend' then not exists(select 1 from public.posts t where r.kind='post' and t.post_id=r.item_id and t.page_id is not null)
   and exists(select 1 from public.moderation_actions m where m.author_actor_id=c.author_actor_id and m.id>c.id and m.action='lift' and (c.until is null or m.created_at<c.until))
  else false end;
 outcome:=case when member_internal.is_hidden(r.kind,r.item_id) or (c.action<>'dismiss' and not taken_back) then 'acted' when taken_back then 'reversed' else 'not_acted' end;
end $$;
create or replace function member_internal.listing_state(l public.listings) returns text
language plpgsql stable security definer set search_path='' as $$ begin return (
 select member_internal.listing_state_of(l.outcome is not null,exists(select 1 from public.listing_offers o where o.listing_id=l.listing_id and o.state='accepted'),l.bottle_gone,
  (select member_internal.is_suspended(p.actor_id) or not (member_internal.standing(p.member_id)).joined from public.member_profiles p where p.member_id=l.seller_id),l.expires_at<=clock_timestamp())
);end $$;
drop function member_internal.suspended_by_name(uuid),member_internal.is_unsigned(text,uuid,timestamptz);
notify pgrst,'reload schema';
