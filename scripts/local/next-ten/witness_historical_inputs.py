"""Fixed retained backup inputs shared by opening, private ancestry and Owner.

These are data-only Source-authenticated historical attestations. Compilation
does not replay 219 commands, acquire custody, probe saved PGIDs, observe a live
database, verify archive bytes, or grant a fresh result/Owner/S capability.
"""
import json
import os
from pathlib import Path
import weakref
import witness_protocol as p
import witness_profile as profile
import witness_engine as engine
import witness_parent_store as store
import witness_parent_authority as authority
import witness_parent_preflight as preflight
import witness_owner_commit_records as terminal
import witness_disposal_staged_contract as staged
import witness_startup_recipe as startup
import witness_docker_native as native
import witness_disposal_metadata as metadata
import witness_commands as commands
import witness_receipts as receipts
import witness_broker_program as program

SOURCE_FILES=('scripts/local/next-ten/witness_historical_inputs.py',
    *startup.SOURCE_FILES,*terminal.SOURCE_FILES,*staged.SOURCE_FILES,
    *metadata.SOURCE_FILES,*receipts.SOURCE_FILES)
_VALUES={}


class HistoricalInputs:
    __slots__=('__weakref__',)
    def __new__(cls,*args,**kwargs):raise p.ProtocolError('UNSUPPORTED')
    def __setattr__(self,*args):raise p.ProtocolError('UNSUPPORTED')
    @property
    def facts(self):return json.loads(_record(self)[1])
    @property
    def byte_inputs_sha256(self):return _record(self)[2]


def _record(value):
    row=_VALUES.get(id(value))
    p.require(type(value) is HistoricalInputs and row is not None and row[0]() is value,'BINDING')
    return row


def validate(value):_record(value);return value


def _mint(facts):
    raw=p.canonical(facts);p.require(len(raw)<=p.MAX_BYTES,'LIMIT')
    value=object.__new__(HistoricalInputs);key=id(value)
    _VALUES[key]=(weakref.ref(value,lambda _:_VALUES.pop(key,None)),raw,_byte_hash(facts))
    return value


def _byte_hash(facts):
    """Keep the existing shared byte verifier's inputs_sha256 interpretation."""
    complete=facts['completion']
    from witness_disposal_staged_contract import BASE_KEYS
    intent={**{key:complete[key] for key in BASE_KEYS},'status':'INCOMPLETE'}
    mapping=dict(binding=facts['before']['binding'],epoch=facts['epoch'],resources=facts['resources'],
        pin=facts['checkpoint'],shutdown=facts['shutdown'],process=facts['process'],identifier=facts['target'],
        final=facts['final_metadata'],final_ref=facts['metadata_ref'],creation_label=facts['creation_label'],
        intent=intent,argv=list(facts['expected_argv']),destination=str(profile.ROOT/
            '.tmp/next-ten-witness-archives'/facts['before']['binding']['attempt_id']))
    return p.digest(p.canonical(mapping))


def historical_workers(wait):
    """Validate historical wait attestations without probing recycled group IDs."""
    p.require(type(wait) is dict and wait.get('all_worker_groups_absent') is True
        and wait.get('cleanup_status')=='VERIFIED_ABSENT','IDENTITY')
    p.require(type(wait.get('actual_exit')) is int and wait['actual_exit']==0
        and wait.get('reaped') is True and wait.get('timed_out') is False
        and wait.get('cancelled') is False,'VALUE')
    rows=wait.get('workers');p.require(type(rows) is list and len(rows)==219,'SHAPE')
    groups=[wait.get('pgid')]
    for row in rows:
        p.require(type(row) is dict and type(row.get('actual_exit')) is int
            and row['actual_exit']==0 and row.get('group_absent') is True,'VALUE')
        groups.append(row.get('pgid'))
    for group in groups:p.integer(group,2,2147483647)
    p.require(len(groups)==len(set(groups)),'IDENTITY');return tuple(groups)


