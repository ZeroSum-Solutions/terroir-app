#!/usr/bin/env python3
"""Exact, source-bound disposable local target for the October 14 next ten."""
import hashlib
import importlib.util
from contextlib import contextmanager
import fcntl
import json
import math
import time
import os
from pathlib import Path
import stat
import errno
import re

ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / 'supabase/next-ten-20261014'
WORK = ROOT / '.tmp/next-ten-20261014'
PROJECT = 'terroir-next-ten-20261014'
NETWORK = PROJECT + '-loopback'
PORTS = (3130, 58620, 58621, 58622, 58623, 58624, 58627, 58628, 58629)
API = 'http://127.0.0.1:58621'
DB = 'postgresql://postgres:postgres@127.0.0.1:58622/postgres'
APP = 'http://127.0.0.1:3130'
CLI = '2.109.1'
CONFIG_HASH = 'c89864a805984a70de583a8f4c06b3ede7c8bcdc530fcafdeed517bc18e5aba1'
MANIFEST_HASH = '5b901df2ee533931186f1dd68b9993f37ab1431d60dbeaa2318badb8a2b7a96e'
CLEAN_KEYS = {'HOME', 'PATH', 'TMPDIR', 'LANG', 'LC_CTYPE', 'LC_ALL', 'PWD', 'SHLVL', '_',
              '__CF_USER_TEXT_ENCODING', 'NEXT_TELEMETRY_DISABLED', 'DO_NOT_TRACK',
              'PUPPETEER_SKIP_DOWNLOAD', 'CI'}


def budget(deadline):
    if deadline is not None and (type(deadline) is not float or not math.isfinite(deadline) or time.monotonic()>=deadline):
        raise ValueError('REFUSING expired absolute read deadline')

def digest(data):
    return hashlib.sha256(data).hexdigest()


def regular(path, need_private=False, *, deadline=None):
    budget(deadline)
    if deadline is not None:
        for parent in path.parents:
            budget(deadline);directory=parent.lstat()
            if not stat.S_ISDIR(directory.st_mode) or stat.S_ISLNK(directory.st_mode):raise ValueError('REFUSING linked source ancestor')
    budget(deadline);info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
        raise ValueError('REFUSING linked or nonregular source')
    if deadline is not None and info.st_size>16*1024*1024:raise ValueError('REFUSING oversized active source')
    budget(deadline)
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | (os.O_NONBLOCK if deadline is not None else 0)), 'rb') as stream:
        actual = os.fstat(stream.fileno())
        if ((info.st_dev, info.st_ino) != (actual.st_dev, actual.st_ino)
                or actual.st_nlink != 1 or not stat.S_ISREG(actual.st_mode)):
            raise ValueError('REFUSING replaced source file')
        if need_private and stat.S_IMODE(actual.st_mode) != 0o600:
            raise ValueError('REFUSING nonprivate owned file')
        budget(deadline);raw=stream.read() if deadline is None else stream.read(16*1024*1024+1)
        if deadline is not None:
            after=os.fstat(stream.fileno());current=path.lstat()
            fields=lambda x:(x.st_dev,x.st_ino,x.st_mode,x.st_nlink,x.st_uid,x.st_size,x.st_mtime_ns)
            if len(raw)>16*1024*1024 or fields(info)!=fields(actual) or fields(actual)!=fields(after) or fields(after)!=fields(current):
                raise ValueError('REFUSING active source growth/replacement')
    budget(deadline);return raw


def private(path, *, deadline=None):
    return regular(path, need_private=True,deadline=deadline)


def temporary_root():
    target = ROOT / '.tmp'
    target.mkdir(mode=0o700, exist_ok=True)
    if target.is_symlink() or not target.is_dir():
        raise ValueError('REFUSING linked temporary root')


def quarantine_module():
    source = Path(__file__).with_name('next-ten') / 'witness_broker_quarantine.py'
    spec = importlib.util.spec_from_file_location('owned_witness_quarantine', source)
    quarantine = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(quarantine)
    return quarantine


