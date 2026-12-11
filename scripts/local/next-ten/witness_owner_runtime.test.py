"""Owned synthetic marker IO only; no live owner/inheritance/Parent success claim."""
import ast
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import witness_owner_runtime as runtime
import witness_parent_prepare as prepare
import witness_engine as engine
import witness_protocol as p


class BorrowedCustodyLeaves(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(dir='/private/tmp');self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name).resolve();(self.root/'.tmp').mkdir(mode=0o700)
        self.attempt=self.root/'.tmp/w-0123456789abcdef'
        self.patches=[patch.object(runtime.f,'ROOT',self.root),patch.object(runtime.quarantine,'ROOT',self.root)]
        for item in self.patches:item.start();self.addCleanup(item.stop)
        self.marker=runtime.quarantine.begin(self.root,attempt_root=self.attempt)
        self.addCleanup(lambda:self.marker.close_unknown() if not self.marker.closed else None)
        info=os.fstat(self.marker.directory)
        self.expected=dict(dev=self.marker.inode[0],ino=self.marker.inode[1],directory_dev=info.st_dev,
            directory_ino=info.st_ino,sha256=p.digest(self.marker.raw))
    def test_no_record_or_forged_admission_can_adopt_before_any_private_io(self):
        for value in ({},None,object.__new__(runtime.admission.OwnerAdmission)):
            with self.subTest(value=type(value)),patch.object(os,'open',side_effect=AssertionError('NO_FORGED_PRIVATE_OPEN')):
                with self.assertRaises(p.ProtocolError):runtime.adopt(value)
        with self.assertRaises(p.ProtocolError):runtime.OwnerRuntime()
        with self.assertRaises(p.ProtocolError):runtime.BorrowedMarker()
    def test_actual_marker_identity_bytes_root_and_directory_are_joined(self):
        deadline=runtime.admission.time.monotonic()+10
        fd=runtime._directory(self.expected,deadline=deadline)
        try:self.assertEqual(runtime._marker_bytes(fd,self.expected,root=self.attempt,deadline=deadline),self.marker.raw)
        finally:os.close(fd)
        with self.assertRaises(p.ProtocolError):runtime._marker_bytes(self.marker.directory,self.expected,
            root=self.attempt.with_name('w-'+'b'*16),deadline=deadline)
        path=runtime.quarantine.location(self.root);path.rename(path.with_suffix('.old'))
        path.write_bytes(self.marker.raw);path.chmod(0o600)
        with self.assertRaises(p.ProtocolError):runtime._marker_bytes(self.marker.directory,self.expected,
            root=self.attempt,deadline=deadline)
    def test_open_crossing_expiry_has_no_marker_content_read(self):
        clock=[599.9];actual=os.open;fdopen=os.fdopen;reads=[];streams=[]
        def opened(path,flags,*args,**kwargs):
            self.assertTrue(flags&os.O_NONBLOCK);fd=actual(path,flags,*args,**kwargs);clock[0]=601.0;return fd
        def watched(fd,*args,**kwargs):
            stream=fdopen(fd,*args,**kwargs);streams.append(stream)
            class Watch:
                def __enter__(self):return self
                def __exit__(self,*exc):return stream.__exit__(*exc)
                def fileno(self):return stream.fileno()
                def read(self,*args):reads.append(True);return stream.read(*args)
            return Watch()
        with patch.object(p.time,'monotonic',side_effect=lambda:clock[0]),patch.object(os,'open',side_effect=opened),patch.object(os,'fdopen',side_effect=watched):
            with self.assertRaises(p.ProtocolError):runtime._marker_bytes(self.marker.directory,self.expected,root=self.attempt,deadline=600.0)
        self.assertEqual(reads,[]);self.assertTrue(streams[0].closed)
    def test_borrowed_source_never_unlinks_unlocks_or_reacquires(self):
        tree=ast.parse(Path(runtime.__file__).read_text())
        calls=[node.func.attr for node in ast.walk(tree) if isinstance(node,ast.Call) and isinstance(node.func,ast.Attribute)]
        self.assertFalse(set(calls)&{'flock','unlink','lease','acquire_leases'})
        value=object.__new__(runtime.BorrowedMarker)
        for action in (value.finish,lambda:value.finish_checked(None),lambda:value.finish_disposal(None)):
            with self.assertRaises(p.ProtocolError):action()
    def test_actual_helper_is_fixed_producer_inventory_only(self):
        name='scripts/local/next-ten/witness_owner_runtime.py'
        self.assertIn(name,prepare.execution_paths());self.assertNotIn(name,engine.ENGINE_FILES)


class CapturedSourceMemory(unittest.TestCase):
    def test_same_original_bound_or_captured_default_only(self):
        import time
        bound=time.monotonic()+10.0;reader=runtime._source_bytes({'package.json':b'{}'},deadline=bound)
        self.assertEqual(reader('package.json'),b'{}')
        self.assertEqual(reader('package.json',deadline=bound),b'{}')
        for invalid in (None,True,1,int(bound),bound-1,bound+1):
            with self.subTest(invalid=invalid),self.assertRaises(p.ProtocolError):reader('package.json',deadline=invalid)
    def test_expiry_at_actual_memory_tail_returns_no_value(self):
        clock=[599.9]
        with patch.object(runtime.time,'monotonic',side_effect=lambda:clock[0]):
            reader=runtime._source_bytes({'package.json':b'{}'},deadline=600.0)
            actual=p.read_budget;calls=[]
            def budget(deadline):
                calls.append(deadline)
                if len(calls)==2:clock[0]=601.0
                return actual(deadline)
            with patch.object(p,'read_budget',side_effect=budget),self.assertRaises(p.ProtocolError):reader('package.json')
        self.assertEqual(calls,[600.0,600.0])
    def test_private_lookalike_and_mutable_body_never_become_source(self):
        import time
        bound=time.monotonic()+10.0
        with self.assertRaises(p.ProtocolError):runtime._source_bytes({'.tmp/status.json':b'{}'},deadline=bound)
        reader=runtime._source_bytes({'package.json':bytearray(b'{}')},deadline=bound)
        with self.assertRaises(p.ProtocolError):reader('package.json')


if __name__=='__main__':unittest.main()
