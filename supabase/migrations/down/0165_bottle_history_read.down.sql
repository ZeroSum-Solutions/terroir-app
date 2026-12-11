-- Only the owned disposable target, via guarded psql -X -1 -v ON_ERROR_STOP=1.
-- No rows/schema parents are removed: this extension owns one read-only function.
drop function public.pilot_read_bottle_history(uuid,uuid,uuid,uuid,text,uuid,integer);
notify pgrst,'reload schema';
