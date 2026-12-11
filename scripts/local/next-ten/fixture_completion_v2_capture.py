"""Root-only fixed local psql capture with direct wait and bounded group cleanup."""
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import selectors
import signal
import stat
import subprocess
import time
import weakref
import witness_commands as commands
import witness_protocol as p
import witness_root_platform as platform
import fixture_completion_v2_contract as contract
import completion_lifetime as containment

SOURCE_FILES = ('scripts/local/next-ten/fixture_completion_v2_capture.py',
                *platform.SOURCE_FILES, *commands.SOURCE_FILES,*containment.SOURCE_FILES)
ARGV = (commands.PSQL, '-X', '-q', '-A', '-t', '-w', '--single-transaction',
        '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', '58622', '-U', 'postgres', '-d', 'postgres')
LIMIT = 2*1024*1024
READY_GUARD = 'ready-admission-guard'
COMMANDS = (*contract.STAGES, READY_GUARD)


def now(): return datetime.now(timezone.utc).isoformat()


def sync_directory(path):
    fd=os.open(path,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try:os.fsync(fd)
    finally:os.close(fd)


def write(path, raw):
    p.require(type(raw) is bytes and len(raw)<=LIMIT,'LIMIT')
    fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
    with os.fdopen(fd,'wb') as stream:stream.write(raw);stream.flush();os.fsync(stream.fileno())
    sync_directory(path.parent)


def reference(path, raw): return {'path':str(path),'sha256':p.digest(raw)}


def read_own(path):
    before=path.lstat()
    p.require(stat.S_ISREG(before.st_mode) and before.st_nlink==1
              and stat.S_IMODE(before.st_mode)==0o600 and before.st_uid==os.getuid(),'PERMISSION')
    fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW)
    with os.fdopen(fd,'rb') as stream:
        opened=os.fstat(stream.fileno());raw=stream.read(LIMIT+1);after=os.fstat(stream.fileno())
    fields=lambda info:(info.st_dev,info.st_ino,info.st_size,info.st_mtime_ns,info.st_nlink,info.st_mode)
    p.require(fields(before)==fields(opened)==fields(after) and len(raw)<=LIMIT,'IO')
    return raw


def environment(root, stage):
    p.enum(stage,COMMANDS)
    return {'HOME':str(root/'home'),'PATH':commands.f.PATH,'LANG':'en_US.UTF-8','LC_ALL':'en_US.UTF-8',
        'PGPASSWORD':'postgres','PGSSLMODE':'disable','PGCONNECT_TIMEOUT':'5',
        'PGAPPNAME':'next-ten-completion-v2-'+str(COMMANDS.index(stage)+1),
        'PGOPTIONS':'-c transaction_timeout=115s -c statement_timeout=110s -c lock_timeout=10s -c idle_in_transaction_session_timeout=30s'}


def _group(pid):
    try:os.killpg(pid,0)
    except ProcessLookupError:return False
    return True


_ended=weakref.WeakKeyDictionary()


def _reap(child, *, clock=time.monotonic, on_absent=lambda:None, on_unknown=lambda:None):
    """A returned child code ends authority even before the first group probe."""
    state=_ended.setdefault(child,dict(ended=False,unknown=False))
    def probe():
        if state['unknown']:raise p.ProtocolError('IDENTITY')
        if child.poll() is not None:state['ended']=True
        try:present=_group(child.pid)
        except OSError:
            state.update(ended=True,unknown=True);on_unknown();raise
        if not present:
            if not state.get('absent',False):
                state.update(ended=True,absent=True);on_absent()
            return False
        if state['ended']:
            state['unknown']=True;on_unknown();raise p.ProtocolError('IDENTITY')
        return True
    initial=probe()
    for sig,seconds in ((signal.SIGTERM,15),(signal.SIGKILL,5)):
        if not probe():break
        try:os.killpg(child.pid,sig)
        except ProcessLookupError:
            if not state.get('absent',False):state.update(ended=True,absent=True);on_absent()
        except OSError:
            state.update(ended=True,unknown=True);on_unknown();raise
        end=clock()+seconds
        while clock()<end:
            if not probe():break
            time.sleep(.02)
    code=child.wait(timeout=1);state['ended']=True
    p.require(type(code) is int and not probe(),'IDENTITY')
    return code,initial


