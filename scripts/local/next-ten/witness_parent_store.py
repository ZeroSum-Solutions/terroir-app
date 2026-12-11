"""Fixed append-only parent metadata/public Source store. No import-time IO."""
from copy import deepcopy
from contextlib import contextmanager
import fcntl
import json
import math
import os
from pathlib import Path
import stat
import time
import threading
import witness_protocol as p
import witness_profile as f
import witness_egress as e
import witness_engine as engine
import witness_epoch as epoch
import witness_parent_visibility as lock

SOURCE_FILES = ('scripts/local/next-ten/witness_parent_store.py',)
STAGES = ('before', 'published', 'created', 'identity', 'checkpoint', 'inventory',
          'preflight', 'preflight-version', 'preflight-info', 'prior-origin',
          'owner-preflight','owner-bootstrap','owner-launch','owner-handoff',
          'publication-anchor','owner-exit','commit-observation','disposal-commit','clearance')
EXTRA_SOURCE_INPUTS = ('src/types/database.ts',)
MAX_SOURCE_TOTAL = 64 * 1024 * 1024

def budget(deadline):
    if deadline is not None:
        p.require(type(deadline) is float and math.isfinite(deadline) and time.monotonic()<deadline,'LIMIT')

def writer_active(root):
    return lock.writer_active(root)

@contextmanager
def visibility(root,*,write,deadline=None):
    """One fixed kernel lock covers visibility, postchecks and restoration."""
    budget(deadline)
    with lock.visibility(root,write=write,deadline=deadline) as value:
        budget(deadline);yield value;budget(deadline)
    budget(deadline)

def parent_visibility(parent):return lock.parent_visibility(parent)

def paths(root):
    e.attempt_root(root)
    base = f.ROOT / '.tmp/next-ten-witness-authorities-v2'
    return base, {stage: base / (root.name + '.' + stage + '.json') for stage in STAGES}

def source_directory(root): return paths(root)[0] / (root.name + '.sources')

def _fsync(path,*,deadline=None):
    budget(deadline)
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try: budget(deadline);os.fsync(fd);budget(deadline)
    finally: os.close(fd)

def directory(root, *, create=False, guard=None, deadline=None):
    budget(deadline);base, _ = paths(root)
    p.validate_root(base.parent,deadline=deadline)
    if create:
        if guard is not None: guard()
        try: base.mkdir(mode=0o700)
        except FileExistsError: pass
        else:
            if guard is not None: guard()
            _fsync(base.parent)
        if guard is not None: guard()
    p.validate_root(base,deadline=deadline);budget(deadline)
    return base

def _raw(path, *, base, deadline=None):
    budget(deadline);p.validate_root(base,deadline=deadline)
    p.require(path.parent == base, 'PATH')
    try:
        budget(deadline);before = path.lstat()
        p.require(stat.S_ISREG(before.st_mode) and before.st_nlink == 1
                  and before.st_uid == os.getuid() and stat.S_IMODE(before.st_mode) == 0o600, 'PERMISSION')
        p.require(0 <= before.st_size <= p.MAX_BYTES, 'LIMIT')
        budget(deadline)
        with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | (os.O_NONBLOCK if deadline is not None else 0)), 'rb') as stream:
            opened = os.fstat(stream.fileno())
            p.require((opened.st_dev, opened.st_ino) == (before.st_dev, before.st_ino)
                and stat.S_ISREG(opened.st_mode) and opened.st_nlink==1
                and opened.st_uid==os.getuid() and stat.S_IMODE(opened.st_mode)==0o600, 'PATH')
            budget(deadline);raw = stream.read(p.MAX_BYTES + 1); after = os.fstat(stream.fileno())
        current = path.lstat()
        p.require((opened.st_dev, opened.st_ino, opened.st_size, opened.st_mtime_ns, opened.st_nlink, opened.st_mode)
                  == (after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns, after.st_nlink, after.st_mode)
                  and (current.st_dev, current.st_ino) == (opened.st_dev, opened.st_ino), 'IO')
    except p.ProtocolError: raise
    except OSError: raise p.ProtocolError('IO') from None
    p.require(0 <= len(raw) <= p.MAX_BYTES, 'LIMIT');budget(deadline)
    return raw

def _json(raw):
    try: result = json.loads(raw, object_pairs_hook=p._pairs, parse_constant=p._nonfinite)
    except (ValueError, UnicodeError, RecursionError): raise p.ProtocolError('JSON_INVALID') from None
    p.json_value(result); p.require(p.canonical(result) == raw, 'VALUE')
    return result

