"""Pure Source anchoring/lease effects isolated to a fresh private synthetic tree."""
from contextlib import ExitStack,contextmanager
from copy import deepcopy
import importlib.util
import os
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import witness_engine as engine
import witness_parent_authority as authority
import witness_parent_prepare as prep
import witness_protocol as p
import witness_original as original
import witness_ready_test_data as data
from witness_test_fixtures import BINDING

_preflight_spec=importlib.util.spec_from_file_location('prepare_preflight_fixture',Path(__file__).with_name('witness_parent_preflight.test.py'))
preflight_fixture=importlib.util.module_from_spec(_preflight_spec);_preflight_spec.loader.exec_module(preflight_fixture)


class GitFrames(unittest.TestCase):
    def setUp(self):
        clock=patch.object(prep.time,'monotonic',return_value=1.0);clock.start();self.addCleanup(clock.stop)
    def test_nonzero_reaped_git_with_unproven_numeric_group_is_never_signalled(self):
        import witness_process as process
        class Pipe:
            closed=False
            def fileno(self):return 80
            def close(self):self.closed=True
        child=SimpleNamespace(pid=991,stdin=None,stdout=Pipe(),stderr=Pipe(),wait=lambda **_:2)
        class Selector:
            def __enter__(self):return self
            def __exit__(self,*_):pass
            def register(self,*_):pass
            def get_map(self):return {}
        with patch.object(prep.subprocess,'Popen',return_value=child),\
             patch.object(prep.selectors,'DefaultSelector',Selector),patch.object(prep.os,'set_blocking'),\
             patch.object(prep.time,'monotonic',return_value=1),\
             patch.object(process,'_group_absent',return_value=False),\
             patch.object(process,'reap',side_effect=AssertionError('NO_REAP_AFTER_WAIT')),\
             patch.object(prep.os,'killpg',side_effect=AssertionError('NO_SIGNAL_AFTER_WAIT')),\
             self.assertRaises(p.ProtocolError):prep._git('format',deadline=10.0)
        self.assertTrue(child.stdout.closed and child.stderr.closed)

    def test_track_failure_after_actual_cached_return_uses_only_absence_probe(self):
        import witness_parent_containment as containment
        import witness_process as process
        from io import BytesIO
        child=SimpleNamespace(pid=991,returncode=7,stdin=None,stdout=BytesIO(),stderr=BytesIO(),wait=lambda **_:7)
        with patch.object(prep.subprocess,'Popen',return_value=child),\
          patch.object(containment,'track',side_effect=p.ProtocolError('LIMIT')),\
          patch.object(process,'_group_absent',return_value=True) as absent,\
          patch.object(prep.os,'killpg',side_effect=AssertionError('NO_EFFECT_AFTER_REAP')),self.assertRaises(p.ProtocolError):
            prep._git('format',deadline=10.0)
        absent.assert_called_once_with(991);self.assertTrue(child.stdout.closed and child.stderr.closed)

    def frames(self,files,format):
        return b''.join(engine.blob_oid(raw,object_format=format).encode()+b' blob '+str(len(raw)).encode()
            +b'\n'+raw+b'\n' for _,raw in sorted(files.items()))

    def test_both_formats_exact_public_root_and_binary_blob_bytes(self):
        files={'package.json':b'{"name":"synthetic"}\n','scripts/local/public.py':b'# \x00\xff\n'}
        for format in ('sha1','sha256'):
            actual=prep.batch_result(self.frames(files,format),names=tuple(sorted(files)),files=files,object_format=format)
            self.assertEqual(actual,{name:engine.blob_oid(raw,object_format=format) for name,raw in files.items()})

    def test_truncation_type_oid_content_size_and_extra_frame_refuse(self):
        files={'package.json':b'fixed public source\n'};valid=self.frames(files,'sha1')
        for bad in (valid[:-1],valid+b'x',valid+valid,valid.replace(b' blob ',b' tree '),
                    b'a'*40+valid[40:],valid.replace(b' blob 20\n',b' blob 21\n'),valid.replace(b'fixed',b'wrong')):
            self.assertNotEqual(bad,valid)
            with self.subTest(raw=bad[:48]),self.assertRaises(p.ProtocolError):
                prep.batch_result(bad,names=tuple(files),files=files,object_format='sha1')
        with self.assertRaises(p.ProtocolError):prep.batch_result(valid,names=tuple(files),files=files,object_format='sha256')

    def test_all_public_paths_before_blob_callback_private_hidden_spoof_or_unsorted(self):
        for name in ('.tmp/status.json','scripts/.hidden/key','src/../private','/absolute','package.json/secret'):
            names=tuple(sorted(('package.json',name)))
            with self.subTest(name=name),patch.object(engine,'blob_oid',side_effect=AssertionError('NO_CALLBACK')),\
                 self.assertRaises(p.ProtocolError):
                prep.batch_result(b'',names=names,files={key:b'' for key in names},object_format='sha1')
        with self.assertRaises(p.ProtocolError):prep.batch_result(b'',names=('package.json','docs/a'),files={},object_format='sha1')

    def test_stable_source_inventory_anchors_entire_fixed_execution_set_without_actual_git(self):
        names=tuple(sorted((*engine.required_paths(),*engine.PUBLIC_ROOT_FILES,'src/types/database.ts')))
        files={name:('synthetic public source '+name).encode() for name in names};source=BINDING['source']
        def git(kind,*,deadline,query=None):
            if kind=='format':self.assertIsNone(query);return b'sha1\n'
            self.assertEqual(query,b''.join((source['revision']+':'+name+'\n').encode() for name in names))
            return self.frames(files,'sha1')
        with patch.object(prep,'execution_paths',return_value=names),\
             patch.object(prep,'public_source',side_effect=lambda name,**_:files[name]),\
             patch.object(prep.platform,'source',return_value=source),patch.object(prep,'_git',side_effect=git):
            observed,inventory,retained=prep.anchored_source(deadline=100.0)
        self.assertEqual(observed,source);self.assertEqual(retained,files)
        self.assertEqual(set(inventory['engine_files']),set(engine.ENGINE_FILES))
        self.assertIn('src/types/database.ts',inventory['execution_files'])
        self.assertEqual(len(inventory['git_blobs']),len(names))

    def test_actual_execution_inventory_retains_all_c4_support_as_live_not_engine(self):
        import witness_c4_process as c4
        names=prep.execution_paths();source=BINDING['source']
        required=set((*c4.SOURCE_FILES,'scripts/local/next-ten/witness_c4_fresh.py',
                      'scripts/local/next-ten/witness_entry_environment.py'))
        self.assertTrue(required<=set(names));self.assertEqual(len(prep.C4_LIVE_SUPPORT),4)
        self.assertTrue(set(prep.C4_LIVE_SUPPORT).isdisjoint(engine.ENGINE_FILES))
        real=prep.f.ROOT
        files={name:(real/name).read_bytes() for name in names}
        def git(kind,*,deadline,query=None):
            if kind=='format':return b'sha1\n'
            self.assertEqual(query,b''.join((source['revision']+':'+name+'\n').encode() for name in names))
            return self.frames(files,'sha1')
        with tempfile.TemporaryDirectory(dir='/private/tmp') as directory:
            root=Path(directory).resolve()
            for name,raw in files.items():
                path=root/name;path.parent.mkdir(parents=True,exist_ok=True);path.write_bytes(raw)
            with patch.object(prep.f,'ROOT',root),patch.object(prep.platform,'source',return_value=source),\
                 patch.object(prep,'_git',side_effect=git):
                observed,inventory,retained=prep.anchored_source(deadline=100.0)
                self.assertEqual(observed,source);self.assertEqual(retained,files)
                self.assertTrue(required<=set(inventory['execution_files']))
                self.assertEqual(set(inventory['engine_files']),set(engine.ENGINE_FILES))
                self.assertEqual(engine.verify_bytes(inventory,expected_source=source,reader=retained.__getitem__),files)
                for name in prep.C4_LIVE_SUPPORT:
                    path=root/name;raw=files[name]
                    path.write_bytes(raw+b'\n# altered live support\n')
                    with self.subTest(tamper=name),self.assertRaises(p.ProtocolError):
                        prep.anchored_source(deadline=100.0)
                    path.unlink()
                    with self.subTest(missing=name),self.assertRaises(p.ProtocolError):
                        prep.anchored_source(deadline=100.0)
                    path.write_bytes(raw)
        self.assertEqual(len(required),16)

    def test_changed_source_after_git_cannot_mint_inventory(self):
        files={'package.json':b'public'};source=BINDING['source'];changed=deepcopy(source);changed['revision']='f'*40
        with patch.object(prep,'execution_paths',return_value=tuple(files)),\
             patch.object(prep,'public_source',side_effect=lambda name,**_:files[name]),\
             patch.object(prep.platform,'source',side_effect=(source,changed)),\
             patch.object(prep,'_git',side_effect=(b'sha1\n',self.frames(files,'sha1'))),\
             patch.object(engine,'build_inventory',side_effect=AssertionError('NO_INVENTORY')),self.assertRaises(p.ProtocolError):
            prep.anchored_source(deadline=100.0)


