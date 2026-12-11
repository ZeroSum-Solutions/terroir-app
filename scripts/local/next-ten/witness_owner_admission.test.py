"""Inert kernel descriptors/frames. No Popen, Root baseline or live-owner claim."""
from contextlib import ExitStack
import fcntl
import os
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import patch
import witness_owner_admission as a
import witness_parent_owner_records as records
import witness_protocol as p


class DescriptorBoundaries(unittest.TestCase):
    def setUp(self):
        self.stack=ExitStack();self.addCleanup(self.stack.close)
        temp=self.stack.enter_context(tempfile.TemporaryDirectory(dir='/private/tmp'))
        self.root=Path(temp).resolve();(self.root/'.tmp').mkdir(mode=0o700)
        self.stack.enter_context(patch.object(a.f,'ROOT',self.root))
        self.handles=[]
        for name in (*('next-ten-20261014-'+role+'.lock' for role in records.ROLES),
                     'next-ten-witness-publication.lock'):
            path=self.root/'.tmp'/name;fd=os.open(path,os.O_RDWR|os.O_CREAT|os.O_EXCL,0o600)
            self.handles.append(fd);self.stack.callback(os.close,fd)
            fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
        self.request,self.request_write=os.pipe();self.response_read,self.response=os.pipe()
        for fd,access in ((self.request,'read'),(self.request_write,'write'),(self.response_read,'read'),(self.response,'write')):
            a._register_endpoint(fd,access=access);self.stack.callback(self.close,fd)
        self.fds=dict(leases=[dict(role=role,descriptor=a._descriptor(fd,access='readwrite',regular=True))
            for role,fd in zip(records.ROLES,self.handles)],
            visibility=a._descriptor(self.handles[3],access='readwrite',regular=True),
            request=a._descriptor(self.request,access='read',regular=False),
            response=a._descriptor(self.response,access='write',regular=False))
    def close(self,fd):
        if not a._ENDPOINTS[fd]['closed']:a.close_endpoint(fd)
    def test_actual_six_descriptor_access_identity_and_fixed_paths_are_observed(self):
        self.assertEqual(a.observe(self.fds),self.fds)
        for field in ('dev','ino','mode','uid','access','kind'):
            changed={**self.fds,'visibility':{**self.fds['visibility']}}
            changed['visibility'][field]=dict(dev='f'*16,ino='f'*16,mode=0o644,uid=os.getuid()+1,
                access='read',kind='pipe')[field]
            with self.subTest(field=field),self.assertRaises(p.ProtocolError):a.observe(changed)
    def test_opened_foreign_file_or_wrong_access_cannot_be_adopted(self):
        path=self.root/'.tmp/next-ten-20261014-controller.lock';path.rename(path.with_name('old'))
        path.write_bytes(b'');path.chmod(0o600)
        with self.assertRaises(p.ProtocolError):a.observe(self.fds)
        for fd,access,regular in ((self.request,'write',False),(self.handles[3],'read',True),
                                  (self.request,'read',True),(self.handles[3],'readwrite',False)):
            with self.assertRaises(p.ProtocolError):a._descriptor(fd,access=access,regular=regular)
    def test_no_constructor_forgery_or_environment_can_reach_private_owner_records(self):
        with self.assertRaises(p.ProtocolError):a.OwnerAdmission()
        for value in ({},None,object.__new__(a.OwnerAdmission)):
            with patch.object(a.os,'fstat',side_effect=AssertionError('NO_FORGED_FD_READ')),self.assertRaises(p.ProtocolError):a.validate(value)
        with patch.object(a.os,'environ',{}),patch.object(a.store,'read_stage',side_effect=AssertionError('NO_PRIVATE_IO')),\
          self.assertRaises(p.ProtocolError):a.admit(self.root/'.tmp/w-0123456789abcdef',expected_epoch='prefixture',fds=self.fds)
    def test_canonical_single_frame_and_bounded_response_use_actual_anonymous_pipes(self):
        record=dict(version=2,fixed='synthetic control')
        os.write(self.request_write,p.canonical(record));self.assertEqual(a._receive(self.request,deadline=time.monotonic()+1),record)
        a._send(self.response,record,deadline=time.monotonic()+1)
        self.assertEqual(os.read(self.response_read,8192),p.canonical(record))
        for raw in (b'{}\n{}\n',b'{"a":1,"a":2}\n',b'{"a":NaN}\n'):
            os.write(self.request_write,raw)
            with self.assertRaises(p.ProtocolError):a._receive(self.request,deadline=time.monotonic()+1)
        with self.assertRaises(p.ProtocolError):a._receive(self.request,deadline=time.monotonic()-1)
        with self.assertRaises(p.ProtocolError):a._send(self.response,record,deadline=time.monotonic()-1)

    def test_closed_custody_never_revives_on_fd_or_inode_collision(self):
        held=a._ENDPOINTS[self.request];info=os.fstat(self.request);a.close_endpoint(self.request)
        with patch.object(a.os,'fstat',return_value=info) as observed,self.assertRaises(p.ProtocolError):
            a._endpoint(self.request,access='read')
        observed.assert_not_called();self.assertFalse(held['live'])

    def test_close_then_raise_is_once_only_and_never_retries_numeric_fd(self):
        close=os.close;calls=[]
        def uncertain(fd):calls.append(fd);close(fd);raise OSError('synthetic close uncertainty')
        with patch.object(a.os,'close',side_effect=uncertain),self.assertRaises(OSError):a.close_endpoint(self.response)
        with patch.object(a.os,'close',side_effect=AssertionError('NO_NUMERIC_RETRY')),self.assertRaises(p.ProtocolError):
            a.close_endpoint(self.response)
        self.assertEqual(calls,[self.response]);self.assertTrue(a._ENDPOINTS[self.response]['closed'])

    def test_exact_nonblocking_flags_and_full_mode_refuse_unknown_bits(self):
        a._io(self.request,access='read')
        self.assertEqual(fcntl.fcntl(self.request,fcntl.F_GETFL),os.O_RDONLY|os.O_NONBLOCK)
        with patch.object(a.fcntl,'fcntl',return_value=os.O_RDONLY|os.O_NONBLOCK|os.O_APPEND),self.assertRaises(p.ProtocolError):
            a._descriptor(self.request,access='read',regular=False,nonblocking=True)
        from types import SimpleNamespace
        info=os.fstat(self.request)
        for key,value in (('st_mode',0o010600),('st_nlink',1),('st_dev',1),('st_uid',os.geteuid()+1)):
            fields={n:getattr(info,n) for n in ('st_mode','st_nlink','st_dev','st_uid','st_ino')};fields[key]=value
            with patch.object(a.os,'fstat',return_value=SimpleNamespace(**fields)),self.assertRaises(p.ProtocolError):
                a._descriptor(self.request,access='read',regular=False,nonblocking=True)

    def test_child_cloexec_precedes_any_frame_or_private_source_read(self):
        class Stop(Exception):pass
        def first_frame(*args,**kwargs):
            self.assertTrue(all(not os.get_inheritable(fd) for fd in records.descriptors(self.fds,uid=os.geteuid())))
            raise Stop()
        for fd in records.descriptors(self.fds,uid=os.geteuid()):os.set_inheritable(fd,True)
        root=self.root/'.tmp/w-0123456789abcdef'
        with patch.object(a,'_ENDPOINTS',{}),patch.object(a.os,'environ',a.launch.clean_env()),\
          patch.object(a.sys,'orig_argv',records.argv(root,epoch='prefixture',fds=self.fds)),\
          patch.object(a,'_receive',side_effect=first_frame),patch.object(a.store,'read_stage',side_effect=AssertionError('NO_PRIVATE_IO')),\
          self.assertRaises(Stop):a.admit(root,expected_epoch='prefixture',fds=self.fds)

    def test_actual_os_image_is_exact_inner_not_sys_executable_hint(self):
        self.assertEqual(a.actual_image(),dict(path=a.launch.PYTHON,sha256=a.launch.PYTHON_SHA256))

    def test_root_writer_eof_or_unexpected_post_go_byte_permanently_refuses(self):
        a.parent_alive(self.request)
        os.write(self.request_write,b'X')
        with self.assertRaises(p.ProtocolError):a.parent_alive(self.request)
        with patch.object(a.os,'read',side_effect=AssertionError('NO_REVIVED_CHANNEL')),self.assertRaises(p.ProtocolError):
            a.parent_alive(self.request)

    def test_root_writer_death_is_eof_without_numeric_pid_authority(self):
        a.parent_alive(self.request);a.close_endpoint(self.request_write)
        with self.assertRaises(p.ProtocolError):a.parent_alive(self.request)

    def test_malformed_frame_invalidates_custody_without_retry_or_partial_admission(self):
        os.write(self.request_write,b'{ }\n')
        with self.assertRaises(p.ProtocolError):a._receive(self.request,deadline=time.monotonic()+5)
        with patch.object(a.os,'read',side_effect=AssertionError('NO_RETRY_AFTER_FAILED_FRAME')),self.assertRaises(p.ProtocolError):
            a._receive(self.request,deadline=time.monotonic()+5)


