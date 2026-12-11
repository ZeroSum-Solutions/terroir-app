"""Synthetic socket framing/private temp files only; no daemon/socket opened."""
import base64
import io
import os
import json
from pathlib import Path
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import Mock,patch
import witness_disposal_stream as s
import witness_protocol as p


def stat_header(**change):
    value={'name':'data','size':4096,'mode':0x800001c0,'mtime':'2026-10-15T01:00:00Z','linkTarget':''}
    value.update(change);return base64.b64encode(p.canonical(value)).decode()


class Socket:
    def __init__(self,raw):self.raw=raw;self.sent=[];self.closed=False
    def recv(self,count):block=self.raw[:count];self.raw=self.raw[count:];return block
    def settimeout(self,value):pass
    def sendall(self,value):self.sent.append(value)
    def close(self):self.closed=True
    def __enter__(self):return self
    def __exit__(self,*_):self.closed=True


class Stream(unittest.TestCase):
    def retain(self,raw,head):
        body=s.Body(Socket(raw),10,clock=lambda:1);target=io.BytesIO()
        with patch.object(s.os,'statvfs',return_value=SimpleNamespace(f_bavail=10**12,f_frsize=1)):
            result=s.body_to_file(body,head,target,folder=Path('/synthetic-only'))
        return result,target.getvalue()

    def test_fixed_content_length_and_chunked_require_complete_framing_eof(self):
        result,raw=self.retain(b'abc',{'content-length':'3'});self.assertEqual(raw,b'abc');self.assertEqual(result[0],3)
        result,raw=self.retain(b'1\r\na\r\n2\r\nbc\r\n0\r\n\r\n',{'transfer-encoding':'chunked'})
        self.assertEqual(raw,b'abc');self.assertEqual(result[2],'chunked')
        for body,head in ((b'ab',{'content-length':'3'}),(b'abcd',{'content-length':'3'}),
          (b'3\r\nab',{'transfer-encoding':'chunked'}),(b'1;x=y\r\na\r\n0\r\n\r\n',{'transfer-encoding':'chunked'}),
          (b'1\r\na\r\n0\r\nX: y\r\n\r\n',{'transfer-encoding':'chunked'})):
            with self.subTest(body=body),self.assertRaises(p.ProtocolError):self.retain(body,head)

    def test_ambiguous_duplicate_headers_and_wrong_root_stat_refuse(self):
        for raw in (b'HTTP/1.1 200 OK\r\nContent-Length: 1\r\nTransfer-Encoding: chunked\r\n\r\n',
          b'HTTP/1.1 200 OK\r\nContent-Length: 1\r\ncontent-length: 1\r\n\r\n',b'garbage\r\n\r\n'):
            with self.assertRaises(p.ProtocolError):s.headers(s.Body(Socket(raw),10,clock=lambda:1))
        self.assertEqual(s.archive_stat({'x-docker-container-path-stat':stat_header()},path=s.PATHS[0])['name'],'data')
        for encoded in ('!!!',stat_header(mode=0x080001ff,linkTarget='/external'),
          stat_header(mode=0o600),stat_header(name='other'),stat_header(size=True),
          base64.b64encode(b'{"name":"data","name":"data"}').decode()):
            with self.subTest(encoded=encoded),self.assertRaises(p.ProtocolError):s.archive_stat({'x-docker-container-path-stat':encoded},path=s.PATHS[0])

    def test_archive_stream_retains_full_hash_and_private_receipt_without_raw_config(self):
        with tempfile.TemporaryDirectory(prefix='disposal-stream-pure-',dir='/tmp') as name:
            folder=Path(name).resolve();folder.chmod(0o700);data=b'synthetic tar bytes'
            wire=(b'HTTP/1.1 200 OK\r\nContent-Length: '+str(len(data)).encode()+
              b'\r\nX-Docker-Container-Path-Stat: '+stat_header().encode()+b'\r\n\r\n'+data)
            socket=Socket(wire);daemon=object.__new__(s.DisposalDaemon);daemon.deadline=time.monotonic()+10
            daemon.open_verified=Mock(return_value=socket)
            with patch.object(s.durable,'flush',side_effect=lambda fd,**kwargs:s.os.fsync(fd)),\
              patch.object(s.os,'statvfs',return_value=SimpleNamespace(f_bavail=10**12,f_frsize=1)):
                output,receipt=daemon.archive('1'*64,s.PATHS[0],folder=folder)
            self.assertEqual(output.read_bytes(),data);self.assertTrue(receipt['complete'])
            self.assertEqual(receipt['sha256'],p.digest(data));self.assertEqual(output.stat().st_mode&0o777,0o600)
            self.assertIn(b'/containers/'+b'1'*64+b'/archive?path=',socket.sent[0])
            self.assertIn(b'Connection: close',socket.sent[0]);self.assertTrue(socket.closed)
            self.assertNotIn('Config',json.dumps(receipt));self.assertNotIn('Env',json.dumps(receipt))

    def test_short_archive_and_disk_exhaustion_preserve_incomplete_private_result(self):
        for disk in (False,True):
            with self.subTest(disk=disk),tempfile.TemporaryDirectory(prefix='disposal-stream-pure-',dir='/tmp') as name:
                folder=Path(name).resolve();folder.chmod(0o700)
                wire=b'HTTP/1.1 200 OK\r\nContent-Length: 3\r\nX-Docker-Container-Path-Stat: '+stat_header().encode()+b'\r\n\r\n'+(b'abc' if disk else b'ab')
                daemon=object.__new__(s.DisposalDaemon);daemon.deadline=time.monotonic()+10;daemon.open_verified=Mock(return_value=Socket(wire))
                with patch.object(s.durable,'flush',side_effect=lambda fd,**kwargs:s.os.fsync(fd)),\
                  patch.object(s.os,'statvfs',return_value=SimpleNamespace(f_bavail=0 if disk else 10**12,f_frsize=1)):
                    with self.assertRaises(p.ProtocolError):daemon.archive('1'*64,s.PATHS[0],folder=folder)
                receipt=json.loads((folder/'1.tar.receipt.json').read_bytes())
                self.assertIs(receipt['complete'],False);self.assertIsNotNone(receipt['failure'])

    def test_sync_errors_are_never_converted_to_durable_success(self):
        with patch.object(s.durable.os,'fsync') as first,patch.object(s.durable.fcntl,'fcntl',side_effect=OSError('synthetic flush failure')):
            with self.assertRaises(OSError):s.durable.flush(123)
            first.assert_called_once_with(123)




