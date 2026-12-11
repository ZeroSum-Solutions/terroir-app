"""Only isolated markers and directly-owned synthetic Python children execute."""
import os
from pathlib import Path
import subprocess
import tempfile
import importlib.util
import time
from types import SimpleNamespace
import unittest
from unittest.mock import Mock,patch
import completion_lifetime as c
import witness_broker_quarantine as q
from witness_launch import PYTHON


class CompletionLifetime(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(dir='/private/tmp');self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name).resolve();(self.root/'.tmp').mkdir(mode=0o700)
        self.patched=patch.object(q,'ROOT',self.root);self.patched.start();self.addCleanup(self.patched.stop)
        self.children=[];self.addCleanup(self.reap)
    def reap(self):
        for child in self.children:
            if child.poll() is None:child.kill()
            child.wait(timeout=3)
            for stream in (child.stdin,child.stdout,child.stderr):
                if stream is not None and not stream.closed:stream.close()
    def child(self):
        child=subprocess.Popen([PYTHON,'-I','-B','-c','import sys;sys.stdin.buffer.read();raise SystemExit(0)'],
            stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,start_new_session=True,
            env={'PATH':'/usr/bin','HOME':str(self.root),'LANG':'C'})
        self.children.append(child);return child
    def stage(self,cap,name):
        child=self.child();cap.register(name,child);cap.before_go(name,child)
        child.communicate(input=b'pure synthetic GO',timeout=3);cap.observed(name,child)
        return child
    def path(self):return self.root/'.tmp'/c.NAME

    def test_private_exclusive_marker_blocks_both_lease_names_without_read(self):
        cap=c.begin(self.root);self.assertEqual(self.path().stat().st_mode&0o777,0o600)
        with patch.object(Path,'read_bytes',side_effect=AssertionError('must not read marker')),self.assertRaisesRegex(ValueError,'RECONCILIATION'):q.assert_clear(self.root)
        with self.assertRaises(ValueError):c.begin(self.root)
        self.assertTrue(cap.finish());q.assert_clear(self.root)
    def test_each_existing_name_including_symlink_blocks(self):
        for name in (q.NAME,c.NAME,c.READONLY_NAME):
            path=self.root/'.tmp'/name;path.symlink_to(self.root/'absent')
            with patch.object(Path,'read_bytes',side_effect=AssertionError('no artifact authority')),self.assertRaises(ValueError):q.assert_clear(self.root)
            path.unlink()
        self.assertFalse((self.root/'absent').exists())
    def test_marker_fsync_failure_precedes_any_child_and_keeps_blocker(self):
        with patch.object(c.os,'fsync',side_effect=OSError('synthetic fsync')),patch.object(c.subprocess,'Popen') as popen,self.assertRaises(OSError):c.begin(self.root)
        popen.assert_not_called()
        with self.assertRaises(ValueError):q.assert_clear(self.root)
    def test_wrong_root_directory_and_forged_closed_capabilities_refuse(self):
        with self.assertRaises(ValueError):c.begin(self.root/'foreign')
        forged=c.Lifetime(root=self.root,directory=-1,inode=(0,0),raw=b'')
        with self.assertRaises(ValueError):forged.confirmed()
        cap=c.begin(self.root);self.assertTrue(cap.finish())
        with self.assertRaises(ValueError):cap.register(c.STAGES[0],object())
        (self.root/'.tmp').chmod(0o755)
        with self.assertRaises(ValueError):c.begin(self.root)
    def test_no_go_readonly_failure_removes_only_after_actual_child_cleanup(self):
        cap=c.begin(self.root);child=self.child();cap.register(c.STAGES[0],child)
        self.assertTrue(cap.finish());self.assertIsNotNone(child.poll());self.assertTrue(q._absent(child));self.assertFalse(self.path().exists())
    def test_readonly_stages_actual_wait_do_not_latch_mutation(self):
        cap=c.begin(self.root)
        for name in c.STAGES[:2]:self.stage(cap,name)
        self.assertFalse(cap.mutating);self.assertTrue(cap.finish())
    def test_mutating_go_is_latched_before_stdin_and_unconfirmed_keeps_marker(self):
        cap=c.begin(self.root)
        for name in c.STAGES[:2]:self.stage(cap,name)
        child=self.child();cap.register(c.STAGES[2],child);cap.before_go(c.STAGES[2],child)
        self.assertTrue(cap.mutating);before=self.path().read_bytes()
        self.assertFalse(cap.finish());self.assertTrue(q._absent(child));self.assertEqual(self.path().read_bytes(),before)
        with self.assertRaises(ValueError):q.assert_clear(self.root)
    def test_five_actual_stages_and_source_confirmation_required(self):
        cap=c.begin(self.root)
        for name in c.STAGES:
            with self.assertRaises(ValueError):cap.confirmed()
            self.stage(cap,name)
        cap.confirmed()
        with self.assertRaises(ValueError):cap.confirmed()
        self.assertTrue(cap.finish());self.assertFalse(self.path().exists())
    def test_out_of_order_duplicate_wrong_handle_and_missing_go_refuse(self):
        cap=c.begin(self.root);child=self.child()
        with self.assertRaises(ValueError):cap.register(c.STAGES[1],child)
        with self.assertRaises(ValueError):cap.register(c.STAGES[0],object())
        cap.register(c.STAGES[0],child)
        with self.assertRaises(ValueError):cap.before_go(c.STAGES[0],self.child())
        with self.assertRaises(ValueError):cap.observed(c.STAGES[0],child)
        cap.before_go(c.STAGES[0],child)
        with self.assertRaises(ValueError):cap.before_go(c.STAGES[0],child)
        with self.assertRaises(ValueError):cap.register(c.STAGES[1],self.child())
        self.assertTrue(cap.finish())
    def test_unknown_group_never_becomes_removal_authority(self):
        cap=c.begin(self.root);self.stage(cap,c.STAGES[0]);before=self.path().read_bytes()
        with patch.object(c,'_cleanup',return_value=False):self.assertFalse(cap.finish())
        self.assertEqual(self.path().read_bytes(),before)
        with self.assertRaises(ValueError):cap.finish()
    def test_changed_marker_never_removed(self):
        cap=c.begin(self.root);self.path().write_bytes(b'synthetic changed marker')
        with self.assertRaisesRegex(ValueError,'Changed'):cap.finish()
        self.assertEqual(self.path().read_bytes(),b'synthetic changed marker')
    def test_removal_fsync_failure_restores_blocker_truthfully(self):
        cap=c.begin(self.root);raw=self.path().read_bytes();actual=os.fsync
        def sync(fd):
            if fd==cap.directory and not self.path().exists():raise OSError('synthetic removal fsync')
            return actual(fd)
        with patch.object(c.os,'fsync',side_effect=sync),self.assertRaises(q.RemovalPersistenceError) as raised:cap.finish()
        self.assertTrue(raised.exception.restoration['restored_durable']);self.assertEqual(self.path().read_bytes(),raw)
    def test_readonly_is_distinct_minted_window_with_actual_cleanup(self):
        cap=c.readonly(self.root)
        with self.assertRaises(ValueError):c.validate(cap)
        with self.assertRaises(ValueError):c.validate_readonly(c.ReadOnly())
        for _ in range(2):
            child=self.child();cap.register(child);cap.before_go(child)
            child.communicate(input=b'readonly synthetic input',timeout=3);cap.observed(child)
        self.assertTrue(cap.finish());self.assertFalse(self.path().exists())
        with self.assertRaises(ValueError):cap.before_go(child)
    def test_readonly_pending_or_wrong_child_cannot_advance(self):
        cap=c.readonly(self.root);child=self.child();cap.register(child)
        with self.assertRaises(ValueError):cap.register(self.child())
        with self.assertRaises(ValueError):cap.before_go(self.child())
        with self.assertRaises(ValueError):cap.observed(child)
        self.assertTrue(cap.finish());self.assertTrue(q._absent(child))
    def test_nonisolated_owned_child_never_authorizes_signalling_parent_group(self):
        cap=c.begin(self.root)
        child=subprocess.Popen([PYTHON,'-I','-B','-c','import sys;sys.stdin.buffer.read()'],stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,stderr=subprocess.PIPE,start_new_session=False,
            env={'PATH':'/usr/bin','HOME':str(self.root),'LANG':'C'})
        self.children.append(child)
        with self.assertRaisesRegex(ValueError,'group'):cap.register(c.STAGES[0],child)
        real=os.killpg;signals=[]
        def killpg(pid,sig):signals.append((pid,sig));return real(pid,sig)
        with patch.object(c.os,'killpg',side_effect=killpg):self.assertTrue(cap.finish())
        self.assertTrue(all(pid==child.pid and sig==0 for pid,sig in signals));self.assertIsNotNone(child.poll())
    def test_mutating_unknown_outcome_keeps_predurable_marker_without_new_writes(self):
        cap=c.begin(self.root)
        for name in c.STAGES[:3]:self.stage(cap,name)
        before=self.path().read_bytes()
        with patch.object(c.os,'open',side_effect=OSError('synthetic storage failure')):self.assertFalse(cap.finish())
        self.assertEqual(self.path().read_bytes(),before)
    def test_readonly_unknown_keeps_predurable_marker_and_blocks_all_future_leases(self):
        cap=c.readonly(self.root);path=self.root/'.tmp'/c.READONLY_NAME;raw=path.read_bytes()
        self.assertEqual(path.stat().st_mode&0o777,0o600)
        self.assertEqual(__import__('json').loads(raw)['kind'],'readonly-inflight')
        child=self.child();cap.register(child)
        with patch.object(c,'_cleanup',return_value=False):self.assertFalse(cap.finish())
        self.assertEqual(path.read_bytes(),raw)
        with self.assertRaisesRegex(ValueError,'RECONCILIATION'):q.assert_clear(self.root)
    def test_readonly_marker_fsync_failure_aborts_before_any_spawn(self):
        with patch.object(c.os,'fsync',side_effect=OSError('synthetic readonly fsync')),patch.object(c.subprocess,'Popen') as popen,self.assertRaises(OSError):c.readonly(self.root)
        popen.assert_not_called()
        with self.assertRaises(ValueError):q.assert_clear(self.root)
    def test_readonly_marker_same_inode_and_removal_persistence_guard(self):
        cap=c.readonly(self.root);path=self.root/'.tmp'/c.READONLY_NAME;raw=path.read_bytes();actual=os.fsync
        def sync(fd):
            if fd==cap.directory and not path.exists():raise OSError('synthetic readonly removal')
            return actual(fd)
        with patch.object(c.os,'fsync',side_effect=sync),self.assertRaises(q.RemovalPersistenceError) as raised:cap.finish()
        self.assertTrue(raised.exception.restoration['restored_durable']);self.assertEqual(path.read_bytes(),raw)
    def test_readonly_requires_explicit_fixed_root_and_no_artifact_marker_selection(self):
        with self.assertRaises(TypeError):c.readonly()
        with self.assertRaises(ValueError):c.readonly(self.root/'foreign')
        self.assertFalse((self.root/'.tmp'/c.READONLY_NAME).exists())
    def test_readonly_expired_original_bound_never_unlinks_and_closes_once(self):
        cap=c.readonly(self.root);path=self.root/'.tmp'/c.READONLY_NAME
        with patch.object(c.os,'unlink',side_effect=AssertionError('expired unlink')):
            with self.assertRaisesRegex(ValueError,'Expired absolute'):cap.finish(deadline=float(time.monotonic()-1))
        self.assertTrue(path.exists());self.assertTrue(cap.closed)
        with self.assertRaises(OSError):os.fstat(cap.directory)
    def test_readonly_marker_read_expiry_never_unlinks(self):
        cap=c.readonly(self.root);path=self.root/'.tmp'/c.READONLY_NAME
        clock=[0.];real=c.os.fstat
        def expired(fd):
            info=real(fd);clock[0]=1.;return info
        with patch.object(q.time,'monotonic',side_effect=lambda:clock[0]),patch.object(c.os,'fstat',side_effect=expired),\
                patch.object(c.os,'unlink',side_effect=AssertionError('late unlink')):
            with self.assertRaisesRegex(ValueError,'Expired absolute'):cap.finish(deadline=1.)
        self.assertTrue(path.exists());self.assertTrue(cap.closed)
    def test_readonly_durability_expiry_never_returns_success(self):
        cap=c.readonly(self.root);path=self.root/'.tmp'/c.READONLY_NAME
        clock=[0.];real=c.os.fsync;calls=[]
        def expired(fd):
            calls.append(fd);real(fd);clock[0]=1.
        with patch.object(q.time,'monotonic',side_effect=lambda:clock[0]),patch.object(c.os,'fsync',side_effect=expired):
            with self.assertRaisesRegex(ValueError,'Expired absolute'):cap.finish(deadline=1.)
        self.assertFalse(path.exists());self.assertTrue(cap.closed);self.assertEqual(calls,[cap.directory])
    def test_readonly_unexpired_original_bound_removes_actual_marker(self):
        cap=c.readonly(self.root)
        self.assertTrue(cap.finish(deadline=float(time.monotonic()+10)))
        self.assertTrue(cap.closed);self.assertFalse((self.root/'.tmp'/c.READONLY_NAME).exists())
    def test_observed_reused_group_is_probe_only_and_retains_both_markers(self):
        for kind in ('completion','readonly'):
            with self.subTest(kind=kind):
                cap=c.begin(self.root) if kind=='completion' else c.readonly(self.root)
                child=self.child()
                if kind=='completion':cap.register(c.STAGES[0],child);cap.before_go(c.STAGES[0],child)
                else:cap.register(child);cap.before_go(child)
                child.communicate(input=b'synthetic read',timeout=3)
                if kind=='completion':cap.observed(c.STAGES[0],child)
                else:cap.observed(child)
                path=self.root/'.tmp'/(c.NAME if kind=='completion' else c.READONLY_NAME);raw=path.read_bytes()
                calls=[]
                def reused(pid,sig):
                    calls.append((pid,sig))
                    self.assertEqual(sig,0,'finished handle must never regain signal authority')
                with patch.object(c.os,'killpg',side_effect=reused):self.assertFalse(cap.finish())
                self.assertEqual(calls,[(child.pid,0)])
                self.assertEqual(path.read_bytes(),raw)
                with self.assertRaises(ValueError):q.assert_clear(self.root)
                # Isolated test fixture only, no actual runtime marker.
                path.unlink()
    def test_observed_uncheckable_group_never_signals_and_keeps_marker(self):
        cap=c.readonly(self.root);child=self.child();cap.register(child);cap.before_go(child)
        child.communicate(input=b'synthetic read',timeout=3);cap.observed(child)
        path=self.root/'.tmp'/c.READONLY_NAME
        def denied(_pid,sig):
            self.assertEqual(sig,0);raise PermissionError('synthetic PGID reuse/unknown')
        with patch.object(c.os,'killpg',side_effect=denied):self.assertFalse(cap.finish())
        self.assertTrue(path.exists())
    def test_observed_absent_never_signals_and_removes_marker(self):
        cap=c.readonly(self.root);child=self.child();cap.register(child);cap.before_go(child)
        child.communicate(input=b'synthetic read',timeout=3);cap.observed(child)
        actual=c.os.killpg;calls=[]
        def only_probe(pid,sig):
            calls.append((pid,sig));self.assertEqual(sig,0);return actual(pid,sig)
        with patch.object(c.os,'killpg',side_effect=only_probe):self.assertTrue(cap.finish())
        self.assertEqual(calls,[(child.pid,0)])

    def test_failed_sql_absence_ends_signals_without_advancing_stage(self):
        cap=c.begin(self.root);child=self.child();cap.register(c.STAGES[0],child);cap.before_go(c.STAGES[0],child)
        child.communicate(input=b'failed-result-synthetic',timeout=3)
        # A non-successful program result can end signaling, never advance it.
        cap.signal_ended(c.STAGES[0],child)
        self.assertFalse(cap.handles[0]['observed'])
        with self.assertRaises(ValueError):cap.register(c.STAGES[1],self.child())
        with patch.object(c.os,'killpg',return_value=None) as kill:
            self.assertFalse(cap.finish())
        self.assertEqual(kill.call_args_list,[__import__('unittest').mock.call(child.pid,0)])
        self.assertTrue(self.path().exists())

    def test_first_absence_latch_survives_cleanup_calls_and_unknown_never_recovers(self):
        child=self.child();child.communicate(input=b'ended',timeout=3)
        row=dict(child=child,observed=False,isolated=True)
        self.assertTrue(c._cleanup(row));self.assertTrue(row['signal_ended'])
        with patch.object(c.os,'killpg',return_value=None) as kill:
            self.assertFalse(c._cleanup(row))
        self.assertTrue(all(call.args[1]==0 for call in kill.call_args_list))
        with patch.object(c.os,'killpg',side_effect=AssertionError('unknown must remain latched')):
            self.assertFalse(c._cleanup(row))

    def test_uncheckable_unobserved_handle_is_unknown_without_any_signal(self):
        child=self.child();child.communicate(input=b'ended',timeout=3)
        row=dict(child=child,observed=False,isolated=True)
        with patch.object(c.os,'killpg',side_effect=PermissionError('synthetic unknown')) as kill:
            self.assertFalse(c._cleanup(row))
        self.assertTrue(row['cleanup_unknown']);self.assertEqual(kill.call_count,1)
        self.assertEqual(kill.call_args.args[1],0)

    def test_returned_wait_has_only_one_probe_and_no_term_after_group_reuse(self):
        child=self.child();child.communicate(input=b'ended',timeout=3)
        row=dict(child=child,observed=False,isolated=True);calls=[]
        def reused(pid,sig):
            calls.append((pid,sig));self.assertEqual(sig,0,'returned wait ends signal authority')
        with patch.object(c.os,'killpg',side_effect=reused):self.assertFalse(c._cleanup(row))
        self.assertTrue(row['signal_ended']);self.assertTrue(row['cleanup_unknown'])
        self.assertEqual(calls,[(child.pid,0)])

    def test_signal_esrch_on_truly_unreaped_child_is_permanent_unknown(self):
        child=self.child();self.assertIsNone(child.poll())
        row=dict(child=child,observed=False,isolated=True);calls=[]
        def vanished(pid,sig):
            calls.append((pid,sig));raise ProcessLookupError('synthetic TERM ESRCH')
        with patch.object(c.os,'killpg',side_effect=vanished):self.assertFalse(c._cleanup(row))
        self.assertEqual(calls,[(child.pid,__import__('signal').SIGTERM)])
        self.assertTrue(row['signal_ended']);self.assertTrue(row['cleanup_unknown'])
        child.communicate(input=b'owned synthetic teardown',timeout=3)
        with patch.object(c.os,'killpg',side_effect=AssertionError('no signal/probe after unknown')):
            self.assertFalse(c._cleanup(row))

    def test_failed_observation_cannot_clear_unknown_when_group_later_disappears(self):
        for kind in ('completion','readonly'):
            for mode in ('reappeared','permission','existing-unknown'):
                with self.subTest(kind=kind,mode=mode):
                    cap=c.begin(self.root) if kind=='completion' else c.readonly(self.root)
                    child=self.child();args=(c.STAGES[0],child) if kind=='completion' else (child,)
                    cap.register(*args);cap.before_go(*args)
                    child.communicate(input=b'synthetic observation',timeout=3);cap.signal_ended(*args)
                    path=self.root/'.tmp'/(c.NAME if kind=='completion' else c.READONLY_NAME);raw=path.read_bytes()
                    if mode=='existing-unknown':cap.cleanup_unknown(*args)
                    def failure(pid,sig):
                        self.assertEqual((pid,sig),(child.pid,0))
                        if mode=='permission':raise PermissionError('synthetic observation denied')
                        if mode=='existing-unknown':raise AssertionError('must reject existing unknown before probe')
                    with patch.object(c.os,'killpg',side_effect=failure),self.assertRaises(ValueError):cap.observed(*args)
                    self.assertTrue(cap.handles[-1]['cleanup_unknown']);self.assertFalse(cap.handles[-1]['observed'])
                    self.assertTrue(q._absent(child))
                    with patch.object(c.os,'killpg',side_effect=AssertionError('later absence is not recovery')):self.assertFalse(cap.finish())
                    self.assertEqual(path.read_bytes(),raw)
                    with self.assertRaises(ValueError):q.assert_clear(self.root)
                    path.unlink()  # only this isolated test's marker


