-- 0184 close the batch stock commands. 0178 lets every signed-in person call them through the data API, but no screen or
-- route uses them yet, and a move sent late can record the wrong bottle. A move names a wine, a place, a quantity and how
-- many bottles the place held. If one bottle leaves and another delivery's bottle arrives before the request does, the
-- count still matches, and the ledger records the arrived bottle as moved instead of the one that was carried.
--
-- TO REOPEN: the migration that ships the batch screens must grant execute to authenticated again, and the same migration
-- must fix this first: the request carries the chosen bottles (their ids and versions) and the move compares them under
-- its locks, after the replay check, and asks for a new look when they differ. Do not grant it again without that.
--
-- Only the two public commands close. 0178's other functions live in stock_internal, no caller role can run them, and
-- the ledger's own deferred check needs them. The one-bottle set-up and move commands stay open.
revoke execute on function public.pilot_materialize_bottles_batch(uuid,uuid,uuid,jsonb),public.pilot_commit_batch_move(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
notify pgrst,'reload schema';
