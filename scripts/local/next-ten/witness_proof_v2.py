"""Full pure v2 replay; retained metadata never becomes live Root authority."""
from pathlib import Path
from copy import deepcopy
import math
import time
import witness_protocol as p
import witness_profile as profile
import witness_commands as commands
import witness_proof as old
import witness_proof_phases as phases
import witness_proof_catalogs_v2 as catalogs
import witness_engine as engine
import witness_epoch as epoch
import witness_docker_v2 as gateway
import witness_docker_native as native
import witness_parent_store as store
import witness_disposal_metadata as metadata
import witness_present_layout as present
import witness_historical_ready as historical_ready

SOURCE_FILES=('scripts/local/next-ten/witness_proof_v2.py',*catalogs.SOURCE_FILES,
              *historical_ready.SOURCE_FILES)
HISTORICAL_REPLAY_SECONDS=600


def _deadline(value):
    now=time.monotonic()
    if value is None:return now+HISTORICAL_REPLAY_SECONDS
    p.require(type(value) in (int,float) and math.isfinite(value)
              and 0<value-now<=profile.ATTEMPT_SECONDS,'LIMIT')
    return float(value)


def _reader(root,deadline):
    def read(ref):
        p.require(time.monotonic()<deadline,'LIMIT')
        raw=p.read_ref(ref,root=root,limit=p.MAX_BYTES,deadline=deadline)
        p.require(time.monotonic()<deadline,'LIMIT');return raw
    return read


def _gateway(value,*,binding,root,protected,reader,source_reader,before,launch,wait):
    p.exact(value,('version','binding','events','jobs','ledger_sha256'))
    p.require(type(value['version']) is int and value['version']==2,'TYPE')
    p.validate_binding(value['binding'],binding)
    p.require(type(value['events']) is list and type(value['jobs']) is list,'TYPE')
    refs=value['events']+value['jobs']
    for ref in refs:p.validate_record('ArtifactRef',ref)
    p.require(len({ref['path'] for ref in refs})==len(refs),'PATH')
    events=[p.decode(reader(ref),'GatewayEventV2') for ref in value['events']]
    jobs=[p.decode(reader(ref),'JobEvidence') for ref in value['jobs']]
    p.require(all(p._time(launch['started_at'])<=p._time(event['at'])
                  <=p._time(wait['completed_at']) for event in events),'VALUE')
    result=gateway.validate_ledger(events,jobs,binding=binding,root=root,protected=protected,
      profile=profile.fixed_profile(),reader=reader,ctx=native.context(native.Secrets(),reader=source_reader),
      expected_epoch=before['epoch'],native_policy=launch['native_policy'],creation_label=before['creation_label'])
    p.require(result['ledger_sha256']==value['ledger_sha256'],'HASH')
    return events,jobs,result['ledger_sha256']


def _resources(value,*,expected_epoch,**trusted):
    p.exact(value,('version','epoch','binding','ids','target_identity','installed_identity',
                   'source_pins','staged_foundation'))
    p.require(type(value['version']) is int and value['version']==2
              and value['epoch']==expected_epoch,'TYPE')
    return old._resource_body(value,**trusted)


def _original(value,*,stage,expected,spec,replay,checker,identity_ref):
    p.validate_record('OriginalSnapshotV2',value);p.validate_binding(value['binding'],replay.binding)
    p.require(value['epoch']==replay.epoch and value['stage']==stage
      and value['identity']==identity_ref and value['recipe']==spec
      and value['observation']==expected['observation'],'BINDING')
    receipt,streams=replay.command(value['preservation'],phase_id=stage,
      command_id='installed-preservation',argv=commands.installed_psql_argv(),
      stdin=epoch.preservation_input_for_source(spec,target=replay.installed,
          expected_epoch=replay.epoch,source_reader=replay.source_reader),
      seconds=profile.READBACK_SECONDS,prefix='capture:'+stage+':preservation')
    result=epoch.preservation_result_for_source(streams['stdout'],spec=spec,
               expected_epoch=replay.epoch,source_reader=replay.source_reader)
    checker.capture(value['catalog'],stage)
    return result,receipt


