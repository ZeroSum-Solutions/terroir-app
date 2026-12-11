"""SOURCE-fixed root adapters; importing this module performs no runtime IO."""
from copy import deepcopy
import json
from pathlib import Path
import signal
import time
import witness_original as original
import witness_protocol as p
import witness_ready as ready
import witness_root_platform as platform
import fixture_completion_v2 as core
import fixture_completion_v2_capture as capture
import fixture_completion_v2_contract as contract

SOURCE_FILES = ('scripts/local/next-ten/fixture_completion_v2_root.py',
    'scripts/local/next-ten-fixture-complete.py',
    'scripts/local/next-ten/schema_admission.py', 'scripts/local/next-ten/witness_admission.py',
    'scripts/local/next-ten/admission_evidence.py',
    *core.SOURCE_FILES, *capture.SOURCE_FILES, *ready.SOURCE_FILES)


def schema():
    import schema_admission
    return schema_admission


def legacy(): return original.completion_module()
def root_path(): return legacy().f.p.WORK/'fixture-completion-v2'


def source_hashes(*,deadline=None):
    c=legacy();names=set(SOURCE_FILES)|set(schema().admission_sources())
    result={}
    for name in sorted(names):
        original.budget(deadline)
        result[name]=p.digest(c.f.p.regular(c.f.p.ROOT/name,**({} if deadline is None else dict(deadline=deadline))))
        original.budget(deadline)
    return result


def read_ref(ref,*,deadline=None):
    original.budget(deadline)
    p.validate_record('ArtifactRef',ref);c=legacy();path=Path(ref['path'])
    raw=c.types.c.regular(path,c.f.p.WORK,True,limit=capture.LIMIT,**({} if deadline is None else dict(deadline=deadline)))
    p.require(p.digest(raw)==ref['sha256'],'HASH');original.budget(deadline);return raw


def _read_json(raw):
    p.require(type(raw) is bytes and len(raw)<=capture.LIMIT,'LIMIT')
    try:value=json.loads(raw,object_pairs_hook=p._pairs,parse_constant=p._nonfinite)
    except (ValueError,UnicodeError,RecursionError):raise p.ProtocolError('JSON_INVALID') from None
    p.json_value(value);return value


def verify_confirmed(record, *, expected, identities, target, reader, root=None,deadline=None,source_reader=None):
    """Pure actual-command replay, separate from a claimed confirmed marker."""
    p.read_budget(deadline);checked=contract.validate(record,expected=expected,confirmed=True,source_reader=source_reader)
    actual_reader=reader
    def reader(ref):
        p.read_budget(deadline);raw=actual_reader(ref);p.read_budget(deadline);return raw
    root=root_path() if root is None else root
    p.require(isinstance(root,Path) and type(identities) is dict,'TYPE')
    p.require(p.digest(p.canonical(identities))==expected['original']['identities_sha256'],'IDENTITY')
    origin_raw=reader(expected['origin'])
    p.require(type(origin_raw) is bytes and p.digest(origin_raw)==expected['origin']['sha256'],'HASH')
    origin=contract.origin_bundle(_read_json(origin_raw),expected=expected,root=root)
    p.require(reader(origin['binding'])==origin['binding_text'].encode(),'HASH')
    c=legacy();f=c.f
    raw=reader({'path':str(root/'original.private'),'sha256':checked['original_journal_sha256']})
    p.require(type(raw) is bytes and p.digest(raw)==checked['original_journal_sha256'],'HASH')
    dependencies=(f.source_dependencies(**({} if deadline is None else dict(deadline=deadline))) if source_reader is None
        else core.source_dependencies_for_source(source_reader,deadline=deadline))
    state=c.original_state(raw,{'identities':identities},dependencies,
        **({} if deadline is None else dict(deadline=deadline)),**({} if source_reader is None else dict(source_reader=source_reader)))
    registry=None;snapshots=[]
    for row in checked['stages']:
        p.read_budget(deadline);stage=row['name'];ref=p.validate_record('ArtifactRef',row['command'])
        p.require(ref['path']==str(root/stage/'receipt.json'),'PATH')
        body=core.compile_stage(stage,state,expected['original'],registry,target,
            **({} if deadline is None else dict(deadline=deadline)),**({} if source_reader is None else dict(source_reader=source_reader)))
        receipt_raw=reader(ref);p.require(p.digest(receipt_raw)==ref['sha256'],'HASH')
        result=capture.validate(_read_json(receipt_raw),stage=stage,body=body,root=root,
            source=expected['source'],target=target,reader=reader,
            prerequisites_sha256=p.digest(p.canonical(expected)))
        p.require(row['input_sha256']==p.digest(body)
                  and row['result_sha256']==p.digest(p.canonical(result)),'HASH')
        if stage in ('identity-before','ready-readback'):snapshots.append(result)
        elif stage=='canonical-seed':
            p.require(type(result.get('schema')) is int and result['schema']==1,'TYPE')
            f.validate_registry(result,state);registry=result
        else:
            wanted={'unchanged':True} if stage=='empty-readback' else {'validated':True}
            p.require(p.canonical(result)==p.canonical(wanted),'VALUE')
    p.require(p.canonical(snapshots)==p.canonical(checked['snapshots'])
              and p.digest(p.canonical(registry))==checked['registry_sha256'],'HASH')
    # Retention state and original backup are evidence, never replaced by output
    # markers. Exact confirmed bytes must be retained at the SOURCE-fixed path.
    ref={'path':str(root/'confirmed.json'),'sha256':p.digest(p.canonical(checked))}
    p.require(reader(ref)==p.canonical(checked),'HASH')
    p.read_budget(deadline);return checked


