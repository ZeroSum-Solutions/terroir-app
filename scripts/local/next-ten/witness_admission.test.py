"""Strict routing tests only; a missing real v2 replay never becomes PASS."""
from copy import deepcopy
from pathlib import Path
import unittest
from types import SimpleNamespace
from unittest.mock import Mock
import importlib.util
from unittest.mock import patch
import witness_admission as a
import witness_proof
import witness_protocol as p

SOURCE={'revision':'a'*40,'tree_sha256':'b'*64,'committed':True,'revision_role':'exact-committed-source'}
IDS={'containers':{'db':'d'*64},'network':'owned','volumes':{}}


def fixture():
    migrations=[dict(path=name,sha256='f'*64) for name in (*a.commands.f.FOUNDATION_PATHS,*a.commands.UP_PATHS)]
    raw=p.canonical(dict(version=2,kind='next-ten-witness-schema-conformance-v2',epoch='prefixture'))
    value=dict(version=2,kind=a.KIND,route=a.ROUTE,epoch='prefixture',project=a.PROJECT,source=SOURCE,
        identities=IDS,migrations=migrations,schema_sha256='c'*64,
        witness=dict(path=str(a.commands.f.ROOT/'.tmp/w-0123456789abcdef/conformance.json'),sha256=p.digest(raw)))
    return value,raw


class Admission(unittest.TestCase):
    def bind(self,value,purpose='types'):
        return a.binding(value,source=SOURCE,identities=IDS,migrations=fixture()[0]['migrations'],purpose=purpose)
    def test_strict_source_binding_and_defensive_copy(self):
        value,_=fixture();out=self.bind(value);out['source']['revision']='d'*40
        self.assertEqual(value['source'],SOURCE);self.assertEqual(len(value['migrations']),140)
    def test_auth_never_uses_prefixture_but_transition_purposes_are_explicit(self):
        value,_=fixture()
        for purpose in ('types','completion','bootstrap','fixture'):self.bind(value,purpose)
        with self.assertRaises(ValueError):self.bind(value,'auth')
        value['epoch']='ready';self.bind(value,'auth')
        with self.assertRaises(ValueError):self.bind(value,'completion')
        for purpose in ('AUTH','fallback',True,None):
            with self.assertRaises(ValueError):self.bind(value,purpose)
    def test_no_legacy_fallback_unknown_tags_bools_or_source_target_drift(self):
        for key,new in (('version',True),('version',1),('kind','legacy'),('epoch','other'),('route','legacy'),
            ('project','foreign'),('source',{**SOURCE,'revision':'f'*40}),('identities',{}),('extra',True)):
            value,_=fixture();value[key]=new
            with self.subTest(key=key),self.assertRaises(ValueError):self.bind(value)
    def test_duplicate_paths_omission_reorder_or_wrong_hash_reject(self):
        value,_=fixture()
        for rows in (value['migrations'][:-1],value['migrations'][::-1],
            [value['migrations'][0],*value['migrations'][:-1]],
            [dict(value['migrations'][0],sha256='z'*64),*value['migrations'][1:]]):
            with self.subTest(length=len(rows)),self.assertRaises(ValueError):a.binding(
                dict(value,migrations=rows),source=SOURCE,identities=IDS,migrations=rows,purpose='types')
    def test_duplicate_nonfinite_and_nonobject_wire_inputs_reject(self):
        for raw in (b'{"x":1,"x":2}',b'{"x":NaN}',b'{"x":Infinity}',b'\xff',b'',b' '*1024*1024+b'x'):
            with self.subTest(raw=raw[:20]),self.assertRaises(ValueError):a.decode(raw)
    def test_foreign_private_oldgoal_and_double_slash_refs_reject_before_reader(self):
        value,_=fixture()
        for path in ('/private/tmp/status.json',str(a.commands.f.ROOT/'.tmp/ownership.json'),
            str(a.commands.f.ROOT/'.tmp/w-0123456789abcdef/other.json'),
            '//'+str(a.commands.f.ROOT).lstrip('/')+'/.tmp/w-0123456789abcdef/conformance.json'):
            with self.subTest(path=path),self.assertRaises(ValueError):a.witness_root(dict(value['witness'],path=path))
    def test_missing_real_v2_replay_refuses_without_reading_or_v1_fallback(self):
        value,_=fixture()
        with patch.object(witness_proof,'replay_v2',None,create=True),patch.object(witness_proof,'replay') as old:
            with self.assertRaisesRegex(ValueError,'UNSUPPORTED'):a.replay(value,expected_source=SOURCE,
                expected_installed={},expected_legacy={},source_reader=lambda _:self.fail('no source read'),reader=lambda _:self.fail('no artifact read'))
            old.assert_not_called()
    def test_real_dispatch_passes_required_trusted_epoch_and_all_context_exactly(self):
        value,raw=fixture();installed={'trusted':'live-root'};legacy={'trusted':'sealed'}
        with patch.object(witness_proof,'replay_v2',return_value={'verified':'synthetic-unit-result'},create=True) as actual:
            result=a.replay(value,expected_source=SOURCE,expected_installed=installed,expected_legacy=legacy,
                source_reader=lambda _:b'source',reader=lambda _:raw)
        self.assertEqual(result,{'verified':'synthetic-unit-result'})
        self.assertEqual(actual.call_args.kwargs['expected_epoch'],'prefixture')
        self.assertIs(actual.call_args.kwargs['expected_installed'],installed)
        self.assertIs(actual.call_args.kwargs['expected_legacy'],legacy)
    def test_v1_record_and_hash_or_epoch_drift_never_enter_real_v2_parser(self):
        for record in (dict(version=1,kind='next-ten-witness-schema-conformance',epoch='prefixture'),
            dict(version=2,kind='next-ten-witness-schema-conformance-v2',epoch='ready')):
            value,_=fixture();raw=p.canonical(record);value['witness']['sha256']=p.digest(raw)
            with patch.object(witness_proof,'replay_v2',create=True) as actual,self.assertRaises(ValueError):a.replay(
                value,expected_source=SOURCE,expected_installed={},expected_legacy={},source_reader=lambda _:b'',reader=lambda _:raw)
            actual.assert_not_called()


