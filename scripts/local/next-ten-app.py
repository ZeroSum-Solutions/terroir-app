#!/usr/bin/env python3
"""Finite owned preview. LIVE admits product leases; stale custody denies them.

Custody detects supervisor loss for new profile leases. It does not kill an orphan
or gate existing browser HTTP. Root must stop actions and reconcile any unknown.
"""
from contextlib import ExitStack
import errno
import fcntl
import importlib.util
import json
import os
from pathlib import Path
import resource
import secrets
import signal
import socket
import stat
import subprocess
import sys
import time
import urllib.request

HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE/'next-ten'))
import preview_admission as admission
import provisional_capture as cap
p,r=admission.p,admission.r
PREVIEW_SIGNALS=(signal.SIGTERM,signal.SIGINT,signal.SIGHUP)
ARGV=['corepack','pnpm@10.34.1','exec','next','dev','--hostname','127.0.0.1','--port','3130']
LIMIT=16*1024*1024


def enable_synthetic_jev(env):
    helper=os.environ.get('TERROIR_SECRET_HELPER','')  # credential helper executable, set by the owner
    if not os.path.isabs(helper):raise ValueError('TERROIR_SECRET_HELPER must name the credential helper by absolute path')
    token=r.command([helper,'get','typesafe_api_key','--field','value'],timeout=20).strip()
    if not token or len(token)>8192 or any(c.isspace() for c in token):
        raise ValueError('TypeSafe credential lookup refused; value withheld')
    env['TYPESAFE_API_KEY']=token


def preview_arguments(argv):
    if len(argv) not in (1,2,3) or len(argv)==3 and argv[2]!='--jev-synthetic':
        raise ValueError('Use [duration] [--jev-synthetic] only')
    return int(argv[1]) if len(argv)>1 else 600,len(argv)==3


def environment(jev_synthetic=False):
    status=json.loads(p.private(p.WORK/'status.json'))
    if status.get('API_URL')!=p.API or status.get('DB_URL')!=p.DB:raise ValueError('Preview target drift')
    key=status.get('PUBLISHABLE_KEY') or status.get('ANON_KEY')
    if not isinstance(key,str) or not key or not isinstance(status.get('SERVICE_ROLE_KEY'),str) or not status['SERVICE_ROLE_KEY']:
        raise ValueError('Incomplete local credentials')
    env={key:os.environ[key] for key in ('PATH','HOME','LANG','TMPDIR','NEXT_TELEMETRY_DISABLED','DO_NOT_TRACK') if key in os.environ}
    env.update(NEXT_PUBLIC_SUPABASE_URL=p.API,NEXT_PUBLIC_SUPABASE_AUTH_COOKIE_NAME='sb-'+p.PROJECT+'-auth-token',
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=key,SUPABASE_SERVICE_ROLE_KEY=status['SERVICE_ROLE_KEY'],
        NEXT_PUBLIC_APP_URL=p.APP,ACTIVE_RESTAURANT_COOKIE_SECRET=secrets.token_hex(32),
        # The specs open the made-up sales file tools, which only the keyless demo shows.
        TERROIR_AGENT_MODEL='guided-demo')
    if jev_synthetic:enable_synthetic_jev(env)
    return env


def marker(attempt,status):
    path=p.ROOT/'.tmp'/cap.MARKER
    raw=cap.canonical({'version':1,'status':status,'attempt':attempt.name,'challenge':attempt.name[2:]})
    cap.write_new(path,raw);cap.sync_directory(path.parent);info=path.lstat()
    return path,(info.st_dev,info.st_ino),raw


def listener(child):
    raw=r.command(['/usr/sbin/lsof','-nP','-iTCP:3130','-sTCP:LISTEN','-Fpn'],timeout=3)
    pid=None;found=[]
    for line in raw.splitlines():
        if line.startswith('p') and line[1:].isdigit():pid=int(line[1:])
        elif line.startswith('f') and line[1:] and line[1:].isascii() and line[1:].isdigit():pass
        elif line=='n127.0.0.1:3130' and pid and os.getpgid(pid)==child.pid:found.append(pid)
        else:raise ValueError('Foreign or nonloopback preview listener')
    if not found:raise ValueError('No owned preview listener')
    return sorted(set(found))


def port_free():
    with socket.socket() as sock:
        sock.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1)
        sock.bind(('127.0.0.1',3130))


def live_guard(guard):
    guard(deadline=time.monotonic()+60.)


