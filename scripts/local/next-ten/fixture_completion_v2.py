"""Explicit v2 completion capability. No legacy fallback or implicit CLI entry."""
from copy import deepcopy
from dataclasses import dataclass
import json
import os
from pathlib import Path
import stat
import witness_commands as commands
import witness_original as original
import witness_protocol as p
import witness_ready_sql as ready_sql
import fixture_completion_v2_contract as contract

SOURCE_FILES = ('scripts/local/next-ten/fixture_completion_v2.py', *original.SOURCE_FILES,
                *contract.SOURCE_FILES)
NAMES = ('origin.json','origin-binding.json','intent.json','original.private',
         'stage-1.json','stage-2.json','stage-3.json','confirmed.json')


@dataclass(frozen=True)
class CompletionAuthority:
    """Only reviewed SOURCE code constructs these root capabilities.

    admit() replays W0/check and returns trusted prerequisites. guard() verifies
    current source/ownership/protected facts and the actual exclusive lifetime.
    capture(driver,name,sql) must durably bind actual command completion, exact
    input and parsed result, returning (result, actual command ArtifactRef).
    No marker-only adapter is provided. Private journal access and fsync remain
    explicit, so pure tests never open the real fixed paths.
    """
    admit: object
    guard: object
    capture: object
    read_journal: object
    sync_journal: object
    source_hashes: object
    origin_bundle: object
    target: commands.Target

    def __post_init__(self):
        p.require(all(callable(value) for value in (self.admit, self.guard, self.capture,
            self.read_journal, self.sync_journal, self.source_hashes,self.origin_bundle)), 'TYPE')
        p.require(type(self.target) is commands.Target, 'TYPE')


class FixedStore:
    """Fresh fixed private folder; any prior attempt refuses, including failure."""
    def __init__(self,*,deadline=None):
        p.read_budget(deadline);self.deadline=deadline
        self.root = original.completion_module().f.p.WORK / 'fixture-completion-v2'

    def _root(self):
        p.read_budget(self.deadline)
        if self.deadline is not None:p.validate_root(self.root,deadline=self.deadline)
        info = self.root.lstat()
        p.require(stat.S_ISDIR(info.st_mode) and stat.S_IMODE(info.st_mode) == 0o700
                  and info.st_uid == os.getuid(), 'PERMISSION')
        p.read_budget(self.deadline);return self.root

    def begin(self):
        # Validate the complete existing parent chain before the first write.
        p.validate_root(self.root.parent)
        self.root.mkdir(mode=0o700)
        self._sync(self.root.parent)

    @staticmethod
    def _sync(path):
        fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try: os.fsync(fd)
        finally: os.close(fd)

    def write(self, name, raw):
        p.enum(name, NAMES); self._root()
        p.require(type(raw) is bytes and 0 < len(raw) <= 2*1024*1024, 'LIMIT')
        fd = os.open(self.root/name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        with os.fdopen(fd, 'wb') as stream:
            stream.write(raw); stream.flush(); os.fsync(stream.fileno())
        self._sync(self.root)
        p.require(self.read(name) == raw, 'IO')

    def read(self, name):
        p.enum(name, NAMES); self._root()
        path = self.root/name; before = path.lstat()
        p.require(stat.S_ISREG(before.st_mode) and before.st_nlink == 1
                  and stat.S_IMODE(before.st_mode) == 0o600 and before.st_uid == os.getuid(), 'PERMISSION')
        p.read_budget(self.deadline);fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | (os.O_NONBLOCK if self.deadline is not None else 0))
        with os.fdopen(fd, 'rb') as stream:
            opened = os.fstat(stream.fileno());p.require(stat.S_ISREG(opened.st_mode) and opened.st_nlink==1
                and opened.st_uid==os.getuid() and stat.S_IMODE(opened.st_mode)==0o600
                and (opened.st_dev,opened.st_ino)==(before.st_dev,before.st_ino),'IDENTITY')
            p.read_budget(self.deadline);raw = stream.read(2*1024*1024+1); after = os.fstat(stream.fileno())
        p.require((before.st_dev,before.st_ino) == (opened.st_dev,opened.st_ino)
                  and (opened.st_size,opened.st_mtime_ns,opened.st_nlink,opened.st_mode)
                  == (after.st_size,after.st_mtime_ns,after.st_nlink,after.st_mode)
                  and len(raw) <= 2*1024*1024, 'IO')
        p.read_budget(self.deadline);return raw