def _history(flat,replay):
    history=[]
    for phase in ('FOUNDATION_HISTORY','FINAL_HISTORY'):
        items=[item for item in flat if item['id']==phase];p.require(len(items)==1,'SHAPE')
        stdin=commands.history_input(target=replay.witness) if phase=='FOUNDATION_HISTORY' else metadata.query(
          target=replay.witness,history_select_exact=metadata.history_select(replay.witness),
          source_reader=replay.source_reader)
        _,streams=replay.command(items[0]['command'],phase_id=phase,command_id='witness-history',
          argv=commands.psql_argv(read_only=True),stdin=stdin,
          seconds=profile.READBACK_SECONDS,prefix='phase:'+phase)
        if phase=='FOUNDATION_HISTORY':result=commands.history_result(streams['stdout'])
        else:
            parsed=metadata.parse(streams['stdout'],expected_target=replay.witness)
            result=commands.history_result(p.canonical(parsed['history']))
        history.append(result)
    p.require(p.canonical(history[0])==p.canonical(history[1]),'HASH')


def _checkpoint(index,*,root,before,resources,reader,wait,shutdown,identity_ref,deadline):
    import witness_parent_authority as authority
    deadline=float(deadline)
    created,created_ref=store.read_stage(root,'created',deadline=deadline)
    identity,_=store.read_stage(root,'identity',deadline=deadline)
    # The private join must name the SAME identity command independently replayed
    # among the exact219 observations; mutually consistent private refs are insufficient.
    p.require(identity['command']==identity_ref,'IDENTITY')
    joined,joined_ref=store.read_stage(root,'checkpoint',deadline=deadline)
    p.require(index['disposal_checkpoint']['path']==str(root/p.ARTIFACT_NAMES['disposal-resource-checkpoint'])
              and reader(index['disposal_checkpoint'])==p.canonical(joined),'HASH')
    # Before publication the actual outer wait bounds these private observations.
    # This Source-constructed expectation is not a ParentPublished record/cap.
    authority._private_join(created,identity,joined,before=before,
      published={'created':created_ref,'published_at':wait['completed_at']},
      resources=resources,root=root,reader=reader,shutdown=shutdown)
    return joined,joined_ref


