-- SOURCE ONLY: fixed PG17 metadata capture; never application/Auth rows.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path=pg_catalog;
SET LOCAL standard_conforming_strings=on;
SET LOCAL statement_timeout='25s';
WITH RECURSIVE
catalogs AS (
 SELECT c.oid,n.nspname,c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname='pg_catalog' AND c.relname IN ('pg_aggregate','pg_am','pg_amop','pg_amproc','pg_attrdef','pg_attribute','pg_auth_members','pg_authid','pg_class','pg_collation','pg_constraint','pg_database','pg_db_role_setting','pg_default_acl','pg_depend','pg_description','pg_enum','pg_extension','pg_index','pg_init_privs','pg_language','pg_namespace','pg_opclass','pg_operator','pg_opfamily','pg_policy','pg_proc','pg_range','pg_rewrite','pg_seclabel','pg_sequence','pg_shdepend','pg_shdescription','pg_shseclabel','pg_tablespace','pg_transform','pg_trigger','pg_type')),
base(catalog,classid,objid,value,seed) AS (
 SELECT 'pg_aggregate',('pg_catalog.pg_proc'::regclass::oid)::oid,(t.aggfnoid)::oid,to_jsonb(t)||jsonb_build_object('aggfnoid',to_jsonb(t.aggfnoid::oid::bigint),'aggtransfn',to_jsonb(t.aggtransfn::oid::bigint),'aggfinalfn',to_jsonb(t.aggfinalfn::oid::bigint),'aggcombinefn',to_jsonb(t.aggcombinefn::oid::bigint),'aggserialfn',to_jsonb(t.aggserialfn::oid::bigint),'aggdeserialfn',to_jsonb(t.aggdeserialfn::oid::bigint),'aggmtransfn',to_jsonb(t.aggmtransfn::oid::bigint),'aggminvtransfn',to_jsonb(t.aggminvtransfn::oid::bigint),'aggmfinalfn',to_jsonb(t.aggmfinalfn::oid::bigint),'aggsortop',to_jsonb(t.aggsortop::oid::bigint),'aggtranstype',to_jsonb(t.aggtranstype::oid::bigint),'aggmtranstype',to_jsonb(t.aggmtranstype::oid::bigint))||jsonb_build_object('aggnumdirectargs',to_jsonb(t.aggnumdirectargs::bigint),'aggtransspace',to_jsonb(t.aggtransspace::bigint),'aggmtransspace',to_jsonb(t.aggmtransspace::bigint)),/* seed */false FROM pg_catalog.pg_aggregate t
 UNION ALL SELECT 'pg_am',('pg_catalog.pg_am'::regclass::oid)::oid,(t.oid)::oid,to_jsonb(t)||jsonb_build_object('amhandler',to_jsonb(t.amhandler::oid::bigint))||jsonb_build_object('oid',to_jsonb(t.oid::oid::bigint)),/* seed */false FROM pg_catalog.pg_am t
 UNION ALL SELECT 'pg_amop',('pg_catalog.pg_amop'::regclass::oid)::oid,(t.oid)::oid,to_jsonb(t)||jsonb_build_object('amopfamily',to_jsonb(t.amopfamily::oid::bigint),'amoplefttype',to_jsonb(t.amoplefttype::oid::bigint),'amoprighttype',to_jsonb(t.amoprighttype::oid::bigint),'amopopr',to_jsonb(t.amopopr::oid::bigint),'amopmethod',to_jsonb(t.amopmethod::oid::bigint),'amopsortfamily',to_jsonb(t.amopsortfamily::oid::bigint))||jsonb_build_object('oid',to_jsonb(t.oid::oid::bigint),'amopstrategy',to_jsonb(t.amopstrategy::bigint)),/* seed */false FROM pg_catalog.pg_amop t
 UNION ALL SELECT 'pg_amproc',('pg_catalog.pg_amproc'::regclass::oid)::oid,(t.oid)::oid,to_jsonb(t)||jsonb_build_object('amprocfamily',to_jsonb(t.amprocfamily::oid::bigint),'amproclefttype',to_jsonb(t.amproclefttype::oid::bigint),'amprocrighttype',to_jsonb(t.amprocrighttype::oid::bigint),'amproc',to_jsonb(t.amproc::oid::bigint))||jsonb_build_object('oid',to_jsonb(t.oid::oid::bigint),'amprocnum',to_jsonb(t.amprocnum::bigint)),/* seed */false FROM pg_catalog.pg_amproc t
 UNION ALL SELECT 'pg_attrdef',('pg_catalog.pg_attrdef'::regclass::oid)::oid,(t.oid)::oid,to_jsonb(t)||jsonb_build_object('adrelid',to_jsonb(t.adrelid::oid::bigint),'adbin',CASE WHEN t.adbin IS NULL THEN NULL ELSE jsonb_build_object('raw',t.adbin::text,'sql',pg_get_expr(t.adbin,t.adrelid,false)) END)||jsonb_build_object('oid',to_jsonb(t.oid::oid::bigint),'adnum',to_jsonb(t.adnum::bigint)),/* seed */false FROM pg_catalog.pg_attrdef t
 UNION ALL SELECT 'pg_attribute',('pg_catalog.pg_class'::regclass::oid)::oid,(t.attrelid)::oid,to_jsonb(t)||jsonb_build_object('attrelid',to_jsonb(t.attrelid::oid::bigint),'atttypid',to_jsonb(t.atttypid::oid::bigint),'attcollation',to_jsonb(t.attcollation::oid::bigint),'attacl',CASE WHEN t.attacl IS NULL THEN NULL ELSE jsonb_build_object('raw',to_jsonb(t.attacl),'entries',(SELECT coalesce(jsonb_agg(jsonb_build_object('grantor',a.grantor::oid::bigint,'grantee',a.grantee::oid::bigint,'privilege_type',a.privilege_type,'is_grantable',a.is_grantable) ORDER BY a.grantor,a.grantee,a.privilege_type,a.is_grantable),'[]'::jsonb) FROM aclexplode(t.attacl) a)) END)||jsonb_build_object('attlen',to_jsonb(t.attlen::bigint),'attnum',to_jsonb(t.attnum::bigint),'attcacheoff',to_jsonb(t.attcacheoff::bigint),'atttypmod',to_jsonb(t.atttypmod::bigint),'attndims',to_jsonb(t.attndims::bigint),'attinhcount',to_jsonb(t.attinhcount::bigint),'attstattarget',to_jsonb(t.attstattarget::bigint)),/* seed */false FROM pg_catalog.pg_attribute t
 UNION ALL SELECT 'pg_auth_members',('pg_catalog.pg_auth_members'::regclass::oid)::oid,(t.oid)::oid,to_jsonb(t)||jsonb_build_object('roleid',to_jsonb(t.roleid::oid::bigint),'member',to_jsonb(t.member::oid::bigint),'grantor',to_jsonb(t.grantor::oid::bigint))||jsonb_build_object('oid',to_jsonb(t.oid::oid::bigint)),/* seed */true FROM pg_catalog.pg_auth_members t
 UNION ALL SELECT 'pg_authid',('pg_catalog.pg_authid'::regclass::oid)::oid,(t.oid)::oid,to_jsonb(t)-'rolpassword'||jsonb_build_object('oid',to_jsonb(t.oid::oid::bigint),'rolconnlimit',to_jsonb(t.rolconnlimit::bigint)),/* seed */true FROM pg_catalog.pg_authid t
 UNION ALL SELECT 'pg_class',('pg_catalog.pg_class'::regclass::oid)::oid,(t.oid)::oid,to_jsonb(t)||jsonb_build_object('relnamespace',to_jsonb(t.relnamespace::oid::bigint),'reltype',to_jsonb(t.reltype::oid::bigint),'reloftype',to_jsonb(t.reloftype::oid::bigint),'relowner',to_jsonb(t.relowner::oid::bigint),'relam',to_jsonb(t.relam::oid::bigint),'reltablespace',to_jsonb(t.reltablespace::oid::bigint),'reltoastrelid',to_jsonb(t.reltoastrelid::oid::bigint),'relrewrite',to_jsonb(t.relrewrite::oid::bigint),'relfrozenxid',to_jsonb(t.relfrozenxid::text::bigint),'relminmxid',to_jsonb(t.relminmxid::text::bigint),'relacl',CASE WHEN t.relacl IS NULL THEN NULL ELSE jsonb_build_object('raw',to_jsonb(t.relacl),'entries',(SELECT coalesce(jsonb_agg(jsonb_build_object('grantor',a.grantor::oid::bigint,'grantee',a.grantee::oid::bigint,'privilege_type',a.privilege_type,'is_grantable',a.is_grantable) ORDER BY a.grantor,a.grantee,a.privilege_type,a.is_grantable),'[]'::jsonb) FROM aclexplode(t.relacl) a)) END,'relpartbound',CASE WHEN t.relpartbound IS NULL THEN NULL ELSE jsonb_build_object('raw',t.relpartbound::text,'sql',pg_get_expr(t.relpartbound,0,false)) END)||jsonb_build_object('oid',to_jsonb(t.oid::oid::bigint),'relfilenode',to_jsonb(t.relfilenode::oid::bigint),'relpages',to_jsonb(t.relpages::bigint),'relallvisible',to_jsonb(t.relallvisible::bigint),'relnatts',to_jsonb(t.relnatts::bigint),'relchecks',to_jsonb(t.relchecks::bigint)),/* seed */t.relnamespace IN (SELECT oid FROM pg_namespace WHERE nspname IN ('auth','public','scope_internal','stock_internal','storage')) FROM pg_catalog.pg_class t
 UNION ALL SELECT 'pg_collation',('pg_catalog.pg_collation'::regclass::oid)::oid,(t.oid)::oid,to_jsonb(t)||jsonb_build_object('collnamespace',to_jsonb(t.collnamespace::oid::bigint),'collowner',to_jsonb(t.collowner::oid::bigint))||jsonb_build_object('oid',to_jsonb(t.oid::oid::bigint),'collencoding',to_jsonb(t.collencoding::bigint)),/* seed */t.collnamespace IN (SELECT oid FROM pg_namespace WHERE nspname IN ('auth','public','scope_internal','stock_internal','storage')) FROM pg_catalog.pg_collation t
 UNION ALL SELECT 'pg_constraint',('pg_catalog.pg_constraint'::regclass::oid)::oid,(t.oid)::oid,to_jsonb(t)||jsonb_build_object('connamespace',to_jsonb(t.connamespace::oid::bigint),'conrelid',to_jsonb(t.conrelid::oid::bigint),'contypid',to_jsonb(t.contypid::oid::bigint),'conindid',to_jsonb(t.conindid::oid::bigint),'conparentid',to_jsonb(t.conparentid::oid::bigint),'confrelid',to_jsonb(t.confrelid::oid::bigint),'conpfeqop',CASE WHEN t.conpfeqop IS NULL THEN NULL ELSE (SELECT coalesce(jsonb_agg(e.v::oid::bigint ORDER BY e.n),'[]'::jsonb) FROM unnest(t.conpfeqop::oid[]) WITH ORDINALITY AS e(v,n)) END,'conppeqop',CASE WHEN t.conppeqop IS NULL THEN NULL ELSE (SELECT coalesce(jsonb_agg(e.v::oid::bigint ORDER BY e.n),'[]'::jsonb) FROM unnest(t.conppeqop::oid[]) WITH ORDINALITY AS e(v,n)) END,'conffeqop',CASE WHEN t.conffeqop IS NULL THEN NULL ELSE (SELECT coalesce(jsonb_agg(e.v::oid::bigint ORDER BY e.n),'[]'::jsonb) FROM unnest(t.conffeqop::oid[]) WITH ORDINALITY AS e(v,n)) END,'conexclop',CASE WHEN t.conexclop IS NULL THEN NULL ELSE (SELECT coalesce(jsonb_agg(e.v::oid::bigint ORDER BY e.n),'[]'::jsonb) FROM unnest(t.conexclop::oid[]) WITH ORDINALITY AS e(v,n)) END,'conbin',CASE WHEN t.conbin IS NULL THEN NULL ELSE jsonb_build_object('raw',t.conbin::text,'sql',pg_get_expr(t.conbin,t.conrelid,false)) END)||jsonb_build_object('oid',to_jsonb(t.oid::oid::bigint),'coninhcount',to_jsonb(t.coninhcount::bigint),'conkey',CASE WHEN t.conkey IS NULL THEN NULL ELSE (SELECT coalesce(jsonb_agg(e.v::bigint ORDER BY e.n),'[]'::jsonb) FROM unnest(t.conkey::smallint[]) WITH ORDINALITY AS e(v,n)) END,'confkey',CASE WHEN t.confkey IS NULL THEN NULL ELSE (SELECT coalesce(jsonb_agg(e.v::bigint ORDER BY e.n),'[]'::jsonb) FROM unnest(t.confkey::smallint[]) WITH ORDINALITY AS e(v,n)) END,'confdelsetcols',CASE WHEN t.confdelsetcols IS NULL THEN NULL ELSE (SELECT coalesce(jsonb_agg(e.v::bigint ORDER BY e.n),'[]'::jsonb) FROM unnest(t.confdelsetcols::smallint[]) WITH ORDINALITY AS e(v,n)) END),/* seed */t.connamespace IN (SELECT oid FROM pg_namespace WHERE nspname IN ('auth','public','scope_internal','stock_internal','storage')) FROM pg_catalog.pg_constraint t
 UNION ALL SELECT 'pg_database',('pg_catalog.pg_database'::regclass::oid)::oid,(t.oid)::oid,to_jsonb(t)||jsonb_build_object('datdba',to_jsonb(t.datdba::oid::bigint),'datfrozenxid',to_jsonb(t.datfrozenxid::text::bigint),'datminmxid',to_jsonb(t.datminmxid::text::bigint),'dattablespace',to_jsonb(t.dattablespace::oid::bigint),'datacl',CASE WHEN t.datacl IS NULL THEN NULL ELSE jsonb_build_object('raw',to_jsonb(t.datacl),'entries',(SELECT coalesce(jsonb_agg(jsonb_build_object('grantor',a.grantor::oid::bigint,'grantee',a.grantee::oid::bigint,'privilege_type',a.privilege_type,'is_grantable',a.is_grantable) ORDER BY a.grantor,a.grantee,a.privilege_type,a.is_grantable),'[]'::jsonb) FROM aclexplode(t.datacl) a)) END)||jsonb_build_object('oid',to_jsonb(t.oid::oid::bigint),'encoding',to_jsonb(t.encoding::bigint),'datconnlimit',to_jsonb(t.datconnlimit::bigint)),/* seed */true FROM pg_catalog.pg_database t
 UNION ALL SELECT 'pg_db_role_setting',(CASE WHEN t.setrole=0 THEN 'pg_database'::regclass::oid ELSE 'pg_authid'::regclass::oid END)::oid,(CASE WHEN t.setrole=0 THEN t.setdatabase ELSE t.setrole END)::oid,to_jsonb(t)||jsonb_build_object('setdatabase',to_jsonb(t.setdatabase::oid::bigint),'setrole',to_jsonb(t.setrole::oid::bigint),'setconfig',CASE WHEN t.setconfig IS NULL THEN NULL ELSE (SELECT coalesce(jsonb_agg(CASE WHEN s IS NULL THEN jsonb_build_object('key','__unknown_setting__','present',true,'fingerprint',NULL,'kind','unknown') WHEN position('=' in s)=0 OR position('=' in s)=1 THEN jsonb_build_object('key','__unknown_setting__','present',true,'fingerprint',encode(sha256(convert_to(s,'UTF8')),'hex'),'kind','unknown') WHEN NOT (length(k) BETWEEN 1 AND 128 AND translate(k,'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_.','') COLLATE "C"='' AND k COLLATE "C" ~ '^[A-Za-z_][A-Za-z0-9_]*([.][A-Za-z_][A-Za-z0-9_]*)*$') THEN jsonb_build_object('key','__unknown_setting__','present',true,'fingerprint',encode(sha256(convert_to(s,'UTF8')),'hex'),'kind','unknown') WHEN k COLLATE "C" IN ('app.jwt_secret','app.settings.jwt_secret','pgrst.jwt_secret') THEN jsonb_build_object('key',k,'present',true,'fingerprint',encode(sha256(convert_to(s,'UTF8')),'hex'),'kind','credential') WHEN k COLLATE "C"='app.settings.jwt_exp' AND (length(v) BETWEEN 1 AND 19 AND translate(v,'0123456789','') COLLATE "C"='' AND (length(v)=1 OR left(v,1) COLLATE "C"<>'0') AND (length(v)<19 OR v COLLATE "C"<='9223372036854775807')) THEN jsonb_build_object('key','app.settings.jwt_exp','value',v,'kind','safe') WHEN k COLLATE "C"='log_statement' AND v COLLATE "C" IN ('all','ddl','mod','none') THEN jsonb_build_object('key','log_statement','value',v,'kind','safe') WHEN k COLLATE "C"='session_preload_libraries' AND v COLLATE "C" IN ('','safeupdate','safeupdate, supautils','safeupdate,supautils','supautils','supautils, safeupdate','supautils,safeupdate') THEN jsonb_build_object('key','session_preload_libraries','value',v,'kind','safe') WHEN k COLLATE "C"='app.settings.jwt_exp' THEN jsonb_build_object('key','app.settings.jwt_exp','present',true,'fingerprint',encode(sha256(convert_to(s,'UTF8')),'hex'),'kind','unknown') WHEN k COLLATE "C"='log_statement' THEN jsonb_build_object('key','log_statement','present',true,'fingerprint',encode(sha256(convert_to(s,'UTF8')),'hex'),'kind','unknown') WHEN k COLLATE "C"='session_preload_libraries' THEN jsonb_build_object('key','session_preload_libraries','present',true,'fingerprint',encode(sha256(convert_to(s,'UTF8')),'hex'),'kind','unknown') WHEN lower(k) COLLATE "C" IN ('application_name','check_function_bodies','datestyle','default_transaction_read_only','idle_in_transaction_session_timeout','idle_session_timeout','lock_timeout','role','row_security','search_path','statement_timeout','timezone') THEN jsonb_build_object('key',lower(k),'value',v,'kind','safe') ELSE jsonb_build_object('key','__unknown_setting__','present',true,'fingerprint',encode(sha256(convert_to(s,'UTF8')),'hex'),'kind','unknown') END ORDER BY s),'[]'::jsonb) FROM unnest(t.setconfig) AS entries(s) CROSS JOIN LATERAL (SELECT split_part(s,'=',1) AS k,substr(s,position('=' in s)+1) AS v) AS setting) END),/* seed */true FROM pg_catalog.pg_db_role_setting t
 UNION ALL SELECT 'pg_default_acl',('pg_catalog.pg_default_acl'::regclass::oid)::oid,(t.oid)::oid,to_jsonb(t)||jsonb_build_object('defaclrole',to_jsonb(t.defaclrole::oid::bigint),'defaclnamespace',to_jsonb(t.defaclnamespace::oid::bigint),'defaclacl',CASE WHEN t.defaclacl IS NULL THEN NULL ELSE jsonb_build_object('raw',to_jsonb(t.defaclacl),'entries',(SELECT coalesce(jsonb_agg(jsonb_build_object('grantor',a.grantor::oid::bigint,'grantee',a.grantee::oid::bigint,'privilege_type',a.privilege_type,'is_grantable',a.is_grantable) ORDER BY a.grantor,a.grantee,a.privilege_type,a.is_grantable),'[]'::jsonb) FROM aclexplode(t.defaclacl) a)) END)||jsonb_build_object('oid',to_jsonb(t.oid::oid::bigint)),/* seed */true FROM pg_catalog.pg_default_acl t
 UNION ALL SELECT 'pg_depend',(t.classid)::oid,(t.objid)::oid,to_jsonb(t)||jsonb_build_object('classid',to_jsonb(t.classid::oid::bigint),'refclassid',to_jsonb(t.refclassid::oid::bigint))||jsonb_build_object('objid',to_jsonb(t.objid::oid::bigint),'objsubid',to_jsonb(t.objsubid::bigint),'refobjid',to_jsonb(t.refobjid::oid::bigint),'refobjsubid',to_jsonb(t.refobjsubid::bigint)),/* seed */false FROM pg_catalog.pg_depend t
 UNION ALL SELECT 'pg_description',(t.classoid)::oid,(t.objoid)::oid,to_jsonb(t)||jsonb_build_object('objoid',to_jsonb(t.objoid::oid::bigint),'classoid',to_jsonb(t.classoid::oid::bigint),'objsubid',to_jsonb(t.objsubid::bigint)),/* seed */false FROM pg_catalog.pg_description t
 UNION ALL SELECT 'pg_enum',('pg_catalog.pg_enum'::regclass::oid)::oid,(t.oid)::oid,to_jsonb(t)||jsonb_build_object('enumtypid',to_jsonb(t.enumtypid::oid::bigint))||jsonb_build_object('oid',to_jsonb(t.oid::oid::bigint)),/* seed */false FROM pg_catalog.pg_enum t
 UNION ALL SELECT 'pg_extension',('pg_catalog.pg_extension'::regclass::oid)::oid,(t.oid)::oid,to_jsonb(t)||jsonb_build_object('extowner',to_jsonb(t.extowner::oid::bigint),'extnamespace',to_jsonb(t.extnamespace::oid::bigint),'extconfig',CASE WHEN t.extconfig IS NULL THEN NULL ELSE (SELECT coalesce(jsonb_agg(e.v::oid::bigint ORDER BY e.n),'[]'::jsonb) FROM unnest(t.extconfig::oid[]) WITH ORDINALITY AS e(v,n)) END)||jsonb_build_object('oid',to_jsonb(t.oid::oid::bigint)),/* seed */t.extnamespace IN (SELECT oid FROM pg_namespace WHERE nspname IN ('auth','public','scope_internal','stock_internal','storage')) FROM pg_catalog.pg_extension t
 UNION ALL SELECT 'pg_index',('pg_catalog.pg_class'::regclass::oid)::oid,(t.indexrelid)::oid,to_jsonb(t)||jsonb_build_object('indexrelid',to_jsonb(t.indexrelid::oid::bigint),'indrelid',to_jsonb(t.indrelid::oid::bigint),'indkey',CASE WHEN t.indkey IS NULL THEN NULL ELSE (SELECT coalesce(jsonb_agg(e.v::bigint ORDER BY e.n),'[]'::jsonb) FROM unnest(t.indkey::smallint[]) WITH ORDINALITY AS e(v,n)) END,'indcollation',CASE WHEN t.indcollation IS NULL THEN NULL ELSE (SELECT coalesce(jsonb_agg(e.v::oid::bigint ORDER BY e.n),'[]'::jsonb) FROM unnest(t.indcollation::oid[]) WITH ORDINALITY AS e(v,n)) END,'indclass',CASE WHEN t.indclass IS NULL THEN NULL ELSE (SELECT coalesce(jsonb_agg(e.v::oid::bigint ORDER BY e.n),'[]'::jsonb) FROM unnest(t.indclass::oid[]) WITH ORDINALITY AS e(v,n)) END,'indoption',CASE WHEN t.indoption IS NULL THEN NULL ELSE (SELECT coalesce(jsonb_agg(e.v::bigint ORDER BY e.n),'[]'::jsonb) FROM unnest(t.indoption::smallint[]) WITH ORDINALITY AS e(v,n)) END,'indexprs',CASE WHEN t.indexprs IS NULL THEN NULL ELSE jsonb_build_object('raw',t.indexprs::text,'sql',pg_get_expr(t.indexprs,t.indrelid,false)) END,'indpred',CASE WHEN t.indpred IS NULL THEN NULL ELSE jsonb_build_object('raw',t.indpred::text,'sql',pg_get_expr(t.indpred,t.indrelid,false)) END)||jsonb_build_object('indnatts',to_jsonb(t.indnatts::bigint),'indnkeyatts',to_jsonb(t.indnkeyatts::bigint)),/* seed */false FROM pg_catalog.pg_index t
 UNION ALL SELECT 'pg_init_privs',(t.classoid)::oid,(t.objoid)::oid,to_jsonb(t)||jsonb_build_object('classoid',to_jsonb(t.classoid::oid::bigint),'initprivs',CASE WHEN t.initprivs IS NULL THEN NULL ELSE jsonb_build_object('raw',to_jsonb(t.initprivs),'entries',(SELECT coalesce(jsonb_agg(jsonb_build_object('grantor',a.grantor::oid::bigint,'grantee',a.grantee::oid::bigint,'privilege_type',a.privilege_type,'is_grantable',a.is_grantable) ORDER BY a.grantor,a.grantee,a.privilege_type,a.is_grantable),'[]'::jsonb) FROM aclexplode(t.initprivs) a)) END)||jsonb_build_object('objoid',to_jsonb(t.objoid::oid::bigint),'objsubid',to_jsonb(t.objsubid::bigint)),/* seed */false FROM pg_catalog.pg_init_privs t
 UNION ALL SELECT 'pg_language',('pg_catalog.pg_language'::regclass::oid)::oid,(t.oid)::oid,to_jsonb(t)||jsonb_build_object('lanowner',to_jsonb(t.lanowner::oid::bigint),'lanplcallfoid',to_jsonb(t.lanplcallfoid::oid::bigint),'laninline',to_jsonb(t.laninline::oid::bigint),'lanvalidator',to_jsonb(t.lanvalidator::oid::bigint),'lanacl',CASE WHEN t.lanacl IS NULL THEN NULL ELSE jsonb_build_object('raw',to_jsonb(t.lanacl),'entries',(SELECT coalesce(jsonb_agg(jsonb_build_object('grantor',a.grantor::oid::bigint,'grantee',a.grantee::oid::bigint,'privilege_type',a.privilege_type,'is_grantable',a.is_grantable) ORDER BY a.grantor,a.grantee,a.privilege_type,a.is_grantable),'[]'::jsonb) FROM aclexplode(t.lanacl) a)) END)||jsonb_build_object('oid',to_jsonb(t.oid::oid::bigint)),/* seed */false FROM pg_catalog.pg_language t
 UNION ALL SELECT 'pg_namespace',('pg_catalog.pg_namespace'::regclass::oid)::oid,(t.oid)::oid,to_jsonb(t)||jsonb_build_object('nspowner',to_jsonb(t.nspowner::oid::bigint),'nspacl',CASE WHEN t.nspacl IS NULL THEN NULL ELSE jsonb_build_object('raw',to_jsonb(t.nspacl),'entries',(SELECT coalesce(jsonb_agg(jsonb_build_object('grantor',a.grantor::oid::bigint,'grantee',a.grantee::oid::bigint,'privilege_type',a.privilege_type,'is_grantable',a.is_grantable) ORDER BY a.grantor,a.grantee,a.privilege_type,a.is_grantable),'[]'::jsonb) FROM aclexplode(t.nspacl) a)) END)||jsonb_build_object('oid',to_jsonb(t.oid::oid::bigint)),/* seed */t.nspname IN ('auth','public','scope_internal','stock_internal','storage') FROM pg_catalog.pg_namespace t
 UNION ALL SELECT 'pg_opclass',('pg_catalog.pg_opclass'::regclass::oid)::oid,(t.oid)::oid,to_jsonb(t)||jsonb_build_object('opcmethod',to_jsonb(t.opcmethod::oid::bigint),'opcnamespace',to_jsonb(t.opcnamespace::oid::bigint),'opcowner',to_jsonb(t.opcowner::oid::bigint),'opcfamily',to_jsonb(t.opcfamily::oid::bigint),'opcintype',to_jsonb(t.opcintype::oid::bigint),'opckeytype',to_jsonb(t.opckeytype::oid::bigint))||jsonb_build_object('oid',to_jsonb(t.oid::oid::bigint)),/* seed */t.opcnamespace IN (SELECT oid FROM pg_namespace WHERE nspname IN ('auth','public','scope_internal','stock_internal','storage')) FROM pg_catalog.pg_opclass t
 UNION ALL SELECT 'pg_operator',('pg_catalog.pg_operator'::regclass::oid)::oid,(t.oid)::oid,to_jsonb(t)||jsonb_build_object('oprnamespace',to_jsonb(t.oprnamespace::oid::bigint),'oprowner',to_jsonb(t.oprowner::oid::bigint),'oprleft',to_jsonb(t.oprleft::oid::bigint),'oprright',to_jsonb(t.oprright::oid::bigint),'oprresult',to_jsonb(t.oprresult::oid::bigint),'oprcom',to_jsonb(t.oprcom::oid::bigint),'oprnegate',to_jsonb(t.oprnegate::oid::bigint),'oprcode',to_jsonb(t.oprcode::oid::bigint),'oprrest',to_jsonb(t.oprrest::oid::bigint),'oprjoin',to_jsonb(t.oprjoin::oid::bigint))||jsonb_build_object('oid',to_jsonb(t.oid::oid::bigint)),/* seed */t.oprnamespace IN (SELECT oid FROM pg_namespace WHERE nspname IN ('auth','public','scope_internal','stock_internal','storage')) FROM pg_catalog.pg_operator t
 UNION ALL SELECT 'pg_opfamily',('pg_catalog.pg_opfamily'::regclass::oid)::oid,(t.oid)::oid,to_jsonb(t)||jsonb_build_object('opfmethod',to_jsonb(t.opfmethod::oid::bigint),'opfnamespace',to_jsonb(t.opfnamespace::oid::bigint),'opfowner',to_jsonb(t.opfowner::oid::bigint))||jsonb_build_object('oid',to_jsonb(t.oid::oid::bigint)),/* seed */t.opfnamespace IN (SELECT oid FROM pg_namespace WHERE nspname IN ('auth','public','scope_internal','stock_internal','storage')) FROM pg_catalog.pg_opfamily t
 UNION ALL SELECT 'pg_policy',('pg_catalog.pg_policy'::regclass::oid)::oid,(t.oid)::oid,to_jsonb(t)||jsonb_build_object('polrelid',to_jsonb(t.polrelid::oid::bigint),'polroles',CASE WHEN t.polroles IS NULL THEN NULL ELSE (SELECT coalesce(jsonb_agg(e.v::oid::bigint ORDER BY e.n),'[]'::jsonb) FROM unnest(t.polroles::oid[]) WITH ORDINALITY AS e(v,n)) END,'polqual',CASE WHEN t.polqual IS NULL THEN NULL ELSE jsonb_build_object('raw',t.polqual::text,'sql',pg_get_expr(t.polqual,t.polrelid,false)) END,'polwithcheck',CASE WHEN t.polwithcheck IS NULL THEN NULL ELSE jsonb_build_object('raw',t.polwithcheck::text,'sql',pg_get_expr(t.polwithcheck,t.polrelid,false)) END)||jsonb_build_object('oid',to_jsonb(t.oid::oid::bigint)),/* seed */t.polrelid IN (SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('auth','public','scope_internal','stock_internal','storage')) FROM pg_catalog.pg_policy t
 UNION ALL SELECT 'pg_proc',('pg_catalog.pg_proc'::regclass::oid)::oid,(t.oid)::oid,to_jsonb(t)||jsonb_build_object('pronamespace',to_jsonb(t.pronamespace::oid::bigint),'proowner',to_jsonb(t.proowner::oid::bigint),'prolang',to_jsonb(t.prolang::oid::bigint),'provariadic',to_jsonb(t.provariadic::oid::bigint),'prosupport',to_jsonb(t.prosupport::oid::bigint),'prorettype',to_jsonb(t.prorettype::oid::bigint),'proargtypes',CASE WHEN t.proargtypes IS NULL THEN NULL ELSE (SELECT coalesce(jsonb_agg(e.v::oid::bigint ORDER BY e.n),'[]'::jsonb) FROM unnest(t.proargtypes::oid[]) WITH ORDINALITY AS e(v,n)) END,'proallargtypes',CASE WHEN t.proallargtypes IS NULL THEN NULL ELSE (SELECT coalesce(jsonb_agg(e.v::oid::bigint ORDER BY e.n),'[]'::jsonb) FROM unnest(t.proallargtypes::oid[]) WITH ORDINALITY AS e(v,n)) END,'proargdefaults',CASE WHEN t.proargdefaults IS NULL THEN NULL ELSE jsonb_build_object('raw',t.proargdefaults::text,'sql',pg_get_expr(t.proargdefaults,0,false)) END,'protrftypes',CASE WHEN t.protrftypes IS NULL THEN NULL ELSE (SELECT coalesce(jsonb_agg(e.v::oid::bigint ORDER BY e.n),'[]'::jsonb) FROM unnest(t.protrftypes::oid[]) WITH ORDINALITY AS e(v,n)) END,'prosqlbody',CASE WHEN t.prosqlbody IS NULL THEN NULL ELSE jsonb_build_object('raw',t.prosqlbody::text,'sql',pg_get_function_sqlbody(t.oid)) END,'proconfig',CASE WHEN t.proconfig IS NULL THEN NULL ELSE (SELECT coalesce(jsonb_agg(CASE WHEN s IS NULL THEN jsonb_build_object('key','__unknown_setting__','present',true,'fingerprint',NULL,'kind','unknown') WHEN position('=' in s)=0 OR position('=' in s)=1 THEN jsonb_build_object('key','__unknown_setting__','present',true,'fingerprint',encode(sha256(convert_to(s,'UTF8')),'hex'),'kind','unknown') WHEN NOT (length(k) BETWEEN 1 AND 128 AND translate(k,'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_.','') COLLATE "C"='' AND k COLLATE "C" ~ '^[A-Za-z_][A-Za-z0-9_]*([.][A-Za-z_][A-Za-z0-9_]*)*$') THEN jsonb_build_object('key','__unknown_setting__','present',true,'fingerprint',encode(sha256(convert_to(s,'UTF8')),'hex'),'kind','unknown') WHEN k COLLATE "C" IN ('app.jwt_secret','app.settings.jwt_secret','pgrst.jwt_secret') THEN jsonb_build_object('key',k,'present',true,'fingerprint',encode(sha256(convert_to(s,'UTF8')),'hex'),'kind','credential') WHEN k COLLATE "C"='app.settings.jwt_exp' AND (length(v) BETWEEN 1 AND 19 AND translate(v,'0123456789','') COLLATE "C"='' AND (length(v)=1 OR left(v,1) COLLATE "C"<>'0') AND (length(v)<19 OR v COLLATE "C"<='9223372036854775807')) THEN jsonb_build_object('key','app.settings.jwt_exp','value',v,'kind','safe') WHEN k COLLATE "C"='log_statement' AND v COLLATE "C" IN ('all','ddl','mod','none') THEN jsonb_build_object('key','log_statement','value',v,'kind','safe') WHEN k COLLATE "C"='session_preload_libraries' AND v COLLATE "C" IN ('','safeupdate','safeupdate, supautils','safeupdate,supautils','supautils','supautils, safeupdate','supautils,safeupdate') THEN jsonb_build_object('key','session_preload_libraries','value',v,'kind','safe') WHEN k COLLATE "C"='app.settings.jwt_exp' THEN jsonb_build_object('key','app.settings.jwt_exp','present',true,'fingerprint',encode(sha256(convert_to(s,'UTF8')),'hex'),'kind','unknown') WHEN k COLLATE "C"='log_statement' THEN jsonb_build_object('key','log_statement','present',true,'fingerprint',encode(sha256(convert_to(s,'UTF8')),'hex'),'kind','unknown') WHEN k COLLATE "C"='session_preload_libraries' THEN jsonb_build_object('key','session_preload_libraries','present',true,'fingerprint',encode(sha256(convert_to(s,'UTF8')),'hex'),'kind','unknown') WHEN lower(k) COLLATE "C" IN ('application_name','check_function_bodies','datestyle','default_transaction_read_only','idle_in_transaction_session_timeout','idle_session_timeout','lock_timeout','role','row_security','search_path','statement_timeout','timezone') THEN jsonb_build_object('key',lower(k),'value',v,'kind','safe') ELSE jsonb_build_object('key','__unknown_setting__','present',true,'fingerprint',encode(sha256(convert_to(s,'UTF8')),'hex'),'kind','unknown') END ORDER BY s),'[]'::jsonb) FROM unnest(t.proconfig) AS entries(s) CROSS JOIN LATERAL (SELECT split_part(s,'=',1) AS k,substr(s,position('=' in s)+1) AS v) AS setting) END,'proacl',CASE WHEN t.proacl IS NULL THEN NULL ELSE jsonb_build_object('raw',to_jsonb(t.proacl),'entries',(SELECT coalesce(jsonb_agg(jsonb_build_object('grantor',a.grantor::oid::bigint,'grantee',a.grantee::oid::bigint,'privilege_type',a.privilege_type,'is_grantable',a.is_grantable) ORDER BY a.grantor,a.grantee,a.privilege_type,a.is_grantable),'[]'::jsonb) FROM aclexplode(t.proacl) a)) END)||jsonb_build_object('oid',to_jsonb(t.oid::oid::bigint),'pronargs',to_jsonb(t.pronargs::bigint),'pronargdefaults',to_jsonb(t.pronargdefaults::bigint)),/* seed */t.pronamespace IN (SELECT oid FROM pg_namespace WHERE nspname IN ('auth','public','scope_internal','stock_internal','storage')) FROM pg_catalog.pg_proc t
 UNION ALL SELECT 'pg_range',('pg_catalog.pg_type'::regclass::oid)::oid,(t.rngtypid)::oid,to_jsonb(t)||jsonb_build_object('rngtypid',to_jsonb(t.rngtypid::oid::bigint),'rngsubtype',to_jsonb(t.rngsubtype::oid::bigint),'rngmultitypid',to_jsonb(t.rngmultitypid::oid::bigint),'rngcollation',to_jsonb(t.rngcollation::oid::bigint),'rngsubopc',to_jsonb(t.rngsubopc::oid::bigint),'rngcanonical',to_jsonb(t.rngcanonical::oid::bigint),'rngsubdiff',to_jsonb(t.rngsubdiff::oid::bigint)),/* seed */false FROM pg_catalog.pg_range t
 UNION ALL SELECT 'pg_rewrite',('pg_catalog.pg_rewrite'::regclass::oid)::oid,(t.oid)::oid,to_jsonb(t)||jsonb_build_object('ev_class',to_jsonb(t.ev_class::oid::bigint),'ev_qual',CASE WHEN t.ev_qual IS NULL THEN NULL ELSE jsonb_build_object('raw',t.ev_qual::text,'sql',pg_get_ruledef(t.oid,false)) END,'ev_action',CASE WHEN t.ev_action IS NULL THEN NULL ELSE jsonb_build_object('raw',t.ev_action::text,'sql',pg_get_ruledef(t.oid,false)) END)||jsonb_build_object('oid',to_jsonb(t.oid::oid::bigint)),/* seed */t.ev_class IN (SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('auth','public','scope_internal','stock_internal','storage')) FROM pg_catalog.pg_rewrite t
 UNION ALL SELECT 'pg_seclabel',(t.classoid)::oid,(t.objoid)::oid,to_jsonb(t)||jsonb_build_object('classoid',to_jsonb(t.classoid::oid::bigint))||jsonb_build_object('objoid',to_jsonb(t.objoid::oid::bigint),'objsubid',to_jsonb(t.objsubid::bigint)),/* seed */false FROM pg_catalog.pg_seclabel t
 UNION ALL SELECT 'pg_sequence',('pg_catalog.pg_class'::regclass::oid)::oid,(t.seqrelid)::oid,to_jsonb(t)||jsonb_build_object('seqrelid',to_jsonb(t.seqrelid::oid::bigint),'seqtypid',to_jsonb(t.seqtypid::oid::bigint))||jsonb_build_object('seqstart',to_jsonb(t.seqstart::bigint),'seqincrement',to_jsonb(t.seqincrement::bigint),'seqmax',to_jsonb(t.seqmax::bigint),'seqmin',to_jsonb(t.seqmin::bigint),'seqcache',to_jsonb(t.seqcache::bigint)),/* seed */false FROM pg_catalog.pg_sequence t
 UNION ALL SELECT 'pg_shdepend',(t.classid)::oid,(t.objid)::oid,to_jsonb(t)||jsonb_build_object('dbid',to_jsonb(t.dbid::oid::bigint),'classid',to_jsonb(t.classid::oid::bigint),'refclassid',to_jsonb(t.refclassid::oid::bigint))||jsonb_build_object('objid',to_jsonb(t.objid::oid::bigint),'objsubid',to_jsonb(t.objsubid::bigint),'refobjid',to_jsonb(t.refobjid::oid::bigint)),/* seed */false FROM pg_catalog.pg_shdepend t WHERE t.dbid=0 OR t.dbid=(SELECT oid FROM pg_database WHERE datname=current_database())
 UNION ALL SELECT 'pg_shdescription',(t.classoid)::oid,(t.objoid)::oid,to_jsonb(t)||jsonb_build_object('objoid',to_jsonb(t.objoid::oid::bigint),'classoid',to_jsonb(t.classoid::oid::bigint)),/* seed */false FROM pg_catalog.pg_shdescription t
 UNION ALL SELECT 'pg_shseclabel',(t.classoid)::oid,(t.objoid)::oid,to_jsonb(t)||jsonb_build_object('classoid',to_jsonb(t.classoid::oid::bigint))||jsonb_build_object('objoid',to_jsonb(t.objoid::oid::bigint)),/* seed */false FROM pg_catalog.pg_shseclabel t
 UNION ALL SELECT 'pg_tablespace',('pg_catalog.pg_tablespace'::regclass::oid)::oid,(t.oid)::oid,to_jsonb(t)||jsonb_build_object('spcowner',to_jsonb(t.spcowner::oid::bigint),'spcacl',CASE WHEN t.spcacl IS NULL THEN NULL ELSE jsonb_build_object('raw',to_jsonb(t.spcacl),'entries',(SELECT coalesce(jsonb_agg(jsonb_build_object('grantor',a.grantor::oid::bigint,'grantee',a.grantee::oid::bigint,'privilege_type',a.privilege_type,'is_grantable',a.is_grantable) ORDER BY a.grantor,a.grantee,a.privilege_type,a.is_grantable),'[]'::jsonb) FROM aclexplode(t.spcacl) a)) END)||jsonb_build_object('oid',to_jsonb(t.oid::oid::bigint)),/* seed */true FROM pg_catalog.pg_tablespace t
 UNION ALL SELECT 'pg_transform',('pg_catalog.pg_transform'::regclass::oid)::oid,(t.oid)::oid,to_jsonb(t)||jsonb_build_object('trftype',to_jsonb(t.trftype::oid::bigint),'trflang',to_jsonb(t.trflang::oid::bigint),'trffromsql',to_jsonb(t.trffromsql::oid::bigint),'trftosql',to_jsonb(t.trftosql::oid::bigint))||jsonb_build_object('oid',to_jsonb(t.oid::oid::bigint)),/* seed */false FROM pg_catalog.pg_transform t
 UNION ALL SELECT 'pg_trigger',('pg_catalog.pg_trigger'::regclass::oid)::oid,(t.oid)::oid,to_jsonb(t)||jsonb_build_object('tgrelid',to_jsonb(t.tgrelid::oid::bigint),'tgparentid',to_jsonb(t.tgparentid::oid::bigint),'tgfoid',to_jsonb(t.tgfoid::oid::bigint),'tgconstrrelid',to_jsonb(t.tgconstrrelid::oid::bigint),'tgconstrindid',to_jsonb(t.tgconstrindid::oid::bigint),'tgconstraint',to_jsonb(t.tgconstraint::oid::bigint),'tgattr',CASE WHEN t.tgattr IS NULL THEN NULL ELSE (SELECT coalesce(jsonb_agg(e.v::bigint ORDER BY e.n),'[]'::jsonb) FROM unnest(t.tgattr::smallint[]) WITH ORDINALITY AS e(v,n)) END,'tgqual',CASE WHEN t.tgqual IS NULL THEN NULL ELSE jsonb_build_object('raw',t.tgqual::text,'sql',pg_get_expr(t.tgqual,t.tgrelid,false)) END)||jsonb_build_object('oid',to_jsonb(t.oid::oid::bigint),'tgtype',to_jsonb(t.tgtype::bigint),'tgnargs',to_jsonb(t.tgnargs::bigint)),/* seed */t.tgrelid IN (SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('auth','public','scope_internal','stock_internal','storage')) FROM pg_catalog.pg_trigger t
 UNION ALL SELECT 'pg_type',('pg_catalog.pg_type'::regclass::oid)::oid,(t.oid)::oid,to_jsonb(t)||jsonb_build_object('typnamespace',to_jsonb(t.typnamespace::oid::bigint),'typowner',to_jsonb(t.typowner::oid::bigint),'typrelid',to_jsonb(t.typrelid::oid::bigint),'typsubscript',to_jsonb(t.typsubscript::oid::bigint),'typelem',to_jsonb(t.typelem::oid::bigint),'typarray',to_jsonb(t.typarray::oid::bigint),'typinput',to_jsonb(t.typinput::oid::bigint),'typoutput',to_jsonb(t.typoutput::oid::bigint),'typreceive',to_jsonb(t.typreceive::oid::bigint),'typsend',to_jsonb(t.typsend::oid::bigint),'typmodin',to_jsonb(t.typmodin::oid::bigint),'typmodout',to_jsonb(t.typmodout::oid::bigint),'typanalyze',to_jsonb(t.typanalyze::oid::bigint),'typbasetype',to_jsonb(t.typbasetype::oid::bigint),'typcollation',to_jsonb(t.typcollation::oid::bigint),'typdefaultbin',CASE WHEN t.typdefaultbin IS NULL THEN NULL ELSE jsonb_build_object('raw',t.typdefaultbin::text,'sql',pg_get_expr(t.typdefaultbin,0,false)) END,'typacl',CASE WHEN t.typacl IS NULL THEN NULL ELSE jsonb_build_object('raw',to_jsonb(t.typacl),'entries',(SELECT coalesce(jsonb_agg(jsonb_build_object('grantor',a.grantor::oid::bigint,'grantee',a.grantee::oid::bigint,'privilege_type',a.privilege_type,'is_grantable',a.is_grantable) ORDER BY a.grantor,a.grantee,a.privilege_type,a.is_grantable),'[]'::jsonb) FROM aclexplode(t.typacl) a)) END)||jsonb_build_object('oid',to_jsonb(t.oid::oid::bigint),'typlen',to_jsonb(t.typlen::bigint),'typtypmod',to_jsonb(t.typtypmod::bigint),'typndims',to_jsonb(t.typndims::bigint)),/* seed */t.typnamespace IN (SELECT oid FROM pg_namespace WHERE nspname IN ('auth','public','scope_internal','stock_internal','storage')) FROM pg_catalog.pg_type t
),
typed_refs(catalog,field,refcatalog) AS ( VALUES
 ('pg_aggregate','aggfnoid','pg_proc')
 ,('pg_aggregate','aggtransfn','pg_proc')
 ,('pg_aggregate','aggfinalfn','pg_proc')
 ,('pg_aggregate','aggcombinefn','pg_proc')
 ,('pg_aggregate','aggserialfn','pg_proc')
 ,('pg_aggregate','aggdeserialfn','pg_proc')
 ,('pg_aggregate','aggmtransfn','pg_proc')
 ,('pg_aggregate','aggminvtransfn','pg_proc')
 ,('pg_aggregate','aggmfinalfn','pg_proc')
 ,('pg_aggregate','aggsortop','pg_operator')
 ,('pg_aggregate','aggtranstype','pg_type')
 ,('pg_aggregate','aggmtranstype','pg_type')
 ,('pg_am','amhandler','pg_proc')
 ,('pg_amop','amopfamily','pg_opfamily')
 ,('pg_amop','amoplefttype','pg_type')
 ,('pg_amop','amoprighttype','pg_type')
 ,('pg_amop','amopopr','pg_operator')
 ,('pg_amop','amopmethod','pg_am')
 ,('pg_amop','amopsortfamily','pg_opfamily')
 ,('pg_amproc','amprocfamily','pg_opfamily')
 ,('pg_amproc','amproclefttype','pg_type')
 ,('pg_amproc','amprocrighttype','pg_type')
 ,('pg_amproc','amproc','pg_proc')
 ,('pg_attrdef','adrelid','pg_class')
 ,('pg_attribute','attrelid','pg_class')
 ,('pg_attribute','atttypid','pg_type')
 ,('pg_attribute','attcollation','pg_collation')
 ,('pg_auth_members','roleid','pg_authid')
 ,('pg_auth_members','member','pg_authid')
 ,('pg_auth_members','grantor','pg_authid')
 ,('pg_class','relnamespace','pg_namespace')
 ,('pg_class','reltype','pg_type')
 ,('pg_class','reloftype','pg_type')
 ,('pg_class','relowner','pg_authid')
 ,('pg_class','relam','pg_am')
 ,('pg_class','reltablespace','pg_tablespace')
 ,('pg_class','reltoastrelid','pg_class')
 ,('pg_class','relrewrite','pg_class')
 ,('pg_collation','collnamespace','pg_namespace')
 ,('pg_collation','collowner','pg_authid')
 ,('pg_constraint','connamespace','pg_namespace')
 ,('pg_constraint','conrelid','pg_class')
 ,('pg_constraint','contypid','pg_type')
 ,('pg_constraint','conindid','pg_class')
 ,('pg_constraint','conparentid','pg_constraint')
 ,('pg_constraint','confrelid','pg_class')
 ,('pg_constraint','conpfeqop','pg_operator')
 ,('pg_constraint','conppeqop','pg_operator')
 ,('pg_constraint','conffeqop','pg_operator')
 ,('pg_constraint','conexclop','pg_operator')
 ,('pg_database','datdba','pg_authid')
 ,('pg_database','dattablespace','pg_tablespace')
 ,('pg_db_role_setting','setdatabase','pg_database')
 ,('pg_db_role_setting','setrole','pg_authid')
 ,('pg_default_acl','defaclrole','pg_authid')
 ,('pg_default_acl','defaclnamespace','pg_namespace')
 ,('pg_enum','enumtypid','pg_type')
 ,('pg_extension','extowner','pg_authid')
 ,('pg_extension','extnamespace','pg_namespace')
 ,('pg_extension','extconfig','pg_class')
 ,('pg_index','indexrelid','pg_class')
 ,('pg_index','indrelid','pg_class')
 ,('pg_index','indcollation','pg_collation')
 ,('pg_index','indclass','pg_opclass')
 ,('pg_language','lanowner','pg_authid')
 ,('pg_language','lanplcallfoid','pg_proc')
 ,('pg_language','laninline','pg_proc')
 ,('pg_language','lanvalidator','pg_proc')
 ,('pg_namespace','nspowner','pg_authid')
 ,('pg_opclass','opcmethod','pg_am')
 ,('pg_opclass','opcnamespace','pg_namespace')
 ,('pg_opclass','opcowner','pg_authid')
 ,('pg_opclass','opcfamily','pg_opfamily')
 ,('pg_opclass','opcintype','pg_type')
 ,('pg_opclass','opckeytype','pg_type')
 ,('pg_operator','oprnamespace','pg_namespace')
 ,('pg_operator','oprowner','pg_authid')
 ,('pg_operator','oprleft','pg_type')
 ,('pg_operator','oprright','pg_type')
 ,('pg_operator','oprresult','pg_type')
 ,('pg_operator','oprcom','pg_operator')
 ,('pg_operator','oprnegate','pg_operator')
 ,('pg_operator','oprcode','pg_proc')
 ,('pg_operator','oprrest','pg_proc')
 ,('pg_operator','oprjoin','pg_proc')
 ,('pg_opfamily','opfmethod','pg_am')
 ,('pg_opfamily','opfnamespace','pg_namespace')
 ,('pg_opfamily','opfowner','pg_authid')
 ,('pg_policy','polrelid','pg_class')
 ,('pg_policy','polroles','pg_authid')
 ,('pg_proc','pronamespace','pg_namespace')
 ,('pg_proc','proowner','pg_authid')
 ,('pg_proc','prolang','pg_language')
 ,('pg_proc','provariadic','pg_type')
 ,('pg_proc','prosupport','pg_proc')
 ,('pg_proc','prorettype','pg_type')
 ,('pg_proc','proargtypes','pg_type')
 ,('pg_proc','proallargtypes','pg_type')
 ,('pg_proc','protrftypes','pg_type')
 ,('pg_range','rngtypid','pg_type')
 ,('pg_range','rngsubtype','pg_type')
 ,('pg_range','rngmultitypid','pg_type')
 ,('pg_range','rngcollation','pg_collation')
 ,('pg_range','rngsubopc','pg_opclass')
 ,('pg_range','rngcanonical','pg_proc')
 ,('pg_range','rngsubdiff','pg_proc')
 ,('pg_rewrite','ev_class','pg_class')
 ,('pg_sequence','seqrelid','pg_class')
 ,('pg_sequence','seqtypid','pg_type')
 ,('pg_shdepend','dbid','pg_database')
 ,('pg_tablespace','spcowner','pg_authid')
 ,('pg_transform','trftype','pg_type')
 ,('pg_transform','trflang','pg_language')
 ,('pg_transform','trffromsql','pg_proc')
 ,('pg_transform','trftosql','pg_proc')
 ,('pg_trigger','tgrelid','pg_class')
 ,('pg_trigger','tgparentid','pg_trigger')
 ,('pg_trigger','tgfoid','pg_proc')
 ,('pg_trigger','tgconstrrelid','pg_class')
 ,('pg_trigger','tgconstrindid','pg_class')
 ,('pg_trigger','tgconstraint','pg_constraint')
 ,('pg_type','typnamespace','pg_namespace')
 ,('pg_type','typowner','pg_authid')
 ,('pg_type','typrelid','pg_class')
 ,('pg_type','typsubscript','pg_proc')
 ,('pg_type','typelem','pg_type')
 ,('pg_type','typarray','pg_type')
 ,('pg_type','typinput','pg_proc')
 ,('pg_type','typoutput','pg_proc')
 ,('pg_type','typreceive','pg_proc')
 ,('pg_type','typsend','pg_proc')
 ,('pg_type','typmodin','pg_proc')
 ,('pg_type','typmodout','pg_proc')
 ,('pg_type','typanalyze','pg_proc')
 ,('pg_type','typbasetype','pg_type')
 ,('pg_type','typcollation','pg_collation')
),
edges AS (
 SELECT b.classid,b.objid,c.oid refclassid,(j.v#>>'{}')::oid refobjid FROM base b
 JOIN typed_refs r ON r.catalog=b.catalog JOIN catalogs c ON c.relname=r.refcatalog
 CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(b.value->r.field)='array' THEN b.value->r.field ELSE jsonb_build_array(b.value->r.field) END) j(v)
 WHERE j.v IS NOT NULL AND j.v<>'null'::jsonb AND j.v#>>'{}'<>'0'
 UNION SELECT 'pg_class'::regclass::oid,conrelid,'pg_constraint'::regclass::oid,oid FROM pg_constraint WHERE conrelid<>0
 UNION SELECT 'pg_type'::regclass::oid,contypid,'pg_constraint'::regclass::oid,oid FROM pg_constraint WHERE contypid<>0
 UNION SELECT 'pg_type'::regclass::oid,enumtypid,'pg_enum'::regclass::oid,oid FROM pg_enum WHERE enumtypid<>0
 UNION SELECT 'pg_type'::regclass::oid,trftype,'pg_transform'::regclass::oid,oid FROM pg_transform WHERE trftype<>0
 UNION SELECT 'pg_opfamily'::regclass::oid,amopfamily,'pg_amop'::regclass::oid,oid FROM pg_amop WHERE amopfamily<>0
 UNION SELECT 'pg_opfamily'::regclass::oid,amprocfamily,'pg_amproc'::regclass::oid,oid FROM pg_amproc WHERE amprocfamily<>0
 UNION SELECT 'pg_class'::regclass::oid,tgrelid,'pg_trigger'::regclass::oid,oid FROM pg_trigger WHERE tgrelid<>0
 UNION SELECT 'pg_constraint'::regclass::oid,tgconstraint,'pg_trigger'::regclass::oid,oid FROM pg_trigger WHERE tgconstraint<>0
 UNION SELECT 'pg_class'::regclass::oid,polrelid,'pg_policy'::regclass::oid,oid FROM pg_policy WHERE polrelid<>0
 UNION SELECT 'pg_class'::regclass::oid,ev_class,'pg_rewrite'::regclass::oid,oid FROM pg_rewrite WHERE ev_class<>0
 UNION SELECT 'pg_class'::regclass::oid,adrelid,'pg_attrdef'::regclass::oid,oid FROM pg_attrdef WHERE adrelid<>0
 UNION SELECT 'pg_class'::regclass::oid,indrelid,'pg_class'::regclass::oid,indexrelid FROM pg_index
 UNION SELECT classid,objid,refclassid,refobjid FROM pg_depend
 UNION SELECT classid,objid,refclassid,refobjid FROM pg_shdepend WHERE dbid=0 OR dbid=(SELECT oid FROM pg_database WHERE datname=current_database())
),
pinned_roots(classid,objid) AS (
 SELECT DISTINCT b.classid,b.objid FROM base b
 JOIN catalogs c ON c.oid=b.classid AND c.relname=b.catalog
 WHERE b.objid>0 AND b.objid<12000
 AND b.classid<>'pg_database'::regclass::oid
 AND NOT (b.classid='pg_namespace'::regclass::oid
          AND b.objid=2200 /* PG_PUBLIC_NAMESPACE, REL_17_6 pg_namespace.dat */)
),
roots(classid,objid) AS (
 SELECT DISTINCT classid,objid FROM base WHERE seed AND objid<>0
 UNION SELECT classid,objid FROM pinned_roots
),
needed(classid,objid) AS (
 SELECT classid,objid FROM roots
 UNION SELECT e.refclassid,e.refobjid FROM needed n JOIN edges e USING(classid,objid) WHERE e.refobjid<>0
),
selected AS (SELECT b.catalog,b.value FROM base b JOIN needed n USING(classid,objid)),
unresolved AS (SELECT n.* FROM needed n WHERE NOT EXISTS (SELECT 1 FROM base b WHERE b.classid=n.classid AND b.objid=n.objid)),
installation AS (
 SELECT CASE WHEN to_regclass('scope_internal.pre_0152_public_create_acl') IS NULL THEN '[]'::jsonb ELSE
 coalesce((SELECT jsonb_agg((x::text)::jsonb) FROM unnest(xpath('/table/row/record/text()',query_to_xml('SELECT row_to_json(x) AS record FROM (SELECT role_name,is_grantable FROM scope_internal.pre_0152_public_create_acl ORDER BY role_name) x',false,false,''))) x),'[]'::jsonb) END value
)
SELECT jsonb_build_object('version',1,'server',jsonb_build_object('version_num',current_setting('server_version_num')::int,'version',current_setting('server_version'),'encoding',current_setting('server_encoding'),'integer_datetimes',current_setting('integer_datetimes')='on'),
 'scope',jsonb_build_array('auth','public','scope_internal','stock_internal','storage'),
 'catalog_fields',(SELECT jsonb_object_agg(c.relname,jsonb_build_object('oid',c.oid::oid::bigint,'columns',(SELECT jsonb_agg(a.attname ORDER BY a.attnum) FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped))) FROM catalogs c),
 'rows',(SELECT coalesce(jsonb_agg(x ORDER BY x::text),'[]'::jsonb) FROM (SELECT jsonb_build_object('catalog',catalog,'values',value) x FROM selected UNION ALL SELECT jsonb_build_object('catalog','__unresolved__','values',jsonb_build_object('classid',u.classid::oid::bigint,'objid',u.objid::oid::bigint)) FROM unresolved u) q),
 'installation',(SELECT value FROM installation));
ROLLBACK;
