-- Down 0196: the 0172 propose and confirm are the ones in use again, and the baseline rows are dropped. A proposal made under
-- 0196 is then confirmed as one made before it was.
drop function agent_internal.count_confirm(uuid,uuid,uuid,text);
alter function agent_internal.count_confirm_before_baseline(uuid,uuid,uuid,text) rename to count_confirm;
drop function agent_internal.count_propose(uuid,uuid,uuid,jsonb,text,text);
alter function agent_internal.count_propose_before_baseline(uuid,uuid,uuid,jsonb,text,text) rename to count_propose;
drop function agent_internal.count_facts(public.agent_proposals);
drop table public.agent_count_baselines;
notify pgrst,'reload schema';
