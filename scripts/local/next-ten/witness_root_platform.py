"""Root-only bounded host reads. Importing this module performs no IO."""
import os
import hashlib
from pathlib import Path
import re
import selectors
import shutil
import signal
import socket
import stat
import subprocess
import time
import verify_contract as contract
import witness_launch as launch
import witness_protocol as p
import witness_profile as f
import witness_commands as commands
import witness_egress as egress
import witness_shutdown as shutdown

SOURCE_FILES=('scripts/local/next-ten/witness_root_platform.py','scripts/local/next-ten/verify_contract.py')
GIT=('/usr/bin/git','--no-optional-locks','-c','core.fsmonitor=false','-c','core.hooksPath=/dev/null')
COMMANDS={'revision':(*GIT,'rev-parse','HEAD'),
 'dirty':(*GIT,'status','--porcelain','--untracked-files=all'),
 'tracked':(*GIT,'ls-files','--cached','-z'),
 'memory':('/usr/bin/vm_stat',)}
BINARY_PINS=((f.NATIVE,f.NATIVE_SHA256),(f.WRAPPER,f.WRAPPER_SHA256),
 (launch.PYTHON,launch.PYTHON_SHA256),(commands.PSQL,commands.PSQL_SHA256),
 (egress.SANDBOX,egress.SANDBOX_SHA256),(shutdown.DOCKER,shutdown.DOCKER_SHA256))
EXECUTABLE_LIMIT=128*1024*1024


def command(kind,*,deadline):
    """No caller argv/env/stdin. Fixed read-only commands, bounded RAM output."""
    p.require(kind in COMMANDS and time.monotonic()<deadline,'LIMIT')
    end=min(deadline,time.monotonic()+10);child=None;absent=False;waited=False;unknown=False;spawn_admission=None
    data={'out':bytearray(),'err':bytearray()}
    def wait(seconds):
        nonlocal waited,unknown
        try:code=child.wait(timeout=seconds)
        except subprocess.TimeoutExpired:raise
        except BaseException:unknown=True;raise
        waited=True;return code
    def probe():
        nonlocal absent
        if absent:return
        try:os.killpg(child.pid,0)
        except ProcessLookupError:absent=True
        except PermissionError:pass
    try:
        import witness_parent_containment
        p.read_budget(end);spawn_admission=witness_parent_containment.before_spawn(deadline=end)
        child=subprocess.Popen(COMMANDS[kind],cwd=f.ROOT,env=launch.clean_env(),stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,stderr=subprocess.PIPE,start_new_session=True,close_fds=True)
        witness_parent_containment.track(child,admission=spawn_admission)
        with selectors.DefaultSelector() as selected:
            for stream,key in ((child.stdout,'out'),(child.stderr,'err')):
                os.set_blocking(stream.fileno(),False);selected.register(stream,selectors.EVENT_READ,key)
            while selected.get_map():
                p.require(time.monotonic()<end,'LIMIT')
                for item,_ in selected.select(min(.1,max(0,end-time.monotonic()))):
                    p.read_budget(end);raw=os.read(item.fd,65536)
                    if not raw:selected.unregister(item.fileobj);continue
                    p.require(len(data[item.data])+len(raw)<=p.MAX_BYTES,'LIMIT');data[item.data].extend(raw)
        p.read_budget(end);code=wait(max(.001,end-time.monotonic()));probe()
        p.require(type(code) is int and code==0 and not data['err'],'IO')
        p.require(absent,'IDENTITY')
        p.read_budget(end);return bytes(data['out'])
    except (OSError,subprocess.TimeoutExpired):raise p.ProtocolError('IO') from None
    finally:
        if child is None and spawn_admission is not None:witness_parent_containment.abandon_spawn(spawn_admission)
        if child is not None:
            try:
                reaped=witness_parent_containment.reap_state(child)
                if reaped=='UNKNOWN':unknown=True
                if not waited and (reaped!='NONE' or child.returncode is not None):
                    try:wait(0);probe()
                    except BaseException:unknown=True
                # A returned wait reaps the PID even on nonzero/stderr. A live
                # numeric group after that is unproven, never signalable.
                if not waited and not unknown:
                    for sig in (signal.SIGTERM,signal.SIGKILL):
                        if absent or waited:break
                        try:os.killpg(child.pid,sig)
                        except ProcessLookupError:absent=True
                        except PermissionError:unknown=True;break
                        try:wait(2)
                        except subprocess.TimeoutExpired:continue
                        probe()
                p.require(waited and absent and not unknown,'IDENTITY')
            finally:
                for stream in (child.stdout,child.stderr):stream.close()


