"""Fixed postflight bound transport. A frame carries data, never a capability."""
import errno
import fcntl
import hashlib
import json
import math
import os
import re
import stat
import sys
import time
import uuid

FD = 198
ENV_KEY = 'NEXT_TEN_VERIFY_TRANSPORT'
ENV_VALUE = 'postflight-v1'
KIND = 'next-ten-postflight-verify-v1'
SECONDS = 180
MAX_BYTES = 512
MAX_CANONICAL_BYTES = 289
CRITERIA = ('T0', *(f'C{x}' for x in range(1, 11)), 'T11')
KEYS = {'version', 'kind', 'phase', 'criterion', 'run_challenge', 'nonce',
        'parent_pid', 'deadline', 'pipe'}


class TransportError(ValueError):
    """Only fixed public failure reasons are emitted."""


def require(condition, message):
    if not condition:
        raise TransportError(message)


def budget(deadline):
    require(type(deadline) is float and math.isfinite(deadline), 'invalid postflight bound')
    require(time.monotonic() < deadline, 'expired postflight bound')


def _integer(value, maximum):
    return type(value) is int and 0 <= value <= maximum


def _hex(value):
    return type(value) is str and re.fullmatch('[0-9a-f]{32}', value) is not None


def _shape(value):
    require(type(value) is dict and set(value) == KEYS, 'invalid postflight fields')
    require(type(value['version']) is int and value['version'] == 1
            and type(value['kind']) is str and value['kind'] == KIND
            and type(value['phase']) is str and value['phase'] == 'postflight', 'invalid postflight version')
    require(type(value['criterion']) is str and value['criterion'] in CRITERIA,
            'invalid postflight criterion')
    require(_hex(value['run_challenge']) and _hex(value['nonce']), 'invalid postflight challenge')
    require(_integer(value['parent_pid'], 2**31-1) and value['parent_pid'] > 0,
            'invalid postflight parent')
    require(type(value['deadline']) is float and math.isfinite(value['deadline'])
            and value['deadline'] > 0, 'invalid postflight bound')
    pipe = value['pipe']
    require(type(pipe) is dict and set(pipe) == {'dev', 'ino'}
            and type(pipe['dev']) is int and pipe['dev'] == 0
            and _integer(pipe['ino'], 2**64-1), 'invalid postflight pipe identity')
    return value


def canonical(value):
    _shape(value)
    # Positive binary64's shortest JSON spelling has at most23 ASCII bytes.
    # Guard the construction too, so a different encoder cannot widen it.
    require(len(json.dumps(value['deadline'], allow_nan=False)) <= 23,
            'unsupported postflight float encoding')
    raw = (json.dumps(value, sort_keys=True, separators=(',', ':'), allow_nan=False) + '\n').encode('ascii')
    # The literal skeleton with empty strings/zero numbers is172 bytes.
    # Added maxima: criterion3 + hex32+32 + PID(10-1) + float(23-1) +
    # uint64 inode(20-1) =289. Both the float bound and final bound are checked.
    require(len(raw) <= MAX_CANONICAL_BYTES <= MAX_BYTES, 'oversized postflight frame')
    return raw


def _pairs(items):
    value = {}
    for key, item in items:
        require(key not in value, 'duplicate postflight field')
        value[key] = item
    return value


def _constant(_):
    raise TransportError('nonfinite postflight frame')


def parse(raw):
    require(type(raw) is bytes and 0 < len(raw) <= MAX_BYTES, 'invalid postflight frame size')
    try:
        value = json.loads(raw.decode('ascii'), object_pairs_hook=_pairs, parse_constant=_constant)
    except (UnicodeError, json.JSONDecodeError, RecursionError):
        raise TransportError('invalid postflight JSON') from None
    _shape(value)
    require(canonical(value) == raw, 'noncanonical postflight frame')
    return value


def _descriptor(info=None):
    require(sys.platform == 'darwin', 'unsupported postflight platform')
    info = os.fstat(FD) if info is None else info
    require(info.st_mode == stat.S_IFIFO | 0o660 and info.st_uid == os.geteuid()
            and info.st_nlink == 0 and info.st_dev == 0, 'invalid postflight descriptor')
    require(fcntl.fcntl(FD, fcntl.F_GETFL) == os.O_RDONLY | os.O_NONBLOCK,
            'invalid postflight descriptor flags')
    return info


