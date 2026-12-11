"""Private inherited-pipe broker; only the root parent owns worker processes."""
import fcntl
import json
import os
from pathlib import Path
import select
import stat
import time
import witness_protocol as p
import witness_process as process
import witness_commands as commands
import witness_broker_program as program

SOURCE_FILES=('scripts/local/next-ten/witness_broker.py',*program.SOURCE_FILES)
LIMIT=512*1024


def decode(raw):
    p.require(type(raw) is bytes and 0<len(raw)<=LIMIT,'LIMIT')
    try:value=json.loads(raw,object_pairs_hook=p._pairs,parse_constant=p._nonfinite)
    except (ValueError,UnicodeError,RecursionError):raise p.ProtocolError('JSON_INVALID') from None
    p.json_value(value);p.require(raw==p.canonical(value),'JSON_INVALID');return value


def validate_meta(value):
    p.exact(value,('protocol','request_fd','response_fd','request_dev','request_ino','response_dev','response_ino'))
    p.require(value['protocol']=='anonymous-pipes-v1','SOURCE')
    for key in ('request_fd','response_fd'):p.integer(value[key],3,1048576)
    p.require(value['request_fd']!=value['response_fd'],'IDENTITY')
    for key in ('request_dev','request_ino','response_dev','response_ino'):p.hex_value(value[key],16)
    p.require((value['request_dev'],value['request_ino'])!=(value['response_dev'],value['response_ino']),'IDENTITY')
    return value


def verify_fds(meta,*,deadline=None):
    p.read_budget(deadline);validate_meta(meta)
    for name,access in (('request',os.O_WRONLY),('response',os.O_RDONLY)):
        p.read_budget(deadline);fd=meta[name+'_fd'];info=os.fstat(fd)
        p.require(stat.S_ISFIFO(info.st_mode) and info.st_uid==os.getuid()
            and (format(info.st_dev,'016x'),format(info.st_ino,'016x'))==(meta[name+'_dev'],meta[name+'_ino'])
            and fcntl.fcntl(fd,fcntl.F_GETFL)&os.O_ACCMODE==access,'IDENTITY')
    p.read_budget(deadline)


def send(fd,raw,deadline):
    p.require(type(raw) is bytes and 0<len(raw)<=LIMIT,'LIMIT')
    while raw:
        remaining=deadline-time.monotonic();p.require(remaining>0,'LIMIT')
        _,ready,_=select.select([],[fd],[],min(.1,remaining))
        if not ready:continue
        size=os.write(fd,raw[:65536]);p.require(size>0,'IO');raw=raw[size:]


def receive(fd,deadline):
    raw=b''
    while b'\n' not in raw:
        remaining=deadline-time.monotonic();p.require(remaining>0,'LIMIT')
        ready,_,_=select.select([fd],[],[],min(.1,remaining))
        if not ready:continue
        block=os.read(fd,min(65536,LIMIT+1-len(raw)));p.require(bool(block),'IO');raw+=block
        p.require(len(raw)<=LIMIT,'LIMIT')
    return decode(raw)


class Pipes:
    def __init__(self):
        self.request_read,self.request_write=os.pipe();self.response_read,self.response_write=os.pipe()
        self.closed=False
    def __enter__(self):return self
    def __exit__(self,*_):self.close()
    def metadata(self):
        value={'protocol':'anonymous-pipes-v1','request_fd':self.request_write,'response_fd':self.response_read}
        for name,fd in (('request',self.request_write),('response',self.response_read)):
            info=os.fstat(fd);value.update({name+'_dev':format(info.st_dev,'016x'),name+'_ino':format(info.st_ino,'016x')})
        return validate_meta(value)
    def child_fds(self):return (self.request_write,self.response_read)
    def parent_ready(self):
        os.close(self.request_write);os.close(self.response_read);self.request_write=self.response_read=None
        os.set_blocking(self.request_read,False);os.set_blocking(self.response_write,False)
    def close(self):
        if self.closed:return
        for fd in (self.request_read,self.request_write,self.response_read,self.response_write):
            if fd is not None:
                try:os.close(fd)
                except OSError:pass
        self.closed=True


