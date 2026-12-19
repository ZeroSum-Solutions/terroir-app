-- Reverses 0171. Conversations and their turns are dropped with their tables; proposals and the stock ledger are not touched.
drop function if exists public.pilot_agent_conversation_forget(uuid,uuid,uuid);
drop function if exists public.pilot_agent_conversation_complete(uuid,uuid,uuid,integer,text,text,text,text,uuid);
drop function if exists public.pilot_agent_conversation_begin(uuid,uuid,uuid,uuid,integer,text,text);
drop policy if exists agent_conversation_turns_owner_read on public.agent_conversation_turns;
drop policy if exists agent_conversations_owner_read on public.agent_conversations;
-- conversation_internal functions take the conversation and turn row types: drop them before the tables.
drop schema if exists conversation_internal cascade;
drop table if exists public.agent_conversation_turns;
drop table if exists public.agent_conversations;
notify pgrst,'reload schema';
