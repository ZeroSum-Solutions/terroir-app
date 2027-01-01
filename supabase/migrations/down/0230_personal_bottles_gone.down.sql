-- Down 0230: 0229 as it was. 0230 stores no row, so nothing is lost and nothing is refused. Nobody finds a bottle that is gone in a list any more.
drop function public.read_my_gone_bottles(text);
notify pgrst,'reload schema';