class Client:
    def __init__(self,*,root,binding,hashes,meta):
        verify_fds(meta);self.root=root;self.binding=p.validate_record('Binding',binding);self.hashes=hashes
        self.write=meta['request_fd'];self.read=meta['response_fd'];self.seq=0;self.failed=False
        os.set_blocking(self.write,False);os.set_blocking(self.read,False)
    def close(self):
        if self.write is None:return
        for fd in (self.write,self.read):
            try:os.close(fd)
            except OSError:pass
        self.write=self.read=None;self.failed=True
    def execute(self,value,*,root,prefix,attempt_deadline,ledger_sha256):
        p.require(not self.failed and root==self.root,'IDENTITY')
        self.failed=True
        value=process.validate_request(value);p.validate_binding(value['binding'],self.binding)
        p.require(value['source_hashes']==self.hashes,'SOURCE')
        self.seq+=1;p.require(self.seq<=219,'SOURCE')
        mode,phase,expected_prefix,_=program.program()[self.seq-1]
        p.require((value['mode'],value['phase_id'],prefix)==(mode,phase,expected_prefix),'SOURCE')
        try:
            send(self.write,p.canonical(dict(version=1,binding=self.binding,seq=self.seq,request=value,prefix=prefix)),attempt_deadline)
            answer=receive(self.read,attempt_deadline)
            p.exact(answer,('version','binding','seq','receipt'));p.require(type(answer['version']) is int and answer['version']==1,'TYPE')
            p.validate_binding(answer['binding'],self.binding);p.require(type(answer['seq']) is int and answer['seq']==self.seq,'IDENTITY')
            suffix='receipt' if prefix.startswith('capture:') else 'receipt.json'
            p.validate_record('ArtifactRef',answer['receipt']);p.require(answer['receipt']['path']==str(root/p.ARTIFACT_NAMES[prefix+':'+suffix]),'PATH')
            raw=p.read_ref(answer['receipt'],root=root,limit=p.MAX_BYTES);receipt=p.decode(raw,'CommandReceipt')
            p.validate_binding(receipt['binding'],self.binding)
            p.require(receipt['phase_id']==phase and receipt['command_id']==process.COMMAND_IDS[mode],'SOURCE')
            ledger=ledger_sha256() if callable(ledger_sha256) else ledger_sha256
            p.require(receipt['gateway_ledger_sha256']==ledger,'HASH')
            self.failed=False;return receipt,answer['receipt']
        except BaseException:self.failed=True;raise


def ledger(root,binding):
    """Only source-fixed files in this NEW own attempt; no literal/path scanner."""
    from witness_launch import private_bytes
    parts=[]
    for seq in range(1,10001):
        path=root/p.ARTIFACT_NAMES['gateway:event:'+str(seq)]
        try:path.lstat()
        except FileNotFoundError:break
        raw=private_bytes(path,root);event=p.decode(raw,'GatewayEvent');p.validate_binding(event['binding'],binding)
        p.require(event['seq']==seq and raw==p.canonical(event),'IDENTITY');parts.append(raw)
    return p.digest(b''.join(parts))


