"""Non-admitting retained metadata. Never manufactures old exits or raw layouts."""
import json
import os
from pathlib import Path
import stat
import witness_protocol as p

ASSET = 'docs/contracts/next-ten-legacy-metadata-pins.json'
ASSET_SHA256 = 'b85607b53e460a6b179bc1c1c978dfd980de9c3f6b949394236b3c3055364f56'
SOURCE_FILES = ('scripts/local/next-ten/witness_legacy.py', ASSET)
KEYS = tuple(group + '.' + name for group in ('foundation','canonical')
             for name in ('receipt','launch','source_pins')) + (
             'retained_schema','retained_trial','projection_inventory')
UNCERTAINTIES = (
 'Foundation launch asserted limited controller continuity, without a retained full-tree snapshot.',
 'Foundation and canonical launches lack separately observed child exits; those exits remain null.',
 'Historical live-column projections are incomplete raw catalogs and do not prove past chronology.',
 'Present layout conformance and all new execution proof remain separate from these legacy records.')


def _json(raw):
    p.require(type(raw) is bytes and 0 < len(raw) <= p.MAX_BYTES, 'LIMIT')
    try: return json.loads(raw, object_pairs_hook=p._pairs, parse_constant=p._nonfinite)
    except (ValueError, UnicodeError): raise p.ProtocolError('JSON_INVALID') from None


def sealed_pins(*, source_reader,deadline=None):
    p.read_budget(deadline)
    raw = source_reader(ASSET) if deadline is None else source_reader(ASSET,deadline=deadline)
    p.require(p.digest(raw) == ASSET_SHA256, 'SOURCE');p.read_budget(deadline)
    value = _json(raw); p.exact(value, ('version','kind','originals'))
    p.require(type(value['version']) is int and value['version'] == 1
              and value['kind'] == 'non-admitting-legacy-metadata-pins', 'SOURCE')
    p.exact(value['originals'], KEYS)
    for ref in value['originals'].values(): p.validate_record('ArtifactRef',ref)
    p.read_budget(deadline);return value['originals']


def _name(key): return 'legacy:' + key.replace('.', ':')


def expected_legacy(root, *, source_reader,deadline=None):
    """Pure sealed expectations. Actual callers must also revalidate_originals."""
    pins = sealed_pins(source_reader=source_reader,deadline=deadline)
    def ref(key): return {'path':str(root / p.ARTIFACT_NAMES[_name(key)]), 'sha256':pins[key]['sha256']}
    return {'version':1,'kind':'non-admitting-legacy-provenance',
      'past_execution_proven':False,'execution_admission':False,
      **{group:{**{key:ref(group+'.'+key) for key in ('receipt','launch','source_pins')},
                'actual_child_exit':None} for group in ('foundation','canonical')},
      **{key:ref(key) for key in ('retained_schema','retained_trial','projection_inventory')},
      'uncertainties':list(UNCERTAINTIES)}


def revalidate_originals(*, source_reader,deadline=None):
    """Root-only explicit reads of nine sealed nonsecret metadata inputs.

    No scanner, arbitrary path, original Auth journal, environment or credential
    file can enter: paths and hashes must match the source-pinned asset first.
    """
    result = {}
    p.read_budget(deadline)
    for key, ref in sealed_pins(source_reader=source_reader,deadline=deadline).items():
        p.read_budget(deadline)
        path = Path(ref['path']); parent = path.parent
        while parent != parent.parent:
            p.read_budget(deadline);info = parent.lstat(); p.require(stat.S_ISDIR(info.st_mode) and not stat.S_ISLNK(info.st_mode), 'PATH')
            parent = parent.parent
        p.read_budget(deadline);before = path.lstat()
        p.require(stat.S_ISREG(before.st_mode) and before.st_nlink == 1
                  and before.st_uid == os.getuid() and before.st_size <= p.MAX_BYTES, 'PATH')
        p.read_budget(deadline)
        with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | (os.O_NONBLOCK if deadline is not None else 0)),'rb') as stream:
            opened = os.fstat(stream.fileno()); p.require((opened.st_dev,opened.st_ino)==(before.st_dev,before.st_ino), 'PATH')
            p.require(stat.S_ISREG(opened.st_mode) and opened.st_nlink==1 and opened.st_uid==os.getuid(),'PATH')
            p.read_budget(deadline);raw = stream.read(p.MAX_BYTES + 1); after = os.fstat(stream.fileno())
            current=path.lstat()
        p.require((opened.st_size,opened.st_mtime_ns,opened.st_nlink,opened.st_mode)==
                  (after.st_size,after.st_mtime_ns,after.st_nlink,after.st_mode), 'IO')
        if deadline is not None:
            fields=lambda info:(info.st_dev,info.st_ino,info.st_size,info.st_mtime_ns,info.st_nlink,info.st_mode,info.st_uid)
            p.require(fields(before)==fields(opened)==fields(after)==fields(current),'IO')
        p.require(len(raw)<=p.MAX_BYTES,'LIMIT');p.require(p.digest(raw) == ref['sha256'], 'HASH');_json(raw)
        p.read_budget(deadline);result[key] = raw
    p.read_budget(deadline);return result


def write_legacy(root, *, source_reader,deadline=None):
    originals = revalidate_originals(source_reader=source_reader,deadline=deadline)
    expected = expected_legacy(root,source_reader=source_reader,deadline=deadline)
    for key, raw in originals.items():
        p.read_budget(deadline);actual = p.write_new(root,_name(key),raw)
        wanted = expected[key] if '.' not in key else expected[key.split('.')[0]][key.split('.')[1]]
        p.require(actual == wanted, 'HASH')
    p.read_budget(deadline);ref = p.write_new(root,'legacy-provenance',p.canonical(expected))
    p.read_budget(deadline);return ref, expected


def _shape(value):
    p.exact(value, ('version','kind','past_execution_proven','execution_admission',
      'foundation','canonical','retained_schema','retained_trial','projection_inventory','uncertainties'))
    p.require(type(value['version']) is int and value['version'] == 1
              and value['kind'] == 'non-admitting-legacy-provenance'
              and value['past_execution_proven'] is False and value['execution_admission'] is False, 'VALUE')
    refs=[]
    for group in ('foundation','canonical'):
        item=value[group];p.exact(item,('receipt','launch','source_pins','actual_child_exit'))
        p.require(item['actual_child_exit'] is None,'VALUE')
        refs.extend(item[key] for key in ('receipt','launch','source_pins'))
    refs.extend(value[key] for key in ('retained_schema','retained_trial','projection_inventory'))
    for ref in refs:p.validate_record('ArtifactRef',ref)
    p.require(value['uncertainties'] == list(UNCERTAINTIES),'VALUE')
    p.require(len({ref['path'] for ref in refs}) == 9,'PATH')
    return refs


def validate_legacy(value, *, expected, reader):
    """Expected comes from the trusted root source/original revalidation boundary."""
    refs=_shape(value);_shape(expected)
    p.require(p.canonical(value) == p.canonical(expected),'SOURCE')
    for ref in refs:
        raw=reader(ref);p.require(type(raw) is bytes and p.digest(raw)==ref['sha256'],'HASH');_json(raw)
    return value