class RootCompletion:
    def __init__(self, context, driver, *, deadline=None):
        schema().validate_completion(context)
        self.context=context;self.driver=driver;self.c=legacy();self.index=0
        self.deadline=context.deadline if deadline is None else min(deadline,context.deadline)
        self.expected=contract.prerequisites(context.trusted)
        self.initial=self.c.f.private_bounded(self.c.f.STATE,deadline=self.deadline)
        owned=self.c.f.r.owned(deadline=self.deadline)
        self.original=self.c.original_state(self.initial,owned,self.c.f.source_dependencies(deadline=self.deadline),deadline=self.deadline)
        self.guard()

    def guard(self):
        schema().validate_completion(self.context);self.context.guard()
        current=platform.source(deadline=self.deadline)
        owned=self.c.f.r.owned(deadline=self.deadline);protected=self.context.protected
        p.require(p.canonical(current)==p.canonical(self.expected['source'])
            and source_hashes(deadline=self.deadline)==self.expected['completion_sources']
            and p.digest(p.canonical(protected))==self.expected['protected_sha256'],'SOURCE')
        return {'source':current,'identities':deepcopy(owned['identities']),
                'protected_sha256':p.digest(p.canonical(protected))}

    def admit(self):self.guard();return deepcopy(self.expected)

    def capture(self, driver, stage, body):
        p.require(driver is self.driver and self.index<len(contract.STAGES)
                  and stage==contract.STAGES[self.index],'SOURCE')
        self.guard();current=_read_json(driver.raw)
        phase={'empty-readback':'seeding','identity-before':'seeding','canonical-seed':'seeding_repair',
               'authority-validation':'validating','ready-readback':'validating'}[stage]
        p.require(current['phase']==phase,'VALUE')
        registry=current['registry'] if stage=='authority-validation' else None
        compiled=core.compile_stage(stage,self.original,self.expected['original'],registry,self.context.target,deadline=self.deadline)
        p.require(type(body) is bytes and body==compiled,'SOURCE')
        result,ref=capture.execute(stage,compiled,root=root_path(),source=self.expected['source'],
            target=self.context.target,parent_deadline=self.deadline,
            prerequisites_sha256=p.digest(p.canonical(self.expected)),owner=self.context.lifetime)
        replayed=capture.validate(_read_json(read_ref(ref,deadline=self.deadline)),stage=stage,body=compiled,root=root_path(),
            source=self.expected['source'],target=self.context.target,reader=lambda ref:read_ref(ref,deadline=self.deadline),
            prerequisites_sha256=p.digest(p.canonical(self.expected)))
        p.require(p.canonical(replayed)==p.canonical(result),'HASH')
        if stage=='canonical-seed':p.require(type(result.get('schema')) is int and result['schema']==1,'TYPE')
        self.index+=1;self.guard();return result,ref

    def authority(self):
        return core.CompletionAuthority(self.admit,self.guard,self.capture,
            lambda:self.c.f.private_bounded(self.c.f.STATE,deadline=self.deadline),
            lambda:capture.sync_directory(self.c.f.STATE.parent),lambda:source_hashes(deadline=self.deadline),
            lambda:self.context.origin_bundle,self.context.target)


def _ready_chain(context):
    schema().validate_ready(context);context.guard()
    read=lambda ref:read_ref(ref,deadline=context.deadline)
    p.exact(context.trusted,('completion','prerequisites'))
    expected=context.trusted['prerequisites'];record=context.trusted['completion']
    raw=read({'path':str(root_path()/'confirmed.json'),'sha256':p.digest(p.canonical(record))})
    p.require(_read_json(raw)==record,'HASH')
    verified=verify_confirmed(record,expected=expected,identities=context.identities,
        target=context.target,reader=read,deadline=context.deadline)
    schema().verify_origin_context(context)
    c=legacy();journal=c.f.private_bounded(c.f.STATE,deadline=context.deadline)
    contract.ready_state(journal,receipt=verified,expected=expected,identities=context.identities,
                         registry_validator=c.f.validate_registry)
    context.guard();return journal,verified,deepcopy(expected)


