-- Down 0174: remove the agent stock summary function and its two indexes. None of them holds data; the bottle,
-- balance and place tables, their policies and the bottle view are unchanged.
drop function public.pilot_stock_summary(uuid,uuid,text,integer);
drop index public.physical_bottles_open_idx;
drop index public.physical_bottles_summary_idx;

notify pgrst,'reload schema';
