-- Down 0222: what was there before it. It stops while a review or a price was ever written, or a report or a decision names one.
-- Only the first lock waits. If another is busy, the file stops with 55P03 before it changes anything: run it again.
lock table public.actors in access exclusive mode;
lock table public.member_profiles,public.wine_pages,public.wine_page_editions,public.content_reports,public.moderation_actions,public.wine_reviews,public.wine_review_versions,public.wine_prices,
 public.surface_switches,public.write_allowances,member_internal.allowance_uses,member_internal.requests in access exclusive mode nowait;
do $$begin
 if exists(select 1 from public.wine_reviews) or exists(select 1 from public.wine_prices) or exists(select 1 from public.content_reports where kind='wine_review') or exists(select 1 from public.content_reports where kind='wine_price') or exists(select 1 from public.moderation_actions where kind='wine_review') or exists(select 1 from public.moderation_actions where kind='wine_price') then
  raise exception using errcode='55000',message='WINE_REVIEWS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;
-- Its trigger on the profiles goes with it.
drop function member_internal.end_wine_reviews() cascade;
create or replace function member_internal.item_facts_but_pages(p_kind text,p_item uuid,out author_member_id uuid,out author_actor_id uuid,out shared boolean,
 out deleted boolean,out made_at timestamptz,out words text,out photos jsonb) returns setof record
language sql stable security definer set search_path='' as $$
 select p.member_id,p.actor_id,false,not s.joined,p.joined_at,p.display_name||' (@'||p.handle||')','[]'::jsonb
 from public.member_profiles p cross join lateral member_internal.standing(p.member_id) s where p_kind='member_profile' and p.member_id=p_item
 union all
 select a.member_id,a.actor_id,true,w.merged_into is not null,w.added_at,
  concat_ws(E'\n',w.producer,w.name,'Style: '||w.style,'Country: '||w.country,'Region: '||w.region,'Grapes: '||nullif(array_to_string(w.grapes,', '),'')),'[]'::jsonb
 from public.wine_pages w join public.member_profiles a on a.member_id=w.added_by where p_kind='wine_page' and w.wine_id=p_item
 union all
 select a.member_id,a.actor_id,false,t.deleted_at is not null,t.posted_at,coalesce(t.text,''),member_internal.item_photos_for_report('post',t.post_id)
 from public.posts t join public.member_profiles a on a.member_id=t.author_member_id where p_kind='post' and t.post_id=p_item
 union all
 select a.member_id,a.actor_id,false,c.deleted_at is not null,c.written_at,coalesce(c.text,''),'[]'::jsonb
 from public.comments c join public.member_profiles a on a.member_id=c.author_member_id where p_kind='comment' and c.comment_id=p_item
 union all
 select a.member_id,a.actor_id,false,m.deleted_at is not null,m.written_at,coalesce(nullif(concat_ws(E'\n',m.text,(select concat_ws(' ',n.w->>'producer',n.w->>'name',n.w->>'vintage')
   from (select member_internal.name_wine(m.wine_id,m.edition_id) w) n where n.w is not null)),''),''),member_internal.item_photos_for_report('message',m.message_id)
 from public.messages m join public.member_profiles a on a.member_id=m.writer_id where p_kind='message' and m.message_id=p_item
 union all
 select a.member_id,a.actor_id,true,l.removed_at is not null,l.published_at,member_internal.lesson_words(v),'[]'::jsonb
 from public.lessons l cross join lateral member_internal.lesson_newest(l.lesson_id) v join public.member_profiles a on a.member_id=v.published_by
 where p_kind='lesson' and l.lesson_id=p_item
 union all
 select a.member_id,a.actor_id,false,l.wiped_at is not null,l.listed_at,concat_ws(E'\n',nullif(concat_ws(' ',n.w->>'producer',n.w->>'name',replace(n.w->>'vintage','non_vintage','non-vintage')),''),
  member_internal.price_words(l.amount_minor,l.currency),l.note),'[]'::jsonb
 from public.listings l join public.member_profiles a on a.member_id=l.seller_id cross join lateral (select member_internal.name_wine(l.wine_id,l.edition_id) w) n
 where p_kind='listing' and l.listing_id=p_item
 union all
 select a.member_id,a.actor_id,false,q.deleted_at is not null,q.asked_at,coalesce(q.words,''),'[]'::jsonb
 from public.listing_enquiries q join public.member_profiles a on a.member_id=q.buyer_id where p_kind='listing_enquiry' and q.enquiry_id=p_item $$;
