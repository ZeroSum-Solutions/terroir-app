-- Down 0180: remove the list functions, the stored answers and the record of which wine replaced which. Approvals made
-- or withdrawn through them are ordinary 0151 rows and are kept, so the list itself does not change.
-- Run after down/0181, which holds the prices.
drop function public.pilot_read_wine_list(uuid,uuid,text,text,uuid,integer);
drop function public.pilot_list_replace(uuid,uuid,uuid,uuid,jsonb);
drop function public.pilot_list_put_back(uuid,uuid,uuid,uuid);
drop function public.pilot_list_remove(uuid,uuid,uuid,uuid);
drop table public.pilot_list_replacements;
drop table public.pilot_list_requests;
drop schema list_internal cascade;

notify pgrst,'reload schema';