class LeaseOwnership(unittest.TestCase):
    def setUp(self):
        self.example=data.example()
        self.temp=tempfile.TemporaryDirectory(dir='/private/tmp');self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name).resolve();(self.root/'.tmp').mkdir(mode=0o700)
        self.active=[];self.events=[]
        for name in ('controller','preview','witness'):
            path=self.root/'.tmp'/('next-ten-20261014-'+name+'.lock');path.write_bytes(b'');path.chmod(0o600)
        @contextmanager
        def lease(name,*,deadline=None):
            self.events.append(('acquire',name));self.active.append(name)
            try:
                with (self.root/'.tmp'/('next-ten-20261014-'+name+'.lock')).open('a') as held:yield held
            finally:self.active.remove(name);self.events.append(('release',name))
        module=SimpleNamespace(f=SimpleNamespace(p=SimpleNamespace(lease=lease)))
        self.patch=patch.object(prep.original,'completion_module',return_value=module);self.patch.start();self.addCleanup(self.patch.stop)
        self.rootpatch=patch.object(prep.f,'ROOT',self.root);self.rootpatch.start();self.addCleanup(self.rootpatch.stop)

    def test_fixed_source_provider_acquires_same_three_until_explicit_close(self):
        cap=prep.acquire_leases();self.assertEqual(self.active,['controller','preview','witness'])
        self.assertIs(cap.guard(),cap);self.assertEqual(len(self.events),3)
        cap._close();self.assertEqual(self.active,[])
        self.assertEqual(self.events[-3:],[('release','witness'),('release','preview'),('release','controller')])
        with self.assertRaises(p.ProtocolError):cap.guard()
        for value in ({},None,SimpleNamespace()):
            with self.assertRaises(p.ProtocolError):prep.LeaseStack.guard(value)
        with self.assertRaises(p.ProtocolError):prep.LeaseStack()

    def test_slow_actual_first_lease_blocks_next_dispatch_and_closes_owned_stack(self):
        clock=[599.9];held=[];seen=[]
        @contextmanager
        def lease(name,*,deadline):
            self.assertEqual(deadline,600.0);seen.append(name)
            with (self.root/'.tmp'/('next-ten-20261014-'+name+'.lock')).open('a') as handle:
                held.append(handle);clock[0]=601.0;yield handle
        module=SimpleNamespace(f=SimpleNamespace(p=SimpleNamespace(lease=lease)))
        with patch.object(prep.original,'completion_module',return_value=module),patch.object(prep.time,'monotonic',side_effect=lambda:clock[0]):
            with self.assertRaises(p.ProtocolError):prep.acquire_leases(deadline=600.0)
        self.assertEqual(seen,['controller']);self.assertTrue(held[0].closed)

    def test_actual_controller_profile_yields_the_same_live_kernel_locked_file(self):
        import fcntl
        import io
        import witness_broker_quarantine as q
        path=Path(prep.__file__).parents[1]/'next-ten-profile.py'
        spec=importlib.util.spec_from_file_location('source_profile_lease_fixture',path)
        profile=importlib.util.module_from_spec(spec);spec.loader.exec_module(profile)
        with patch.object(profile,'ROOT',self.root),patch.object(q,'ROOT',self.root),\
          patch.object(profile,'quarantine_module',return_value=q):
            with profile.lease('controller') as held:
                self.assertIs(type(held),io.TextIOWrapper)
                self.assertEqual(os.fstat(held.fileno()).st_ino,(self.root/'.tmp/next-ten-20261014-controller.lock').stat().st_ino)
                with (self.root/'.tmp/next-ten-20261014-controller.lock').open('a') as other:
                    with self.assertRaises(BlockingIOError):fcntl.flock(other,fcntl.LOCK_EX|fcntl.LOCK_NB)
            self.assertTrue(held.closed)

    def test_actual_held_descriptor_closed_or_replaced_cannot_pass_path_only_guard(self):
        cap=prep.acquire_leases();self.addCleanup(cap._stack.close)
        self.assertIs(cap._handles,prep._LEASE_HANDLES[id(cap)])
        saved=cap._handles
        with (self.root/'.tmp/next-ten-20261014-controller.lock').open('a') as replacement:
            cap._handles=(replacement,*saved[1:])
            with self.assertRaises(p.ProtocolError):cap.guard()
        cap._handles=saved;saved[0].close()
        with self.assertRaises(p.ProtocolError):cap.guard()
        with self.assertRaises(p.ProtocolError):authority.validate_parent(cap,stage='prepared')

    def test_replaced_lock_or_closed_ownership_cannot_become_parent_authority(self):
        cap=prep.acquire_leases();self.addCleanup(cap._stack.close)
        path=self.root/'.tmp/next-ten-20261014-preview.lock';path.rename(path.with_suffix('.old'))
        path.write_bytes(b'');path.chmod(0o600)
        with self.assertRaises(p.ProtocolError):cap.guard()
        with self.assertRaises(p.ProtocolError):authority.validate_parent(cap,stage='prepared')
        with self.assertRaises(p.ProtocolError):authority.ParentAuthority()

    def test_failed_acquisition_releases_only_already_acquired_own_leases(self):
        @contextmanager
        def failed(name):
            if name=='witness':raise p.ProtocolError('EXISTS')
            self.active.append(name)
            try:yield
            finally:self.active.remove(name)
        with patch.object(prep.original,'completion_module',return_value=SimpleNamespace(f=SimpleNamespace(p=SimpleNamespace(lease=failed)))),\
             self.assertRaises(p.ProtocolError):prep.acquire_leases()
        self.assertEqual(self.active,[])

    def test_private_or_unknown_source_refuses_before_any_filesystem_read(self):
        with patch.object(Path,'lstat',side_effect=AssertionError('NO_PRIVATE_READ')):
            for name in ('.tmp/status.json','scripts/.secret/key','package.json/secret','/absolute'):
                with self.subTest(name=name),self.assertRaises(p.ProtocolError):prep.public_source(name)

    def test_import_is_inert_no_source_read_git_private_observer_lease_or_daemon(self):
        spec=importlib.util.spec_from_file_location('synthetic_prepare_import',Path(prep.__file__))
        module=importlib.util.module_from_spec(spec)
        with patch.object(prep.original,'completion_module',side_effect=AssertionError('NO_LEASE')),\
             patch.object(prep.subprocess,'Popen',side_effect=AssertionError('NO_PROCESS')):
            spec.loader.exec_module(module)

    def test_source_minted_authority_retains_same_leases_observer_and_total_deadline(self):
        lease=prep.acquire_leases();observer=object.__new__(original.OriginalObserver)
        example=self.example;seen=example['guard']
        observation={key:seen[key] for key in ('identities','protected')}
        spec=example['expected']['original']
        observation['preservation']={'journal_sha256':spec['journal_sha256'],
            'identities_sha256':spec['identities_sha256'],
            'protected_sha256':p.digest(p.canonical(seen['protected']))}
        expected=dict(epoch='prefixture',identities=seen['identities'],protected=seen['protected'],preservation={
            'version':2,'epoch':'prefixture','original':spec},observation=observation)
        binding=deepcopy(BINDING);binding['source']=data.SOURCE
        files={'package.json':b'fixed synthetic Source'}
        with patch.object(authority.time,'monotonic',return_value=100),\
             patch.object(prep.platform,'source',return_value=data.SOURCE),\
             patch.object(prep.platform,'binary_pins'),\
             patch.object(prep,'public_source',side_effect=lambda name,**_:files[name]),\
             patch.object(original.OriginalObserver,'observe',return_value=observation):
            cap=authority._mint(root=self.root/'.tmp/w-0123456789abcdef',leases=lease,
                source=data.SOURCE,expected=expected,observer=observer,files=files,binding=binding,
                creation_label='8'*64,expected_legacy={},deadline=200.0,daemon=object(),ctx=object())
            self.assertIs(cap.guard(),cap);self.assertIs(cap.observer,observer)
            self.assertEqual(cap.deadline,200.0);self.assertEqual(self.active,['controller','preview','witness'])
            self.assertIs(authority.validate_parent(cap,stage='preparing'),cap)
            with patch.object(authority.time,'monotonic',return_value=201),self.assertRaises(p.ProtocolError):cap.guard()
            with patch.object(prep.platform,'source',return_value={**data.SOURCE,'revision':'f'*40}),\
                 self.assertRaises(p.ProtocolError):cap.guard()
            with patch.object(original.OriginalObserver,'observe',return_value={**observation,'extra':True}),\
                 self.assertRaises(p.ProtocolError):cap.guard()
            clock=[100.0]
            def delayed_source(name,*,deadline):self.assertEqual(deadline,200.0);clock[0]=201.0;return files[name]
            with patch.object(authority.time,'monotonic',side_effect=lambda:clock[0]),\
                 patch.object(prep,'public_source',side_effect=delayed_source),\
                 self.assertRaises(p.ProtocolError):cap.guard()
            changed=cap.expected_installed;changed['observation']['identities'].clear()
            self.assertEqual(cap.expected_installed,expected)
            cap._abort_prelaunch();self.assertEqual(self.active,[])
            with self.assertRaises(p.ProtocolError):cap.guard()

    def test_complete_prefixture_preparation_uses_real_profile_store_inventory_and_cap(self):
        import witness_root_daemon as daemon
        import witness_docker_native as native
        import witness_legacy as legacy
        import witness_parent_store as store
        import witness_parent_preflight as preflight
        source_root=Path(prep.__file__).resolve().parents[3]
        names=set(prep.execution_paths())
        files={name:(source_root/name).read_bytes() for name in names}
        inventory=engine.build_inventory(data.SOURCE,
            execution_files={name:p.digest(raw) for name,raw in files.items()},
            git_blobs={name:engine.blob_oid(raw,object_format='sha1') for name,raw in files.items()},object_format='sha1')
        spec=self.example['expected']['original'];seen=self.example['guard']
        observation={key:seen[key] for key in ('identities','protected')}
        observation['preservation']={'journal_sha256':spec['journal_sha256'],
            'identities_sha256':spec['identities_sha256'],
            'protected_sha256':p.digest(p.canonical(seen['protected']))}
        root=self.root/'.tmp/w-0123456789abcdef'
        observed,raws,_=preflight_fixture.model(root)
        def safe(path,*,deadline=None):
            return SimpleNamespace(st_dev=7,st_ino=100 if path==root.parent else 200)
        def daemon_init(instance,*,deadline):
            instance.deadline=deadline;instance.identity=('/synthetic/daemon.sock',8,9,os.getuid())
        patches=(
            patch.object(__import__('witness_broker_quarantine'),'ROOT',self.root),
            patch.object(prep.platform,'binary_pins'),patch.object(prep.platform,'ports'),
             patch.object(prep.platform,'command',return_value=b'synthetic memory'),
             patch.object(prep.platform,'memory_bytes'),
             patch.object(prep.platform,'source',return_value=data.SOURCE),
             patch.object(prep,'anchored_source',return_value=(data.SOURCE,inventory,files)),
             patch.object(prep,'public_source',side_effect=lambda name,**_:files[name]),
             patch.object(original.OriginalObserver,'observe',return_value=observation),
             patch.object(original.OriginalObserver,'preservation_spec',return_value=spec),
             patch.object(daemon.Daemon,'__init__',daemon_init),
             patch.object(daemon.Daemon,'image_pins'),
             patch.object(daemon.Daemon,'inventory',return_value={'containers':[],'networks':[],'volumes':[]}),
             patch.object(daemon.Daemon,'preflight_raw',return_value=tuple(raws.values())),
             patch.object(daemon.Daemon,'socket_identity',return_value=('/synthetic/daemon.sock',8,9,os.getuid())),
             patch.object(preflight,'observe_disks',return_value=observed['storage']),
             patch.object(preflight,'_safe_directory',side_effect=safe),
             patch.object(native,'context',return_value=object()),
             patch.object(legacy,'revalidate_originals'),
             patch.object(prep.f,'WORKDIR',self.root/'.tmp/workdir'))
        with ExitStack() as effects:
            for effect in patches:effects.enter_context(effect)

            cap=prep.prepare_prefixture(root)
            self.assertEqual(self.active,['controller','preview','witness'])
            self.assertIs(authority.validate_parent(cap,stage='prepared'),cap)
            self.assertFalse(root.exists());self.assertEqual(cap.source_reader('package.json'),files['package.json'])
            before,ref=store.read_stage(root,'before')
            self.assertEqual(ref,cap.before_ref);self.assertEqual(before,cap.before)
            self.assertEqual(before['expected_installed']['preservation'],{'version':2,'epoch':'prefixture','original':spec})
            self.assertEqual(before['source_refs'].keys(),files.keys())
            cap._abort_prelaunch();self.assertEqual(self.active,[])
            next_root=root.with_name('w-fedcba9876543210');low=deepcopy(observed['storage'])
            low['roots'][0]['requested_root']=str(next_root)
            free=preflight.STORAGE['prelaunch_minimum_free_bytes']-1
            low['filesystems'][0].update(frsize=1,bavail=free,free_bytes=free)
            with patch.object(preflight,'observe_disks',return_value=low),\
                 patch.object(store,'_write',side_effect=AssertionError('NO_STORE_WRITE_BEFORE_HEADROOM')),\
                 self.assertRaises(p.ProtocolError) as raised:prep.prepare_prefixture(next_root)
            self.assertEqual(raised.exception.code,'LIMIT');self.assertEqual(self.active,[])


