"""Negative Owner-state models plus pure fixed route construction, never S."""
import ast
import os
from pathlib import Path
import threading
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import witness_owner_final_fresh as fresh
import witness_parent_owner as outer


class FinalOperation(unittest.TestCase):
    def model(self):
        # Incomplete registry-local negative model. No baseline, actual Owner
        # preparation, inherited OFD or successful live capability is asserted.
        owner=object.__new__(outer.Owner)
        for key,value in dict(_pid=os.getpid(),_phase='TERMINAL_LOCKED',_returned=True,
            _child=SimpleNamespace(returncode=0),_known_waits=({'actual_exit':0},),
            _publication_anchor=fresh.p.canonical(dict(deadline_ns=int((time.monotonic()+30)*1e9))),
            _wait_completed_ns=None).items():object.__setattr__(owner,key,value)
        outer._OWNERS[id(owner)]=owner
        self.addCleanup(outer._OWNERS.pop,id(owner))
        self.addCleanup(lambda:fresh._STATES.pop(id(owner),None));return owner

    def test_unproven_owner_wait_refuses_pre_io_and_consumes_attempt(self):
        owner=self.model()
        with patch.object(fresh.p,'read_ref',side_effect=AssertionError('NO_UNCONNECTED_READ')),\
          patch.object(outer.os,'open',side_effect=AssertionError('NO_UNCONNECTED_OPEN')):
            with self.assertRaises(fresh.p.ProtocolError) as caught:fresh.verify_backup(owner)
            self.assertEqual(caught.exception.code,'BINDING')
            self.assertEqual(owner._phase,'UNKNOWN')
            state=fresh._STATES[id(owner)];self.assertEqual(state['phase'],'UNKNOWN')
            self.assertFalse(state['lock'].locked())
            with self.assertRaises(fresh.p.ProtocolError):fresh.verify_backup(owner)

    def test_plain_records_and_registered_witness_cannot_claim_operation(self):
        for value in ({'phase':'TERMINAL_LOCKED'},SimpleNamespace(_phase='TERMINAL_LOCKED')):
            with patch.object(fresh.p,'read_ref') as read,self.assertRaises(fresh.p.ProtocolError):
                fresh.verify_backup(value)
            read.assert_not_called()

    def test_every_baseexception_sticks_before_any_guard_or_read(self):
        owner=self.model()
        with self.assertRaises(KeyboardInterrupt):
            with fresh._operation(owner):raise KeyboardInterrupt()
        self.assertEqual(owner._phase,'UNKNOWN')
        self.assertEqual(fresh._STATES[id(owner)]['phase'],'UNKNOWN')
        with self.assertRaises(fresh.p.ProtocolError):
            with fresh._operation(owner):raise AssertionError('NO_RETRY')

    def test_nonblocking_overlap_cannot_consume_other_active_operation(self):
        owner=self.model();errors=[]
        def other():
            try:
                with fresh._operation(owner):errors.append('UNEXPECTED_ENTRY')
            except fresh.p.ProtocolError as error:errors.append(error.code)
        with self.assertRaisesRegex(RuntimeError,'end negative model'):
            with fresh._operation(owner):
                thread=threading.Thread(target=other);thread.start();thread.join(timeout=2)
                self.assertFalse(thread.is_alive());self.assertEqual(errors,['EXISTS'])
                self.assertEqual(fresh._STATES[id(owner)]['phase'],'RUNNING')
                self.assertEqual(owner._phase,'TERMINAL_LOCKED')
                raise RuntimeError('end negative model')
        self.assertEqual(owner._phase,'UNKNOWN')

    def test_plain_context_completion_is_not_a_fresh_result(self):
        owner=self.model()
        with self.assertRaises(fresh.p.ProtocolError) as caught:
            with fresh._operation(owner):pass
        self.assertEqual(caught.exception.code,'UNSUPPORTED')
        self.assertEqual(owner._phase,'UNKNOWN')

    def test_getter_requires_active_operation_before_file_io(self):
        owner=self.model()
        with patch.object(fresh.p,'read_ref') as read,self.assertRaises(fresh.p.ProtocolError):
            fresh.owner_backup_inputs(owner)
        read.assert_not_called();self.assertNotIn(id(owner),fresh._STATES)

    def test_all_postsemantic_and_admin_phases_refuse_before_claim(self):
        for phase in ('SEMANTIC_DURABLE','T1','S_ADMIN','CLEARING','ADMIN','UNKNOWN'):
            owner=self.model();object.__setattr__(owner,'_phase',phase)
            with self.subTest(phase=phase),patch.object(fresh.p,'read_ref') as read,\
              self.assertRaises(fresh.p.ProtocolError):fresh.verify_backup(owner)
            read.assert_not_called();self.assertNotIn(id(owner),fresh._STATES)


class ReadOnlySurface(unittest.TestCase):
    def facts(self):
        return {'before':{'expected_installed':{'protected':{'ids':{
            'containers':['a'*64],'networks':['b'*64],'volumes':['protected_volume']}}}},
            'resources':{'db_container':'c'*64,'network':'d'*64,'volume':'old_volume'}}
    def test_fixed_targets_bind_old_resources_and_retained_protected_ids(self):
        inputs=self.facts();paths=fresh._targets(inputs);prefix='/v'+fresh.daemon.f.SDK_API_MAX
        self.assertIn(prefix+'/containers/'+'a'*64+'/json',paths)
        self.assertIn(prefix+'/containers/'+'c'*64+'/json',paths)
        self.assertIn(prefix+'/volumes/old_volume',paths)
        self.assertIn(prefix+'/volumes/protected_volume',paths)
        self.assertNotIn(prefix+'/containers/'+'e'*64+'/json',paths)
        self.assertNotIn(prefix+'/volumes/replacement',paths)
        self.assertIsInstance(paths,frozenset)
    def test_bad_retained_names_refuse_before_any_socket(self):
        for name in ('../foreign','a?force=1','a/b','',123):
            inputs=self.facts();inputs['resources']['volume']=name
            with self.subTest(name=name),patch.object(fresh.daemon.socket,'socket') as socket,\
              self.assertRaises(fresh.p.ProtocolError):fresh._targets(inputs)
            socket.assert_not_called()
    def test_direct_base_has_no_delete_capture_or_disposal_parent(self):
        self.assertEqual(fresh.OwnerReadOnlyDaemon.__bases__,(fresh.daemon.Daemon,))
        for name in ('delete','capture','archive'):
            self.assertFalse(hasattr(fresh.OwnerReadOnlyDaemon,name))
        tree=ast.parse(Path(fresh.__file__).read_text())
        calls=[node for node in ast.walk(tree) if isinstance(node,ast.Call)]
        self.assertFalse(any(isinstance(node.func,ast.Attribute) and
            node.func.attr in ('replay_v2','assemble_v2','unlink','remove','rename','Popen') for node in calls))
    def test_no_raw_object_or_plain_dict_can_open_readonly_daemon(self):
        with patch.object(fresh.daemon.socket,'socket') as socket,self.assertRaises(fresh.p.ProtocolError):
            fresh.OwnerReadOnlyDaemon({'status':'WAITED_ZERO'})
        socket.assert_not_called()
    def test_no_plain_owner_can_probe_worker_group(self):
        with patch.object(fresh.os,'killpg') as probe,self.assertRaises(fresh.p.ProtocolError):
            fresh._group_absent({'pid':12345},12345)
        probe.assert_not_called()


if __name__=='__main__':unittest.main(verbosity=2)