def preview_custody(*,deadline=None):
    """A stale LIVE inode denies every lease; no PID guesses establish custody."""
    deadline=min(deadline,time.monotonic()+3.) if deadline is not None else time.monotonic()+3.
    budget(deadline);path=ROOT/'.tmp/next-ten-preview-custody.json'
    try:before=path.lstat()
    except FileNotFoundError:return
    def valid(info):
        return (stat.S_ISREG(info.st_mode) and info.st_nlink==1
            and stat.S_IMODE(info.st_mode)==0o600 and info.st_uid==os.getuid()
            and 0<info.st_size<=4096)
    if not valid(before):raise ValueError('REFUSING unsafe preview custody')
    fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    try:
        opened=os.fstat(fd)
        if not valid(opened) or (opened.st_dev,opened.st_ino)!=(before.st_dev,before.st_ino):
            raise ValueError('REFUSING replaced preview custody')
        raw=os.read(fd,4097)
        def pairs(items):
            result={}
            for key,value in items:
                if key in result:raise ValueError('REFUSING duplicate custody field')
                result[key]=value
            return result
        value=json.loads(raw,object_pairs_hook=pairs)
        if (type(value) is not dict or set(value)!={'version','status','project','app','attempt','admission_sha256','launch_sha256','started_ns','expires_ns','started_monotonic','expires_monotonic'}
            or type(value['version']) is not int or value['version']!=1 or value['status']!='LIVE'
            or value['project']!=PROJECT or value['app']!=APP
            or type(value['attempt']) is not str or re.fullmatch('w-[0-9a-f]{16}',value['attempt']) is None
            or any(type(value[key]) is not str or re.fullmatch('[0-9a-f]{64}',value[key]) is None for key in ('admission_sha256','launch_sha256'))
            or type(value['started_ns']) is not int or type(value['expires_ns']) is not int
            or not 30*1000000000<=value['expires_ns']-value['started_ns']<=1800*1000000000
            or any(type(value[key]) not in (int,float) or not math.isfinite(value[key]) for key in ('started_monotonic','expires_monotonic'))
            or not 30<=value['expires_monotonic']-value['started_monotonic']<=1800
            or not 0<=value['started_monotonic']<=time.monotonic()<value['expires_monotonic']):
            raise ValueError('REFUSING invalid preview custody')
        folder=ROOT/'.tmp'/value['attempt']
        launch_raw=private(folder/'launch.json',deadline=deadline)
        admission_raw=private(folder/'admission.json',deadline=deadline)
        if digest(launch_raw)!=value['launch_sha256'] or digest(admission_raw)!=value['admission_sha256']:
            raise ValueError('REFUSING preview custody evidence drift')
        launch=json.loads(launch_raw)
        if any(launch.get(key)!=value[key] for key in ('status','project','app','attempt','admission_sha256','started_ns','expires_ns','started_monotonic','expires_monotonic')):
            raise ValueError('REFUSING preview custody launch mismatch')
        try:fcntl.flock(fd,fcntl.LOCK_SH|fcntl.LOCK_NB)
        except OSError as error:
            if error.errno not in (errno.EAGAIN,errno.EWOULDBLOCK):raise
        else:raise ValueError('REFUSING preview supervisor absent; reconcile custody')
        current=path.lstat()
        fields=lambda x:(x.st_dev,x.st_ino,x.st_mode,x.st_nlink,x.st_uid,x.st_size,x.st_mtime_ns)
        if fields(before)!=fields(opened) or fields(opened)!=fields(current):
            raise ValueError('REFUSING changed preview custody')
        budget(deadline)
    finally:os.close(fd)


