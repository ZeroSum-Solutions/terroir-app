"""Own synthetic pipes/children only; never invokes the verify CLI or services."""
from copy import deepcopy
import errno
import fcntl
import hashlib
import json
import math
import os
from pathlib import Path
import stat
import subprocess
import sys
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import verify_runtime_deadline as t

OWN_CHILD_OBSERVATIONS=[]

def frame(**changes):
    value=dict(version=1,kind=t.KIND,phase='postflight',criterion='C10',
      run_challenge='a'*32,nonce='b'*32,parent_pid=os.getppid(),
      deadline=time.monotonic()+120,pipe={'dev':0,'ino':2**64-1})
    value.update(changes);return value


def info():
    return SimpleNamespace(st_dev=0,st_ino=2**64-1,st_mode=stat.S_IFIFO|0o660,
      st_uid=os.geteuid(),st_nlink=0)


class Transport(unittest.TestCase):
    def setUp(self):
        # Never commandeer a descriptor belonging to this test process.
        try:os.fstat(t.FD)
        except OSError as error:self.assertEqual(error.errno,errno.EBADF)
        else:self.fail('test cannot own descriptor198')

    def test_exact_uint64_roundtrip_and_raw_hash(self):
        for inode in (0,2**63,15805441499208861855,2**64-1):
            value=frame(pipe={'dev':0,'ino':inode});raw=t.canonical(value)
            self.assertEqual(t.parse(raw),value)
            self.assertIs(type(t.parse(raw)['pipe']['ino']),int)

    def test_complete_shape_bound_is_289_bytes(self):
        skeleton=frame(criterion='',run_challenge='',nonce='',parent_pid=0,deadline=0,
          pipe={'dev':0,'ino':0})
        # Literal ASCII skeleton172 + criterion3 + nonce64 + PID extra9 +
        # float extra22 + inode extra19 =289; this is not a sampled512 claim.
        raw=(json.dumps(skeleton,sort_keys=True,separators=(',',':'))+'\n').encode()
        self.assertEqual(len(raw),172)
        self.assertEqual(172+3+64+9+22+19,289)
        self.assertEqual(t.MAX_CANONICAL_BYTES,289)
        maximum=frame(parent_pid=2**31-1,deadline=1.2345678901234567e-100)
        self.assertEqual(len(repr(maximum['deadline'])),23)
        self.assertEqual(len(t.canonical(maximum)),289)
        self.assertLess(289,t.MAX_BYTES)

    def test_missing_extra_and_nested_schema_types_raise_transport_error(self):
        base=frame();bad=[]
        for key in base:
            value=deepcopy(base);value.pop(key);bad.append(value)
        for key in ('foreign',0):
            value=deepcopy(base);value[key]=None;bad.append(value)
        for value in (None,[],False,'x',{'ino':1},{'dev':0,'ino':1,'extra':2},
          {'dev':False,'ino':1},{'dev':0,'ino':False},{'dev':0,'ino':-1},
          {'dev':0,'ino':2**64},{'dev':0,'ino':1.0}):bad.append(frame(pipe=value))
        for key in ('kind','phase','criterion','nonce','run_challenge'):
            for value in (None,[],{},True,1):bad.append(frame(**{key:value}))
        for value in bad:
            with self.subTest(value=value),self.assertRaises(t.TransportError):t.canonical(value)

    def test_bad_scalar_bounds_refuse(self):
        for value in (None,True,1,0.0,-1.0,math.nan,math.inf):
            with self.subTest(value=value),self.assertRaises(t.TransportError):t.canonical(frame(deadline=value))
        for value in (0,-1,True,1.0,2**31):
            with self.assertRaises(t.TransportError):t.canonical(frame(parent_pid=value))

    def test_duplicate_noncanonical_nonascii_nonfinite_and_oversize_refuse(self):
        raw=t.canonical(frame())
        invalid=[raw.replace(b'{',b'{"version":1,',1),raw.rstrip(b'\n'),b' '+raw,
          raw+b'\n',raw.replace(b'"deadline":',b'"deadline":NaN,"unused":',1),
          b'\xff',b'[]\n',b'{"pipe":[]}\n',b' '*513]
        for body in invalid:
            with self.subTest(body=body[:40]),self.assertRaises(t.TransportError):t.parse(body)

    def test_prepare_rejects_data_and_expiry_before_descriptor_io(self):
        with patch.object(t.os,'pipe',side_effect=AssertionError('no pipe')):
            for args in (('foreign','a'*32,time.monotonic()+10),('C1','foreign',time.monotonic()+10),
              ('C1','a'*32,time.monotonic()-1),('C1','a'*32,None)):
                with self.assertRaises(t.TransportError):t.prepare(*args)

    def test_real_collision_preserves_preexisting_198(self):
        read,write=os.pipe();held=None
        try:
            held=fcntl.fcntl(read,fcntl.F_DUPFD_CLOEXEC,t.FD);self.assertEqual(held,t.FD)
            before=os.fstat(held)
            with self.assertRaisesRegex(t.TransportError,'collision'):
                t.prepare('C1','a'*32,time.monotonic()+10)
            self.assertEqual((os.fstat(held).st_dev,os.fstat(held).st_ino),(before.st_dev,before.st_ino))
            os.write(write,b'x');self.assertEqual(os.read(held,1),b'x')
        finally:
            for fd in (held,read,write):
                if fd is not None:os.close(fd)

    def test_real_preloaded_pipe_has_eof_and_parent_close_once(self):
        prepared=t.prepare('C1','a'*32,time.monotonic()+10)
        self.assertEqual(t.parse(prepared.frame),prepared.value)
        self.assertEqual(hashlib.sha256(prepared.frame).hexdigest(),prepared.sha256)
        self.assertEqual(os.read(t.FD,t.MAX_BYTES+1),prepared.frame)
        self.assertEqual(os.read(t.FD,1),b'')
        self.assertTrue(not os.get_inheritable(t.FD))
        prepared.close();prepared.close()
        with self.assertRaises(OSError):os.fstat(t.FD)

    def test_real_child_receives_exact_bound_pops_env_and_grandchild_cannot_inherit(self):
        deadline=time.monotonic()+120
        code="""import fcntl,hashlib,json,os,pathlib,subprocess,sys
sys.path.insert(0,sys.argv[1])
import verify_runtime_deadline as t
observed=os.fstat(t.FD);flags=fcntl.fcntl(t.FD,fcntl.F_GETFL);inheritable=os.get_inheritable(t.FD)
value,projection=t.receive('verify')
try:os.fstat(t.FD)
except OSError:closed=True
else:closed=False
grand=subprocess.run(['python3','-B','-c',\"import os;\\ntry:os.fstat(198)\\nexcept OSError:print('closed')\\nelse:print('OPEN')\"],env=dict(os.environ),close_fds=False,stdout=subprocess.PIPE,text=True,timeout=3)
print(json.dumps(dict(value=value,projection=projection,closed=closed,env=t.ENV_KEY in os.environ,grand=grand.stdout.strip(),ppid=os.getppid(),image=sys.executable,orig_argv=sys.orig_argv[:2],flags=flags,inheritable=inheritable,pipe=dict(dev=observed.st_dev,ino=observed.st_ino,mode=observed.st_mode,uid=observed.st_uid,nlink=observed.st_nlink),source_sha256=hashlib.sha256(pathlib.Path(t.__file__).read_bytes()).hexdigest())))
"""
        env={'PATH':'/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin','LANG':'C',t.ENV_KEY:t.ENV_VALUE}
        with t.prepare('C2','a'*32,deadline) as prepared:
            child=subprocess.run(['python3','-B','-c',code,str(Path(t.__file__).parent)],
              env=env,pass_fds=(t.FD,),start_new_session=True,stdout=subprocess.PIPE,
              stderr=subprocess.PIPE,text=True,timeout=5,check=True)
            value=json.loads(child.stdout)
            self.assertEqual(value['value']['deadline'],deadline)
            self.assertEqual(value['value']['pipe'],prepared.value['pipe'])
            self.assertEqual(value['projection'],{'nonce':prepared.value['nonce'],'sha256':prepared.sha256})
            self.assertEqual(value['ppid'],os.getpid());self.assertTrue(value['closed'])
            self.assertFalse(value['env']);self.assertEqual(value['grand'],'closed')
            self.assertEqual(value['flags'],os.O_RDONLY|os.O_NONBLOCK)
            self.assertTrue(value['inheritable'])
            self.assertEqual(value['source_sha256'],hashlib.sha256(Path(t.__file__).read_bytes()).hexdigest())
            OWN_CHILD_OBSERVATIONS.append(value)

    def test_no_literal_absent_fd_preserves_legacy_and_non_ebadf_is_not_hidden(self):
        with patch.dict(os.environ,{},clear=True):self.assertIsNone(t.receive('verify'))
        with patch.dict(os.environ,{},clear=True),patch.object(t.os,'fstat',side_effect=OSError(errno.EIO,'stat')):
            with self.assertRaises(OSError) as caught:t.receive('verify')
            self.assertEqual(caught.exception.errno,errno.EIO)

    def test_unexpected_legacy_fd_is_not_closed(self):
        with t.prepare('C1','a'*32,time.monotonic()+10),patch.dict(os.environ,{},clear=True):
            with self.assertRaisesRegex(t.TransportError,'unexpected'):t.receive('verify')
            self.assertTrue(stat.S_ISFIFO(os.fstat(t.FD).st_mode))

    def test_missing_active_fd_does_not_attempt_masking_close(self):
        with patch.dict(os.environ,{t.ENV_KEY:t.ENV_VALUE},clear=True),\
          patch.object(t.os,'close',side_effect=AssertionError('unowned close')):
            with self.assertRaises(OSError) as caught:t.receive('verify')
            self.assertEqual(caught.exception.errno,errno.EBADF)
        self.assertNotIn(t.ENV_KEY,os.environ)

    def test_prepare_close_failure_is_not_retried_and_remaining_owned_fds_close(self):
        calls=[]
        def close(fd):
            calls.append(fd)
            if fd==10:raise OSError(errno.EINTR,'close failed')
        with patch.object(t.os,'pipe',return_value=(10,11)),\
          patch.object(t.os,'fpathconf',return_value=512),patch.object(t.os,'set_blocking'),\
          patch.object(t.fcntl,'fcntl',return_value=t.FD),patch.object(t.os,'close',side_effect=close):
            with self.assertRaises(OSError):t.prepare('C1','a'*32,time.monotonic()+10)
        self.assertEqual(calls.count(10),1);self.assertEqual(set(calls),{10,11,t.FD})

    def test_prepare_cleanup_close_failure_does_not_abandon_other_owned_fds(self):
        calls=[]
        def close(fd):
            calls.append(fd)
            if fd==t.FD:raise OSError(errno.EIO,'close failed')
        with patch.object(t.os,'pipe',return_value=(10,11)),\
          patch.object(t.os,'fpathconf',return_value=512),patch.object(t.os,'set_blocking'),\
          patch.object(t.fcntl,'fcntl',return_value=t.FD),patch.object(t.os,'close',side_effect=close),\
          patch.object(t,'_descriptor',side_effect=t.TransportError('primary failure')):
            with self.assertRaises(BaseExceptionGroup) as caught:t.prepare('C1','a'*32,time.monotonic()+10)
        self.assertIsInstance(caught.exception.exceptions[0],t.TransportError)
        self.assertIsInstance(caught.exception.exceptions[1],OSError)
        self.assertEqual(calls.count(t.FD),1);self.assertEqual(set(calls),{10,11,t.FD})

    def test_prepared_close_failure_drops_ownership_before_close(self):
        prepared=t.prepare('C1','a'*32,time.monotonic()+10)
        # Test an error AFTER the real close, never leave our actual pipe open.
        real_close=os.close;calls=[]
        def close(fd):calls.append(fd);real_close(fd);raise OSError(errno.EIO,'close outcome unknown')
        with patch.object(t.os,'close',side_effect=close):
            with self.assertRaises(OSError):prepared.close()
            prepared.close()
        self.assertEqual(calls,[t.FD])

    def test_context_preserves_primary_and_close_failure_without_retry(self):
        prepared=t.prepare('C1','a'*32,time.monotonic()+10)
        real_close=os.close;calls=[]
        def close(fd):calls.append(fd);real_close(fd);raise OSError(errno.EIO,'close')
        with patch.object(t.os,'close',side_effect=close):
            with self.assertRaises(BaseExceptionGroup) as caught:
                with prepared:raise t.TransportError('primary')
            prepared.close()
        self.assertIsInstance(caught.exception.exceptions[0],t.TransportError)
        self.assertIsInstance(caught.exception.exceptions[1],OSError)
        self.assertEqual(calls,[t.FD])

    def test_receive_rejects_frame_bound_parent_and_identity_after_closing(self):
        base=frame(parent_pid=os.getppid())
        for mutate in (lambda v:v.update(deadline=1.0),lambda v:v.update(deadline=time.monotonic()+181),
          lambda v:v.update(parent_pid=1),lambda v:v['pipe'].update(ino=0)):
            value=deepcopy(base);mutate(value);raw=t.canonical(value)
            with patch.dict(os.environ,{t.ENV_KEY:t.ENV_VALUE},clear=True),\
              patch.object(t.os,'fstat',return_value=info()),patch.object(t,'_descriptor',return_value=info()),\
              patch.object(t.os,'read',side_effect=[raw,b'']),\
              patch.object(t.os,'close') as close:
                with self.assertRaises(t.TransportError):t.receive('verify')
                close.assert_called_once_with(t.FD)
        self.assertNotIn(t.ENV_KEY,os.environ)

    def test_receive_bad_literal_or_mode_pops_env_before_any_descriptor_io(self):
        for literal,mode in (('foreign','verify'),('','verify'),(t.ENV_VALUE,'sql'),
          (t.ENV_VALUE,'start'),(t.ENV_VALUE,[])):
            with patch.dict(os.environ,{t.ENV_KEY:literal},clear=True),\
              patch.object(t.os,'fstat',side_effect=AssertionError('no descriptor')):
                with self.assertRaises(t.TransportError):t.receive(mode)
                self.assertNotIn(t.ENV_KEY,os.environ)

    def test_receive_validated_descriptor_is_closed_on_each_bad_frame(self):
        valid=t.canonical(frame())
        for body,tail,exception in ((b'',b'',t.TransportError),(b'x'*513,b'',t.TransportError),
          (valid[:-1],b'',t.TransportError),(valid+b'\n',b'',t.TransportError),
          (valid,b'x',t.TransportError),(valid,OSError(errno.EAGAIN,'pending'),OSError)):
            with patch.dict(os.environ,{t.ENV_KEY:t.ENV_VALUE},clear=True),\
              patch.object(t.os,'fstat',return_value=info()),\
              patch.object(t.fcntl,'fcntl',return_value=os.O_RDONLY|os.O_NONBLOCK),\
              patch.object(t.os,'read',side_effect=[body,tail]),patch.object(t.os,'close') as close:
                with self.subTest(body=body[:20]),self.assertRaises(exception):t.receive('verify')
                close.assert_called_once_with(t.FD)

    def test_receive_wrong_descriptor_abi_is_rejected_and_closed_once(self):
        rows=[]
        for key,value in (('st_mode',stat.S_IFREG|0o600),('st_uid',os.geteuid()+1),
          ('st_nlink',1),('st_dev',1)):
            value_info=info();setattr(value_info,key,value);rows.append((value_info,os.O_NONBLOCK))
        rows += [(info(),os.O_RDONLY),(info(),os.O_WRONLY|os.O_NONBLOCK)]
        for value_info,flags in rows:
            with patch.dict(os.environ,{t.ENV_KEY:t.ENV_VALUE},clear=True),\
              patch.object(t.os,'fstat',return_value=value_info),patch.object(t.fcntl,'fcntl',return_value=flags),\
              patch.object(t.os,'read',side_effect=AssertionError('no body')),patch.object(t.os,'close') as close:
                with self.assertRaises(t.TransportError):t.receive('verify')
                close.assert_called_once_with(t.FD)

    def test_receive_primary_and_close_error_both_survive_with_one_close(self):
        with patch.dict(os.environ,{t.ENV_KEY:t.ENV_VALUE},clear=True),\
          patch.object(t.os,'fstat',return_value=info()),\
          patch.object(t.fcntl,'fcntl',return_value=os.O_NONBLOCK),\
          patch.object(t.os,'read',side_effect=OSError(errno.EIO,'read')),\
          patch.object(t.os,'close',side_effect=OSError(errno.EINTR,'close')) as close:
            with self.assertRaises(BaseExceptionGroup) as caught:t.receive('verify')
            self.assertEqual([x.errno for x in caught.exception.exceptions],[errno.EIO,errno.EINTR])
            close.assert_called_once_with(t.FD)

    def test_prepare_writer_close_error_drops_ownership_before_cleanup(self):
        calls=[]
        def close(fd):
            calls.append(fd)
            if fd==11:raise OSError(errno.EINTR,'close')
        with patch.object(t.os,'pipe',return_value=(10,11)),patch.object(t.os,'fpathconf',return_value=512),\
          patch.object(t.os,'set_blocking'),patch.object(t.fcntl,'fcntl',return_value=t.FD),\
          patch.object(t,'_descriptor',return_value=info()),patch.object(t.os,'write',side_effect=lambda fd,raw:len(raw)),\
          patch.object(t.os,'close',side_effect=close):
            with self.assertRaises(OSError):t.prepare('C1','a'*32,time.monotonic()+10)
        self.assertEqual(calls.count(11),1);self.assertEqual(set(calls),{10,11,t.FD})

    def test_prepare_expiry_after_preload_or_partial_write_closes_all_owned(self):
        for partial in (False,True):
            clock=[100.0];calls=[]
            def write(fd,raw):clock[0]=201.0;return 1 if partial else len(raw)
            with patch.object(t,'time',SimpleNamespace(monotonic=lambda:clock[0])),\
              patch.object(t.os,'pipe',return_value=(10,11)),patch.object(t.os,'fpathconf',return_value=512),\
              patch.object(t.os,'set_blocking'),patch.object(t.fcntl,'fcntl',return_value=t.FD),\
              patch.object(t,'_descriptor',return_value=info()),patch.object(t.os,'write',side_effect=write),\
              patch.object(t.os,'close',side_effect=calls.append):
                with self.assertRaises(t.TransportError):t.prepare('C1','a'*32,200.0)
            self.assertEqual(len(calls),3);self.assertEqual(set(calls),{10,11,t.FD})

    def test_frame_validation_has_no_file_process_or_socket_io(self):
        raw=t.canonical(frame())
        with patch('builtins.open',side_effect=AssertionError('no files')),\
          patch('os.open',side_effect=AssertionError('no descriptor IO')),\
          patch('subprocess.Popen',side_effect=AssertionError('no child')),\
          patch('socket.socket',side_effect=AssertionError('no socket')):
            self.assertEqual(t.canonical(t.parse(raw)),raw)

    def test_unsupported_platform_refuses_before_descriptor_access(self):
        with patch.object(t,'sys',SimpleNamespace(platform='foreign')),\
          patch.object(t.os,'pipe',side_effect=AssertionError('no pipe')),\
          patch.object(t.os,'fstat',side_effect=AssertionError('no descriptor')):
            with self.assertRaises(t.TransportError):t.prepare('C1','a'*32,time.monotonic()+10)
            with patch.dict(os.environ,{t.ENV_KEY:t.ENV_VALUE},clear=True):
                with self.assertRaises(t.TransportError):t.receive('verify')


if __name__=='__main__':unittest.main()
