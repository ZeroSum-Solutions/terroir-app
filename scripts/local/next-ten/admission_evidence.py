"""Consumed v2 entry evidence. Pure replay never substitutes an envelope for authority."""
from copy import deepcopy
import os
from pathlib import Path
import re
import witness_admission as witness
import witness_commands as commands
import witness_protocol as p

SOURCE_FILES=('scripts/local/next-ten/admission_evidence.py',)
KIND='next-ten-admission-evidence'
LIVE='next-ten-admitted-live-run'
REGISTRY='next-ten-admitted-registry'


def _root(window):
    p.hex_value(window,32)
    return commands.f.ROOT/'.tmp/next-ten-20261014'/('admission-'+window)


def _body(ref,reader):
    p.validate_record('ArtifactRef',ref);raw=reader(ref)
    p.require(type(raw) is bytes and 0<len(raw)<=p.MAX_BYTES and p.digest(raw)==ref['sha256'],'HASH')
    return raw


def evidence_root(ref):
    p.validate_record('ArtifactRef',ref);path=Path(ref['path']);root=path.parent
    p.require(root.parent==commands.f.ROOT/'.tmp/next-ten-20261014'
        and re.fullmatch(r'admission-[0-9a-f]{32}',root.name) is not None
        and path.name=='admission.json','PATH')
    return root


