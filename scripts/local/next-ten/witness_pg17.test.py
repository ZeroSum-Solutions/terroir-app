"""Pure selected-field, privacy and expression boundary regressions."""
from copy import deepcopy
import unittest
import re
from witness_node_fields import RULES, FIELDS
import witness_protocol as p
import witness_pg17 as pg
import witness_fields as f
import witness_nodes as nodes
from witness_identity import Identities
import witness_test_fixtures as fx


class Pg17Tests(unittest.TestCase):
    def test_classified_settings_both_catalogs_null_arrays_and_duplicate_json_members(self):
        for cat,field in f.SETTINGS:
            raw=fx.basic();row=fx.select(raw,'pg_proc')[0] if cat=='pg_proc' else fx.add(raw,cat,setdatabase=0,setrole=1)
            row[field]=[{'kind':'safe','key':key,'value':value} for key,value in (
                ('app.settings.jwt_exp','3600'),('log_statement','none'),('session_preload_libraries','supautils, safeupdate'))]
            self.assertEqual(pg.validate_raw(fx.encoded(raw),expected_server=fx.SERVER),raw)
            for empty in (None,[]):
                row[field]=empty;self.assertEqual(pg.validate_raw(fx.encoded(raw),expected_server=fx.SERVER),raw)
            row[field]=[{'kind':'unknown','key':f.SETTING_MARKER,'present':True,'fingerprint':None}]
            with self.assertRaises(p.ProtocolError) as caught:pg.validate_raw(fx.encoded(raw),expected_server=fx.SERVER)
            self.assertEqual(caught.exception.code,'UNSUPPORTED')
            row[field]=[{'kind':'safe','key':'log_statement','value':'none'}]
            encoded=fx.encoded(raw);needle=b'"value":"none"'
            self.assertEqual(encoded.count(needle),1)
            duplicate=encoded.replace(needle,b'"value":"none","value":"all"')
            with self.assertRaises(p.ProtocolError):pg.validate_raw(duplicate,expected_server=fx.SERVER)
        for key in f.CREDENTIAL_SETTINGS:
            with self.assertRaises(p.ProtocolError):pg._settings([{'kind':'safe','key':key,'value':'password_sentinel'}])

    def test_raw_dependency_multiset_preserves_all_rows_bytes_and_hash(self):
        raw=fx.basic();item=next(x for x in raw['rows'] if x['catalog']=='pg_depend')
        raw['rows'].extend([deepcopy(item),deepcopy(item)])
        encoded=fx.encoded(raw);hashed=p.digest(encoded)
        result=pg.validate_raw(encoded,expected_server=fx.SERVER)
        self.assertEqual(result,raw);self.assertEqual(fx.encoded(result),encoded)
        self.assertEqual(p.digest(fx.encoded(result)),hashed)
        self.assertEqual(sum(x==item for x in result['rows']),3)
        result['rows'][-1]['values']['objid']='1'
        with self.assertRaises(p.ProtocolError) as caught:pg.validate_raw(fx.encoded(result),expected_server=fx.SERVER)
        self.assertEqual(caught.exception.code,'TYPE')

    def test_only_source_allowlisted_catalog_accepts_exact_duplicates(self):
        self.assertEqual(f.MULTISET_CATALOGS,frozenset({'pg_depend'}))
        for cat in f.FIELDS:
            if cat=='pg_depend':continue
            raw=fx.basic();row=fx.add(raw,cat,**({'oid':9999} if 'oid' in f.FIELDS[cat] else {}))
            for (owner,field) in f.REFS:
                if owner==cat:row[field]=[] if (cat,field) in f.ARRAYS else 1
            for pair in f.ACLS:
                if pair[0]==cat:row[pair[1]]={'raw':[],'entries':[]}
            for pair in f.TREES:
                if pair[0]==cat:row[pair[1]]={'raw':'<>','sql':None}
            pg.validate_raw(fx.encoded(raw),expected_server=fx.SERVER)
            raw['rows'].append(deepcopy(raw['rows'][-1]))
            with self.subTest(cat=cat),self.assertRaises(p.ProtocolError) as caught:
                pg.validate_raw(fx.encoded(raw),expected_server=fx.SERVER)
            self.assertEqual(caught.exception.code,'IDENTITY')
        unknown=fx.basic();unknown['rows'] += [{'catalog':'pg_unknown','values':{}}]*2
        with self.assertRaises(p.ProtocolError):pg.validate_raw(fx.encoded(unknown),expected_server=fx.SERVER)

    def test_raw_count_fields_and_manifest_collisions_are_never_input(self):
        self.assertFalse(any({'multiplicity','count'}&set(cols) for cols in f.FIELDS.values()))
        for key in ('multiplicity','count'):
            raw=fx.basic();fx.select(raw,'pg_depend')[0][key]=1
            with self.subTest(key=key),self.assertRaises(p.ProtocolError):pg.validate_raw(fx.encoded(raw),expected_server=fx.SERVER)
            raw=fx.basic();raw['catalog_fields']['pg_depend']['columns'].append(key)
            with self.subTest(manifest=key),self.assertRaises(p.ProtocolError):pg.validate_raw(fx.encoded(raw),expected_server=fx.SERVER)

    def test_every_native_numeric_projection_and_nested_acl_is_explicit(self):
        oid_arrays=set(f.REFS)&set(f.ARRAYS)
        oid_fields=({(cat,'oid') for cat,cols in f.FIELDS.items() if 'oid' in cols}
            |(set(f.REFS)-oid_arrays)|{('pg_class','relfilenode')}
            |{(cat,col) for cat,groups in f.ADDRESSES.items() for group in groups for col in group[:2]})
        xids={('pg_class','relfrozenxid'),('pg_class','relminmxid'),
              ('pg_database','datfrozenxid'),('pg_database','datminmxid')}
        def audit(sql):
            projections={re.search(r"SELECT '(pg_[a-z_]+)'",line)[1]:line
                for line in sql.splitlines() if '/* seed */' in line}
            self.assertEqual(set(projections),set(f.FIELDS))
            self.assertIn("'oid',c.oid::oid::bigint,'columns'",sql)
            for cat,types in f.SCALARS.items():
                for col in types['int']:
                    cast='::oid::bigint' if (cat,col) in oid_fields else '::text::bigint' if (cat,col) in xids else '::bigint'
                    self.assertIn("'"+col+"',to_jsonb(t."+col+cast+')',projections[cat])
            for cat,col in oid_arrays|set(pg.INT2_ARRAYS):
                typ,cast=('oid','::oid::bigint') if (cat,col) in oid_arrays else ('smallint','::bigint')
                expected=("'"+col+"',CASE WHEN t."+col+" IS NULL THEN NULL ELSE (SELECT coalesce(jsonb_agg(e.v"
                    +cast+" ORDER BY e.n),'[]'::jsonb) FROM unnest(t."+col+'::'+typ+'[]) WITH ORDINALITY AS e(v,n)) END')
                self.assertIn(expected,projections[cat])
            for cat,col in f.ACLS:
                self.assertIn("'raw',to_jsonb(t."+col+"),'entries'",projections[cat])
                self.assertIn("'grantor',a.grantor::oid::bigint,'grantee',a.grantee::oid::bigint",projections[cat])
            self.assertNotIn('jsonb_agg(to_jsonb(a)',sql)
        sql=pg.extract_sql().decode();audit(sql)
        for old,new in (("'oid',c.oid::oid::bigint","'oid',c.oid"),
                ('t.oid::oid::bigint','t.oid::oid'),('t.objid::oid::bigint','t.objid::oid'),
                ('e.v::oid::bigint','e.v::oid'),('ORDER BY e.n','ORDER BY e.v'),
                ('a.grantee::oid::bigint','a.grantee'),
                ('t.proallargtypes IS NULL THEN NULL','t.proallargtypes IS NULL THEN \'[]\'::jsonb')):
            changed=sql.replace(old,new,1);self.assertNotEqual(changed,sql)
            with self.subTest(old=old),self.assertRaises(AssertionError):audit(changed)

    def test_actual_oid_transport_shapes_are_rejected_without_coercion(self):
        def check(raw):return pg.validate_raw(fx.encoded(raw),expected_server=fx.SERVER)
        for site in ('metadata','oid','reference','address','acl','vector'):
            for bad in ('20',True,1.5):
                raw=fx.basic()
                if site=='metadata':raw['catalog_fields']['pg_aggregate']['oid']=bad
                elif site=='oid':fx.select(raw,'pg_proc')[0]['oid']=bad
                elif site=='reference':fx.select(raw,'pg_proc')[0]['prolang']=bad
                elif site=='address':fx.select(raw,'pg_depend')[0]['objid']=bad
                elif site=='vector':fx.select(raw,'pg_proc')[0]['proargtypes']=[bad]
                else:fx.select(raw,'pg_proc')[0]['proacl']={'raw':['=X/postgres'],
                    'entries':[{'grantor':1,'grantee':bad,'privilege_type':'EXECUTE','is_grantable':False}]}
                with self.subTest(site=site,bad=bad),self.assertRaises(p.ProtocolError):check(raw)
        raw=fx.basic();fn=fx.select(raw,'pg_proc')[0];fn['oid']=4294967295
        fn['proargtypes']=[20,20,21];fn['proallargtypes']=None
        fn['proacl']={'raw':['=X/postgres'],'entries':[{'grantor':1,'grantee':0,'privilege_type':'EXECUTE','is_grantable':False}]}
        self.assertEqual(check(raw),raw)
        fn['proallargtypes']=[];self.assertEqual(check(raw),raw)

    def test_int2_array_boundaries_remain_numeric_and_ordered(self):
        for cat,col in pg.INT2_ARRAYS:
            raw=fx.basic();row=fx.add(raw,cat,**({'oid':500} if 'oid' in f.FIELDS[cat] else {}))
            for (owner,field) in f.REFS:
                if owner==cat:row[field]=[] if (cat,field) in f.ARRAYS else 1
            row[col]=[-32768,0,32767,0]
            self.assertEqual(pg.validate_raw(fx.encoded(raw),expected_server=fx.SERVER),raw)
            for bad in ('1',[True],['1'],[1.5],[-32769],[32768]):
                changed=deepcopy(raw);fx.select(changed,cat)[-1][col]=bad
                with self.subTest(cat=cat,col=col,bad=bad),self.assertRaises(p.ProtocolError):
                    pg.validate_raw(fx.encoded(changed),expected_server=fx.SERVER)

    def test_shared_protocol_and_full_manifest(self):
        raw=fx.basic(); self.assertEqual(pg.validate_raw(fx.encoded(raw),expected_server=fx.SERVER),raw)
        manifest=pg.field_manifest()
        self.assertEqual(len(manifest),sum(map(len,f.FIELDS.values())))
        for field in manifest: p.validate_record('FieldSpec',field)
        self.assertIs(pg.p,p)

    def test_array_declarations_and_multi_privilege_acl(self):
        for cat,field in f.ARRAYS:self.assertIn(field,f.SCALARS[cat]['json'])
        raw=fx.basic();fn=fx.select(raw,'pg_proc')[0]
        fn['proacl']={'raw':['postgres=X*/postgres'],'entries':[{'grantor':1,'grantee':1,'privilege_type':'EXECUTE','is_grantable':True}]}
        role=fx.select(raw,'pg_namespace')[0]
        role['nspacl']={'raw':['postgres=UC/postgres'],'entries':[{'grantor':1,'grantee':1,'privilege_type':priv,'is_grantable':False} for priv in ('USAGE','CREATE')]}
        pg.validate_raw(fx.encoded(raw),expected_server=fx.SERVER)

    def test_unknown_field_and_missing_selected_catalog(self):
        for mutation in ('unknown','missing','catalog'):
            raw=fx.basic()
            if mutation=='unknown': fx.select(raw,'pg_authid')[0]['unknown_flag']=True
            elif mutation=='missing': del fx.select(raw,'pg_authid')[0]['rolbypassrls']
            else: del raw['catalog_fields']['pg_policy']
            with self.subTest(mutation=mutation),self.assertRaises(p.ProtocolError): pg.validate_raw(fx.encoded(raw),expected_server=fx.SERVER)

    def test_password_never_allowed_and_boolean_oid_rejected(self):
        for field,value in [('rolpassword','secret'),('oid',True)]:
            raw=fx.basic();fx.select(raw,'pg_authid')[0][field]=value
            with self.subTest(field=field),self.assertRaises(p.ProtocolError):pg.validate_raw(fx.encoded(raw),expected_server=fx.SERVER)

    def test_unknown_settings_fail_before_normalization(self):
        raw=fx.basic();fx.select(raw,'pg_proc')[0]['proconfig']=[{'kind':'unknown','key':'vendor.unreviewed','present':True,'fingerprint':'a'*64}]
        with self.assertRaises(p.ProtocolError):pg.validate_raw(fx.encoded(raw),expected_server=fx.SERVER)

    def test_only_named_credentials_have_presence_projection(self):
        raw=fx.basic();fx.select(raw,'pg_proc')[0]['proconfig']=[{'kind':'credential','key':'pgrst.jwt_secret','present':True,'fingerprint':'a'*64}]
        pg.validate_raw(fx.encoded(raw),expected_server=fx.SERVER)
        fx.select(raw,'pg_proc')[0]['proconfig'][0]['key']='arbitrary.secret'
        with self.assertRaises(p.ProtocolError):pg.validate_raw(fx.encoded(raw),expected_server=fx.SERVER)

    def test_unknown_server_and_catalog_column_drift(self):
        for kind in ('version','columns','oid'):
            raw=fx.basic()
            if kind=='version':raw['server']['version_num']=180000
            elif kind=='columns':raw['catalog_fields']['pg_class']['columns'].append('new_pg_field')
            else:raw['catalog_fields']['pg_class']['oid']=raw['catalog_fields']['pg_proc']['oid']
            with self.subTest(kind=kind),self.assertRaises(p.ProtocolError):pg.validate_raw(fx.encoded(raw),expected_server=fx.SERVER)

    def test_duplicate_json_and_duplicate_objects(self):
        with self.assertRaises(p.ProtocolError):pg.validate_raw(b'{"version":1,"version":1}',expected_server=fx.SERVER)
        raw=fx.basic();raw['rows'].append(deepcopy(raw['rows'][0]))
        with self.assertRaises(p.ProtocolError):pg.validate_raw(fx.encoded(raw),expected_server=fx.SERVER)

    def test_fixed_readonly_asset_and_explicit_dependency_closure(self):
        sql=pg.extract_sql().decode()
        self.assertTrue(sql.startswith('-- SOURCE ONLY:'))
        self.assertIn('REPEATABLE READ READ ONLY',sql);self.assertIn('WITH RECURSIVE',sql)
        self.assertIn("-'rolpassword'",sql);self.assertIn("'__unresolved__'",sql)
        self.assertNotIn('FROM auth.users',sql);self.assertNotIn('INSERT INTO',sql)
        for catalog in f.FIELDS:self.assertIn('FROM pg_catalog.'+catalog+' t',sql)
        projections=[line for line in sql.splitlines() if '/* seed */' in line]
        self.assertEqual(len(projections),len(f.FIELDS))
        for line in projections:self.assertNotIn('||',line.split('/* seed */',1)[1])

    def test_typed_var_attnum_and_system_whole_row(self):
        ids=Identities(fx.basic())
        def var(n):return fx.complete_node(nodes.parse('{VAR :varno 1 :varattno '+str(n)+' :vartype 20 :varlevelsup 0}'))
        self.assertEqual(nodes.normalize(var(1),ids,100)['varattno'][-1],'id')
        self.assertEqual(nodes.normalize(var(0),ids,100)['varattno'][0],'whole_row')
        self.assertEqual(nodes.normalize(var(-6),ids,100)['varattno'][-1],'tableoid')

    def test_dropped_reference_unknown_node_and_duplicate_fields(self):
        raw=fx.basic();a=fx.select(raw,'pg_attribute')[0];a.update(attisdropped=True,atttypid=0)
        doomed={d['oid'] for d in fx.select(raw,'pg_attrdef') if d['adrelid']==100 and d['adnum']==1}
        raw['rows']=[x for x in raw['rows'] if not(x['catalog']=='pg_attrdef' and x['values']['oid'] in doomed or x['catalog']=='pg_depend' and x['values']['objid'] in doomed)]
        ids=Identities(raw)
        with self.assertRaises(p.ProtocolError):nodes.normalize(fx.complete_node(nodes.parse('{VAR :varno 1 :varattno 1 :vartype 20 :varlevelsup 0}')),ids,100)
        with self.assertRaises(p.ProtocolError):nodes.normalize(nodes.parse('{FAKE :oid 20}'),ids)
        with self.assertRaises(p.ProtocolError):nodes.parse('{VAR :varno 1 :varno 2}')

    def test_constant_numeric_datum_preserved(self):
        node=nodes.parse('{CONST :consttype 22 :consttypmod -1 :constcollid 0 :constlen 4 :constbyval true :constisnull false :location -1 :constvalue 4 [ -92 0 0 0 0 0 0 0 ]}')
        normalized=nodes.normalize(node,Identities(fx.basic()))
        self.assertEqual(normalized['constvalue'],[4,[-92,0,0,0,0,0,0,0]])
        self.assertEqual(normalized['consttype'],['type','pg_catalog','int4'])

    def test_unsupported_query_topology_and_tree_fields(self):
        ids=Identities(fx.basic())
        for tree in ('{QUERY :commandType 2 :rtable <>}', '{VAR :varno 1 :varattno 1 :vartype 20 :varlevelsup 0 :unreviewedOid 30}', '{QUERY :commandType 1 :rtable ({RANGETBLENTRY :rtekind 7})}'):
            with self.subTest(tree=tree),self.assertRaises(p.ProtocolError):nodes.normalize(nodes.parse(tree),ids,100)

    def test_query_context_translates_columns_and_rte_permission_bitmap(self):
        tree=nodes.parse('{QUERY :commandType 1 :rtable ({RANGETBLENTRY :rtekind 0 :relid 100}) :rteperminfos ({RTEPERMISSIONINFO :relid 100 :checkAsUser 0 :selectedCols (b 8) :insertedCols (b) :updatedCols (b)}) :targetList ({TARGETENTRY :expr {VAR :varno 1 :varattno 2 :vartype 20 :varlevelsup 0} :resorigcol 2 :resorigtbl 100 :resjunk false})}')
        normalized=nodes.normalize(fx.complete_node(tree),Identities(fx.basic()))
        self.assertEqual(normalized['targetList'][0]['expr']['varattno'][-1],'release_id')
        self.assertEqual(normalized['rteperminfos'][0]['selectedCols'][0][-1],'id')


    def test_extractor_projection_reference_parity_and_default_acl_reachability(self):
        sql=pg.extract_sql().decode(); manifest={(x['catalog'],x['column']) for x in pg.field_manifest()}
        self.assertEqual(manifest,{(cat,col) for cat,cols in f.FIELDS.items() for col in cols})
        projections={re.search(r"SELECT '(pg_[a-z_]+)'",line)[1]:line for line in sql.splitlines() if '/* seed */' in line}
        self.assertEqual(set(projections),set(f.FIELDS))
        edges=sql.split('typed_refs(catalog,field,refcatalog) AS ( VALUES',1)[1].split('),\nedges AS (',1)[0]
        # These are catalog relation IDs for polymorphic object addresses,
        # resolved by ADDRESSES/catalogs instead of ordinary object edges.
        catalog_slots={('pg_init_privs','classoid'),('pg_seclabel','classoid'),('pg_shseclabel','classoid'),
                       ('pg_depend','classid'),('pg_depend','refclassid'),('pg_shdepend','classid'),('pg_shdepend','refclassid')}
        addresses={(cat,group[0]) for cat,groups in f.ADDRESSES.items() for group in groups}
        self.assertEqual(set(f.REFS)&addresses,catalog_slots)
        self.assertEqual(set(re.findall(r"\('(pg_[a-z_]+)','([a-z_]+)','(pg_[a-z_]+)'\)",edges)),{(cat,col,target) for (cat,col),target in f.REFS.items() if (cat,col) not in catalog_slots})
        for (cat,col),target in f.REFS.items():
            with self.subTest(cat=cat,col=col):
                start="CASE WHEN t." if (cat,col) in f.ARRAYS else 'to_jsonb(t.'
                self.assertIn("'"+col+"',"+start+col,projections[cat])
        self.assertRegex(projections['pg_default_acl'],r'/\* seed \*/true FROM pg_catalog.pg_default_acl t$')
        self.assertNotIn(' WHERE ',projections['pg_default_acl'])
        self.assertRegex(projections['pg_authid'],r'/\* seed \*/true FROM pg_catalog.pg_authid t$')
        for pair in [('pg_default_acl','defaclrole'),('pg_default_acl','defaclnamespace')]:self.assertIn(pair,f.REFS)
        self.assertIn(('pg_default_acl','defaclacl'),f.ACLS)

    def test_every_allowed_field_has_an_explicit_supported_rule(self):
        self.assertEqual({tag:set(fields) for tag,fields in RULES.items()},{tag:set(fields) for tag,fields in FIELDS.items()})
        rules={rule for fields in RULES.values() for rule in fields.values()}
        self.assertTrue(all(rule in {'integer','bool','bool-enum','enum','float','text','char','node','nodes','ints','texts','bitmap','datum'} or rule.startswith(('ref:','vector:o:')) for rule in rules))
        for tag,fields in RULES.items():
            for field,rule in fields.items():
                if rule.startswith('vector:'):
                    with self.subTest(tag=tag,field=field):
                        for bad in ([22],['i',22],['o',True],['o','22'],['o',-1]):
                            with self.assertRaises(p.ProtocolError):nodes.validate_field(rule,bad)
                        nodes.validate_field(rule,['o',22])
                        if rule.endswith(':1'):
                            with self.assertRaises(p.ProtocolError):nodes.validate_field(rule,['o',0])

    def test_set_operation_camelcase_vectors_are_typed_and_typmods_literal(self):
        raw=fx.basic();fx.add(raw,'pg_collation',oid=80,collname='C',collnamespace=11,collowner=1,collencoding=-1)
        tree=nodes.parse('{SETOPERATIONSTMT :op 1 :all false :larg {RANGETBLREF :rtindex 1} :rarg {RANGETBLREF :rtindex 2} :colTypes (o 22) :colTypmods (i -1) :colCollations (o 80) :groupClauses <>}')
        first=nodes.normalize(tree,Identities(raw)); other=deepcopy(tree)
        other['colTypes']=['o',10022];other['colCollations']=['o',10080]
        self.assertEqual(first,nodes.normalize(other,Identities(fx.change_oids(raw,10000))))
        self.assertEqual(first['colTypes'],[['type','pg_catalog','int4']]);self.assertEqual(first['colTypmods'],[-1])
        for field,bad in [('colTypes',['o',0]),('colCollations',['o',999]),('colTypes',['i',22]),('colTypmods',['o',22])]:
            altered=deepcopy(tree);altered[field]=bad
            with self.subTest(field=field,bad=bad),self.assertRaises(p.ProtocolError):nodes.normalize(altered,Identities(raw))

    def test_const_null_shape_metadata_size_and_abi_fail_closed(self):
        base=nodes.parse(fx.int_default_tree(750)['raw']);ids=Identities(fx.basic())
        for field,value in [('constlen',8),('constbyval',False),('constisnull',True),('constvalue',[4,{'datum_bytes':[1]*4}]),('constvalue',[8,{'datum_bytes':[1]*8}]),('constvalue',[4,[1]*8]),('constvalue',[4,{'datum_bytes':[256]*8}])]:
            node=deepcopy(base);node[field]=value
            with self.subTest(field=field,value=value),self.assertRaises(p.ProtocolError):nodes.normalize(node,ids)
        null=deepcopy(base);null.update(constisnull=True,constvalue=None)
        self.assertIsNone(nodes.normalize(null,ids)['constvalue'])
        with self.assertRaises(p.ProtocolError):pg.datum(base,ids,abi={**pg.DATUM_ABI,'byteorder':'big'})
        for field,value in [('typlen',8),('typbyval',False),('typelem',20),('typrelid',100),('typbasetype',22),('typtype','d')]:
            raw=fx.basic();next(t for t in fx.select(raw,'pg_type') if t['oid']==22)[field]=value
            with self.subTest(field=field),self.assertRaises(p.ProtocolError):nodes.normalize(base,Identities(raw))

    def test_unsupported_const_types_cannot_hide_embedded_oids(self):
        for kind,name,element,base,rel in [('c','record_sample',0,0,100),('b','_regclass',22,0,0),('r','range_sample',0,0,0),('d','domain_sample',0,22,0),('b','custom_sample',0,0,0)]:
            raw=fx.basic();fx.add(raw,'pg_type',oid=85,typname=name,typnamespace=10,typowner=1,typlen=-1,typtype=kind,typinput=30,typoutput=30,typelem=element,typbasetype=base,typrelid=rel,typisdefined=True)
            node=nodes.parse(fx.int_default_tree(750)['raw']);node.update(consttype=85,constlen=-1,constbyval=False)
            for null in (False,True):
                node['constisnull']=null;node['constvalue']=None if null else [8,{'datum_bytes':[32,0,0,0,100,0,0,0]}]
                with self.subTest(kind=kind,null=null),self.assertRaises(p.ProtocolError):nodes.normalize(node,Identities(raw))

    def test_reg_enum_datum_resolution_and_varlena_header(self):
        raw=fx.basic();fx.add(raw,'pg_type',oid=85,typname='regclass',typnamespace=11,typowner=1,typlen=4,typbyval=True,typtype='b',typinput=30,typoutput=30,typisdefined=True)
        node=nodes.parse(fx.int_default_tree(100)['raw']);node['consttype']=85
        self.assertEqual(nodes.normalize(node,Identities(raw))['constvalue'],['relation','public','pilot_packages','r'])
        fx.add(raw,'pg_type',oid=86,typname='color',typnamespace=10,typowner=1,typlen=4,typbyval=True,typtype='e',typinput=30,typoutput=30,typisdefined=True)
        fx.add(raw,'pg_enum',oid=87,enumtypid=86,enumsortorder=1.0,enumlabel='red')
        node=nodes.parse(fx.int_default_tree(87)['raw']);node['consttype']=86
        self.assertEqual(nodes.normalize(node,Identities(raw))['constvalue'],['enum',['type','public','color'],'red'])
        node['consttype']=85
        with self.assertRaises(p.ProtocolError):nodes.normalize(node,Identities(raw))
        node=nodes.parse('{CONST :consttype 23 :consttypmod -1 :constcollid 0 :constlen -1 :constbyval false :constisnull false :location -1 :constvalue 5 [ 20 0 0 0 65 ]}')
        self.assertEqual(nodes.normalize(node,Identities(raw))['constvalue'],[5,[20,0,0,0,65]])
        node['constvalue'][1]['datum_bytes'][0]=21
        with self.assertRaises(p.ProtocolError):nodes.normalize(node,Identities(raw))

    def test_subquery_projection_uses_declaring_scope_and_correlated_parent(self):
        def var(no=1,att=2,level=0):return {'tag':'VAR','varno':no,'varattno':att,'vartype':20,'varlevelsup':level}
        def query(rtes,expr):return fx.complete_node({'tag':'QUERY','commandType':1,'rtable':rtes,'targetList':[{'tag':'TARGETENTRY','expr':expr,'resjunk':False}]})
        def relation(oid):return {'tag':'RANGETBLENTRY','rtekind':0,'relid':oid}
        def subquery(q):return {'tag':'RANGETBLENTRY','rtekind':1,'subquery':q}
        raw=fx.basic();fx.table(raw,101,'different',['other_id']);ids=Identities(raw)
        inner=query([relation(100)],var());outer=query([subquery(inner)],var(att=1))
        first=nodes.normalize(outer,ids)['targetList'][0]['expr']['varattno']
        self.assertEqual(first[2]['expr']['varattno'][-1],'release_id')
        nested=query([subquery(outer)],var(att=1))
        self.assertIn('release_id',str(nodes.normalize(nested,ids)))
        correlated=query([relation(101)],var(level=1))
        outer=query([relation(100),subquery(correlated)],var(no=2,att=1))
        result=nodes.normalize(outer,ids)['targetList'][0]['expr']['varattno']
        self.assertEqual(result[2]['expr']['varattno'][-1],'release_id')
        outer['rtable'][1]['subquery']['targetList'][0]['expr']=fx.complete_node(var(att=1))
        result=nodes.normalize(outer,ids)['targetList'][0]['expr']['varattno']
        self.assertEqual(result[2]['expr']['varattno'][-1],'other_id')



    def test_all_emitted_fields_required_before_any_typed_resolution(self):
        from witness_node_fields import REJECT_TAGS, emitted_fields
        ids=Identities(fx.basic());checked=0
        for tag in RULES:
            if tag in REJECT_TAGS:continue
            kinds=(0,1,2,3,5) if tag=='RANGETBLENTRY' else (None,)
            for kind in kinds:
                node=fx.complete_node({'tag':tag,**({'rtekind':kind} if kind is not None else {})})
                required=emitted_fields(tag,node)
                self.assertEqual(set(node)-{'tag'},required)
                for field in required:
                    broken=deepcopy(node);del broken[field];checked+=1
                    with self.subTest(tag=tag,kind=kind,field=field),self.assertRaises(p.ProtocolError) as caught:
                        nodes.normalize(broken,ids)
                    self.assertEqual(caught.exception.code,'SHAPE')
        self.assertGreater(checked,400)

    def test_complete_function_and_conditional_rte_shapes(self):
        complete={'tag':'FUNCEXPR','funcid':30,'funcresulttype':20,'funcretset':False,
                  'funcvariadic':False,'funcformat':0,'funccollid':0,'inputcollid':0,'args':None,'location':-1}
        ids=Identities(fx.basic());self.assertEqual(nodes.normalize(complete,ids)['funcresulttype'],['type','pg_catalog','uuid'])
        for partial in ({'tag':'FUNCEXPR','args':None},{'tag':'FUNCEXPR','funcid':30}):
            with self.assertRaises(p.ProtocolError) as caught:nodes.normalize(partial,ids)
            self.assertEqual(caught.exception.code,'SHAPE')
        relation=fx.complete_node({'tag':'RANGETBLENTRY','rtekind':0,'relid':100})
        self.assertEqual(nodes.normalize(relation,ids)['relid'],['relation','public','pilot_packages','r'])
        relation['subquery']=None
        with self.assertRaises(p.ProtocolError):nodes.normalize(relation,ids)
        for kind in (4,6,7,8,True):
            with self.subTest(kind=kind),self.assertRaises(p.ProtocolError):nodes.normalize({'tag':'RANGETBLENTRY','rtekind':kind},ids)

    def test_original_nested_relation_alias_is_validated_before_column_projection(self):
        ids=Identities(fx.basic())
        relation=fx.complete_node({'tag':'RANGETBLENTRY','rtekind':0,'relid':100,
          'eref':{'tag':'ALIAS','aliasname':'x','colnames':None}})
        nodes.normalize(relation,ids)
        del relation['eref']['colnames']
        with self.assertRaises(p.ProtocolError) as caught:nodes.normalize(relation,ids)
        self.assertEqual(caught.exception.code,'SHAPE')


if __name__=='__main__':unittest.main(verbosity=2)
