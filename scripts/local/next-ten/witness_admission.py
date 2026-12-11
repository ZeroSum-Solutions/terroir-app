"""Strict v2 schema admission and retained-origin graph replay; no IO on import."""
from copy import deepcopy
import importlib
import re
import math
import time
from pathlib import Path
import witness_commands as commands
import witness_protocol as p

SOURCE_FILES=('scripts/local/next-ten/witness_admission.py','scripts/local/next-ten/witness_entry_fresh.py',
 'scripts/local/next-ten/witness_entry_environment.py','scripts/local/next-ten/witness_entry_policy.py',
 'scripts/local/next-ten/witness_epoch.py','scripts/local/next-ten/types_evidence.py',
 'scripts/local/next-ten/types_transition.py','scripts/local/next-ten/fixture_completion_v2_contract.py')
KIND='next-ten-schema-witness-admission'
ROUTE='PRESENTLAYOUTCONFORMANCE'
PROJECT='terroir-next-ten-20261014'
PURPOSES=('types','completion','bootstrap','fixture','auth','browser')


def decode(raw,*,limit=1024*1024):
    p.integer(limit,1,p.MAX_BYTES)
    p.require(type(raw) is bytes and 0<len(raw)<=limit,'LIMIT')
    import json
    try:value=json.loads(raw,object_pairs_hook=p._pairs,parse_constant=p._nonfinite)
    except (ValueError,UnicodeError,RecursionError):raise p.ProtocolError('JSON_INVALID') from None
    p.json_value(value);return value


def binding(value,*,source,identities,migrations,purpose):
    """Purpose is a SOURCE call-site constant, never a field in the binding."""
    p.enum(purpose,PURPOSES)
    p.exact(value,('version','kind','route','epoch','project','source','identities',
                   'migrations','schema_sha256','witness'))
    p.require(type(value['version']) is int and value['version']==2
        and value['kind']==KIND and value['route']==ROUTE and value['project']==PROJECT,'TYPE')
    p.enum(value['epoch'],('prefixture','ready'))
    p.require(p.validate_record('Source',value['source'])==p.validate_record('Source',source),'SOURCE')
    p.require(type(identities) is dict and bool(identities)
        and p.canonical(value['identities'])==p.canonical(identities),'IDENTITY')
    expected=(*commands.f.FOUNDATION_PATHS,*commands.UP_PATHS)
    p.require(type(migrations) is list and len(migrations)==len(expected)==140,'SOURCE')
    for row,path in zip(migrations,expected):p._migration(row);p.require(row['path']==path,'SOURCE')
    p.require(value['migrations']==migrations,'SOURCE')
    p.hex_value(value['schema_sha256']);p.validate_record('ArtifactRef',value['witness'])
    if purpose in ('auth','browser'):p.require(value['epoch']=='ready','UNSUPPORTED')
    if purpose=='completion':p.require(value['epoch']=='prefixture','UNSUPPORTED')
    return deepcopy(value)


def witness_root(ref):
    """Only new witness attempt roots, before any stat/read of the artifact."""
    p.validate_record('ArtifactRef',ref);path=Path(ref['path']);root=path.parent
    p.require(root.parent==commands.f.ROOT/'.tmp'
        and re.fullmatch(r'w-[0-9a-f]{16}',root.name) is not None
        and path.name=='conformance.json','PATH')
    return root


def replay(value,*,expected_source,expected_installed,expected_legacy,source_reader,reader,deadline=None):
    """Never convert a v1 record or fall back when v2 replay is unavailable."""
    import witness_proof
    actual=getattr(witness_proof,'replay_v2',None)
    p.require(callable(actual),'UNSUPPORTED')
    root=witness_root(value['witness']);raw=reader(value['witness'])
    p.require(type(raw) is bytes and p.digest(raw)==value['witness']['sha256'],'HASH')
    record=decode(raw)
    p.require(type(record) is dict and type(record.get('version')) is int
        and record['version']==2 and record.get('kind')=='next-ten-witness-schema-conformance-v2'
        and record.get('epoch')==value['epoch'],'TYPE')
    result=actual(record,root=root,expected_source=expected_source,
        expected_installed=expected_installed,expected_legacy=expected_legacy,
        source_reader=source_reader,expected_epoch=value['epoch'],deadline=deadline)
    p.require(type(result) is dict,'TYPE')
    return deepcopy(result)


def _body(ref,reader):
    p.validate_record('ArtifactRef',ref);raw=reader(ref)
    p.require(type(raw) is bytes and 0<len(raw)<=p.MAX_BYTES and p.digest(raw)==ref['sha256'],'HASH')
    return raw