create or replace function member_internal.can_see_but_pages(p_viewer uuid,p_kind text,p_item uuid) returns boolean language plpgsql stable security definer set search_path='' as $$
begin if p_kind='member_profile' then
  return not member_internal.is_hidden(p_kind,p_item) and (
   coalesce((select p.actor_id=p_viewer and (member_internal.standing(p.member_id)).joined from public.member_profiles p where p.member_id=p_item),false)
   or coalesce(member_internal.profile_access(p_viewer,p_item)='full',false));
 end if;
 -- Everyone, while the page itself stands. One that was merged is gone: a lane asks wine_now first.
 if p_kind='wine_page' then return exists(select 1 from member_internal.wine_now(p_item,null) n where n.wine_id=p_item);end if;
 -- Its owner, on the same terms as the commands and the reads. Anyone else gets a no: the photo may be on a post too.
 if p_kind='storage_unit' then return exists(select 1 from public.storage_units u join public.personal_contexts c on c.id=u.owner_tenant_id
  join public.tenants t on t.id=c.id and t.archived_at is null join public.scope_grants g on g.tenant_id=c.id and g.actor_id=c.owner_actor_id
  and g.scope_kind='personal' and g.can_manage_collection and g.revoked_at is null where u.unit_id=p_item and c.owner_actor_id=p_viewer);end if;
 if p_kind='post' then return exists(select 1 from public.posts t where t.post_id=p_item and t.deleted_at is null) and member_internal.post_opens(p_viewer,p_item,false);end if;
 if p_kind='comment' then return coalesce((select member_internal.post_opens(p_viewer,c.post_id,false) and member_internal.comment_opens(p_viewer,c,false) from public.comments c where c.comment_id=p_item),false);end if;
 if p_kind='message' then return member_internal.message_opens(p_viewer,p_item,false);end if;
 -- Everyone, whatever stands between them and the moderator who wrote it.
 if p_kind='lesson' then return exists(select 1 from public.lessons l where l.lesson_id=p_item and l.removed_at is null) and not member_internal.is_hidden('lesson',p_item);end if;
 if p_kind='listing' then return coalesce((select member_internal.listing_opens(p_viewer,l,false) from public.listings l where l.listing_id=p_item),false);end if;
 if p_kind='listing_enquiry' then return coalesce((select member_internal.enquiry_opens(p_viewer,q,false) from public.listing_enquiries q where q.enquiry_id=p_item),false);end if;
 raise exception using errcode='42501',message='SAFETY_NOT_OPEN';end $$;
create or replace function member_internal.could_open_but_pages(p_actor uuid,p_kind text,p_item uuid) returns boolean language sql stable security definer set search_path='' as $$
 select case p_kind when 'member_profile' then true when 'wine_page' then member_internal.can_see(p_actor,p_kind,p_item) when 'lesson' then member_internal.can_see(p_actor,p_kind,p_item)
  when 'post' then member_internal.post_opens(p_actor,p_item,true)
  when 'comment' then coalesce((select member_internal.post_opens(p_actor,c.post_id,true) and member_internal.comment_opens(p_actor,c,true) from public.comments c where c.comment_id=p_item),false)
  when 'message' then member_internal.message_opens(p_actor,p_item,true)
  when 'listing' then coalesce((select member_internal.listing_opens(p_actor,l,true) from public.listings l where l.listing_id=p_item),false)
  when 'listing_enquiry' then coalesce((select member_internal.enquiry_opens(p_actor,q,true) from public.listing_enquiries q where q.enquiry_id=p_item),false) else false end $$;
create or replace function member_internal.is_party_but_pages(p_actor uuid,p_kind text,p_item uuid) returns boolean language plpgsql stable security definer set search_path='' as $$
begin
 if coalesce(p_kind not in ('member_profile','wine_page','post','comment','message','lesson','listing','listing_enquiry'),true) then raise exception using errcode='42501',message='SAFETY_NOT_OPEN';end if;
 return exists(select 1 from member_internal.item_facts(p_kind,p_item) f where f.author_actor_id=p_actor)
  or exists(select 1 from public.content_reports r where r.kind=p_kind and r.item_id=p_item and r.author_actor_id=p_actor)
  or (p_kind='message' and exists(select 1 from public.messages t join public.conversation_members s on s.chat_id=t.chat_id join public.member_profiles p on p.member_id=s.member_id
   where t.message_id=p_item and p.actor_id=p_actor))
  or (p_kind='lesson' and exists(select 1 from public.lesson_versions v join public.member_profiles a on a.member_id=v.published_by where v.lesson_id=p_item and a.actor_id=p_actor))
  or (p_kind='listing' and exists(select 1 from public.listing_enquiries q join public.member_profiles a on a.member_id=q.buyer_id where q.listing_id=p_item and a.actor_id=p_actor))
  or (p_kind='listing_enquiry' and exists(select 1 from public.listing_enquiries q join public.listings l on l.listing_id=q.listing_id
   join public.member_profiles a on a.member_id=l.seller_id where q.enquiry_id=p_item and a.actor_id=p_actor));end $$;
drop function public.write_wine_review(uuid,jsonb),public.write_wine_price(uuid,jsonb),public.read_wine_reviews(jsonb),public.public_wine_reviews(jsonb),
 member_internal.hold_profile(uuid),member_internal.reviews_view(public.member_profiles,jsonb),member_internal.reviews_query_ok(jsonb),
 member_internal.review_view(uuid,public.wine_reviews,uuid,uuid,jsonb),member_internal.price_since(),member_internal.prices_now(uuid,uuid),member_internal.wine_rating(uuid,uuid),
 member_internal.reviews_now(uuid,uuid),member_internal.works_for(uuid,uuid),member_internal.wine_line(uuid,uuid),member_internal.price_opens(public.wine_prices,boolean),
 member_internal.review_opens(uuid,public.wine_reviews,boolean);
drop table public.wine_prices,public.wine_review_versions,public.wine_reviews;
drop function member_internal.review_words_ok(text);
delete from public.surface_switches where kind in ('wine_review','wine_price');
delete from public.write_allowances where action in ('review','price');
delete from member_internal.requests where kind in ('review_write','review_delete','price_add','price_delete');
notify pgrst,'reload schema';
