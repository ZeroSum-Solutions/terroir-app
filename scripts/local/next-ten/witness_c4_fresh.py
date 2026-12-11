"""Fixed existing-S administrative operation; no Owner, Parent or SQL authority."""
import os
import witness_protocol as p
import witness_c4_read as custody
import witness_c4_process as leaves
import witness_parent_store as store
import witness_parent_authority as authority
import witness_historical_inputs as compiler
import witness_proof as proof
import witness_root_platform as platform
import witness_entry_environment as environment
import witness_disposal as disposal
import witness_disposal_policy as policy
import witness_disposal_staged_contract as contract
import witness_disposal_verify as verification
import witness_broker_quarantine as quarantine

SOURCE_FILES=('scripts/local/next-ten/witness_c4_fresh.py',*leaves.SOURCE_FILES,
    *environment.SOURCE_FILES,*compiler.SOURCE_FILES,*verification.SOURCE_FILES)


class C4ClearancePersistenceUnknown(RuntimeError):
    """Unlink happened, but durability or owned close did not complete."""
    def __init__(self,result_sha256):
        super().__init__('C4_CLEARANCE_PERSISTENCE_UNKNOWN')
        self.unlinked=True;self.result_sha256=result_sha256


def _finish(value,result):
    # Compute diagnostic identity BEFORE the final semantic boundary/unlink.
    digest=p.digest(p.canonical(result));unlinked=False;pending=None
    try:
        leaves.source_guard(value);custody.validate(value);p.read_budget(value.deadline)
        os.unlink(quarantine.NAME,dir_fd=value._marker_directory);unlinked=True
        os.fsync(value._marker_directory)
    except BaseException as error:pending=error
    if pending is not None:object.__setattr__(value,'_phase','FAILED')
    try:value.close()
    except BaseException as error:
        if pending is None:pending=error
    if unlinked and pending is not None:raise C4ClearancePersistenceUnknown(digest) from None
    if pending is not None:raise pending
    return result


def _registered(value,source,state):
    """The real fixed reader and full219 replay; no public graph argument."""
    custody.validate(value);deadline=value.deadline
    before,before_ref=store.read_stage(value.root,'before',deadline=deadline)
    published,published_ref=store.read_stage(value.root,'published',deadline=deadline)
    # C4 never creates Source continuity for a changed operation.
    p.require(before['expected_source']==source and before['expected_installed']['identities']==state['identities'],'SOURCE')
    c=value._c
    original_deadline=deadline
    def source_reader(name,*,deadline=deadline):
        p.require(deadline==original_deadline,'LIMIT')
        custody.validate(value);p.read_budget(deadline)
        raw=c.types.c.source_file(name,deadline=deadline);p.read_budget(deadline);return raw
    cap=authority.load_registered_for_c4(value,published['conformance'],expected_source=source,
        expected_epoch=before['epoch'],identities=state['identities'],current_engine_source_reader=source_reader,deadline=deadline)
    p.require(type(cap) is authority.RegisteredWitness and cap.before_ref==before_ref
        and cap.published_ref==published_ref,'BINDING')
    result=proof.replay_v2(cap.record,root=cap.root,expected_source=cap.expected_source,
        expected_installed=cap.expected_installed,expected_legacy=cap.expected_legacy,
        source_reader=cap.source_reader,expected_epoch=before['epoch'],deadline=deadline)
    p.exact(result,('record','coverage','comparison','epoch','installed'))
    p.require(result['record']==cap.record and result['epoch']==before['epoch'],'BINDING')
    target=__import__('witness_commands').Target(result['installed']['system_identifier'])
    historical=compiler.compile_registered(cap,deadline=deadline);compiler.validate(historical)
    p.require(historical.facts['terminal']['clearance_ref']==value.clearance_ref,'BINDING')
    leaves.bind_source(value,cap.source_reader)
    custody.validate(value);return historical,target