def replay_v2(record,*,root,expected_source,expected_installed,expected_legacy,
              source_reader,expected_epoch,deadline=None):
    """Live callers pass their SAME anchored deadline. Historical default600 is
    only computational containment; it grants no lease, publication or renewal.
    """
    deadline=_deadline(deadline);p.enum(expected_epoch,('prefixture','ready'))
    record=p.validate_record('ConformanceRecordV2',record)
    p.require(record['epoch']==expected_epoch and record['source']==expected_source,'BINDING')
    old.egress.attempt_root(root);p.validate_root(root,deadline=deadline);reader=_reader(root,deadline)
    inventory=engine.validate_reader(source_reader,expected_source=expected_source)
    before=store.validate_before(source_reader.parent_before,root=root,expected_source=expected_source,
             expected_epoch=expected_epoch,identities=expected_installed['identities'])
    before_ref=source_reader.parent_before_ref
    p.require(before_ref=={'path':str(store.paths(root)[1]['before']),
                          'sha256':p.digest(p.canonical(before))},'HASH')
    p.require(before['expected_installed']==expected_installed
              and before['expected_legacy']==expected_legacy,'BINDING')
    source_hashes=inventory['execution_files']
    for name,wanted in source_hashes.items():
        p.require(time.monotonic()<deadline,'LIMIT')
        raw=source_reader(name);p.require(type(raw) is bytes and p.digest(raw)==wanted,'SOURCE')
        p.require(time.monotonic()<deadline,'LIMIT')
    bound=profile.validate_source(expected_source,reader=source_reader)
    p.require(record['migrations']==bound['foundation']+bound['canonical']+bound['extensions'],'SOURCE')
    index=p.decode(reader(record['captured_application']),'AttemptIndexV2');binding=index['binding']
    p.validate_binding(binding,before['binding'])
    p.require(index['epoch']==expected_epoch and index['status']=='PASS'
              and type(index['controller_exit']) is int and index['controller_exit']==0,'VALUE')
    p.require(record['installed_identities']==expected_installed['identities'],'IDENTITY')
    p.require(binding['profile_sha256']==bound['profile_sha256']
              and binding['manifest_sha256']==bound['manifest_sha256'],'BINDING')
    for field in ('installed_before','installed_after','comparison'):
        p.require(record[field]==index[field],'HASH')
    profile.validate_profile(old._json(reader(index['profile'])))
    protected=expected_installed['protected'];spec=expected_installed['preservation']
    protected_ids=frozenset(item for group in protected['ids'].values() for item in group)
    for field in ('protected_before','protected_after'):
        p.require(old._json(reader(index[field]))==protected,'IDENTITY')
    launch=old._json(reader(index['controller_launch']));modules=old._modules()
    modules['witness_launch'].validate_launch_v2(launch,expected_epoch=expected_epoch,root=root,
        binding=binding,source_reader=source_reader)
    p.require(reader(launch['policy'])==old.egress.policy(root)
              and reader(launch['program'])==source_reader(present.PROGRAM_PATH),'SOURCE')
    wait=old._json(reader(index['controller_wait']))
    modules['witness_launch'].validate_wait_v2(wait,expected_epoch=expected_epoch,
       launch=launch,launch_ref=index['controller_launch'],reader=reader,source_reader=source_reader)
    modules['witness_legacy'].validate_legacy(old._json(reader(record['legacy_provenance'])),
                                               expected=expected_legacy,reader=reader)
    envelope=old._json(reader(index['gateway']))
    events,jobs,ledger=_gateway(envelope,binding=binding,root=root,protected=protected_ids,
       reader=reader,source_reader=source_reader,before=before,launch=launch,wait=wait)
    resources=old._json(reader(index['resources']))
    ids=_resources(resources,expected_epoch=expected_epoch,binding=binding,protected=protected_ids,
       source_hashes=source_hashes,inventory=bound,events=events,jobs=jobs,root=root,
       reader=reader,source_reader=source_reader)
    p.require(record['rehearsal_identities']==ids,'IDENTITY')
    targets=[]
    for key in ('target_identity','installed_identity'):
        receipt=p.decode(reader(resources[key]),'CommandReceiptV2')
        targets.append(commands.identity_result(reader(receipt['stdout'])))
    if expected_epoch=='ready':
        historical_ready.validate_record(record,source_reader=source_reader,deadline=deadline)
    replay=phases.ReplayV2(expected_epoch=expected_epoch,binding=binding,root=root,reader=reader,
      source_reader=source_reader,ledger_sha256=ledger,started_at=launch['started_at'],
      completed_at=wait['completed_at'],witness_target=targets[0],installed_target=targets[1])
    old._identity(resources['installed_identity'],installed=True,replay=replay)
    old._identity(resources['target_identity'],installed=False,replay=replay)
    flat=[p.decode(reader(ref),'Phase') for ref in index['phases']]
    p.require(all(ref['path']==str(root/p.ARTIFACT_NAMES['phase-record:'+str(i+1)])
                 for i,ref in enumerate(index['phases'])),'PATH')
    mutations=[item for item in flat if item['direction'] in ('FOUNDATION','UP','DOWN')]
    coverage=replay.migrations(mutations,inventory=bound,jobs=envelope['jobs']);_history(flat,replay)
    snapshots=[p.decode(reader(record[key]),'OriginalSnapshotV2')
               for key in ('installed_before','installed_after')]
    first=p.decode(reader(snapshots[0]['catalog']),'CatalogCaptureV2')
    server=p.decode(reader(first['raw_catalog']),'RawCatalog')['server']
    checker=catalogs.CatalogsV2(replay,resources=ids,installed=expected_installed['identities'],
                expected_server=server,source_hashes=source_hashes,deadline=deadline)
    results=[_original(value,stage=stage,expected=expected_installed,spec=spec,replay=replay,
         checker=checker,identity_ref=resources['installed_identity'])
         for stage,value in zip(('I0','I1'),snapshots)]
    p.require(p.canonical(results[0][0])==p.canonical(results[1][0]),'HASH')
    p.require(p._time(launch['program_selected_at'])<=p._time(results[0][1]['started_at']),'SOURCE')
    rehearsal=old._json(reader(record['rehearsal_catalog']))
    comparison=checker.recompute(rehearsal,comparison_ref=record['comparison'])
    pe=p.decode(reader(rehearsal['present_layout']),'PresentLayoutEvidence')
    p.require(pe['program']==launch['program'],'SOURCE')
    old._chronology(flat,replay=replay,checker=checker,migration_phases=mutations,
       identity_refs=(resources['installed_identity'],resources['target_identity']),
       originals=snapshots,workers=wait['workers'])
    bootstrap=next(value for _,value,_ in replay.commands.values() if value['command_id']=='native-bootstrap')
    p.require(all(p._time(checker.captures['I0'][3]['completed_at'])<=p._time(event['at'])
                 <=p._time(bootstrap['completed_at']) for event in events),'VALUE')
    stopped=old._json(reader(index['shutdown']))
    modules['witness_shutdown'].validate_shutdown(stopped,binding=binding,resources=ids,protected=protected,
       reader=reader,not_before=replay.commands[flat[-1]['command']['path']][1]['completed_at'],
       not_after=wait['completed_at'])
    _checkpoint(index,root=root,before=before,resources=ids,reader=reader,wait=wait,shutdown=stopped,
                identity_ref=resources['target_identity'],deadline=deadline)
    installed={'system_identifier':targets[1].system_identifier,
      'history_sha256':results[0][0]['history_sha256'],
      'identity_receipt':deepcopy(snapshots[0]['identity']),
      'preservation_receipt':deepcopy(snapshots[0]['preservation']),
      'preservation_spec':deepcopy(spec),'protected':deepcopy(protected),
      'protected_source':'retained-root-before','parent_before':before_ref}
    p.require(time.monotonic()<deadline,'LIMIT')
    return {'record':record,'coverage':coverage,'comparison':comparison,
            'epoch':expected_epoch,'installed':installed}