def snapshot_input(users, expected, *, target,deadline=None,source_reader=None):
    """The same fixed snapshot as witness capture, in Fixture.sql's envelope.

    The original SQL executor owns a single transaction. It returns exactly one
    bounded base64 result; no nested transaction or early rollback is inserted.
    """
    if source_reader is None:
        body=ready_sql.snapshot_input(users_value=users,expected=expected,target=target,
            **({} if deadline is None else dict(deadline=deadline))).decode()
    else:
        p.read_budget(deadline)
        body=ready_sql.snapshot_input_for_source(users_value=users,expected=expected,target=target,
            source_reader=source_reader).decode();p.read_budget(deadline)
    start = 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;\n'
    p.require(body.startswith(start) and body.endswith('ROLLBACK;\n'), 'SOURCE')
    body = body[len(start):-len('ROLLBACK;\n')]
    marker = "SELECT json_build_object('version',2,'epoch','ready',"
    p.require(body.count(marker) == 1 and body.endswith(';\n'), 'SOURCE')
    before, expression = body.split(marker)
    expression = marker[len('SELECT '):] + expression[:-2]
    result=('set transaction isolation level repeatable read read only;\n' + before + "SELECT 'NEXT_TEN_FIXTURE='||"
            "replace(encode(convert_to((" + expression + ")::text,'UTF8'),'base64'),E'\\n','');\n")
    p.read_budget(deadline);return result


def source_dependencies_for_source(source_reader,*,deadline=None):
    """Exact Source-fixed equivalent of Fixture.source_dependencies; no glob/IO."""
    names=('scripts/local/next-ten-fixture.py','scripts/local/next-ten/fixture_seed.sql',
        'scripts/local/next-ten/fixture_binding.py','scripts/local/next-ten/fixture_protocol.py',
        *commands.UP_PATHS,*("scripts/local/next-ten/"+name for name in
        ('fixture_cases.py','fixture_cases_helpers.sql','fixture_cases_c10.sql','fixture_cases_validate.sql')))
    p.require(callable(source_reader),'TYPE');result={}
    for name in names:
        p.read_budget(deadline);raw=source_reader(name);p.read_budget(deadline)
        p.require(type(raw) is bytes and len(raw)<=p.MAX_BYTES,'SOURCE');result[name]=p.digest(raw)
    return result