def _observation(value,historical,target):
    custody.validate(value);facts=historical.facts;deadline=value.deadline
    # Metadata is current actor state, with real fixed current-Ready provenance
    # closure; this is not an old Original first-read baseline or fresh SQL.
    current=environment.observe(value,historical,role='current_binding',installed_target=target,deadline=deadline)
    seed=environment.seed(value,historical,role='current_binding',deadline=deadline)
    if seed['prerequisites'] is not None:
        lineage=facts['ready']
        if lineage is None:
            import witness_historical_ready as ready
            registered=ready.compile_c4_origin(value,deadline=deadline)
            ready.validate_c4_origin(registered);lineage=registered.facts
        p.require(type(lineage) is dict,'UNSUPPORTED')
        p.require(seed['completion']==lineage['completion']
            and seed['prerequisites']==lineage['prerequisites'] and seed['origin']==lineage['origin'],'HASH')
    actual,reference=leaves.observe(value)
    resources=facts['resources'];expected=[dict(kind='container',id=resources['db_container'],status=404),
        dict(kind='network',id=resources['network'],status=404),dict(kind='volume',name=resources['volume'],status=404)]
    p.require(p.canonical(actual['absent'])==p.canonical(expected),'IDENTITY')
    p.require(actual['owned_sha256']==current['owned_sha256']
        and actual['protected_sha256']==current['protected_sha256'],'IDENTITY')
    initial,_=store.read_stage(value.root,'preflight',expected_ref=facts['before']['preflight'],deadline=deadline)
    p.require(actual['daemon_sha256']==p.digest(p.canonical(initial['daemon']['projection'])),'IDENTITY')
    current['resource_absence_sha256']=p.digest(p.canonical(expected))
    custody.validate(value);return current,reference


def clear_existing(root,*,deadline=None):
    """Root alone invokes this. Successful data is not an operational EntryScope."""
    value=custody.open_existing(root,deadline=deadline)
    try:
        c=value._c;source=platform.source(deadline=value.deadline)
        state=c.f.r.owned(deadline=value.deadline);custody.bind_current(value,source=source,state=state)
        historical,target=_registered(value,source,state);facts=historical.facts
        context,context_refs=leaves.context(value)
        p.require(context==state['engine'],'IDENTITY')
        before,before_ref=_observation(value,historical,target)
        folder=disposal.BACKUPS/facts['before']['binding']['attempt_id']
        destination=disposal.WORK_ARCHIVES/facts['before']['binding']['attempt_id']
        complete=contract.validate_complete(facts['completion'],destination=str(destination),
            binding=facts['before']['binding'],source=facts['source'],parent_publication=facts['published_ref'],
            checkpoint=facts['checkpoint_ref'],resources=facts['resources'],policy_sha256=policy.POLICY_SHA256)
        proof_inputs=dict(folder=folder,binding=facts['before']['binding'],epoch=facts['epoch'],work_ref=complete['work_inventory'],
            manifest=complete['backup_manifest'],destination=destination,work_path=destination,expected_work=None,
            resources=facts['resources'],pin=facts['checkpoint'],shutdown=facts['shutdown'],process=facts['process'],
            argv=tuple(facts['expected_argv']),identifier=facts['target'],final=facts['final_metadata'],
            final_ref=facts['metadata_ref'],creation_label=facts['creation_label'],manifest_bytes=None,
            intent={**{key:complete[key] for key in contract.BASE_KEYS},'status':'INCOMPLETE'},phase='COMPLETE',deleted=3)
        verified=verification._verify(proof_inputs,value.deadline)
        p.require(verified['inputs_sha256']==historical.byte_inputs_sha256,'HASH')
        p.require(p.read_ref(facts['completion_ref'],root=folder,limit=65536,deadline=value.deadline)==p.canonical(complete),'HASH')
        after,after_ref=_observation(value,historical,target);p.require(before==after,'IDENTITY')
        records=leaves.completed(value);custody.validate(value)
        result=dict(version=1,kind='next-ten-c4-existing-clearance-result',clearance=value.clearance_ref,
            context=list(context_refs),before=before_ref,after=after_ref,waits=records,
            backup_sha256=p.digest(p.canonical(verified)),environment=after)
        # The two observations each compile C4 Ready ancestry: FOUR extra cold
        # W0/WA role replays plus this S's replay, unchanged under original600.
        return _finish(value,result)
    except BaseException:
        if value._phase!='CLOSED':object.__setattr__(value,'_phase','FAILED')
        raise
    finally:
        if value._phase!='CLOSED':value.close()
