-- Down 0221: the command goes. The wines and deliveries it saved are ordinary ones and stay.
drop function public.pilot_import_cellar(uuid,uuid,jsonb,jsonb);
notify pgrst,'reload schema';
