"""Fixed verified-daemon archive streaming; tar bytes never enter log output."""
from datetime import datetime,timezone
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import socket
import stat
import time
from urllib.parse import quote
import witness_protocol as p
import witness_profile as f
import witness_root_daemon as daemon_module
from witness_disposal_state import PATHS,delete_request
import witness_disposal_archive as archive
import witness_disposal_durable as durable
import witness_disposal_namespace as namespace
import witness_disposal_logs as logs
import witness_disposal_policy as policy

SOURCE_FILES=('scripts/local/next-ten/witness_disposal_stream.py',*daemon_module.SOURCE_FILES,
              *archive.SOURCE_FILES,*durable.SOURCE_FILES,*namespace.SOURCE_FILES,*logs.SOURCE_FILES,*policy.SOURCE_FILES)
RESERVE=256*1024*1024
V2_RECEIPT_BYTES=64*1024
V2_FAILURE_BYTES=64*1024
MODE_TYPE=0x8f280000  # Go io/fs.FileMode's type bits, not POSIX st_mode.


def now():return datetime.now(timezone.utc).isoformat()


def sync(path,*,deadline=None):
    if deadline is not None:
        p.read_budget(deadline);durable.directory(path,deadline=deadline);p.read_budget(deadline);return
    durable.directory(path)


def directory(path,*,deadline=None):
    if deadline is not None:
        p.read_budget(deadline);p.validate_root(path.parent,deadline=deadline);p.read_budget(deadline)
        path.mkdir(mode=0o700);sync(path,deadline=deadline);sync(path.parent,deadline=deadline)
        p.read_budget(deadline);return
    path.mkdir(mode=0o700);sync(path);sync(path.parent)


def write(path,raw,*,deadline=None):
    if deadline is not None:
        p.read_budget(deadline);durable.write_new(path,raw,deadline=deadline)
        sync(path.parent,deadline=deadline);p.read_budget(deadline);return
    p.require(type(raw) is bytes and len(raw)<=64*1024*1024,'LIMIT')
    fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
    with os.fdopen(fd,'wb') as stream:stream.write(raw);stream.flush();durable.flush(stream.fileno())
    sync(path.parent)


class Body:
    def __init__(self,connected,deadline,clock=time.monotonic):
        self.connected,self.deadline,self.clock=connected,deadline,clock;self.buffer=bytearray()
    def receive(self):
        left=self.deadline-self.clock();p.require(left>0,'LIMIT')
        self.connected.settimeout(min(5,left));block=self.connected.recv(65536)
        p.require(type(block) is bytes,'IO');return block
    def exact(self,size):
        p.integer(size,0,16*1024*1024)
        while len(self.buffer)<size:
            block=self.receive();p.require(bool(block),'IO');self.buffer.extend(block)
        result=bytes(self.buffer[:size]);del self.buffer[:size];return result
    def line(self,limit=65536):
        while b'\r\n' not in self.buffer:
            p.require(len(self.buffer)<=limit,'LIMIT');block=self.receive();p.require(bool(block),'IO');self.buffer.extend(block)
        end=self.buffer.index(b'\r\n');p.require(end<=limit,'LIMIT')
        result=bytes(self.buffer[:end]);del self.buffer[:end+2];return result
    def eof(self):p.require(not self.buffer and self.receive()==b'','IO')


def headers(reader):
    status=reader.line(4096);match=re.fullmatch(rb'HTTP/1\.[01] ([0-9]{3})(?: [^\r\n]*)?',status)
    p.require(match is not None,'HTTP');result={};size=len(status)
    while line:=reader.line(8192):
        size+=len(line)+2;p.require(size<=65536 and b':' in line and not line[:1].isspace(),'HTTP')
        name,value=line.split(b':',1);p.require(re.fullmatch(rb'[A-Za-z0-9-]+',name) is not None,'HTTP')
        key=name.decode('ascii').lower();p.require(key not in result,'HTTP')
        result[key]=value.strip().decode('ascii')
    p.require(not ('transfer-encoding' in result and 'content-length' in result),'HTTP')
    return int(match[1]),result


def archive_stat(head,*,path):
    encoded=head.get('x-docker-container-path-stat')
    p.require(type(encoded) is str and 0<len(encoded)<=65536,'HTTP')
    try:
        raw=base64.b64decode(encoded,validate=True)
        value=json.loads(raw,object_pairs_hook=p._pairs,parse_constant=p._nonfinite)
    except (ValueError,UnicodeError,RecursionError):raise p.ProtocolError('HTTP') from None
    p.exact(value,('name','size','mode','mtime','linkTarget'))
    p.require(value['name']==Path(path).name and value['linkTarget']=='','COVERAGE')
    p.integer(value['size'],0,2**63-1);p.integer(value['mode'],0,2**32-1);p._time(value['mtime'])
    expected=0x80000000 if path==PATHS[0] else 0
    p.require(value['mode']&MODE_TYPE==expected,'COVERAGE')
    return value