class PublicInventoryGate(unittest.TestCase):
    def test_actual_shared_capture_inventory_reader_and_gate_accept_owner_source(self):
        import witness_parent_prepare as prepare
        names=prepare.execution_paths()
        self.assertIn('scripts/local/next-ten/witness_parent_owner.py',names)
        self.assertIn('scripts/local/next-ten/witness_owner_admission.py',names)
        files={name:p.digest(prepare.public_source(name)) for name in names}
        read,write=os.pipe()
        a._register_endpoint(read,access='read');a._register_endpoint(write,access='write')
        value=dict(clock=dict(deadline_ns=int((time.monotonic()+30)*1e9)),
            fds=dict(request=dict(fd=read)),source_files=files)
        try:
            a._public(value) # Actual fixed inventory + actual authorized public reader.
            bad={**value,'source_files':{n:v for n,v in files.items() if n!='scripts/local/next-ten/witness_parent_owner.py'}}
            with patch.object(prepare,'public_source',side_effect=AssertionError('NO_PARTIAL_INVENTORY_READ')),self.assertRaises(p.ProtocolError):
                a._public(bad)
        finally:
            a.close_endpoint(read);a.close_endpoint(write)


class FrameBoundaries(unittest.TestCase):
    class Selector:
        def __enter__(self):return self
        def __exit__(self,*args):pass
        def register(self,*args):pass
        def select(self,timeout):return [(None,1)]
    def record(self,size):
        value={'x':'a'*(size-9)};self.assertEqual(len(p.canonical(value)),size);return value
    def receiving(self,raw,*,single=False,clock=None):
        chunks=bytearray(raw);requested=[]
        def read(fd,count):
            requested.append(count)
            if not chunks:raise BlockingIOError()
            size=min(count,1 if single else len(chunks));value=bytes(chunks[:size]);del chunks[:size]
            if clock is not None:clock[0]+=1.0
            return value
        stack=ExitStack();stack.enter_context(patch.object(a,'_io'))
        stack.enter_context(patch.object(a.selectors,'DefaultSelector',self.Selector))
        stack.enter_context(patch.object(a.os,'read',side_effect=read))
        return stack,requested
    def test_all_frame_boundaries_shortreads_and_exact_complete_ack(self):
        for size in (511,512,513,1120,8191,8192,8193):
            value=self.record(size);stack,requested=self.receiving(p.canonical(value),single=True)
            with self.subTest(size=size),stack:
                if size<=a.MAX_OWNER_FRAME:self.assertEqual(a._receive(101,deadline=time.monotonic()+5),value)
                else:
                    with self.assertRaises(p.ProtocolError):a._receive(101,deadline=time.monotonic()+5)
            self.assertLessEqual(max(requested),a.MAX_OWNER_FRAME+1)
    def test_source_shaped_full_bootstrap_ack_survives_one_byte_stream(self):
        import importlib.util
        spec=importlib.util.spec_from_file_location('owner_ack_fixture',Path(a.__file__).with_name('witness_parent_owner_records.test.py'))
        module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module);f=module.fixture()
        raw=p.canonical(f['ack']);self.assertGreater(len(raw),512)
        stack,_=self.receiving(raw,single=True)
        with stack:value=a._receive(101,deadline=time.monotonic()+5)
        self.assertEqual(records.validate_bootstrap(value,root=f['root'],launch_value=f['launch'],expected_epoch='prefixture'),f['ack'])
    def test_selector_return_after_original_deadline_never_dispatches_read_or_write(self):
        clock=[599.9]
        class Late(self.Selector):
            def select(self,timeout):clock[0]=601.0;return [(None,1)]
        for direction in ('read','write'):
            clock[0]=599.9
            with self.subTest(direction=direction),patch.object(a,'_io'),patch.object(a.time,'monotonic',side_effect=lambda:clock[0]),\
              patch.object(a.selectors,'DefaultSelector',Late),patch.object(a.os,'read',side_effect=AssertionError('NO_EXPIRED_READ')),\
              patch.object(a.os,'write',side_effect=AssertionError('NO_EXPIRED_WRITE')),self.assertRaises(p.ProtocolError):
                if direction=='read':a._receive(101,deadline=600.0)
                else:a._send(102,{'fixed':'control'},deadline=600.0)
    def test_shortwrites_preserve_each_byte_and_cap(self):
        for size in (511,512,513,1120,8191,8192,8193):
            value=self.record(size);written=bytearray();chunks=[]
            def write(fd,raw):chunks.append(len(raw));written.extend(raw[:1]);return 1
            with self.subTest(size=size),patch.object(a,'_io'),patch.object(a.selectors,'DefaultSelector',self.Selector),\
              patch.object(a.os,'write',side_effect=write):
                if size<=a.MAX_OWNER_FRAME:self.assertIsNone(a._send(102,value,deadline=time.monotonic()+5))
                else:
                    with self.assertRaises(p.ProtocolError):a._send(102,value,deadline=time.monotonic()+5)
            self.assertEqual(bytes(written),p.canonical(value) if size<=a.MAX_OWNER_FRAME else b'')
            self.assertTrue(all(n<=a.WRITE_CHUNK_CAP for n in chunks))
    def test_once_only_five_second_window_never_renews_on_progress_or_eagain(self):
        for direction in ('read','write','eagain'):
            clock=[1.0];stack,_=self.receiving(p.canonical(self.record(511)),single=True,clock=clock)
            def write(fd,raw):
                clock[0]+=1.0
                if direction=='eagain':raise BlockingIOError()
                return 1
            with self.subTest(direction=direction),stack,patch.object(a.time,'monotonic',side_effect=lambda:clock[0]),\
              patch.object(a.os,'write',side_effect=write),self.assertRaises(p.ProtocolError):
                if direction=='read':a._receive(101,deadline=2400.0)
                else:a._send(102,self.record(511),deadline=2400.0)
            self.assertLessEqual(clock[0],6.0)
    def test_second_frame_trailing_bytes_noncanonical_json_and_early_eof_refuse(self):
        for raw in (b'{}\n{}\n',b'{}\nX',b'{ }\n',b'{"x":1,"x":2}\n',b'{"x":NaN}\n'):
            stack,_=self.receiving(raw)
            with self.subTest(raw=raw),stack,self.assertRaises(p.ProtocolError):a._receive(101,deadline=time.monotonic()+5)
        with patch.object(a,'_io'),patch.object(a.selectors,'DefaultSelector',self.Selector),\
          patch.object(a.os,'read',return_value=b''),self.assertRaises(p.ProtocolError):a._receive(101,deadline=time.monotonic()+5)
    def test_epipe_refuses_without_partial_admission(self):
        with patch.object(a,'_io'),patch.object(a.selectors,'DefaultSelector',self.Selector),\
          patch.object(a.os,'write',side_effect=BrokenPipeError()),self.assertRaises(p.ProtocolError):
            a._send(102,{'x':'synthetic'},deadline=time.monotonic()+5)