def read_stage(root, stage, *, expected_ref=False,deadline=None):
    budget(deadline);p.enum(stage, STAGES); base, names = paths(root); directory(root,deadline=deadline);budget(deadline)
    if expected_ref is not False:
        p.validate_record('ArtifactRef', expected_ref)
        p.require(expected_ref['path'] == str(names[stage]), 'PATH')
    raw = _raw(names[stage], base=base,deadline=deadline);budget(deadline)
    ref = {'path': str(names[stage]), 'sha256': p.digest(raw)}
    if expected_ref is not False: p.require(ref == expected_ref, 'HASH')
    value=_json(raw);budget(deadline);return value, ref


def _write(path, raw, *, base, guard=None, reserve=None,deadline=None):
    p.validate_root(base,deadline=deadline); p.require(path.parent == base and type(raw) is bytes
                                    and 0 <= len(raw) <= p.MAX_BYTES, 'PATH')
    try:
        if guard is not None: guard()
        if reserve is not None:reserve(pending_bytes=len(raw))
        budget(deadline)
        with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600), 'wb',buffering=0 if deadline is not None else -1) as stream:
            budget(deadline);offset=0
            while offset<len(raw):
                budget(deadline);count=stream.write(raw[offset:offset+1024**2]);p.integer(count,1,min(1024**2,len(raw)-offset));offset+=count
            stream.flush();budget(deadline)
            if guard is not None: guard()
            os.fsync(stream.fileno());budget(deadline)
            if guard is not None: guard()
        if guard is not None: guard()
        _fsync(base,deadline=deadline)
        if guard is not None: guard()
    except FileExistsError: raise p.ProtocolError('EXISTS') from None
    except OSError: raise p.ProtocolError('IO') from None
    p.require(_raw(path, base=base,deadline=deadline) == raw, 'IO');budget(deadline)
    return {'path': str(path), 'sha256': p.digest(raw)}


def publication_paths(root):
    base, _ = paths(root)
    return tuple(base / (root.name + '.publication-' + stage + '.json')
                 for stage in ('pending', 'failure'))


def assert_publication_clear(root,*,deadline=None):
    """Presence is a blocker, never a source of authority or a cleanup PID."""
    import witness_broker_quarantine as quarantine
    for path in (*publication_paths(root), f.ROOT / '.tmp' / quarantine.NAME):
        budget(deadline)
        try: path.lstat()
        except FileNotFoundError: continue
        except OSError: raise p.ProtocolError('IO') from None
        raise p.ProtocolError('EXISTS')
    budget(deadline)


def publish_stage(root,value,*,owner):
    _writer(owner,root,'published')
    if owner._owner_runtime is not None:
        try:
            with lock.borrowed_parent(owner):return _publish_stage(root,value,owner=owner)
        except BaseException:
            __import__('witness_owner_publication').revoke(owner._owner_runtime._publication);raise
    with visibility(root,write=True):
        lock.retain(owner)
        return _publish_stage(root,value,owner=owner)


def _publish_stage(root, value, *, owner):
    """SOURCE-only finalization. An uncertain durable boundary stays blocked.

    The pending record precedes the visible published record. No loader may
    accept that record until pending removal and its directory fsync complete.
    An expired postcheck restores a blocker; it never mints a published cap.
    """
    _writer(owner, root, 'published')
    p.validate_record('ParentPublishedV2', value)
    base = directory(root); pending, failure = publication_paths(root)
    # Our global Source marker deliberately remains present through final
    # publication. Only read-only loaders require it absent; writer requires
    # its genuine owner and removes it through finish_checked below.
    for blocker in publication_paths(root):
        p.require(not blocker.exists() and not blocker.is_symlink(), 'EXISTS')
    owner.guard()
    raw = p.canonical(dict(version=2, kind='next-ten-publication-inflight',
        root=str(root), binding=value['binding'], conformance=value['conformance']))
    info = None
    try:
        _write(pending, raw, base=base, guard=owner.guard,reserve=owner._storage_guard)
        state = pending.lstat(); info = (state.st_dev, state.st_ino)
        reference = _write(paths(root)[1]['published'], p.canonical(value),
                           base=base, guard=owner.guard,reserve=owner._storage_guard)
        owner.guard()
        current = pending.lstat()
        p.require((current.st_dev, current.st_ino) == info
                  and _raw(pending, base=base) == raw, 'IDENTITY')
        owner.guard(); pending.unlink(); owner.guard()
        _fsync(base); owner.guard()
        lock.validate_held(owner,deadline=owner.deadline)
        if owner._owner_runtime is not None:
            from witness_owner_publication import durable_event
            return reference,durable_event(owner,value,reference)
        # The global marker remains durable through ALL local removal/fsync
        # and deadline checks. Its checked release is the final durable step.
        published_at=owner._finish_publication_marker()
        p.require(type(published_at) is float,'TYPE')
        return reference,published_at
    except BaseException:
        # Fixed exclusive failure marker survives even if pending removal was
        # visible but could not be confirmed durable. Never remove another file.
        try: _write(failure, raw, base=base)
        except BaseException: pass
        try:
            pending.lstat()
        except FileNotFoundError:
            try: _write(pending, raw, base=base)
            except BaseException: pass
        except OSError: pass
        raise