def phase_sequence(phases):
    """Exact219 positional Source order; logical stage names may repeat."""
    p.require(type(phases) is list and len(phases)==219,'SHAPE')
    for phase in phases:p.validate_record('Phase',phase)
    p.require([phase['id'] for phase in phases]==[row[1] for row in program.program()],'SOURCE')
    return phases


def compile_registered(cap,*,deadline):
    """Only the actual registered reader object selects the fixed old root."""
    p.read_budget(deadline);p.require(type(cap) is authority.RegisteredWitness,'BINDING')
    retained=cap.source_reader;engine.validate_reader(retained,expected_source=cap.expected_source)
    before=retained.parent_before
    p.require(before['root']==str(cap.root) and retained.parent_before_ref==cap.before_ref
        and before['expected_installed']==cap.expected_installed,'BINDING')
    captured=deadline
    def source(name,*,deadline=captured):
        p.require(type(deadline) is float and deadline==captured,'LIMIT')
        p.read_budget(deadline);raw=retained(name,deadline=deadline);p.read_budget(deadline);return raw
    def guard():p.read_budget(deadline)
    facts=_compile(cap.root,before_ref=cap.before_ref,published_ref=cap.published_ref,
        expected_before=before,source=source,guard=guard,deadline=deadline)
    p.require(facts['witness']==cap.record_ref and facts['conformance']==cap.record,'BINDING')
    evidence=retained.owner_evidence
    import witness_owner_graph as graph
    facts['terminal']=graph.load(cap.root,before=facts['before'],before_ref=cap.before_ref,
        published=facts['published'],published_ref=cap.published_ref,
        launch_value=evidence['launch'],launch_ref=evidence['launch_ref'],deadline=deadline)
    if facts['epoch']=='ready':
        facts['ready']=__import__('witness_historical_ready').compile_ready(cap,deadline=deadline)
    else:facts['ready']=None
    guard();return _mint(facts)


def compile_owner(owner):
    """Genuine claimed Owner operation only; no future own S/exit is required."""
    import witness_owner_final_fresh as live
    import witness_parent_owner as outer
    live.validate_owner_final_fresh(owner);deadline=owner.effect_deadline()
    retained=outer.terminal_facts(owner)
    def guard():live.validate_owner_final_fresh(owner);p.read_budget(deadline)
    captured=deadline
    def source(name,*,deadline=captured):
        p.require(type(deadline) is float and deadline==captured,'LIMIT')
        guard();engine.public_path(name);p.require(name in owner._files,'SOURCE')
        raw=outer.preparation.public_source(name,deadline=deadline)
        p.require(raw==owner._files[name] and p.digest(raw)==owner._launch['source_files'][name],'SOURCE')
        guard();return raw
    for name in sorted(owner._files):source(name)
    facts=_compile(owner.root,before_ref=retained['before_ref'],published_ref=retained['published_ref'],
        expected_before=retained['before'],source=source,guard=guard,deadline=deadline)
    p.require(facts['published']==retained['published'] and facts['anchor']==retained['anchor']
        and facts['anchor_ref']==retained['anchor_ref'],'HASH')
    commit=facts['disposal_commit']
    p.require(commit['notice_sha256']==p.digest(owner._notice)
        and commit['ack_sha256']==p.digest(owner._publication_ack),'HASH')
    facts['terminal']=None
    if facts['epoch']=='ready':
        facts['ready']=__import__('witness_historical_ready').compile_owner_ready(owner,deadline=deadline)
    else:facts['ready']=None
    guard();return _mint(facts)


