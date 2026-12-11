"""Root-only fixed controller parent. No runtime operation occurs on import."""
from contextlib import ExitStack, contextmanager
from datetime import datetime,timezone,timedelta
import os
from pathlib import Path
import selectors
import signal
import stat
import subprocess
import time
import witness_launch as launch
import witness_broker as broker
import witness_broker_quarantine as quarantine

p,f,e=launch.p,launch.f,launch.e
SOURCE_FILES=('scripts/local/next-ten/witness_launch_process.py',*launch.SOURCE_FILES)
TERM_GRACE,KILL_GRACE=15,5


def launch_parent_v2(authority):
    from witness_parent_launch import launch_parent_v2 as fixed_parent
    return fixed_parent(authority)


def now():return datetime.now(timezone.utc).isoformat()


def exclusive(path,raw=b''):
    p.require(type(raw) is bytes and len(raw)<=p.MAX_BYTES,'LIMIT')
    with os.fdopen(os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600),'wb') as output:
        output.write(raw);output.flush();os.fsync(output.fileno())
    parent=os.open(path.parent,os.O_RDONLY|os.O_DIRECTORY)
    try:os.fsync(parent)
    finally:os.close(parent)
    return launch.ref(path.parent,path.name,p.digest(raw))


def exclusive_v2(authority,name,raw=b''):
    """Fixed candidate artifact only; rounded allocation precedes each write."""
    import witness_parent_authority as parent
    parent.validate_parent(authority,stage=authority._phase)
    p.require(authority._phase in ('prepared','running') and type(name) is str
        and name in set(p.ARTIFACT_NAMES.values()),'PATH')
    p.require(type(raw) is bytes and len(raw)<=p.MAX_BYTES,'LIMIT')
    root=authority.root;p.validate_root(root);path=root/name
    authority.guard();authority._storage_guard(pending_bytes=len(raw))
    with os.fdopen(os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600),'wb') as output:
        output.write(raw);authority.guard();output.flush();authority.guard()
        os.fsync(output.fileno());authority.guard()
    directory=os.open(root,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try:os.fsync(directory);authority.guard()
    finally:os.close(directory)
    return launch.ref(root,name,p.digest(raw))


def persist_attempt_link(root):
    """Durably bind the newly created directory before any process/resource."""
    e.attempt_root(root);p.validate_root(root)
    before=root.parent.lstat();p.require(stat.S_ISDIR(before.st_mode) and not stat.S_ISLNK(before.st_mode) and before.st_uid==os.getuid() and stat.S_IMODE(before.st_mode)==0o700,'PERMISSION')
    parent=os.open(root.parent,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try:
        opened=os.fstat(parent);p.require((opened.st_dev,opened.st_ino)==(before.st_dev,before.st_ino) and stat.S_IMODE(opened.st_mode)==0o700 and opened.st_uid==os.getuid(),'PATH')
        child_before=os.stat(root.name,dir_fd=parent,follow_symlinks=False)
        child=os.open(root.name,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW,dir_fd=parent)
        try:
            actual=os.fstat(child)
            p.require((actual.st_dev,actual.st_ino)==(child_before.st_dev,child_before.st_ino) and stat.S_ISDIR(actual.st_mode) and actual.st_uid==os.getuid() and stat.S_IMODE(actual.st_mode)==0o700,'PERMISSION')
            os.fsync(child);os.fsync(parent)
            current=root.parent.lstat();linked=os.stat(root.name,dir_fd=parent,follow_symlinks=False)
            p.require((current.st_dev,current.st_ino)==(opened.st_dev,opened.st_ino) and stat.S_ISDIR(current.st_mode) and current.st_uid==os.getuid() and stat.S_IMODE(current.st_mode)==0o700 and (linked.st_dev,linked.st_ino)==(actual.st_dev,actual.st_ino),'PATH')
        finally:os.close(child)
    finally:os.close(parent)


def group_exists(pgid):
    try:os.killpg(pgid,0);return True
    except ProcessLookupError:return False
    except PermissionError:return True


def send(pgid,value):
    try:os.killpg(pgid,value)
    except ProcessLookupError:pass


@contextmanager
def cancellation():
    cancelled=[False];previous={}
    def request(_signal,_frame):cancelled[0]=True
    try:
        for value in (signal.SIGINT,signal.SIGTERM,signal.SIGHUP):previous[value]=signal.signal(value,request)
        yield cancelled
    finally:
        for value,handler in previous.items():signal.signal(value,handler)


def collect(child,*,root,deadline,cancelled,clock=time.monotonic,broker_parent=None):
    """Bounded streams, real direct wait, TERM15/KILL5 and group-absence proof.

    Cleanup after the2400 deadline is bounded20s and records failure, never an
    extension/admission. Nested source workers need controller TERM cleanup time.
    """
    pid=child.pid;p.integer(pid,2,2147483647)
    paths={name:root/('controller.'+name) for name in ('stdout','stderr')}
    streams={};sizes=dict.fromkeys(paths,0);exit_code=None;timed_out=False;aborted=False
    term_at=kill_at=None;failure=None;absence_latched=False;absence_changed=False
    wait_completed=False;wait_unknown=False
    def wait(seconds):
        nonlocal wait_completed,wait_unknown
        try:code=child.wait(timeout=seconds)
        except subprocess.TimeoutExpired:raise
        except BaseException:wait_unknown=True;raise
        wait_completed=True;p.require(type(code) is int,'TYPE');return code
    def live_group():
        nonlocal absence_latched,absence_changed
        live=group_exists(pid)
        if absence_latched and live:absence_changed=True
        if exit_code is not None and not live:absence_latched=True
        return live
    def stop():
        nonlocal term_at,wait_completed,exit_code
        # Broker owner-alive checks may already have polled this SAME Popen.
        # Inspect its retained returncode without polling/reaping again.
        known=getattr(child,'returncode',None)
        if known is not None:wait_completed=True;exit_code=known
        if not wait_completed and not wait_unknown and not absence_latched and term_at is None:
            send(pid,signal.SIGTERM);term_at=clock()
        elif term_at is None:term_at=clock()
    try:
        with ExitStack() as stack,selectors.DefaultSelector() as selector:
            for name,path in paths.items():
                info=path.lstat();p.require(stat.S_ISREG(info.st_mode) and info.st_nlink==1 and stat.S_IMODE(info.st_mode)==0o600 and info.st_size==0,'PERMISSION')
                stream=stack.enter_context(os.fdopen(os.open(path,os.O_WRONLY|os.O_NOFOLLOW),'wb'));streams[name]=stream
                opened=os.fstat(stream.fileno());p.require((opened.st_dev,opened.st_ino)==(info.st_dev,info.st_ino),'PATH')
                pipe=getattr(child,name);os.set_blocking(pipe.fileno(),False);selector.register(pipe,selectors.EVENT_READ,name)
            if broker_parent is not None:selector.register(broker_parent.channel.request_read,selectors.EVENT_READ,'broker')
            while True:
                current=clock()
                try:exit_code=wait(0)
                except subprocess.TimeoutExpired:pass
                live=live_group()
                if wait_completed and live and not absence_latched:
                    aborted=True;failure='GROUP_OWNERSHIP_UNKNOWN';break
                if current>=deadline and term_at is None:timed_out=True;stop()
                if cancelled[0] and term_at is None:aborted=True;stop()
                if exit_code is not None and live and not absence_latched and term_at is None:aborted=True;stop()
                if not wait_completed and not wait_unknown and not absence_latched and term_at is not None and current-term_at>=TERM_GRACE and kill_at is None:
                    send(pid,signal.SIGKILL);kill_at=clock()
                if kill_at is not None and clock()-kill_at>=KILL_GRACE:break
                if exit_code is not None:
                    for key in list(selector.get_map().values()):
                        if key.data=='broker':selector.unregister(key.fileobj)
                if exit_code is not None and absence_latched and (not selector.get_map() or timed_out or cancelled[0]):break
                for key,_ in selector.select(0.05):
                    if key.data=='broker':
                        block=os.read(key.fd,65536)
                        if not block:selector.unregister(key.fileobj)
                        else:broker_parent.feed(block)
                        continue
                    block=os.read(key.fileobj.fileno(),min(65536,launch.MAX_OUTPUT+1-sizes[key.data]))
                    if not block:selector.unregister(key.fileobj);continue
                    remaining=launch.MAX_OUTPUT-sizes[key.data]
                    streams[key.data].write(block[:remaining]);sizes[key.data]+=len(block)
                    if sizes[key.data]>launch.MAX_OUTPUT:aborted=True;failure='OUTPUT_LIMIT';stop();selector.unregister(key.fileobj)
            for output in streams.values():output.flush();os.fsync(output.fileno())
    except BaseException as error:
        failure=type(error).__name__;aborted=True;stop()
    finally:
        # One absolute TERM15/KILL5 cleanup window, never restarted on error.
        if not wait_completed and not wait_unknown and not absence_latched:
            stop();term_end=term_at+TERM_GRACE;cleanup_end=term_end+KILL_GRACE
            while not wait_completed and not absence_latched and clock()<term_end:
                try:exit_code=wait(min(0.05,max(0,term_end-clock())))
                except subprocess.TimeoutExpired:pass
                if live_group() and not wait_completed:time.sleep(min(0.05,max(0,term_end-clock())))
            if not wait_completed and not absence_latched and clock()<cleanup_end:send(pid,signal.SIGKILL)
            while not wait_completed and not absence_latched and clock()<cleanup_end:
                try:exit_code=wait(min(0.05,max(0,cleanup_end-clock())))
                except subprocess.TimeoutExpired:pass
                if live_group() and not wait_completed:time.sleep(min(0.05,max(0,cleanup_end-clock())))
        for pipe in (child.stdout,child.stderr):pipe.close()
    workers=[] if broker_parent is None else broker_parent.cleanup()
    all_absent=all(w['group_absent'] for w in workers)
    # Once wait+absence ended ownership, no later numeric PGID is signalable.
    # A reappearing/uncheckable group invalidates cleanup proof permanently.
    absent=not live_group() and not absence_changed
    reaped=exit_code==0 and absent and all_absent
    if broker_parent is not None and (broker_parent.failed or broker_parent.seq!=219):aborted=True;failure=failure or 'BROKER_INCOMPLETE'
    return {'actual_exit':exit_code,'reaped':reaped,'timed_out':timed_out,'cancelled':aborted or cancelled[0],
            'failure':failure,'group_absent':absent,'workers':workers,'all_worker_groups_absent':all_absent,
            'cleanup_status':'VERIFIED_ABSENT' if reaped else 'UNKNOWN'}


def launch_parent(*,root,binding,source_reader,lease,assemble):
    """Only root supplies trusted lease/proof capabilities; JSON chooses neither."""
    e.attempt_root(root);p.validate_record('Binding',binding)
    p.require(callable(lease) and callable(assemble) and callable(source_reader),'TYPE')
    with ExitStack() as locks:
        for name in ('controller','preview','witness'):locks.enter_context(lease(name))
        marker=locks.enter_context(quarantine.begin(f.ROOT,attempt_root=root))
        p.require(not root.exists() and not root.is_symlink(),'EXISTS')
        hashes=launch.source_hashes(source_reader);bound=f.validate_source(binding['source'],reader=source_reader)
        p.require(binding['profile_sha256']==bound['profile_sha256'] and binding['manifest_sha256']==bound['manifest_sha256'],'BINDING')
        # Exact real public Python binary pin, never sys.executable or PATH lookup.
        binary=Path(launch.PYTHON);info=binary.lstat();p.require(stat.S_ISREG(info.st_mode) and info.st_nlink==1,'SOURCE')
        with os.fdopen(os.open(binary,os.O_RDONLY|os.O_NOFOLLOW),'rb') as pinned:
            opened=os.fstat(pinned.fileno());raw=pinned.read(64*1024*1024+1);after=os.fstat(pinned.fileno())
        p.require((opened.st_dev,opened.st_ino)==(info.st_dev,info.st_ino) and (opened.st_size,opened.st_mtime_ns)==(after.st_size,after.st_mtime_ns) and len(raw)<=64*1024*1024 and p.digest(raw)==launch.PYTHON_SHA256,'SOURCE')
        root.mkdir(mode=0o700);p.validate_root(root);persist_attempt_link(root)
        exclusive(root/'profile.json',p.canonical(f.fixed_profile().record()))
        exclusive(root/'manifest.json',source_reader(f.SOURCE_FILES[2]))
        policy=exclusive(root/'native-network.sb',e.policy(root))
        program=exclusive(root/'present-program.json',source_reader(launch.present.PROGRAM_PATH));selected=now()
        exclusive(root/'controller.stdout');exclusive(root/'controller.stderr')
        started=now();deadline_at=(launch.instant(started)+timedelta(seconds=f.ATTEMPT_SECONDS)).isoformat()
        deadline=time.monotonic()+f.ATTEMPT_SECONDS
        with broker.Pipes() as channel,cancellation() as cancelled:
            p.require(not cancelled[0],'VALUE')
            metadata=channel.metadata();argv=launch.canonical_argv(root,broker=metadata)
            child=subprocess.Popen(argv,cwd=f.ROOT,env=launch.clean_env(),stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,stderr=subprocess.PIPE,start_new_session=True,close_fds=True,pass_fds=channel.child_fds())
            launch_ref=None;go=False;parent=None
            try:
                marker.track(child,controller=True)
                channel.parent_ready()
                parent=broker.Parent(root=root,binding=binding,hashes=hashes,controller=child,channel=channel,deadline=deadline,deadline_at=deadline_at,source_reader=source_reader,marker=marker)
                parent.cancelled=cancelled
                record=dict(version=1,binding=binding,argv=argv,broker=metadata,pass_fds=[metadata['request_fd'],metadata['response_fd']],env=launch.clean_env(),cwd=str(f.ROOT),
                    python={'path':launch.PYTHON,'sha256':launch.PYTHON_SHA256},policy=policy,source_files=hashes,
                    started_at=started,deadline_at=deadline_at,pid=child.pid,pgid=child.pid,program=program,program_selected_at=selected)
                p.require(os.getpgid(child.pid)==child.pid,'IDENTITY')
                launch.validate_launch(record,root=root,binding=binding,source_reader=source_reader)
                launch_ref=exclusive(root/'controller-launch.json',p.canonical(record))
                p.require(launch.source_hashes(source_reader)==hashes and not cancelled[0],'SOURCE')
                child.stdin.write(p.canonical({key:binding[key] for key in ('version','attempt_id','challenge')}));child.stdin.flush();go=True
            finally:
                try:child.stdin.close()
                except (OSError,BrokenPipeError):cancelled[0]=True
                if not go:cancelled[0]=True
                try:waited=collect(child,root=root,deadline=deadline,cancelled=cancelled,broker_parent=parent)
                except BaseException:marker.invalidate_cleanup();raise
                if waited['reaped'] is not True:marker.invalidate_cleanup()
                wait=dict(version=1,binding=binding,launch=launch_ref,pid=child.pid,pgid=child.pid,
                    actual_exit=waited['actual_exit'],started_at=started,completed_at=now(),
                    reaped=waited['reaped'],timed_out=waited['timed_out'],cancelled=waited['cancelled'],
                    workers=waited['workers'],all_worker_groups_absent=waited['all_worker_groups_absent'],cleanup_status='VERIFIED_ABSENT' if waited['reaped'] else 'UNKNOWN',
                    stdout=launch.ref(root,'controller.stdout',p.digest(launch.private_bytes(root/'controller.stdout',root))),
                    stderr=launch.ref(root,'controller.stderr',p.digest(launch.private_bytes(root/'controller.stderr',root))))
                wait_ref=exclusive(root/'controller-exit.json',p.canonical(wait))
            p.require(go and launch_ref is not None,'VALUE')
            reader=lambda reference:p.read_ref(reference,root=root,limit=p.MAX_BYTES)
            launch.validate_wait(wait,launch=record,launch_ref=launch_ref,reader=reader)
            p.require(launch.source_hashes(source_reader)==hashes,'SOURCE')
            # Only parent proof can assemble a final index after actual wait0.
            return assemble(root=root,binding=binding,controller_launch=launch_ref,controller_wait=wait_ref)
