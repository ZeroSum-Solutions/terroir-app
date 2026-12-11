"""Synthetic Root/proof/daemon edges; real stage, JSON, archive/config and guards.

The upstream Native full replay and live Parent IO are explicit fake boundaries.
No test here claims a genuine native execution or public disposal admission.
"""
from copy import deepcopy
import importlib.util
import json
from pathlib import Path
import time
from threading import Event,Thread
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import witness_protocol as p
import witness_disposal as d
import witness_disposal_stages as s
import witness_disposal_metadata as m
import witness_disposal_policy as policy


def load(name):
    spec=importlib.util.spec_from_file_location('stages_data_'+name.replace('.','_'),Path(__file__).with_name(name))
    module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module);return module


old=load('witness_disposal.test.py');cfg=load('witness_disposal_config.test.py')
LEGACY_READER=d.launch.public_source_reader


class Parent:
    pass


class Model(unittest.TestCase):
    # Do not inherit the legacy test methods: use its existing explicit IO model
    # setUp only. The separate runner executes every original test unchanged.
    def setUp(self):
        old.Schedule.setUp(self)
        parent=Parent();parent.__dict__.update(self.parent.__dict__);self.parent=parent
        parent.epoch='prefixture';parent.before={'disposal_policy_sha256':policy.POLICY_SHA256}
        parent.disposal_deadline=time.monotonic()+900;parent.disposal_socket_identity=self.daemon.identity
        parent.disposal_process=deepcopy(self.daemon.policy['process']);parent.expected_postmaster_argv=cfg.ARGV
        self.native_token=object();self.native_begins=0;self.native_finishes=[];self.marker_active=False
        parent.begin_disposal=self.begin_native
        self.final=cfg.metadata.value();parent.source_reader=self.source_reader
        self.sql=Path(m.__file__).with_suffix('.sql').read_bytes()
        self.raws=old.model.sources()
        self.raws[0]=old.model.edits(self.raws[0],{cfg.MAIN.lstrip('/'):('file',cfg.CONFIG)},
          [('etc/postgresql/pg_hba.conf','file',b'local all all trust\n')])
        self.raws[1]=old.model.edits(self.raws[1],{},[('data/postmaster.opts','file',cfg.c.opts_bytes(cfg.ARGV))])
        capture=self.daemon.capture
        def transport(*args,**kwargs):
            with patch.object(old.model,'sources',return_value=self.raws):
                output,row=capture(*args,**kwargs)
                d.io.write(Path(str(output)+'.receipt.json'),p.canonical(row))
                return output,row
        self.daemon.capture=transport
        native=SimpleNamespace(validate_disposal_containment=self.validate_native,finish_disposal=self.finish_native)
        for mocked in (patch.object(s,'_containment_module',return_value=native),
          patch.object(d.io,'V2DisposalDaemon',return_value=self.daemon),
          patch.object(d.proof,'replay_v2',return_value=None,create=True),
          patch.object(d.os,'statvfs',return_value=SimpleNamespace(f_bavail=64*1024**3,f_frsize=1))):
            mocked.start();self.addCleanup(mocked.stop)
        self._records()
    def begin_native(self):
        self.assertEqual(self.native_begins,0);self.native_begins+=1;self.marker_active=True
        return self.native_token
    def validate_native(self,value,*,parent):
        self.assertIs(value,self.native_token);self.assertIs(parent,self.parent)
        p.require(self.marker_active,'BINDING');return value
    def finish_native(self,containment,completed):
        self.validate_native(containment,parent=self.parent)
        self.assertIs(s.validate_completed_disposal(completed,parent=self.parent,containment=containment),completed)
        self.assertEqual(completed.outcome['status'],'COMPLETE')
        self.native_finishes.append(completed);self.marker_active=False
    def source_reader(self,name,*,deadline=None):
        p.read_budget(deadline)
        if name=='.gitignore':return (Path(d.__file__).parents[3]/name).read_bytes()
        self.assertEqual(name,m.SQL_PATH);return self.sql
    def write(self,name,value,*,raw=False):
        body=value if raw else p.canonical(value);path=self.root/name;d.io.write(path,body)
        return {'path':str(path),'sha256':p.digest(body)}
    def command(self,name,phase,stdout,stdin=None):
        return self.write(name+'.json',{'version':2,'epoch':'prefixture','binding':self.parent.binding,
          'phase_id':phase,'command_id':'witness-identity' if phase=='BOOTSTRAP_IDENTITY' else 'witness-history',
          'argv':list(m.c.psql_argv(read_only=True)),'stdin':stdin,
          'started_at':'2026-10-15T01:00:10Z','completed_at':'2026-10-15T01:00:20Z',
          'worker_pid':80,'worker_pgid':80,'child_pid':81,'child_pgid':80,'worker_exit':0,'child_exit':0,
          'stdout':stdout,'stderr':self.write(name+'.stderr',b'',raw=True),
          'observation':self.write(name+'.observation',{}),'timed_out':False,'cancelled':False,
          'reaped':True,'gateway_ledger_sha256':'a'*64})
    def _records(self):
        index,r,shutdown,pin,identifier,wait=d.replay(self.parent)
        identity=self.command('identity','BOOTSTRAP_IDENTITY',self.write('identity.stdout',{
          'system_identifier':'123','database':'postgres','current_user':'postgres','session_user':'postgres',
          'server_version_num':170006,'server_port':5432}))
        pin=deepcopy(pin);pin['witness_identity']['command']=identity
        self.parent.checkpoint=pin;public=self.write(p.ARTIFACT_NAMES['disposal-resource-checkpoint'],pin)
        self.parent.checkpoint_ref={'path':'/synthetic/parent-private/checkpoint.json','sha256':public['sha256']}
        target=m.c.Target('123');command=self.command('final','FINAL_HISTORY',self.write('final.stdout',self.final),
          self.write('final.input',m.query(target=target,history_select_exact=m.history_select(target),source_reader=self.source_reader),raw=True))
        phase=self.write('phase.json',{'id':'FINAL_HISTORY','direction':'READBACK','migrations':[],
          'input':json.loads((self.root/'final.json').read_bytes())['stdin'],'command':command,'catalogs':[],'jobs':[]})
        dummy=self.write('dummy.json',{})
        value={'version':2,'epoch':'prefixture','binding':self.parent.binding,
          **{key:dummy for key in ('profile','protected_before','protected_after','installed_before','installed_after',
            'gateway','comparison','controller_launch')},
          'resources':self.write('resources.json',{'ids':r,'target_identity':identity}),
          'shutdown':self.write('shutdown.json',shutdown),'controller_wait':self.write('wait.json',wait),
          'disposal_checkpoint':public,'phases':[phase],'controller_exit':0,'status':'PASS'}
        self.parent.record={'captured_application':self.write('index.json',value),'rehearsal_identities':r}
        self.parent.expected_installed['epoch']='prefixture'
        self.parent.before_observation=self.parent.observer.observe()
    def no_delete(self):self.assertFalse(any(row[0]=='delete' for row in self.daemon.calls))
    def test_capture_cap_has_no_delete_authority_and_full_backup_is_required(self):
        cap=s.begin_capture(self.parent);self.assertIs(type(cap),s.CaptureAdmission)
        self.no_delete()
        with self.assertRaises(p.ProtocolError):s.dispose(cap)
        ready=s.capture_all(cap);self.assertIs(type(ready),s.BackupReady);self.no_delete()
        manifest=json.loads((self.backup/'backup-manifest.json').read_bytes())
        self.assertEqual(manifest['coverage']['config_manifest']['files'][0]['sha256'],p.digest(cfg.CONFIG))
        self.assertEqual(manifest['coverage']['policy_sha256'],policy.POLICY_SHA256)
        with self.assertRaises(p.ProtocolError):s.capture_all(cap)
        value=s.dispose(ready);self.assertEqual(value['status'],'COMPLETE')
        self.assertEqual([row for row in self.daemon.calls if row[0]=='delete'],
          [('delete','container'),('delete','volume'),('delete','network')])
        self.assertEqual(len(self.native_finishes),1);self.assertFalse(self.marker_active)
        with self.assertRaises(p.ProtocolError):s.dispose(ready)
    def broken_ready(self,name,*,remove=False):
        ready=s.capture_all(s.begin_capture(self.parent));path=self.backup/name
        original=path.read_bytes()
        if remove:path.unlink()
        else:path.write_bytes(original[:-1] if original else b'changed')
        with self.assertRaises((p.ProtocolError,OSError)):s.validate_disposal(ready)
        self.no_delete();self.assertEqual(ready._session.phase,'UNKNOWN')
        path.write_bytes(original)
        with self.assertRaises(p.ProtocolError):s.validate_disposal(ready)
        with self.assertRaises(p.ProtocolError):s.dispose(ready)
        self.no_delete()
    def test_ready_pgdata_truncation_permanently_refuses_even_after_repair(self):
        self.broken_ready('1.tar')
    def test_ready_rootfs_removal_permanently_refuses_even_after_repair(self):
        self.broken_ready('rootfs.tar',remove=True)
    def test_ready_log_change_permanently_refuses_even_after_repair(self):
        self.broken_ready('logs.multiplex')
    def test_ready_inspect_change_permanently_refuses_even_after_repair(self):
        self.broken_ready('container-inspect.json')
    def test_ready_managed_overlay_change_permanently_refuses_even_after_repair(self):
        self.broken_ready('2.tar')
    def test_ready_validation_rebuilds_actual_inventory_and_physical_config_closure(self):
        ready=s.capture_all(s.begin_capture(self.parent))
        with patch.object(d.archive,'inventory',wraps=d.archive.inventory) as inventories,\
          patch.object(d.namespace,'coverage_v2',wraps=d.namespace.coverage_v2) as coverage:
            self.assertIs(s.validate_disposal(ready),ready)
        self.assertEqual(inventories.call_count,1+len(d.state.PATHS))
        self.assertEqual(coverage.call_count,1);self.no_delete()
    def test_backup_loss_after_container_delete_blocks_volume_and_network(self):
        ready=s.capture_all(s.begin_capture(self.parent));delete=self.daemon.delete
        def transport(kind,resources):
            value=delete(kind,resources)
            if kind=='container':(self.backup/'1.tar').unlink()
            return value
        self.daemon.delete=transport
        with self.assertRaisesRegex(p.ProtocolError,'PATH'):s.dispose(ready)
        self.assertEqual([row for row in self.daemon.calls if row[0]=='delete'],[('delete','container')])
        self.assertEqual(ready._session.phase,'UNKNOWN')
    def test_overlapping_capture_at_final_guard_cannot_resurrect_unknown(self):
        cap=s.begin_capture(self.parent);session=cap._session;guard=session.guard
        reached=Event();release=Event();result=[];errors=[]
        def held(phase):
            guard(phase)
            if session.manifest is not None and not reached.is_set():
                reached.set();self.assertTrue(release.wait(3))
        def run():
            try:result.append(s.capture_all(cap))
            except BaseException as error:errors.append(error)
        session.guard=held;worker=Thread(target=run);worker.start()
        try:
            self.assertTrue(reached.wait(3));count=self.daemon.capture_count
            contender=None
            try:s.capture_all(cap)
            except BaseException as error:contender=error
            self.assertEqual(session.phase,'CAPTURING');self.assertEqual(self.daemon.capture_count,count)
            self.assertIsInstance(contender,p.ProtocolError)
            self.no_delete()
        finally:release.set();worker.join(3)
        self.assertFalse(worker.is_alive());self.assertEqual(errors,[])
        self.assertEqual(len(result),1);self.assertEqual(session.phase,'READY')
        self.assertIs(s.validate_disposal(result[0]),result[0])
    def test_validation_and_delete_overlap_does_not_consume_active_ready(self):
        ready=s.capture_all(s.begin_capture(self.parent));session=ready._session
        verify=session.verify_backup;reached=Event();release=Event();errors=[]
        def held():
            reached.set();self.assertTrue(release.wait(3));verify()
        def run():
            try:s.validate_disposal(ready)
            except BaseException as error:errors.append(error)
        session.verify_backup=held;worker=Thread(target=run);worker.start()
        try:
            self.assertTrue(reached.wait(3))
            with self.assertRaises(p.ProtocolError):s.dispose(ready)
            self.no_delete();self.assertEqual(session.phase,'READY')
        finally:release.set();worker.join(3)
        self.assertFalse(worker.is_alive());self.assertEqual(errors,[])
        session.verify_backup=verify;self.assertIs(s.validate_disposal(ready),ready)
    def test_corrupt_archive_and_changed_source_or_manifest_never_mint_delete(self):
        cap=s.begin_capture(self.parent);self.daemon.corrupt=True
        with self.assertRaises(p.ProtocolError):s.capture_all(cap)
        self.no_delete();self.assertEqual(json.loads((self.backup/'incomplete.json').read_bytes())['status'],'UNKNOWN')
    def test_foreign_consumer_blocks_before_capture_and_delete(self):
        self.daemon.foreign=True
        with self.assertRaises(p.ProtocolError):s.begin_capture(self.parent)
        self.assertEqual(self.daemon.calls,[])
    def test_lifecycle_drift_during_capture_retains_unknown_without_delete(self):
        cap=s.begin_capture(self.parent);self.daemon.drift=True
        with self.assertRaises(p.ProtocolError):s.capture_all(cap)
        self.no_delete();self.assertEqual(json.loads((self.backup/'incomplete.json').read_bytes())['status'],'UNKNOWN')
    def test_manifest_tamper_unknown_parent_loss_and_same_parent_retry_refuse(self):
        cap=s.begin_capture(self.parent);ready=s.capture_all(cap)
        with self.assertRaises(p.ProtocolError):s.begin_capture(self.parent)
        path=self.backup/'backup-manifest.json';path.write_bytes(b'{}')
        with self.assertRaises(p.ProtocolError):s.validate_disposal(ready)
        self.no_delete()
        with self.assertRaises(p.ProtocolError):s.validate_disposal(ready)
    def test_v2_uses_parent_ignore_source_while_legacy_actual_reader_refuses(self):
        with self.assertRaises(p.ProtocolError):LEGACY_READER('.gitignore')
        with patch.object(d.launch,'public_source_reader',side_effect=AssertionError('legacy reader is not v2 authority')):
            cap=s.begin_capture(self.parent)
        self.assertIs(type(cap),s.CaptureAdmission)
        with patch.object(d.launch,'public_source_reader',return_value=b'legacy') as read:
            self.assertEqual(object.__new__(d.Disposal)._ignore_source(),b'legacy')
            read.assert_called_once_with('.gitignore')
        self.assertEqual(d.proof.replay_v2.call_args.kwargs['deadline'],self.parent.disposal_deadline)
    def test_checkpoint_public_ref_is_distinct_from_private_parent_ref(self):
        self.assertNotEqual(json.loads((self.root/'index.json').read_bytes())['disposal_checkpoint']['path'],
          self.parent.checkpoint_ref['path'])
        self.assertIs(type(s.begin_capture(self.parent)),s.CaptureAdmission)
    def test_relocated_public_checkpoint_even_same_bytes_refuses(self):
        index=json.loads((self.root/'index.json').read_bytes())
        index['disposal_checkpoint']=self.write('wrong-checkpoint.json',self.parent.checkpoint)
        self.parent.record['captured_application']=self.write('wrong-checkpoint-index.json',index)
        with self.assertRaisesRegex(p.ProtocolError,'PATH'):s.begin_capture(self.parent)
        self.assertEqual(self.daemon.calls,[])
    def test_public_checkpoint_bytes_tamper_refuses_before_capture(self):
        (self.root/p.ARTIFACT_NAMES['disposal-resource-checkpoint']).write_bytes(b'{}')
        with self.assertRaises(p.ProtocolError):s.begin_capture(self.parent)
        self.assertEqual(self.daemon.calls,[])
    def test_transitive_directory_cycle_permanently_latches_unknown_before_ready(self):
        self.raws[0]=old.model.edits(self.raws[0],{},[('savedbase','directory',None),
          ('savedbase/5','symlink','/other'),('other','directory',None),('other/back','symlink','/savedbase')])
        self.raws[1]=old.model.edits(self.raws[1],{'data/base':('symlink','/savedbase')},[])
        cap=s.begin_capture(self.parent)
        with self.assertRaises(p.ProtocolError):s.capture_all(cap)
        self.assertEqual(cap._session.phase,'UNKNOWN');self.assertTrue(self.marker_active)
        with self.assertRaises(p.ProtocolError):s.capture_all(cap)
        self.assertEqual(self.native_finishes,[]);self.no_delete()
    def test_private_checkpoint_hash_mismatch_refuses(self):
        self.parent.checkpoint_ref['sha256']='e'*64
        with self.assertRaisesRegex(p.ProtocolError,'HASH'):s.begin_capture(self.parent)
        self.assertEqual(self.daemon.calls,[])
    def test_missing_native_containment_hook_refuses_before_capture(self):
        del self.parent.begin_disposal
        with self.assertRaisesRegex(p.ProtocolError,'UNSUPPORTED'):s.begin_capture(self.parent)
        self.assertEqual(self.native_begins,0);self.assertEqual(self.daemon.calls,[])
    def test_incomplete_capture_keeps_native_token_and_cannot_finish(self):
        cap=s.begin_capture(self.parent);self.daemon.corrupt=True
        with self.assertRaises(p.ProtocolError):s.capture_all(cap)
        self.assertTrue(self.marker_active);self.assertEqual(self.native_finishes,[])
        for candidate in (cap,object.__new__(s.CompletedDisposal)):
            with self.assertRaises(p.ProtocolError):s.validate_completed_disposal(candidate,
              parent=self.parent,containment=self.native_token)
    def test_completion_handshake_wrong_parent_or_token_never_clears_marker(self):
        ready=s.capture_all(s.begin_capture(self.parent));module=s._containment_module()
        def rejected(containment,completed):
            self.assertEqual(ready._session.phase,'REMOVED_DURABLE')
            for parent,token in ((Parent(),containment),(self.parent,object())):
                with self.assertRaises(p.ProtocolError):s.validate_completed_disposal(completed,parent=parent,containment=token)
            (self.backup/'1.tar').unlink()
            with self.assertRaises(OSError):s.validate_completed_disposal(completed,parent=self.parent,containment=containment)
            raise p.ProtocolError('HASH')
        module.finish_disposal=rejected
        with self.assertRaises(p.ProtocolError):s.dispose(ready)
        self.assertEqual(ready._session.phase,'UNKNOWN');self.assertTrue(self.marker_active)
        self.assertEqual(self.native_finishes,[])
    def test_missing_native_getter_or_unsupported_argv_refuses_without_capture(self):
        del self.parent.expected_postmaster_argv
        with self.assertRaisesRegex(p.ProtocolError,'UNSUPPORTED'):s.begin_capture(self.parent)
        self.assertEqual(self.daemon.calls,[])
    def test_resealed_final_query_substitution_fails_actual_source_compiler_join(self):
        wrong=self.write('wrong.sql',b'BEGIN READ ONLY; SELECT true; ROLLBACK;\n',raw=True)
        command=json.loads((self.root/'final.json').read_bytes());command['stdin']=wrong
        receipt=self.write('wrong-command.json',command)
        phase=json.loads((self.root/'phase.json').read_bytes());phase.update(input=wrong,command=receipt)
        phase_ref=self.write('wrong-phase.json',phase)
        index=json.loads((self.root/'index.json').read_bytes());index['phases']=[phase_ref]
        self.parent.record['captured_application']=self.write('wrong-index.json',index)
        with self.assertRaisesRegex(p.ProtocolError,'SOURCE'):s.begin_capture(self.parent)
        self.assertEqual(self.daemon.calls,[])
    def test_duplicate_final_phase_and_missing_real_v2_replay_refuse_before_capture(self):
        index=json.loads((self.root/'index.json').read_bytes());index['phases']*=2
        self.parent.record['captured_application']=self.write('duplicate-index.json',index)
        with self.assertRaises(p.ProtocolError):s.begin_capture(self.parent)
        self.assertEqual(self.daemon.calls,[])
    def test_missing_v2_replay_has_no_v1_fallback(self):
        with patch.object(d.proof,'replay_v2',None):
            with self.assertRaisesRegex(p.ProtocolError,'UNSUPPORTED'):s.begin_capture(self.parent)
        self.assertEqual(self.daemon.calls,[])
    def test_original_target_identity_substitution_is_not_final_witness_metadata(self):
        identity=json.loads((self.root/'identity.stdout').read_bytes());identity['system_identifier']='124'
        output=self.write('other-identity.stdout',identity)
        command=json.loads((self.root/'identity.json').read_bytes());command['stdout']=output
        ref=self.write('other-identity.json',command)
        index=json.loads((self.root/'index.json').read_bytes())
        wrapper=json.loads((self.root/'resources.json').read_bytes());wrapper['target_identity']=ref
        index['resources']=self.write('other-resources.json',wrapper)
        self.parent.checkpoint['witness_identity']['command']=ref
        path=self.root/p.ARTIFACT_NAMES['disposal-resource-checkpoint'];path.unlink()
        index['disposal_checkpoint']=self.write(path.name,self.parent.checkpoint)
        self.parent.checkpoint_ref['sha256']=index['disposal_checkpoint']['sha256']
        self.parent.record['captured_application']=self.write('other-index.json',index)
        with self.assertRaisesRegex(p.ProtocolError,'IDENTITY'):s.begin_capture(self.parent)
        self.assertEqual(self.daemon.calls,[])
    def test_before_delete_expiry_preserves_and_does_not_refresh_publication_clock(self):
        start=self.parent.disposal_deadline;cap=s.begin_capture(self.parent);ready=s.capture_all(cap)
        self.assertEqual(ready._session.deadline,start)
        with patch.object(s.time,'monotonic',return_value=start+1):
            with self.assertRaises(p.ProtocolError):s.dispose(ready)
        self.no_delete();self.assertFalse((self.backup/'preserved.json').exists())
        self.assertEqual(ready._session.phase,'UNKNOWN');self.assertTrue(self.marker_active)
    def test_insufficient_delete_reserve_preserves_without_900_restart(self):
        cap=s.begin_capture(self.parent);ready=s.capture_all(cap);deadline=self.parent.disposal_deadline
        with patch.object(s.time,'monotonic',return_value=deadline-179):
            with self.assertRaises(p.ProtocolError):s.validate_disposal(ready)
        self.no_delete();self.assertEqual(ready._session.deadline,deadline)
    def test_slow_observed_backup_proof_refuses_before_first_delete_intent(self):
        ready=s.capture_all(s.begin_capture(self.parent));session=ready._session
        deadline=session.deadline;clock=[deadline-360.];verify=session.verify_backup
        def slow():
            result=verify();clock[0]+=60.;return result
        with patch.object(s.time,'monotonic',side_effect=lambda:clock[0]),patch.object(session,'verify_backup',side_effect=slow):
            with self.assertRaisesRegex(p.ProtocolError,'LIMIT'):s.dispose(ready)
        self.no_delete();self.assertFalse((self.backup/'intent-delete-container.json').exists())
        self.assertEqual(session.deadline,deadline);self.assertEqual(session.phase,'UNKNOWN')
        self.assertTrue(self.marker_active)
    def test_terminal_capacity_is_preserved_by_normal_writes_and_bounded_on_failure(self):
        cap=s.begin_capture(self.parent);session=cap._session
        free=policy.record()['storage']['continuous_minimum_free_bytes']+d.io.V2_FAILURE_BYTES
        with patch.object(d.os,'statvfs',return_value=SimpleNamespace(f_bavail=free,f_frsize=1)):
            with self.assertRaises(p.ProtocolError):session._write('ordinary.json',b'x')
            session.terminal(RuntimeError('synthetic failure'))
        self.assertFalse((self.backup/'ordinary.json').exists())
        raw=(self.backup/'incomplete.json').read_bytes()
        self.assertLessEqual(len(raw),d.io.V2_FAILURE_BYTES)
        self.assertEqual(json.loads(raw)['status'],'UNKNOWN');self.no_delete()
    def test_external_space_loss_keeps_unknown_token_and_never_spends_floor_for_diagnostic(self):
        cap=s.begin_capture(self.parent);self.daemon.corrupt=True
        with patch.object(d.os,'statvfs',return_value=SimpleNamespace(f_bavail=2*1024**3,f_frsize=1)):
            with self.assertRaises(p.ProtocolError):s.capture_all(cap)
        self.assertEqual(cap._session.phase,'UNKNOWN');self.assertTrue(self.marker_active)
        self.assertTrue((self.backup/'intent.json').exists())
        self.assertFalse((self.backup/'incomplete.json').exists());self.no_delete()
    def test_manifest_pending_bytes_floor_refuses_before_publish(self):
        cap=s.begin_capture(self.parent)
        floor=policy.record()['storage']['continuous_minimum_free_bytes']
        with patch.object(d.os,'statvfs',return_value=SimpleNamespace(f_bavail=floor+1,f_frsize=1)):
            with self.assertRaises(p.ProtocolError):s.capture_all(cap)
        self.no_delete();self.assertFalse((self.backup/'backup-manifest.json').exists())
    def test_lost_parent_and_unknown_delete_outcome_are_permanently_unknown(self):
        cap=s.begin_capture(self.parent);ready=s.capture_all(cap);self.daemon.unknown=True
        with self.assertRaises(TimeoutError):s.dispose(ready)
        self.assertEqual(len([row for row in self.daemon.calls if row[0]=='delete']),1)
        with self.assertRaises(p.ProtocolError):s.dispose(ready)
        self.assertEqual(json.loads((self.backup/'incomplete.json').read_bytes())['status'],'UNKNOWN')
    def test_lost_authority_before_delete_keeps_unknown_not_preserved(self):
        cap=s.begin_capture(self.parent);ready=s.capture_all(cap)
        self.parent.guard=lambda:p.require(False,'BINDING')
        with self.assertRaises(p.ProtocolError):s.validate_disposal(ready)
        self.no_delete();self.assertEqual(json.loads((self.backup/'incomplete.json').read_bytes())['status'],'UNKNOWN')


class Boundary(unittest.TestCase):
    def test_forged_caps_and_readonly_registered_parent_refuse_before_io(self):
        for cls in (s.CaptureAdmission,s.BackupReady,s.CompletedDisposal):
            with self.assertRaises(p.ProtocolError):cls()
            with self.assertRaises(p.ProtocolError):s.dispose(object.__new__(cls))
        import witness_parent_authority as authority
        registered=object.__new__(authority.RegisteredWitness)
        with patch.object(d,'_backup_folder',side_effect=AssertionError('no IO')):
            for candidate in ({},registered):
                with self.assertRaises(p.ProtocolError):s.begin_capture(candidate)


if __name__=='__main__':unittest.main()