def _pump(child, body, out, err, *, deadline, clock):
    buffers={'stdout':bytearray(),'stderr':bytearray()};remaining=body
    with selectors.DefaultSelector() as selected:
        for stream,key in ((child.stdout,'stdout'),(child.stderr,'stderr')):
            os.set_blocking(stream.fileno(),False);selected.register(stream,selectors.EVENT_READ,key)
        os.set_blocking(child.stdin.fileno(),False);selected.register(child.stdin,selectors.EVENT_WRITE,'input')
        while selected.get_map():
            if clock()>=deadline:raise TimeoutError('Completion SQL deadline')
            for item,_ in selected.select(min(.1,max(0,deadline-clock()))):
                if item.data=='input':
                    size=os.write(item.fd,remaining[:65536])
                    p.require(type(size) is int and 0<size<=min(65536,len(remaining)),'IO')
                    remaining=remaining[size:]
                    if not remaining:selected.unregister(item.fileobj);item.fileobj.close()
                else:
                    block=os.read(item.fd,65536)
                    if not block:selected.unregister(item.fileobj);continue
                    buffer=buffers[item.data];buffer.extend(block)
                    p.require(len(buffer)<=LIMIT,'LIMIT')
                    (out if item.data=='stdout' else err).write(block)
        code=child.wait(timeout=max(.001,deadline-clock()))
    p.require(type(code) is int,'TYPE')
    return code,bytes(buffers['stdout']),bytes(buffers['stderr'])


def parse_result(raw):
    """Exactly one bounded fixture result envelope; nothing raw is printed."""
    import base64
    p.require(type(raw) is bytes and len(raw)<=LIMIT,'LIMIT')
    try:lines=raw.decode('utf-8').splitlines()
    except UnicodeError:raise p.ProtocolError('JSON_INVALID') from None
    selected=[line[len('NEXT_TEN_FIXTURE='):] for line in lines if line.startswith('NEXT_TEN_FIXTURE=')]
    p.require(len(selected)==1 and len(selected[0])<=1024*1024,'SHAPE')
    try:
        decoded=base64.b64decode(selected[0],validate=True)
        value=json.loads(decoded,object_pairs_hook=p._pairs,parse_constant=p._nonfinite)
    except (ValueError,UnicodeError,RecursionError):raise p.ProtocolError('JSON_INVALID') from None
    p.require(type(value) is dict,'SHAPE');p.json_value(value)
    return value