class ConsumerChecks(unittest.TestCase):
    def test_migration_bytes_require_fixed_all140_paths_before_reader(self):
        value,_=fixture();raw=b'public synthetic migration Source'
        for row in value['migrations']:row['sha256']=p.digest(raw)
        reads=[];a.migration_bytes(value,lambda name:reads.append(name) or raw)
        self.assertEqual(reads,[row['path'] for row in value['migrations']])
        for mode in ('missing','foreign','changed'):
            bad=deepcopy(value);reader=Mock(return_value=raw)
            if mode=='missing':bad['migrations'].pop()
            elif mode=='foreign':bad['migrations'][0]['path']='.tmp/status.json'
            else:reader.return_value=b'changed Source'
            with self.subTest(mode=mode),self.assertRaises(p.ProtocolError):a.migration_bytes(bad,reader)
            if mode!='changed':reader.assert_not_called()
    def test_registry_boundary_requires_real_module_and_exact_minted_cap_class(self):
        value,_=fixture();reader=Mock();source_reader=Mock()
        for module in (SimpleNamespace(),SimpleNamespace(load_registered=Mock(),RegisteredWitness=None)):
            with patch.object(a.importlib,'import_module',return_value=module),self.assertRaisesRegex(p.ProtocolError,'UNSUPPORTED'):
                a.registered(value,source=SOURCE,identities=IDS,source_reader=source_reader,reader=reader)
        class NotAnAuthority:pass
        module=SimpleNamespace(RegisteredWitness=NotAnAuthority,load_registered=Mock(return_value={}))
        with patch.object(a.importlib,'import_module',return_value=module),self.assertRaisesRegex(p.ProtocolError,'BINDING'):
            a.registered(value,source=SOURCE,identities=IDS,source_reader=source_reader,reader=reader)
        reader.assert_not_called();source_reader.assert_not_called()
    def test_foreign_witness_path_refuses_before_root_store_lookup(self):
        value,_=fixture();value['witness']['path']='/private/tmp/status.json'
        with patch.object(a.importlib,'import_module') as imports,self.assertRaises(p.ProtocolError):
            a.registered(value,source=SOURCE,identities=IDS,source_reader=lambda _:b'',reader=lambda _:b'')
        imports.assert_not_called()
    def test_ready_lineage_matches_completed_origin_and_source_without_relabel(self):
        import witness_ready_test_data as fx
        f=fx.example();source={**fx.SOURCE,'revision':'a'*40};spec=fx.spec();spec['source']=source
        value=__import__('json').loads(f['origin']['binding_text']);value.update(epoch='ready',source=source)
        graph=dict(spec=spec,protected=f['guard']['protected'],history_sha256=f['expected']['history_sha256'])
        self.assertEqual(a.ready_lineage(graph,source=source,value=value,expected=f['expected'],completion=f['receipt']),f['receipt'])
        for key,new in (('source',fx.SOURCE),('origin_source',source),('completion_sha256','0'*64),
                ('journal_sha256','0'*64),('registry_sha256','0'*64),('users',{})):
            bad=deepcopy(graph);bad['spec'][key]=new
            with self.subTest(key=key),self.assertRaises(p.ProtocolError):a.ready_lineage(bad,source=source,value=value,expected=f['expected'],completion=f['receipt'])
        value.update(epoch='prefixture',source=fx.SOURCE);graph['spec']=f['expected']['original']
        a.ready_lineage(graph,source=fx.SOURCE,value=value,expected=f['expected'],completion=f['receipt'])
        with self.assertRaises(p.ProtocolError):a.ready_lineage(graph,source=source,value=value,expected=f['expected'],completion=f['receipt'])
    def test_tagged_prefixture_summary_is_pure_and_never_uses_current_files(self):
        import witness_ready_test_data as fx
        import witness_epoch
        f=fx.example();spec=f['expected']['original'];history=f['expected']['history_sha256']
        tagged=dict(version=2,epoch='prefixture',original=spec)
        raw=p.canonical(dict(auth_sha256=spec['expected']['auth_sha256'],history_sha256=history))
        with (patch.object(Path,'read_bytes',side_effect=AssertionError('no current Source read')),
                patch('builtins.open',side_effect=AssertionError('no private/Source IO'))):
            self.assertEqual(a.preservation_summary(tagged,epoch='prefixture',public_sha256=spec['expected']['public_schema_sha256'],raw=raw),(spec,history))
        for bad in (spec,dict(tagged,epoch='ready'),dict(tagged,version=True)):
            with self.subTest(bad=bad),self.assertRaises(p.ProtocolError):a.preservation_summary(bad,epoch='prefixture',public_sha256=spec['expected']['public_schema_sha256'],raw=raw)
        with self.assertRaises(p.ProtocolError):a.preservation_summary(tagged,epoch='prefixture',public_sha256='0'*64,raw=raw)
    def test_actual_type_transition_check_and_origin_assembly_are_independent_checks(self):
        spec=importlib.util.spec_from_file_location('origin_transition_fixture',Path(__file__).with_name('types_transition.test.py'))
        tf=importlib.util.module_from_spec(spec);spec.loader.exec_module(tf)
        import witness_original
        import fixture_completion_v2_contract as core
        import witness_ready_test_data as fx
        f=tf.fixture();check=tf.ef.fixture('check',token='2');value=check['binding'];value['source']=deepcopy(tf.OUT)
        value['witness']=dict(path=str(a.commands.f.ROOT/'.tmp/w-1111111111111111/conformance.json'),sha256='7'*64)
        receipt=check['receipt'];receipt.update(source=deepcopy(tf.OUT))
        extra=receipt['admission'];extra['witness']=deepcopy(value['witness'])
        extra['binding']=check['save'](check['folder']/'schema-binding.json',value)
        receipt['schema_binding_sha256']=extra['binding']['sha256']
        manifest=a.decode(check['files'][extra['manifest']['path']]);manifest['source']=deepcopy(tf.OUT)
        extra['manifest']=check['save'](check['folder']/'runtime-manifest.json',manifest);receipt['manifest_sha256']=extra['manifest']['sha256']
        check['ref']=check['save'](check['folder']/'receipt.json',receipt)
        blobs={**f['files'],**check['files']};reader=lambda ref:blobs[ref['path']]
        legacy=SimpleNamespace(types=tf.ef.t,GOAL=tf.ef.GOAL,f=SimpleNamespace(p=SimpleNamespace(WORK=tf.WORK)))
        with patch.object(witness_original,'completion_module',return_value=legacy):
            transition=tf.tr.verify(f['types'],source=tf.OUT,identities=tf.ef.IDS,reader=reader,source_reader=lambda _:f['generated'])
            verified=tf.ef.e.verify(check['ref'],mode='check',source=tf.OUT,identities=tf.ef.IDS,reader=reader,binding_value=value)
            original=fx.example()['expected']['original'];original['identities_sha256']=p.digest(p.canonical(tf.ef.IDS))
            original['expected']['public_schema_sha256']=value['schema_sha256']
            w0=dict(spec=original,protected=fx.example()['guard']['protected'],history_sha256='f'*64)
            root=a.commands.f.ROOT/'.tmp/next-ten-20261014/fixture-completion-v2'
            bundle,expected=a.completion_origin(value,w0=w0,check=verified,transition_ref=f['types']['commit'],
                transition=f['transition'],completion_sources={'scripts/local/next-ten/schema_admission.py':'1'*64},raw_binding=p.canonical(value),root=root)
            self.assertEqual(core.origin_bundle(bundle,expected=expected,root=root),bundle)
            self.assertEqual(transition['generated_sha256'],verified['generated_sha256'])
            blobs[bundle['binding']['path']]=bundle['binding_text'].encode();blobs[expected['origin']['path']]=p.canonical(bundle)
            absent=ModuleNotFoundError('synthetic absent');absent.name='witness_parent_authority'
            with patch.object(a.importlib,'import_module',side_effect=absent),self.assertRaisesRegex(p.ProtocolError,'UNSUPPORTED'):
                a.verify_origin(bundle,expected=expected,identities=tf.ef.IDS,target=a.commands.Target('123'),source_reader=lambda _:b'',reader=reader)
        # This tests actual receipt/transition/assembly and actual refusal, not a
        # successful witness graph: no ParentAuthority or replay_v2 was faked.


