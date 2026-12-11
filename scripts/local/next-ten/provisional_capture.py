"""Fixed provisional READ ONLY capture support. No import-time IO or admission."""
import hashlib
import json
import os
from pathlib import Path
import selectors
import signal
import stat
import subprocess
import time
import witness_commands as commands
import fixture_schema_preservation as private_schema
import types_catalog

MARKER = 'next-ten-provisional-capture-pending.json'
LIMIT = 8 * 1024 * 1024


class UnsafeCleanup(RuntimeError):
    """No more artifact opens/writes and no marker removal after this failure."""


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'), allow_nan=False).encode()


def budget(deadline):
    if time.monotonic() >= deadline:
        raise TimeoutError('CAPTURE_DEADLINE')


def assert_clear(root, *, deadline=None):
    """Any marker type/content blocks. No artifact-supplied PID is authority."""
    if deadline is not None:
        budget(deadline)
    try:
        (root / '.tmp' / MARKER).lstat()
    except FileNotFoundError:
        return
    except OSError:
        raise ValueError('PROVISIONAL_CAPTURE_STATUS_UNKNOWN') from None
    raise ValueError('PROVISIONAL_CAPTURE_RECONCILIATION_REQUIRED')


def write_new(path, raw):
    """Exclusive private evidence; close uncertainty terminates all publication."""
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    try:
        view = memoryview(raw)
        while view:
            n = os.write(fd, view)
            if n <= 0:
                raise OSError('SHORT_WRITE')
            view = view[n:]
        os.fsync(fd)
    except BaseException:
        try:
            os.close(fd)
        except BaseException:
            raise UnsafeCleanup('ARTIFACT_CLOSE_UNKNOWN') from None
        raise UnsafeCleanup('ARTIFACT_WRITE_FAILED') from None
    try:
        os.close(fd)
    except BaseException:
        raise UnsafeCleanup('ARTIFACT_CLOSE_UNKNOWN') from None