class Parent:
    def __init__(self,*,root,binding,hashes,controller,channel,deadline,deadline_at,source_reader,popen=None,marker=None):
        self.root,self.binding,self.hashes=root,binding,hashes;self.controller,self.channel=controller,channel
        self.marker=marker;self.deadline,self.deadline_at=deadline,deadline_at;self.source_reader=source_reader;self.popen=popen
        self.seq=0;self.workers=[];self.targets={};self.buffer=b'';self.failed=False
    def spawn(self,argv,**kwargs):
        import subprocess
        child=(self.popen or subprocess.Popen)(argv,**kwargs)
        self.workers.append({'child':child,'seq':self.seq,'phase_id':self.active[1],
            'command_id':process.COMMAND_IDS[self.active[0]],'absent':False,'observation':None})
        if self.marker is not None:self.marker.track(child)
        p.require(os.getpgid(child.pid)==child.pid,'IDENTITY')
        return child
    def feed(self,block):
        p.require(not self.failed and type(block) is bytes and bool(block),'IO')
        self.buffer+=block;p.require(len(self.buffer)<=LIMIT,'LIMIT')
        if b'\n' not in self.buffer:return
        raw=self.buffer;self.buffer=b'';packet=decode(raw)
        try:self.handle(packet)
        except BaseException:self.failed=True;raise
    def handle(self,packet):
        import witness_launch as launch
        import witness_capture as capture
        p.exact(packet,('version','binding','seq','request','prefix'))
        p.require(type(packet['version']) is int and packet['version']==1 and type(packet['seq']) is int and packet['seq']==self.seq+1<=219,'IDENTITY')
        p.validate_binding(packet['binding'],self.binding);self.seq+=1;self.active=program.program()[self.seq-1]
        value=process.validate_request(packet['request']);mode,phase,prefix,target=self.active
        p.require(value['root']==str(self.root) and (value['mode'],value['phase_id'],packet['prefix'])==(mode,phase,prefix),'SOURCE')
        p.require(value['source_hashes']==self.hashes and launch.source_hashes(self.source_reader)==self.hashes,'SOURCE')
        p.validate_binding(value['binding'],self.binding)
        if target is not None:p.require(target in self.targets and value['target']==self.targets[target].system_identifier,'IDENTITY')
        plan=process.compile_request(value)
        receipt,ref=process.execute(value,root=self.root,prefix=prefix,attempt_deadline=self.deadline,
            deadline_at=self.deadline_at,ledger_sha256=lambda:ledger(self.root,self.binding),popen=self.spawn,
            owner_alive=lambda:self.controller.poll() is None and not getattr(self,'cancelled',[False])[0],on_observed=self.observed)
        self.workers[-1]['absent']=receipt['reaped'];self.workers[-1]['observation']=receipt['observation']
        capture.success(receipt,ref,root=self.root,binding=self.binding,plan=plan,phase=phase,
            command_id=process.COMMAND_IDS[mode],ledger=ledger(self.root,self.binding))
        if mode.endswith('identity'):
            kind='installed' if mode=='installed_identity' else 'witness'
            self.targets[kind]=commands.identity_result(p.read_ref(receipt['stdout'],root=self.root,limit=p.MAX_BYTES))
            if kind=='witness':p.require(self.targets[kind]!=self.targets['installed'],'IDENTITY')
        p.require(launch.source_hashes(self.source_reader)==self.hashes,'SOURCE')
        send(self.channel.response_write,p.canonical(dict(version=1,binding=self.binding,seq=self.seq,receipt=ref)),self.deadline)
    def observed(self,value,reference):
        if self.workers and self.workers[-1]['child'].pid==value['worker_pid']:
            self.workers[-1]['absent']=value['group_absent'];self.workers[-1]['observation']=reference
    def cleanup(self):
        for record in self.workers:
            child=record['child']
            if not record['absent']:
                try:record['absent']=process.reap(child)
                except BaseException:record['absent']=False
            else:
                # Never signal a PID/group that already ended and may be reused.
                try:record['absent']=process._group_absent(child.pid)
                except PermissionError:record['absent']=False
            for stream in (child.stdin,child.stdout,child.stderr):
                if stream is not None and not stream.closed:stream.close()
        return self.summaries()
    def summaries(self):
        return [dict(seq=v['seq'],phase_id=v['phase_id'],command_id=v['command_id'],pid=v['child'].pid,
            pgid=v['child'].pid,actual_exit=v['child'].returncode,group_absent=v['absent'],observation=v['observation']) for v in self.workers]


