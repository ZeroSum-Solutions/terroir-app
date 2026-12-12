-- Reverses 0170. Proposal rows and their events are dropped with their tables; no ledger row is touched.
-- Ledger operations a confirmed proposal wrote stay: 0153 history is immutable and does not reference these tables.
drop function if exists public.pilot_agent_undo(uuid,uuid,uuid,text,uuid,text);
drop function if exists public.pilot_agent_reject(uuid,uuid,uuid,text,text);
drop function if exists public.pilot_agent_confirm(uuid,uuid,uuid,text);
drop function if exists public.pilot_agent_read_proposal_cost(uuid,uuid,uuid);
drop function if exists public.pilot_agent_list_proposals(uuid,uuid);
drop function if exists public.pilot_agent_propose(uuid,uuid,uuid,text,jsonb,text,text);
drop policy if exists agent_proposal_events_scope_read on public.agent_proposal_events;
drop policy if exists agent_proposals_scope_read on public.agent_proposals;
-- agent_internal functions take the proposal row type and own the event triggers: drop them first.
drop schema if exists agent_internal cascade;
drop table if exists public.agent_proposal_events;
drop table if exists public.agent_proposals;
notify pgrst,'reload schema';
