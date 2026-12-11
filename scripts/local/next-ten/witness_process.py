"""Fixed witness worker/client execution. Importing performs no runtime IO."""
from dataclasses import dataclass, field
from datetime import datetime, timezone
import json
import math
import os
from pathlib import Path
import selectors
import signal
import stat
import subprocess
import sys
import time
if __name__ == '__main__': sys.path.insert(0, str(Path(__file__).parent))
import witness_protocol as p
import witness_profile as f
import witness_egress as e
import witness_commands as c

SOURCE_FILES = ('scripts/local/next-ten/witness_process.py',)
MODES = ('native', 'mutation', 'catalog', 'identity', 'installed_catalog', 'installed_identity', 'installed_preservation', 'history')
COMMAND_IDS = dict(zip(MODES, ('native-bootstrap', 'witness-migration', 'witness-catalog', 'witness-identity', 'installed-catalog', 'installed-identity', 'installed-preservation', 'witness-history')))
SIGNALS = (signal.SIGINT, signal.SIGTERM, signal.SIGHUP)
STREAM_LIMIT = p.MAX_BYTES


@dataclass(frozen=True, repr=False)
class Plan:
    argv: tuple
    env: dict = field(repr=False)
    stdin: object = field(repr=False)
    seconds: int
    cwd: Path
    binary: str
    binary_sha256: str


def now(): return datetime.now(timezone.utc).isoformat()


def request(*, binding, root, mode, phase_id, source_hashes, target=None, preservation=None):
    value = dict(version=1, binding=binding, root=str(root), mode=mode, phase_id=phase_id,
                 source_hashes=source_hashes, target=target, preservation=preservation)
    return validate_request(value)


def validate_request(value):
    p.exact(value, ('version', 'binding', 'root', 'mode', 'phase_id', 'source_hashes', 'target', 'preservation'))
    p.require(type(value['version']) is int and value['version'] == 1, 'VALUE')
    p.validate_record('Binding', value['binding']); e.attempt_root(Path(value['root']))
    p.enum(value['mode'], MODES); p.enum(value['phase_id'], p.PHASE_IDS)
    p.require(type(value['source_hashes']) is dict and 1 <= len(value['source_hashes']) <= 1000, 'SOURCE')
    for name, sha in value['source_hashes'].items(): p._source_path(name); p.hex_value(sha)
    mode, phase = value['mode'], value['phase_id']
    if mode == 'native': p.require(phase == 'FOUNDATION123' and value['target'] is None, 'SOURCE')
    elif mode.endswith('identity'):
        p.require(phase == ('INSTALLED_IDENTITY' if mode.startswith('installed') else 'BOOTSTRAP_IDENTITY') and value['target'] is None, 'SOURCE')
    else:
        c.Target(value['target'])
        if mode == 'mutation': p.require(phase in c.MUTATIONS, 'SOURCE')
        elif mode == 'history': p.require(phase in ('FOUNDATION_HISTORY', 'FINAL_HISTORY'), 'SOURCE')
        elif mode.startswith('installed'): p.require(phase in ('I0', 'I1'), 'SOURCE')
    if mode != 'installed_preservation': p.require(value['preservation'] is None, 'SHAPE')
    p.require(len(p.canonical(value)) <= 512 * 1024, 'LIMIT')
    return value


