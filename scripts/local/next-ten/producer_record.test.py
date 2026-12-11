"""Pure parent-record parsing; no real producer authority/fixture/runtime executes."""
from copy import deepcopy
from datetime import datetime,timedelta,timezone
import importlib.util
from pathlib import Path
import os
import tempfile
import time
import unittest
from unittest.mock import Mock,patch
from types import SimpleNamespace
import producer_record as r

spec=importlib.util.spec_from_file_location('producer_binding_fixture',Path(__file__).with_name('witness_admission.test.py'))
f=importlib.util.module_from_spec(spec);spec.loader.exec_module(f)


def fixture():
    challenge='a'*32;source=deepcopy(f.SOURCE);ids=deepcopy(f.IDS)
    bound=deepcopy(f.fixture()[0]);bound['epoch']='ready';manifest={'migrations':bound['migrations']};blobs={}
    def retain(path,value,raw=False):
        body=value if raw else r.p.canonical(value);ref={'path':str(path),'sha256':r.p.digest(body)};blobs[ref['path']]=body;return ref
    start=datetime(2026,10,15,tzinfo=timezone.utc);instant=lambda seconds:(start+timedelta(seconds=seconds)).isoformat()
    name='scripts/local/next-ten/producer_record.py';source_body=b'synthetic source for shape-only boundary'
    before=dict(version=2,kind='next-ten-registry-producer-before',challenge=challenge,parent_pid=99,
        source=source,identities=ids,argv=r.canonical_argv(challenge),cwd=str(r.launch.f.ROOT),
        env=r.launch.clean_env(),python=dict(path=r.launch.PYTHON,sha256=r.launch.PYTHON_SHA256),
        input_binding=retain(r.path(challenge,'binding.json'),bound),input_manifest=retain(r.path(challenge,'manifest.json'),manifest),
        source_files={name:r.p.digest(source_body)},started_at=instant(0),deadline_at=instant(600))
    before_ref=retain(r.path(challenge,'before.json'),before)
    admitted=dict(path=str(r.evidence._root('b'*32)/'admission.json'),sha256='c'*64)
    outputs={};wrappers={}
    for purpose,filename in (('auth','auth-http-fixtures.json'),('browser','browser-fixtures.json')):
        inner=dict(version=1,project=r.witness.PROJECT,source=source,identities=ids,runId='synthetic-run')
        inner['criteria' if purpose=='auth' else 'cases']={}
        wrapper=dict(version=2,kind=r.evidence.REGISTRY,registry=inner,admission=admitted,producer=before_ref)
        outputs[purpose]=retain(r.launch.f.ROOT/'.tmp/next-ten-20261014'/filename,r.registry_bytes(wrapper),True);wrappers[purpose]=wrapper
    summary=dict(version=2,kind='next-ten-registry-produced',phase='ready',source=source,identities=ids,
        producer=before_ref,producer_challenge=challenge,admission=admitted,outputs=outputs,browserCases=40,authWriterCriteria=7,criterionProof=False)
    wait=dict(version=2,kind='next-ten-registry-producer-wait',before=before_ref,source=source,challenge=challenge,
        argv=r.canonical_argv(challenge),pid=12345,pgid=12345,actual_exit=0,group_absent=True,reaped=True,
        timed_out=False,cancelled=False,started_at=instant(1),completed_at=instant(10),
        stdout=retain(r.path(challenge,'stdout.private'),summary),stderr=retain(r.path(challenge,'stderr.private'),b'',True))
    publication=dict(version=2,kind='next-ten-registry-producer-published',before=before_ref,
        wait=retain(r.path(challenge,'wait.json'),wait),outputs=outputs,admission=admitted)
    expected=dict(source=source,identities=ids,binding_value=bound,manifest=manifest,
        reader=lambda ref:blobs[ref['path']],source_reader=lambda path:source_body)
    return before,before_ref,publication,wait,wrappers,blobs,expected


