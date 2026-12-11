-- Fixed PG17 target-only disposal metadata. Never return setting values/hashes.
WITH role_rows AS MATERIALIZED (
 SELECT 'db_role'::text AS kind,setconfig AS a FROM pg_catalog.pg_db_role_setting LIMIT 129
), function_rows AS MATERIALIZED (
 SELECT 'target_db_function'::text AS kind,proconfig AS a
 FROM pg_catalog.pg_proc WHERE proconfig IS NOT NULL LIMIT 257
), sized AS MATERIALIZED (
 SELECT kind,a,CASE WHEN a IS NULL THEN 0
  WHEN pg_catalog.pg_column_compression(a) IS NOT NULL THEN -1
  WHEN pg_catalog.pg_column_size(a)>16384 THEN -1
  ELSE pg_catalog.pg_column_size(a)+4 END AS bytes
 FROM (SELECT * FROM role_rows UNION ALL SELECT * FROM function_rows) r
), bounded AS MATERIALIZED (
 SELECT kind,a,bytes,CASE WHEN a IS NULL THEN 0 WHEN bytes<0 THEN -1
  ELSE CASE WHEN pg_catalog.cardinality(a)<=64 AND
   (pg_catalog.cardinality(a)=0 OR (pg_catalog.array_ndims(a)=1 AND pg_catalog.array_lower(a,1)=1))
   THEN pg_catalog.cardinality(a) ELSE -1 END END AS entries FROM sized
), budget AS (
 SELECT coalesce(sum(CASE WHEN bytes>=0 THEN bytes ELSE 0 END),0) AS bytes,
  count(*) FILTER(WHERE kind='db_role') AS role_count,
  count(*) FILTER(WHERE kind='target_db_function') AS function_count FROM bounded
), expanded AS (
 SELECT b.kind,e FROM bounded b CROSS JOIN budget CROSS JOIN LATERAL pg_catalog.unnest(
  CASE WHEN b.bytes>=0 AND b.entries>=0 AND budget.bytes<=2097152
   AND role_count<=128 AND function_count<=256 THEN b.a ELSE ARRAY[]::text[] END) e
), keys AS (
 SELECT kind,CASE WHEN e IS NULL THEN NULL
  WHEN pg_catalog.octet_length(e)>4096 THEN NULL
  ELSE CASE WHEN pg_catalog.strpos(e,'=')>1 THEN
   pg_catalog.substr(e,1,pg_catalog.strpos(e,'=')-1) ELSE NULL END END AS key,
  CASE WHEN e IS NULL THEN true WHEN pg_catalog.octet_length(e)>4096 THEN true ELSE false END AS bad
 FROM expanded
), folded AS (
 SELECT kind,CASE WHEN key COLLATE "C" ~ '^[A-Za-z_][A-Za-z0-9_]*([.][A-Za-z_][A-Za-z0-9_]*)*$'
  THEN pg_catalog.translate(key,'ABCDEFGHIJKLMNOPQRSTUVWXYZ','abcdefghijklmnopqrstuvwxyz')
  ELSE NULL END AS key,bad FROM keys
), counts AS (
 SELECT kinds.kind,pg_catalog.json_build_object(
  'rows',(SELECT count(*) FROM bounded b WHERE b.kind=kinds.kind),
  'null_arrays',(SELECT count(*) FROM bounded b WHERE b.kind=kinds.kind AND a IS NULL),
  'array_bytes',(SELECT coalesce(sum(CASE WHEN bytes>=0 THEN bytes ELSE 0 END),0) FROM bounded b WHERE b.kind=kinds.kind),
  'unsupported_arrays',(SELECT count(*) FROM bounded b WHERE b.kind=kinds.kind AND (bytes<0 OR entries<0)),
  'entries',(SELECT count(*) FROM folded f WHERE f.kind=kinds.kind),
  'malformed',(SELECT count(*) FROM folded f WHERE f.kind=kinds.kind AND (bad OR key IS NULL)),
  'exact_key',(SELECT count(*) FROM folded f WHERE f.kind=kinds.kind AND key='vault.getkey_script'),
  'prefix_keys',(SELECT count(*) FROM folded f WHERE f.kind=kinds.kind AND key LIKE 'vault.%')
 ) AS value FROM (VALUES('db_role'),('target_db_function')) kinds(kind)
), dbs AS MATERIALIZED (
 SELECT oid::text AS oid,datname::text AS name,datallowconn AS connectable,datistemplate AS template
 FROM pg_catalog.pg_database LIMIT 17
), runtime_rows AS MATERIALIZED (
 SELECT name,setting,source,sourcefile,sourceline,pending_restart
 FROM pg_catalog.pg_settings WHERE name IN ('vault.getkey_script','config_file','data_directory','hba_file')
), runtime_safe AS (
 SELECT name,source,CASE WHEN pg_catalog.octet_length(sourcefile)<=4096 THEN sourcefile ELSE NULL END AS sourcefile,
  sourceline,pending_restart,
  CASE WHEN pg_catalog.octet_length(setting)<=4096 THEN setting ELSE NULL END AS value,
  (pg_catalog.octet_length(setting)>4096 OR pg_catalog.octet_length(sourcefile)>4096) AS overflow
 FROM runtime_rows
)
SELECT pg_catalog.json_build_object('version',2,'kind','next-ten-final-history-disposal-metadata',
 'history',(__HISTORY_SELECT__),
 'vault',pg_catalog.json_build_object('version',1,'key','vault.getkey_script',
  'system_identifier',(SELECT system_identifier::text FROM pg_catalog.pg_control_system()),
  'database',pg_catalog.current_database(),
  'read_all_settings',(SELECT rolsuper OR pg_catalog.pg_has_role(current_user,'pg_read_all_settings','USAGE')
    FROM pg_catalog.pg_roles WHERE rolname=current_user),
  'db_role',(SELECT value FROM counts WHERE kind='db_role'),
  'target_db_function',(SELECT value FROM counts WHERE kind='target_db_function'),
  'budget_overflow',(SELECT bytes>2097152 FROM budget),
  'databases',(SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(dbs) ORDER BY name COLLATE "C"),'[]'::jsonb) FROM dbs),
  'runtime_overflow',coalesce((SELECT bool_or(overflow) FROM runtime_safe),false),
  'runtime',(SELECT pg_catalog.json_build_object('source',source,'sourcefile',sourcefile,
    'sourceline',sourceline,'pending_restart',pending_restart,
    'provider_matches',value='/usr/lib/postgresql/bin/pgsodium_getkey.sh')
    FROM runtime_safe WHERE name='vault.getkey_script'),
  'selectors',(SELECT coalesce(pg_catalog.jsonb_object_agg(name,pg_catalog.json_build_object(
    'value',value,'source',source,'sourcefile',sourcefile,'sourceline',sourceline,
    'pending_restart',pending_restart)),'{}'::jsonb)
    FROM runtime_safe WHERE name<>'vault.getkey_script')));
