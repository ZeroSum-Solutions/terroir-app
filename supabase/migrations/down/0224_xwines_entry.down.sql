-- Down 0224: 0223 as it was. It holds no rows, so nothing is lost.
drop function public.public_wine_entry(text,text),member_internal.xwines_rating(numeric,integer);
notify pgrst,'reload schema';