def ready(child):
    listeners=listener(child)
    opener=urllib.request.build_opener(urllib.request.ProxyHandler({}),urllib.request.HTTPHandler(),NoRedirect())
    request=urllib.request.Request(p.APP+'/login',headers={'Accept':'text/html'},method='GET')
    with opener.open(request,timeout=2) as response:
        if response.status!=200 or response.geturl()!=p.APP+'/login':raise ValueError('Login readiness refused')
        response.read(1)
    if listener(child)!=listeners:raise ValueError('Listener changed during readiness')
    return {'listener_pids':listeners,'address':'127.0.0.1:3130','GET_login_status':200}


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*_args,**_kwargs):return None


def close_owned_group(child):
    """Leader stays unreaped until both signals finish; one bounded final wait."""
    if child.returncode is not None:raise cap.UnsafeCleanup('PREVIEW_ALREADY_REAPED_NO_SIGNAL_AUTHORITY')
    observations=[]
    for sig in (signal.SIGTERM,signal.SIGKILL):
        try:os.killpg(child.pid,sig)
        except ProcessLookupError:pass
        except PermissionError as error:
            if sig!=signal.SIGKILL or error.errno!=errno.EPERM:raise
            observations.append({'signal':int(sig),'result':'PermissionError','errno':error.errno})
        if sig==signal.SIGTERM:time.sleep(1)
    try:child.wait(timeout=5)
    except BaseException:raise cap.UnsafeCleanup('PREVIEW_WAIT_UNKNOWN') from None
    for index in range(10):
        if cap.group_absent(child):break
        if index<9:time.sleep(.1)
    else:raise cap.UnsafeCleanup('PREVIEW_GROUP_UNKNOWN')
    return {'actual_wait_exit':child.returncode,'group_absent':True,'numeric_signal_authority_ended':True,
            'signal_observations':observations}


def stop_preview(child,*,revoke,mark):
    revoke()  # Failure here cannot issue a stop signal while LIVE remains admitted.
    cleanup=None
    try:mark()
    finally:
        if child is not None:cleanup=close_owned_group(child)
    return cleanup


def run_owned_preview(command,*,cwd,env,duration,report,before_stop,attempt):
    child=None;received=[];failure=None;cleanup=None
    handlers={sig:signal.getsignal(sig) for sig in PREVIEW_SIGNALS}
    for sig in PREVIEW_SIGNALS:signal.signal(sig,lambda number,_frame:received.append(number))
    handles=[]
    try:
        for name in ('app.stdout.private','app.stderr.private'):
            handles.append(os.fdopen(os.open(attempt/name,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600),'wb',buffering=0))
        def limits():resource.setrlimit(resource.RLIMIT_FSIZE,(LIMIT,LIMIT))
        child=subprocess.Popen(command,cwd=cwd,env=env,stdin=subprocess.DEVNULL,stdout=handles[0],stderr=handles[1],
            start_new_session=True,close_fds=True,preexec_fn=limits)
        if os.getpgid(child.pid)!=child.pid:raise cap.UnsafeCleanup('PREVIEW_GROUP_IDENTITY')
        started=time.monotonic();deadline=started+duration;live=False
        cap.write_new(attempt/'creation.json',cap.canonical({'version':1,'status':'OWNED_CHILD_CREATED',
            'child_pid':child.pid,'child_pgid':child.pid,'argv':command,'env_keys':sorted(env),
            'duration_seconds':duration,'started_ns':time.time_ns(),'started_monotonic':started}))
        while not received and time.monotonic()<deadline:
            if any(os.fstat(h.fileno()).st_size>LIMIT for h in handles):raise ValueError('Preview output limit')
            if not live:
                try:observation=ready(child)
                except Exception:
                    if time.monotonic()-started>=min(60,duration):raise
                else:report(child,observation,started,deadline);live=True
            elif not listener(child):raise ValueError('Owned listener lost')
            time.sleep(.2)
        if not live:failure='NEVER_BECAME_LIVE'
    except BaseException as error:failure=error
    finally:
        try:cleanup=before_stop(child)
        except BaseException as error:failure=error
        close_unknown=False
        for handle in handles:
            try:handle.close()
            except BaseException:close_unknown=True
        for sig,handler in handlers.items():signal.signal(sig,handler)
        if close_unknown:raise cap.UnsafeCleanup('PREVIEW_STDIO_CLOSE_UNKNOWN')
    if isinstance(failure,BaseException):raise failure
    return {'cleanup':cleanup,'failure':failure,'received_signals':received}


