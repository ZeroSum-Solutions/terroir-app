#!/usr/bin/env python3
"""Pure JSON/private-temp artifact tests; no witness, process or runtime."""
import importlib.util
import inspect
import json
import math
import os
import stat
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

PATH = Path(__file__).with_name('witness_protocol.py')
spec = importlib.util.spec_from_file_location('witness_protocol_tested', PATH)
p = importlib.util.module_from_spec(spec); spec.loader.exec_module(p)


def source(): return {'revision': 'a' * 40, 'tree_sha256': 'b' * 64, 'committed': True, 'revision_role': 'exact-committed-source'}
def binding(): return {'version': 1, 'attempt_id': 'a' * 32, 'challenge': 'b' * 32, 'source': source(), **{key: 'c' * 64 for key in ('profile_sha256', 'manifest_sha256', 'installed_identity_sha256', 'protected_inventory_sha256')}}
def resources(): return {'project': p.PROJECT, 'db_container': '1' * 64, 'network': '2' * 64, 'volume': p.VOLUME, 'jobs': ['3' * 64, '4' * 64]}
def ref(): return {'path': '/new-attempt/input.json', 'sha256': 'a' * 64}


class Protocol(unittest.TestCase):
    def test_catalog_capture_v2_has_explicit_epoch_and_unchanged_role_guards(self):
        base=dict(version=2,epoch='ready',binding=binding(),cluster='witness',stage='W123',
            resources=resources(),query_sha256='a'*64,field_manifest_sha256='b'*64,
            raw_catalog=ref(),command_receipt=ref())
        self.assertEqual(p.decode(p.canonical(base),'CatalogCaptureV2'),base)
        for changed in ({'version':1},{'version':True},{'epoch':'other'},{'stage':'I0'},
                        {'resources':{}},{'cluster':'installed'}):
            with self.subTest(changed=changed),self.assertRaises(p.ProtocolError):
                p.validate_record('CatalogCaptureV2',{**base,**changed})
        for key in ('epoch','raw_catalog','command_receipt'):
            bad=dict(base);bad.pop(key)
            with self.assertRaises(p.ProtocolError):p.validate_record('CatalogCaptureV2',bad)
        with self.assertRaises(p.ProtocolError):p.validate_record('CatalogCapture',base)

    def test_canonical_exact_contract_bytes_and_fresh_validated_records(self):
        self.assertEqual(p.canonical({'z': '\u00e9', 'a': [True, 1, None]}), b'{"a":[true,1,null],"z":"\\u00e9"}\n')
        original = binding(); checked = p.decode(p.canonical(original), 'Binding')
        self.assertEqual(original, checked); checked['source']['revision'] = 'f' * 40
        self.assertEqual(original['source']['revision'], 'a' * 40)
        p.validate_binding(binding(), binding())

    def test_duplicate_nonfinite_utf8_depth_size_and_unknown_schema_refusals(self):
        for raw, code in [(b'{"x":1,"x":2}', 'JSON_DUPLICATE'), (b'{"source":{"x":1,"x":2}}', 'JSON_DUPLICATE'), (b'{"x":NaN}', 'JSON_NONFINITE'), (b'{"x":Infinity}', 'JSON_NONFINITE'), (b'\xff', 'JSON_INVALID'), (b'{', 'JSON_INVALID'), (b'{}' * (p.MAX_BYTES // 2 + 1), 'LIMIT')]:
            with self.subTest(code=code), self.assertRaises(p.ProtocolError) as caught: p.decode(raw, 'Source')
            self.assertEqual(caught.exception.code, code)
        for invalid in (float('nan'), float('inf'), {'a': float('-inf')}):
            with self.assertRaises(p.ProtocolError): p.canonical(invalid)
        nested = None
        for _ in range(p.MAX_DEPTH + 2): nested = [nested]
        with self.assertRaises(p.ProtocolError): p.canonical(nested)
        for schema in ('foreign', {}, None):
            with self.assertRaises(p.ProtocolError): p.decode(b'{}', schema)

    def test_strict_primitives_shapes_hashes_binding_and_no_boolean_integer_admission(self):
        for actual in (True, False, 1.0, '1', None):
            with self.subTest(actual=type(actual).__name__), self.assertRaises(p.ProtocolError): p.integer(actual)
        for mutate in (lambda v: v.update(extra=True), lambda v: v.pop('challenge'), lambda v: v.update(version=True), lambda v: v.update(attempt_id='b' * 32), lambda v: v['source'].update(committed=False), lambda v: v['source'].update(revision_role='HEAD-context-only'), lambda v: v.update(profile_sha256='F' * 64)):
            value = binding(); mutate(value)
            with self.assertRaises(p.ProtocolError): p.validate_record('Binding', value)
        changed = binding(); changed['challenge'] = 'd' * 32
        with self.assertRaises(p.ProtocolError): p.validate_binding(binding(), changed)
        for value in ({'classid': True, 'objid': 10, 'objsubid': 0}, {'classid': 1, 'objid': 0, 'objsubid': 0}):
            with self.assertRaises(p.ProtocolError): p.validate_record('ObjectAddress', value)

    def test_resource_identity_alias_foreign_project_and_incomplete_helpers_refuse(self):
        self.assertEqual(p.validate_resources(resources(), protected=['9' * 64]), resources())
        for mutate in (lambda r: r.update(project='old-project'), lambda r: r.update(network=r['db_container']), lambda r: r.update(jobs=['3' * 64]), lambda r: r.update(jobs=['3' * 64] * 2), lambda r: r.update(volume='foreign-volume'), lambda r: r.update(db_container='container-name')):
            value = resources(); mutate(value)
            with self.assertRaises(p.ProtocolError): p.validate_record('ResourceIds', value)
        for alias in ['1' * 64, '2' * 64, '3' * 64, p.VOLUME]:
            with self.assertRaises(p.ProtocolError): p.validate_resources(resources(), protected=[alias])

    def test_check_recomputes_typed_equality_and_raw_catalog_exact_envelope(self):
        value = {'id': 'private.scope_visible', 'input_sha256s': ['a' * 64], 'actual': True, 'expected': 1, 'equal': True}
        with self.assertRaises(p.ProtocolError): p.validate_record('Check', value)
        value['equal'] = False; p.validate_record('Check', value)
        raw = {'version': 1, 'server': {'version_num': 170006, 'version': 'synthetic PG17 fixture', 'encoding': 'UTF8', 'integer_datetimes': True}, 'scope': ['auth', 'public', 'scope_internal', 'stock_internal', 'storage'], 'catalog_fields': {'pg_class': {'oid': 1259, 'columns': ['oid', 'relname']}}, 'rows': [{'catalog': 'pg_class', 'values': {'oid': 123, 'relname': 'quoted.name'}}], 'installation': [{'role_name': 'PUBLIC', 'is_grantable': False}]}
        self.assertEqual(p.decode(p.canonical(raw), 'RawCatalog'), raw)
        for key, value in [('scope', list(reversed(raw['scope']))), ('version', True), ('extra', True)]:
            with self.assertRaises(p.ProtocolError): p.validate_record('RawCatalog', {**raw, key: value})
        self.assertEqual(p.validate_record('QualifiedKey', ['relation', 'quoted.schema', 'quoted.name', 'r']), ['relation', 'quoted.schema', 'quoted.name', 'r'])
        with self.assertRaises(p.ProtocolError): p.validate_record('QualifiedKey', ['arbitrary_sql', 'SELECT true'])

    def test_explicit_root_exclusive_private_artifacts_and_fixed_name_ids(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve(); artifact = p.write_new(root, 'profile', b'raw\x00binary')
            self.assertEqual(p.read_ref(artifact, root=root, limit=100), b'raw\x00binary')
            self.assertEqual((root / 'profile.json').stat().st_mode & 0o777, 0o600)
            job = p.write_new(root, 'job:storage:logs', b'bounded job log'); self.assertEqual(p.read_ref(job, root=root, limit=100), b'bounded job log')
            for name in ('../escape', '/absolute', 'foreign', {}):
                with self.assertRaises(p.ProtocolError): p.write_new(root, name, b'new')
            with self.assertRaises(p.ProtocolError) as caught: p.write_new(root, 'profile', b'replace')
            self.assertEqual(caught.exception.code, 'EXISTS')
            with self.assertRaises(p.ProtocolError): p.read_ref({**artifact, 'sha256': '0' * 64}, root=root, limit=100)
            with self.assertRaises(p.ProtocolError): p.read_ref(artifact, root=root, limit=1)
            with self.assertRaises(p.ProtocolError): p.read_ref(artifact, root=root, limit=True)
        self.assertIs(inspect.signature(p.read_ref).parameters['root'].default, inspect.Parameter.empty)

    def test_artifact_retention_syncs_file_then_directory_and_refuses_directory_sync_failure(self):
        sync=os.fsync
        for fail in (False,True):
            seen=[]
            def checked(fd):
                directory=stat.S_ISDIR(os.fstat(fd).st_mode);seen.append(directory)
                if directory and fail:raise OSError('synthetic directory sync failure')
                return sync(fd)
            with self.subTest(fail=fail),tempfile.TemporaryDirectory() as tmp,patch.object(p.os,'fsync',side_effect=checked):
                root=Path(tmp).resolve()
                if fail:
                    with self.assertRaises(p.ProtocolError) as caught:p.write_new(root,'profile',b'new')
                    self.assertEqual(caught.exception.code,'IO')
                else:self.assertEqual(p.read_ref(p.write_new(root,'profile',b'new'),root=root,limit=100),b'new')
                self.assertEqual(seen,[False,True])

    def test_foreign_root_linked_parents_hardlinks_permissions_and_unknown_ref_keys_refuse(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve(); artifact = p.write_new(root, 'profile', b'owned')
            foreign = root / 'foreign'; foreign.mkdir(mode=0o700)
            with self.assertRaises(p.ProtocolError): p.read_ref(artifact, root=foreign, limit=100)
            with self.assertRaises(p.ProtocolError): p.read_ref({**artifact, 'extra': True}, root=root, limit=100)
            original = root / 'profile.json'; link = root / 'linked'; os.link(original, link)
            with self.assertRaises(p.ProtocolError): p.read_ref(artifact, root=root, limit=100)
            link.unlink(); original.chmod(0o644)
            with self.assertRaises(p.ProtocolError): p.read_ref(artifact, root=root, limit=100)
            original.chmod(0o600); alias = root / 'alias'; alias.symlink_to(original)
            with self.assertRaises(p.ProtocolError): p.read_ref({'path': str(alias), 'sha256': p.digest(b'owned')}, root=root, limit=100)
            directory_alias = root / 'directory-alias'; directory_alias.symlink_to(foreign, target_is_directory=True)
            with self.assertRaises(p.ProtocolError): p.write_new(directory_alias, 'profile', b'no')
            root.chmod(0o755)
            try:
                with self.assertRaises(p.ProtocolError): p.read_ref(artifact, root=root, limit=100)
            finally: root.chmod(0o700)

    def test_legacy_goal_and_paths_with_dotdot_nul_or_url_are_not_artifacts(self):
        for value in ('https://foreign/input', '/new/../old/input', '/new/\x00input'):
            with self.assertRaises(p.ProtocolError): p.validate_record('ArtifactRef', {'path': value, 'sha256': 'a' * 64})
        with self.assertRaises(p.ProtocolError): p.validate_root(Path('/Users/zero/.claude/goal-state/terroir-next-ten-20261014/attempts/new'))

    def test_double_slash_anchor_refused_before_any_artifact_io(self):
        for value in ('//new-attempt/input.json', '//Users/zero/.claude/goal-state/terroir-next-ten-20261014/input.json'):
            with self.subTest(value=value), self.assertRaises(p.ProtocolError):
                p.validate_record('ArtifactRef', {'path': value, 'sha256': 'a' * 64})
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve(); artifact = p.write_new(root, 'profile', b'owned')
            double = Path('/' + str(root))
            self.assertEqual(double.anchor, '//')
            with self.assertRaises(p.ProtocolError): p.read_ref({**artifact, 'path': '/' + artifact['path']}, root=double, limit=100)
            with self.assertRaises(p.ProtocolError): p.write_new(double, 'manifest', b'no')
            self.assertFalse((root / 'manifest.json').exists())
        # The forbidden real goal path must be rejected lexically, with no stat.
        with patch.object(Path, 'lstat', side_effect=AssertionError('forbidden path IO')):
            with self.assertRaises(p.ProtocolError): p.validate_root(Path('//Users/zero/.claude/goal-state/terroir-next-ten-20261014'))

    def test_import_does_not_read_artifacts_environment_or_launch_processes(self):
        import subprocess
        with patch('builtins.open', side_effect=AssertionError('artifact IO at import')), patch.object(os, 'open', side_effect=AssertionError('artifact IO at import')), patch.object(os, 'getenv', side_effect=AssertionError('env at import')), patch.object(subprocess, 'Popen', side_effect=AssertionError('process at import')):
            spec = importlib.util.spec_from_file_location('witness_no_io', PATH); module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
        self.assertEqual(module.canonical({'safe': True}), b'{"safe":true}\n')



    def test_present_route_fixed_phase_stage_enums_and_false_claim_fields(self):
        self.assertEqual(len(p.PRESENT_PHASE_IDS),50);self.assertEqual(len(p.PRESENT_STAGES),52)
        self.assertEqual(p.PRESENT_PHASE_IDS[0],'P1_D_0168');self.assertEqual(p.PRESENT_PHASE_IDS[-1],'P5_U_0168')
        self.assertIn('phase:P5_U_0168:receipt.json',p.ARTIFACT_NAMES)
        self.assertIn('capture:W_PRESENT_READBACK',p.ARTIFACT_NAMES)
        step={'phase_id':'P1_D_0168','source_path':'supabase/migrations/down/0168_exact_count_slices.down.sql',
              'source_sha256':'a'*64,'before_capture':ref(),'after_capture':ref(),'command':ref()}
        p.validate_record('PresentLayoutStep',step)
        for mutation in ({'phase_id':'P6_D_0168'},{'phase_id':True},{'extra':False}):
            with self.assertRaises(p.ProtocolError):p.validate_record('PresentLayoutStep',{**step,**mutation})
        report={'version':1,'binding':binding(),'route':'present-layout-conformance','past_execution_proven':False,
                'execution_admission':False,'program_sha256':'a'*64,'source_files':{'scripts/local/next-ten/witness_present_layout.py':'a'*64},
                'standard_layout_sha256':'a'*64,'capture_hashes':[],'checks':[],'terminal_layouts':{},'status':'PASS'}
        p.validate_record('PresentLayoutReport',report)
        for field in ('past_execution_proven','execution_admission'):
            for value in (True,0,None):
                with self.subTest(field=field,value=value),self.assertRaises(p.ProtocolError):p.validate_record('PresentLayoutReport',{**report,field:value})
        # Schema shape alone does not authenticate executions or semantic PASS;
        # replay must require all50 steps and checks from actual bound catalogs.

    def test_v2_inventory_uses_exact_engine_public_paths_and_v1_stays_strict(self):
        import witness_engine as engine
        files={name:'a'*64 for name in ('package.json','pnpm-lock.yaml','tsconfig.json','playwright.config.ts')}
        value={'version':2,'kind':engine.INVENTORY_KIND,'source':source(),'engine_id':engine.ENGINE_ID,
            'object_format':'sha1','engine_files':dict(files),'execution_files':dict(files),
            'git_blobs':{name:'b'*40 for name in files}}
        self.assertEqual(p.decode(p.canonical(value),'SourceInventoryV2'),value)
        # This test's isolated protocol copy and the shared engine module have
        # distinct exception classes. Both must report the same static policy.
        for bad in ('.tmp/status.json','scripts/.hidden/key','package.json/private',
                    './package.json','private/package.json','package.json/../secret'):
            changed={**value,'execution_files':{**files,bad:'a'*64}}
            with self.subTest(path=bad),self.assertRaises((p.ProtocolError,engine.p.ProtocolError)) as caught:
                p.decode(p.canonical(changed),'SourceInventoryV2')
            self.assertEqual(caught.exception.code,'PATH')
        with self.assertRaises(p.ProtocolError):p._source_files(files)


    def test_gateway_v2_requires_epoch_policy_and_three_typed_frame_refs_v1_unchanged(self):
        value=dict(version=2,epoch='ready',binding=binding(),seq=1,at='2026-10-15T00:00:00Z',
            request_id='a'*32,method='HEAD',endpoint_id='ping',request_sha256='a'*64,
            decision='ALLOW',reason_id='VALIDATED',resource_id=None,request_before_sha256='a'*64,
            request_after_sha256='a'*64,response_status=200,response_sha256='b'*64,
            observation={'kind':'inspect','facts':{}},native_policy_sha256='c'*64,
            native_request=ref(),effective_request=ref(),daemon_response=ref())
        self.assertEqual(p.decode(p.canonical(value),'GatewayEventV2'),value)
        for field in ('epoch','native_policy_sha256','native_request','effective_request','daemon_response'):
            bad=dict(value);bad.pop(field)
            with self.subTest(field=field),self.assertRaises(p.ProtocolError):p.validate_record('GatewayEventV2',bad)
        with self.assertRaises(p.ProtocolError):p.validate_record('GatewayEvent',value)
        bad=dict(value,daemon_response=None)
        with self.assertRaises(p.ProtocolError):p.validate_record('GatewayEventV2',bad)
        for stream in ('request','effective','response'):
            self.assertEqual(p.ARTIFACT_NAMES[f'gateway:{stream}:1'],f'gateway-{stream}-00001.raw')

class ReadDeadlines(unittest.TestCase):
    def leaves(self,root,path):
        import verify_contract as contract
        spec=importlib.util.spec_from_file_location('deadline_profile',PATH.parents[1]/'next-ten-profile.py')
        profile=importlib.util.module_from_spec(spec);spec.loader.exec_module(profile)
        ref={'path':str(path),'sha256':p.digest(path.read_bytes())}
        return (('protocol',lambda:p.read_ref(ref,root=root,limit=100,deadline=600.0)),
                ('contract',lambda:contract.regular(path,root,private=True,limit=100,deadline=600.0)),
                ('profile',lambda:profile.regular(path,True,deadline=600.0)))

    def fixture(self):
        temp=tempfile.TemporaryDirectory();self.addCleanup(temp.cleanup)
        root=Path(temp.name).resolve();root.chmod(0o700)
        path=root/'owned';path.write_bytes(b'owned');path.chmod(0o600)
        return root,path

    def test_expired_entry_does_no_open(self):
        root,path=self.fixture()
        for name,read in self.leaves(root,path):
            with self.subTest(leaf=name),patch.object(p.time,'monotonic',return_value=601.0),patch.object(os,'open') as opened:
                with self.assertRaises(ValueError):read()
                opened.assert_not_called()

    def test_expiry_in_actual_open_reads_no_body_and_uses_nonblock(self):
        root,path=self.fixture();actual_open=os.open;actual_fdopen=os.fdopen
        for name,read in self.leaves(root,path):
            now=[599.9];reads=[];flags=[]
            def opened(target,mode,*args,**kwargs):
                fd=actual_open(target,mode,*args,**kwargs);flags.append(mode);now[0]=601.0;return fd
            def stream(fd,*args,**kwargs):
                value=actual_fdopen(fd,*args,**kwargs)
                class Watched:
                    def __enter__(self):return self
                    def __exit__(self,*exc):return value.__exit__(*exc)
                    def fileno(self):return value.fileno()
                    def read(self,*args):reads.append(True);return value.read(*args)
                return Watched()
            with self.subTest(leaf=name),patch.object(p.time,'monotonic',side_effect=lambda:now[0]),patch.object(os,'open',side_effect=opened),patch.object(os,'fdopen',side_effect=stream):
                with self.assertRaises(ValueError):read()
            self.assertEqual(reads,[]);self.assertEqual(len(flags),1)
            self.assertEqual(flags[0]&(os.O_NOFOLLOW|os.O_NONBLOCK),os.O_NOFOLLOW|os.O_NONBLOCK)

    def test_late_body_closes_owned_fd_and_returns_no_result(self):
        root,path=self.fixture();actual_fdopen=os.fdopen
        for name,read in self.leaves(root,path):
            now=[599.9];streams=[]
            def stream(fd,*args,**kwargs):
                value=actual_fdopen(fd,*args,**kwargs);streams.append(value)
                class Watched:
                    def __enter__(self):return self
                    def __exit__(self,*exc):return value.__exit__(*exc)
                    def fileno(self):return value.fileno()
                    def read(self,*args):
                        result=value.read(*args);now[0]=601.0;return result
                return Watched()
            with self.subTest(leaf=name),patch.object(p.time,'monotonic',side_effect=lambda:now[0]),patch.object(os,'fdopen',side_effect=stream):
                with self.assertRaises(ValueError):read()
            self.assertEqual(len(streams),1);self.assertTrue(streams[0].closed)

    def test_ancestor_expiry_never_opens_target(self):
        root,path=self.fixture();now=[599.9];actual=Path.lstat
        def checked(target,*args,**kwargs):
            value=actual(target,*args,**kwargs)
            if target==root:now[0]=601.0
            return value
        ref={'path':str(path),'sha256':p.digest(b'owned')}
        with patch.object(p.time,'monotonic',side_effect=lambda:now[0]),patch.object(Path,'lstat',checked),patch.object(os,'open') as opened:
            with self.assertRaises(p.ProtocolError):p.read_ref(ref,root=root,limit=100,deadline=600.0)
            opened.assert_not_called()

    def test_late_hash_tamper_retains_authenticity_failure(self):
        root,path=self.fixture();ref={'path':str(path),'sha256':p.digest(b'owned')}
        now=[599.9]
        def digest(raw):now[0]=601.0;return '0'*64
        with patch.object(p.time,'monotonic',side_effect=lambda:now[0]),patch.object(p,'digest',side_effect=digest):
            with self.assertRaises(p.ProtocolError) as caught:p.read_ref(ref,root=root,limit=100,deadline=600.0)
        self.assertEqual(caught.exception.code,'HASH')

    def test_fifo_replacement_opens_nonblocking_and_reads_no_content(self):
        root,path=self.fixture();ref={'path':str(path),'sha256':p.digest(b'owned')};actual=os.open
        def replaced(target,flags,*args,**kwargs):
            path.unlink();os.mkfifo(path,0o600);return actual(target,flags,*args,**kwargs)
        with patch.object(p.time,'monotonic',return_value=599.9),patch.object(os,'open',side_effect=replaced),patch.object(os,'fdopen',wraps=os.fdopen):
            with self.assertRaises(p.ProtocolError):p.read_ref(ref,root=root,limit=100,deadline=600.0)

    def test_hash_crossing_deadline_and_default_v1_flags(self):
        root,path=self.fixture();ref={'path':str(path),'sha256':p.digest(b'owned')}
        now=[599.9];actual=p.digest
        def digest(raw):
            result=actual(raw);now[0]=601.0;return result
        with patch.object(p.time,'monotonic',side_effect=lambda:now[0]),patch.object(p,'digest',side_effect=digest):
            with self.assertRaises(p.ProtocolError):p.read_ref(ref,root=root,limit=100,deadline=600.0)
        actual_open=os.open;flags=[]
        def opened(target,mode,*args,**kwargs):flags.append(mode);return actual_open(target,mode,*args,**kwargs)
        with patch.object(os,'open',side_effect=opened):self.assertEqual(p.read_ref(ref,root=root,limit=100),b'owned')
        self.assertEqual(flags,[os.O_RDONLY|os.O_NOFOLLOW])

class ConcretePrivateLeaves(unittest.TestCase):
    def test_actual_marker_readonly_child_fixedstore_and_publication_open_crossing(self):
        import witness_broker_quarantine as q
        import completion_lifetime as lifetime
        import fixture_completion_v2 as completion
        import witness_origin_private as origin
        import witness_launch as launch
        actual_open=os.open;actual_fdopen=os.fdopen
        for kind in ('marker','readonly','child-marker','fixedstore','publication'):
            root,path=ReadDeadlines.fixture(self);temp=root/'.tmp';temp.mkdir(mode=0o700)
            with self.subTest(kind=kind),patch.object(q,'ROOT',root),patch.object(origin.f,'ROOT',root):
                cap=None
                if kind in ('marker','child-marker'):
                    cap=q.begin(root,attempt_root=temp/'w-0123456789abcdef');target=q.NAME
                    info=(temp/q.NAME).stat();directory=temp.stat()
                    expected=dict(dev=info.st_dev,ino=info.st_ino,directory_dev=directory.st_dev,
                        directory_ino=directory.st_ino,sha256=p.digest(cap.raw))
                    read=(lambda:cap.verify_owned(deadline=600.0)) if kind=='marker' else (lambda:origin._child_marker(expected,deadline=600.0))
                elif kind=='readonly':
                    cap=lifetime.readonly(root);target=lifetime.READONLY_NAME
                    read=lambda:lifetime.validate_readonly_identity(cap,deadline=600.0)
                elif kind=='fixedstore':
                    store=completion.FixedStore();store.deadline=600.0;store.root=root;target=root/'original.private'
                    target.write_bytes(b'owned');target.chmod(0o600);read=lambda:store.read('original.private')
                else:target=path.name;read=lambda:launch.private_bytes(path,root,deadline=600.0)
                now=[599.9];reads=[];handles=[]
                def opened(value,flags,*args,**kwargs):
                    fd=actual_open(value,flags,*args,**kwargs)
                    if value==target:self.assertTrue(flags&os.O_NONBLOCK);now[0]=601.0
                    return fd
                def stream(fd,*args,**kwargs):
                    value=actual_fdopen(fd,*args,**kwargs);handles.append(value)
                    class Watched:
                        def __enter__(self):return self
                        def __exit__(self,*exc):return value.__exit__(*exc)
                        def fileno(self):return value.fileno()
                        def read(self,*args):reads.append(True);return value.read(*args)
                    return Watched()
                try:
                    with patch.object(p.time,'monotonic',side_effect=lambda:now[0]),patch.object(os,'open',side_effect=opened),patch.object(os,'fdopen',side_effect=stream):
                        with self.assertRaises(ValueError):read()
                    self.assertEqual(reads,[]);self.assertTrue(all(value.closed for value in handles))
                finally:
                    if cap is not None:
                        if kind=='readonly':cap.finish()
                        elif not cap.closed:cap.close_unknown()

    def test_marker_birth_directory_open_expiry_never_creates_marker(self):
        import witness_broker_quarantine as q
        import completion_lifetime as lifetime
        for kind in ('quarantine','readonly','completion'):
            root,_=ReadDeadlines.fixture(self);temp=root/'.tmp';temp.mkdir(mode=0o700)
            clock=[599.9];actual=os.open;names=[]
            def opened(path,flags,*args,**kwargs):
                names.append(path);fd=actual(path,flags,*args,**kwargs)
                if path==temp:clock[0]=601.0
                return fd
            with self.subTest(kind=kind),patch.object(q,'ROOT',root),patch.object(p.time,'monotonic',side_effect=lambda:clock[0]),patch.object(os,'open',side_effect=opened):
                with self.assertRaises(ValueError):
                    if kind=='quarantine':q.begin(root,attempt_root=temp/'w-0123456789abcdef',deadline=600.0)
                    elif kind=='readonly':lifetime.readonly(root,deadline=600.0)
                    else:lifetime.begin(root,deadline=600.0)
            self.assertEqual(names,[temp]);self.assertEqual(list(temp.iterdir()),[])

if __name__ == '__main__': unittest.main()
