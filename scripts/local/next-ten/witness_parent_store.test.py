"""Synthetic private-file store only; no parent cap, Git, SQL or execution proof."""
from copy import deepcopy
from datetime import timedelta
from pathlib import Path
import os
import importlib.util
import tempfile
import time
import unittest
from types import SimpleNamespace
from unittest.mock import patch
import witness_engine as engine
import witness_parent_store as store
import witness_protocol as p
import witness_ready_test_data as data
import witness_test_fixtures as fx

_spec=importlib.util.spec_from_file_location('store_preflight_fixture',Path(__file__).with_name('witness_parent_preflight.test.py'))
preflight_model=importlib.util.module_from_spec(_spec);_spec.loader.exec_module(preflight_model)


def owner(**values):
    values.setdefault('deadline',time.monotonic()+3600.)
    return SimpleNamespace(_storage_guard=lambda **kwargs:None,_owner_runtime=None,**values)


class StoreTests(unittest.TestCase):
    def publish(self,root,value,*,owner):
        # This existing suite models file durability only, not Parent/EX authority.
        with patch.object(store.lock,'retain'),patch.object(store.lock,'validate_held'):
            return store.publish_stage(root,value,owner=owner)
    def setUp(self):
        self.example=data.example();self.ready_spec=data.spec()
        self.temp=tempfile.TemporaryDirectory(prefix='ws-',dir='/private/tmp')
        self.addCleanup(self.temp.cleanup)
        self.repo=Path(self.temp.name);(self.repo/'.tmp').mkdir(mode=0o700)
        self.patch=patch.object(store.f,'ROOT',self.repo);self.patch.start();self.addCleanup(self.patch.stop)
        self.root=self.repo/'.tmp/w-0123456789abcdef';self.root.mkdir(mode=0o700)
        with store.visibility(self.root,write=True):pass
        self.base=store.directory(self.root,create=True)
        self.identities=self.example['guard']['identities']
        self.protected=self.example['guard']['protected']
        self.source=deepcopy(data.SOURCE)
        self.files={name:('synthetic Source '+name).encode()
                    for name in (*engine.required_paths(),*store.EXTRA_SOURCE_INPUTS)}
        self.inventory=engine.build_inventory(self.source,
            execution_files={n:p.digest(v) for n,v in self.files.items()},
            git_blobs={n:engine.blob_oid(v,object_format='sha1') for n,v in self.files.items()},object_format='sha1')

    def write(self,stage,value):
        return store._write(store.paths(self.root)[1][stage],p.canonical(value),base=self.base)

    def graph(self,epoch='prefixture'):
        spec={'version':2,'epoch':'prefixture','original':self.example['expected']['original']}
        if epoch=='ready':spec=self.ready_spec
        inner=spec['original'] if epoch=='prefixture' else spec
        binding=deepcopy(fx.BINDING);binding.update(source=self.source,
            challenge='7'*32,installed_identity_sha256=p.digest(p.canonical(self.identities)),
            protected_inventory_sha256=p.digest(p.canonical(self.protected)))
        observed={'identities':self.identities,'protected':self.protected,
            'preservation':{key:inner[key] for key in ('journal_sha256','identities_sha256')}}
        observed['preservation']['protected_sha256']=p.digest(p.canonical(self.protected))
        if epoch=='ready':
            observed.update(window=binding['challenge'])
            observed['preservation'].update({key:inner[key] for key in ('completion_sha256','registry_sha256')})
        inventory_ref=self.write('inventory',self.inventory)
        folder=store.source_directory(self.root);folder.mkdir(mode=0o700)
        refs={n:store._write(folder/f'{i:04}.source',self.files[n],base=folder)
              for i,n in enumerate(sorted(self.files))}
        before={'version':2,'epoch':epoch,'kind':'next-ten-witness-parent-before','root':str(self.root),
            'binding':binding,'expected_source':self.source,'expected_installed':{
                'epoch':epoch,'identities':self.identities,'protected':self.protected,
                'preservation':spec,'observation':observed},'expected_legacy':{},
            'source_refs':refs,'execution_inventory':inventory_ref,'engine_id':engine.ENGINE_ID,
            'creation_label':'8'*64,'disposal_policy_sha256':__import__('witness_disposal_policy').POLICY_SHA256,'prepared_at':'2026-10-15T23:00:00+00:00',
            'deadline_at':(p._time('2026-10-15T23:00:00+00:00')+timedelta(seconds=store.f.ATTEMPT_SECONDS)).isoformat()}
        # Synthetic owner/prior-origin refs satisfy ParentBeforeV2 shape only;
        # owner authority and prior-origin meaning are validated elsewhere.
        before.update(prior_origin=None if epoch=='prefixture' else self.write('prior-origin',{'synthetic':'prior-origin'}),
            owner_launch=self.write('owner-launch',{'synthetic':'owner-launch'}),
            owner_handoff=self.write('owner-handoff',{'synthetic':'owner-handoff'}),
            owner_nonce='9'*64,preparation_completed_at='2026-10-15T23:00:02+00:00')
        preflight,raw,_=preflight_model.model(self.root,binding)
        preflight['observed_at']='2026-10-15T23:00:01+00:00'
        for path,body in raw.items():store._write(Path(path),body,base=self.base)
        before['preflight']=self.write('preflight',preflight)
        before_ref=self.write('before',before)
        # These are deliberately NOT execution evidence. The store checks only
        # their sealed bytes; authority/full replay must validate their meaning.
        later={stage:self.write(stage,{'synthetic':stage}) for stage in ('created','identity','checkpoint')}
        conformance={'path':str(self.root/'conformance.json'),'sha256':'d'*64}
        published={'version':2,'epoch':epoch,'kind':'next-ten-witness-parent-published',
            'root':str(self.root),'binding':binding,'before':before_ref,**later,
            'execution_inventory':inventory_ref,'controller_wait':{
                'path':str(self.root/'controller-exit.json'),'sha256':'e'*64},
            'conformance':conformance,'published_at':'2026-10-15T23:20:00+00:00'}
        self.write('published',published)
        return before,published

    def load(self,ref,epoch='prefixture',reader=None):
        return store.load(self.root,ref,expected_source=self.source,expected_epoch=epoch,
            identities=self.identities,current_engine_source_reader=reader or self.files.__getitem__)

    def test_sealed_store_loads_retained_bytes_not_current_unrelated_data(self):
        before,published=self.graph()
        current={**self.files,'src/types/database.ts':b'new unrelated type bytes'}
        result=self.load(published['conformance'],reader=current.__getitem__)
        self.assertEqual(result['before'],before)
        self.assertEqual(result['source_reader']('src/types/database.ts'),self.files['src/types/database.ts'])
        result['before']['creation_label']='0'*64
        self.assertEqual(result['source_reader'].parent_before['creation_label'],'8'*64)

    def test_ready_nonce_and_prefixture_epoch_are_explicit(self):
        before,published=self.graph('ready')
        self.assertEqual(self.load(published['conformance'],'ready')['before'],before)
        for change in ('nonce','epoch','identity','deadline','private','source_index'):
            bad=deepcopy(before)
            if change=='nonce':bad['expected_installed']['observation']['window']='1'*32
            elif change=='epoch':bad['epoch']='prefixture'
            elif change=='identity':bad['expected_installed']['identities']={}
            elif change=='deadline':bad['deadline_at']='2026-10-17T23:00:00+00:00'
            elif change=='private':bad['source_refs']['.tmp/status.json']={'path':'/x','sha256':'0'*64}
            else:next(iter(bad['source_refs'].values()))['path']='/wrong/index.source'
            with self.subTest(change=change),self.assertRaises(p.ProtocolError):
                store.validate_before(bad,root=self.root,expected_source=self.source,
                    expected_epoch='ready',identities=self.identities)

    def test_private_source_name_refuses_before_supplied_reader(self):
        before,published=self.graph();seen=[]
        bad=deepcopy(self.inventory);bad['execution_files']['.tmp/status.json']='a'*64
        bad['git_blobs']['.tmp/status.json']='b'*40
        with self.assertRaises(p.ProtocolError):engine.compatible(bad,expected_source=self.source,
            current_reader=lambda name:seen.append(name))
        self.assertEqual(seen,[])
        with self.assertRaises(p.ProtocolError):self.load({**published['conformance'],'path':'/wrong/conformance.json'})

    def test_global_source_witness_inflight_blocks_published_lookup_without_reading_it(self):
        import witness_broker_quarantine as quarantine
        _,value=self.graph();path=self.repo/'.tmp'/quarantine.NAME
        path.symlink_to(self.root/'absent')
        with patch.object(store,'read_stage',side_effect=AssertionError('NO_BASELINE_READ')),\
             self.assertRaises(p.ProtocolError):self.load(value['conformance'])

    def test_byte_tamper_permissions_symlink_and_hardlink_refuse(self):
        before,published=self.graph();ref=next(iter(before['source_refs'].values()));path=Path(ref['path'])
        original=path.read_bytes()
        path.write_bytes(b'changed')
        with self.assertRaises(p.ProtocolError):self.load(published['conformance'])
        path.write_bytes(original);path.chmod(0o644)
        with self.assertRaises(p.ProtocolError):self.load(published['conformance'])
        path.chmod(0o600);link=path.with_name('extra-hardlink');os.link(path,link)
        with self.assertRaises(p.ProtocolError):self.load(published['conformance'])
        link.unlink();path.unlink();path.symlink_to(self.root/'absent')
        with self.assertRaises(p.ProtocolError):self.load(published['conformance'])

    def test_engine_drift_and_missing_publication_refuse(self):
        before,published=self.graph();current={**self.files,engine.ENGINE_FILES[0]:b'different engine'}
        with self.assertRaises(p.ProtocolError):self.load(published['conformance'],reader=current.__getitem__)
        store.paths(self.root)[1]['published'].unlink()
        with self.assertRaises(p.ProtocolError):self.load(published['conformance'])

    def test_exclusive_write_and_canonical_duplicate_json_refuse(self):
        path=self.base/'synthetic.json';store._write(path,b'{}\n',base=self.base)
        with self.assertRaises(p.ProtocolError):store._write(path,b'{}\n',base=self.base)
        for raw in (b'{"x":1,"x":2}\n',b'{"x":NaN}\n',b'{ "x": 1 }\n'):
            with self.assertRaises(p.ProtocolError):store._json(raw)
        with self.assertRaises(p.ProtocolError) as raised:
            store.write_stage(self.root,'before',{},owner=object())
        self.assertEqual(raised.exception.code,'BINDING')

    def test_publication_pending_blocks_visible_record_until_durable_success(self):
        import witness_broker_quarantine as quarantine
        _,value=self.graph();store.paths(self.root)[1]['published'].unlink();seen=[]
        global_marker=self.repo/'.tmp'/quarantine.NAME;global_marker.write_bytes(b'synthetic-owned-global');global_marker.chmod(0o600)
        def guard():
            pending=store.publication_paths(self.root)[0]
            if pending.exists() or global_marker.exists():
                seen.append(store.paths(self.root)[1]['published'].exists())
                with self.assertRaises(p.ProtocolError):self.load(value['conformance'])
        def finish():
            self.assertFalse(store.publication_paths(self.root)[0].exists())
            self.assertTrue(global_marker.exists())
            with self.assertRaises(p.ProtocolError):self.load(value['conformance'])
            global_marker.unlink()
            # Global absence is insufficient until the kernel-held writer
            # completes every remaining postcheck or restores failure.
            with self.assertRaises(p.ProtocolError):self.load(value['conformance'])
            return 123.5
        with patch.object(store,'_writer'),patch.object(store.time,'monotonic',return_value=123.5):
            ref,anchor=self.publish(self.root,value,owner=owner(guard=guard,_finish_publication_marker=finish))
        self.assertEqual(anchor,123.5);self.assertIn(True,seen)
        self.assertEqual(ref['sha256'],p.digest(p.canonical(value)))
        self.assertEqual(self.load(value['conformance'])['published'],value)
        self.assertTrue(all(not path.exists() for path in store.publication_paths(self.root)))

    def test_each_deadline_boundary_failure_cannot_admit_visible_publication(self):
        _,template=self.graph();calls=[]
        with patch.object(store,'_writer'):
            store.paths(self.root)[1]['published'].unlink()
            self.publish(self.root,template,owner=owner(guard=lambda:calls.append(1),_finish_publication_marker=lambda:123.5))
            self.assertGreaterEqual(len(calls),15)
            for stop in range(1,len(calls)+1):
                root=self.repo/'.tmp'/f'w-{stop:016x}';root.mkdir(mode=0o700)
                value={**template,'root':str(root)};count=0
                def guard():
                    nonlocal count
                    count+=1
                    if count>=stop:raise p.ProtocolError('LIMIT')
                with self.subTest(boundary=stop),self.assertRaises(p.ProtocolError):
                    self.publish(root,value,owner=owner(guard=guard,_finish_publication_marker=lambda:123.5))
                # Before any bytes became visible, absence is safe; after any
                # durable write began, a retained blocker is mandatory.
                if store.paths(root)[1]['published'].exists():
                    with self.assertRaises(p.ProtocolError):store.assert_publication_clear(root)

    def test_removed_pending_directory_fsync_failure_restores_blocker(self):
        _,value=self.graph();store.paths(self.root)[1]['published'].unlink()
        original=store._fsync;count=0
        def fsync(path,**kwargs):
            nonlocal count
            count+=1
            if count==3:raise OSError('SYNTHETIC_FSYNC_FAILURE')
            return original(path,**kwargs)
        with patch.object(store,'_writer'),patch.object(store,'_fsync',side_effect=fsync),\
             self.assertRaises(OSError):
            self.publish(self.root,value,owner=owner(guard=lambda:None,_finish_publication_marker=lambda:123.5))
        self.assertTrue(store.paths(self.root)[1]['published'].exists())
        self.assertTrue(all(path.exists() for path in store.publication_paths(self.root)))
        with self.assertRaises(p.ProtocolError):self.load(value['conformance'])

    def test_foreign_pending_inode_is_never_removed_or_replaced(self):
        _,value=self.graph();store.paths(self.root)[1]['published'].unlink();changed=False
        def guard():
            nonlocal changed
            pending=store.publication_paths(self.root)[0]
            if not changed and store.paths(self.root)[1]['published'].exists():
                pending.rename(pending.with_suffix('.retained'));pending.write_bytes(b'foreign')
                pending.chmod(0o600);changed=True
        with patch.object(store,'_writer'),self.assertRaises(p.ProtocolError):
            self.publish(self.root,value,owner=owner(guard=guard,_finish_publication_marker=lambda:123.5))
        self.assertEqual(store.publication_paths(self.root)[0].read_bytes(),b'foreign')
        with self.assertRaises(p.ProtocolError):self.load(value['conformance'])


