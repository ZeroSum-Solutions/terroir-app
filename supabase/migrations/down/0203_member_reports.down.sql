-- Down 0203: 0202 as it was. It stops while there is a report: somebody asked for help, and the copy is the only evidence.
-- Only the first lock waits. If another is busy, the file stops with 55P03 before it changes anything: run it again.
lock table public.actors in access exclusive mode;
lock table public.member_profiles,public.content_reports in access exclusive mode nowait;
do $$begin
 if exists(select 1 from public.content_reports) then raise exception using errcode='55000',message='MEMBER_REPORTS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;
drop function public.report_content(uuid,text,uuid,text,text),member_internal.lock_item(text,uuid),member_internal.reports_closed(text,uuid),
 member_internal.is_hidden(text,uuid),member_internal.could_open(uuid,text,uuid),member_internal.item_facts(text,uuid);
drop table public.content_reports;
drop function member_internal.words_ok(text,integer);
delete from public.write_allowances where action='report';
delete from member_internal.requests where kind='report';
notify pgrst,'reload schema';