class WrittenPipeState(unittest.TestCase):
    def setUp(self):
        self.read,self.write=os.pipe()
        a._register_endpoint(self.read,access='read');a._register_endpoint(self.write,access='write')
        self.addCleanup(self.closed)
    def closed(self):
        for fd in (self.read,self.write):
            if not a._ENDPOINTS[fd]['closed']:a.close_endpoint(fd)
    def test_exact_before_first_write_and_after_two_real_sends(self):
        held=a._ENDPOINTS[self.write];self.assertFalse(held['written'])
        self.assertEqual(fcntl.fcntl(self.write,fcntl.F_GETFL),1)
        a._io(self.write,access='write');self.assertEqual(fcntl.fcntl(self.write,fcntl.F_GETFL),5)
        for n in range(2):
            value=dict(frame=n);a._send(self.write,value,deadline=time.monotonic()+1)
            self.assertTrue(held['written']);self.assertEqual(fcntl.fcntl(self.write,fcntl.F_GETFL),0x10005)
            self.assertEqual(a._receive(self.read,deadline=time.monotonic()+1),value)
            self.assertEqual(fcntl.fcntl(self.read,fcntl.F_GETFL),4)
        with self.assertRaises(p.ProtocolError):a._descriptor(self.write,access='write',regular=False,nonblocking=True)
    def test_first_partial_positive_write_sets_state_before_late_postcheck(self):
        clock=[599.9];real=os.write;held=a._ENDPOINTS[self.write]
        def partial(fd,raw):
            count=real(fd,raw[:1]);clock[0]=601.0;return count
        with patch.object(a.time,'monotonic',side_effect=lambda:clock[0]),patch.object(a.os,'write',side_effect=partial),self.assertRaises(p.ProtocolError):
            a._send(self.write,dict(frame=1),deadline=600.0)
        self.assertTrue(held['written']);self.assertFalse(held['live'])
        self.assertEqual(fcntl.fcntl(self.write,fcntl.F_GETFL),0x10005)
        with patch.object(a.os,'write',side_effect=AssertionError('NO_RETRY')),self.assertRaises(p.ProtocolError):
            a._send(self.write,dict(frame=2),deadline=time.monotonic()+1)
    def test_eagain_before_any_positive_byte_does_not_mint_written_state(self):
        clock=[1.0];held=a._ENDPOINTS[self.write]
        def no_progress(*args):clock[0]=6.0;raise BlockingIOError()
        with patch.object(a.time,'monotonic',side_effect=lambda:clock[0]),patch.object(a.os,'write',side_effect=no_progress),self.assertRaises(p.ProtocolError):
            a._send(self.write,dict(frame=1),deadline=2400.0)
        self.assertFalse(held['written']);self.assertEqual(fcntl.fcntl(self.write,fcntl.F_GETFL),5)
    def test_actual_inherited_sole_writer_sends_twice_after_parent_copy_closes(self):
        import subprocess,json
        code=("import sys,json,fcntl,time;sys.path.insert(0,sys.argv[2]);import witness_owner_admission as a;"
              "fd=int(sys.argv[1]);sys.stdin.buffer.read(1);a._register_endpoint(fd,access='write');"
              "a._send(fd,{'frame':0},deadline=time.monotonic()+1);"
              "a._send(fd,{'frame':1},deadline=time.monotonic()+1);"
              "print(json.dumps({'written':a._ENDPOINTS[fd]['written'],'flags':fcntl.fcntl(fd,fcntl.F_GETFL)}))")
        child=subprocess.Popen([a.launch.PYTHON,'-I','-B','-c',code,str(self.write),str(Path(a.__file__).parent)],
            env=a.launch.clean_env(),stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,
            close_fds=True,pass_fds=(self.write,),start_new_session=True)
        try:
            a.close_endpoint(self.write) # Only child holds a writing OFD before GO.
            out,err=child.communicate(input=b'G',timeout=5)
            self.assertEqual(child.returncode,0);self.assertEqual(err,b'')
            self.assertEqual(json.loads(out),dict(written=True,flags=0x10005))
            self.assertEqual(os.read(self.read,8192),p.canonical(dict(frame=0))+p.canonical(dict(frame=1)))
            with self.assertRaises(ProcessLookupError):os.killpg(child.pid,0)
        finally:
            if child.poll() is None:child.kill()
            child.wait(timeout=3)
            for stream in (child.stdin,child.stdout,child.stderr):
                if stream is not None and not stream.closed:stream.close()

    def test_previously_written_endpoint_cannot_be_adopted_or_sampled_as_fresh(self):
        os.set_blocking(self.write,False);os.write(self.write,b'x')
        with self.assertRaises(p.ProtocolError):a._io(self.write,access='write')
        with patch.dict(a._ENDPOINTS,{},clear=True),self.assertRaises(p.ProtocolError):a._register_endpoint(self.write,access='write')
        for access,regular in (('read',False),('readwrite',True)):
            with patch.object(os,'fstat',side_effect=AssertionError('NO_WRITTEN_ARGUMENT_IO')),self.assertRaises(p.ProtocolError):
                a._descriptor(self.read,access=access,regular=regular,nonblocking=True,written=True)
    def test_dup_or_inherited_write_prevents_original_copy_fresh_registration(self):
        import subprocess
        for inherited in (False,True):
            read,write=os.pipe()
            try:
                self.assertEqual(fcntl.fcntl(write,fcntl.F_GETFL),1)
                if inherited:
                    code="import os,sys;f=int(sys.argv[1]);os.set_blocking(f,False);assert os.write(f,b'x')==1"
                    child=subprocess.Popen([a.launch.PYTHON,'-I','-B','-c',code,str(write)],env=a.launch.clean_env(),
                        stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,
                        close_fds=True,pass_fds=(write,),start_new_session=True)
                    try:
                        self.assertEqual(child.wait(timeout=5),0)
                        with self.assertRaises(ProcessLookupError):os.killpg(child.pid,0)
                    finally:
                        if child.poll() is None:child.kill()
                        child.wait(timeout=3)
                else:
                    duplicate=os.dup(write)
                    try:
                        os.set_blocking(duplicate,False);self.assertEqual(fcntl.fcntl(write,fcntl.F_GETFL),5)
                        self.assertEqual(os.write(duplicate,b'x'),1)
                    finally:os.close(duplicate)
                self.assertEqual(fcntl.fcntl(write,fcntl.F_GETFL),0x10005)
                with patch.dict(a._ENDPOINTS,{},clear=True),self.assertRaises(p.ProtocolError):a._register_endpoint(write,access='write')
            finally:os.close(read);os.close(write)
    def test_endpoint_state_cannot_cross_process_identity_before_descriptor_io(self):
        with patch.object(a.os,'getpid',return_value=os.getpid()+1),patch.object(os,'fstat',side_effect=AssertionError('NO_FOREIGN_ENDPOINT_IO')),self.assertRaises(p.ProtocolError):
            a._endpoint(self.write,access='write')

    def test_closed_generation_never_reuses_written_authority(self):
        a._send(self.write,dict(frame=0),deadline=time.monotonic()+1);old=a._ENDPOINTS[self.write]
        a.close_endpoint(self.write)
        with self.assertRaises(p.ProtocolError):a._endpoint(self.write,access='write')
        self.assertTrue(old['written']);self.assertFalse(old['live'])