def compile_stage(name, original_state, spec, registry, target,*,deadline=None,source_reader=None):
    """Pure SOURCE program; no SQL, command or module supplied by an artifact."""
    p.read_budget(deadline);p.enum(name, contract.STAGES); spec = original.validate_spec(spec)
    c = original.completion_module(); f = c.f
    p.require(type(original_state) is dict and type(original_state.get('users')) is dict, 'TYPE')
    admitted_users = {role:{key:user.get(key) for key in ('id','email')}
        for role,user in original_state['users'].items()}
    p.require(admitted_users == spec['users'] and type(original_state.get('runId')) is str
        and all(user['email'].endswith('@'+original_state['runId']+'.terroir.test')
                for user in spec['users'].values()), 'IDENTITY')
    expected = {key:spec['expected'][key] for key in ('schema_sha256','public_schema_sha256')}
    guard = commands.target_guard(target).decode()
    preserved = (c.private_schema.sql(spec['expected']['schema_sha256'])
                 + c.auth.sql(original_state['users'],spec['expected']['auth_sha256']))
    if source_reader is None:
        def empty():return c.empty_sql(**({} if deadline is None else dict(deadline=deadline)))
        public=c.schema_sql(spec['expected']['public_schema_sha256'])
    else:
        import witness_preservation_sql as fixed
        def empty():return fixed.empty_sql(source_reader)
        public=fixed.public_schema_sql(spec['expected']['public_schema_sha256'])
    if name in ('identity-before','ready-readback'):
        result=snapshot_input(spec['users'],expected,target=target,deadline=deadline,source_reader=source_reader).encode();p.read_budget(deadline);return result
    if name == 'empty-readback':
        body = ('set local transaction_read_only=on;\n'+guard+empty()
            +public+preserved
            +f.result_sql({'unchanged':True}))
    elif name == 'canonical-seed':
        seed_input = {'runId':original_state['runId'],
                      'users':{role:user['id'] for role,user in spec['users'].items()}}
        seed=f.p.regular(f.SEED,**({} if deadline is None else dict(deadline=deadline))) if source_reader is None else source_reader(str(f.SEED.relative_to(f.p.ROOT)))
        p.require(type(seed) is bytes and len(seed)<=p.MAX_BYTES,'SOURCE')
        body = (guard+empty()+public+preserved
            +"select set_config('terroir.next_ten.seed',"+f.literal(f.encoded(seed_input).decode())+",false);\n"
            +seed.decode()+'\n'+preserved)
    else:
        f.validate_registry(registry,original_state)
        common = f.fixture_common(registry,'permitted')
        body = (guard+c.private_schema.sql(spec['expected']['schema_sha256'])
            +f.protocol.validation(f.binding,common)+f.protocol.attacks(f.binding,common)
            +f.protocol.validation(f.binding,common)+preserved+f.result_sql({'validated':True}))
    result=body.encode();p.require(0<len(result)<=1024*1024,'LIMIT');p.read_budget(deadline);return result


