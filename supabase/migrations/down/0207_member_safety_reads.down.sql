-- Down 0207: 0206 as it was. 0207 stores no row, so nothing is lost and nothing is refused. Reports and decisions stay; while
-- it is down nobody can read them through the app.
drop function public.read_my_standing(),public.read_my_reports(text),public.read_my_notices(text),public.read_case_desk(text,text),public.read_case(text,uuid,text),
 member_internal.case_row(text,uuid),member_internal.report_outcome(public.content_reports),member_internal.case_name(uuid),
 member_internal.suspension_view(public.moderation_actions),member_internal.safety_answer(text,jsonb);
notify pgrst,'reload schema';