def body_to_file(reader,head,stream,*,folder,limit=archive.MAX_BYTES,allow_empty=False,reserve=RESERVE,deadline=None):
    p.read_budget(deadline);p.integer(reserve,RESERVE,4*1024**3+V2_RECEIPT_BYTES+V2_FAILURE_BYTES)
    digest=hashlib.sha256();size=0
    def retain(block):
        nonlocal size
        size+=len(block);p.require(size<=limit,'LIMIT')
        p.read_budget(deadline);disk=os.statvfs(folder);p.require(disk.f_bavail*disk.f_frsize>=reserve+len(block),'LIMIT')
        if deadline is None:stream.write(block)
        else:
            offset=0
            while offset<len(block):
                pending=block[offset:];p.read_budget(deadline);written=stream.write(pending)
                p.require(type(written) is int and 0<written<=len(pending),'IO');offset+=written
        digest.update(block)
    if 'transfer-encoding' in head:
        p.require(head['transfer-encoding'].lower()=='chunked','HTTP')
        while True:
            line=reader.line(32);p.require(re.fullmatch(rb'[0-9a-fA-F]+',line) is not None,'HTTP')
            chunk=int(line,16);p.require(chunk<=16*1024*1024,'LIMIT')
            if chunk==0:p.require(reader.line(0)==b'','HTTP');break
            while chunk:
                count=min(chunk,65536);retain(reader.exact(count));chunk-=count
            p.require(reader.exact(2)==b'\r\n','HTTP')
        framing='chunked'
    else:
        length=head.get('content-length','');p.require(re.fullmatch(r'[0-9]+',length) is not None,'HTTP')
        remaining=int(length);p.require((0 if allow_empty else 1)<=remaining<=limit,'LIMIT')
        while remaining:
            count=min(remaining,65536);retain(reader.exact(count));remaining-=count
        framing='content-length'
    reader.eof();p.require(allow_empty or size>0,'IO');p.read_budget(deadline);return size,digest.hexdigest(),framing