def complete(driver, *, authority, store=None,deadline=None):
    """Root-only invocation; pure tests supply all IO and stage capabilities."""
    p.read_budget(deadline);p.require(type(authority) is CompletionAuthority, 'TYPE')
    expected = contract.prerequisites(authority.admit())
    c = original.completion_module(); f = c.f
    owned = driver.guard(); dependencies = f.source_dependencies(**({} if deadline is None else dict(deadline=deadline)))
    raw = authority.read_journal()
    state = c.original_state(raw, owned, dependencies,**({} if deadline is None else dict(deadline=deadline)))
    trial, proof_receipts = c.proofs(state, raw, owned, dependencies,**({} if deadline is None else dict(deadline=deadline)))
    spec = expected['original']
    p.require(p.digest(raw) == spec['journal_sha256']
              and p.digest(p.canonical(owned['identities'])) == spec['identities_sha256']
              and {key: trial[key] for key in ('schema_sha256','public_schema_sha256')}
              == {key: spec['expected'][key] for key in ('schema_sha256','public_schema_sha256')}
              and trial['retained_auth_sha256'] == spec['expected']['auth_sha256'], 'HASH')
    sources = authority.source_hashes(); p.require(sources == expected['completion_sources'], 'SOURCE')
    store = FixedStore(deadline=deadline) if store is None else store
    origin=contract.origin_bundle(authority.origin_bundle(),expected=expected,root=store.root)
    retained = {}; driver.raw = raw
    def guard():
        p.read_budget(deadline);live = authority.guard()
        p.exact(live, ('source', 'identities', 'protected_sha256'))
        p.require(p.canonical(live['source']) == p.canonical(expected['source'])
                  and p.canonical(live['identities']) == p.canonical(owned['identities'])
                  and live['protected_sha256'] == expected['protected_sha256'], 'IDENTITY')
        p.require(driver.guard()['identities'] == owned['identities']
                  and authority.source_hashes() == sources and f.source_dependencies(**({} if deadline is None else dict(deadline=deadline))) == dependencies
                  and authority.read_journal() == driver.raw, 'SOURCE')
        current_trial,current_receipts=c.proofs(state,raw,owned,dependencies,**({} if deadline is None else dict(deadline=deadline)))
        p.require(p.canonical([current_trial,current_receipts])
                  == p.canonical([trial,proof_receipts]), 'HASH')
        for name, body in retained.items():p.read_budget(deadline);p.require(store.read(name) == body, 'HASH')
        p.read_budget(deadline)
    guard()
    record = {'version':2,'kind':contract.KIND,'phase':'intent','project':f.p.PROJECT,
        'run_id':state['runId'],'prerequisites':expected,'completion_sources':sources,
        'original_journal_sha256':p.digest(raw),'ready_journal_sha256':None,
        'registry_sha256':None,'snapshots':[],'stages':[]}
    contract.validate(record, expected=expected)
    store.begin()
    def retain(name, value):
        body = value if type(value) is bytes else p.canonical(value)
        store.write(name, body); retained[name] = body
    retain('origin-binding.json',origin['binding_text'].encode());retain('origin.json',origin)
    retain('intent.json', record); retain('original.private', raw); guard()
    def capture(name, registry=None):
        body = compile_stage(name,state,spec,registry,authority.target,deadline=deadline)
        guard(); result, reference = authority.capture(driver, name, body)
        p.require(type(result) is dict, 'TYPE'); p.validate_record('ArtifactRef', reference)
        guard()
        return result, {'name':name,'input_sha256':p.digest(body),
                        'result_sha256':p.digest(p.canonical(result)),'command':reference}
    schema_expected = {key:spec['expected'][key] for key in ('schema_sha256','public_schema_sha256')}
    result, first = capture('empty-readback')
    p.require(p.canonical(result) == p.canonical({'unchanged':True}), 'VALUE')
    record['stages'].append(first)
    observed, first = capture('identity-before')
    observed = ready_sql.snapshot_result(p.canonical(observed), expected=schema_expected)
    p.require(observed['history_sha256'] == expected['history_sha256'], 'HASH')
    p.require(observed['auth']['sha256'] == spec['expected']['auth_sha256'], 'HASH')
    record['snapshots'].append(observed); record['stages'].append(first)
    value = deepcopy(state); value.update(phase='seeding_repair',sourceDependencies=dependencies)
    guard(); driver.save(value); authority.sync_journal(); guard()
    record['phase'] = 'seeding_repair'; retain('stage-1.json',record)
    registry, stage = capture('canonical-seed'); f.validate_registry(registry,value)
    record['stages'].append(stage); value.update(phase='validating',registry=registry)
    guard(); driver.save(value); authority.sync_journal(); guard()
    record['phase'] = 'validating'; retain('stage-2.json',record)
    result, stage = capture('authority-validation',registry)
    p.require(p.canonical(result) == p.canonical({'validated':True}), 'VALUE')
    record['stages'].append(stage)
    observed, stage = capture('ready-readback')
    observed = ready_sql.snapshot_result(p.canonical(observed),expected=schema_expected)
    p.require(observed['history_sha256'] == expected['history_sha256']
              and observed['identity_sha256'] == record['snapshots'][0]['identity_sha256'], 'HASH')
    p.require(observed['auth'] == record['snapshots'][0]['auth'], 'HASH')
    record['snapshots'].append(observed); record['stages'].append(stage)
    retain('stage-3.json',record); guard()
    p.require(value['users'] == state['users'], 'IDENTITY')
    value['phase'] = 'ready'; driver.save(value); authority.sync_journal(); guard()
    record.update(phase='confirmed',ready_journal_sha256=p.digest(driver.raw),
                  registry_sha256=p.digest(p.canonical(registry)))
    contract.ready_state(driver.raw,receipt=record,expected=expected,identities=owned['identities'],registry_validator=f.validate_registry)
    retain('confirmed.json',record); guard()
    result=contract.validate(record,expected=expected,confirmed=True);p.read_budget(deadline);return result