class FullByteStreams(unittest.TestCase):
    def capture(self,folder,kind,raw,**kwargs):
        wire=b'HTTP/1.1 200 OK\r\nContent-Length: '+str(len(raw)).encode()+b'\r\n\r\n'+raw
        daemon=object.__new__(s.DisposalDaemon);daemon.deadline=time.monotonic()+10
        daemon.open_verified=Mock(return_value=Socket(wire))
        with patch.object(s.durable,'flush',side_effect=lambda fd,**kwargs:s.os.fsync(fd)),\
          patch.object(s.os,'statvfs',return_value=SimpleNamespace(f_bavail=10**12,f_frsize=1)):
            return daemon.capture('1'*64,kind=kind,folder=folder,**kwargs)
    def test_export_logs_empty_logs_and_raw_inspect_are_distinct_private_complete_captures(self):
        for kind,raw,args in (('rootfs',b'full synthetic tar',{}),
          ('logs',b'\1\0\0\0\0\0\0\2ok',{}),('logs',b'',{}),
          ('container-inspect',b'{"Config":{"Env":["SYNTHETIC_SECRET=value"]}}',{'path':'1'*64})):
            with self.subTest(kind=kind,length=len(raw)),tempfile.TemporaryDirectory() as name:
                folder=Path(name).resolve();folder.chmod(0o700)
                path,receipt=self.capture(folder,kind,raw,**args)
                self.assertEqual(path.read_bytes(),raw);self.assertIs(receipt['complete'],True)
                self.assertIs(receipt['validation_complete'],True);self.assertNotIn('SYNTHETIC_SECRET',str(receipt))
                self.assertTrue(s.verify_capture(receipt))
                path.write_bytes(raw+b'changed')
                with self.assertRaises(p.ProtocolError):s.verify_capture(receipt)
    def test_malformed_log_or_private_json_retains_failure_not_complete(self):
        for kind,raw,args in (('logs',b'bad',{}),
          ('container-inspect',b'{"x":1,"x":2}',{'path':'1'*64})):
            with tempfile.TemporaryDirectory() as name:
                folder=Path(name).resolve();folder.chmod(0o700)
                with self.assertRaises(p.ProtocolError):self.capture(folder,kind,raw,**args)
                receipt=json.loads(next(folder.glob('*.receipt.json')).read_bytes())
                self.assertIs(receipt['transport_complete'],True);self.assertIs(receipt['complete'],False)
                self.assertIs(receipt['validation_complete'],False)
    def test_fixed_archive_caps_and_absolute_timeout_refuse(self):
        with tempfile.TemporaryDirectory() as name:
            folder=Path(name).resolve();folder.chmod(0o700)
            with self.assertRaises(p.ProtocolError):self.capture(folder,'rootfs',b'oversized',limit=1)
        with self.assertRaises(p.ProtocolError):s.Body(Socket(b'x'),1,clock=lambda:2).receive()
    def test_same_descriptor_version_info_version_and_identity_refusal(self):
        from copy import deepcopy
        for wrong in (False,True):
            daemon=object.__new__(s.DisposalDaemon);daemon.deadline=time.monotonic()+10
            daemon.identity=('synthetic',1,2,3);daemon.socket_identity=Mock(return_value=daemon.identity)
            connected=Socket(b'');daemon._connect=Mock(return_value=connected)
            info=deepcopy(s.namespace.INFO)
            if wrong:info['ID']='foreign-daemon'
            response=lambda value:SimpleNamespace(status=200,body=p.canonical(value),headers=(('connection','keep-alive'),))
            daemon._exchange=Mock(side_effect=[response(s.daemon_module.VERSION),response(info),response(s.daemon_module.VERSION)])
            if wrong:
                with self.assertRaises(p.ProtocolError):daemon.open_verified(5)
                self.assertTrue(connected.closed)
            else:
                self.assertIs(daemon.open_verified(5),connected)
                calls=daemon._exchange.call_args_list
                self.assertEqual([call.args[2] for call in calls],['/version','/v1.56/info','/version'])
                self.assertTrue(all(call.args[0] is connected for call in calls))


