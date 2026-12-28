-- Down 0212: 0211 as it was. 0212 stores no row, so nothing is lost and nothing is refused. Every bottle keeps its history; this
-- takes away only the functions that read it.
drop function public.read_personal_bottle_history(uuid,text),member_internal.bottle_lines(public.physical_bottles),member_internal.bottle_place(uuid,uuid);
notify pgrst,'reload schema';