class LockedRegularABI(unittest.TestCase):
    def setUp(self):
        self.stack=ExitStack();self.addCleanup(self.stack.close)
        self.root=Path(self.stack.enter_context(tempfile.TemporaryDirectory(dir='/private/tmp')))
    def opened(self,name='regular',flags=os.O_RDWR,mode=0o600):
        path=self.root/name
        if not path.exists():path.touch(mode=mode);path.chmod(mode)
        fd=os.open(path,flags|os.O_NOFOLLOW);self.stack.callback(os.close,fd);return fd
    def refuses(self,fd,code,**kwargs):
        with self.assertRaises(p.ProtocolError) as caught:a._descriptor(fd,access='readwrite',regular=True,**kwargs)
        self.assertEqual(caught.exception.code,code)
    def test_real_direct_dup_and_actual_inherited_descriptor_no_child_flock(self):
        import subprocess,json
        fd=self.opened();fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
        direct=a._descriptor(fd,access='readwrite',regular=True)
        duplicate=os.dup(fd);self.stack.callback(os.close,duplicate)
        self.assertEqual(a._descriptor(duplicate,access='readwrite',regular=True),dict(direct,fd=duplicate))
        code=("import json,sys;sys.path.insert(0,sys.argv[2]);import witness_owner_admission as a;"
              "print(json.dumps(a._descriptor(int(sys.argv[1]),access='readwrite',regular=True)))")
        child=subprocess.Popen([a.launch.PYTHON,'-I','-B','-c',code,str(duplicate),str(Path(a.__file__).parent)],
            env=a.launch.clean_env(),stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.PIPE,
            close_fds=True,pass_fds=(duplicate,),start_new_session=True)
        try:
            out,err=child.communicate(timeout=5);self.assertEqual(child.returncode,0);self.assertEqual(err,b'')
            self.assertEqual(json.loads(out),dict(direct,fd=duplicate))
            with self.assertRaises(ProcessLookupError):os.killpg(child.pid,0)
        finally:
            if child.poll() is None:child.kill()
            child.wait(timeout=3)
            for stream in (child.stdout,child.stderr):
                if stream is not None:stream.close()
    def test_never_locked_readonly_append_and_nonblock_are_specific_refusals(self):
        fd=self.opened();self.assertEqual(fcntl.fcntl(fd,fcntl.F_GETFL),2);self.refuses(fd,'PERMISSION')
        readonly=self.opened('readonly',os.O_RDONLY);fcntl.flock(readonly,fcntl.LOCK_EX|fcntl.LOCK_NB)
        self.refuses(readonly,'PERMISSION')
        for n,flag in enumerate((os.O_APPEND,os.O_NONBLOCK)):
            fd=self.opened('changed'+str(n));fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
            fcntl.fcntl(fd,fcntl.F_SETFL,fcntl.fcntl(fd,fcntl.F_GETFL)|flag);self.refuses(fd,'PERMISSION')
    def test_argument_and_platform_preconditions_precede_syscalls(self):
        for access,nonblocking in (('read',False),('write',False),('readwrite',True)):
            with patch.object(os,'fstat',side_effect=AssertionError('NO_INVALID_FSTAT')),self.assertRaises(p.ProtocolError) as caught:
                a._descriptor(3,access=access,regular=True,nonblocking=nonblocking)
            self.assertEqual(caught.exception.code,'PERMISSION')
        with patch.object(a.sys,'platform','linux'),patch.object(os,'fstat',side_effect=AssertionError('NO_FOREIGN_FSTAT')):
            self.refuses(3,'PERMISSION')
            with self.assertRaises(p.ProtocolError):a._descriptor(3,access='write',regular=False,nonblocking=True,written=True)
        self.assertEqual(os.O_RDWR,2)
        self.assertNotIn(0x4000,[value for name,value in vars(os).items() if name.startswith('O_') and type(value) is int])
    def test_wrong_mode_hardlink_and_fifo_remain_identity_failures(self):
        fd=self.opened('mode',mode=0o644);fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB);self.refuses(fd,'IDENTITY')
        fd=self.opened('linked');os.link(self.root/'linked',self.root/'hardlink')
        fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB);self.refuses(fd,'IDENTITY')
        read,write=os.pipe()
        try:self.refuses(read,'IDENTITY')
        finally:os.close(read);os.close(write)
    def test_sticky_unlocked_value_is_not_an_ownership_capability(self):
        import witness_owner_runtime as runtime
        fd=self.opened();fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
        fcntl.flock(fd,fcntl.LOCK_UN)
        self.assertEqual(fcntl.fcntl(fd,fcntl.F_GETFL),0x4002)
        row=a._descriptor(fd,access='readwrite',regular=True)
        independent=self.opened();fcntl.flock(independent,fcntl.LOCK_EX|fcntl.LOCK_NB)
        self.assertEqual(set(row),{'fd','dev','ino','mode','uid','access','kind'})
        with patch.object(os,'open',side_effect=AssertionError('NO_RECORD_MINT')),self.assertRaises(p.ProtocolError):runtime.adopt(row)
        with self.assertRaises(p.ProtocolError):a.validate(row)


if __name__=='__main__':unittest.main(verbosity=2)
