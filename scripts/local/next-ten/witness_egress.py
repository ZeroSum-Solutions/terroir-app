"""Fixed process-scoped network policy; generation alone is not runtime proof."""
from pathlib import Path
import json
import re
import witness_profile as profile
from witness_protocol import require, _path

SOURCE_FILES = ('scripts/local/next-ten/witness_egress.py',)
SANDBOX = '/usr/bin/sandbox-exec'
SANDBOX_SHA256 = '8290e4be7387a0df83cd1559e86afd880464f269450573d012795761fe298f16'


def attempt_root(value):
    require(isinstance(value, Path), 'PATH')
    _path(str(value))
    require(value.parent == profile.ROOT / '.tmp', 'PATH')
    require(re.fullmatch(r'w-[0-9a-f]{16}', value.name) is not None, 'PATH')
    require(len(str(value / 'gateway.sock').encode('utf-8')) < 104, 'PATH')
    return value


def policy(root):
    """No wildcard targets, arbitrary expressions, DNS or daemon socket access."""
    root = attempt_root(root)
    gateway = root / 'gateway.sock'
    # JSON string escaping is also valid for this restricted ASCII SBPL literal.
    quoted = json.dumps(str(gateway), ensure_ascii=True)
    return ('(version 1)\n(allow default)\n(deny network*)\n'
            f'(allow network-outbound (remote ip "localhost:{profile.DB_PORT}"))\n'
            f'(allow network-outbound (remote unix-socket (path-literal {quoted})))\n').encode('ascii')


def native_argv(root):
    root = attempt_root(root)
    return (SANDBOX, '-f', str(root / 'native-network.sb'), *profile.native_argv())


def validate_policy(raw, *, root):
    require(type(raw) is bytes and raw == policy(root), 'PROFILE')
    return raw