def _writer(owner, root, stage):
    try: import witness_parent_authority as authority
    except ImportError: raise p.ProtocolError('UNSUPPORTED') from None
    validate = getattr(authority, '_validate_writer', False)
    p.require(callable(validate), 'UNSUPPORTED')
    validate(owner, root=root, stage=stage)


def write_stage(root, stage, value, *, owner):
    """Internal SOURCE-parent writer; no CLI/JSON route mints an authority."""
    p.enum(stage, STAGES); _writer(owner, root, stage)
    base = directory(root, create=True, guard=owner._storage_guard)
    return _write(paths(root)[1][stage], p.canonical(value), base=base, guard=owner._storage_guard,reserve=owner._storage_guard)


def write_raw_stage(root, stage, raw, *, owner):
    p.enum(stage,('preflight-version','preflight-info'));_writer(owner,root,stage)
    p.require(type(raw) is bytes and 0<len(raw)<=1024*1024,'LIMIT')
    return _write(paths(root)[1][stage],raw,
        base=directory(root,create=True,guard=owner._storage_guard),guard=owner._storage_guard,reserve=owner._storage_guard)


def write_sources(root, inventory, *, source_reader, owner):
    _writer(owner, root, 'sources')
    checked = engine.validate_inventory(inventory, expected_source=inventory['source'])
    p.require(set(EXTRA_SOURCE_INPUTS) <= set(checked['execution_files']), 'SOURCE')
    p.require(callable(source_reader), 'TYPE')
    total = 0
    def bounded(name):
        nonlocal total
        raw = source_reader(name)
        p.require(type(raw) is bytes, 'TYPE'); total += len(raw)
        p.require(total <= MAX_SOURCE_TOTAL, 'LIMIT')
        return raw
    files = engine.verify_bytes(checked, expected_source=checked['source'], reader=bounded)
    base = directory(root, create=True, guard=owner._storage_guard); folder = source_directory(root)
    owner._storage_guard()
    try: folder.mkdir(mode=0o700)
    except FileExistsError: raise p.ProtocolError('EXISTS') from None
    owner._storage_guard();_fsync(base);owner._storage_guard();p.validate_root(folder)
    return {name: _write(folder / f'{i:04}.source', files[name], base=folder, guard=owner._storage_guard,reserve=owner._storage_guard)
            for i, name in enumerate(sorted(files))}