class LeafDeadlines(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory(prefix='wl-',dir='/private/tmp');self.addCleanup(temp.cleanup)
        self.repo=Path(temp.name);(self.repo/'.tmp').mkdir(mode=0o700)
        patched=patch.object(store.f,'ROOT',self.repo);patched.start();self.addCleanup(patched.stop)
        self.root=self.repo/'.tmp/w-0123456789abcdef';self.root.mkdir(mode=0o700)
        self.base=store.directory(self.root,create=True)
        self.path=store.paths(self.root)[1]['before'];self.path.write_bytes(b'{}\n');self.path.chmod(0o600)

    def test_expired_raw_and_visibility_do_no_open(self):
        with patch.object(store.time,'monotonic',return_value=601.0),patch.object(os,'open') as opened:
            with self.assertRaises(p.ProtocolError):store._raw(self.path,base=self.base,deadline=600.0)
            with self.assertRaises(p.ProtocolError):
                with store.visibility(self.root,write=True,deadline=600.0):self.fail('late lock')
            opened.assert_not_called()

    def test_raw_open_crossing_never_reads_body(self):
        now=[599.9];actual=os.open;actual_fdopen=os.fdopen;reads=[];flags=[]
        def opened(path,mode,*args,**kwargs):
            fd=actual(path,mode,*args,**kwargs);now[0]=601.0;flags.append(mode);return fd
        def stream(fd,*args,**kwargs):
            value=actual_fdopen(fd,*args,**kwargs)
            class Watched:
                def __enter__(self):return self
                def __exit__(self,*exc):return value.__exit__(*exc)
                def fileno(self):return value.fileno()
                def read(self,*args):reads.append(True);return value.read(*args)
            return Watched()
        with patch.object(store.time,'monotonic',side_effect=lambda:now[0]),patch.object(os,'open',side_effect=opened),patch.object(os,'fdopen',side_effect=stream):
            with self.assertRaises(p.ProtocolError):store._raw(self.path,base=self.base,deadline=600.0)
        self.assertEqual(reads,[]);self.assertTrue(flags[0]&os.O_NONBLOCK)

    def test_decode_crossing_returns_no_stage(self):
        now=[599.9];decode=store._json
        def decoded(raw):
            result=decode(raw);now[0]=601.0;return result
        with patch.object(store.time,'monotonic',side_effect=lambda:now[0]),patch.object(store,'_json',side_effect=decoded):
            with self.assertRaises(p.ProtocolError):store.read_stage(self.root,'before',deadline=600.0)

    def test_visibility_open_crossing_never_flocks_and_closes_fd(self):
        now=[599.9];actual=os.open;fds=[]
        def opened(path,*args,**kwargs):
            fd=actual(path,*args,**kwargs);fds.append(fd);now[0]=601.0;return fd
        with patch.object(store.time,'monotonic',side_effect=lambda:now[0]),patch.object(os,'open',side_effect=opened),patch.object(store.lock.fcntl,'flock') as flock:
            with self.assertRaises(p.ProtocolError):
                with store.visibility(self.root,write=True,deadline=600.0):self.fail('late yield')
            flock.assert_not_called()
        for fd in fds:
            with self.assertRaises(OSError):os.fstat(fd)

    def test_visibility_acquisition_crossing_never_yields(self):
        now=[599.9];actual=store.lock.fcntl.flock
        def acquired(fd,operation):actual(fd,operation);now[0]=601.0
        with patch.object(store.time,'monotonic',side_effect=lambda:now[0]),patch.object(store.lock.fcntl,'flock',side_effect=acquired):
            with self.assertRaises(p.ProtocolError):
                with store.visibility(self.root,write=True,deadline=600.0):self.fail('late yield')
        with store.visibility(self.root,write=True):pass # required cleanup released own acquired lock

    def test_visibility_final_identity_crossing_does_not_return(self):
        now=[599.9];actual=Path.lstat
        with self.assertRaises(p.ProtocolError),patch.object(store.time,'monotonic',side_effect=lambda:now[0]):
            with store.visibility(self.root,write=True,deadline=600.0) as value:
                def observed(path,*args,**kwargs):
                    result=actual(path,*args,**kwargs)
                    if path==value._path:now[0]=601.0
                    return result
                with patch.object(Path,'lstat',observed):store.lock._check(value,deadline=600.0)

if __name__=='__main__':unittest.main(verbosity=2)