def _compile(root,*,before_ref,published_ref,expected_before,source,guard,deadline):
    """Private fixed wrappers above; no public reader/path/facts-factory API."""
    def read(ref):
        guard();raw=p.read_ref(ref,root=root,limit=p.MAX_BYTES,deadline=deadline);guard();return raw
    def stage(name,ref=False):
        guard();value,actual=store.read_stage(root,name,expected_ref=ref,deadline=deadline)
        guard();return value,actual
    before,_=stage('before',before_ref);published,_=stage('published',published_ref)
    p.require(before==expected_before,'HASH')
    store.validate_before(before,root=root,expected_source=expected_before['expected_source'],
        expected_epoch=expected_before['epoch'],identities=expected_before['expected_installed']['identities'])
    p.validate_record('ParentPublishedV2',published)
    p.require(published['before']==before_ref and published['root']==str(root)
        and published['epoch']==before['epoch'],'BINDING');p.validate_binding(published['binding'],before['binding'])
    anchor,anchor_ref=stage('publication-anchor');launch,launch_ref=stage('owner-launch',before['owner_launch'])
    args=dict(root=root,before=before,before_ref=before_ref,published=published,published_ref=published_ref,
        launch_value=launch,launch_ref=launch_ref,expected_policy_sha256=preflight.policy.POLICY_SHA256)
    terminal.validate_anchor(anchor,**args)
    created,_=stage('created',published['created']);identity,_=stage('identity',published['identity'])
    pin,pin_ref=stage('checkpoint',published['checkpoint']);observed,_=stage('preflight',before['preflight'])
    def private_read(ref):
        guard();raw=p.read_ref(ref,root=store.paths(root)[0],limit=p.MAX_BYTES,deadline=deadline);guard();return raw
    preflight.validate(observed,root=root,binding=before['binding'],reader=private_read)
    record=p.decode(read(published['conformance']),'ConformanceRecordV2')
    p.require(record['epoch']==before['epoch'] and record['source']==before['expected_source']
        and record['installed_identities']==before['expected_installed']['identities'],'BINDING')
    index=p.decode(read(record['captured_application']),'AttemptIndexV2')
    p.validate_binding(index['binding'],before['binding'])
    p.require(index['epoch']==before['epoch'] and index['status']=='PASS'
        and type(index['controller_exit']) is int and index['controller_exit']==0
        and index['controller_wait']==published['controller_wait'],'BINDING')
    resources=p.validate_record('ResourceIds',record['rehearsal_identities'])
    p.require(index['disposal_checkpoint']['path']==str(root/p.ARTIFACT_NAMES['disposal-resource-checkpoint'])
        and read(index['disposal_checkpoint'])==p.canonical(pin),'HASH')
    stopped=store._json(read(index['shutdown']))
    checked=authority._private_join(created,identity,pin,before=before,published=published,
        resources=resources,root=root,reader=read,shutdown=stopped)
    expected=startup.validate_created(created,checked,observed,binding=before['binding'],
        native_policy=native.policy_v2(expected_epoch=before['epoch'],creation_label=before['creation_label']),
        creation_label=before['creation_label'],ctx=native.context(native.Secrets(),reader=source),reader=source)
    final=_history(index,checked,stopped,root=root,source=source,read=read)
    commit,commit_ref=stage('disposal-commit');completion_ref=p.validate_record('ArtifactRef',commit.get('completion'))
    folder=preflight.BACKUP_ROOT/before['binding']['attempt_id']
    p.require(completion_ref['path']==str(folder/'complete.json'),'PATH');guard()
    complete=store._json(p.read_ref(completion_ref,root=folder,limit=65536,deadline=deadline));guard()
    complete=staged.validate_complete(complete,destination=str(profile.ROOT/'.tmp/next-ten-witness-archives'/before['binding']['attempt_id']),
        binding=before['binding'],source=before['expected_source'],parent_publication=published_ref,
        checkpoint=pin_ref,resources=resources,policy_sha256=preflight.policy.POLICY_SHA256)
    terminal.validate_disposal_commit(commit,**args,anchor=anchor,anchor_ref=anchor_ref,
        checkpoint=checked,checkpoint_ref=pin_ref,expected_completion=completion_ref,
        expected_backup_manifest=complete['backup_manifest'])
    for key,name in (('work_inventory','work-inventory.json'),('backup_manifest','backup-manifest.json')):
        p.validate_record('ArtifactRef',complete[key]);p.require(complete[key]['path']==str(folder/name),'PATH')
    socket=observed['daemon']['socket'];guard()
    return dict(witness=published['conformance'],before=before,before_ref=before_ref,published=published,
        published_ref=published_ref,anchor=anchor,anchor_ref=anchor_ref,created=created,identity=identity,
        checkpoint=checked,checkpoint_ref=pin_ref,creation_label=before['creation_label'],source=before['expected_source'],
        epoch=before['epoch'],resources=resources,shutdown=stopped,target=final[0].system_identifier,
        final_metadata=final[1],metadata_ref=final[2],controller_wait=final[3],process=expected['process'],
        expected_argv=list(expected['expected_argv']),socket_identity=[socket[k] for k in ('resolved','dev','ino','uid')],
        completion=complete,completion_ref=completion_ref,backup_manifest=complete['backup_manifest'],
        work_inventory=complete['work_inventory'],disposal_commit=commit,disposal_commit_ref=commit_ref,
        conformance=record,attempt_index=index,controller_launch=store._json(read(index['controller_launch'])))