class PublicSourceDeadlines(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory(prefix='ps-',dir='/private/tmp');self.addCleanup(temp.cleanup)
        self.root=Path(temp.name);self.path=self.root/'package.json';self.path.write_bytes(b'fixed public')
        patched=patch.object(prep.f,'ROOT',self.root);patched.start();self.addCleanup(patched.stop)

    def test_expired_entry_and_ancestor_crossing_never_opens(self):
        now=[601.0];actual=Path.lstat
        with patch.object(prep.time,'monotonic',side_effect=lambda:now[0]),patch.object(os,'open') as opened:
            with self.assertRaises(p.ProtocolError):prep.public_source('package.json',deadline=600.0)
            opened.assert_not_called()
        now[0]=599.9
        def checked(path,*args,**kwargs):
            info=actual(path,*args,**kwargs)
            if path==self.root:now[0]=601.0
            return info
        with patch.object(prep.time,'monotonic',side_effect=lambda:now[0]),patch.object(Path,'lstat',checked),patch.object(os,'open') as opened:
            with self.assertRaises(p.ProtocolError):prep.public_source('package.json',deadline=600.0)
            opened.assert_not_called()

    def test_actual_open_crossing_has_no_read(self):
        now=[599.9];actual=os.open;fdopen=os.fdopen;reads=[];handles=[]
        def opened(path,flags,*args,**kwargs):
            self.assertTrue(flags&os.O_NONBLOCK);fd=actual(path,flags,*args,**kwargs);now[0]=601.0;return fd
        def stream(fd,*args,**kwargs):
            value=fdopen(fd,*args,**kwargs);handles.append(value)
            class Watched:
                def __enter__(self):return self
                def __exit__(self,*exc):return value.__exit__(*exc)
                def fileno(self):return value.fileno()
                def read(self,*args):reads.append(True);return value.read(*args)
            return Watched()
        with patch.object(prep.time,'monotonic',side_effect=lambda:now[0]),patch.object(os,'open',side_effect=opened),patch.object(os,'fdopen',side_effect=stream):
            with self.assertRaises(p.ProtocolError):prep.public_source('package.json',deadline=600.0)
        self.assertEqual(reads,[]);self.assertTrue(handles[0].closed)

if __name__=='__main__':unittest.main(verbosity=2)