def execute(stage, body, *, root, source, target, parent_deadline, prerequisites_sha256, owner,
            popen=subprocess.Popen, clock=time.monotonic):
    """Only the SOURCE root adapter invokes this, after rebuilding stage input."""
    p.enum(stage,COMMANDS);p.validate_record('Source',source)
    p.hex_value(prerequisites_sha256)
    tracker=(containment.validate_readonly(owner) if stage==READY_GUARD else containment.validate(owner))
    args=() if stage==READY_GUARD else (stage,)
    p.require(type(body) is bytes and 0<len(body)<=1024*1024 and type(target) is commands.Target,'TYPE')
    p.validate_root(root);p.require(clock()<parent_deadline,'LIMIT')
    p.require(platform.executable_digest(Path(commands.PSQL))==commands.PSQL_SHA256,'SOURCE')
    folder=root/stage;folder.mkdir(mode=0o700);sync_directory(root)
    (folder/'home').mkdir(mode=0o700);sync_directory(folder)
    write(folder/'input.sql',body)
    child=None;failure=None;code=None;reaped=False;unexpected=False;launch_ref=None;go=False
    start=now();end=min(parent_deadline,clock()+120)
    # Empty stream directory entries are durable before the child can see SQL.
    out_fd=os.open(folder/'stdout.private',os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
    try:err_fd=os.open(folder/'stderr.private',os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
    except BaseException:os.close(out_fd);raise
    with os.fdopen(out_fd,'wb') as out,os.fdopen(err_fd,'wb') as err:
        out.flush();err.flush();os.fsync(out.fileno());os.fsync(err.fileno());sync_directory(folder)
        try:
            child=popen(ARGV,cwd=commands.f.ROOT,env=environment(folder,stage),stdin=subprocess.PIPE,
                        stdout=subprocess.PIPE,stderr=subprocess.PIPE,start_new_session=True,close_fds=True)
            tracker.register(*args,child)
            p.require(type(child.pid) is int and child.pid>1 and os.getpgid(child.pid)==child.pid,'IDENTITY')
            launch={'version':2,'stage':stage,'source':source,'target':target.system_identifier,
                'prerequisites_sha256':prerequisites_sha256,
                'argv':list(ARGV),'environment':'fixed-local-synthetic-postgres-v1',
                'input':reference(folder/'input.sql',body),'pid':child.pid,'pgid':child.pid,'started_at':start}
            write(folder/'launch.json',p.canonical(launch));launch_ref=reference(folder/'launch.json',p.canonical(launch))
            tracker.before_go(*args,child);go=True
            code,out_raw,err_raw=_pump(child,body,out,err,deadline=end,clock=clock)
        except BaseException as error:failure=error
        finally:
            if child is not None:
                try:
                    final,unexpected=_reap(child,clock=clock,
                        on_absent=lambda:tracker.signal_ended(*args,child),
                        on_unknown=lambda:tracker.cleanup_unknown(*args,child))
                    if code is None:code=final
                    if go and type(final) is int and final==0 and not unexpected:tracker.observed(*args,child)
                    reaped=True
                except BaseException as error:
                    if failure is None:failure=error
                for stream in (child.stdin,child.stdout,child.stderr):
                    if stream is not None and not stream.closed:stream.close()
            out.flush();err.flush();os.fsync(out.fileno());os.fsync(err.fileno())
    sync_directory(folder)
    # Read only our bounded new stream files; failed output remains private.
    out_raw=read_own(folder/'stdout.private');err_raw=read_own(folder/'stderr.private')
    p.require(len(out_raw)<=LIMIT and len(err_raw)<=LIMIT,'LIMIT')
    value=None
    if failure is None and type(code) is int and code==0 and reaped and not unexpected:
        try:value=parse_result(out_raw)
        except BaseException as error:failure=error
    kind='next-ten-ready-admission-guard-sql' if stage==READY_GUARD else 'next-ten-completion-sql'
    receipt={'version':2,'kind':kind,'stage':stage,'source':source,
        'prerequisites_sha256':prerequisites_sha256,
        'target':target.system_identifier,'argv':list(ARGV),'started_at':start,'completed_at':now(),
        'pid':None if child is None else child.pid,'pgid':None if child is None else child.pid,
        'actual_exit':code,'reaped':reaped,'cleanup_required':unexpected,
        'timed_out':isinstance(failure,(TimeoutError,subprocess.TimeoutExpired)),
        'cancelled':isinstance(failure,(KeyboardInterrupt,SystemExit)),
        'failure':None if failure is None else type(failure).__name__,
        'launch':launch_ref,'input':reference(folder/'input.sql',body),'stdout':reference(folder/'stdout.private',out_raw),
        'stderr':reference(folder/'stderr.private',err_raw),
        'result_sha256':None if value is None else p.digest(p.canonical(value))}
    write(folder/'receipt.json',p.canonical(receipt))
    if failure is not None:raise failure
    p.require(type(code) is int and code==0 and reaped and not unexpected and value is not None,'IO')
    return value,reference(folder/'receipt.json',p.canonical(receipt))


def validate(receipt, *, stage, body, root, source, target, reader, prerequisites_sha256):
    p.require(type(body) is bytes and 0<len(body)<=1024*1024
              and isinstance(root,Path) and type(target) is commands.Target and callable(reader),'TYPE')
    p.exact(receipt,('version','kind','stage','source','target','argv','started_at','completed_at',
        'pid','pgid','actual_exit','reaped','cleanup_required','timed_out','cancelled','failure',
        'launch','input','stdout','stderr','result_sha256','prerequisites_sha256'))
    p.hex_value(prerequisites_sha256)
    p.enum(stage,COMMANDS)
    kind='next-ten-ready-admission-guard-sql' if stage==READY_GUARD else 'next-ten-completion-sql'
    p.require(type(receipt['version']) is int and receipt['version']==2
        and receipt['kind']==kind and receipt['stage']==stage
        and p.validate_record('Source',receipt['source'])==p.validate_record('Source',source)
        and receipt['target']==target.system_identifier and receipt['argv']==list(ARGV)
        and receipt['prerequisites_sha256']==prerequisites_sha256,'SOURCE')
    duration=(p._time(receipt['completed_at'])-p._time(receipt['started_at'])).total_seconds()
    p.require(0<=duration<=140,'VALUE')
    p.integer(receipt['pid'],2);p.require(receipt['pgid']==receipt['pid'] and type(receipt['pgid']) is int,'IDENTITY')
    p.require(type(receipt['actual_exit']) is int and receipt['actual_exit']==0
        and receipt['reaped'] is True and receipt['cleanup_required'] is False
        and receipt['timed_out'] is False and receipt['cancelled'] is False and receipt['failure'] is None,'IO')
    streams={}
    for key,name in (('input','input.sql'),('stdout','stdout.private'),('stderr','stderr.private')):
        ref=p.validate_record('ArtifactRef',receipt[key])
        p.require(ref['path']==str(root/stage/name),'PATH');raw=reader(ref)
        p.require(type(raw) is bytes and len(raw)<=LIMIT and p.digest(raw)==ref['sha256'],'HASH');streams[key]=raw
    p.require(streams['input']==body,'SOURCE')
    ref=p.validate_record('ArtifactRef',receipt['launch'])
    p.require(ref['path']==str(root/stage/'launch.json'),'PATH')
    raw=reader(ref);p.require(type(raw) is bytes and p.digest(raw)==ref['sha256'],'HASH')
    launch=json.loads(raw,object_pairs_hook=p._pairs,parse_constant=p._nonfinite)
    expected={'version':2,'stage':stage,'source':source,'target':target.system_identifier,
        'prerequisites_sha256':prerequisites_sha256,
        'argv':list(ARGV),'environment':'fixed-local-synthetic-postgres-v1','input':receipt['input'],
        'pid':receipt['pid'],'pgid':receipt['pgid'],'started_at':receipt['started_at']}
    p.require(p.canonical(launch)==p.canonical(expected),'SOURCE')
    value=parse_result(streams['stdout'])
    p.require(receipt['result_sha256']==p.digest(p.canonical(value)),'HASH')
    return value