def migration_bytes(value,source_reader):
    """Exact historical Source bytes, not a caller's self-declared hash list."""
    rows=value['migrations'];names=(*commands.f.FOUNDATION_PATHS,*commands.UP_PATHS)
    p.require(type(rows) is list and len(rows)==len(names),'SOURCE')
    for row,name in zip(rows,names):p._migration(row);p.require(row['path']==name,'SOURCE')
    for row in rows:
        raw=source_reader(row['path'])
        p.require(type(raw) is bytes and 0<len(raw)<=p.MAX_BYTES and p.digest(raw)==row['sha256'],'SOURCE')


def preservation_summary(tagged,*,epoch,public_sha256,raw):
    """Only extract facts AFTER full replay; this does not grant graph authority."""
    import witness_epoch
    tagged=witness_epoch.validate_spec(tagged,expected_epoch=epoch)
    spec=tagged['original'] if epoch=='prefixture' else tagged
    p.require(public_sha256==spec['expected']['public_schema_sha256'],'HASH')
    # Never call filesystem-dependent legacy parsers for historical commands.
    result=decode(raw);history=p.hex_value(result['history_sha256'])
    if epoch=='prefixture':
        p.exact(result,('auth_sha256','history_sha256'))
        p.require(result['auth_sha256']==spec['expected']['auth_sha256'],'HASH')
    else:p.require(history==spec['expected']['history_sha256'],'HASH')
    return spec,history


def registered(value,*,source,identities,source_reader,reader,deadline=None):
    return _registered(value,source=source,identities=identities,source_reader=source_reader,reader=reader,deadline=deadline)


def registered_for_opening(opening,value,*,role,source,identities,source_reader,reader,deadline=None):
    import witness_opening_read as custody
    custody.guard(opening);p.enum(role,('current_binding','w0','types_write'))
    p.require(source==opening.source if role=='current_binding' else True,'SOURCE')
    p.require(identities==opening.identities,'IDENTITY')
    result=_registered(value,source=source,identities=identities,source_reader=source_reader,
        reader=reader,deadline=opening.deadline if deadline is None else min(deadline,opening.deadline))
    __import__('witness_entry_fresh').verify_registration(opening,result['cap'],role=role,installed_target=result['target'],
        deadline=opening.deadline if deadline is None else min(deadline,opening.deadline))
    custody.guard(opening);return result


def _registered(value,*,source,identities,source_reader,reader,private=None,deadline=None):
    """Only the real fixed Root reader may return a historical authority cap."""
    if private is not None:
        bound=__import__('witness_origin_private').deadline(private)
        deadline=bound if deadline is None else min(deadline,bound)
    source_reader=_budget_reader(source_reader,deadline);reader=_budget_reader(reader,deadline)
    value=binding(value,source=source,identities=identities,migrations=value['migrations'],purpose='types')
    witness_root(value['witness'])
    try:authority=importlib.import_module('witness_parent_authority')
    except ModuleNotFoundError as error:
        if error.name=='witness_parent_authority':raise p.ProtocolError('UNSUPPORTED') from None
        raise
    load=getattr(authority,'load_registered',None);cls=getattr(authority,'RegisteredWitness',None)
    p.require(callable(load) and isinstance(cls,type),'UNSUPPORTED')
    args=dict(expected_source=source,expected_epoch=value['epoch'],identities=identities,current_engine_source_reader=source_reader)
    cap=(load(value['witness'],deadline=deadline,**args) if private is None else
        __import__('witness_origin_private').load_registered(private,value['witness'],deadline=deadline,**args))
    p.require(type(cap) is cls,'BINDING')
    p.require(cap.root==witness_root(value['witness']) and cap.record_ref==value['witness']
        and cap.expected_source==source and cap.expected_installed['epoch']==value['epoch']
        and cap.expected_installed['identities']==identities
        and callable(cap.source_reader),'BINDING')
    for ref in (cap.before_ref,cap.published_ref,cap.checkpoint_ref):p.validate_record('ArtifactRef',ref)
    # load_registered authenticates retained parent metadata and exact current
    # engine compatibility. Never swap the current reader for historical bytes.
    raw=_body(cap.record_ref,reader);record=decode(raw)
    p.require(record==cap.record and record.get('source')==source,'SOURCE')
    report=replay(value,expected_source=source,expected_installed=cap.expected_installed,
        expected_legacy=cap.expected_legacy,source_reader=cap.source_reader,reader=reader,
        deadline=deadline)
    p.exact(report,('record','coverage','comparison','epoch','installed'))
    p.require(report['record']==record and report['epoch']==value['epoch']
        and record['migrations']==value['migrations'],'BINDING');migration_bytes(value,_budget_reader(cap.source_reader,deadline))
    installed=report['installed']
    p.exact(installed,('system_identifier','history_sha256','identity_receipt','preservation_receipt',
        'preservation_spec','protected','protected_source','parent_before'))
    p.require(installed['preservation_spec']==cap.expected_installed['preservation']
        and installed['protected']==cap.expected_installed['protected']
        and installed['protected_source']=='retained-root-before' and installed['parent_before']==cap.before_ref,'BINDING')
    before=decode(_body(record['installed_before'],reader))
    p.require(installed['identity_receipt']==before['identity']
        and installed['preservation_receipt']==before['preservation'],'BINDING')
    target=commands.Target(installed['system_identifier'])
    command=decode(_body(installed['preservation_receipt'],reader));preserved=_body(command['stdout'],reader)
    spec,history=preservation_summary(installed['preservation_spec'],epoch=value['epoch'],
        public_sha256=value['schema_sha256'],raw=preserved)
    p.require(history==installed['history_sha256'],'HASH')
    index=decode(_body(record['captured_application'],reader))
    launch=decode(_body(index['controller_launch'],reader));wait=decode(_body(index['controller_wait'],reader))
    p._time(launch['started_at']);p._time(wait['completed_at'])
    _budget(deadline)
    return dict(cap=cap,report=report,spec=spec,target=target,history_sha256=history,
        protected=deepcopy(cap.expected_installed['protected']),started_at=launch['started_at'],
        completed_at=wait['completed_at'])