class ClientV2(Client):
    def __init__(self, *, root, binding, hashes, meta, expected_epoch, source_reader):
        import witness_engine as engine
        p.enum(expected_epoch, ('prefixture','ready'))
        p.require(type(source_reader) is engine.SourceReaderV2, 'SOURCE')
        before = source_reader.parent_before
        p.require(before['epoch'] == expected_epoch and before['root'] == str(root), 'BINDING')
        p.validate_binding(before['binding'], binding)
        p.require(hashes == source_reader.execution_inventory['execution_files'], 'SOURCE')
        super().__init__(root=root,binding=binding,hashes=hashes,meta=meta)
        self.epoch=expected_epoch;self.source_reader=source_reader;self.created_ref=None

    def execute(self,value,*,root,prefix,attempt_deadline,ledger_sha256):
        p.require(not self.failed and root==self.root, 'IDENTITY');self.failed=True
        value=process.validate_request_v2(value,expected_epoch=self.epoch)
        p.validate_binding(value['binding'],self.binding);p.require(value['source_hashes']==self.hashes,'SOURCE')
        next_seq=self.seq+1;p.require(next_seq<=219,'SOURCE')
        mode,phase,expected_prefix,_=program.program()[next_seq-1]
        p.require((value['mode'],value['phase_id'],prefix)==(mode,phase,expected_prefix),'SOURCE')
        if next_seq==5:p.require(self.created_ref is not None,'IDENTITY')
        self.seq=next_seq
        send(self.write,p.canonical(dict(version=2,epoch=self.epoch,binding=self.binding,
            seq=self.seq,request=value,prefix=prefix)),attempt_deadline)
        answer=receive(self.read,attempt_deadline)
        p.exact(answer,('version','epoch','binding','seq','receipt'))
        p.require(type(answer['version']) is int and answer['version']==2
            and answer['epoch']==self.epoch and type(answer['seq']) is int and answer['seq']==self.seq,'BINDING')
        p.validate_binding(answer['binding'],self.binding);p.validate_record('ArtifactRef',answer['receipt'])
        suffix='receipt' if prefix.startswith('capture:') else 'receipt.json'
        p.require(answer['receipt']['path']==str(root/p.ARTIFACT_NAMES[prefix+':'+suffix]),'PATH')
        value=p.decode(p.read_ref(answer['receipt'],root=root,limit=p.MAX_BYTES),'CommandReceiptV2')
        p.require(value['epoch']==self.epoch and value['phase_id']==phase
            and value['command_id']==process.COMMAND_IDS[mode],'BINDING')
        p.validate_binding(value['binding'],self.binding)
        ledger_value=ledger_sha256() if callable(ledger_sha256) else ledger_sha256
        p.require(value['gateway_ledger_sha256']==ledger_value,'HASH')
        self.failed=False;return value,answer['receipt']

    def creation_checkpoint(self,*,attempt_deadline):
        p.require(not self.failed and self.seq==4 and self.created_ref is None,'IDENTITY')
        self.failed=True
        send(self.write,p.canonical(dict(version=2,epoch=self.epoch,binding=self.binding,
            seq=4,control='creation-checkpoint')),attempt_deadline)
        answer=receive(self.read,attempt_deadline)
        p.exact(answer,('version','epoch','binding','seq','control','created'))
        validate_control({key:answer[key] for key in ('version','epoch','binding','seq','control')},
            expected_epoch=self.epoch,binding=self.binding)
        from witness_parent_store import paths
        p.validate_record('ArtifactRef',answer['created'])
        p.require(answer['created']['path']==str(paths(self.root)[1]['created']),'PATH')
        self.created_ref=answer['created'];self.failed=False;return self.created_ref


def validate_control(value,*,expected_epoch,binding):
    p.enum(expected_epoch,('prefixture','ready'));p.exact(value,('version','epoch','binding','seq','control'))
    p.require(type(value['version']) is int and value['version']==2 and value['epoch']==expected_epoch
              and type(value['seq']) is int and value['seq']==4
              and value['control']=='creation-checkpoint','SOURCE')
    p.validate_binding(value['binding'],binding)
    return value


def ledger_v2(root,binding,*,expected_epoch,native_policy,creation_label):
    from witness_launch import private_bytes
    import witness_docker_v2 as gateway
    parts=[]
    for seq in range(1,10001):
        path=root/p.ARTIFACT_NAMES['gateway:event:'+str(seq)]
        try:path.lstat()
        except FileNotFoundError:break
        raw=private_bytes(path,root);event=p.decode(raw,'GatewayEventV2')
        gateway.validate_event(event,binding=binding,root=root,expected_epoch=expected_epoch,
            native_policy=native_policy,creation_label=creation_label)
        p.require(event['seq']==seq and raw==p.canonical(event),'IDENTITY');parts.append(raw)
    return p.digest(b''.join(parts))


