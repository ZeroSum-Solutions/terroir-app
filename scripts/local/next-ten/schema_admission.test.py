"""Minted lifetime tests patch the establishment boundary; no admission proof claimed."""
from contextlib import contextmanager,ExitStack
from copy import deepcopy
import importlib.util
import fcntl
import os
from pathlib import Path
import subprocess
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import schema_admission as s
import admission_evidence as evidence
import witness_broker_quarantine as q
import witness_commands as commands
import witness_profile as profile_source
from witness_launch import PYTHON
REAL_ESTABLISH=s._establish
REAL_PROTECTED=s._protected

spec=importlib.util.spec_from_file_location('scope_binding_fixture',Path(__file__).with_name('witness_admission.test.py'))
f=importlib.util.module_from_spec(spec);spec.loader.exec_module(f)


class Scope(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(dir='/private/tmp');self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name).resolve();(self.root/'.tmp').mkdir(mode=0o700)
        self.work=self.root/'.tmp/work';self.work.mkdir(mode=0o700);self.events=[];self.children=[]
        self.stack=ExitStack();self.addCleanup(self.stack.close);self.addCleanup(self.reap)
        self.value,_=f.fixture()
        self.value['witness']['path']=str(self.root/'.tmp/w-0123456789abcdef/conformance.json')
        self.manifest=dict(migrations=self.value['migrations'])
        self.paths=dict(binding=self.root/'goal/type-generation-schema.json',manifest=self.root/'goal/runtime-manifest.json')
        self.raw={self.paths['binding']:s.p.canonical(self.value),self.paths['manifest']:s.p.canonical(self.manifest)}
        (self.root/'goal').mkdir(mode=0o700)
        for path,body in self.raw.items():path.write_bytes(body);path.chmod(0o600)
        (self.root/'.tmp/next-ten-witness-publication.lock').touch(mode=0o600)
        self.protected=dict(ids=dict(containers=[],networks=[],volumes=[]),containers={},networks={},volumes={})
        self.facts=dict(kind='prefixture',protected=self.protected,target=commands.Target('123'),trusted={},origin_bundle={})
        @contextmanager
        def lease(name,*,deadline=None):
            q.assert_clear(self.root,deadline=deadline);self.events.append('enter:'+name)
            path=self.root/'.tmp'/('next-ten-20261014-'+name+'.lock')
            with os.fdopen(os.open(path,os.O_RDWR|os.O_CREAT|os.O_NOFOLLOW,0o600),'a') as stream:
                fcntl.flock(stream,fcntl.LOCK_EX|fcntl.LOCK_NB)
                try:yield stream
                finally:
                    for child in self.children:self.assertTrue(q._absent(child),'owned capture must finish before lease exit')
                    self.events.append('exit:'+name)
        contract=SimpleNamespace(MANIFEST=self.paths['manifest'],regular=lambda path,*_,**kw:self.raw[path],source_file=lambda _:self.fail('no Source read before real authority'),manifest=lambda *_,**kw:deepcopy(self.manifest))
        profile=SimpleNamespace(ROOT=self.root,WORK=self.work,lease=lease,validate=lambda **kw:None)
        self.c=SimpleNamespace(GOAL=self.root/'goal',types=SimpleNamespace(c=contract,SCHEMA_BINDING=self.paths['binding']),
            f=SimpleNamespace(p=profile,r=SimpleNamespace(owned=lambda **kw:dict(identities=f.IDS))))
        self.stack.enter_context(patch.object(q,'ROOT',self.root))
        self.stack.enter_context(patch.object(profile_source,'ROOT',self.root))
        self.stack.enter_context(patch.object(s,'_legacy',return_value=self.c))
        self.source=self.stack.enter_context(patch.object(s.platform,'source',return_value=f.SOURCE))
        self.stack.enter_context(patch.object(s,'_protected',return_value=self.protected))
        self.establish=self.stack.enter_context(patch.object(s,'_establish',side_effect=lambda **_:deepcopy(self.facts)))
    def reap(self):
        for child in self.children:
            if child.poll() is None:child.kill()
            child.wait(timeout=3)
            for stream in (child.stdin,child.stdout,child.stderr):
                if stream is not None and not stream.closed:stream.close()
    def ready(self):
        self.value['epoch']='ready';self.raw[self.paths['binding']]=s.p.canonical(self.value);self.facts['kind']='ready'
        self.paths['binding'].write_bytes(self.raw[self.paths['binding']])
    def bind(self,context,challenge='a'*32):
        return context.bind_run(evidence.run_binding(purpose=context.purpose,
            criterion='C1' if context.purpose in ('auth','browser') else 'check',challenge=challenge))
    def test_auth_scope_owns_controller_and_witness_never_preview(self):
        self.ready()
        with s.entry_scope(purpose='auth') as context:
            self.bind(context)
            self.assertEqual(self.events,['enter:controller','enter:witness']);s.validate_ready(context)
            self.assertTrue(context.root.is_relative_to(self.work));self.assertEqual(context.root.stat().st_mode&0o777,0o700)
        self.assertEqual(self.events[-2:],['exit:witness','exit:controller'])
    def test_other_entry_scopes_own_three_leases_in_fixed_order(self):
        for purpose in ('types','fixture'):
            self.events.clear()
            with s.entry_scope(purpose=purpose):self.assertEqual(self.events,['enter:controller','enter:preview','enter:witness'])
            self.assertEqual(self.events[-3:],['exit:witness','exit:preview','exit:controller'])
    def test_bootstrap_owns_preview_under_effective04_policy(self):
        with s.entry_scope(purpose='bootstrap'):
            self.assertEqual(self.events,['enter:controller','enter:preview','enter:witness'])
        self.assertEqual(self.events[-3:],['exit:witness','exit:preview','exit:controller'])
    def test_bootstrap_original_root_deadline_reaches_same_three_plus_sh(self):
        deadline=s.time.monotonic()+30
        with s.entry_scope(purpose='bootstrap',deadline=deadline) as scope:
            held=s.require_three_custody(scope)
            self.assertEqual(scope.deadline,deadline);self.assertEqual(held.deadline,deadline)
            self.assertIs(scope._stack,held._stack)
            self.assertEqual(tuple(held._leases),('controller','preview','witness'))
            self.assertFalse(held._visibility._write)
            self.assertEqual(self.establish.call_args.kwargs['deadline'],deadline)
    def test_browser_requires_ready_and_owns_controller_witness_without_preview(self):
        with self.assertRaises(ValueError):s.entry_scope(purpose='browser')
        self.events.clear();self.ready()
        with s.entry_scope(purpose='browser') as context:
            self.assertEqual(self.events,['enter:controller','enter:witness']);s.validate_ready(context)
            import bootstrap
            with patch.object(bootstrap.t,'schema',return_value=s),patch.object(bootstrap.c,'regular') as read,self.assertRaises(ValueError):
                bootstrap.Bootstrap(f.SOURCE,self.manifest,dict(identities=f.IDS),duration=30,scope=context)
            read.assert_not_called()
        self.assertEqual(self.events[-2:],['exit:witness','exit:controller'])
    def test_metadata_guard_tighter_bound_reaches_each_concrete_leaf(self):
        with s.entry_scope(purpose='types') as context:
            original=context.deadline;tighter=original-300
            with patch.object(self.c.f.r,'owned',return_value=dict(identities=f.IDS)) as owned,patch.object(self.c.types.c,'regular',side_effect=lambda path,*_,**kw:self.raw[path]) as regular:
                self.source.reset_mock();s._protected.reset_mock()
                self.assertIs(context.guard_metadata(deadline=tighter),context)
                self.source.assert_called_once_with(deadline=tighter)
                owned.assert_called_once_with(deadline=tighter)
                self.assertEqual(s._protected.call_args.kwargs['deadline'],tighter)
                self.assertEqual([call.kwargs['deadline'] for call in regular.call_args_list],[tighter,tighter])
                self.assertEqual(context.deadline,original)
                self.source.reset_mock();context.guard_metadata(deadline=original+300)
                self.source.assert_called_once_with(deadline=original)
    def test_metadata_guard_invalid_bound_refuses_before_source_io(self):
        with s.entry_scope(purpose='types') as context:
            for deadline in (True,123,float('nan'),float('inf'),0.0):
                self.source.reset_mock()
                with self.subTest(deadline=deadline),self.assertRaises(ValueError):context.guard_metadata(deadline=deadline)
                self.source.assert_not_called()
    def test_forged_equal_fields_and_closed_context_refuse(self):
        with s.entry_scope(purpose='types') as context:
            with self.assertRaises(ValueError):s.validate_scope(SimpleNamespace(**context.__dict__))
            out=context.source;out['revision']='f'*40;self.assertEqual(context.source,f.SOURCE)
            for key in ('window','root','deadline','purpose'):
                with self.subTest(key=key),self.assertRaises(AttributeError):setattr(context,key,'forged')
        self.source.reset_mock()
        with self.assertRaises(ValueError):context.guard()
        self.source.assert_not_called()
    def test_failed_establishment_releases_all_leases_without_creating_marker(self):
        self.establish.side_effect=ValueError('actual proof refused')
        with self.assertRaises(ValueError):s.entry_scope(purpose='types')
        self.assertEqual(self.events[-3:],['exit:witness','exit:preview','exit:controller'])
        self.assertFalse((self.root/'.tmp'/q.COMPLETION_NAME).exists())
    def test_auth_prefixture_and_unminted_completion_path_refuse(self):
        with self.assertRaises(ValueError):s.entry_scope(purpose='auth')
        with self.assertRaises(ValueError):s.entry_scope(purpose='completion')
        self.establish.assert_not_called()
    def test_scope_admission_exact_source_target_and_final_source_drift(self):
        with s.entry_scope(purpose='types') as context:
            self.assertEqual(context.admit(f.SOURCE,dict(identities=f.IDS))[0],self.value)
            with self.assertRaises(ValueError):context.admit({**f.SOURCE,'revision':'c'*40},dict(identities=f.IDS))
            with self.assertRaises(ValueError):context.admit(f.SOURCE,dict(identities={}))
            self.source.return_value={**f.SOURCE,'revision':'d'*40}
            with self.assertRaises(ValueError):context.guard_metadata()
    def test_close_does_not_claim_source_clean_after_legitimate_types_write(self):
        context=s.entry_scope(purpose='types');self.source.side_effect=AssertionError('no postwrite source claim')
        context.close();self.assertEqual(self.events[-3:],['exit:witness','exit:preview','exit:controller'])
    def test_readonly_actual_child_cleanup_precedes_every_lease_release(self):
        self.ready();context=s.entry_scope(purpose='auth')
        child=subprocess.Popen([PYTHON,'-I','-B','-c','import sys;sys.stdin.buffer.read()'],stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,stderr=subprocess.PIPE,start_new_session=True,
            env={'PATH':'/usr/bin','HOME':str(self.root),'LANG':'C'})
        self.children.append(child);context.readonly.register(child);context.readonly.before_go(child)
        context.close();self.assertTrue(q._absent(child));self.assertEqual(self.events[-2:],['exit:witness','exit:controller'])
    def test_completion_marker_begins_after_last_lease_and_closes_before_release(self):
        sources={'scripts/local/next-ten/schema_admission.py':'a'*64}
        self.facts.update(kind='completion',trusted=dict(completion_sources=sources))
        with s.admit_completion(f.SOURCE,dict(identities=f.IDS),completion_sources=sources) as context:
            self.assertEqual(self.events,['enter:controller','enter:preview','enter:witness'])
            s.validate_completion(context);self.assertTrue((self.root/'.tmp'/q.COMPLETION_NAME).exists())
            self.assertEqual(self.establish.call_args.kwargs['completion_sources'],sources)
        self.assertFalse((self.root/'.tmp'/q.COMPLETION_NAME).exists())
    def test_missing_real_root_parent_authority_refuses_before_any_callback(self):
        error=ModuleNotFoundError('synthetic absent');error.name='witness_parent_authority'
        with patch.object(s.importlib,'import_module',side_effect=error),self.assertRaisesRegex(ValueError,'UNSUPPORTED'):
            REAL_ESTABLISH(purpose='types',source=f.SOURCE,state=dict(identities=f.IDS),value=self.value,
                manifest=self.manifest,c=self.c,deadline=s.time.monotonic()+600,completion_sources=None)
    def test_registered_id_validation_precedes_runtime_calls(self):
        runtime=SimpleNamespace(data=lambda _:self.fail('no option/string may reach Docker'))
        for bad in (['--help'],['same','same'],'not-list'):
            with self.subTest(bad=bad),self.assertRaises(ValueError):REAL_PROTECTED(runtime,
                dict(containers=bad,networks=[],volumes=[]))
    def test_each_capture_mints_distinct_live_window_under_same_held_leases(self):
        import fixture_completion_v2_root as ready
        self.ready();seen=[]
        def capture(window):
            s.validate_ready(window);window.guard_metadata();seen.append(window)
            self.assertEqual(window.readonly,context.readonly)
            self.assertEqual(window.root,self.work/('admission-'+window.window))
            self.assertNotEqual(window.window,context.window)
            with self.assertRaises(ValueError):s.validate_ready(SimpleNamespace(**window.__dict__))
            return {'synthetic':'parsed'},dict(path=str(window.root/'ready-guard.json'),sha256='c'*64)
        with s.entry_scope(purpose='auth') as context,patch.object(ready,'capture_ready_guard',side_effect=capture):
            self.bind(context)
            first=context.capture_ready(phase='before');second=context.capture_ready(phase='after')
            self.assertNotEqual(first[1]['path'],second[1]['path'])
            self.assertEqual(len(context.ready_guards),2)
            self.assertEqual(self.events,['enter:controller','enter:witness'])
            for window in seen:
                with self.assertRaises(ValueError):window.guard_metadata()
            guards=context.ready_guards;guards.clear();self.assertEqual(len(context.ready_guards),2)
        self.assertEqual(self.events[-2:],['exit:witness','exit:controller'])
    def test_private_ready_window_origin_uses_same_validated_parent_contract(self):
        import fixture_completion_v2_root as ready
        self.ready();captured=[];private=object()
        with s.entry_scope(purpose='auth') as context:
            self.bind(context)
            # Explicit metadata model: genuine scope/window registry remains real.
            context._origin_private=private;context._facts['trusted']={'prerequisites':{}}
            def capture(window):
                self.assertIs(window._c,context._c);captured.append(window)
                with patch.object(s.witness,'verify_origin_private',return_value={'verified':'model'}) as verify,\
                        patch.object(context,'guard_metadata',return_value=context):
                    self.assertEqual(s.verify_origin_context(window),{'verified':'model'})
                    self.assertIs(verify.call_args.kwargs['source_reader'],context._c.types.c.source_file)
                return {},dict(path=str(window.root/'ready-guard.json'),sha256='c'*64)
            with patch.object(context,'guard_metadata',return_value=context),\
                    patch.object(ready,'capture_ready_guard',side_effect=capture):
                context.capture_ready(phase='before')
            context._origin_private=None
            with self.assertRaises(s.p.ProtocolError):_ = captured[0]._c
        with self.assertRaises(s.p.ProtocolError):s.ReadyWindow._c.fget(SimpleNamespace(_parent=context))

    def test_capture_failure_closes_window_and_does_not_publish_guard(self):
        import fixture_completion_v2_root as ready
        self.ready();seen=[]
        def failed(window):seen.append(window);raise ValueError('capture refused')
        with s.entry_scope(purpose='auth') as context,patch.object(ready,'capture_ready_guard',side_effect=failed):
            self.bind(context)
            with self.assertRaisesRegex(ValueError,'capture refused'):context.capture_ready(phase='before')
            self.assertEqual(context.ready_guards,[])
            with self.assertRaises(ValueError):s.validate_ready(seen[0])
            with self.assertRaises(ValueError):context.capture_ready(phase='before')
            with self.assertRaises(ValueError):context.capture_ready(phase='after')
    def test_unbound_rebound_or_out_of_order_capture_refuses_before_adapter(self):
        import fixture_completion_v2_root as ready
        self.ready()
        with s.entry_scope(purpose='auth') as context,patch.object(ready,'capture_ready_guard') as call:
            with self.assertRaises(ValueError):context.capture_ready(phase='before')
            self.bind(context)
            with self.assertRaises(ValueError):self.bind(context,'b'*32)
            with self.assertRaises(ValueError):context.capture_ready(phase='after')
            self.assertEqual(context.ready_guards,[]);call.assert_not_called()


