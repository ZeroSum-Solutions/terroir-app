-- Down 0211: 0210 as it was. 0211 stores no row, so nothing is lost and nothing is refused. Units and slots stay; while it is down
-- nobody can read them through the app.
drop function public.read_storage(uuid,jsonb),member_internal.storage_unit(uuid,public.storage_units),member_internal.storage_bottles(uuid),
 member_internal.storage_place(uuid,uuid),member_internal.storage_query_ok(jsonb),member_internal.folded(text);
notify pgrst,'reload schema';
