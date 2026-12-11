"""Complete historical events and distinct ACL/layout projection modes."""
from copy import deepcopy
from pathlib import Path
import importlib.util
import unittest
import witness_protocol as p
import witness_layout_v2 as v
import witness_test_fixtures as fx

spec=importlib.util.spec_from_file_location('layout_v2_fixture',Path(__file__).with_name('witness_present_layout_v2.test.py'))
fixtures=importlib.util.module_from_spec(spec);spec.loader.exec_module(fixtures)


class HistoricalV2(unittest.TestCase):
    @classmethod
    def setUpClass(cls):cls.parts=fixtures.public.packet()
    def test_complete15_events58_captures_v1_outcome(self):
        source,le,*_=fixtures.fixture(self.parts);result=v.validate_layout_v2(source,le)
        old=fixtures.public.old.validate_layout(self.parts[0],self.parts[1],expected_path='witness',binding=fx.BINDING,expected_server=fx.SERVER)
        for key in ('status','events_validated','capture_hashes','execution_admission','source_files'):
            self.assertEqual(result[key],old[key])
        self.assertEqual(len(v.standard_order()),58)
    def test_v1_missing_package_short_circuits_bad_grants_projection(self):
        parts=deepcopy(self.parts)
        def mutate(raw):
            row=next(row for row in fx.select(raw,'pg_class') if row['relname']=='pilot_packages')
            row['relname']='synthetic_missing_pilot'
            fx.table(raw,9000000,'scope_grants',[])
            next(row for row in fx.select(raw,'pg_class') if row['oid']==9000000)['relnatts']=1
        raw=p.decode(parts[0]['W123'],'RawCatalog');mutate(raw)
        oldref=parts[1]['captures'][0];parts[0]['W123']=fx.encoded(raw)
        newref={**oldref,'sha256':p.digest(parts[0]['W123'])};parts[1]['captures'][0]=newref
        for event in parts[1]['events']:
            for key in ('before_capture','after_capture'):
                if event[key]==oldref:event[key]=newref
        with self.assertRaises(p.ProtocolError) as raised:
            fixtures.public.old.validate_layout(parts[0],parts[1],expected_path='witness',binding=fx.BINDING,expected_server=fx.SERVER)
        self.assertEqual(raised.exception.code,'SOURCE')
    def test_stage_selection_uses_engine_bound_phases_without_runtime_import(self):
        import witness_proof_phases as phases
        import ast
        self.assertEqual(v.standard_order(),phases.standard_stages())
        tree=ast.parse(Path(v.__file__).read_text())
        self.assertFalse(any(isinstance(node,ast.ImportFrom) and node.module in ('witness_runtime','witness_bootstrap') for node in ast.walk(tree)))

    def test_missing_duplicate_or_swapped_event_and_capture_refuse(self):
        for change in (lambda x:x['events'].pop(),lambda x:x['events'].append(deepcopy(x['events'][0])),
                       lambda x:x['captures'].reverse(),lambda x:x['events'][0]['columns'][0].update(attnum=2)):
            source,le,*_=fixtures.fixture(self.parts);change(le)
            with self.assertRaises(p.ProtocolError):v.validate_layout_v2(source,le)
    def test_small_managed_projection_is_exact_and_unmodifiable(self):
        source,*_=fixtures.fixture(self.parts);facts=source.view('W_P5_U_0168')['facts']['managed']
        with self.assertRaises(TypeError):facts['scope_grants']['relnatts']=22
        decoded=v.managed(source,'W_P5_U_0168');decoded['scope_grants']['attributes'][20]['attlen']=999
        self.assertNotEqual(decoded,v.managed(source,'W_P5_U_0168'))
    def test_unmanaged_acl_order_distinct_from_present_sorted_acl(self):
        spec=importlib.util.spec_from_file_location('layout_minimal_fixture',Path(__file__).with_name('witness_catalog_views.test.py'))
        basic=importlib.util.module_from_spec(spec);spec.loader.exec_module(basic)
        make,files,sources,captures=basic.fixture();raw=fx.basic();fx.table(raw,5000,'unmanaged_acl',['value'])
        fixtures.public.sysattrs(raw)
        attr=next(a for a in fx.select(raw,'pg_attribute') if a['attrelid']==5000 and a['attnum']==1)
        attr['attacl']={'raw':['authenticated=r/postgres','scope_authorizer=w/postgres'],
           'entries':[{'grantor':1,'grantee':2,'privilege_type':'SELECT','is_grantable':False},
                      {'grantor':1,'grantee':3,'privilege_type':'UPDATE','is_grantable':True}]}
        for stage in ('I0','I1'):
            if stage=='I1':attr['attacl']['entries'].reverse()
            pair=captures[stage];body=fx.encoded(raw);ref=pair['record']['raw_catalog']
            files[ref['path']]=body;ref['sha256']=p.digest(body)
            record=p.canonical(pair['record']);files[pair['reference']['path']]=record
            pair['reference']['sha256']=p.digest(record)
        source=make()
        self.assertNotEqual(v.layout_fingerprint(source,'I0',mode='unmanaged'),v.layout_fingerprint(source,'I1',mode='unmanaged'))
        self.assertEqual(v.layout_fingerprint(source,'I0',mode='present'),v.layout_fingerprint(source,'I1',mode='present'))


if __name__=='__main__':unittest.main()