class DisposalDaemon(daemon_module.Daemon):
    """Separate SOURCE surface, never broadens the native gateway allowlist."""
    def _reserve(self):return RESERVE

    def _write_receipt(self,path,raw):write(path,raw)
    def _capture_deadline(self):return None

    def changes(self,cid):
        p.hex_value(cid)
        with self.open_verified(self._remaining()) as connected:
            response=self._exchange(connected,'GET','/v'+f.SDK_API_MAX+'/containers/'+cid+'/changes',None,self._remaining())
        p.require(response.status==200,'HTTP');return daemon_module.json_value(response.body)

    def delete(self,kind,resources):
        target=delete_request(kind,resources);started=now()
        with self.open_verified(self._remaining()) as connected:
            response=self._exchange(connected,'DELETE',target,None,self._remaining())
        p.require(response.status==204 and response.body==b'','HTTP')
        return {'method':'DELETE','target':target,'status':204,'started_at':started,'completed_at':now()}

    def absent(self,kind,resources):
        paths={'container':'/containers/'+resources['db_container']+'/json',
          'volume':'/volumes/'+resources['volume'],'network':'/networks/'+resources['network']}
        p.require(kind in paths,'UNSUPPORTED')
        with self.open_verified(self._remaining()) as connected:
            response=self._exchange(connected,'GET','/v'+f.SDK_API_MAX+paths[kind],None,self._remaining())
        p.require(response.status in (200,404),'HTTP');return response.status==404

    def open_verified(self,timeout):
        connected=super().open_verified(timeout)
        try:
            result=self._exchange(connected,'GET','/v1.56/info',None,self._remaining())
            p.require(result.status==200,'IDENTITY');namespace.info(daemon_module.json_value(result.body))
            p.require(dict(result.headers).get('connection','').lower()!='close','IO')
            result=self._exchange(connected,'GET','/version',None,self._remaining())
            p.require(result.status==200,'IDENTITY');daemon_module.validate_version(daemon_module.json_value(result.body))
            p.require(dict(result.headers).get('connection','').lower()!='close'
              and self.socket_identity()==self.identity,'IDENTITY');return connected
        except BaseException:connected.close();raise

    def capture(self,cid,*,kind,folder,path=None,limit=archive.MAX_BYTES):
        bound=self._capture_deadline()
        if bound is not None:return self._capture_active(cid,kind=kind,folder=folder,path=path,limit=limit,deadline=bound)
        p.hex_value(cid);p.validate_root(folder)
        p.require(kind in ('archive','rootfs','logs','container-inspect','volume-inspect','network-inspect'),'UNSUPPORTED')
        p.integer(limit,0,archive.MAX_BYTES)
        if kind=='archive':
            p.require(path in PATHS,'UNSUPPORTED');name=str(PATHS.index(path)+1)+'.tar'
            target='/v1.56/containers/'+cid+'/archive?path='+quote(path,safe='')
        elif kind=='rootfs':name='rootfs.tar';target='/v1.56/containers/'+cid+'/export'
        elif kind=='logs':
            name='logs.multiplex';target='/v1.56/containers/'+cid+'/logs?stdout=1&stderr=1&timestamps=1&follow=0&tail=all'
        else:
            p.require(type(path) is str,'PATH');name=kind+'.json'
            allowed={'container-inspect':'/v1.56/containers/'+cid+'/json',
              'volume-inspect':'/v1.56/volumes/'+f.VOLUME,'network-inspect':'/v1.56/networks/'+path}
            if kind=='network-inspect':p.hex_value(path)
            target=allowed[kind]
        output=folder/name;started=now();size=0;digest=None;framing=None;status=None;observed_stat=None
        fd=os.open(output,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600);failure=None
        try:
            with os.fdopen(fd,'wb') as stream:
                try:
                    sync(folder)
                    with self.open_verified(self._remaining()) as connected:
                        wire=('GET '+target+' HTTP/1.1\r\nHost: docker\r\nConnection: close\r\nContent-Length: 0\r\n\r\n').encode('ascii')
                        connected.settimeout(self._remaining());connected.sendall(wire)
                        reader=Body(connected,min(self.deadline,time.monotonic()+600))
                        status,head=headers(reader);p.require(status==200,'HTTP')
                        if kind=='archive':observed_stat=archive_stat(head,path=path)
                        size,digest,framing=body_to_file(reader,head,stream,folder=folder,
                          limit=limit,allow_empty=kind=='logs',reserve=self._reserve())
                finally:stream.flush();durable.flush(stream.fileno())
        except BaseException as error:failure=error
        sync(folder);sha=hashlib.sha256();actual=0
        with os.fdopen(os.open(output,os.O_RDONLY|os.O_NOFOLLOW),'rb') as stream:
            while block:=stream.read(1024*1024):actual+=len(block);sha.update(block)
        transport_complete=failure is None
        if failure is None:
            try:
                p.require(size==actual and digest==sha.hexdigest(),'HASH')
                if kind.endswith('-inspect'):
                    p.require(actual<=8*1024*1024,'LIMIT')
                    daemon_module.json_value(output.read_bytes())
                if kind=='logs':p.require(logs.inspect(output)['sha256']==sha.hexdigest(),'HASH')
            except BaseException as error:failure=error
        receipt={'version':1,'kind':'stopped-witness-private-capture','method':'GET','target':target,
          'path':path,'started_at':started,'completed_at':now(),'status':status,'framing':framing,
          'complete':failure is None,'transport_complete':transport_complete,
          'validation_complete':failure is None,'bytes':actual,'sha256':sha.hexdigest(),'archive':str(output),
          'root_stat':observed_stat,'failure':None if failure is None else type(failure).__name__}
        self._write_receipt(folder/(name+'.receipt.json'),p.canonical(receipt))
        if failure is not None:raise failure
        return output,receipt

    def _capture_active(self,cid,*,kind,folder,path,limit,deadline):
        p.read_budget(deadline);p.hex_value(cid);p.validate_root(folder,deadline=deadline)
        p.require(kind in ('archive','rootfs','logs','container-inspect','volume-inspect','network-inspect'),'UNSUPPORTED')
        p.integer(limit,0,archive.MAX_BYTES)
        if kind=='archive':
            p.require(path in PATHS,'UNSUPPORTED');name=str(PATHS.index(path)+1)+'.tar'
            target='/v1.56/containers/'+cid+'/archive?path='+quote(path,safe='')
        elif kind=='rootfs':name='rootfs.tar';target='/v1.56/containers/'+cid+'/export'
        elif kind=='logs':
            name='logs.multiplex';target='/v1.56/containers/'+cid+'/logs?stdout=1&stderr=1&timestamps=1&follow=0&tail=all'
        else:
            p.require(type(path) is str,'PATH');name=kind+'.json'
            if kind=='network-inspect':p.hex_value(path)
            target={'container-inspect':'/v1.56/containers/'+cid+'/json',
              'volume-inspect':'/v1.56/volumes/'+f.VOLUME,'network-inspect':'/v1.56/networks/'+path}[kind]
        output=folder/name;started=now();size=0;digest=None;framing=None;status=None;observed_stat=None;failure=None
        p.read_budget(deadline)
        fd=os.open(output,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW|os.O_NONBLOCK,0o600)
        try:
            with durable._owned(fd):
                info=os.fstat(fd)
                p.require(stat.S_ISREG(info.st_mode) and info.st_uid==os.getuid()
                  and info.st_nlink==1 and stat.S_IMODE(info.st_mode)==0o600,'PERMISSION')
                with os.fdopen(fd,'wb',buffering=0,closefd=False) as stream:
                    sync(folder,deadline=deadline);p.read_budget(deadline)
                    with self.open_verified(self._remaining()) as connected:
                        wire=('GET '+target+' HTTP/1.1\r\nHost: docker\r\nConnection: close\r\nContent-Length: 0\r\n\r\n').encode('ascii')
                        p.read_budget(deadline);connected.settimeout(self._remaining());p.read_budget(deadline);connected.sendall(wire)
                        reader=Body(connected,deadline,clock=time.monotonic)
                        status,head=headers(reader);p.require(status==200,'HTTP')
                        if kind=='archive':observed_stat=archive_stat(head,path=path)
                        size,digest,framing=body_to_file(reader,head,stream,folder=folder,
                          limit=limit,allow_empty=kind=='logs',reserve=self._reserve(),deadline=deadline)
                    p.read_budget(deadline);stream.flush();durable.flush(fd,deadline=deadline)
        except BaseException as error:failure=error
        # Expiry forbids diagnostic IO too. The preexisting containment remains.
        p.read_budget(deadline);sync(folder,deadline=deadline);p.read_budget(deadline)
        before=archive.private_file(output,allow_empty=True,deadline=deadline);sha=hashlib.sha256();actual=0
        with archive._open(output,before,deadline) as stream:
            while True:
                p.read_budget(deadline);block=stream.read(1024*1024)
                if not block:break
                actual+=len(block);sha.update(block)
            p.require(archive._fields(os.fstat(stream.fileno()),deadline=deadline)==archive._fields(before),'IO')
        transport_complete=failure is None
        if failure is None:
            try:
                p.require(size==actual and digest==sha.hexdigest(),'HASH')
                if kind.endswith('-inspect'):
                    p.require(actual<=8*1024*1024,'LIMIT')
                    daemon_module.json_value(p.read_ref({'path':str(output),'sha256':sha.hexdigest()},root=folder,limit=8*1024*1024,deadline=deadline))
                if kind=='logs':p.require(logs.inspect(output,deadline=deadline)['sha256']==sha.hexdigest(),'HASH')
            except BaseException as error:failure=error
        p.read_budget(deadline)
        receipt={'version':1,'kind':'stopped-witness-private-capture','method':'GET','target':target,
          'path':path,'started_at':started,'completed_at':now(),'status':status,'framing':framing,
          'complete':failure is None,'transport_complete':transport_complete,'validation_complete':failure is None,
          'bytes':actual,'sha256':sha.hexdigest(),'archive':str(output),'root_stat':observed_stat,
          'failure':None if failure is None else type(failure).__name__}
        self._write_receipt(folder/(name+'.receipt.json'),p.canonical(receipt))
        if failure is not None:raise failure
        p.read_budget(deadline);return output,receipt

    def archive(self,cid,path,*,folder,limit=archive.MAX_BYTES):
        return self.capture(cid,kind='archive',path=path,folder=folder,limit=limit)