def verify_origin(bundle,*,expected,identities,target,source_reader,reader,deadline=None):
    return _verify_origin(bundle,expected=expected,identities=identities,target=target,source_reader=source_reader,reader=reader,deadline=deadline)


def verify_origin_opening(opening,bundle,*,expected,identities,target,source_reader,reader,deadline=None):
    import witness_opening_read as custody
    custody.guard(opening)
    value=_verify_origin(bundle,expected=expected,identities=identities,target=target,
        source_reader=source_reader,reader=reader,opening=opening,deadline=deadline)
    custody.guard(opening);return value


def verify_origin_private(private,bundle,*,expected,identities,target,source_reader,reader,deadline=None):
    __import__('witness_origin_private').guard(private,scope_deadline=deadline)
    value=_verify_origin(bundle,expected=expected,identities=identities,target=target,source_reader=source_reader,reader=reader,private=private,deadline=deadline)
    __import__('witness_origin_private').guard(private,scope_deadline=deadline);_budget(deadline);return value


def _verify_origin(bundle,*,expected,identities,target,source_reader,reader,private=None,opening=None,deadline=None):
    """Replay SA/WA/write -> sole-types S0 -> W0/check0, without a Source bridge."""
    import fixture_completion_v2_contract as core
    import types_evidence
    import types_transition
    if private is not None:
        bound=__import__('witness_origin_private').deadline(private)
        deadline=bound if deadline is None else min(deadline,bound)
    source_reader=_budget_reader(source_reader,deadline);reader=_budget_reader(reader,deadline)
    expected=core.prerequisites(expected);root=Path(expected['origin']['path']).parent
    p.require(root==commands.f.ROOT/'.tmp/next-ten-20261014/fixture-completion-v2','PATH')
    checked=core.origin_bundle(bundle,expected=expected,root=root)
    p.require(_body(checked['binding'],reader)==checked['binding_text'].encode()
        and _body(expected['origin'],reader)==p.canonical(checked),'HASH')
    raw_binding=decode(checked['binding_text'].encode())
    value=binding(raw_binding,source=expected['source'],identities=identities,
        migrations=raw_binding['migrations'],purpose='completion')
    p.require(type(target) is commands.Target,'IDENTITY')
    args=dict(source=expected['source'],identities=identities,source_reader=source_reader,reader=reader,deadline=deadline)
    p.require(private is None or opening is None,'BINDING')
    w0=(registered_for_opening(opening,value,role='w0',**args) if opening is not None else
        (registered(value,**args) if private is None else
        __import__('witness_origin_private').registered(private,value,role='w0',**args)))
    p.require(w0['target']==target and w0['spec']==expected['original']
        and w0['history_sha256']==expected['history_sha256']
        and p.digest(p.canonical(w0['protected']))==expected['protected_sha256'],'IDENTITY')
    transition=types_transition.verify(checked['types'],source=expected['source'],
        identities=identities,reader=reader,source_reader=_budget_reader(w0['cap'].source_reader,deadline))
    write=transition['write']
    args=dict(source=checked['types']['input_source'],identities=identities,source_reader=source_reader,reader=reader,deadline=deadline)
    wa=(registered_for_opening(opening,write['binding'],role='types_write',**args) if opening is not None else
        (registered(write['binding'],**args) if private is None else
        __import__('witness_origin_private').registered(private,write['binding'],role='types_write',**args)))
    p.require(wa['target']==target and wa['spec']==w0['spec']
        and wa['history_sha256']==w0['history_sha256'] and wa['protected']==w0['protected'],'IDENTITY')
    check=types_evidence.verify(checked['check'],mode='check',source=expected['source'],
        identities=identities,binding_value=value,reader=reader)
    p.require(transition['schema_sha256']==value['schema_sha256']==write['schema_sha256']==check['schema_sha256']
        and check['witness']==checked['w0'] and write['witness']==checked['types']['write_witness']
        and check['generated_sha256']==checked['types']['generated_sha256']==transition['generated_sha256'],'HASH')
    from datetime import datetime,timezone
    stamp=lambda number:datetime.fromtimestamp(number,timezone.utc)
    p.require(p._time(wa['completed_at'])<=stamp(write['started_at'])
        and p._time(transition['completed_at'])<=p._time(w0['started_at'])
        and p._time(w0['completed_at'])<=stamp(check['started_at']),'VALUE')
    _budget(deadline)
    return dict(origin=checked,prerequisites=expected,registered=w0,check=check,transition=transition)