def validate_before(value, *, root, expected_source, expected_epoch, identities):
    value = p.validate_record('ParentBeforeV2', value)
    import witness_disposal_policy as policy
    p.require(value['disposal_policy_sha256'] == policy.POLICY_SHA256
              == p.digest(p.canonical(policy.record())), 'SOURCE')
    p.enum(expected_epoch, ('prefixture', 'ready')); e.attempt_root(root)
    if expected_epoch=='prefixture':p.require(value['prior_origin'] is None,'BINDING')
    else:p.require(value['prior_origin']['path']==str(paths(root)[1]['prior-origin']),'PATH')
    p.require(value['root'] == str(root) and value['epoch'] == expected_epoch
              and value['expected_source'] == p.validate_record('Source', expected_source)
              and value['binding']['source'] == expected_source, 'BINDING')
    expected = value['expected_installed']
    p.exact(expected, ('epoch', 'identities', 'protected', 'preservation', 'observation'))
    p.require(expected['epoch'] == expected_epoch and expected['identities'] == identities
              and type(identities) is dict and bool(identities), 'IDENTITY')
    spec = epoch.validate_spec(expected['preservation'], expected_epoch=expected_epoch)
    inner = spec['original'] if expected_epoch == 'prefixture' else spec
    binding = value['binding']; protected = expected['protected']; observed = expected['observation']
    p.exact(protected, ('ids', 'containers', 'networks', 'volumes'))
    p.exact(protected['ids'], ('containers', 'networks', 'volumes'))
    for kind in ('containers', 'networks', 'volumes'):
        ids = protected['ids'][kind]
        p.require(type(ids) is list and ids == sorted(set(ids))
                  and type(protected[kind]) is dict and set(protected[kind]) == set(ids), 'IDENTITY')
    p.require(binding['installed_identity_sha256'] == inner['identities_sha256']
              == p.digest(p.canonical(identities))
              and binding['protected_inventory_sha256'] == p.digest(p.canonical(protected)), 'BINDING')
    p.exact(observed, ('identities', 'protected', 'preservation', 'window') if expected_epoch == 'ready'
            else ('identities', 'protected', 'preservation'))
    p.require(observed['identities'] == identities and observed['protected'] == protected, 'IDENTITY')
    keys = ('journal_sha256', 'identities_sha256', 'protected_sha256', 'completion_sha256', 'registry_sha256')
    actual = {key: inner[key] for key in keys} if expected_epoch == 'ready' else {
        'journal_sha256': inner['journal_sha256'], 'identities_sha256': inner['identities_sha256'],
        'protected_sha256': p.digest(p.canonical(protected))}
    p.require(observed['preservation'] == actual, 'HASH')
    if expected_epoch == 'ready':
        p.require(observed['window'] == binding['challenge'] and inner['source'] == expected_source, 'BINDING')
    p.require(value['creation_label'] != binding['challenge'], 'BINDING')
    p.require((p._time(value['deadline_at']) - p._time(value['prepared_at'])).total_seconds()
              == f.ATTEMPT_SECONDS and p._time(value['prepared_at'])
              <=p._time(value['preparation_completed_at'])<p._time(value['deadline_at']), 'LIMIT')
    from witness_parent_owner_records import stage_ref
    stage_ref(value['owner_launch'],root=root,stage='owner-launch')
    stage_ref(value['owner_handoff'],root=root,stage='owner-handoff')
    p.require(value['owner_nonce']!=value['creation_label'],'BINDING')
    p.require(value['engine_id'] == engine.ENGINE_ID, 'SOURCE')
    base, names = paths(root)
    p.require(value['preflight']['path']==str(names['preflight']),'PATH')
    p.require(value['execution_inventory']['path'] == str(names['inventory']), 'PATH')
    p.require(type(value['source_refs']) is dict and bool(value['source_refs']), 'SOURCE')
    for name in value['source_refs']: engine.public_path(name)
    for i, name in enumerate(sorted(value['source_refs'])):
        ref = p.validate_record('ArtifactRef', value['source_refs'][name])
        p.require(ref['path'] == str(source_directory(root) / f'{i:04}.source'), 'PATH')
    return value


def load(root, witness_ref, *, expected_source, expected_epoch, identities, current_engine_source_reader,deadline=None):
    budget(deadline)
    with visibility(root,write=False,deadline=deadline):
        value=_load(root,witness_ref,expected_source=expected_source,expected_epoch=expected_epoch,
            identities=identities,current_engine_source_reader=current_engine_source_reader,deadline=deadline)
    budget(deadline);return value


def load_for_c4(root,witness_ref,*,c4,expected_source,expected_epoch,identities,current_engine_source_reader,deadline=None):
    import witness_c4_read as custody
    custody.validate(c4);budget(deadline);deadline=c4.deadline if deadline is None else min(deadline,c4.deadline);custody._assert_clear(root,c4,deadline=deadline)
    result=_load(root,witness_ref,expected_source=expected_source,expected_epoch=expected_epoch,
        identities=identities,current_engine_source_reader=current_engine_source_reader,c4=c4,deadline=deadline)
    custody._assert_clear(root,c4,deadline=deadline);budget(deadline);return result


