"""Fixed C4 leaves with retained direct children and no post-wait signaling."""
from contextlib import ExitStack
import json
import os
from pathlib import Path
import selectors
import signal
import subprocess
import time
import weakref
import witness_protocol as p
import witness_profile as f
import witness_launch as launch
import witness_shutdown as shutdown
import witness_root_platform as platform
import witness_c4_read as custody
import witness_c4_observe as observation

SOURCE_FILES=('scripts/local/next-ten/witness_c4_process.py',*observation.SOURCE_FILES,
    *platform.SOURCE_FILES,*custody.SOURCE_FILES,'scripts/local/next-ten/witness_engine.py')
_RUNS={}
LEAVES=('context-show','context-inspect','observe-before','observe-after')
TERM_GRACE,KILL_GRACE=15,5


def bind_source(value,reader):
    """Only the independently replayed SourceReader supplies the fixed map."""
    import witness_engine as engine
    custody.validate(value);p.require(value._execution_files is None,'BINDING')
    inventory=engine.validate_reader(reader,expected_source=value.source)
    expected=inventory['execution_files']
    required=set((*SOURCE_FILES,'scripts/local/next-ten/witness_c4_fresh.py',
        'scripts/local/next-ten/witness_entry_environment.py'))
    p.require(required<=set(expected),'SOURCE')
    object.__setattr__(value,'_execution_files',dict(expected));return source_guard(value)


def source_guard(value):
    """Current bound Source AND every authenticated execution byte, under D."""
    custody.validate(value);deadline=value.deadline;expected=value._execution_files
    p.require(type(expected) is dict and bool(expected),'BINDING');p._source_files(expected)
    p.require(platform.source(deadline=deadline)==value.source,'SOURCE')
    for name,digest in expected.items():
        p.read_budget(deadline)
        p.require(p.digest(value._c.types.c.source_file(name,deadline=deadline))==digest,'SOURCE')
    custody.validate(value);p.read_budget(deadline);return value


def _state(value):
    custody.validate(value);key=id(value);row=_RUNS.get(key)
    if row is None:
        row=dict(cap=weakref.ref(value,lambda _:_RUNS.pop(key,None)),next=0,records=[],failed=False,child=None)
        _RUNS[key]=row
    p.require(row['cap']() is value and not row['failed'],'BINDING');return row


