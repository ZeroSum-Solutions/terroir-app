-- Down 0195: the undo check is the one 0172 left. A count the assistant made can be undone after a later count of the same delivery at another place.
drop function agent_internal.count_undo_eligible(public.agent_proposals);
alter function agent_internal.count_undo_eligible_before_other_places(public.agent_proposals) rename to count_undo_eligible;
drop function agent_internal.count_reversed_delivery(public.agent_proposals);
drop function agent_internal.count_other_place(public.agent_proposals);
drop function agent_internal.count_basis_places(public.agent_proposals);
notify pgrst,'reload schema';