def assemble_v2(index_ref,*,rehearsal_catalog_ref,legacy_ref,root,expected_source,
                expected_installed,expected_legacy,source_reader,expected_epoch,deadline):
    """Pure record builder. Full replay is mandatory at the publication boundary."""
    p.require(deadline is not None,'LIMIT');deadline=_deadline(deadline)
    old.egress.attempt_root(root);p.validate_root(root,deadline=deadline);reader=_reader(root,deadline)
    engine.validate_reader(source_reader,expected_source=expected_source)
    index=p.decode(reader(index_ref),'AttemptIndexV2')
    p.require(index['epoch']==expected_epoch,'BINDING')
    bound=profile.validate_source(expected_source,reader=source_reader)
    resources=old._json(reader(index['resources']))
    record=p.validate_record('ConformanceRecordV2',{'version':2,'epoch':expected_epoch,
      'kind':'next-ten-witness-schema-conformance-v2','source':expected_source,
      'migrations':bound['foundation']+bound['canonical']+bound['extensions'],
      'installed_identities':expected_installed['identities'],'rehearsal_identities':resources['ids'],
      'captured_application':index_ref,'installed_before':index['installed_before'],
      'installed_after':index['installed_after'],'rehearsal_catalog':rehearsal_catalog_ref,
      'comparison':index['comparison'],'legacy_provenance':legacy_ref})
    p.require(time.monotonic()<deadline,'LIMIT');return record