class ConsumerBoundaries(unittest.TestCase):
    def test_completion_reconstruction_requires_identical_consumed_current_bytes(self):
        raw=b'fixed public completion consumer Source';name='scripts/local/next-ten/fixture_completion_v2.py'
        expected=dict(completion_sources={name:s.p.digest(raw)})
        s._current_completion_sources(expected,lambda path:raw)
        with self.assertRaisesRegex(ValueError,'SOURCE'):s._current_completion_sources(expected,lambda path:b'changed semantic Source')
        calls=[];bad=dict(completion_sources={'.tmp/status.json':'0'*64})
        with self.assertRaises(ValueError):s._current_completion_sources(bad,lambda path:calls.append(path))
        self.assertEqual(calls,[])
    def test_current_origin_entry_runs_real_fixed_path_guard_before_any_reader(self):
        import witness_ready_test_data as fx
        value=fx.example();source=__import__('unittest').mock.Mock();reader=__import__('unittest').mock.Mock()
        fake=SimpleNamespace(types=SimpleNamespace(c=SimpleNamespace(source_file=source)))
        import admission_evidence
        with patch.object(s,'_legacy',return_value=fake),patch.object(admission_evidence,'private_reader',reader),self.assertRaisesRegex(ValueError,'PATH'):
            s.verify_origin_current(value['origin'],expected=value['expected'],identities=value['guard']['identities'],target=commands.Target('123'))
        source.assert_not_called();reader.assert_not_called()


