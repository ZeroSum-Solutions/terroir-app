-- Down 0240: 0239 as it was. 0240 stores no row, so nothing is lost and nothing is refused. Nobody gets a copy of what they wrote, or a file of all
-- their bottles, any more.
drop function public.read_feed_records(text),public.read_wine_review_records(text),public.read_my_bottle_records(text);
notify pgrst,'reload schema';