def verify_capture(receipt,*,deadline=None):
    p.read_budget(deadline);path=Path(receipt['archive']);before=archive.private_file(path,allow_empty=True,deadline=deadline)
    digest=hashlib.sha256();size=0
    with archive._open(path,before,deadline) as stream:
        p.require(archive._fields(os.fstat(stream.fileno()),deadline=deadline)==archive._fields(before),'IO')
        while True:
            p.read_budget(deadline);block=stream.read(1024*1024)
            if not block:break
            size+=len(block);digest.update(block)
        p.require(archive._fields(os.fstat(stream.fileno()),deadline=deadline)==archive._fields(before),'IO')
    p.require(receipt['complete'] is True and type(receipt['bytes']) is int
      and size==receipt['bytes'] and digest.hexdigest()==receipt['sha256'],'HASH')
    p.read_budget(deadline);return True


class V2DisposalDaemon(DisposalDaemon):
    """Source-selected v2 floor; old direct transport behavior stays unchanged."""
    def _capture_deadline(self):return self.deadline
    def _reserve(self):
        return policy.record()['storage']['continuous_minimum_free_bytes']+V2_RECEIPT_BYTES+V2_FAILURE_BYTES

    def _write_receipt(self,path,raw):
        p.require(len(raw)<=V2_RECEIPT_BYTES,'LIMIT')
        p.read_budget(self.deadline);disk=os.statvfs(path.parent)
        floor=policy.record()['storage']['continuous_minimum_free_bytes']
        p.require(disk.f_bavail*disk.f_frsize>=floor+V2_FAILURE_BYTES+len(raw),'LIMIT')
        write(path,raw,deadline=self.deadline)