def source_reader(name):
    """Registered source only. Never traverses hidden/runtime/private paths."""
    p._source_path(name)
    p.require(name.split('/')[0] in ('scripts', 'src', 'supabase') and not any(part.startswith('.') for part in name.split('/')), 'PATH')
    from witness_docker_native import SOURCE_FILES as native_sources
    import witness_original as original
    allowed = set((*SOURCE_FILES, *p.SOURCE_FILES, *f.SOURCE_FILES, *e.SOURCE_FILES,
                   *c.SOURCE_FILES, *native_sources, *original.SOURCE_FILES,
                   *f.FOUNDATION_PATHS, *c.UP_PATHS, *c.DOWN_PATHS, c.CATALOG))
    p.require(name in allowed, 'SOURCE')
    path = f.ROOT / name; parent = path.parent
    while parent != f.ROOT:
        p.require(parent.is_dir() and not parent.is_symlink(), 'PATH'); parent = parent.parent
    before = path.lstat(); p.require(stat.S_ISREG(before.st_mode) and before.st_nlink == 1, 'PATH')
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW), 'rb') as stream:
        opened = os.fstat(stream.fileno())
        p.require((before.st_ino, before.st_dev) == (opened.st_ino, opened.st_dev), 'PATH')
        raw = stream.read(p.MAX_BYTES + 1); after = os.fstat(stream.fileno())
    p.require(len(raw) <= p.MAX_BYTES and (opened.st_size, opened.st_mtime_ns, opened.st_nlink) == (after.st_size, after.st_mtime_ns, after.st_nlink), 'IO')
    return raw


def compile_request(value, *, reader=source_reader):
    value = validate_request(value); root = Path(value['root']); hashes = value['source_hashes']
    def checked(name):
        p.require(name in hashes, 'SOURCE'); raw = reader(name)
        p.require(p.digest(raw) == hashes[name], 'SOURCE'); return raw
    for name in (*SOURCE_FILES, *p.SOURCE_FILES, *f.SOURCE_FILES, *e.SOURCE_FILES, *c.SOURCE_FILES): checked(name)
    bound = f.validate_source(value['binding']['source'], reader=checked)
    p.require(value['binding']['profile_sha256'] == bound['profile_sha256'] and value['binding']['manifest_sha256'] == f.MANIFEST_SHA256, 'BINDING')
    mode = value['mode']; installed = mode.startswith('installed')
    if mode == 'native':
        policy=e.policy(root)
        e.validate_policy(p.read_ref({'path':str(root/'native-network.sb'),'sha256':p.digest(policy)},root=root,limit=p.MAX_BYTES),root=root)
        return Plan(e.native_argv(root), f.clean_env(attempt_root=root, gateway=root / 'gateway.sock', home_entries=()), None,
                    f.BOOTSTRAP_SECONDS, f.WORKDIR, f.NATIVE, f.NATIVE_SHA256)
    env = (c.installed_psql_env if installed else c.psql_env)(root=root, challenge=value['binding']['challenge'])
    if mode.endswith('identity'): data = c.IDENTITY_SQL
    elif mode == 'mutation': data = c.mutation_input(value['phase_id'], target=c.Target(value['target']), reader=checked, source_hashes=hashes)
    elif mode == 'history': data = c.history_input(target=c.Target(value['target']))
    elif mode == 'installed_preservation':
        import witness_original as original
        for name in original.SOURCE_FILES: checked(name)
        data = original.preservation_input(value['preservation'], target=c.Target(value['target']))
    else: data = c.catalog_input(target=c.Target(value['target']), reader=checked, query_sha256=hashes[c.CATALOG])
    argv = c.installed_psql_argv() if installed else c.psql_argv(read_only=mode != 'mutation')
    return Plan(argv, env, data, f.PHASE_SECONDS if mode == 'mutation' else f.READBACK_SECONDS,
                f.ROOT, c.PSQL, c.PSQL_SHA256)


def request_v2(**fields):
    from witness_process_v2 import request
    return request(**fields)


def validate_request_v2(value,*,expected_epoch):
    from witness_process_v2 import validate_request
    return validate_request(value,expected_epoch=expected_epoch)


def compile_request_v2(value,*,expected_epoch,reader):
    from witness_process_v2 import compile_request
    return compile_request(value,expected_epoch=expected_epoch,reader=reader)


