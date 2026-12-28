-- Down 0216: 0214 as it was. It stops while a chat was ever opened, also a left one, or a report names a message.
-- Only the first lock waits. If another is busy, the file stops with 55P03 before it changes anything: run it again.
lock table public.actors in access exclusive mode;
lock table public.member_profiles,public.content_reports,public.moderation_actions,public.member_media_uses,public.conversations,public.conversation_members,public.messages,
 public.wine_pages,public.wine_page_editions,public.surface_switches,public.write_allowances,member_internal.allowance_uses,member_internal.requests in access exclusive mode nowait;
do $$begin
 if exists(select 1 from public.conversations) or exists(select 1 from public.content_reports where kind='message') then raise exception using errcode='55000',message='CONVERSATIONS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;
-- Its trigger on the profiles goes with it.
drop function member_internal.end_chats() cascade;
create or replace function member_internal.item_facts(p_kind text,p_item uuid,out author_member_id uuid,out author_actor_id uuid,out shared boolean,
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
 from public.comments c join public.member_profiles a on a.member_id=c.author_member_id where p_kind='comment' and c.comment_id=p_item $$;
create or replace function member_internal.can_see(p_viewer uuid,p_kind text,p_item uuid) returns boolean
language plpgsql stable security definer set search_path='' as $$
begin
 if p_kind='member_profile' then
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
 raise exception using errcode='42501',message='SAFETY_NOT_OPEN';
end $$;
create or replace function member_internal.could_open(p_actor uuid,p_kind text,p_item uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select case p_kind when 'member_profile' then true when 'wine_page' then member_internal.can_see(p_actor,p_kind,p_item)
  when 'post' then member_internal.post_opens(p_actor,p_item,true)
  when 'comment' then coalesce((select member_internal.post_opens(p_actor,c.post_id,true) and member_internal.comment_opens(p_actor,c,true) from public.comments c where c.comment_id=p_item),false) else false end $$;
create or replace function member_internal.is_party(p_actor uuid,p_kind text,p_item uuid) returns boolean
language plpgsql stable security definer set search_path='' as $$
begin
 if coalesce(p_kind not in ('member_profile','wine_page','post','comment'),true) then raise exception using errcode='42501',message='SAFETY_NOT_OPEN';end if;
 return exists(select 1 from member_internal.item_facts(p_kind,p_item) f where f.author_actor_id=p_actor)
  or exists(select 1 from public.content_reports r where r.kind=p_kind and r.item_id=p_item and r.author_actor_id=p_actor);
end $$;
drop function public.send_message(uuid,jsonb),public.accept_chat(uuid,jsonb),public.leave_chat(uuid,jsonb),public.delete_message(uuid,jsonb),public.mark_chat_seen(uuid,jsonb),
 public.read_my_chats(text),public.read_my_requests(text),public.read_inbox_counts(),public.read_chat(uuid,text),public.read_chat_with(uuid),public.read_received_messages(text),public.read_my_messages(text),
 member_internal.chat_list(text,text),member_internal.listed_chats(public.member_profiles,boolean),member_internal.chat_view(public.member_profiles,uuid),member_internal.name_in_chat(uuid,uuid,boolean),
 member_internal.unread(public.member_profiles,uuid),member_internal.message_view(public.member_profiles,public.messages),member_internal.inbox_place(text),member_internal.inbox_answer(text,jsonb),
 member_internal.inbox_reader(),member_internal.inbox_done(uuid,text,text,uuid,boolean),member_internal.inbox_command(uuid,jsonb,text,text[]),member_internal.next_with(public.member_profiles,uuid),
 member_internal.can_reach(uuid,uuid),member_internal.hold_pair(public.member_profiles,uuid),member_internal.hold_chat(public.member_profiles,uuid),member_internal.message_opens(uuid,uuid,boolean),
 member_internal.chats_of(uuid,uuid),member_internal.next_message(boolean,boolean,boolean,boolean,boolean,boolean,boolean),member_internal.chat_state(boolean,boolean,boolean,boolean,boolean,boolean);
drop table public.messages,public.conversation_members,public.conversations;
delete from public.surface_switches where kind='message';
delete from public.write_allowances where action in ('message','message_request','accept_chat');
delete from member_internal.requests where kind in ('send_message','accept_chat','leave_chat','delete_message');
notify pgrst,'reload schema';