def _close_one(owned, descriptor):
    # Drop ownership BEFORE close; EINTR/unknown outcomes never authorize retry.
    owned.remove(descriptor)
    os.close(descriptor)


def _cleanup(owned, primary=None):
    errors = []
    while owned:
        descriptor = owned.pop()
        try:
            os.close(descriptor)
        except BaseException as error:
            errors.append(error)
    if errors:
        if primary is not None:
            raise BaseExceptionGroup('postflight failure and cleanup errors', [primary, *errors]) from None
        if len(errors) == 1:
            raise errors[0]
        raise BaseExceptionGroup('postflight cleanup errors', errors) from None


class PreparedPipe:
    """Owns only its newly reserved pipe; it grants no runtime admission."""
    def __init__(self, frame, info):
        self.frame = frame
        self.value = parse(frame)
        self.sha256 = hashlib.sha256(frame).hexdigest()
        self.observation = {'dev': info.st_dev, 'ino': info.st_ino,
                            'mode': info.st_mode, 'uid': info.st_uid, 'nlink': info.st_nlink}
        self._open = True

    def close(self):
        if self._open:
            self._open = False
            os.close(FD)

    def __enter__(self):
        require(self._open, 'closed postflight pipe')
        return self

    def __exit__(self, _type, error, _trace):
        if self._open:
            self._open = False
            _cleanup([FD], error)


def prepare(criterion, run_challenge, deadline):
    budget(deadline)
    require(sys.platform == 'darwin', 'unsupported postflight platform')
    # Validate all supplied data before creating or inspecting a descriptor.
    value = dict(version=1, kind=KIND, phase='postflight', criterion=criterion,
                 run_challenge=run_challenge, nonce=uuid.uuid4().hex,
                 parent_pid=os.getpid(), deadline=deadline, pipe={'dev': 0, 'ino': 0})
    _shape(value)
    owned = []
    try:
        budget(deadline)
        read, write = os.pipe()
        owned.extend((read, write))
        budget(deadline)
        require(os.fpathconf(write, 'PC_PIPE_BUF') >= MAX_BYTES, 'unsupported postflight pipe bound')
        budget(deadline)
        os.set_blocking(read, False)
        budget(deadline)
        os.set_blocking(write, False)
        budget(deadline)
        held = fcntl.fcntl(read, fcntl.F_DUPFD_CLOEXEC, FD)
        owned.append(held)
        require(held == FD, 'postflight descriptor collision')
        budget(deadline)
        _close_one(owned, read)
        budget(deadline)
        info = _descriptor()
        value['pipe'] = {'dev': info.st_dev, 'ino': info.st_ino}
        raw = canonical(value)
        budget(deadline)
        require(os.write(write, raw) == len(raw), 'partial postflight frame write')
        budget(deadline)
        _close_one(owned, write)
        budget(deadline)
        result = PreparedPipe(raw, info)
        budget(deadline)
        owned.remove(held)
        return result
    except BaseException as error:
        _cleanup(owned, error)
        raise


def receive(mode):
    """Consume before profile/lease IO. Missing literal and absent198 preserve v1."""
    literal = os.environ.pop(ENV_KEY, None)
    if literal is None:
        try:
            os.fstat(FD)
        except OSError as error:
            if error.errno == errno.EBADF:
                return None
            raise
        raise TransportError('unexpected postflight descriptor')
    require(literal == ENV_VALUE and mode == 'verify', 'invalid postflight transport mode')
    require(sys.platform == 'darwin', 'unsupported postflight platform')
    # A failed fstat has not established ownership; preserve its error exactly.
    info = os.fstat(FD)
    owned = [FD]
    try:
        _descriptor(info)
        raw = os.read(FD, MAX_BYTES + 1)
        require(0 < len(raw) <= MAX_BYTES and os.read(FD, 1) == b'',
                'incomplete postflight frame')
    except BaseException as error:
        _cleanup(owned, error)
        raise
    # Close before parsing/admission. Failed close ends ownership and refuses.
    _cleanup(owned)
    value = parse(raw)
    now = time.monotonic()
    require(now < value['deadline'] <= now + SECONDS, 'invalid postflight bound interval')
    require(value['parent_pid'] == os.getppid(), 'changed postflight parent')
    require(value['pipe'] == {'dev': info.st_dev, 'ino': info.st_ino}, 'changed postflight pipe')
    budget(value['deadline'])
    return value, {'nonce': value['nonce'], 'sha256': hashlib.sha256(raw).hexdigest()}