def _binary(plan):
    pins = [(plan.binary, plan.binary_sha256)]
    if plan.argv[0] == e.SANDBOX: pins.append((e.SANDBOX, e.SANDBOX_SHA256))
    for name, expected in pins:
        path = Path(name); before = path.lstat(); p.require(stat.S_ISREG(before.st_mode) and before.st_nlink == 1, 'PROFILE')
        with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW), 'rb') as stream: raw = stream.read(512 * 1024 * 1024)
        p.require(p.digest(raw) == expected, 'PROFILE')


def _frame(fd, value):
    raw = p.canonical(value); p.require(len(raw) <= 4096, 'LIMIT')
    while raw:
        size = os.write(fd, raw); p.require(size > 0, 'IO'); raw = raw[size:]


def worker(value, control_fd, *, attempt_deadline, popen=subprocess.Popen, clock=time.monotonic):
    return _worker(value,control_fd,attempt_deadline=attempt_deadline,popen=popen,clock=clock,compile_plan=compile_request)


def worker_v2(value,control_fd,*,expected_epoch,attempt_deadline,popen=subprocess.Popen,clock=time.monotonic):
    p.enum(expected_epoch,('prefixture','ready'))
    from witness_process_v2 import current_source_reader
    def compile_plan(request):
        plan=compile_request_v2(request,expected_epoch=expected_epoch,reader=current_source_reader)
        if request['mode']=='native':
            root=Path(request['root']);policy=e.policy(root)
            e.validate_policy(p.read_ref({'path':str(root/'native-network.sb'),'sha256':p.digest(policy)},
                root=root,limit=p.MAX_BYTES),root=root)
        return plan
    return _worker(value,control_fd,attempt_deadline=attempt_deadline,popen=popen,clock=clock,compile_plan=compile_plan)


def _worker(value,control_fd,*,attempt_deadline,popen,clock,compile_plan):
    """No generic argv/SQL/env input: compile the trusted fixed builders again."""
    p.integer(control_fd, 3, 1048576); p.require(stat.S_ISFIFO(os.fstat(control_fd).st_mode), 'IDENTITY')
    p.require(type(attempt_deadline) in (int,float) and math.isfinite(attempt_deadline) and clock()<attempt_deadline,'LIMIT')
    plan = compile_plan(value); _binary(plan); child = None
    deadline=min(attempt_deadline,clock()+plan.seconds)
    try:
        p.require(clock()<deadline,'LIMIT')
        child = popen(plan.argv, cwd=plan.cwd, env=plan.env, stdin=subprocess.PIPE if plan.stdin is not None else subprocess.DEVNULL,
                      stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=False, bufsize=0)
        p.require(os.getpgid(child.pid) == os.getpgrp(), 'IDENTITY')
        _frame(control_fd, {'event': 'started', 'pid': child.pid, 'pgid': os.getpgrp()})
        with selectors.DefaultSelector() as selected:
            for stream, out in ((child.stdout, 1), (child.stderr, 2)):
                os.set_blocking(stream.fileno(), False); selected.register(stream, selectors.EVENT_READ, out)
            remaining = plan.stdin
            if remaining is not None:
                os.set_blocking(child.stdin.fileno(), False); selected.register(child.stdin, selectors.EVENT_WRITE, 0)
            sizes = {1: 0, 2: 0}
            while selected.get_map():
                p.require(clock() < deadline, 'LIMIT')
                for key, _events in selected.select(min(.1, max(0, deadline - clock()))):
                    if key.data == 0:
                        try: size = os.write(key.fd, remaining[:65536]); remaining = remaining[size:]
                        except BrokenPipeError: remaining = b''
                        if not remaining: selected.unregister(key.fileobj); key.fileobj.close()
                    else:
                        chunk = os.read(key.fd, 65536)
                        if not chunk: selected.unregister(key.fileobj); key.fileobj.close(); continue
                        sizes[key.data] += len(chunk); p.require(sizes[key.data] <= STREAM_LIMIT, 'LIMIT')
                        while chunk:
                            size = os.write(key.data, chunk); p.require(size > 0, 'IO'); chunk = chunk[size:]
            code = child.wait(timeout=max(.01, deadline - clock()))
        _frame(control_fd, {'event': 'finished', 'exit': code}); return 0 if code == 0 else 1
    except BaseException:
        if child is not None:
            if child.poll() is None: child.kill()
            code = child.wait(timeout=5)
            _frame(control_fd, {'event': 'finished', 'exit': code})
        raise