def source(*,deadline):
    revision=command('revision',deadline=deadline).decode('ascii').strip()
    dirty=command('dirty',deadline=deadline)
    names=command('tracked',deadline=deadline).decode('utf-8').split('\0')
    tracked=[name for name in names if name and not set(Path(name).parts)&contract.EXCLUDE]
    result=contract.snapshot(revision,tracked=tracked,dirty=bool(dirty.strip()),deadline=deadline)
    checked=p.validate_record('Source',result);p.require(time.monotonic()<deadline,'LIMIT');return checked


def executable_digest(path,*,deadline=None):
    """Stable regular executable only. The97MB native pin is streamed, bounded."""
    p.read_budget(deadline);before=path.lstat()
    p.require(stat.S_ISREG(before.st_mode) and before.st_nlink==1 and before.st_mode&0o111
        and before.st_size<=EXECUTABLE_LIMIT,'SOURCE')
    result=hashlib.sha256();size=0
    p.read_budget(deadline)
    with os.fdopen(os.open(path,os.O_RDONLY|os.O_NOFOLLOW|(os.O_NONBLOCK if deadline is not None else 0)),'rb') as stream:
        opened=os.fstat(stream.fileno());p.require(stat.S_ISREG(opened.st_mode) and opened.st_nlink==1
            and opened.st_uid==before.st_uid and (opened.st_dev,opened.st_ino)==(before.st_dev,before.st_ino),'SOURCE')
        while True:
            p.read_budget(deadline);chunk=stream.read(min(1024*1024,EXECUTABLE_LIMIT-size+1))
            if not chunk:break
            size+=len(chunk);p.require(size<=EXECUTABLE_LIMIT,'LIMIT');result.update(chunk)
        after=os.fstat(stream.fileno())
    fields=lambda info:(info.st_dev,info.st_ino,info.st_size,info.st_mtime_ns,info.st_nlink,info.st_mode)
    p.require(fields(before)==fields(opened)==fields(after) and size==after.st_size,'IO')
    result=result.hexdigest();p.read_budget(deadline);return result


def binary_pins(*,deadline=None):
    """Only six SOURCE-fixed public executable files may be read here."""
    p.read_budget(deadline)
    for name,expected in BINARY_PINS:p.read_budget(deadline);p.require(executable_digest(Path(name),deadline=deadline)==expected,'SOURCE')
    # OriginalObserver's reviewed compatibility controller uses `docker` under
    # this exact PATH. Its lookup must select the same pinned executable.
    p.read_budget(deadline);selected=shutil.which('docker',path=f.PATH)
    p.read_budget(deadline);p.require(selected is not None and Path(selected).resolve(strict=True)==Path(shutdown.DOCKER),'SOURCE');p.read_budget(deadline)


def memory_bytes(raw):
    p.require(type(raw) is bytes and len(raw)<=65536,'LIMIT')
    try:text=raw.decode('ascii')
    except UnicodeError:raise p.ProtocolError('VALUE') from None
    page=re.search(r'page size of ([1-9][0-9]*) bytes',text);p.require(page is not None,'SHAPE')
    sizes=[]
    for key in ('Pages free','Pages inactive'):
        values=re.findall(re.escape(key)+r':\s+([0-9]+)\.',text)
        p.require(len(values)==1,'SHAPE');sizes.append(int(values[0]))
    # Free already includes speculative pages on this host. Never add them or
    # purgeable pages again. Inactive pages are the separately reclaimable set.
    result=int(page[1])*sum(sizes);f.validate_headroom(result);return result


def ports(*,deadline=None):
    p.read_budget(deadline);result={}
    for port in f.RESERVED_PORTS:
        p.read_budget(deadline)
        try:
            with socket.socket(socket.AF_INET,socket.SOCK_STREAM) as probe:probe.bind((f.HOST_IP,port))
            result[str(port)]=False
        except OSError:result[str(port)]=True
    f.validate_ports(result);p.read_budget(deadline);return result


def cache(*,root,started_ns):
    p.validate_root(root/'home');p.require(not list((root/'home').iterdir()),'PROFILE')
    path=f.WORKDIR/f.UPDATE_CACHE;before=path.lstat()
    p.require(stat.S_ISREG(before.st_mode) and not path.is_symlink() and before.st_uid==os.getuid(),'PROFILE')
    with os.fdopen(os.open(path,os.O_RDONLY|os.O_NOFOLLOW),'rb') as stream:
        opened=os.fstat(stream.fileno());raw=stream.read(2);after=os.fstat(stream.fileno())
    fields=lambda info:(info.st_dev,info.st_ino,info.st_size,info.st_mtime_ns,info.st_nlink,info.st_mode)
    p.require(fields(before)==fields(opened)==fields(after),'IO')
    f.validate_update_cache(raw,mode=stat.S_IMODE(after.st_mode),nlink=after.st_nlink,
        mtime_ns=after.st_mtime_ns,attempt_started_ns=started_ns,now_ns=time.time_ns())