@contextmanager
def lease(name,*,deadline=None):
    budget(deadline);temporary_root();budget(deadline)
    path = ROOT / '.tmp' / ('next-ten-20261014-' + name + '.lock')
    budget(deadline);descriptor = os.open(path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    with os.fdopen(descriptor, 'a') as lock:
        info = os.fstat(lock.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or stat.S_IMODE(info.st_mode) != 0o600:
            raise ValueError('REFUSING unsafe controller lock')
        budget(deadline);fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        budget(deadline);current = path.lstat()
        if (current.st_dev, current.st_ino) != (info.st_dev, info.st_ino):
            raise ValueError('REFUSING replaced controller lock')
        quarantine_module().assert_clear(ROOT,**({} if deadline is None else dict(deadline=deadline)))
        # Presence (including malformed/symlink markers) blocks every new lease.
        # Only the live provisional capturer can retire its own pending marker.
        for blocker in ('next-ten-provisional-capture-pending.json',
                        'next-ten-bootstrap-preview-inflight.json'):
            budget(deadline)
            try:(ROOT / '.tmp' / blocker).lstat()
            except FileNotFoundError:continue
            except OSError:raise ValueError('REFUSING unknown capture/bootstrap status') from None
            raise ValueError('REFUSING pending capture/bootstrap reconciliation')
        preview_custody(deadline=deadline)
        budget(deadline);yield lock


def environment():
    if (set(os.environ) - CLEAN_KEYS or os.environ.get('CI', '') not in ('', '1')
            or os.environ.get('LC_ALL', '') not in ('', 'en_US.UTF-8')):
        raise ValueError('REFUSING environment; use candidate-env.sh')


def validate(root=ROOT, *, deadline=None):
    budget(deadline)
    environment()
    entries=iter(root.glob('.env*'))
    while True:
        budget(deadline)
        try:item=next(entries)
        except StopIteration:break
        if not item.name.endswith('.example'):raise ValueError('REFUSING runtime dotenv files')
    source = root / 'supabase/next-ten-20261014'
    for folder in (source,root/'supabase/migrations'):
        budget(deadline)
        if folder.is_symlink():raise ValueError('REFUSING linked source directory')
    config = regular(source / 'config.toml',deadline=deadline)
    manifest_bytes = regular(source / 'migration-manifest.json',deadline=deadline)
    if digest(manifest_bytes) != MANIFEST_HASH:
        raise ValueError('REFUSING manifest byte drift')
    manifest = json.loads(manifest_bytes)
    if (digest(config) != CONFIG_HASH or manifest['config_sha256'] != CONFIG_HASH
            or manifest['project_id'] != PROJECT or manifest['seed_enabled'] is not False
            or manifest['supabase_cli_version'] != CLI or manifest['version'] != 1):
        raise ValueError('REFUSING profile drift')
    files = manifest['files']
    names=[];entries=iter((root/'supabase/migrations').glob('*.sql'))
    while True:
        budget(deadline)
        try:names.append(next(entries).name)
        except StopIteration:break
    names.sort()
    admitted = [f['path'] for f in files]
    # Foundation bootstrap intentionally excludes later work-in-progress migrations.
    # Only the hash-pinned manifest is copied; activation is a separate reviewed SQL step.
    if names[:len(admitted)] != admitted or len(set(names)) != len(names):
        raise ValueError('REFUSING migration inventory drift')
    for file in files:
        budget(deadline)
        if Path(file['path']).name != file['path']:
            raise ValueError('REFUSING migration path escape')
        data = regular(root / 'supabase/migrations' / file['path'],deadline=deadline)
        if digest(data) != file['sha256'] or len(data) != file['bytes']:
            raise ValueError('REFUSING migration byte drift')
    budget(deadline);return config, manifest


def materialize():
    config, manifest = validate()
    if WORK.exists() or WORK.is_symlink():
        raise ValueError('REFUSING existing target; no reset or replacement')
    temporary_root()
    WORK.mkdir(mode=0o700)
    (WORK / 'supabase').mkdir(mode=0o700)
    (WORK / 'supabase/migrations').mkdir(mode=0o700)
    os.chmod(WORK, 0o700)
    (WORK / 'supabase/config.toml').write_bytes(config)
    for file in manifest['files']:
        target = WORK / 'supabase/migrations' / file['path']
        with target.open('xb') as stream:
            data = regular(ROOT / 'supabase/migrations' / file['path'])
            if digest(data) != file['sha256'] or len(data) != file['bytes']:
                raise ValueError('REFUSING migration changed during copy')
            stream.write(data)
    return manifest


def materialized(*, deadline=None):
    budget(deadline)
    config, manifest = validate(deadline=deadline)
    for folder in (WORK,WORK/'supabase',WORK/'supabase/migrations'):
        budget(deadline)
        if folder.is_symlink():raise ValueError('REFUSING linked materialized target')
    if regular(WORK / 'supabase/config.toml',deadline=deadline) != config:
        raise ValueError('REFUSING materialized config drift')
    directory = WORK / 'supabase/migrations'
    names=[];entries=iter(directory.iterdir())
    while True:
        budget(deadline)
        try:names.append(next(entries).name)
        except StopIteration:break
    if sorted(names) != [x['path'] for x in manifest['files']]:
        raise ValueError('REFUSING materialized migration inventory drift')
    for item in manifest['files']:
        budget(deadline)
        value = regular(directory / item['path'],deadline=deadline)
        if digest(value) != item['sha256'] or len(value) != item['bytes']:
            raise ValueError('REFUSING materialized migration drift')
    budget(deadline)


if __name__ == '__main__':
    config, manifest = validate()
    print(json.dumps({'status': 'PASS', 'project': PROJECT, 'config_sha256': digest(config),
                      'migration_count': len(manifest['files']),
                      'source_outside_bootstrap_snapshot': sorted(set(x.name for x in (ROOT / 'supabase/migrations').glob('*.sql')) - set(f['path'] for f in manifest['files'])),
                      'api': API, 'app': APP}))