class OriginalDeadlineOpening(unittest.TestCase):
    def test_original_completion_deadline_refuses_before_any_legacy_or_open(self):
        with patch.object(s.time,'monotonic',return_value=601.0),patch.object(s,'_legacy',side_effect=AssertionError('NO_RENEWED_OPEN')):
            with self.assertRaises(s.p.ProtocolError):s._open(purpose='completion',completion_sources={},deadline=600.0)
            with self.assertRaises(s.p.ProtocolError):s.admit_completion({}, {},completion_sources={},deadline=600.0)

    def test_slow_first_lease_cannot_open_second_or_refresh600(self):
        clock=[599.9];seen=[]
        spec=importlib.util.spec_from_file_location('opening_deadline_fixture',
            Path(__file__).with_name('witness_opening_read.test.py'))
        module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
        fixture=module.Custody();fixture.setUp();self.addCleanup(fixture.doCleanups)
        original=fixture.c.f.p.lease
        @contextmanager
        def lease(name,*,deadline=None):
            with original(name,deadline=deadline) as stream:
                seen.append((name,deadline));clock[0]=601.0;yield stream
        with patch.object(s.time,'monotonic',side_effect=lambda:clock[0]),patch.object(fixture.c.f.p,'lease',lease):
            with self.assertRaises(s.p.ProtocolError):s._open(purpose='completion',completion_sources={},deadline=600.0)
        self.assertEqual(seen,[('controller',600.0)])

if __name__=='__main__':unittest.main(verbosity=2)