def main(duration,jev_synthetic=False):
    if not 30<=duration<=1800:raise ValueError('Preview duration must be 30..1800 seconds')
    p.validate();deadline=time.monotonic()+180.
    with ExitStack() as scope:
        controller=ExitStack();scope.callback(controller.close)
        controller.enter_context(p.lease('controller',deadline=deadline))
        scope.enter_context(p.lease('preview',deadline=deadline))
        port_free()
        attempt=p.ROOT/'.tmp'/('w-'+secrets.token_hex(8));attempt.mkdir(mode=0o700)
        (attempt/'home').mkdir(mode=0o700);cap.sync_directory(attempt.parent)
        pending=marker(attempt,'PENDING_OPERATIONAL_PREVIEW_START')
        packet,guard,spec,target=admission.prepare(attempt,deadline=deadline)
        custody=p.ROOT/'.tmp/next-ten-preview-custody.json'
        fd=os.open(custody,os.O_RDWR|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
        os.set_inheritable(fd,False);fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
        inode=os.fstat(fd);cap.sync_directory(custody.parent)
        try:
            def mark_stop():
                nonlocal pending
                if pending is None:pending=marker(attempt,'PENDING_OPERATIONAL_PREVIEW_STOP')
            def before_stop(child):
                return stop_preview(child,revoke=lambda:fcntl.flock(fd,fcntl.LOCK_UN),mark=mark_stop)
            def live(child,observed,started,end):
                nonlocal pending
                live_guard(guard);now=time.time_ns()
                value={'version':1,'status':'LIVE','project':p.PROJECT,'app':p.APP,'attempt':attempt.name,
                    'admission_sha256':cap.digest(p.private(attempt/'admission.json')),
                    'started_ns':now,'expires_ns':now+int((end-started)*1000000000),
                    'started_monotonic':started,'expires_monotonic':end,
                    'child_pid':child.pid,'child_pgid':child.pid,'argv':ARGV,'env_keys':sorted(env),
                    'provider':'jev_synthetic' if jev_synthetic else 'disabled',**observed,'T0':'NOT_PROVEN'}
                raw=cap.canonical(value);cap.write_new(attempt/'launch.json',raw)
                keys=('version','status','project','app','attempt','admission_sha256','started_ns','expires_ns','started_monotonic','expires_monotonic')
                body=cap.canonical({**{k:value[k] for k in keys},'launch_sha256':cap.digest(raw)})
                view=memoryview(body)
                while view:
                    n=os.write(fd,view)
                    if n<=0:raise cap.UnsafeCleanup('CUSTODY_SHORT_WRITE')
                    view=view[n:]
                os.fsync(fd);cap.sync_directory(attempt)
                cap.remove_own_marker(pending);pending=None;controller.close()
                print(json.dumps({'status':'LIVE_PENDING_REVIEW','attempt':attempt.name,'app':p.APP,'T0':'NOT_PROVEN'}),flush=True)
            env=environment(jev_synthetic);guard()
            result=run_owned_preview(ARGV,cwd=p.ROOT,env=env,duration=duration,report=live,before_stop=before_stop,attempt=attempt)
            terminal_deadline=time.monotonic()+60.
            guard(deadline=terminal_deadline)
            port_free()
            auth=admission.terminal_auth(attempt,spec=spec,target=target,deadline=terminal_deadline)
            result.update(status='TERMINAL_PENDING_REVIEW',T0='NOT_PROVEN',postflight_equal=True,auth_observation=auth,
                          original_journal_sha256=admission.apply.ORIGINAL_SHA,ended_ns=time.time_ns())
            cap.write_new(attempt/'terminal.json',cap.canonical(result));cap.sync_directory(attempt)
            current=custody.lstat()
            if ((current.st_dev,current.st_ino)!=(inode.st_dev,inode.st_ino) or not stat.S_ISREG(current.st_mode)
                or current.st_nlink!=1 or current.st_uid!=os.getuid() or stat.S_IMODE(current.st_mode)!=0o600):
                raise cap.UnsafeCleanup('CUSTODY_CHANGED')
            cap.sync_directory(custody.parent);custody.unlink()
            closing=fd;fd=None
            try:os.close(closing)
            except BaseException:raise cap.UnsafeCleanup('CUSTODY_CLOSE_UNKNOWN') from None
            cap.remove_own_marker(pending);pending=None
            print(json.dumps({'status':result['status'],'attempt':attempt.name,'T0':'NOT_PROVEN'}),flush=True)
            if result['failure'] is not None:raise ValueError('Preview never became LIVE')
        finally:
            if fd is not None:
                closing=fd;fd=None
                try:os.close(closing)
                except BaseException:raise cap.UnsafeCleanup('CUSTODY_CLOSE_UNKNOWN') from None


if __name__=='__main__':
    try:main(*preview_arguments(sys.argv))
    except BaseException as error:
        print(json.dumps({'status':'INCOMPLETE_RECONCILIATION_REQUIRED','category':type(error).__name__,'automatic_retry':False}),flush=True)
        sys.exit(1)