class SourceFloor(unittest.TestCase):
    def test_v2_floor_refuses_low_space_before_any_block_legacy_stays_unchanged(self):
        floor=s.policy.record()['storage']['continuous_minimum_free_bytes']
        v2=object.__new__(s.V2DisposalDaemon);old=object.__new__(s.DisposalDaemon)
        reserve=floor+s.V2_RECEIPT_BYTES+s.V2_FAILURE_BYTES
        self.assertEqual(v2._reserve(),reserve);self.assertEqual(old._reserve(),256*1024**2)
        with patch.object(s.os,'statvfs',return_value=SimpleNamespace(f_bavail=2*1024**3,f_frsize=1)):
            target=io.BytesIO()
            with self.assertRaises(p.ProtocolError):s.body_to_file(s.Body(Socket(b'abc'),10,clock=lambda:1),
              {'content-length':'3'},target,folder=Path('/synthetic-only'),reserve=v2._reserve())
            self.assertEqual(target.getvalue(),b'')
            s.body_to_file(s.Body(Socket(b'abc'),10,clock=lambda:1),{'content-length':'3'},
              target,folder=Path('/synthetic-only'),reserve=old._reserve())
            self.assertEqual(target.getvalue(),b'abc')
        for available,accepted in ((floor+3,False),(reserve+2,False),(reserve+3,True)):
            with patch.object(s.os,'statvfs',return_value=SimpleNamespace(f_bavail=available,f_frsize=1)):
                target=io.BytesIO();call=lambda:s.body_to_file(s.Body(Socket(b'abc'),10,clock=lambda:1),
                  {'content-length':'3'},target,folder=Path('/synthetic-only'),reserve=v2._reserve())
                if accepted:call();self.assertEqual(target.getvalue(),b'abc')
                else:
                    with self.assertRaises(p.ProtocolError):call()
                    self.assertEqual(target.getvalue(),b'')

    def test_receipt_floor_pending_bytes_and_failure_capacity_are_not_spent(self):
        floor=s.policy.record()['storage']['continuous_minimum_free_bytes'];raw=b'{}\n'
        daemon=object.__new__(s.V2DisposalDaemon);daemon.deadline=time.monotonic()+10
        for free,accepted in ((floor+s.V2_FAILURE_BYTES+len(raw)-1,False),
          (floor+s.V2_FAILURE_BYTES+len(raw),True)):
            with tempfile.TemporaryDirectory() as name:
                path=Path(name).resolve()/'receipt.json'
                with patch.object(s.os,'statvfs',return_value=SimpleNamespace(f_bavail=free,f_frsize=1)):
                    if accepted:daemon._write_receipt(path,raw)
                    else:
                        with self.assertRaises(p.ProtocolError):daemon._write_receipt(path,raw)
                self.assertEqual(path.exists(),accepted)
                if accepted:self.assertEqual(path.read_bytes(),raw)
        with tempfile.TemporaryDirectory() as name:
            path=Path(name).resolve()/'oversize.json'
            with patch.object(s.os,'statvfs',side_effect=AssertionError('reject size before disk query')):
                with self.assertRaises(p.ProtocolError):daemon._write_receipt(path,b'x'*(s.V2_RECEIPT_BYTES+1))
            self.assertFalse(path.exists())
    def test_full_body_leaves_receipt_and_failure_allowance_before_receipt(self):
        floor=s.policy.record()['storage']['continuous_minimum_free_bytes']
        with tempfile.TemporaryDirectory() as name:
            folder=Path(name).resolve();folder.chmod(0o700)
            daemon=object.__new__(s.V2DisposalDaemon);daemon.deadline=time.monotonic()+10;daemon.deadline=time.monotonic()+10
            daemon.open_verified=Mock(return_value=Socket(b'HTTP/1.1 200 OK\r\nContent-Length: 3\r\n\r\nabc'))
            after_body=floor+s.V2_RECEIPT_BYTES+s.V2_FAILURE_BYTES
            with patch.object(s.durable,'flush',side_effect=lambda fd,**kwargs:s.os.fsync(fd)),\
              patch.object(s.os,'statvfs',side_effect=[SimpleNamespace(f_bavail=after_body+3,f_frsize=1),
                SimpleNamespace(f_bavail=after_body,f_frsize=1)]):
                output,receipt=daemon.capture('1'*64,kind='rootfs',folder=folder)
            raw=(folder/'rootfs.tar.receipt.json').read_bytes()
            self.assertEqual(output.read_bytes(),b'abc');self.assertTrue(receipt['complete'])
            self.assertLessEqual(len(raw),s.V2_RECEIPT_BYTES)
            self.assertGreaterEqual(after_body-len(raw),floor+s.V2_FAILURE_BYTES)