def _write(path,body):
    p.require(type(body) is bytes and len(body)<=65536,'LIMIT')
    with os.fdopen(os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600),'wb') as stream:
        stream.write(body);stream.flush();os.fsync(stream.fileno())
    directory=os.open(path.parent,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try:os.fsync(directory)
    finally:os.close(directory)
    return dict(path=str(path),sha256=p.digest(body))


def _folder(value):
    row=_state(value)
    if 'folder' not in row:
        path=f.ROOT/'.tmp'/('next-ten-c4-read-'+os.urandom(16).hex())
        p.read_budget(value.deadline);path.mkdir(mode=0o700)
        # No child/effect exists before both new directory links are durable.
        for directory in (path,path.parent):
            descriptor=os.open(directory,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
            try:os.fsync(descriptor)
            finally:os.close(descriptor)
        row['folder']=path
    custody.validate(value);return row['folder']


def _absent(child):
    try:os.killpg(child.pid,0)
    except ProcessLookupError:return True
    except PermissionError:return False
    return False


def _collect(child,raw,*,deadline):
    """Only a retained Popen is signalable, and never after any returned wait."""
    waited=False;unknown=False;code=None;term=None;term_sent=False;killed=False;failed=None;position=0
    output={'stdout':bytearray(),'stderr':bytearray()};limits=dict(stdout=65536,stderr=4096)
    def stop(sig):
        nonlocal term,term_sent,killed,waited,code,unknown,failed
        known=child.returncode
        if known is not None:waited=True;code=known
        if waited or unknown:return
        if sig==signal.SIGTERM:
            if term is not None:return
            term=time.monotonic()
        elif killed:return
        try:os.killpg(child.pid,sig)
        except ProcessLookupError:pass
        except OSError:unknown=True;failed='SIGNAL_UNKNOWN';return
        else:
            if sig==signal.SIGTERM:term_sent=True
            if sig==signal.SIGKILL:killed=True
    def wait(seconds):
        nonlocal waited,unknown,code
        try:result=child.wait(timeout=seconds)
        except subprocess.TimeoutExpired:return
        except BaseException:unknown=True;raise
        waited=True;code=result
    pending=None
    try:
        with selectors.DefaultSelector() as poll:
            for name in output:
                stream=getattr(child,name);os.set_blocking(stream.fileno(),False)
                poll.register(stream,selectors.EVENT_READ,name)
            os.set_blocking(child.stdin.fileno(),False)
            if raw:poll.register(child.stdin,selectors.EVENT_WRITE,'input')
            else:child.stdin.close()
            while True:
                wait(0);now=time.monotonic()
                if waited and not _absent(child):failed='GROUP_UNKNOWN';break
                if now>=deadline:failed='LIMIT';stop(signal.SIGTERM);break
                if waited and not poll.get_map():break
                for key,_ in poll.select(min(.05,max(0,deadline-time.monotonic()))):
                    if key.data=='input':
                        count=os.write(key.fd,raw[position:position+8192]);position+=count
                        if position==len(raw):poll.unregister(key.fileobj);child.stdin.close()
                    else:
                        block=os.read(key.fd,min(65536,limits[key.data]+1-len(output[key.data])))
                        if not block:poll.unregister(key.fileobj);continue
                        output[key.data].extend(block)
                        if len(output[key.data])>limits[key.data]:failed='LIMIT';stop(signal.SIGTERM);break
                if failed:break
    except BaseException as error:pending=error;failed='INTERRUPTED';stop(signal.SIGTERM)
    finally:
        # An expired D cannot authorize success. This single bounded cleanup
        # interval only classifies the already-created exact child's outcome.
        if not waited and not unknown:
            stop(signal.SIGTERM);end=(term or time.monotonic())+TERM_GRACE
            while not waited and not unknown and time.monotonic()<end:
                try:wait(min(.05,max(0,end-time.monotonic())))
                except BaseException:unknown=True;break
            if not waited and not unknown:
                stop(signal.SIGKILL);end+=KILL_GRACE
                while not waited and not unknown and time.monotonic()<end:
                    try:wait(min(.05,max(0,end-time.monotonic())))
                    except BaseException:unknown=True;break
        try:absent=waited and not unknown and _absent(child)
        except OSError:absent=False;unknown=True;failed='GROUP_UNKNOWN'
        for stream in (child.stdin,child.stdout,child.stderr):
            try:stream.close()
            except OSError:failed=failed or 'IO'
    result=dict(actual_exit=code,reaped=waited,group_absent=absent,wait_unknown=unknown,
        term_sent=term_sent,kill_sent=killed,failure=failed,
        late=time.monotonic()>=deadline,stdout=bytes(output['stdout']),stderr=bytes(output['stderr']))
    if pending is not None:return result,pending
    return result,None


def _run(value,name,argv,raw,*,leaf_deadline):
    row=_state(value)
    try:return _run_owned(value,name,argv,raw,leaf_deadline=leaf_deadline)
    except BaseException:row['failed']=True;raise


def _run_owned(value,name,argv,raw,*,leaf_deadline):
    row=_state(value);p.require(row['next']<4 and LEAVES[row['next']]==name,'BINDING')
    row['next']+=1;folder=_folder(value);platform.binary_pins(deadline=value.deadline)
    frame_ref=_write(folder/(name+'.stdin'),raw);p.read_budget(leaf_deadline)
    child=None;record=None;pending=None;collect_started=False
    try:
        # Retain the exact handle before any pipe/identity/input postcondition.
        source_guard(value);p.read_budget(leaf_deadline)
        child=subprocess.Popen(argv,cwd=f.ROOT,env=launch.clean_env(),stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,stderr=subprocess.PIPE,start_new_session=True,close_fds=True)
        row['child']=child
        collect_started=True
        record,pending=_collect(child,raw,deadline=leaf_deadline)
    except BaseException as error:
        pending=error
        # Never restart a lifecycle whose wait outcome became ambiguous.
        if child is not None and record is None and not collect_started:
            record,_=_collect(child,b'',deadline=leaf_deadline)
        if record is None:record=dict(actual_exit=None,reaped=False,group_absent=False,wait_unknown=True,
            term_sent=False,kill_sent=False,failure='WAIT_UNKNOWN' if collect_started else 'SPAWN_UNKNOWN',
            late=True,stdout=b'',stderr=b'')
    out=record.pop('stdout');err=record.pop('stderr')
    record.update(version=1,kind='next-ten-c4-direct-wait',leaf=name,argv=list(argv),cwd=str(f.ROOT),
        env=launch.clean_env(),pid=None if child is None else child.pid,original_deadline=value.deadline,
        leaf_deadline=leaf_deadline,stdin=frame_ref,
        stdout=_write(folder/(name+'.stdout'),out),stderr=_write(folder/(name+'.stderr'),err))
    reference=_write(folder/(name+'.wait.json'),p.canonical(record));row['records'].append(reference)
    if pending is not None:row['failed']=True;raise pending
    good=(type(record['actual_exit']) is int and record['actual_exit']==0 and record['reaped'] is True
        and record['group_absent'] is True and not record['wait_unknown'] and record['failure'] is None and not record['late'])
    if not good:row['failed']=True;raise p.ProtocolError('LIMIT' if record['late'] else 'IO')
    custody.validate(value);p.read_budget(value.deadline);return out,record,reference


def context(value):
    """Exactly the existing two CLI context observations, in original order."""
    _state(value);p.read_budget(value.deadline)
    end=min(value.deadline,time.monotonic()+30)
    show,_,show_ref=_run(value,'context-show',[shutdown.DOCKER,'context','show'],b'',leaf_deadline=end)
    if show.decode('utf-8').strip()!='orbstack':raise p.ProtocolError('IDENTITY')
    end=min(value.deadline,time.monotonic()+30)
    raw,_,inspect_ref=_run(value,'context-inspect',[shutdown.DOCKER,'context','inspect'],b'',leaf_deadline=end)
    try:inspect=json.loads(raw,object_pairs_hook=p._pairs,parse_constant=p._nonfinite)
    except (ValueError,UnicodeError,RecursionError):raise p.ProtocolError('JSON_INVALID') from None
    p.require(inspect[0]['Endpoints']['docker']['Host']=='unix://'+str(Path.home()/'.orbstack/run/docker.sock'),'IDENTITY')
    custody.validate(value);return dict(name='orbstack',endpoint='unix://'+str(Path.home()/'.orbstack/run/docker.sock')),(show_ref,inspect_ref)


def observe(value):
    row=_state(value);p.require(row['next'] in (2,3),'BINDING');name=LEAVES[row['next']]
    deadline=min(value.deadline,time.monotonic()+30)
    frame=dict(version=1,kind=observation.REQUEST,root=str(value.root),clearance=value.clearance_ref,
        nonce=os.urandom(16).hex(),overall_deadline=value.deadline,read_deadline=deadline)
    raw=p.canonical(observation.frame(frame));expected=p.digest(raw)
    output,record,reference=_run(value,name,[launch.PYTHON,'-I','-B',str(f.ROOT/
        'scripts/local/next-ten/witness_c4_observe.py')],raw,leaf_deadline=deadline)
    result=store_json(output)
    p.exact(result,('version','kind','root','clearance','nonce','input_sha256','daemon_sha256',
        'protected_sha256','owned_sha256','absent'))
    p.require(type(result['version']) is int and result['version']==1 and result['kind']==observation.RESULT
        and result['root']==frame['root'] and result['clearance']==frame['clearance']
        and result['nonce']==frame['nonce'] and result['input_sha256']==expected,'BINDING')
    for key in ('daemon_sha256','protected_sha256','owned_sha256'):p.hex_value(result[key])
    p.read_budget(deadline);custody.validate(value);return result,reference


def store_json(raw):
    p.require(type(raw) is bytes and 0<len(raw)<=65536,'LIMIT')
    try:value=json.loads(raw,object_pairs_hook=p._pairs,parse_constant=p._nonfinite)
    except (ValueError,UnicodeError,RecursionError):raise p.ProtocolError('JSON_INVALID') from None
    p.require(p.canonical(value)==raw,'VALUE');return value


def completed(value):
    row=_state(value);p.require(row['next']==4 and len(row['records'])==4
        and row.get('child') is not None and row['child'].returncode==0,'BINDING')
    p.read_budget(value.deadline);return list(row['records'])