def build_ready_authority(context):
    """Metadata/private-chain only. It never starts SQL or creates artifacts."""
    schema().validate_ready(context)
    def guard():
        schema().validate_ready(context);context.guard()
        return {'source':context.source,'identities':context.identities,
                'protected':context.protected,'window':context.window}
    return ready.ReadyAuthority(guard,lambda:_ready_chain(context),legacy().f.validate_registry)


def ready_root(window):
    p.hex_value(window,32)
    return core.commands.f.ROOT/'.tmp/next-ten-20261014'/('admission-'+window)


def ready_prerequisites(prerequisites,window,membership):
    p.hex_value(window,32);checked=contract.prerequisites(prerequisites)
    import admission_evidence as evidence
    p.require(membership==evidence.capture_membership(membership['run'],membership['phase'])
        and membership['window']==window,'BINDING')
    return p.digest(p.canonical({'version':2,'kind':'next-ten-ready-admission-window',
      'window':window,'membership':membership,'prerequisites_sha256':p.digest(p.canonical(checked))}))


def ready_input(spec,*,target,window,membership,deadline=None):
    p.read_budget(deadline);p.hex_value(window,32)
    import admission_evidence as evidence
    p.require(membership==evidence.capture_membership(membership['run'],membership['phase'])
        and membership['window']==window,'BINDING')
    body=core.snapshot_input(spec['users'],{key:spec['expected'][key]
      for key in ('schema_sha256','public_schema_sha256')},target=target,**({} if deadline is None else dict(deadline=deadline))).encode()
    result=('-- next-ten-ready-admission-window:'+window+'\n-- next-ten-ready-membership:'+
        p.digest(p.canonical(membership))+'\n').encode('ascii')+body
    p.read_budget(deadline);return result


def verify_ready_guard(record, *, expected, identities, target, reader, root,deadline=None):
    """Pure replay of the explicit readback, never a live-admission shortcut.

    expected is SOURCE-authenticated admission/type lineage, not values selected
    from this guard. Its completion graph is independently verified by caller.
    No private reader, daemon, metadata guard or SQL callback is invoked here.
    """
    p.read_budget(deadline);actual_reader=reader
    def reader(ref):
        p.read_budget(deadline);raw=actual_reader(ref);p.read_budget(deadline);return raw
    p.exact(expected,('source','completion','prerequisites','protected','window','membership','execution_interval'))
    source=p.validate_record('Source',expected['source']);p.hex_value(expected['window'],32)
    p.require(root==ready_root(expected['window']),'PATH')
    prerequisites=contract.prerequisites(expected['prerequisites'])
    completion=contract.validate(expected['completion'],expected=prerequisites,confirmed=True)
    p.require(p.digest(p.canonical(identities))==prerequisites['original']['identities_sha256']
      and p.digest(p.canonical(expected['protected']))==prerequisites['protected_sha256'],'IDENTITY')
    spec=ready.validate_spec({'version':2,'epoch':'ready','source':source,
      'origin_source':prerequisites['source'],'completion_sha256':p.digest(p.canonical(completion)),
      'journal_sha256':completion['ready_journal_sha256'],'registry_sha256':completion['registry_sha256'],
      'identities_sha256':prerequisites['original']['identities_sha256'],
      'protected_sha256':prerequisites['protected_sha256'],'users':prerequisites['original']['users'],
      'expected':{**{key:prerequisites['original']['expected'][key]
        for key in ('schema_sha256','public_schema_sha256')},'history_sha256':prerequisites['history_sha256'],
        'identity_sha256':completion['snapshots'][0]['identity_sha256']}})
    observation={'identities':identities,'protected':expected['protected'],'window':expected['window'],
      'preservation':{key:spec[key] for key in ('journal_sha256','identities_sha256',
        'protected_sha256','completion_sha256','registry_sha256')}}
    p.exact(record,('version','kind','source','completion_sha256','before','after','command','snapshot_sha256','membership'))
    p.require(type(record['version']) is int and record['version']==2
      and record['kind']=='next-ten-ready-admission-guard'
      and p.canonical(record['source'])==p.canonical(source)
      and record['completion_sha256']==spec['completion_sha256']
      and record['membership']==expected['membership']
      and p.canonical(record['before'])==p.canonical(observation)
      and p.canonical(record['after'])==p.canonical(observation),'IDENTITY')
    ref=p.validate_record('ArtifactRef',record['command'])
    p.require(ref['path']==str(root/capture.READY_GUARD/'receipt.json'),'PATH')
    raw=reader(ref);p.require(type(raw) is bytes and p.digest(raw)==ref['sha256'],'HASH')
    body=ready_input(spec,target=target,window=expected['window'],membership=expected['membership'],deadline=deadline)
    command=_read_json(raw)
    import admission_evidence as evidence
    start,end=evidence.interval(expected['execution_interval'])
    p.require(start<=p._time(command['started_at'])<=p._time(command['completed_at'])<=end,'VALUE')
    result=capture.validate(command,stage=capture.READY_GUARD,body=body,root=root,
      source=source,target=target,reader=reader,prerequisites_sha256=ready_prerequisites(prerequisites,expected['window'],expected['membership']))
    p.require(record['snapshot_sha256']==p.digest(p.canonical(result)),'HASH')
    result=ready.preservation_result(p.canonical(result),spec=spec,**({} if deadline is None else dict(deadline=deadline)));p.read_budget(deadline);return result