class Producer(unittest.TestCase):
    def test_fixed_source_intent_and_actual_capture_shape_replay_without_authority_claim(self):
        before,ref,publication,_,wrappers,_,expected=fixture()
        with patch.object(r,'source_names',return_value=tuple(before['source_files'])):
            self.assertEqual(r.validate_before(before,**expected),before)
        observed,digests=r.validate_publication(publication,before_ref=ref,before=before,reader=expected['reader'])
        self.assertEqual(observed,wrappers);self.assertEqual(set(digests),{'auth','browser'})
        self.assertEqual(wrappers['auth']['admission'],wrappers['browser']['admission'])
    def test_no_hash_cycle_wrapper_binds_before_not_published_and_raw_outputs_stay_distinct(self):
        before,ref,publication,_,wrappers,_,_=fixture()
        for wrapper in wrappers.values():self.assertEqual(wrapper['producer'],ref)
        self.assertNotEqual(publication['outputs']['auth']['sha256'],publication['outputs']['browser']['sha256'])
        self.assertTrue(ref['path'].endswith('.before.json'));self.assertNotIn('published',before)
    def test_changed_input_source_pin_parent_or_extra_key_reject(self):
        for key,value in (('parent_pid',True),('argv',['arbitrary']),('env',{}),('python',{}),('source_files',{}),('extra',True)):
            before,_,_,_,_,_,expected=fixture();before[key]=value
            with self.subTest(key=key),patch.object(r,'source_names',return_value=('scripts/local/next-ten/producer_record.py',)),self.assertRaises(ValueError):r.validate_before(before,**expected)
    def test_nonzero_unreaped_timeout_cancelled_foreign_pid_or_late_wait_reject(self):
        for key,value in (('actual_exit',1),('actual_exit',False),('reaped',False),('group_absent',False),
                ('timed_out',True),('cancelled',True),('pid',True),('pgid',12346),('completed_at','2026-10-15T00:20:00+00:00')):
            before,ref,publication,wait,_,blobs,expected=fixture();wait[key]=value
            raw=r.p.canonical(wait);blobs[publication['wait']['path']]=raw;publication['wait']['sha256']=r.p.digest(raw)
            with self.subTest(key=key),self.assertRaises(ValueError):r.validate_publication(publication,before_ref=ref,before=before,reader=expected['reader'])
    def test_changed_output_or_circular_published_reference_rejects(self):
        for mode in ('body','published','admission'):
            before,ref,publication,_,wrappers,blobs,expected=fixture();wrapper=wrappers['auth']
            if mode=='body':wrapper['registry']['source']={}
            elif mode=='published':wrapper['producer']=dict(ref,path=r.path('a'*32,'published.json').as_posix())
            else:wrapper['admission']=dict(wrapper['admission'],sha256='d'*64)
            raw=r.registry_bytes(wrapper);selected=publication['outputs']['auth'];blobs[selected['path']]=raw
            # No resealed raw wrapper can pass the independently captured summary.
            selected['sha256']=r.p.digest(raw)
            with self.subTest(mode=mode),self.assertRaises(ValueError):r.validate_publication(publication,before_ref=ref,before=before,reader=expected['reader'])
    def test_missing_real_source_parent_authority_cannot_be_substituted_by_wrapper(self):
        *_,wrappers,blobs,expected=fixture()
        error=ModuleNotFoundError('synthetic absent authority');error.name='registry_parent_authority'
        with patch.object(r.importlib,'import_module',side_effect=error),self.assertRaisesRegex(ValueError,'UNSUPPORTED'):
            r.verify_registry(wrappers['auth'],purpose='auth',**expected)
    def test_foreign_parent_paths_reject_before_authority_or_reader(self):
        *_,wrappers,blobs,expected=fixture();wrapper=wrappers['auth'];wrapper['producer']['path']='/private/tmp/status.json'
        reader=Mock(side_effect=AssertionError('no foreign private read'));expected['reader']=reader
        with patch.object(r,'_authority') as authority,self.assertRaises(ValueError):r.verify_registry(wrapper,purpose='auth',**expected)
        authority.assert_not_called();reader.assert_not_called()

    def test_authenticated_parent_wait_interval_reaches_admission_without_success_stub(self):
        before,ref,publication,wait,wrappers,blobs,expected=fixture()
        raw=r.p.canonical(publication);publication_ref=dict(path=str(r.path('a'*32,'published.json')),sha256=r.p.digest(raw))
        registered=dict(before=r.p.canonical(before),published_ref=publication_ref,published=raw)
        authority=SimpleNamespace(load_registered=lambda *args,**kwargs:registered)
        class ExpectedGraphRefusal(ValueError):pass
        def refuse(*args,**kwargs):
            self.assertEqual(kwargs['execution_interval'],{key:wait[key] for key in ('started_at','completed_at')})
            r.evidence.interval(kwargs['execution_interval'])
            raise ExpectedGraphRefusal('Graph success is not modeled')
        with patch.object(r,'_authority',return_value=authority),patch.object(r,'source_names',return_value=tuple(before['source_files'])),\
                patch.object(r.evidence,'verify',side_effect=refuse) as verifier,self.assertRaises(ExpectedGraphRefusal):
            r.verify_registry(wrappers['browser'],purpose='browser',**expected)
        verifier.assert_called_once()


