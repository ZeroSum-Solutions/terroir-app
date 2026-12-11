"""Bounded child groups; all subprocesses belong to the current command only."""
import os
import signal
import subprocess
import weakref

SIGNALS = (signal.SIGTERM, signal.SIGINT, signal.SIGHUP)


class BoundedTimeout(RuntimeError):
    """The owned command deadline expired; cleanup facts remain attached."""


_ended = weakref.WeakKeyDictionary()
_postflight_transport = None
_node_source_transport = None


def _transport():
    """Load only the fixed import-inert postflight transport helper."""
    global _postflight_transport
    if _postflight_transport is None:
        import importlib.util
        from pathlib import Path
        path = Path(__file__).with_name('verify_runtime_deadline.py')
        spec = importlib.util.spec_from_file_location('next_ten_postflight_transport', path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        _postflight_transport = module
    return _postflight_transport


def _native_reap_state(child):
    import sys
    owner=sys.modules.get('witness_parent_containment')
    read=None if owner is None else getattr(owner,'reap_state',None)
    value='NONE' if read is None else read(child)
    if value not in ('NONE','UNKNOWN','RETURNED'):raise RuntimeError('Unknown tracker reap state')
    return value


def _communicate(child, **kwargs):
    state=_ended.setdefault(child,dict(ended=False,unknown=False,wait_unknown=False))
    if state['wait_unknown'] or state['unknown']:raise RuntimeError('Owned child reap became unknown')
    state['wait_unknown']=True
    try:result=child.communicate(**kwargs)
    except subprocess.TimeoutExpired:
        state['wait_unknown']=False;raise
    except BaseException:
        state.update(ended=True,unknown=True);raise
    state.update(ended=True,wait_unknown=False)
    return result


def reap(child):
    """Every returned child code permanently ends numeric signal authority."""
    import time
    state = _ended.setdefault(child, dict(ended=False, unknown=False,wait_unknown=False))
    def present():
        if state['wait_unknown']:
            state.update(ended=True,unknown=True)
            raise RuntimeError('Owned child reap became unknown')
        if state['unknown']:raise RuntimeError('Owned group identity became unknown')
        tracked=_native_reap_state(child)
        if tracked=='UNKNOWN':
            state.update(ended=True,unknown=True,wait_unknown=True)
            raise RuntimeError('Owned child reap became unknown')
        if tracked=='RETURNED':state['ended']=True
        state['wait_unknown']=True # A signal may interrupt after waitpid reaps.
        try:code=child.poll()
        except BaseException:
            state.update(ended=True,unknown=True);raise
        state['wait_unknown']=False
        if code is not None:state['ended']=True
        try:os.killpg(child.pid, 0)
        except ProcessLookupError:
            state['ended'] = True
            return False
        except OSError:
            state.update(ended=True, unknown=True)
            raise
        if state['ended']:
            state['unknown'] = True
            raise RuntimeError('Owned group identity became unknown')
        return True
    for sig, timeout in ((signal.SIGTERM, 5), (signal.SIGKILL, 5)):
        if not present():
            _communicate(child,timeout=1);state['ended']=True
            if present():raise RuntimeError('Owned group identity became unknown')
            return
        try:os.killpg(child.pid, sig)
        except ProcessLookupError:state['ended'] = True
        except OSError:
            state.update(ended=True, unknown=True)
            raise
        try:_communicate(child,timeout=timeout);state['ended']=True
        except subprocess.TimeoutExpired:continue
        if not present():return
    for _ in range(50):
        if not present():return
        time.sleep(.1)
    raise RuntimeError('Owned command descendants remain')


def bounded(args, *, cwd, env, timeout, input=None, deadline=None):
    return _bounded(args, cwd=cwd, env=env, timeout=timeout, input=input, deadline=deadline)


def node_source_tests(*,cwd,env,timeout=180):
    """Binary capture only for the fixed five Node Source suites."""
    from pathlib import Path
    import importlib.util
    global _node_source_transport
    if _node_source_transport is None:
        path=Path(__file__).with_name('verify_node_tests.py')
        spec=importlib.util.spec_from_file_location('next_ten_node_source_transport',path)
        module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
        _node_source_transport=module
    if os.fspath(cwd)!=str(Path(__file__).resolve().parents[3]) or timeout!=180:
        raise ValueError('foreign fixed Node Source dispatch')
    return _bounded(_node_source_transport.command(),cwd=cwd,env=env,timeout=timeout,_node_source=True)


def postflight_verify(prepared, *, cwd, env, deadline):
    """The sole inherited-FD route executes only the fixed verify CLI."""
    import hashlib
    from pathlib import Path
    transport = _transport()
    transport.budget(deadline)
    transport.require(type(prepared) is transport.PreparedPipe and prepared._open,
                      'invalid prepared postflight pipe')
    transport.require(os.fspath(cwd) == str(Path(__file__).resolve().parents[3]),
                      'foreign postflight working directory')
    transport.require(transport.ENV_KEY not in env, 'preexisting postflight environment key')
    value = transport.parse(prepared.frame)
    transport.require(hashlib.sha256(prepared.frame).hexdigest() == prepared.sha256
                      and value == prepared.value, 'changed prepared postflight frame')
    transport.require(value['deadline'] == deadline and value['parent_pid'] == os.getpid(),
                      'changed prepared postflight bound')
    import time
    transport.require(deadline <= time.monotonic() + transport.SECONDS,
                      'excessive prepared postflight bound')
    transport.budget(deadline)
    info = transport._descriptor()
    transport.require(value['pipe'] == {'dev': info.st_dev, 'ino': info.st_ino},
                      'changed prepared postflight descriptor')
    child_env = dict(env)
    child_env[transport.ENV_KEY] = transport.ENV_VALUE
    return _bounded(['python3', '-B', 'scripts/local/next-ten-run.py', 'verify'],
                    cwd=cwd, env=child_env, timeout=transport.SECONDS,
                    deadline=deadline, _postflight=prepared)


def _bounded(args, *, cwd, env, timeout, input=None, deadline=None, _postflight=None, _node_source=False):
    import time,math
    if _postflight is not None:
        _transport().require(args == ['python3', '-B', 'scripts/local/next-ten-run.py', 'verify']
                             and input is None and timeout == 180,
                             'invalid fixed postflight dispatch')
    if deadline is not None and (type(deadline) is not float or not math.isfinite(deadline) or time.monotonic()>=deadline):
        raise BoundedTimeout('Absolute command deadline expired before spawn')
    absolute=deadline
    end=None if absolute is None else min(absolute,time.monotonic()+timeout)
    child, received = None, []
    containment, spawn_admission = None, None
    observation = None if _postflight is None else {
        'parent_pid': os.getpid(), 'frame_sha256': _postflight.sha256,
        'nonce': _postflight.value['nonce'], 'pipe': dict(_postflight.observation),
        'pass_fds': [198], 'close_fds': True, 'stdin': 'DEVNULL',
        'deadline': absolute, 'actual_wait_returned': False}
    previous = {sig: signal.getsignal(sig) for sig in SIGNALS}
    def interrupted(sig, _frame):
        received.append(sig)
    try:
        for sig in SIGNALS:
            signal.signal(sig, interrupted)
        if end is not None and time.monotonic()>=end:raise BoundedTimeout('Absolute command deadline expired before spawn')
        inherited = {} if _postflight is None else {'pass_fds': (198,), 'close_fds': True}
        import sys
        containment=sys.modules.get('witness_parent_containment')
        if containment is not None:spawn_admission=containment.before_spawn(deadline=end)
        child = subprocess.Popen(args, cwd=cwd, env=env, text=not _node_source,
                                 stdin=subprocess.PIPE if input is not None else subprocess.DEVNULL,
                                 stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                 start_new_session=True, **inherited)
        if observation is not None:observation['child_pid'] = child.pid
        # Only a genuine active Source preparation can retain this actual
        # handle. Ordinary/legacy callers have no active preparation owner.
        if containment is not None:containment.track(child,admission=spawn_admission)
        if _postflight is not None:_postflight.close()
        if received:
            raise KeyboardInterrupt('Owned command interrupted during spawn')
        # Poll bounded communicate intervals so handled signals do not wait for the
        # entire CLI timeout. Input is delivered only on the first invocation.
        import time
        deadline = time.monotonic() + timeout if absolute is None else end
        first = True
        while True:
            if received:
                raise KeyboardInterrupt('Owned command interrupted')
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise subprocess.TimeoutExpired(args[0], timeout)
            try:
                out, err = _communicate(child,input=input if first else None,timeout=min(.2,remaining))
                if observation is not None:
                    observation.update(actual_wait_returned=True, actual_exit=child.returncode)
                if received:
                    raise KeyboardInterrupt('Owned command interrupted')
                reap(child)
                if observation is not None:observation['group_absence_observed'] = True
                if received:
                    raise KeyboardInterrupt('Owned command interrupted during cleanup')
                if absolute is not None and time.monotonic()>=absolute:
                    raise BoundedTimeout('Absolute command deadline expired before return')
                if observation is not None:
                    observation.update(actual_wait_returned=True, actual_exit=child.returncode,
                                       group_absence_observed=True)
                    return child.returncode, out, err, observation
                return child.returncode, out, err
            except subprocess.TimeoutExpired:
                first = False
    except BaseException as error:
        timed_out = isinstance(error, subprocess.TimeoutExpired)
        failures = [{'stage': 'command', 'exception_class': type(error).__name__}]
        try:
            if child is None and spawn_admission is not None:
                containment.abandon_spawn(spawn_admission)
            if child is not None:
                reap(child)
                if observation is not None:observation['group_absence_observed'] = True
        except BaseException as cleanup_error:
            failures.append({'stage': 'command_cleanup', 'exception_class': type(cleanup_error).__name__})
            # Preserve both independent facts even when cleanup itself fails.
            timed_out = timed_out or isinstance(cleanup_error, (subprocess.TimeoutExpired, BoundedTimeout))
            if isinstance(cleanup_error, KeyboardInterrupt):
                received.append(signal.SIGINT)
        finally:
            # Ambiguous reaping may leave CPython's later ECHILD-derived0.
            # Preserve already returned facts, never promote that cached0.
            if observation is not None and child is not None and type(child.returncode) is int:
                uncertain=_ended.get(child,{}).get('wait_unknown',False) or _native_reap_state(child)=='UNKNOWN'
                if uncertain and not observation['actual_wait_returned']:observation['wait_unknown']=True
                else:observation.update(actual_wait_returned=True,actual_exit=child.returncode)
        failure = BoundedTimeout('Bounded command timed out; inspect cleanup facts') if timed_out else error
        failure.timed_out = timed_out
        failure.cancelled = bool(received) or isinstance(error, KeyboardInterrupt)
        failure.failure_events = failures
        if observation is not None:failure.postflight_observation = observation
        if failure is error:
            raise
        raise failure from None
    finally:
        for sig, handler in previous.items():
            signal.signal(sig, handler)
        if _postflight is not None:
            import sys
            primary = sys.exception()
            try:_postflight.close()
            except BaseException as close_error:
                failure = close_error if primary is None else BaseExceptionGroup(
                    'postflight command and pipe-close failure', [primary, close_error])
                failure.postflight_observation = observation
                failure.failure_events = [*getattr(primary, 'failure_events', []),
                    {'stage':'postflight_pipe_close','exception_class':type(close_error).__name__}]
                raise failure from None
