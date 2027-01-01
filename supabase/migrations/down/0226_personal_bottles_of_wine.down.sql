-- Down 0226: 0225 as it was. 0226 stores no row, so nothing is lost and nothing is refused. A wine page no longer shows one's own bottles.
drop function public.read_my_bottles_of_wine(uuid,uuid,text);
notify pgrst,'reload schema';
