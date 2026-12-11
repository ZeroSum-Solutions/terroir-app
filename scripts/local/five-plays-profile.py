#!/usr/bin/env python3
"""Exact, source-bound disposable local target for the October 11 five plays."""
import hashlib
import json
import os
from pathlib import Path
import stat

ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / 'supabase/five-plays-a3'
WORK = ROOT / '.tmp/five-plays-20261011-a3'
PROJECT = 'terroir-five-plays-20261011-a3'
NETWORK = PROJECT + '-loopback'
PORTS = (3120, 58520, 58521, 58522, 58523, 58524, 58527, 58528, 58529)
API = 'http://127.0.0.1:58521'
DB = 'postgresql://postgres:postgres@127.0.0.1:58522/postgres'
APP = 'http://127.0.0.1:3120'
CLI = '2.109.1'
CONFIG_HASH = 'e457009755ebe0f2c45280a3d323e2bbe071ec24c14c80374f8cb80daf752a45'
MANIFEST_HASH = '1622943076ccae100a49d8d47a61ddbd17ea3d570cf3031f64385f92856af7d3'
CLEAN_KEYS = {'HOME', 'PATH', 'TMPDIR', 'LANG', 'LC_CTYPE', 'PWD', 'SHLVL', '_',
              '__CF_USER_TEXT_ENCODING', 'NEXT_TELEMETRY_DISABLED', 'DO_NOT_TRACK',
              'PUPPETEER_SKIP_DOWNLOAD'}


def digest(data):
    return hashlib.sha256(data).hexdigest()


def regular(path):
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
        raise ValueError('REFUSING linked or nonregular source')
    return path.read_bytes()


def validate(root=ROOT):
    if set(os.environ) - CLEAN_KEYS:
        raise ValueError('REFUSING environment; use candidate-env.sh')
    source = root / 'supabase/five-plays-a3'
    config = regular(source / 'config.toml')
    manifest_bytes = regular(source / 'migration-manifest.json')
    if digest(manifest_bytes) != MANIFEST_HASH:
        raise ValueError('REFUSING manifest byte drift')
    manifest = json.loads(manifest_bytes)
    if (digest(config) != CONFIG_HASH or manifest['config_sha256'] != CONFIG_HASH
            or manifest['project_id'] != PROJECT or manifest['seed_enabled'] is not False
            or manifest['supabase_cli_version'] != CLI or manifest['version'] != 1):
        raise ValueError('REFUSING profile drift')
    files = manifest['files']
    names = sorted(p.name for p in (root / 'supabase/migrations').glob('*.sql'))
    admitted = [f['path'] for f in files]
    # Foundation bootstrap intentionally excludes later work-in-progress migrations.
    # Only the hash-pinned manifest is copied; activation is a separate reviewed SQL step.
    if names[:len(admitted)] != admitted or len(set(names)) != len(names):
        raise ValueError('REFUSING migration inventory drift')
    for file in files:
        if Path(file['path']).name != file['path']:
            raise ValueError('REFUSING migration path escape')
        data = regular(root / 'supabase/migrations' / file['path'])
        if digest(data) != file['sha256'] or len(data) != file['bytes']:
            raise ValueError('REFUSING migration byte drift')
    return config, manifest


def materialize():
    config, manifest = validate()
    if WORK.exists() or WORK.is_symlink():
        raise ValueError('REFUSING existing target; no reset or replacement')
    (ROOT / '.tmp').mkdir(exist_ok=True)
    if (ROOT / '.tmp').is_symlink():
        raise ValueError('REFUSING linked temporary root')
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


if __name__ == '__main__':
    config, manifest = validate()
    print(json.dumps({'status': 'PASS', 'project': PROJECT, 'config_sha256': digest(config),
                      'migration_count': len(manifest['files']),
                      'source_outside_bootstrap_snapshot': sorted(set(x.name for x in (ROOT / 'supabase/migrations').glob('*.sql')) - set(f['path'] for f in manifest['files'])),
                      'api': API, 'app': APP}))
