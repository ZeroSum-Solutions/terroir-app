-- Down 0175: remove the restaurant onboarding functions, their internal schema and the request-key table. Businesses,
-- venues, places, grants, actors, catalogue rows and approvals made through them are ordinary rows of 0151-0167
-- tables and are kept; only the stored replay results of create, add-venue and add-wines requests are dropped.
drop function public.pilot_setup_status();
drop function public.pilot_team_list(uuid);
drop function public.pilot_team_revoke(uuid,uuid);
drop function public.pilot_team_set_access(uuid,uuid,text,text);
drop function public.pilot_setup_add_wines(uuid,uuid,uuid,jsonb);
drop function public.pilot_setup_update_venue(uuid,uuid,text,jsonb);
drop function public.pilot_setup_add_venue(uuid,uuid,text,jsonb);
drop function public.pilot_setup_create_restaurant(uuid,text,text,jsonb);
drop table public.pilot_setup_requests;
drop schema setup_internal cascade;

notify pgrst,'reload schema';