def _history(index,pin,stopped,*,root,source,read):
    wrapper=store._json(read(index['resources']))
    p.exact(wrapper,('version','epoch','binding','ids','target_identity','installed_identity','source_pins','staged_foundation'))
    p.validate_binding(wrapper['binding'],index['binding'])
    p.require(type(wrapper['version']) is int and wrapper['version']==2
        and wrapper['epoch']==index['epoch'] and wrapper['ids']==pin['resources'],'BINDING')
    identity=p.decode(read(wrapper['target_identity']),'CommandReceiptV2')
    p.validate_binding(identity['binding'],index['binding'])
    p.require(identity['epoch']==index['epoch'] and pin['witness_identity']['command']==wrapper['target_identity'],'BINDING')
    target=commands.identity_result(read(identity['stdout']))
    p.require(target.system_identifier==pin['witness_identity']['system_identifier'],'IDENTITY')
    p.require(type(index['phases']) is list and len(index['phases'])==219
        and len({ref['path'] for ref in index['phases']})==219,'SHAPE')
    for i,ref in enumerate(index['phases'],1):
        p.require(ref['path']==str(root/p.ARTIFACT_NAMES['phase-record:'+str(i)]),'PATH')
    phases=[p.decode(read(ref),'Phase') for ref in index['phases']]
    phase_sequence(phases)
    finals=[phase for phase in phases if phase['id']=='FINAL_HISTORY'];p.require(len(finals)==1,'SHAPE')
    command=p.decode(read(finals[0]['command']),'CommandReceiptV2')
    ledger=store._json(read(index['gateway']));p.hex_value(ledger['ledger_sha256'])
    wait=store._json(read(index['controller_wait']));historical_workers(wait)
    launch=store._json(read(index['controller_launch']))
    wanted=metadata.query(target=target,history_select_exact=metadata.history_select(target),source_reader=source)
    streams=receipts.successful_command_v2(command,expected_epoch=index['epoch'],binding=index['binding'],
        phase_id='FINAL_HISTORY',command_id='witness-history',argv=commands.psql_argv(read_only=True),stdin=wanted,
        reader=read,ledger_sha256=ledger['ledger_sha256'],not_before=launch['started_at'],
        not_after=stopped['command']['started_at'],seconds=profile.READBACK_SECONDS)
    p.require(command['stdin']==finals[0]['input'],'BINDING')
    return target,metadata.parse(streams['stdout'],expected_target=target),command['stdout'],wait


def _c4_guard(value,deadline):
    p.read_budget(deadline)
    if value is not None:
        import witness_c4_read as custody
        custody._assert_clear(custody.validate(value).root,value,deadline=deadline)