class ProducerDeadline(unittest.TestCase):
    def test_same_deadline_reaches_authority_all_readers_and_graph_refusal(self):
        before,ref,publication,_,wrappers,blobs,expected=fixture();seen=[]
        raw=r.p.canonical(publication)
        registered=dict(before=r.p.canonical(before),published_ref=dict(path=str(r.path('a'*32,'published.json')),sha256=r.p.digest(raw)),published=raw)
        def loader(*args,deadline,**kwargs):seen.append(('authority',deadline));return registered
        def read(ref,*,deadline):seen.append(('private',deadline));return blobs[ref['path']]
        old=expected['source_reader']
        def source(name,*,deadline):seen.append(('source',deadline));return old(name)
        expected.update(reader=read,source_reader=source,deadline=600.)
        class GraphRefusal(ValueError):pass
        def graph(*args,**kwargs):
            self.assertEqual(kwargs['deadline'],600.);seen.append(('graph',kwargs['deadline']));raise GraphRefusal()
        with patch.object(time,'monotonic',return_value=1.),patch.object(r,'_authority',return_value=SimpleNamespace(load_registered=loader)),patch.object(r,'source_names',return_value=tuple(before['source_files'])) as names,patch.object(r.evidence,'verify',side_effect=graph),self.assertRaises(GraphRefusal):
            r.verify_registry(wrappers['browser'],purpose='browser',**expected)
        names.assert_called_once_with(deadline=600.)
        self.assertEqual({key for key,_ in seen},{'authority','private','source','graph'})
        self.assertTrue(all(deadline==600. for _,deadline in seen))

    def test_expired_entry_never_dispatches_authority_or_reader(self):
        *_,wrappers,blobs,expected=fixture()
        with patch.object(time,'monotonic',return_value=601.),patch.object(r,'_authority') as authority,self.assertRaises(ValueError):
            r.verify_registry(wrappers['browser'],purpose='browser',deadline=600.,**expected)
        authority.assert_not_called()

    def test_expiry_inside_callback_prevents_next_logical_ref(self):
        before,_,_,_,_,blobs,expected=fixture();clock=[599.9];seen=[]
        def read(ref,*,deadline):seen.append(ref['path']);clock[0]=601.;return blobs[ref['path']]
        expected['reader']=read
        with patch.object(time,'monotonic',side_effect=lambda:clock[0]),self.assertRaises(ValueError):r.validate_before(before,deadline=600.,**expected)
        self.assertEqual(seen,[before['input_binding']['path']])

    def test_actual_registry_file_open_crossing_deadline_never_reads_body(self):
        import verify_contract as contract
        import witness_original
        with tempfile.TemporaryDirectory(dir=Path(tempfile.gettempdir()).resolve()) as folder:
            root=Path(folder);path=root/('a'*32+'.before.json');raw=b'owned synthetic registry';path.write_bytes(raw);path.chmod(0o600)
            ref=dict(path=str(path),sha256=r.p.digest(raw));clock=[599.9];reads=[]
            fake=SimpleNamespace(types=SimpleNamespace(c=contract));actual_open,actual_fdopen=os.open,os.fdopen
            class Watch:
                def __init__(self,handle):self.handle=handle
                def __enter__(self):return self
                def __exit__(self,*args):self.handle.close()
                def fileno(self):return self.handle.fileno()
                def read(self,*args):reads.append(True);return self.handle.read(*args)
            def opened(*args,**kwargs):fd=actual_open(*args,**kwargs);clock[0]=601.;return fd
            with patch.object(r,'folder',return_value=root),patch.object(witness_original,'completion_module',return_value=fake),patch.object(time,'monotonic',side_effect=lambda:clock[0]),patch.object(os,'open',side_effect=opened),patch.object(os,'fdopen',side_effect=lambda *a,**kw:Watch(actual_fdopen(*a,**kw))),self.assertRaises(ValueError):r.private_reader(ref,deadline=600.)
            self.assertEqual(reads,[])

    def test_source_inventory_forwards_original_bound_to_actual_migration_reader(self):
        import verify_contract as contract
        seen=[];actual=contract.migrations
        def migrations(*,deadline):seen.append(deadline);return actual(deadline=deadline)
        with tempfile.TemporaryDirectory(dir=Path(tempfile.gettempdir()).resolve()) as folder:
            root=Path(folder);(root/'supabase/migrations').mkdir(parents=True);(root/'supabase/migrations/0001_synthetic.sql').write_text('select 1;')
            with patch.object(time,'monotonic',return_value=1.),patch.object(contract,'ROOT',root),patch.object(contract,'migrations',side_effect=migrations):
                self.assertIn('supabase/migrations/0001_synthetic.sql',r.source_names(deadline=600.))
        self.assertEqual(seen,[600.])


if __name__=='__main__':unittest.main(verbosity=2)
