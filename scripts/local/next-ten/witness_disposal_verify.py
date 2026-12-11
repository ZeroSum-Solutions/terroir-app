"""Same fixed byte proof for P and O; no deletion, clear, S or JSON authority."""
from copy import deepcopy
from pathlib import Path
import weakref
import witness_protocol as p
import witness_disposal as legacy
import witness_disposal_policy as policy
import witness_disposal_staged_contract as contract
import witness_disposal_staged_io as staged_io

SOURCE_FILES=('scripts/local/next-ten/witness_disposal_verify.py',*contract.SOURCE_FILES,*staged_io.SOURCE_FILES)
_RESULTS={}


class VerifiedBackup:
    __slots__=('__weakref__',)
    def __new__(cls,*args,**kwargs):raise p.ProtocolError('UNSUPPORTED')
    def __setattr__(self,*args):raise p.ProtocolError('UNSUPPORTED')


def _mint(actor,deadline,facts):
    p.read_budget(deadline);sealed=deepcopy(facts);p.read_budget(deadline)
    result=object.__new__(VerifiedBackup);key=id(result)
    _RESULTS[key]=(weakref.ref(result,lambda _:_RESULTS.pop(key,None)),actor,deadline,sealed)
    try:p.read_budget(deadline)
    except BaseException:_RESULTS.pop(key,None);raise
    return result


def validate_owner_result(value,*,owner):
    native=__import__('witness_owner_final_fresh');native.validate_owner_final_fresh(owner)
    row=_RESULTS.get(id(value))
    p.require(type(value) is VerifiedBackup and row is not None and row[0]() is value
      and row[1] is owner and row[2]==owner.effect_deadline(),'BINDING')
    p.read_budget(row[2]);return value


def owner_result_facts(value,*,owner):
    validate_owner_result(value,owner=owner);return deepcopy(_RESULTS[id(value)][3])


def _expected(actor):
    return dict(binding=actor.parent.binding,source=actor.parent.expected_source,
      parent_publication=actor.parent.published_ref,checkpoint=actor.parent.checkpoint_ref,
      resources=actor.resources,policy_sha256=policy.POLICY_SHA256)


def verify_parent(session):
    import witness_disposal_stages as stages
    p.require(type(session) is stages._Session,'UNSUPPORTED');session.guard('gone' if session.phase=='REMOVED_DURABLE' else
      ('all' if not session.done else ('container-gone','volume-gone','gone')[len(session.done)-1]))
    complete=session.phase=='REMOVED_DURABLE'
    expected=_expected(session)
    if complete:
        contract.validate_complete(session.outcome,destination=str(session.destination),**expected)
        p.require(session.outcome['work_inventory']==session.work_ref
          and session.outcome['backup_manifest']==session.manifest,'BINDING')
    facts=dict(folder=session.folder,binding=session.parent.binding,epoch=session.parent.epoch,
      work_ref=session.work_ref,manifest=session.manifest,destination=session.destination,
      work_path=session.destination if complete else legacy.f.WORKDIR,expected_work=session.work,
      resources=session.resources,pin=session.pin,shutdown=session.shutdown,process=session.process,
      argv=session.argv,identifier=session.identifier,final=session.final,final_ref=session.final_ref,
      creation_label=session.parent.creation_label,manifest_bytes=session.manifest_bytes,
      intent=session.intent,phase='COMPLETE' if complete else ('DELETING' if session.phase=='DELETING' else 'READY'),deleted=len(session.done))
    result=_verify(facts,session.deadline)
    session.guard('gone' if complete or len(session.done)==3 else
      ('all' if not session.done else ('container-gone','volume-gone')[len(session.done)-1]))
    p.read_budget(session.deadline);return _mint(session,session.deadline,result)


