-- Down 0220: what was there before it. It stops while a producer page was ever added, or a report or a decision names one.
-- Only the first lock waits. If another is busy, the file stops with 55P03 before it changes anything: run it again.
lock table public.actors in access exclusive mode;
lock table public.member_profiles,public.member_blocks,public.wine_pages,public.content_reports,public.moderation_actions,public.producer_pages,public.producer_claims,public.producer_decisions,
 public.producer_places,public.producer_invites,public.producer_history,public.producer_saves,public.surface_switches,public.write_allowances,member_internal.allowance_uses,member_internal.requests
 in access exclusive mode nowait;
do $$begin
 if exists(select 1 from public.producer_pages) or exists(select 1 from public.content_reports where kind='producer_page') or exists(select 1 from public.moderation_actions where kind='producer_page') then
  raise exception using errcode='55000',message='PRODUCER_PAGES_DOWN_REQUIRES_NO_ROWS';end if;
end $$;
-- Its triggers on the profiles and the blocks go with it.
drop function member_internal.end_producer_part() cascade;
-- The four that knew every other kind take their names back.
drop function member_internal.item_facts(text,uuid),member_internal.can_see(uuid,text,uuid),member_internal.could_open(uuid,text,uuid),member_internal.is_party(uuid,text,uuid);
alter function member_internal.item_facts_but_pages(text,uuid) rename to item_facts;
alter function member_internal.can_see_but_pages(uuid,text,uuid) rename to can_see;
alter function member_internal.could_open_but_pages(uuid,text,uuid) rename to could_open;
alter function member_internal.is_party_but_pages(uuid,text,uuid) rename to is_party;
drop function public.write_producer(uuid,jsonb),public.read_producers(jsonb),public.public_producers(jsonb),
 member_internal.producers_view(public.member_profiles,jsonb),member_internal.producer_query_ok(jsonb,text[]),member_internal.first_fifty(jsonb),member_internal.page_name(uuid),
 member_internal.page_card(public.producer_pages),member_internal.judge_claim(public.member_profiles,jsonb),member_internal.act_on_page(public.member_profiles,jsonb),
 member_internal.producer_command_ok(jsonb),member_internal.end_page_place(uuid,uuid,text,uuid),member_internal.only_manager(uuid,uuid),member_internal.end_page_team(uuid,text),
 member_internal.can_join_team(uuid,uuid),member_internal.can_act_now(uuid),member_internal.page_hidden_for(uuid),member_internal.page_party(uuid,uuid),member_internal.page_role(uuid,uuid),member_internal.page_place(uuid,uuid),member_internal.page_team(uuid);
drop table public.producer_saves,public.producer_history,public.producer_invites,public.producer_places,public.producer_decisions,public.producer_claims,public.producer_pages;
drop index public.wine_pages_producer_key_idx;
drop function member_internal.producer_words_ok(jsonb,integer,boolean),member_internal.producer_name_ok(text),member_internal.producer_search(text),member_internal.producer_key(text),
 member_internal.letter_marks();
delete from public.surface_switches where kind='producer_page';
delete from public.write_allowances where action in ('producer_add','producer_claim','producer_edit','producer_invite','producer_join');
delete from member_internal.requests where kind in ('producer_add_page','producer_claim','producer_withdraw_claim','producer_save_page','producer_invite','producer_withdraw_invite','producer_answer_invite','producer_set_role','producer_remove_member','producer_leave','producer_decide_claim','producer_end_team');
notify pgrst,'reload schema';