class BoundReaderContract(unittest.TestCase):
    def test_nested_adapters_forward_exact_bound_to_actual_callback(self):
        seen=[]
        def leaf(value,*,deadline):seen.append((value,deadline));return b'fixed'
        with patch.object(a.time,'monotonic',return_value=599.9):
            read=a._budget_reader(a._budget_reader(leaf,600.0),600.0)
            self.assertEqual(read('source'),b'fixed');self.assertEqual(read('ref',deadline=600.0),b'fixed')
        self.assertEqual(seen,[('source',600.0),('ref',600.0)])
    def test_incoming_bound_cannot_be_dropped_changed_or_widened(self):
        leaf=Mock(return_value=b'fixed')
        with patch.object(a.time,'monotonic',return_value=599.9):
            read=a._budget_reader(leaf,600.0)
            for invalid in (None,True,600,599.0,601.0,float('nan')):
                with self.subTest(bound=invalid),self.assertRaises(p.ProtocolError):read('source',deadline=invalid)
        leaf.assert_not_called()
    def test_expiry_at_actual_leaf_precontent_cannot_read_or_dispatch_next(self):
        clock=[599.9];content=[]
        def leaf(value,*,deadline):
            clock[0]=601.0;a._budget(deadline);content.append(value);return b'fixed'
        with patch.object(a.time,'monotonic',side_effect=lambda:clock[0]):
            read=a._budget_reader(leaf,600.0)
            with self.assertRaises(p.ProtocolError):read('first')
            with self.assertRaises(p.ProtocolError):read('next')
        self.assertEqual(content,[])
    def test_one_argument_active_reader_is_not_retried_without_keyword(self):
        seen=[]
        def old(value):seen.append(value);return b'fixed'
        with patch.object(a.time,'monotonic',return_value=599.9):
            with self.assertRaises(TypeError):a._budget_reader(old,600.0)('source')
        self.assertEqual(seen,[])
    def test_historical_none_keeps_original_one_argument_function(self):
        leaf=lambda value:b'fixed';self.assertIs(a._budget_reader(leaf,None),leaf)
        self.assertEqual(a._budget_reader(leaf,None)('source'),b'fixed')


if __name__=='__main__':unittest.main(verbosity=2)