class ActiveCaptureDeadline(unittest.TestCase):
    """Real owned file effects, modeled socket/disk observations only."""
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.folder=Path(self.temp.name).resolve();self.folder.chmod(0o700)
        self.clock=time.monotonic();self.deadline=self.clock+10.
        clock=patch.object(p.time,'monotonic',side_effect=lambda:self.clock);clock.start();self.addCleanup(clock.stop)
        disk=patch.object(s.os,'statvfs',return_value=SimpleNamespace(f_bavail=64*1024**3,f_frsize=1));disk.start();self.addCleanup(disk.stop)
    def daemon(self,socket):
        value=object.__new__(s.V2DisposalDaemon);value.deadline=self.deadline
        value.open_verified=Mock(return_value=socket);return value
    def wire(self,data):return b'HTTP/1.1 200 OK\r\nContent-Length: '+str(len(data)).encode()+b'\r\n\r\n'+data
    def test_actual_v2_file_receipt_and_readback_original_bound(self):
        value=self.daemon(Socket(self.wire(b'actual retained bytes')))
        path,receipt=value.capture('1'*64,kind='rootfs',folder=self.folder)
        self.assertEqual(path.read_bytes(),b'actual retained bytes');self.assertTrue(receipt['complete'])
        self.assertEqual((self.folder/'rootfs.tar.receipt.json').read_bytes(),p.canonical(receipt))
    def test_body_short_writes_retain_actual_complete_bytes(self):
        path=self.folder/'short.body';calls=[]
        with path.open('wb',buffering=0) as output:
            class Short:
                def write(self,block):
                    count=output.write(block[:3]);calls.append(count);return count
            reader=s.Body(Socket(b'public bytes'),self.deadline,clock=lambda:self.clock)
            size,digest,framing=s.body_to_file(reader,{'content-length':'12'},Short(),folder=self.folder,deadline=self.deadline)
        self.assertEqual(path.read_bytes(),b'public bytes');self.assertEqual(calls,[3,3,3,3])
        self.assertEqual(size,12);self.assertEqual(digest,p.digest(b'public bytes'));self.assertEqual(framing,'content-length')
    def test_body_invalid_write_counts_never_become_success(self):
        for index,count in enumerate((0,None,True,-1,13)):
            with self.subTest(count=count):
                path=self.folder/f'bad-{index}.body'
                with path.open('wb',buffering=0) as output:
                    writer=Mock();writer.write.return_value=count
                    reader=s.Body(Socket(b'public bytes'),self.deadline,clock=lambda:self.clock)
                    with self.assertRaisesRegex(p.ProtocolError,'IO'):
                        s.body_to_file(reader,{'content-length':'12'},writer,folder=self.folder,deadline=self.deadline)
                self.assertEqual(path.read_bytes(),b'');writer.write.assert_called_once()
    def test_body_partial_write_expiry_keeps_only_actual_first_bytes(self):
        path=self.folder/'partial.body';outer=self;calls=[]
        with path.open('wb',buffering=0) as output:
            class Late:
                def write(self,block):
                    count=output.write(block[:3]);calls.append(count);outer.clock=outer.deadline;return count
            reader=s.Body(Socket(b'public bytes'),self.deadline,clock=lambda:self.clock)
            with self.assertRaisesRegex(p.ProtocolError,'LIMIT'):
                s.body_to_file(reader,{'content-length':'12'},Late(),folder=self.folder,deadline=self.deadline)
        self.assertEqual(path.read_bytes(),b'pub');self.assertEqual(calls,[3])
    def test_chunk_size_then_expiry_never_writes_body(self):
        path=self.folder/'chunked.body';outer=self
        class Late(s.Body):
            def line(self,limit=65536):
                result=super().line(limit)
                if result==b'3':outer.clock=outer.deadline
                return result
        with path.open('wb',buffering=0) as output:
            reader=Late(Socket(b'3\r\nabc\r\n0\r\n\r\n'),self.deadline,clock=lambda:self.clock)
            with self.assertRaisesRegex(p.ProtocolError,'LIMIT'):
                s.body_to_file(reader,{'transfer-encoding':'chunked'},output,folder=self.folder,deadline=self.deadline)
        self.assertEqual(path.read_bytes(),b'')
    def test_after_receive_expiry_cannot_write_body_or_failure_receipt(self):
        outer=self
        class Late(Socket):
            def recv(self,count):
                result=super().recv(count);outer.clock=outer.deadline;return result
        value=self.daemon(Late(self.wire(b'late bytes')))
        with patch.object(s.os,'write',side_effect=AssertionError('late body write')):
            with self.assertRaisesRegex(p.ProtocolError,'LIMIT'):value.capture('1'*64,kind='rootfs',folder=self.folder)
        self.assertEqual((self.folder/'rootfs.tar').read_bytes(),b'')
        self.assertFalse((self.folder/'rootfs.tar.receipt.json').exists())
    def test_partial_actual_body_then_next_receive_expiry_leaves_only_first_chunk(self):
        outer=self;first=self.wire(b'x'*70000)[:-4464];last=b'x'*4464
        class Late(Socket):
            def __init__(self):super().__init__(b'');self.parts=[first,last]
            def recv(self,count):
                result=self.parts[0][:count];self.parts[0]=self.parts[0][count:]
                if not self.parts[0]:self.parts.pop(0)
                if not self.parts:outer.clock=outer.deadline
                return result
        value=self.daemon(Late())
        with self.assertRaisesRegex(p.ProtocolError,'LIMIT'):value.capture('1'*64,kind='rootfs',folder=self.folder)
        self.assertEqual((self.folder/'rootfs.tar').stat().st_size,65536)
        self.assertFalse((self.folder/'rootfs.tar.receipt.json').exists())
    def test_eof_expiry_does_not_fsync_body_or_publish_diagnostic(self):
        outer=self;real=s.os.fsync;calls=[]
        class Late(Socket):
            def recv(self,count):
                result=super().recv(count)
                if result==b'':outer.clock=outer.deadline
                return result
        def sync(fd):
            calls.append(fd)
            if self.clock>=self.deadline:raise AssertionError('late fsync')
            return real(fd)
        value=self.daemon(Late(self.wire(b'fully received')))
        with patch.object(s.os,'fsync',side_effect=sync):
            with self.assertRaisesRegex(p.ProtocolError,'LIMIT'):value.capture('1'*64,kind='rootfs',folder=self.folder)
        self.assertEqual((self.folder/'rootfs.tar').read_bytes(),b'fully received')
        self.assertFalse((self.folder/'rootfs.tar.receipt.json').exists());self.assertTrue(calls)
    def test_inspect_readback_uses_exact_original_deadline(self):
        value=self.daemon(Socket(self.wire(b'{"public":"synthetic"}')));read=p.read_ref;bounds=[]
        def observed(*args,**kwargs):bounds.append(kwargs['deadline']);return read(*args,**kwargs)
        with patch.object(p,'read_ref',side_effect=observed):
            _,receipt=value.capture('1'*64,kind='container-inspect',path='1'*64,folder=self.folder)
        self.assertTrue(receipt['complete']);self.assertEqual(bounds,[self.deadline])
    def test_active_exclusive_open_has_nonblock_regular_type_and_owned_fd_closed(self):
        value=self.daemon(Socket(self.wire(b'x')));real=s.os.open;fds=[]
        def opened(path,flags,*args,**kwargs):
            fd=real(path,flags,*args,**kwargs)
            if flags&os.O_WRONLY:
                self.assertTrue(flags&os.O_NONBLOCK);self.assertTrue(flags&os.O_EXCL);self.assertTrue(flags&os.O_NOFOLLOW);fds.append(fd)
            return fd
        import os
        with patch.object(s.os,'open',side_effect=opened):value.capture('1'*64,kind='rootfs',folder=self.folder)
        for fd in fds:
            with self.assertRaises(OSError):os.fstat(fd)


if __name__=='__main__':unittest.main()