def _retained(root,before,before_ref,*,deadline,c4=None):
    """Read the complete fixed retained Source map without a live loader/cap."""
    def stage(name,ref):
        _c4_guard(c4,deadline);value=store.read_stage(root,name,expected_ref=ref,deadline=deadline)
        _c4_guard(c4,deadline);return value
    inventory,_=stage('inventory',before['execution_inventory'])
    engine.validate_inventory(inventory,expected_source=before['expected_source'])
    p.require(set(inventory['execution_files'])==set(before['source_refs']),'SOURCE')
    files={};total=0
    # Authorize ALL supplied Source names before any Source body callback/read.
    engine.file_map(inventory['execution_files'])
    for i,name in enumerate(sorted(before['source_refs'])):
        p.read_budget(deadline);ref=p.validate_record('ArtifactRef',before['source_refs'][name])
        p.require(ref['path']==str(store.source_directory(root)/f'{i:04}.source'),'PATH')
    for name,ref in before['source_refs'].items():
        _c4_guard(c4,deadline)
        raw=p.read_ref(ref,root=store.source_directory(root),limit=p.MAX_BYTES,deadline=deadline)
        _c4_guard(c4,deadline)
        total+=len(raw);p.require(total<=store.MAX_SOURCE_TOTAL,'LIMIT');files[name]=raw
    launch,launch_ref=stage('owner-launch',before['owner_launch'])
    handoff,handoff_ref=stage('owner-handoff',before['owner_handoff'])
    bootstrap,_=stage('owner-bootstrap',handoff['ack'])
    observed,_=stage('owner-preflight',launch['preflight'])
    result=engine.SourceReaderV2(inventory,files=files,parent_before=before,parent_before_ref=before_ref,
        owner_evidence=dict(launch=launch,launch_ref=launch_ref,bootstrap=bootstrap,handoff=handoff,
            handoff_ref=handoff_ref,preflight=observed,uid=os.getuid()))
    p.read_budget(deadline);return result


def _prior_inputs(held,role,*,current_root,deadline,current_source=None,c4=None):
    """Only a fixed parsed prior-role slot may reach this internal compiler."""
    from witness_prior_origin_schema import ROLES
    p.enum(role,ROLES);row=held['roles'][role];root=Path(row['ref']['path']).parent
    store.e.attempt_root(root)
    # Private ancestry is strictly PRIOR. C4's internally derived W0 role may
    # also be its own already-completed S root, under that exact genuine C4.
    p.require(root!=current_root or c4 is not None,'BINDING')
    def guard():
        _c4_guard(c4,deadline)
        if c4 is not None:p.require(current_root==c4.root and current_source is None,'BINDING')
        for path in store.publication_paths(root):
            p.read_budget(deadline)
            try:path.lstat()
            except FileNotFoundError:continue
            raise p.ProtocolError('EXISTS')
        p.read_budget(deadline)
    def stage(name,ref=False):
        guard();value=store.read_stage(root,name,expected_ref=ref,deadline=deadline);guard();return value
    guard();published,published_ref=stage('published')
    p.validate_record('ParentPublishedV2',published);p.require(published['conformance']==row['ref'],'BINDING')
    before,before_ref=stage('before',published['before'])
    store.validate_before(before,root=root,expected_source=row['source'],expected_epoch=row['epoch'],identities=held['identities'])
    retained=_retained(root,before,before_ref,deadline=deadline,c4=c4)
    import witness_legacy as legacy
    p.require(before['expected_legacy']==legacy.expected_legacy(root,source_reader=retained,deadline=deadline),'SOURCE')
    if c4 is None:
        p.require(type(current_source) is engine.SourceReaderV2,'BINDING');current=current_source
    else:
        def current(name,*,deadline):
            guard();raw=c4._c.types.c.source_file(name,deadline=deadline);guard();return raw
    engine.compatible(retained.execution_inventory,expected_source=row['source'],current_reader=current,deadline=deadline)
    captured=deadline
    def source(name,*,deadline=captured):
        p.require(type(deadline) is float and deadline==captured,'LIMIT')
        guard();raw=retained(name,deadline=deadline);guard();return raw
    facts=_compile(root,before_ref=before_ref,published_ref=published_ref,expected_before=before,
        source=source,guard=guard,deadline=deadline)
    import witness_owner_graph as graph
    evidence=retained.owner_evidence
    facts['terminal']=graph.load(root,before=before,before_ref=before_ref,published=published,
        published_ref=published_ref,launch_value=evidence['launch'],launch_ref=evidence['launch_ref'],deadline=deadline)
    facts['ready']=(__import__('witness_historical_ready')._compile(root,retained,deadline=deadline)
        if facts['epoch']=='ready' else None)
    guard();return _mint(facts),retained