class NativeFinalization(unittest.TestCase):
    """Registry-bound leaf lifecycle only; not a successful Native/disposal proof."""
    def setUp(self):
        spec=importlib.util.spec_from_file_location('readonly_native_fixture',Path(__file__).with_name('witness_parent_prepare.test.py'))
        fixture=importlib.util.module_from_spec(spec);spec.loader.exec_module(fixture)
        self.fixture=fixture.LeaseOwnership('test_fixed_source_provider_acquires_same_three_until_explicit_close')
        self.fixture.setUp();self.addCleanup(self.fixture.doCleanups);self.root=self.fixture.root
        self.qpatch=patch.object(q,'ROOT',self.root);self.qpatch.start();self.addCleanup(self.qpatch.stop)
        import witness_parent_prepare as prepare
        import witness_parent_authority as authority
        import witness_parent_containment as containment
        import witness_disposal_stages as stages
        import witness_ready
        self.containment=containment;self.stages=stages;self.leases=prepare.acquire_leases()
        self.readonly=self.leases._stack.enter_context(c.readonly(self.root))
        self.leases._readonly=self.readonly;self.leases._readonly_stack=self.leases._stack
        self.addCleanup(self.cleanup)
        observed=self.fixture.example['guard'];expected=dict(epoch='ready',observation=observed,
            identities=observed['identities'],protected=observed['protected'])
        self.parent=authority._mint(root=self.root/'.tmp/w-0123456789abcdef',leases=self.leases,
            source=fixture.data.SOURCE,expected=expected,observer=object.__new__(witness_ready.ReadyEpochObserver),
            files={'package.json':b'fixed Source'},binding=fixture.BINDING,creation_label='8'*64,
            expected_legacy={},deadline=time.monotonic()+2400,daemon=object(),ctx=object())
        object.__setattr__(self.parent,'_phase','published')
        object.__setattr__(self.parent,'_disposal_deadline',time.monotonic()+900)
        self.marker=q.begin(self.root,attempt_root=self.parent.root)
        self.token=containment._mint_disposal(self.parent,self.marker)
        # Full CompletedDisposal validation is Native's preceding responsibility;
        # this leaf tests the separate exact registry/parent/token handoff only.
        # Strict v3 shape at this leaf; still no claim of full byte proof.
        import witness_disposal_policy as policy
        import witness_profile as profile
        ref=lambda name:{'path':str(self.root/name),'sha256':'a'*64}
        object.__setattr__(self.parent,'_published_ref',c.q.json.dumps(ref('published')))
        object.__setattr__(self.parent,'_checkpoint_ref',c.q.json.dumps(ref('checkpoint')))
        resources=dict(project=profile.PROJECT,db_container='1'*64,network='2'*64,volume=profile.VOLUME,jobs=['3'*64,'4'*64])
        session=SimpleNamespace(phase='REMOVED_DURABLE',parent=self.parent,containment=self.token,
            resources=resources,destination=self.root/'archive',work_ref=ref('work'),manifest=ref('manifest'))
        session.outcome=dict(version=3,kind='next-ten-staged-disposal',status='COMPLETE',
            started_at='2026-10-15T01:00:00+00:00',completed_at='2026-10-15T01:01:00+00:00',
            source=self.parent.expected_source,binding=self.parent.binding,parent_publication=ref('published'),
            checkpoint=ref('checkpoint'),resources=resources,policy_sha256=policy.POLICY_SHA256,restore_tested=False,
            work_inventory=session.work_ref,actions=[{}, {}, {}],backup_manifest=session.manifest,workdir_archive=str(session.destination))
        self.completed=stages._mint(stages.CompletedDisposal,session)
    def test_staged_v2_complete_refuses_before_readonly_cleanup(self):
        self.completed._session.outcome['version']=2
        with patch.object(c,'_cleanup',side_effect=AssertionError('old wire cleanup')):
            with self.assertRaises(ValueError):self.finalize()
    def cleanup(self):
        if not self.readonly.closed:self.readonly.finish()
        try:self.leases._close()
        except ValueError:pass # terminal failure is intentional in negatives
        if hasattr(self,'marker') and not self.marker.closed:self.marker.close_unknown()
    def finalize(self):return c.finalize_for_disposal(self.readonly,parent=self.parent,
        containment=self.token,completed=self.completed)
    def test_sealed_success_removes_readonly_under_leases_then_exit_performs_zero_io(self):
        self.assertEqual(self.fixture.active,['controller','preview','witness'])
        self.assertIs(self.finalize(),self.readonly)
        self.assertFalse((self.root/'.tmp'/c.READONLY_NAME).exists())
        self.assertTrue(q.location(self.root).exists());self.marker.verify_owned()
        with (patch.object(c.os,'open',side_effect=AssertionError('ZERO IO')),
              patch.object(c.os,'close',side_effect=AssertionError('ZERO IO')),
              patch.object(c,'_cleanup',side_effect=AssertionError('NO CHILD WORK'))):
            self.readonly.__exit__(None,None,None)
        with self.assertRaises(ValueError):self.finalize()
    def test_forged_completed_or_wrong_transferred_readonly_refuses_before_cleanup(self):
        with patch.object(c,'_cleanup') as cleanup:
            with self.assertRaises(ValueError):c.finalize_for_disposal(self.readonly,parent=self.parent,
                containment=self.token,completed={})
            self.leases._readonly=object()
            with self.assertRaises(ValueError):self.finalize()
            self.leases._readonly=self.readonly;cleanup.assert_not_called()
        self.assertFalse(self.readonly.closed)
    def test_unknown_children_or_fsync_failure_are_terminal_and_keep_global_blocker(self):
        with patch.object(c,'_cleanup',return_value=False):
            self.readonly.handles.append({'modeled':'unproven child'})
            with self.assertRaises(ValueError):self.finalize()
        self.assertTrue(q.location(self.root).exists())
        with self.assertRaises(ValueError):self.finalize()
        with self.assertRaises(ValueError):self.readonly.__exit__(None,None,None)
    def test_directory_fsync_failure_never_becomes_sealed_success(self):
        with patch.object(c.os,'fsync',side_effect=OSError('modeled durability failure')):
            with self.assertRaises(OSError):self.finalize()
        self.assertTrue(q.location(self.root).exists())
        with self.assertRaises(ValueError):self.readonly.__exit__(None,None,None)
    def test_transferred_readonly_checks_registry_same_stack_inode_and_complete_bytes(self):
        self.assertIs(c.validate_transferred_readonly(self.readonly,parent=self.parent),self.readonly)
        original=self.parent._leases._readonly_stack;self.parent._leases._readonly_stack=object()
        with self.assertRaises(ValueError):c.validate_transferred_readonly(self.readonly,parent=self.parent)
        self.parent._leases._readonly_stack=original
        path=self.root/'.tmp'/c.READONLY_NAME;path.write_bytes(b'changed bytes')
        with self.assertRaises(ValueError):c.validate_transferred_readonly(self.readonly,parent=self.parent)
        path.write_bytes(self.readonly.raw)
        path.unlink();path.write_bytes(self.readonly.raw);path.chmod(0o600)
        with self.assertRaises(ValueError):c.validate_transferred_readonly(self.readonly,parent=self.parent)
        # Replacement is deliberately quarantined; do not attempt its removal.
        self.readonly.closed=True;os.close(self.readonly.directory)


class ReturnedPoll(unittest.TestCase):
    def row(self,code):
        child=Mock(pid=424242,poll=Mock(return_value=code))
        return dict(child=child,observed=False,isolated=True)
    def test_already_reaped_group_reuse_never_signals_unobserved_child(self):
        for code in (0,8,-15):
            row=self.row(code)
            with self.subTest(code=code),patch.object(c.os,'killpg') as kill:
                self.assertFalse(c._cleanup(row))
            self.assertTrue(row['signal_ended']);self.assertTrue(row['cleanup_unknown'])
            self.assertTrue(all(call.args==(424242,0) for call in kill.call_args_list))
            with patch.object(c.os,'killpg',side_effect=AssertionError('unknown is permanent')):
                self.assertFalse(c._cleanup(row))
    def test_returned_poll_and_absent_group_is_safe_without_a_destructive_signal(self):
        row=self.row(7)
        with patch.object(c.os,'killpg',side_effect=ProcessLookupError) as kill:
            self.assertTrue(c._cleanup(row))
        self.assertTrue(row['signal_ended']);self.assertEqual(kill.call_count,1)
        kill.assert_called_once_with(424242,0)


if __name__=='__main__':unittest.main(verbosity=2)