def completion_origin(value,*,w0,check,transition_ref,transition,completion_sources,raw_binding,root):
    """Build the future immutable bundle only from Root-verified input captures."""
    p.require(value['epoch']=='prefixture' and check['source']==value['source']
        and check['mode']=='check' and check['binding']==value and check['witness']==value['witness'],'SOURCE')
    p.require(type(raw_binding) is bytes and decode(raw_binding)==value,'HASH')
    p._source_files(completion_sources);p.validate_record('ArtifactRef',transition_ref)
    p.require(transition['source']==value['source'] and transition['path']=='src/types/database.ts','SOURCE')
    types={key:deepcopy(transition[key]) for key in ('input_source','write','write_witness','generated_sha256','path')}
    types['commit']=deepcopy(transition_ref)
    bundle=dict(version=2,kind='next-ten-fixture-origin',source=deepcopy(value['source']),
        binding=dict(path=str(root/'origin-binding.json'),sha256=p.digest(raw_binding)),
        binding_text=raw_binding.decode('utf-8'),w0=deepcopy(value['witness']),check=deepcopy(check['receipt']),types=types)
    spec=deepcopy(w0['spec'])
    expected=dict(source=deepcopy(value['source']),w0=dict(source=deepcopy(value['source']),epoch='prefixture',
        record_sha256=value['witness']['sha256'],original_sha256=p.digest(p.canonical(spec))),
        type_check=dict(source=deepcopy(value['source']),mode='check',receipt_sha256=check['receipt']['sha256'],
            actual_exit=0,witness_sha256=value['witness']['sha256']),original=spec,
        history_sha256=w0['history_sha256'],protected_sha256=p.digest(p.canonical(w0['protected'])),
        completion_sources=deepcopy(completion_sources),
        origin=dict(path=str(root/'origin.json'),sha256=p.digest(p.canonical(bundle))))
    return bundle,expected


def ready_lineage(graph,*,source,value,expected,completion):
    """Current Ready authority binds immutable completion, not an old W0 relabel."""
    import fixture_completion_v2_contract as core
    expected=core.prerequisites(expected);completion=core.validate(completion,expected=expected,confirmed=True)
    spec=graph['spec'];original=expected['original']
    p.require(graph['history_sha256']==expected['history_sha256']
        and p.digest(p.canonical(graph['protected']))==expected['protected_sha256'],'IDENTITY')
    if value['epoch']=='prefixture':
        p.require(source==expected['source'] and spec==original,'SOURCE')
    else:
        p.require(spec['source']==source and spec['origin_source']==expected['source']
            and spec['completion_sha256']==p.digest(p.canonical(completion))
            and spec['journal_sha256']==completion['ready_journal_sha256']
            and spec['registry_sha256']==completion['registry_sha256']
            and spec['identities_sha256']==original['identities_sha256']
            and spec['protected_sha256']==expected['protected_sha256'] and spec['users']==original['users'],'BINDING')
        p.require(spec['expected']==dict(schema_sha256=original['expected']['schema_sha256'],
            public_schema_sha256=original['expected']['public_schema_sha256'],
            identity_sha256=completion['snapshots'][0]['identity_sha256'],history_sha256=expected['history_sha256']),'HASH')
    p.require(value['schema_sha256']==original['expected']['public_schema_sha256'],'HASH')
    return deepcopy(completion)


def _budget_reader(reader,deadline):
    p.require(callable(reader),'TYPE')
    if deadline is None:return reader # standalone historical replay selects its own fixed computational window
    _budget(deadline)
    bound=deadline
    def bounded(value,*,deadline=bound):
        p.require(type(deadline) is float and deadline==bound,'LIMIT')
        _budget(bound);result=reader(value,deadline=bound)
        _budget(bound);return result
    return bounded


def _budget(deadline):
    if deadline is not None:
        p.require(type(deadline) is float and math.isfinite(deadline) and time.monotonic()<deadline,'LIMIT')
