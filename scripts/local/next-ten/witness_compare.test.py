"""Pure cross-cluster, privacy, retained-layout and RI adversarial cases."""
from copy import deepcopy
from pathlib import Path
import unittest
import time
from unittest.mock import patch
import witness_protocol as p
import witness_compare as c
import witness_layout as layout
from witness_identity import Identities
import witness_test_fixtures as fx


def norm(raw):return c.normalize(fx.encoded(raw),binding=fx.BINDING,expected_server=fx.SERVER)


def dependency(raw, count=1, **changes):
    row=fx.add(raw,'pg_depend',classid=raw['catalog_fields']['pg_proc']['oid'],objid=30,objsubid=0,
        refclassid=raw['catalog_fields']['pg_namespace']['oid'],refobjid=10,refobjsubid=0,deptype='n')
    row.update(changes)
    raw['rows'].extend(deepcopy(raw['rows'][-1]) for _ in range(count-1))
    return row


class CompareTests(unittest.TestCase):
    def test_v2_group_lookup_does_not_construct_an_extra_expanded_alias(self):
        import witness_semantic_budget as budgets
        ledger=budgets.new_budget_v2('a'*64,'b'*64,time.monotonic()+180)
        args=ledger.list(ledger.list(('type','pg_catalog','uuid')) for _ in range(100))
        key=ledger.list(('function','public','owned_group_lookup',args))
        record=ledger.map({'catalog':'pg_proc','key':key,'fields':ledger.map({'prosrc':'body'})})
        group=c._ObjectGroups({'pg_depend':[]},budget=ledger);before=ledger.nodes
        group.add(record,{});self.assertEqual(ledger.nodes,before)
        self.assertEqual(next(iter(group.groups)),('pg_proc',c.encoded(key)))
        with self.assertRaises(p.ProtocolError):group.add(record,{})
        self.assertEqual(list(group.finish()),[record])

    def test_advertised_column_count_never_allocates_range(self):
        for count in (2**40,-1,32768,True,9):
            raw=fx.basic();fx.select(raw,'pg_class')[0]['relnatts']=count
            # Raw int scalar validation accepts the review's large integer.
            if type(count) is int:
                c.pg17.validate_raw(fx.encoded(raw),expected_server=fx.SERVER)
            with self.subTest(count=count),patch.object(c,'range',side_effect=AssertionError('advertised allocation'),create=True):
                for version in (1,2):
                    with self.assertRaises(p.ProtocolError):
                        if version==1:norm(raw)
                        else:c.normalize_v2(fx.encoded(raw),binding=fx.BINDING,expected_server=fx.SERVER,deadline=time.monotonic()+180)
        raw=fx.basic()
        with patch.object(c,'range',side_effect=AssertionError('advertised allocation'),create=True):
            self.assertEqual(norm(raw)['raw_layout'][next(iter(norm(raw)['raw_layout']))]['relnatts'],8)

    def test_shared_layout_count_guards_reject_without_advertised_allocation(self):
        import witness_fields as fields
        import witness_present_layout as present
        import witness_semantic_budget as budgets
        for count in (2**40,-1,32768,9):
            raw=fx.basic();fx.select(raw,'pg_class')[0]['relnatts']=count
            for module,call in ((layout,lambda:layout._table(raw,'pilot_packages')),
                                (present,lambda:present.project_layout(fx.encoded(raw),expected_server=fx.SERVER))):
                with self.subTest(count=count,module=module.__name__),patch.object(module,'range',side_effect=AssertionError('advertised allocation'),create=True):
                    with self.assertRaises(p.ProtocolError):call()
        budget=budgets.new_budget_v2('a'*64,'b'*64,time.monotonic()+180)
        budget.work=budgets.MAX_WORK
        with self.assertRaises(budgets.BudgetAbort):fields.validate_attribute_count(1,[{'attnum':1}],budget=budget)
        self.assertTrue(budget.poisoned)

    def test_layout_iterator_and_attribute_projection_modes_preserve_order(self):
        import witness_present_layout as present
        raw=fx.basic();fx.table(raw,101,'unmanaged',['value'])
        for relation in fx.select(raw,'pg_class'):
            for number,name in ((-6,'tableoid'),(-5,'cmax'),(-4,'xmax'),(-3,'cmin'),(-2,'xmin'),(-1,'ctid')):
                fx.attribute(raw,relation['oid'],number,name)
        attr=next(a for a in fx.select(raw,'pg_attribute') if a['attrelid']==101)
        attr['attacl']={'raw':['authenticated=r/postgres','scope_authorizer=w/postgres'],'entries':[{'grantor':1,'grantee':2,'privilege_type':'SELECT','is_grantable':False},
                                  {'grantor':1,'grantee':3,'privilege_type':'UPDATE','is_grantable':True}]}
        ids=Identities(raw);other=c.other_attribute(attr,ids);normalized=present._attr(attr,ids)
        attr['attacl']['entries'].reverse()
        self.assertNotEqual(other,c.other_attribute(attr,ids))
        self.assertEqual(normalized,present._attr(attr,ids))
        self.assertNotIn('attcacheoff',other);self.assertNotIn('attcacheoff',normalized)
        for module,wrapper,iterator in ((c,c.other_layout,c.other_layout_items),
                                         (present,present.project_layout,present.project_layout_items)):
            wire=fx.encoded(raw)
            self.assertEqual(p.canonical(wrapper(wire,expected_server=fx.SERVER)),
                             p.canonical(dict(iterator(wire,expected_server=fx.SERVER))))
        self.assertFalse(any('pilot_packages' in key for key in c.other_layout(fx.encoded(raw),expected_server=fx.SERVER)))
        self.assertTrue(any('pilot_packages' in key for key in present.project_layout(fx.encoded(raw),expected_server=fx.SERVER)))

    def test_validated_settings_retain_exact_values_and_only_credentials_hide_fingerprints(self):
        raw=fx.basic();values=[{'kind':'safe','key':key,'value':val} for key,val in (
            ('app.settings.jwt_exp','3600'),('log_statement','none'),('session_preload_libraries','supautils, safeupdate'))]
        fx.select(raw,'pg_proc')[0]['proconfig']=deepcopy(values)
        fx.add(raw,'pg_db_role_setting',setdatabase=0,setrole=1,setconfig=deepcopy(values))
        self.assertEqual(c.logical(norm(raw)),c.logical(norm(fx.change_oids(raw,10000))))
        for cat,field in (('pg_proc','proconfig'),('pg_db_role_setting','setconfig')):
            for index,new in ((0,'3601'),(1,'all'),(2,'safeupdate, supautils'),(2,'supautils,safeupdate'),(2,None)):
                changed=deepcopy(raw);items=fx.select(changed,cat)[0][field]
                if new is None:items.pop(index)
                else:items[index]['value']=new
                with self.subTest(cat=cat,index=index,new=new):
                    self.assertNotEqual(c.logical(norm(raw)),c.logical(norm(changed)))
                    self.assertNotEqual(c.semantic_fields(norm(raw)),c.semantic_fields(norm(changed)))
        changed=deepcopy(raw);fx.select(changed,'pg_db_role_setting')[0]['setrole']=2
        self.assertNotEqual(c.logical(norm(raw)),c.logical(norm(changed)))
        fx.select(raw,'pg_proc')[0]['proconfig'].append({'kind':'credential','key':'pgrst.jwt_secret','present':True,'fingerprint':'a'*64})
        changed=deepcopy(raw);fx.select(changed,'pg_proc')[0]['proconfig'][-1]['fingerprint']='b'*64
        self.assertNotEqual(fx.encoded(raw),fx.encoded(changed));self.assertEqual(c.logical(norm(raw)),c.logical(norm(changed)))

    def test_dependency_singleton_counts_reordering_and_cross_cluster_identity(self):
        raw=fx.basic();dependency(raw,3);actual=norm(raw)
        records=[x for x in actual['objects'] if x['catalog']=='pg_depend']
        self.assertEqual(sum(x['fields']['multiplicity'] for x in records),len(fx.select(raw,'pg_depend')))
        self.assertEqual(sum(x['fields']['multiplicity']==3 for x in records),1)
        self.assertTrue(all(x['fields']['multiplicity']==1 for x in records if x['fields']['multiplicity']!=3))
        self.assertTrue(all('multiplicity' not in x['fields'] for x in actual['objects'] if x['catalog']!='pg_depend'))
        other=fx.change_oids(raw,10000);self.assertEqual(c.logical(actual),c.logical(norm(other)))
        reordered=deepcopy(raw);reordered['rows'].reverse()
        self.assertEqual(c.logical(actual),c.logical(norm(reordered)))
        self.assertNotEqual(fx.encoded(raw),fx.encoded(reordered))
        self.assertNotEqual(actual['capture_sha256'],norm(reordered)['capture_sha256'])

    def test_dependency_count_changes_reach_logical_and_per_object_diff(self):
        for left,right in ((2,1),(1,2),(2,3)):
            a=fx.basic();dependency(a,left);b=fx.basic();dependency(b,right)
            with self.subTest(left=left,right=right):
                self.assertNotEqual(c.logical(norm(a)),c.logical(norm(b)))
                self.assertNotEqual(c.semantic_fields(norm(a)),c.semantic_fields(norm(b)))
                self.assertNotEqual(fx.encoded(a),fx.encoded(b))

    def test_dependency_key_contains_both_endpoints_subids_and_deptype(self):
        raw=fx.basic();rel=raw['catalog_fields']['pg_class']['oid']
        a=dependency(raw,classid=rel,objid=100,objsubid=1,refclassid=rel,refobjid=100,refobjsubid=2)
        b=dependency(raw,**{**a,'deptype':'a'})
        dependency(raw,**{**a,'objsubid':2});dependency(raw,**{**a,'refobjsubid':3})
        fx.table(raw,101,'other',['id']);dependency(raw,**{**a,'objid':101})
        dependency(raw,**{**a,'refobjid':101,'refobjsubid':1})
        ids=Identities(raw);keys=[ids.row_key('pg_depend',row) for row in fx.select(raw,'pg_depend')[-6:]]
        self.assertEqual(len({p.canonical(key) for key in keys}),6)
        self.assertEqual(keys[0],['depend',ids.address(rel,100,1),ids.address(rel,100,2),'n'])
        self.assertEqual(keys[1][-1],'a')
        objects=norm(raw)['objects'];selected=[x for x in objects if x['key'] in keys]
        self.assertEqual(len(selected),6);self.assertTrue(all(x['fields']['multiplicity']==1 for x in selected))

    def test_non_native_normalization_collision_fault_is_not_counted(self):
        # Inject the lossy identity outcome directly: native typed identities stay
        # unchanged. Distinct raw tuples may NEVER merge even if all fields match.
        rows={'pg_depend':[{'raw':1},{'raw':2}]};group=c._ObjectGroups(rows)
        record={'catalog':'pg_depend','key':['same'],'fields':{'addresses':['same']}}
        group.add(deepcopy(record),rows['pg_depend'][0])
        with self.assertRaises(p.ProtocolError) as caught:group.add(deepcopy(record),rows['pg_depend'][1])
        self.assertEqual(caught.exception.code,'IDENTITY')
        group=c._ObjectGroups({'pg_depend':[{'raw':1}]*2});group.add(deepcopy(record),{'raw':1})
        changed=deepcopy(record);changed['fields']['addresses']=['different']
        with self.assertRaises(p.ProtocolError):group.add(changed,{'raw':1})

    def test_non_native_computed_count_faults_and_conservation_fail_closed(self):
        for bad in (True,'2',2.0,1.5,0,-1,3,1):
            group=c._ObjectGroups({'pg_depend':[{'raw':1}]*2})
            record={'catalog':'pg_depend','key':['same'],'fields':{}}
            group.add(deepcopy(record),{'raw':1});group.add(deepcopy(record),{'raw':1})
            next(iter(group.groups.values()))[0]['fields']['multiplicity']=bad
            with self.subTest(bad=bad),self.assertRaises(p.ProtocolError):group.finish()
        for kind in ('missing','extra','raw-collision'):
            group=c._ObjectGroups({'pg_depend':[{'raw':1},{'raw':2}]})
            group.add({'catalog':'pg_depend','key':['one'],'fields':{}},{'raw':1})
            if kind!='missing':group.add({'catalog':'pg_depend','key':['two'],'fields':{}},{'raw':2} if kind=='extra' else {'raw':1})
            if kind=='extra':group.add({'catalog':'pg_depend','key':['three'],'fields':{}},{'raw':3})
            with self.subTest(kind=kind),self.assertRaises(p.ProtocolError):group.finish()
        for catalog,fields in (('pg_proc',{'multiplicity':1}),('pg_depend',{}),('pg_depend',{'multiplicity':True})):
            malformed={'objects':[{'catalog':catalog,'key':['x'],'fields':fields}],'ri_topology':{}}
            for consumer in (c.logical,c.semantic_fields):
                with self.subTest(catalog=catalog,consumer=consumer.__name__),self.assertRaises(p.ProtocolError):consumer(malformed)

    def test_complete_report_recomputes_dependency_count_drift(self):
        witness,evidence=fx.path();installed={};ie=deepcopy(evidence);ie['cluster']='installed'
        for stage,encoded in list(witness.items()):
            raw=p.decode(encoded,'RawCatalog');dependency(raw);witness[stage]=fx.encoded(raw)
            other=fx.change_oids(raw,10000);dependency_row=fx.select(other,'pg_depend')[-1]
            other['rows'].append({'catalog':'pg_depend','values':deepcopy(dependency_row)})
            installed[stage]=fx.encoded(other)
        def bind(ref,raws,base):
            stage=Path(ref['path']).stem
            return {'path':base+'/'+stage+'.json','sha256':p.digest(raws[stage])}
        for ev,raws,base in ((evidence,witness,'/private/witness'),(ie,installed,'/private/installed')):
            ev['captures']=[bind(ref,raws,base) for ref in ev['captures']]
            for event in ev['events']:
                if ev is ie:event['incarnation']=str(int(event['incarnation'])+10000)
                for field in ('before_capture','after_capture'):event[field]=bind(event[field],raws,base)
        reports=[layout.validate_layout(raws,ev,expected_path=cluster,binding=fx.BINDING,expected_server=fx.SERVER)
            for raws,ev,cluster in ((witness,evidence,'witness'),(installed,ie,'installed'))]
        import witness_pg17 as pg
        root=Path(__file__).resolve().parents[3]
        sources={name:p.digest((root/name).read_bytes()) for name in set((*c.SOURCE_FILES,*pg.SOURCE_FILES,*layout.SOURCE_FILES,*p.SOURCE_FILES))}
        args={'binding':fx.BINDING,'expected_server':fx.SERVER,
            'installed_layout':{'raw_captures':installed,'evidence':ie},'witness_layout':evidence,
            'validator_sources':sources,'inputs':[*evidence['captures'],*ie['captures']],
            'layout_reports':[{'path':'/private/report/'+str(i)+'.json','sha256':p.digest(p.canonical(r))} for i,r in enumerate(reports)]}
        result=c.compare(installed['W168_U2'],installed['W168_U2'],witness,**args)
        self.assertEqual(result['status'],'FAIL')
        checks={x['id']:x for x in result['checks']}
        self.assertTrue(checks['installed_raw_preservation']['equal'])
        self.assertFalse(checks['installed_witness_semantics']['equal'])
        count_object=next(x for x in norm(p.decode(installed['W168_U2'],'RawCatalog'))['objects']
            if x['catalog']=='pg_depend' and x['fields']['multiplicity']==2)
        key=c.encoded(['pg_depend',count_object['key']]);index=result['identity_coverage']['object_keys'].index(key)
        self.assertFalse(checks['semantic_fields_'+str(index)]['equal'])
        # A retained PASS cannot alter replay: raw counts are recomputed again.
        result['status']='PASS'
        self.assertEqual(c.compare(installed['W168_U2'],installed['W168_U2'],witness,**args)['status'],'FAIL')

    def test_different_oids_equal_qualified_security_semantics(self):
        before=fx.basic();after=fx.change_oids(before,10000)
        self.assertEqual(c.logical(norm(before)),c.logical(norm(after)))
        self.assertNotEqual(norm(before)['reference_map'],norm(after)['reference_map'])
        self.assertIs(c.p,p)

    def test_private_body_literal_acl_and_rls_changes_are_visible(self):
        raw=fx.basic();fn=fx.function(raw,90,'scope_visible',12)
        fn['prosecdef']=True
        fn['proacl']={'raw':['authenticated=X/postgres'],'entries':[{'grantor':1,'grantee':2,'privilege_type':'EXECUTE','is_grantable':False}]}
        fx.int_default(raw)
        for kind in ('body','acl','rls','owner','default'):
            other=deepcopy(raw)
            if kind=='body':next(x for x in fx.select(other,'pg_proc') if x['oid']==90)['prosrc']=fn['prosrc'].replace('164','165')
            elif kind=='acl':next(x for x in fx.select(other,'pg_proc') if x['oid']==90)['proacl']['entries'][0]['is_grantable']=True
            elif kind=='rls':fx.select(other,'pg_class')[0]['relforcerowsecurity']=True
            elif kind=='owner':next(x for x in fx.select(other,'pg_proc') if x['oid']==90)['proowner']=4
            else:next(d for d in fx.select(other,'pg_attrdef') if d['adrelid']==190)['adbin']=fx.int_default_tree(375)
            self.assertNotEqual(fx.encoded(raw),fx.encoded(other))
            with self.subTest(kind=kind):self.assertNotEqual(c.logical(norm(raw)),c.logical(norm(other)))

    def test_membership_grantor_admin_inherit_set(self):
        raw=fx.basic();fx.add(raw,'pg_auth_members',oid=80,roleid=3,member=2,grantor=1,admin_option=False,inherit_option=True,set_option=True)
        for key,value in [('grantor',4),('admin_option',True),('inherit_option',False),('set_option',False)]:
            other=deepcopy(raw);fx.select(other,'pg_auth_members')[0][key]=value
            with self.subTest(key=key):self.assertNotEqual(c.logical(norm(raw)),c.logical(norm(other)))

    def test_same_qualified_key_collisions_reject(self):
        raw=fx.basic();fx.function(raw,90,'catalog_io',11)
        with self.assertRaises(p.ProtocolError):norm(raw)

    def test_user_trigger_names_and_behavior_exact(self):
        raw=fx.basic();fx.add(raw,'pg_trigger',oid=400,tgrelid=100,tgname='user_123',tgfoid=30,tgtype=7,tgenabled='A',tgattr=[],tgargs='\\x')
        other=deepcopy(raw);fx.select(other,'pg_trigger')[0]['tgname']='user_456'
        self.assertNotEqual(c.logical(norm(raw)),c.logical(norm(other)))

    def test_ri_different_raw_names_and_oids_equal(self):
        before=fx.with_fk();after=fx.change_oids(before,10000)
        for r in fx.select(after,'pg_trigger'):
            side='c' if 'Trigger_c_' in r['tgname'] else 'a';r['tgname']=f"RI_ConstraintTrigger_{side}_{r['oid']}"
        self.assertEqual(c.logical(norm(before)),c.logical(norm(after)))

    def test_ri_missing_extra_wrong_name_disabled_function_action_parent(self):
        for kind in ('missing','extra','name','disabled','function','action','parent'):
            raw=fx.with_fk();triggers=fx.select(raw,'pg_trigger')
            if kind=='missing':raw['rows']=[x for x in raw['rows'] if not(x['catalog']=='pg_trigger' and x['values']['oid']==400)]
            elif kind=='extra':x=deepcopy(triggers[0]);x['oid']=900;x['tgname']='RI_ConstraintTrigger_c_900';raw['rows'].append({'catalog':'pg_trigger','values':x})
            elif kind=='name':triggers[0]['tgname']='RI_ConstraintTrigger_c_999'
            elif kind=='disabled':triggers[0]['tgenabled']='D'
            elif kind=='function':triggers[0]['tgfoid']=30
            elif kind=='action':fx.select(raw,'pg_constraint')[0]['confupdtype']='r'
            else:triggers[0]['tgparentid']=401
            with self.subTest(kind=kind),self.assertRaises(p.ProtocolError):norm(raw)

    def test_exact_complete_layout_source_path(self):
        captures,evidence=fx.path()
        result=layout.validate_layout(captures,evidence,expected_path='witness',binding=fx.BINDING,expected_server=fx.SERVER)
        self.assertEqual(result['events_validated'],15);self.assertIs(result['execution_admission'],False)

    def test_layout_missing_extra_wrong_incarnation_and_source(self):
        captures,evidence=fx.path()
        for kind in ('missing','extra','incarnation','source','slot','order'):
            other=deepcopy(evidence)
            if kind=='missing':other['events'].pop()
            elif kind=='extra':other['events'].append(deepcopy(other['events'][0]))
            elif kind=='incarnation':other['events'][0]['incarnation']='999'
            elif kind=='source':other['source_files'][next(iter(other['source_files']))]='a'*64
            elif kind=='slot':other['events'][0]['columns'][0]['attnum']=2
            else:other['events'][1]['columns'].reverse()
            with self.subTest(kind=kind),self.assertRaises(p.ProtocolError):layout.validate_layout(captures,other,expected_path='witness',binding=fx.BINDING,expected_server=fx.SERVER)

    def test_unexplained_installed_slots_never_inferred_from_final(self):
        captures,evidence=fx.path();last=next(reversed(captures));other=deepcopy(evidence);other['cluster']='installed'
        other['captures']=[other['captures'][-1]];other['events']=[]
        with self.assertRaises(p.ProtocolError):layout.validate_layout({last:captures[last]},other,expected_path='installed',binding=fx.BINDING,expected_server=fx.SERVER)

    def test_dropped_slot_not_logical_ignore_without_ledger(self):
        captures,evidence=fx.path();stage='W123_D12';raw=p.decode(captures[stage],'RawCatalog')
        attr=next(x for x in fx.select(raw,'pg_attribute') if x['attrelid']==100 and x['attnum']==9)
        attr['attalign']='d';changed=fx.encoded(raw);captures[stage]=changed
        other=deepcopy(evidence)
        for ref in other['captures']:
            if ref['path'].endswith('/'+stage+'.json'):ref['sha256']=p.digest(changed)
        for event in other['events']:
            for k in ('before_capture','after_capture'):
                if event[k]['path'].endswith('/'+stage+'.json'):event[k]['sha256']=p.digest(changed)
        with self.assertRaises(p.ProtocolError):layout.validate_layout(captures,other,expected_path='witness',binding=fx.BINDING,expected_server=fx.SERVER)

    def test_complete_comparison_executes_actual_shared_modules(self):
        witness,evidence=fx.path();installed={};ie=deepcopy(evidence);ie['cluster']='installed'
        refs={}
        for stage,raw in witness.items():
            installed[stage]=fx.encoded(fx.change_oids(p.decode(raw,'RawCatalog'),10000))
            refs[evidence['captures'][list(witness).index(stage)]['path']]={'path':'/private/installed/'+stage+'.json','sha256':p.digest(installed[stage])}
        ie['captures']=[refs[x['path']] for x in evidence['captures']]
        for event in ie['events']:
            event['incarnation']=str(int(event['incarnation'])+10000)
            for field in ('before_capture','after_capture'):event[field]=refs[event[field]['path']]
        report_w=layout.validate_layout(witness,evidence,expected_path='witness',binding=fx.BINDING,expected_server=fx.SERVER)
        report_i=layout.validate_layout(installed,ie,expected_path='installed',binding=fx.BINDING,expected_server=fx.SERVER)
        import witness_pg17 as pg
        sources=set((*c.SOURCE_FILES,*pg.SOURCE_FILES,*layout.SOURCE_FILES,*p.SOURCE_FILES))
        root=Path(__file__).resolve().parents[3]
        sources={name:p.digest((root/name).read_bytes()) for name in sources}
        inputs=[*evidence['captures'],*ie['captures']]
        layouts=[{'path':'/private/reports/'+str(i)+'.json','sha256':p.digest(p.canonical(v))} for i,v in enumerate((report_w,report_i))]
        args={'binding':fx.BINDING,'expected_server':fx.SERVER,'installed_layout':{'raw_captures':installed,'evidence':ie},
              'witness_layout':evidence,'validator_sources':sources,'inputs':inputs,'layout_reports':layouts}
        actual=c.compare(installed['W168_U2'],installed['W168_U2'],witness,**args)
        self.assertEqual(actual['status'],'PASS');self.assertGreater(len(actual['checks']),40)
        p.validate_record('ComparisonReport',actual)
        installation_checks=[x for x in actual['checks'] if x['id'].startswith('installation_')]
        self.assertEqual(len(installation_checks),16);self.assertTrue(all(x['equal'] for x in installation_checks))
        changed_witness=deepcopy(witness);changed_evidence=deepcopy(evidence)
        changed_stage=p.decode(witness['W163'],'RawCatalog');changed_stage['installation'][0]['is_grantable']=True
        changed_witness['W163']=fx.encoded(changed_stage);new_hash=p.digest(changed_witness['W163'])
        def rebound(ref):return {**ref,'sha256':new_hash} if ref['path'].endswith('/W163.json') and '/pure-fixtures/' in ref['path'] else ref
        changed_evidence['captures']=[rebound(x) for x in changed_evidence['captures']]
        for event in changed_evidence['events']:
            for field in ('before_capture','after_capture'):event[field]=rebound(event[field])
        changed_report=layout.validate_layout(changed_witness,changed_evidence,expected_path='witness',binding=fx.BINDING,expected_server=fx.SERVER)
        attack=c.compare(installed['W168_U2'],installed['W168_U2'],changed_witness,**{**args,
            'witness_layout':changed_evidence,'inputs':[rebound(x) for x in inputs],
            'layout_reports':[{**layouts[0],'sha256':p.digest(p.canonical(changed_report))},layouts[1]]})
        self.assertEqual(attack['status'],'FAIL')
        self.assertFalse(next(x for x in attack['checks'] if x['id']=='installation_rows_W163')['equal'])
        changed=p.decode(installed['W168_U2'],'RawCatalog');fx.select(changed,'pg_class')[0]['relpages']=1
        changed=fx.encoded(changed)
        drift=c.compare(installed['W168_U2'],changed,witness,**{**args,'inputs':[*inputs,{'path':'/private/installed/I1-changed.json','sha256':p.digest(changed)}]})
        self.assertEqual(drift['status'],'FAIL')
        self.assertFalse(next(x for x in drift['checks'] if x['id']=='installed_raw_preservation')['equal'])
        with self.assertRaises(p.ProtocolError):c.compare(installed['W168_U2'],installed['W168_U2'],witness,**{**args,'inputs':[]})

    def test_unmanaged_extra_tombstone_cannot_disappear(self):
        raw=fx.basic();fx.table(raw,190,'another_table',['id']);other=deepcopy(raw)
        cl=next(x for x in fx.select(other,'pg_class') if x['oid']==190);cl['relnatts']=2
        a=fx.attribute(other,190,2,'lost');a.update(layout._dropped(a))
        self.assertNotEqual(c.other_layout(fx.encoded(raw),expected_server=fx.SERVER),c.other_layout(fx.encoded(other),expected_server=fx.SERVER))

    def test_lazy_catalog_hints_do_not_hide_actual_trigger_changes(self):
        raw=fx.basic();other=deepcopy(raw);fx.select(other,'pg_class')[0]['relhastriggers']=True
        self.assertEqual(c.logical(norm(raw)),c.logical(norm(other)))
        fx.add(other,'pg_trigger',oid=400,tgrelid=100,tgname='new_trigger',tgfoid=30,tgtype=7,tgenabled='A',tgattr=[],tgargs='\\x')
        self.assertNotEqual(c.logical(norm(raw)),c.logical(norm(other)))


    def test_real_default_change_and_coherent_removal(self):
        raw=fx.basic();fx.int_default(raw)
        changed=deepcopy(raw);next(d for d in fx.select(changed,'pg_attrdef') if d['adrelid']==190)['adbin']=fx.int_default_tree(375)
        self.assertTrue(next(x for x in fx.select(changed,'pg_attribute') if x['attrelid']==190)['atthasdef'])
        removed=deepcopy(raw);removed['rows']=[x for x in removed['rows'] if not(x['catalog']=='pg_attrdef' and x['values']['adrelid']==190 or x['catalog']=='pg_depend' and x['values']['classid']==removed['catalog_fields']['pg_attrdef']['oid'] and x['values']['objid']==191)]
        next(x for x in fx.select(removed,'pg_attribute') if x['attrelid']==190)['atthasdef']=False
        for other in (changed,removed):
            self.assertNotEqual(fx.encoded(raw),fx.encoded(other))
            self.assertNotEqual(c.logical(norm(raw)),c.logical(norm(other)))

    def test_default_acl_global_owner_schema_grantee_and_grantor_semantics(self):
        raw=fx.basic();acl={'raw':['authenticated=r/postgres'],'entries':[{'grantor':1,'grantee':2,'privilege_type':'SELECT','is_grantable':False}]}
        fx.add(raw,'pg_default_acl',oid=89,defaclrole=4,defaclnamespace=0,defaclobjtype='r',defaclacl=acl)
        self.assertEqual(c.logical(norm(raw)),c.logical(norm(fx.change_oids(raw,10000))))
        obj=next(x for x in norm(raw)['objects'] if x['catalog']=='pg_default_acl')
        self.assertEqual(obj['key'],['default_acl',['role','another_grantor'],['none','pg_namespace'],'r'])
        for kind in ('owner','schema','grantee','grantor','privilege','grantable','missing'):
            other=deepcopy(raw);row=fx.select(other,'pg_default_acl')[0]
            if kind=='owner':row['defaclrole']=1
            elif kind=='schema':row['defaclnamespace']=10
            elif kind=='grantee':row['defaclacl']['entries'][0]['grantee']=0
            elif kind=='grantor':row['defaclacl']['entries'][0]['grantor']=4
            elif kind=='privilege':row['defaclacl']['entries'][0]['privilege_type']='INSERT'
            elif kind=='grantable':row['defaclacl']['entries'][0]['is_grantable']=True
            else:other['rows']=[x for x in other['rows'] if x['catalog']!='pg_default_acl']
            self.assertNotEqual(fx.encoded(raw),fx.encoded(other))
            with self.subTest(kind=kind):self.assertNotEqual(c.logical(norm(raw)),c.logical(norm(other)))

    def test_installation_row_semantics_not_only_table_presence(self):
        captures,_=fx.path();raw=p.decode(captures['W168_U2'],'RawCatalog')
        self.assertEqual(c.logical(norm(raw)),c.logical(norm(fx.change_oids(raw,10000))))
        for kind in ('grantable','missing','role','orphan'):
            other=deepcopy(raw)
            if kind=='grantable':other['installation'][0]['is_grantable']=True
            elif kind=='missing':other['installation']=[]
            elif kind=='role':other['installation'][0]['role_name']='authenticated'
            else:other['rows']=[x for x in other['rows'] if not(x['catalog']=='pg_class' and x['values']['relname']=='pre_0152_public_create_acl' or x['catalog']=='pg_attribute' and x['values']['attrelid']==211)]
            self.assertNotEqual(fx.encoded(raw),fx.encoded(other))
            if kind=='orphan':
                with self.assertRaises(p.ProtocolError):norm(other)
            else:
                with self.subTest(kind=kind):self.assertNotEqual(c.logical(norm(raw)),c.logical(norm(other)))



    def test_each_capture_requires_source_defaults_and_exact_auto_dependencies(self):
        for kind in ('true','missing','dependency','subobject','target','undeleted','uuid','bottle','numeric'):
            captures,evidence=fx.path();stage='W_U1_0167'
            if kind=='undeleted':stage='W_D1_0167'
            raw=p.decode(captures[stage],'RawCatalog')
            defaults=fx.select(raw,'pg_attrdef')
            flag=next((d for d in defaults if d['adrelid']==200 and d['adnum']==21),None)
            if kind=='true':flag['adbin']['raw']=flag['adbin']['raw'].replace('[ 0 0 0 0 0 0 0 0 ]','[ 1 0 0 0 0 0 0 0 ]');flag['adbin']['sql']='true'
            elif kind=='missing':raw['rows']=[r for r in raw['rows'] if not(r['catalog']=='pg_attrdef' and r['values']['oid']==flag['oid'])]
            elif kind in ('dependency','subobject','target'):
                dep=next(d for d in fx.select(raw,'pg_depend') if d['classid']==raw['catalog_fields']['pg_attrdef']['oid'] and d['objid']==flag['oid'])
                field,value={'dependency':('deptype','n'),'subobject':('objsubid',1),'target':('refobjsubid',20)}[kind];dep[field]=value
            elif kind=='undeleted':
                original=p.decode(captures['W_U1_0167'],'RawCatalog')
                definition=next(d for d in fx.select(original,'pg_attrdef') if d['adrelid']==200 and d['adnum']==21)
                raw['rows'].append({'catalog':'pg_attrdef','values':deepcopy(definition)})
            elif kind=='uuid':
                d=next(d for d in defaults if d['adrelid']==100 and d['adnum']==1)
                d['adbin']['raw']=d['adbin']['raw'].replace(':funcid 31',':funcid 32').replace(':funcresulttype 20',':funcresulttype 25');d['adbin']['sql']='now()'
            elif kind=='bottle':
                d=next(d for d in defaults if d['adrelid']==100 and d['adnum']==6)
                d['adbin']['raw']=d['adbin']['raw'].replace('98 111 116 116 108 101','98 111 116 116 108 120')
            else:
                a=next(a for a in fx.select(raw,'pg_attribute') if a['attrelid']==100 and a['attnum']==7);a['atthasdef']=True
                fx.add(raw,'pg_attrdef',oid=9999,adrelid=100,adnum=7,adbin=fx.int_default_tree(750))
            self.assertNotEqual(captures[stage],fx.encoded(raw));captures[stage]=fx.encoded(raw)
            def replace(ref):return {**ref,'sha256':p.digest(captures[stage])} if ref['path'].endswith('/'+stage+'.json') else ref
            evidence['captures']=[replace(ref) for ref in evidence['captures']]
            for event in evidence['events']:
                for key in ('before_capture','after_capture'):event[key]=replace(event[key])
            with self.subTest(kind=kind),self.assertRaises(p.ProtocolError):layout.validate_layout(captures,evidence,expected_path='witness',binding=fx.BINDING,expected_server=fx.SERVER)


if __name__=='__main__':unittest.main(verbosity=2)
