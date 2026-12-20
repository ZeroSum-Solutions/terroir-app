-- Down 0173: remove the agent catalog search function, its indexes and its internal schema. No data is held by any of
-- them; the catalog tables and the approved-catalog view are unchanged.
drop function public.pilot_agent_catalog_candidates(uuid,uuid,text[],integer);
drop index public.pilot_producers_catalog_search_unsure_idx;
drop index public.pilot_wines_catalog_search_unsure_idx;
drop index public.pilot_producers_catalog_search_keys_idx;
drop index public.pilot_wines_catalog_search_keys_idx;
drop function catalog_search_internal.query_keys(text[]);
drop function catalog_search_internal.name_keys(text);
drop function catalog_search_internal.word_keys(text);
drop function catalog_search_internal.deletions(text,integer);
drop function catalog_search_internal.name_sure(text);
drop function catalog_search_internal.name_words(text);
drop schema catalog_search_internal;

notify pgrst,'reload schema';