def _group_absent(pgid):
    try: os.killpg(pgid, 0); return False
    except ProcessLookupError: return True


def reap(child, *, clock=time.monotonic, signal_ended=False):
    """Any returned wait/poll ends numeric PGID signal authority permanently."""
    def absent():
        nonlocal signal_ended
        if child.returncode is not None:signal_ended=True
        try:
            if child.poll() is not None:signal_ended=True
            return _group_absent(child.pid)
        except (OSError,subprocess.SubprocessError):signal_ended=True;return False
    for sig in (signal.SIGTERM,signal.SIGKILL):
        if absent():return True
        if signal_ended:return False
        try:os.killpg(child.pid,sig)
        except ProcessLookupError:pass
        except PermissionError:return False
        until=clock()+2
        while clock()<until:
            if absent():return True
            if signal_ended:return False
            time.sleep(.02)
    try:child.wait(timeout=.1)
    except subprocess.TimeoutExpired:return False
    return absent()


def _metadata(raw, worker_pid):
    frames = [json.loads(line, object_pairs_hook=p._pairs, parse_constant=p._nonfinite) for line in raw.splitlines()]
    p.require(len(frames) == 2, 'SHAPE'); started, finished = frames
    p.exact(started, ('event', 'pid', 'pgid')); p.exact(finished, ('event', 'exit'))
    p.require(started['event'] == 'started' and finished['event'] == 'finished', 'SHAPE')
    p.integer(started['pid'], 2, 2147483647); p.integer(finished['exit'], -255, 255)
    p.require(type(started['pgid']) is int and started['pgid'] == worker_pid and started['pid'] != worker_pid, 'IDENTITY')
    return started['pid'], started['pgid'], finished['exit']


def execute(value, *, root, prefix, attempt_deadline, ledger_sha256, popen=subprocess.Popen, clock=time.monotonic, deadline_at=None, owner_alive=None, on_observed=None):
    """Capture actual worker wait and actual client's separate waited exit."""
    return _execute(value, root=root, prefix=prefix, attempt_deadline=attempt_deadline,
        ledger_sha256=ledger_sha256, popen=popen, clock=clock, deadline_at=deadline_at,
        owner_alive=owner_alive, on_observed=on_observed, validator=validate_request,
        compiler=compile_request, version=1, epoch_fields={}, worker_args=('--worker',),
        receipt_kind='CommandReceipt', observation_kind='CommandObservation')


def execute_v2(value, *, expected_epoch, reader, **options):
    from witness_process_v2 import execute
    return execute(value, expected_epoch=expected_epoch, reader=reader, **options)