def _write(root,name,raw,*,deadline):
    p.require(type(deadline) is float,'LIMIT')
    witness._budget(deadline);p.validate_root(root,deadline=deadline)
    p.enum(name,('binding.json','manifest.json','admission.json'))
    p.require(type(raw) is bytes and 0<len(raw)<=p.MAX_BYTES,'LIMIT')
    witness._budget(deadline)
    with os.fdopen(os.open(root/name,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600),'wb',buffering=0) as output:
        offset=0
        while offset<len(raw):
            witness._budget(deadline);written=output.write(raw[offset:offset+65536])
            p.require(type(written) is int and written>0,'IO');offset+=written
        witness._budget(deadline);os.fsync(output.fileno())
    witness._budget(deadline)
    directory=os.open(root,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try:witness._budget(deadline);os.fsync(directory)
    finally:os.close(directory)
    ref={'path':str(root/name),'sha256':p.digest(raw)}
    p.require(p.read_ref(ref,root=root,limit=p.MAX_BYTES,deadline=deadline)==raw,'IO')
    witness._budget(deadline);return ref


def run_binding(*,purpose,criterion,challenge,browser=None):
    p.enum(purpose,('auth','bootstrap','fixture','types','browser'));p.hex_value(challenge,32)
    p.require(type(criterion) is str and
        (criterion=='T0' if purpose=='bootstrap' else criterion=='REGISTRY' if purpose=='fixture'
         else criterion in ('write','check','capture') if purpose=='types'
         else re.fullmatch(r'(?:T0|C(?:[1-9]|10))',criterion) is not None),'BINDING')
    value=dict(purpose=purpose,criterion=criterion,challenge=challenge)
    if purpose=='browser':
        p.require(re.fullmatch(r'C(?:[1-9]|10)',criterion) is not None,'BINDING')
        p.exact(browser,('matrix','action','producer','registry_sha256'))
        p.enum(browser['matrix'],('320-daylight','320-nocturne','390-daylight','390-nocturne'))
        p.enum(browser['action'],('bind','attest','readback'));p.hex_value(browser['registry_sha256'])
        import producer_record
        producer_record.reference(browser['producer'],suffix='before.json');value.update(deepcopy(browser))
    else:p.require(browser is None,'TYPE')
    return value


def checked_run(value):
    p.require(type(value) is dict,'TYPE')
    keys=('purpose','criterion','challenge');browser=None
    if value.get('purpose')=='browser':
        detail=('matrix','action','producer','registry_sha256');p.exact(value,(*keys,*detail))
        browser={key:value[key] for key in detail}
    else:p.exact(value,keys)
    return run_binding(**{key:value[key] for key in keys},browser=browser)


def parent_window(run):
    return p.digest(p.canonical(dict(version=2,kind='next-ten-ready-consuming-run',run=checked_run(run))))[:32]


def capture_membership(run,phase):
    run=checked_run(run);p.enum(phase,('before','after'));parent=parent_window(run)
    value=dict(version=2,kind='next-ten-ready-consuming-capture',parent_window=parent,run=run,phase=phase)
    return {**value,'window':p.digest(p.canonical(value))[:32]}


def interval(value):
    p.require(value is not None,'UNSUPPORTED');p.exact(value,('started_at','completed_at'))
    start,end=p._time(value['started_at']),p._time(value['completed_at'])
    p.require(0<=(end-start).total_seconds()<=600,'LIMIT');return start,end


def publish(context,report,*,criterion,challenge):
    import schema_admission
    schema_admission.validate_scope(context)
    return _publish(context,report,run_binding(purpose=context.purpose,criterion=criterion,challenge=challenge))


def _publish(context,report,run):
    """Only a minted live scope writes; final metadata guard precedes retention."""
    import schema_admission as schema
    schema.validate_scope(context);context.guard_metadata()
    p.require(context.purpose!='completion','BINDING')
    p.require(type(report) is dict and context.root==_root(context.window),'PATH')
    guards=context.ready_guards
    p.require(context.run==run and context.window==parent_window(run)
        and [row['phase'] for row in guards]==['before','after'],'BINDING')
    value={'version':2,'kind':KIND,'source':context.source,'identities':context.identities,
        'run':run,'report_sha256':p.digest(p.canonical(report)),'window':context.window,
        'binding':_write(context.root,'binding.json',context._raw_binding,deadline=context.deadline),
        'manifest':_write(context.root,'manifest.json',context._raw_manifest,deadline=context.deadline),
        'target':context.target.system_identifier,'protected':context.protected,
        'trusted':context.trusted,'origin':context.origin_bundle,'guards':guards}
    return _write(context.root,'admission.json',p.canonical(value),deadline=context.deadline)


def wrap(context,report,*,criterion,challenge,registry=False):
    p.require(type(registry) is bool,'TYPE')
    ref=publish(context,report,criterion=criterion,challenge=challenge)
    return {'version':2,'kind':REGISTRY if registry else LIVE,
        'registry' if registry else 'report':report,'admission':ref}


def _shape(value,*,ref,source,identities,run,report,binding_value,manifest,reader):
    p.exact(value,('version','kind','source','identities','run','report_sha256','window',
        'binding','manifest','target','protected','trusted','origin','guards'))
    p.require(type(value['version']) is int and value['version']==2 and value['kind']==KIND
        and value['source']==source and value['identities']==identities and value['run']==run
        and value['report_sha256']==p.digest(p.canonical(report)),'BINDING')
    root=_root(parent_window(run));p.require(value['window']==parent_window(run)
        and ref['path']==str(root/'admission.json'),'PATH')
    for key in ('binding','manifest'):
        p.validate_record('ArtifactRef',value[key]);p.require(value[key]['path']==str(root/(key+'.json')),'PATH')
    bound=witness.decode(_body(value['binding'],reader));actual_manifest=witness.decode(_body(value['manifest'],reader))
    p.require(bound==binding_value and actual_manifest==manifest,'SOURCE')
    witness.binding(bound,source=source,identities=identities,migrations=manifest['migrations'],purpose=run['purpose'])
    p.exact(value['trusted'],('completion','prerequisites'))
    p.require(type(value['protected']) is dict and type(value['origin']) is dict,'TYPE')
    target=commands.Target(value['target']);guards=value['guards']
    p.require(type(guards) is list and len(guards)==2,'BINDING')
    windows={value['window']}
    for phase,row in zip(('before','after'),guards):
        p.exact(row,('phase','window','guard'));p.hex_value(row['window'],32)
        p.require(row['phase']==phase and row['window']==capture_membership(run,phase)['window']
            and row['window'] not in windows,'BINDING');windows.add(row['window'])
        p.validate_record('ArtifactRef',row['guard'])
        p.require(row['guard']['path']==str(_root(row['window'])/'ready-guard.json'),'PATH')
    return target


def _verify_graph(value,*,source,identities,target,source_reader,reader,deadline=None):
    """Authenticate current witness and historical origin before command replay."""
    reader=witness._budget_reader(reader,deadline);source_reader=witness._budget_reader(source_reader,deadline)
    import fixture_completion_v2_root as ready
    bound=witness.decode(_body(value['binding'],reader))
    current=witness.registered(bound,source=source,identities=identities,source_reader=source_reader,reader=reader,deadline=deadline)
    p.require(current['target']==target and current['protected']==value['protected'],'IDENTITY')
    origin=witness.verify_origin(value['origin'],expected=value['trusted']['prerequisites'],
        identities=identities,target=target,source_reader=source_reader,reader=reader,deadline=deadline)
    expected=origin['prerequisites']
    import schema_admission
    schema_admission._current_completion_sources(expected,source_reader)
    checked=ready.verify_confirmed(value['trusted']['completion'],expected=expected,
        identities=identities,target=target,reader=reader,deadline=deadline)
    witness.ready_lineage(current,source=source,value=bound,expected=expected,completion=checked)
    witness._budget(deadline)
    return origin


def verify_guards(value,*,run,source,identities,target,reader,execution_interval,deadline=None):
    """Real command replay with caller-owned interval, independent of graph IO."""
    import fixture_completion_v2_root as ready
    start,end=interval(execution_interval);previous=start
    reader=witness._budget_reader(reader,deadline)
    p.require(type(value['guards']) is list and len(value['guards'])==2,'BINDING')
    for phase,row in zip(('before','after'),value['guards']):
        member=capture_membership(run,phase)
        p.require(row==dict(phase=phase,window=member['window'],guard=row['guard']),'BINDING')
        guard=witness.decode(_body(row['guard'],reader))
        expected={'source':source,**value['trusted'],'protected':value['protected'],
            'window':member['window'],'membership':member,'execution_interval':execution_interval}
        ready.verify_ready_guard(guard,expected=expected,identities=identities,target=target,
            reader=reader,root=_root(member['window']),deadline=deadline)
        command=witness.decode(_body(guard['command'],reader))
        first,last=p._time(command['started_at']),p._time(command['completed_at'])
        p.require(previous<=first<=last<=end,'VALUE');previous=last
    witness._budget(deadline)


def verify(ref,*,source,identities,purpose,criterion,challenge,report,binding_value,manifest,reader,source_reader,browser=None,execution_interval=None,deadline=None):
    witness._budget(deadline)
    reader=witness._budget_reader(reader,deadline);source_reader=witness._budget_reader(source_reader,deadline)
    run=run_binding(purpose=purpose,criterion=criterion,challenge=challenge,browser=browser)
    interval(execution_interval)
    evidence_root(ref)  # Reject foreign paths BEFORE invoking any private reader.
    value=witness.decode(_body(ref,reader))
    target=_shape(value,ref=ref,source=source,identities=identities,run=run,report=report,
        binding_value=binding_value,manifest=manifest,reader=reader)
    _verify_graph(value,source=source,identities=identities,target=target,source_reader=source_reader,reader=reader,deadline=deadline)
    verify_guards(value,run=run,source=source,identities=identities,target=target,
        reader=reader,execution_interval=execution_interval,deadline=deadline)
    witness._budget(deadline)
    return {'admission_sha256':ref['sha256'],'window':value['window'],
        'ready_windows':[row['window'] for row in value['guards']]}


def unwrap(value,*,kind,**expected):
    p.enum(kind,(LIVE,REGISTRY));key='report' if kind==LIVE else 'registry'
    p.exact(value,('version','kind',key,'admission'))
    p.require(type(value['version']) is int and value['version']==2 and value['kind']==kind,'TYPE')
    result=verify(value['admission'],report=value[key],**expected)
    return deepcopy(value[key]),result


def browser_entry(context,projection,*,criterion,matrix,action,challenge,producer,registry_sha256):
    import schema_admission
    schema_admission.validate_scope(context,purpose='browser')
    detail=dict(matrix=matrix,action=action,producer=producer,registry_sha256=registry_sha256)
    return _publish(context,projection,run_binding(purpose='browser',criterion=criterion,challenge=challenge,browser=detail))


def verify_browser_entry(ref,*,projection,source,identities,criterion,matrix,action,challenge,
        producer,registry_sha256,binding_value,manifest,reader,source_reader,execution_interval=None,deadline=None):
    return verify(ref,source=source,identities=identities,purpose='browser',criterion=criterion,
        challenge=challenge,report=projection,binding_value=binding_value,manifest=manifest,
        reader=reader,source_reader=source_reader,
        execution_interval=execution_interval,deadline=deadline,
        browser=dict(matrix=matrix,action=action,producer=producer,registry_sha256=registry_sha256))


def private_reader(ref,*,deadline=None):
    """Fixed artifact families only; field-specific parsers narrow every ref first."""
    witness._budget(deadline)
    p.validate_record('ArtifactRef',ref);path=Path(ref['path']);c=__import__('witness_original').completion_module()
    work=commands.f.ROOT/'.tmp/next-ten-20261014';relative=None
    if path.is_relative_to(work):
        parts=path.relative_to(work).parts
        p.require(parts in (('auth-http-fixtures.json',),('browser-fixtures.json',)) or
            len(parts)>=2 and (parts[0] in ('fixture-completion-v2','types-transition-v2')
            or re.fullmatch(r'admission-[0-9a-f]{32}',parts[0]) is not None),'PATH');relative=work
    elif path.is_relative_to(commands.f.ROOT/'.tmp'):
        parts=path.relative_to(commands.f.ROOT/'.tmp').parts
        p.require(len(parts)>=2 and re.fullmatch(r'w-[0-9a-f]{16}',parts[0]) is not None,'PATH');relative=commands.f.ROOT/'.tmp'
    else:
        parts=path.relative_to(c.GOAL/'attempts').parts if path.is_relative_to(c.GOAL/'attempts') else ()
        p.require(len(parts)>=2 and re.fullmatch(r'types-[0-9a-f]{32}',parts[0]) is not None,'PATH');relative=c.GOAL/'attempts'
    raw=c.types.c.regular(path,relative,True,limit=p.MAX_BYTES,deadline=deadline)
    p.require(p.digest(raw)==ref['sha256'],'HASH');witness._budget(deadline);return raw


def verifier_input(proof,manifest,attempt_dir,contract,*,deadline=None):
    """Replay retained input only, with no live schema pointer or daemon query."""
    if type(proof.get('version')) is int and proof['version']==1:
        p.require('admission_input' not in proof and 'kind' not in proof,'TYPE');return None
    p.require(type(proof.get('version')) is int and proof['version']==2
        and proof.get('kind')=='next-ten-admitted-verification','TYPE')
    witness._budget(deadline);ref=p.validate_record('ArtifactRef',proof.get('admission_input'))
    p.require(ref['path']==str(attempt_dir/'schema-admission-input.json'),'PATH')
    options={} if deadline is None else dict(deadline=deadline)
    raw=contract.regular(Path(ref['path']),attempt_dir,True,limit=1024*1024,**options)
    p.require(p.digest(raw)==ref['sha256'],'HASH');bound=witness.decode(raw)
    witness.binding(bound,source=proof['source'],identities=manifest['identities'],
        migrations=manifest['migrations'],purpose='bootstrap' if proof['criterion']=='T0' else 'auth')
    witness._budget(deadline)
    if deadline is None:return {'binding_value':bound,'reader':private_reader,'source_reader':contract.source_file}
    captured=deadline
    def read_private(ref,*,deadline=captured):
        p.require(type(deadline) is float and deadline==captured,'LIMIT');witness._budget(captured)
        raw=private_reader(ref,deadline=captured);witness._budget(captured);return raw
    def read_source(name,*,deadline=captured):
        p.require(type(deadline) is float and deadline==captured,'LIMIT');witness._budget(captured)
        raw=contract.source_file(name,deadline=captured);witness._budget(captured);return raw
    return {'binding_value':bound,'reader':read_private,'source_reader':read_source,'deadline':captured}
