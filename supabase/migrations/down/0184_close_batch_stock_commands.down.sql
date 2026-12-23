-- Down 0184: put back exactly what 0178 granted, to signed-in people only. This reopens the late-move fault that 0184
-- describes. No row changes, so it never refuses.
grant execute on function public.pilot_materialize_bottles_batch(uuid,uuid,uuid,jsonb),public.pilot_commit_batch_move(uuid,uuid,uuid,jsonb) to authenticated;
notify pgrst,'reload schema';