def _execute(value, *, root, prefix, attempt_deadline, ledger_sha256, popen, clock,
             deadline_at, owner_alive, on_observed, validator, compiler, version,
             epoch_fields, worker_args, receipt_kind, observation_kind):
    value = validator(value); p.require(str(root) == value['root'], 'PATH')
    p.require(type(attempt_deadline) in (int,float) and math.isfinite(attempt_deadline) and clock()<attempt_deadline,'LIMIT')
    if not callable(ledger_sha256): p.hex_value(ledger_sha256)
    if deadline_at is not None:
        p._time(deadline_at);p.require(datetime.now(timezone.utc)<datetime.fromisoformat(deadline_at.replace('Z','+00:00')),'LIMIT')
    p.require(owner_alive is None or callable(owner_alive),'TYPE')
    plan = compiler(value); p.validate_root(root)
    suffix = 'receipt' if prefix.startswith('capture:') else 'receipt.json'
    for ending in ('stdout', 'stderr', 'control', 'observation', suffix): p.require(prefix + ':' + ending in p.ARTIFACT_NAMES, 'UNSUPPORTED')
    stdin_ref = None if plan.stdin is None else p.write_new(root, prefix + ':input', plan.stdin)
    started_at = now(); child = None; worker_exit = None; child_pid = child_pgid = child_exit = None
    timed_out = cancelled = reaped = signal_ended = False; streams = {'stdout': bytearray(), 'stderr': bytearray(), 'control': bytearray()}
    received = []; previous = {sig: signal.getsignal(sig) for sig in SIGNALS}
    read_fd, write_fd = os.pipe(); request_raw = p.canonical(dict(version=version,request=value,attempt_deadline=attempt_deadline,deadline_at=deadline_at,**epoch_fields))
    try:
        for sig in SIGNALS: signal.signal(sig, lambda number, _frame: received.append(number))
        from witness_launch import PYTHON
        if owner_alive is not None and not owner_alive():
            cancelled=True;raise p.ProtocolError('IDENTITY')
        argv = (PYTHON, '-I', '-B', str(Path(__file__)), worker_args[0], str(write_fd), *worker_args[1:])
        env = {'HOME': str(root / 'home'), 'PATH': f.PATH, 'LANG': 'en_US.UTF-8', 'LC_ALL': 'en_US.UTF-8'}
        child = popen(argv, cwd=f.ROOT, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                      pass_fds=(write_fd,), start_new_session=True, bufsize=0)
        os.close(write_fd); write_fd = None
        deadline = min(attempt_deadline, clock() + plan.seconds)
        with os.fdopen(read_fd, 'rb', buffering=0) as control, selectors.DefaultSelector() as selected:
            read_fd = None
            for stream, key in ((child.stdout, 'stdout'), (child.stderr, 'stderr'), (control, 'control')):
                os.set_blocking(stream.fileno(), False); selected.register(stream, selectors.EVENT_READ, key)
            os.set_blocking(child.stdin.fileno(), False); selected.register(child.stdin, selectors.EVENT_WRITE, 'input')
            while selected.get_map():
                if received or (owner_alive is not None and not owner_alive()): cancelled = True; break
                if clock() >= deadline: timed_out = True; break
                for key, _events in selected.select(min(.1, max(0, deadline - clock()))):
                    if key.data == 'input':
                        try: size = os.write(key.fd, request_raw[:65536]); request_raw = request_raw[size:]
                        except BrokenPipeError: request_raw = b''
                        if not request_raw: selected.unregister(key.fileobj); key.fileobj.close()
                    else:
                        raw = os.read(key.fd, 65536)
                        if not raw: selected.unregister(key.fileobj); continue
                        limit = 8192 if key.data == 'control' else STREAM_LIMIT
                        p.require(len(streams[key.data]) + len(raw) <= limit, 'LIMIT'); streams[key.data].extend(raw)
            if not timed_out and not cancelled:
                signal_ended=True
                worker_exit = child.wait(timeout=max(.01, deadline - clock()))
        if worker_exit is not None:
            child_pid, child_pgid, child_exit = _metadata(bytes(streams['control']), child.pid)
    except (subprocess.TimeoutExpired, TimeoutError): timed_out = True
    except BaseException:
        if received: cancelled = True
    finally:
        try:
            if child is not None:
                try: reaped = reap(child, clock=clock, signal_ended=signal_ended)
                except BaseException: reaped = False
                worker_exit = child.returncode
        finally:
            if child is not None:
                for stream in (child.stdin, child.stdout, child.stderr):
                    if stream is not None: stream.close()
            for fd in (read_fd, write_fd):
                if fd is not None: os.close(fd)
            for sig, handler in previous.items(): signal.signal(sig, handler)
    if received: cancelled = True
    refs = {key: p.write_new(root, prefix + ':' + key, bytes(streams[key])) for key in ('stdout', 'stderr')}
    control_ref = p.write_new(root, prefix + ':control', bytes(streams['control']))
    observed = dict(version=version, **epoch_fields, binding=value['binding'], phase_id=value['phase_id'],
        command_id=COMMAND_IDS[value['mode']], worker_pid=None if child is None else child.pid,
        worker_pgid=None if child is None else child.pid, worker_exit=worker_exit,
        control=control_ref, group_absent=reaped)
    p.validate_record(observation_kind, observed)
    observation_ref = p.write_new(root, prefix + ':observation', p.canonical(observed))
    if on_observed is not None:
        p.require(callable(on_observed),'TYPE');on_observed(observed,observation_ref)
    ledger_sha256 = ledger_sha256() if callable(ledger_sha256) else ledger_sha256
    p.hex_value(ledger_sha256)
    result = dict(version=version, **epoch_fields, binding=value['binding'], phase_id=value['phase_id'], command_id=COMMAND_IDS[value['mode']],
                  argv=list(plan.argv), stdin=stdin_ref, started_at=started_at, completed_at=now(),
                  worker_pid=None if child is None else child.pid, worker_pgid=None if child is None else child.pid,
                  child_pid=child_pid, child_pgid=child_pgid, worker_exit=worker_exit, child_exit=child_exit,
                  timed_out=timed_out, cancelled=cancelled, reaped=reaped, gateway_ledger_sha256=ledger_sha256, observation=observation_ref, **refs)
    p.validate_record(receipt_kind, result)
    return result, p.write_new(root, prefix + ':' + suffix, p.canonical(result))