def sync_directory(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    except BaseException:
        try:
            os.close(fd)
        except BaseException:
            pass
        raise UnsafeCleanup('DIRECTORY_DURABILITY_UNKNOWN') from None
    try:
        os.close(fd)
    except BaseException:
        raise UnsafeCleanup('DIRECTORY_CLOSE_UNKNOWN') from None


def new_marker(root, attempt, challenge):
    path = root / '.tmp' / MARKER
    raw = canonical({'version': 1, 'status': 'PENDING_READ_ONLY_CAPTURE',
                     'attempt': attempt.name, 'challenge': challenge})
    write_new(path, raw)
    sync_directory(path.parent)
    info = path.lstat()
    return path, (info.st_dev, info.st_ino), raw


def remove_own_marker(marker):
    path, inode, raw = marker
    info = path.lstat()
    if ((info.st_dev, info.st_ino) != inode or not stat.S_ISREG(info.st_mode)
            or info.st_nlink != 1 or stat.S_IMODE(info.st_mode) != 0o600
            or info.st_uid != os.getuid()):
        raise UnsafeCleanup('MARKER_CHANGED')
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        opened = os.fstat(fd)
        found = os.read(fd, len(raw) + 1)
    finally:
        try:
            os.close(fd)
        except BaseException:
            raise UnsafeCleanup('MARKER_CLOSE_UNKNOWN') from None
    current = path.lstat()
    if ((opened.st_dev, opened.st_ino) != inode or found != raw
            or (current.st_dev, current.st_ino) != inode):
        raise UnsafeCleanup('MARKER_CHANGED')
    # Flush/close the directory BEFORE final unlink: no fallible descriptor
    # close or durability operation follows removal. Creation is durable. If
    # a crash rolls back this removal the marker reappears and blocks safely.
    sync_directory(path.parent)
    if (path.lstat().st_dev, path.lstat().st_ino) != inode:
        raise UnsafeCleanup('MARKER_CHANGED')
    path.unlink()


def executable(profile, *, deadline):
    budget(deadline)
    raw = profile.regular(Path(commands.PSQL), deadline=deadline)
    if digest(raw) != commands.PSQL_SHA256:
        raise ValueError('EXECUTABLE_CHANGED')
    budget(deadline)
    return commands.PSQL_SHA256


def payload(name, target):
    """No caller SQL. Target guard and SELECT share the same backend/transaction."""
    opening = (b'BEGIN READ ONLY;\nSET LOCAL search_path=pg_catalog;\n'
               + commands.target_guard(target))
    if name == 'public':
        source = types_catalog.CATALOG_SQL.encode()
        assert source.startswith(b'BEGIN READ ONLY;\n')
        return opening + source[len(b'BEGIN READ ONLY;\n'):]
    if name == 'private':
        # Original CTE's output is metadata only, never raw Auth or business rows.
        # Add policies because its historical equality doc covers only RLS flags.
        return (opening + private_schema.CTE.encode() + b"\nSELECT jsonb_build_object("
          b"'historical_document',doc,'historical_document_sha256',sha256,"
          b"'policies',(SELECT coalesce(jsonb_agg(to_jsonb(p) ORDER BY p.oid),'[]'::jsonb) "
          b"FROM pg_policy p JOIN pg_class c ON c.oid=p.polrelid "
          b"JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN "
          b"('public','stock_internal','scope_internal')),'default_acls',"
          b"(SELECT coalesce(jsonb_agg(to_jsonb(a) ORDER BY a.oid),'[]'::jsonb) "
          b"FROM pg_default_acl a LEFT JOIN pg_namespace n ON n.oid=a.defaclnamespace "
          b"WHERE a.defaclnamespace=0 OR n.nspname IN ('public','stock_internal','scope_internal'))) "
          b"FROM fingerprint;\nROLLBACK;\n")
    if name == 'history':
        return commands.history_input(target=target).replace(
            b'BEGIN READ ONLY;\n', b'BEGIN READ ONLY;\nSET LOCAL search_path=pg_catalog;\n', 1)
    raise ValueError('UNSUPPORTED_CAPTURE')


def group_absent(child):
    if child.returncode is None:
        return False
    try:
        os.killpg(child.pid, 0)
    except ProcessLookupError:
        return True
    except OSError:
        return False
    return False


def supervised(raw, *, env, cwd, deadline):
    """One fixed child, bounded pipes, actual wait/reap. Caller owns durable marker.

    Unexpected supervisor death leaves that marker blocking every new lease.
    PostgreSQL server timeouts remain fixed; no saved PID grants later kill authority.
    """
    budget(deadline)
    if type(raw) is not bytes or not 0 < len(raw) <= LIMIT:
        raise ValueError('INPUT_LIMIT')
    started = time.time_ns()
    selector = selectors.DefaultSelector()
    try:
        child = subprocess.Popen(commands.installed_psql_argv(), stdin=subprocess.PIPE,
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, cwd=cwd, env=env,
            start_new_session=True, close_fds=True)
    except BaseException:
        try:selector.close()
        except BaseException:pass
        raise UnsafeCleanup('CHILD_CREATION_UNKNOWN') from None
    outputs = {'stdout': bytearray(), 'stderr': bytearray()}
    sent = 0
    failure, wait_pending = None, False
    streams = (child.stdin, child.stdout, child.stderr)
    try:
        for stream, name, event in ((child.stdin, 'stdin', selectors.EVENT_WRITE),
                (child.stdout, 'stdout', selectors.EVENT_READ),
                (child.stderr, 'stderr', selectors.EVENT_READ)):
            os.set_blocking(stream.fileno(), False)
            selector.register(stream, event, name)
        while selector.get_map():
            budget(deadline)
            for key, _ in selector.select(min(.1, max(0, deadline-time.monotonic()))):
                name = key.data
                if name == 'stdin':
                    try:
                        sent += os.write(key.fd, raw[sent:sent+65536])
                    except BrokenPipeError:
                        raise RuntimeError('STDIN_TRUNCATED') from None
                    if sent == len(raw):
                        selector.unregister(key.fileobj)
                        key.fileobj.close()
                else:
                    chunk = os.read(key.fd, 65536)
                    if not chunk:
                        selector.unregister(key.fileobj)
                    else:
                        room = LIMIT - len(outputs[name])
                        outputs[name].extend(chunk[:room])
                        if len(chunk) > room:
                            raise OverflowError('OUTPUT_LIMIT')
        budget(deadline)
        wait_pending = True
        try:
            child.wait(timeout=max(.001, deadline-time.monotonic()))
        except subprocess.TimeoutExpired:
            wait_pending = False
            raise
        wait_pending = False
    except BaseException as error:
        failure = error
        if wait_pending:
            raise UnsafeCleanup('CHILD_WAIT_UNKNOWN') from None
        if child.returncode is None:
            try:
                os.killpg(child.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            except BaseException:
                raise UnsafeCleanup('CHILD_KILL_UNKNOWN') from None
            try:
                child.wait(timeout=max(.001, min(5, deadline+5-time.monotonic())))
            except BaseException:
                raise UnsafeCleanup('CHILD_REAP_UNKNOWN') from None
    finally:
        cleanup_errors = []
        for stream in streams:
            try:
                stream.close()
            except BaseException:
                cleanup_errors.append('pipe')
        try:
            selector.close()
        except BaseException:
            cleanup_errors.append('selector')
        if cleanup_errors:
            raise UnsafeCleanup('PIPE_CLOSE_UNKNOWN') from None
    if not group_absent(child):
        raise UnsafeCleanup('PROCESS_GROUP_NOT_PROVEN_ABSENT')
    result = {'started_ns': started, 'ended_ns': time.time_ns(),
              'actual_wait_exit': child.returncode, 'group_absent': True,
              'failure': None if failure is None else type(failure).__name__,
              'stdout': bytes(outputs['stdout']), 'stderr': bytes(outputs['stderr'])}
    return result