def capture_ready_guard(context):
    """Explicit admission readback, never a hidden witness/controller command."""
    authority=build_ready_authority(context);observer=ready.ReadyEpochObserver(authority)
    before=observer.observe();spec=observer.preservation_spec()
    # This output root is SOURCE-minted, fresh and distinct from the confirmed
    # completion folder. It is never selected by a receipt or command argument.
    root=context.root;p.require(root==ready_root(context.window) and before['window']==context.window,'PATH')
    member=context.membership
    body=ready_input(spec,target=context.target,window=context.window,membership=member,deadline=context.deadline)
    parsed,command=capture.execute(capture.READY_GUARD,body,root=root,source=context.source,
        target=context.target,parent_deadline=context.deadline,
        prerequisites_sha256=ready_prerequisites(context.trusted['prerequisites'],context.window,member),owner=context.readonly)
    replayed=capture.validate(_read_json(read_ref(command,deadline=context.deadline)),stage=capture.READY_GUARD,
        body=body,root=root,source=context.source,target=context.target,reader=lambda ref:read_ref(ref,deadline=context.deadline),
        prerequisites_sha256=ready_prerequisites(context.trusted['prerequisites'],context.window,member))
    p.require(p.canonical(parsed)==p.canonical(replayed),'HASH')
    ready.preservation_result(p.canonical(replayed),spec=spec,deadline=context.deadline)
    after=observer.observe();p.require(p.canonical(before)==p.canonical(after),'IDENTITY')
    value={'version':2,'kind':'next-ten-ready-admission-guard','source':context.source,
        'completion_sha256':spec['completion_sha256'],'before':before,'after':after,
        'command':command,'snapshot_sha256':p.digest(p.canonical(replayed)),'membership':member}
    path=root/'ready-guard.json';capture.write(path,p.canonical(value))
    return replayed,capture.reference(path,p.canonical(value))


def main(argv):
    p.require(argv==['complete-v2'],'UNSUPPORTED')
    c=legacy();c.f.p.environment();started=time.monotonic();deadline=started+600
    previous={sig:signal.getsignal(sig) for sig in (signal.SIGALRM,signal.SIGINT,signal.SIGTERM,signal.SIGHUP)}
    def interrupted(number,_frame):
        if number==signal.SIGALRM:raise TimeoutError('Completion absolute deadline')
        raise KeyboardInterrupt('Completion interrupted; preserve unknown outcome')
    try:
        for sig in previous:signal.signal(sig,interrupted)
        signal.alarm(600)
        source=platform.source(deadline=deadline);owned=c.f.r.owned(deadline=deadline);sources=source_hashes(deadline=deadline)
        # Context owns all three leases. No duplicated acquisition and no JSON
        # claim about held locks exists. It must outlive every direct child wait.
        with schema().admit_completion(source,owned,completion_sources=sources,deadline=deadline) as context:
            p.read_budget(deadline);driver=c.f.Fixture(max(.001,deadline-time.monotonic()));driver.deadline=deadline
            adapter=RootCompletion(context,driver,deadline=deadline)
            try:
                result=core.complete(driver,authority=adapter.authority(),deadline=deadline)
                p.require(adapter.index==len(contract.STAGES),'VALUE')
                verify_confirmed(result,expected=adapter.expected,identities=owned['identities'],
                    target=context.target,reader=lambda ref:read_ref(ref,deadline=adapter.deadline),deadline=adapter.deadline)
                adapter.guard()
                context.lifetime.confirmed()
                return {'version':2,'phase':'ready','project':c.f.p.PROJECT,'users':6,
                        'seeded':True,'criterionProof':False}
            finally:driver.guard()
    finally:
        signal.alarm(0)
        for sig,handler in previous.items():signal.signal(sig,handler)