def main(argv=None):
    args = sys.argv[1:] if argv is None else argv
    if args and args[0]=='--worker-v2':return main_v2(args)
    p.require(len(args) == 2 and args[0] == '--worker' and args[1].isdigit(), 'UNSUPPORTED')
    raw = sys.stdin.buffer.read(512 * 1024 + 1); p.require(len(raw) <= 512 * 1024, 'LIMIT')
    value = json.loads(raw, object_pairs_hook=p._pairs, parse_constant=p._nonfinite)
    p.exact(value,('version','request','attempt_deadline','deadline_at'))
    p.require(type(value['version']) is int and value['version']==1,'TYPE')
    p._time(value['deadline_at'])
    p.require(datetime.now(timezone.utc)<datetime.fromisoformat(value['deadline_at'].replace('Z','+00:00')),'LIMIT')
    return worker(value['request'], int(args[1]),attempt_deadline=value['attempt_deadline'])


def main_v2(args):
    p.require(type(args) is list and len(args)==4 and all(type(arg) is str for arg in args) and args[0]=='--worker-v2'
              and args[1].isascii() and args[1].isdigit() and args[2]=='--epoch','UNSUPPORTED')
    expected_epoch=p.enum(args[3],('prefixture','ready'))
    raw=sys.stdin.buffer.read(512*1024+1);p.require(len(raw)<=512*1024,'LIMIT')
    value=json.loads(raw,object_pairs_hook=p._pairs,parse_constant=p._nonfinite)
    p.exact(value,('version','epoch','request','attempt_deadline','deadline_at'))
    p.require(type(value['version']) is int and value['version']==2 and value['epoch']==expected_epoch,'TYPE')
    p._time(value['deadline_at'])
    p.require(datetime.now(timezone.utc)<datetime.fromisoformat(value['deadline_at'].replace('Z','+00:00')),'LIMIT')
    validate_request_v2(value['request'],expected_epoch=expected_epoch)
    return worker_v2(value['request'],int(args[1]),expected_epoch=expected_epoch,attempt_deadline=value['attempt_deadline'])


if __name__ == '__main__':
    # Isolated worker needs only this fixed source directory, never HOME hooks.
    sys.path.insert(0, str(Path(__file__).parent))
    try: code = main()
    except BaseException: code = 2
    sys.exit(code)