def verify_owner(owner):
    native=__import__('witness_owner_final_fresh');native.validate_owner_final_fresh(owner)
    # Only this fixed Native getter may compile O expectations. A dict cannot
    # enter this public verifier or manufacture an actor/result/observation.
    inputs=native.owner_backup_inputs(owner);bound=owner.effect_deadline()
    folder=legacy.BACKUPS/inputs['before']['binding']['attempt_id']
    destination=legacy.WORK_ARCHIVES/inputs['before']['binding']['attempt_id']
    expected=dict(binding=inputs['before']['binding'],source=inputs['source'],
      parent_publication=inputs['published_ref'],checkpoint=inputs['checkpoint_ref'],
      resources=inputs['resources'],policy_sha256=policy.POLICY_SHA256)
    complete=contract.validate_complete(inputs['completion'],destination=str(destination),**expected)
    p.require(inputs['work_inventory']==complete['work_inventory']
      and inputs['backup_manifest']==complete['backup_manifest'],'BINDING')
    environment=getattr(native,'verify_owner_environment',None);p.require(callable(environment),'UNSUPPORTED')
    daemon=native.OwnerReadOnlyDaemon(owner);before_environment=environment(owner,daemon)
    facts=dict(folder=folder,binding=expected['binding'],epoch=inputs['epoch'],
      work_ref=complete['work_inventory'],manifest=complete['backup_manifest'],destination=destination,
      work_path=destination,expected_work=None,resources=inputs['resources'],pin=inputs['checkpoint'],
      shutdown=inputs['shutdown'],process=inputs['process'],argv=tuple(inputs['expected_argv']),
      identifier=inputs['target'],final=inputs['final_metadata'],final_ref=inputs['metadata_ref'],
      creation_label=inputs['creation_label'],manifest_bytes=None,
      intent={**{key:complete[key] for key in contract.BASE_KEYS},'status':'INCOMPLETE'},phase='COMPLETE',deleted=3)
    result=_verify(facts,bound)
    p.require(p.read_ref(inputs['completion_ref'],root=folder,limit=65536,deadline=bound)
      ==p.canonical(complete),'HASH')
    after_environment=environment(owner,daemon)
    for observed in (before_environment,after_environment):
        p.exact(observed,('protected_sha256','owned_sha256','observation_sha256','source_sha256','resource_absence_sha256'))
        for digest in observed.values():p.hex_value(digest)
    p.require(before_environment==after_environment,'IDENTITY')
    result.update(environment_before=before_environment,environment_after=after_environment,completion=inputs['completion_ref'],
      expected_inputs_sha256=p.digest(p.canonical(inputs)))
    native.validate_owner_final_fresh(owner)
    p.read_budget(bound);return _mint(owner,bound,result)