class ParentV2(Parent):
    def __init__(self,*,authority,expected_epoch,controller,channel,popen=None,marker=None):
        import witness_parent_authority as parent
        import witness_engine as engine
        validate=getattr(parent,'validate_parent',None);p.require(callable(validate),'UNSUPPORTED')
        cap=validate(authority,stage='prepared');cap.guard()
        p.enum(expected_epoch,('prefixture','ready'))
        p.require(cap.before['epoch']==expected_epoch and type(cap.source_reader) is engine.SourceReaderV2,'BINDING')
        p.require(cap.source_reader.parent_before==cap.before,'BINDING')
        super().__init__(root=cap.root,binding=cap.binding,
            hashes=cap.source_reader.execution_inventory['execution_files'],controller=controller,
            channel=channel,deadline=cap.deadline,deadline_at=cap.before['deadline_at'],
            source_reader=cap.source_reader,popen=popen,marker=marker)
        self.authority=cap;self.epoch=expected_epoch;self.created_ref=None;self.last=None
        cap.bind_broker(self)

    def digest(self):
        return ledger_v2(self.root,self.binding,expected_epoch=self.epoch,
            native_policy=self.authority.native_policy,creation_label=self.authority.before['creation_label'])

    def handle(self,packet):
        import witness_capture as capture
        self.authority.guard()
        if 'control' in packet:
            validate_control(packet,expected_epoch=self.epoch,binding=self.binding)
            p.require(self.seq==4 and self.created_ref is None and self.last is not None,'IDENTITY')
            # Root capability independently validates native receipt/ledger, then
            # inspects its fixed resources. No candidate metadata/IDs are inputs.
            self.created_ref=self.authority.creation_checkpoint()
            self.authority.guard()
            send(self.channel.response_write,p.canonical(dict(**packet,created=self.created_ref)),self.deadline)
            return
        p.exact(packet,('version','epoch','binding','seq','request','prefix'))
        p.require(type(packet['version']) is int and packet['version']==2 and packet['epoch']==self.epoch
            and type(packet['seq']) is int and packet['seq']==self.seq+1<=219,'IDENTITY')
        p.validate_binding(packet['binding'],self.binding)
        if packet['seq']==5:p.require(self.created_ref is not None,'IDENTITY')
        value=process.validate_request_v2(packet['request'],expected_epoch=self.epoch)
        active=program.program()[packet['seq']-1];mode,phase,prefix,target=active
        p.require(value['root']==str(self.root) and (value['mode'],value['phase_id'],packet['prefix'])
            ==(mode,phase,prefix) and value['source_hashes']==self.hashes,'SOURCE')
        p.validate_binding(value['binding'],self.binding)
        if target is not None:p.require(target in self.targets and value['target']==self.targets[target].system_identifier,'IDENTITY')
        if mode=='installed_preservation':p.require(value['preservation']==self.authority.expected_installed['preservation'],'BINDING')
        plan=process.compile_request_v2(value,expected_epoch=self.epoch,reader=self.source_reader)
        self.seq=packet['seq'];self.active=active
        receipt,ref=process.execute_v2(value,expected_epoch=self.epoch,reader=self.source_reader,
            root=self.root,prefix=prefix,attempt_deadline=self.deadline,deadline_at=self.deadline_at,
            ledger_sha256=self.digest,popen=self.spawn,on_observed=self.observed,
            owner_alive=lambda:self.controller.poll() is None and not getattr(self,'cancelled',[False])[0])
        self.workers[-1]['absent']=receipt['reaped'];self.workers[-1]['observation']=receipt['observation']
        capture.success_v2(receipt,ref,expected_epoch=self.epoch,root=self.root,binding=self.binding,
            plan=plan,phase=phase,command_id=process.COMMAND_IDS[mode],ledger=self.digest())
        self.last=(value,receipt,ref)
        if mode.endswith('identity'):
            kind='installed' if mode=='installed_identity' else 'witness'
            self.targets[kind]=commands.identity_result(p.read_ref(receipt['stdout'],root=self.root,limit=p.MAX_BYTES))
            if kind=='witness':
                p.require(self.targets[kind]!=self.targets['installed'],'IDENTITY')
                self.authority.identity_attestation()
        self.authority.guard()
        send(self.channel.response_write,p.canonical(dict(version=2,epoch=self.epoch,
            binding=self.binding,seq=self.seq,receipt=ref)),self.deadline)
