"""Creation/argv leaves only; never mint Owner or run Popen/Native/Root APIs."""
from contextlib import ExitStack
import ast
import fcntl
import os
import time
from pathlib import Path
from types import SimpleNamespace
import tempfile
import unittest
from unittest.mock import patch
import witness_parent_owner as owner
import witness_owner_admission as admission
import witness_parent_owner_records as records


class CreationLeaves(unittest.TestCase):
    def test_fresh_source_pipes_have_single_parent_and_child_ends_exact_passfds(self):
        with ExitStack() as stack:
            folder=Path(stack.enter_context(tempfile.TemporaryDirectory(dir='/private/tmp')))
            handles=[]
            for n in range(4):
                fd=os.open(folder/str(n),os.O_CREAT|os.O_EXCL|os.O_RDWR,0o600)
                handles.append(stack.enter_context(os.fdopen(fd,'a')))
                fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
            value=SimpleNamespace(_leases=SimpleNamespace(_handles=handles[:3]),
                _visibility=SimpleNamespace(_fd=handles[3].fileno()))
            try:
                fds=owner._pipes(value)
                self.assertEqual(len(value._pipes['parent']),2);self.assertEqual(len(value._pipes['child']),2)
                self.assertTrue(set(value._pipes['parent']).isdisjoint(value._pipes['child']))
                passed=records.descriptors(fds,uid=os.geteuid())
                self.assertEqual(passed,[h.fileno() for h in handles]+list(value._pipes['child']))
                self.assertTrue(set(value._pipes['parent']).isdisjoint(passed))
                self.assertTrue(all(not os.get_inheritable(fd) for fd in (*value._pipes['parent'],*value._pipes['child'])))
                for fd in value._pipes['child']:admission.close_endpoint(fd)
                self.assertTrue(all(admission._ENDPOINTS[fd]['closed'] for fd in value._pipes['child']))
            finally:
                for fd in (*value._pipes['parent'],*value._pipes['child']):
                    if not admission._ENDPOINTS[fd]['closed']:admission.close_endpoint(fd)

    def test_actual_source_popen_has_exact_passfds_and_no_shell_or_pipe_chmod(self):
        tree=ast.parse(Path(owner.__file__).read_text())
        calls=[n for n in ast.walk(tree) if isinstance(n,ast.Call)]
        popens=[n for n in calls if isinstance(n.func,ast.Attribute) and n.func.attr=='Popen']
        self.assertEqual(len(popens),1);call=popens[0];kw={n.arg:n.value for n in call.keywords}
        self.assertIs(kw['close_fds'].value,True);self.assertIs(kw['start_new_session'].value,True)
        self.assertEqual(kw['pass_fds'].id,'passed');self.assertNotIn('shell',kw)
        self.assertFalse(any(isinstance(n.func,ast.Attribute) and n.func.attr in ('fchmod','chmod') for n in calls))


class SpawnDeadline(unittest.TestCase):
    """Negative dispatch with actual isolated lease capability; no Owner success."""
    def test_setup_expiry_or_failure_is_caught_before_popen(self):
        for failure in (False,True):
            with self.subTest(failure=failure),ExitStack() as stack:
                folder=Path(stack.enter_context(tempfile.TemporaryDirectory(dir='/private/tmp'))).resolve()
                (folder/'.tmp').mkdir(mode=0o700);c=owner.preparation.original.completion_module()
                stack.enter_context(patch.object(c.f.p,'ROOT',folder));stack.enter_context(patch.object(owner.f,'ROOT',folder))
                stack.enter_context(patch.object(owner.quarantine,'ROOT',folder))
                stack.enter_context(patch.object(c.f.p,'quarantine_module',return_value=owner.quarantine))
                stack.enter_context(patch.object(owner.preparation.original,'completion_module',return_value=c))
                leases=owner.preparation.acquire_leases();stack.callback(leases._close)
                value=object.__new__(owner.Owner)
                for name,item in dict(_root=folder/'.tmp/w-0123456789abcdef',_epoch='prefixture',
                    _deadline_ns=10_000_000_000,_pid=os.getpid(),_phase='PREPARING',_leases=leases,
                    _visibility=None,_marker=None,_child=None).items():object.__setattr__(value,name,item)
                owner._OWNERS[id(value)]=value;stack.callback(owner._OWNERS.pop,id(value))
                def row(fd,kind='regular',access='readwrite'):
                    return dict(fd=fd,dev=f'{1 if kind=="regular" else 0:016x}',ino=f'{fd:016x}',
                        mode=0o600 if kind=='regular' else 0o660,uid=os.geteuid(),kind=kind,access=access)
                fds=dict(leases=[dict(role=role,descriptor=row(100+n)) for n,role in enumerate(records.ROLES)],
                    visibility=row(103),request=row(104,'pipe','read'),response=row(105,'pipe','write'))
                clock=[1.0]
                def setup(_):
                    if failure:raise OSError('synthetic setup failure')
                    clock[0]=11.0;return fds
                with patch.object(owner,'_pipes',side_effect=setup),patch.object(owner.time,'monotonic',side_effect=lambda:clock[0]),\
                  patch.object(owner.subprocess,'Popen',side_effect=AssertionError('NO_EXPIRED_SPAWN')) as spawn,\
                  self.assertRaises((OSError,owner.p.ProtocolError)):owner.spawn(value)
                spawn.assert_not_called();self.assertEqual(value._phase,'UNKNOWN')


if __name__=='__main__':unittest.main(verbosity=2)