def _verify(facts,bound):
    """Private fixed P/O compiler inputs only; no external reader/callback."""
    p.read_budget(bound);folder=facts['folder'];work_ref=facts['work_ref']
    staged_io.check_leaves(folder,phase=facts['phase'],deleted=facts['deleted'],deadline=bound)
    intent_raw=p.canonical(facts['intent'])
    intent_ref={'path':str(folder/'intent.json'),'sha256':p.digest(intent_raw)}
    p.require(p.read_ref(intent_ref,root=folder,limit=65536,deadline=bound)==intent_raw,'HASH')
    sidecar=staged_io.read_work(folder,work_ref,expected_values=dict(binding=facts['binding'],
      epoch=facts['epoch'],policy_sha256=policy.POLICY_SHA256,workdir=str(legacy.f.WORKDIR),
      destination=str(facts['destination'])),deadline=bound)
    if facts['expected_work'] is not None:p.require(sidecar['inventory']==facts['expected_work'],'HASH')
    raw=p.read_ref(facts['manifest'],root=folder,limit=p.MAX_BYTES,deadline=bound)
    if facts['manifest_bytes'] is not None:p.require(raw==facts['manifest_bytes'],'HASH')
    value=contract.validate_manifest(staged_io._json(raw),work_ref=work_ref)
    captures=value['captures'];packages=[];source=policy.record()
    p.require(value['limits']=={'archive_bytes':source['limits']['archive_bytes'],
      'total_bytes':source['limits']['total_archive_bytes'],'logs_bytes':source['limits']['logs_bytes']},'SOURCE')
    p.require(sum(row['bytes'] for row in captures)<=source['limits']['total_archive_bytes'],'LIMIT')
    for row,name in zip(captures,contract.CAPTURE_NAMES):
        p.read_budget(bound);p.require(row['archive']==str(folder/name),'PATH')
        legacy.io.verify_capture(row,deadline=bound)
        saved={'path':str(folder/(name+'.receipt.json')),'sha256':p.digest(p.canonical(row))}
        p.require(p.read_ref(saved,root=folder,limit=65536,deadline=bound)==p.canonical(row),'HASH')
    for row,root in zip(captures,('/',*legacy.state.PATHS)):
        p.read_budget(bound)
        inventory,files=legacy.archive.inventory(Path(row['archive']),root=root,
          special_members=source['image']['special_members'],deadline=bound)
        p.require(inventory['sha256']==row['sha256'] and inventory['bytes']==row['bytes'],'HASH');packages.append((inventory,files))
    p.require(p.canonical([row for row,_ in packages])==p.canonical(value['inventories']),'HASH')
    coverage=legacy.namespace.coverage_v2(packages,system_identifier=facts['identifier'],final_metadata=facts['final'],
      metadata_ref=facts['final_ref'],expected_argv=facts['argv'],changes=value['rootfs_changes'],deadline=bound)
    p.require(p.canonical(coverage)==p.canonical(value['coverage']),'HASH')
    log=captures[5]
    p.require(p.canonical(legacy.logs.inspect(Path(log['archive']),deadline=bound))==p.canonical(value['log_integrity']),'HASH')
    for kind,row in zip(('container','volume','network'),captures[6:]):
        p.read_budget(bound)
        info=legacy._json(p.read_ref({'path':row['archive'],'sha256':row['sha256']},root=folder,limit=8*1024**2,deadline=bound))
        pin=facts['pin'];resources=facts['resources']
        if kind=='container':
            legacy.namespace.inspect_v2(info,resources=resources,expected_process=facts['process'])
            actual=legacy.state.stopped(info,resources=resources,expected=facts['shutdown']['after'],volume_pin=pin['volume'])
            life=actual['lifecycle'];running=pin['running_lifecycle']
            p.require(actual['created_at']==pin['created_at'] and life['started_at']==running['started_at']
              and life['restart_count']==running['restart_count'] and p._time(facts['shutdown']['command']['started_at'])
              <=p._time(life['finished_at'])<=p._time(facts['shutdown']['command']['completed_at']),'IDENTITY')
        elif kind=='volume':p.require(legacy.state.volume(info,creation_label=facts['creation_label'])==pin['volume'],'IDENTITY')
        else:p.require(legacy.state.network(info,resources=resources,peers=(resources['db_container'],))==pin['network'],'IDENTITY')
    p.require(legacy._work_inventory(facts['work_path'],deadline=bound)==sidecar['inventory'],'HASH')
    for row in captures:p.read_budget(bound);legacy.io.verify_capture(row,deadline=bound)
    p.require(p.read_ref(facts['manifest'],root=folder,limit=p.MAX_BYTES,deadline=bound)==raw,'HASH')
    staged_io.read_work(folder,work_ref,expected_values=dict(binding=facts['binding'],epoch=facts['epoch'],
      policy_sha256=policy.POLICY_SHA256,workdir=str(legacy.f.WORKDIR),destination=str(facts['destination'])),deadline=bound)
    staged_io.check_leaves(folder,phase=facts['phase'],deleted=facts['deleted'],deadline=bound)
    inputs={key:facts[key] for key in ('binding','epoch','resources','pin','shutdown','process','identifier','final','final_ref','creation_label','intent')}
    inputs['argv']=list(facts['argv']);inputs['destination']=str(facts['destination'])
    p.read_budget(bound);return dict(inputs_sha256=p.digest(p.canonical(inputs)),manifest=facts['manifest'],work_inventory=work_ref,
      captures=len(captures),work_files=len(sidecar['inventory']))
