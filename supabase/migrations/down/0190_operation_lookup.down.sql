-- Down 0190: remove the operation lookup. It holds no data and no write uses it.
drop function public.pilot_read_operation(uuid,uuid,uuid);
notify pgrst,'reload schema';
