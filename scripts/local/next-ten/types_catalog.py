"""Fixed read-only public-schema observation for owned type provenance."""
CATALOG_SQL = """BEGIN READ ONLY;
SET LOCAL statement_timeout='15s';
SELECT json_build_object('server',current_setting('server_version_num'),
 'database',current_database(),'schema',(
 SELECT coalesce(jsonb_agg(row_to_json(s) ORDER BY s.kind,s.name,s.value),'[]'::jsonb)
 FROM (
 SELECT 'class' kind,c.oid::regclass::text name,
 jsonb_build_object('kind',c.relkind,'rls',c.relrowsecurity,'force',c.relforcerowsecurity,
 'acl',c.relacl,'owner',pg_get_userbyid(c.relowner),'options',c.reloptions,
 'view',CASE WHEN c.relkind IN ('v','m') THEN pg_get_viewdef(c.oid,true) END)::text value
 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public'
 UNION ALL SELECT 'column',a.attrelid::regclass::text||'.'||a.attname,
 jsonb_build_object('number',a.attnum,'type',format_type(a.atttypid,a.atttypmod),
 'required',a.attnotnull,'identity',a.attidentity,'generated',a.attgenerated,
 'default',pg_get_expr(d.adbin,d.adrelid),'acl',a.attacl)::text
 FROM pg_attribute a JOIN pg_class t ON t.oid=a.attrelid
 JOIN pg_namespace n ON n.oid=t.relnamespace LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
 WHERE n.nspname='public' AND a.attnum>0 AND NOT a.attisdropped
 UNION ALL SELECT 'constraint',conrelid::regclass::text||'.'||conname,pg_get_constraintdef(k.oid,true)
 FROM pg_constraint k JOIN pg_namespace n ON n.oid=k.connamespace WHERE n.nspname='public'
 UNION ALL SELECT 'function',f.oid::regprocedure::text,
 jsonb_build_object('definition',pg_get_functiondef(f.oid),'acl',f.proacl,'owner',pg_get_userbyid(f.proowner))::text
 FROM pg_proc f JOIN pg_namespace n ON n.oid=f.pronamespace WHERE n.nspname='public' AND f.prokind<>'a'
 UNION ALL SELECT 'policy',p.polrelid::regclass::text||'.'||p.polname,row_to_json(p)::text
 FROM pg_policy p JOIN pg_class t ON t.oid=p.polrelid JOIN pg_namespace n ON n.oid=t.relnamespace WHERE n.nspname='public'
 UNION ALL SELECT 'trigger',t.tgrelid::regclass::text||'.'||t.tgname,pg_get_triggerdef(t.oid,true)
 FROM pg_trigger t JOIN pg_class b ON b.oid=t.tgrelid JOIN pg_namespace n ON n.oid=b.relnamespace
 WHERE n.nspname='public' AND NOT t.tgisinternal
 UNION ALL SELECT 'index',i.indexrelid::regclass::text,pg_get_indexdef(i.indexrelid)
 FROM pg_index i JOIN pg_class b ON b.oid=i.indrelid JOIN pg_namespace n ON n.oid=b.relnamespace WHERE n.nspname='public'
 UNION ALL SELECT 'type',t.typname,jsonb_build_object('kind',t.typtype,
 'base',format_type(t.typbasetype,t.typtypmod),'required',t.typnotnull,'default',t.typdefault,
 'acl',t.typacl,'owner',pg_get_userbyid(t.typowner),'enum',(
 SELECT jsonb_agg(e.enumlabel ORDER BY e.enumsortorder) FROM pg_enum e WHERE e.enumtypid=t.oid))::text
 FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname='public'
 UNION ALL SELECT 'sequence',q.seqrelid::regclass::text,row_to_json(q)::text
 FROM pg_sequence q JOIN pg_class b ON b.oid=q.seqrelid JOIN pg_namespace n ON n.oid=b.relnamespace WHERE n.nspname='public'
 UNION ALL SELECT 'default_acl',a.defaclrole::text||'.'||a.defaclobjtype::text,row_to_json(a)::text
 FROM pg_default_acl a JOIN pg_namespace n ON n.oid=a.defaclnamespace WHERE n.nspname='public'
 UNION ALL SELECT 'schema',n.nspname,jsonb_build_object('acl',n.nspacl,'owner',pg_get_userbyid(n.nspowner))::text
 FROM pg_namespace n WHERE n.nspname='public'
 ) s));
ROLLBACK;"""