def _load(root, witness_ref, *, expected_source, expected_epoch, identities, current_engine_source_reader,private=None,c4=None,deadline=None):
    """Read independent parent records only; no candidate supplies a baseline.

    A returned store graph is not an execution verdict. The consumer MUST run
    complete replay_v2 before admitting any schema/type/Auth/browser operation.
    """
    e.attempt_root(root); p.validate_record('ArtifactRef', witness_ref)
    p.require(witness_ref['path'] == str(root / 'conformance.json'), 'PATH')
    budget(deadline)
    p.require(private is None or c4 is None,'BINDING')
    if c4 is not None:__import__('witness_c4_read')._assert_clear(root,c4,deadline=deadline)
    elif private is None:assert_publication_clear(root,deadline=deadline)
    else:__import__('witness_origin_private')._assert_private_clear(root,private,scope_deadline=deadline)
    published, published_ref = read_stage(root, 'published',deadline=deadline)
    published = p.validate_record('ParentPublishedV2', published)
    p.require(published['root'] == str(root) and published['epoch'] == expected_epoch
              and published['conformance'] == witness_ref, 'BINDING')
    before, before_ref = read_stage(root, 'before', expected_ref=published['before'],deadline=deadline)
    before = validate_before(before, root=root, expected_source=expected_source,
                             expected_epoch=expected_epoch, identities=identities)
    import witness_parent_preflight as preflight
    observed,_=read_stage(root,'preflight',expected_ref=before['preflight'],deadline=deadline)
    def read(ref,base,limit):
        budget(deadline);raw=p.read_ref(ref,root=base,limit=limit,deadline=deadline);budget(deadline);return raw
    preflight.validate(observed,root=root,binding=before['binding'],
        reader=lambda ref:read(ref,paths(root)[0],p.MAX_BYTES))
    p.require(p._time(before['prepared_at'])<=p._time(observed['observed_at'])
        <=p._time(before['preparation_completed_at']),'VALUE')
    p.validate_binding(published['binding'], before['binding'])
    p.require(published['execution_inventory'] == before['execution_inventory'], 'HASH')
    inventory, inventory_ref = read_stage(root, 'inventory', expected_ref=before['execution_inventory'],deadline=deadline)
    inventory = engine.compatible(inventory, expected_source=expected_source,
                                  current_reader=current_engine_source_reader,deadline=deadline)
    p.require(set(inventory['execution_files']) == set(before['source_refs'])
              and set(EXTRA_SOURCE_INPUTS) <= set(before['source_refs']), 'SOURCE')
    budget(deadline);folder = source_directory(root); p.validate_root(folder,deadline=deadline);budget(deadline); total = 0; files = {}
    for name, ref in before['source_refs'].items():
        # All public names and fixed index-based paths were checked above.
        raw = read(ref,folder,p.MAX_BYTES); total += len(raw)
        p.require(total <= MAX_SOURCE_TOTAL, 'LIMIT'); files[name] = raw
    owner_launch,owner_launch_ref=read_stage(root,'owner-launch',expected_ref=before['owner_launch'],deadline=deadline)
    owner_handoff,owner_handoff_ref=read_stage(root,'owner-handoff',expected_ref=before['owner_handoff'],deadline=deadline)
    owner_bootstrap,_=read_stage(root,'owner-bootstrap',expected_ref=owner_handoff['ack'],deadline=deadline)
    owner_preflight,_=read_stage(root,'owner-preflight',expected_ref=owner_launch['preflight'],deadline=deadline)
    reader = engine.SourceReaderV2(inventory, files=files, parent_before=before, parent_before_ref=before_ref,
        owner_evidence=dict(launch=owner_launch,launch_ref=owner_launch_ref,bootstrap=owner_bootstrap,
            handoff=owner_handoff,handoff_ref=owner_handoff_ref,preflight=owner_preflight,uid=os.getuid()))
    for stage in ('created', 'identity', 'checkpoint'):
        read_stage(root, stage, expected_ref=published[stage],deadline=deadline)
    p.require(p._time(before['prepared_at']) <= p._time(published['published_at'])
              <= p._time(before['deadline_at']), 'VALUE')
    __import__('witness_owner_graph').load(root,before=before,before_ref=before_ref,published=published,
        published_ref=published_ref,launch_value=owner_launch,launch_ref=owner_launch_ref,deadline=deadline)
    if c4 is not None:__import__('witness_c4_read')._assert_clear(root,c4,deadline=deadline)
    budget(deadline);return {'before': before, 'before_ref': before_ref, 'published': published,
            'published_ref': published_ref, 'inventory_ref': inventory_ref, 'source_reader': reader}


def load_private(root,witness_ref,*,private,expected_source,expected_epoch,identities,current_engine_source_reader,deadline=None):
    import witness_origin_private as origin
    origin._assert_private_clear(root,private,scope_deadline=deadline)
    value=_load(root,witness_ref,private=private,expected_source=expected_source,
        expected_epoch=expected_epoch,identities=identities,current_engine_source_reader=current_engine_source_reader,deadline=deadline)
    origin._assert_private_clear(root,private,scope_deadline=deadline);budget(deadline);return value
