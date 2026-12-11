"""Consume fixed Node waits and private Ready entries inside real browser times.

The Node callback supplies each driver interval. Playwright supplies the enclosing
case interval, and the Root command supplies the enclosing process interval.
None grants process-group absence or replaces registered producer authority.
"""
import base64
from datetime import datetime, timedelta, timezone
import importlib
import json
import math
from pathlib import Path
import re
import sys

SOURCE_FILES=('scripts/local/next-ten/verify_browser_v2.py',)
CONFIG='e2e/next-ten/playwright.v2.config.ts'
REGISTRY='browser-fixtures.json'
ATTACHMENT='secret-free actual readback binding'
MATRIX=('320-daylight','320-nocturne','390-daylight','390-nocturne')
BINDING=('version','project','app','criterion','matrix','caseId','challenge','runId',
         'sourceSha256','ownershipSha256','querySha256','previewSha256','observedAt')
OUTER=('project','criterion','matrix','caseId','challenge','runId','sourceSha256',
       'ownershipSha256','querySha256','previewSha256','visualStages','browserV2',
       'screenshotSha256','beforeCounts','afterCounts','observedOperationKeys')


def install(contract):
    global c
    c=contract


def modules():
    directory=Path(__file__).parent
    for name in ('producer_record','admission_evidence'):
        loaded=sys.modules.get(name)
        c.require(loaded is None or Path(loaded.__file__)==directory/(name+'.py'),
                  'foreign browser admission module')
    if str(directory) not in sys.path:sys.path.insert(0,str(directory))
    return importlib.import_module('producer_record'),importlib.import_module('admission_evidence')


def sources(criterion):
    c.require(criterion in tuple('C'+str(i) for i in range(1,11)),'invalid browser criterion')
    shared=('contract.ts','driver-invocation.ts','harness.ts','keyboard.ts','ledger.ts',
            'receiving.ts','storage-privacy.ts','visual.ts')
    return list(dict.fromkeys([*SOURCE_FILES,'e2e/next-ten/'+criterion+'.spec.ts',CONFIG,
        *('e2e/next-ten/'+name for name in shared),
        'scripts/acceptance/next-ten/browser-driver.py','scripts/acceptance/next-ten/browser_sql.py',
        'scripts/local/next-ten/browser_preview.py',
        *c.auth_sources()]))


def argv(criterion,artifact_dir):
    return c.PNPM+['exec','playwright','test','e2e/next-ten/'+criterion+'.spec.ts',
        '--config='+CONFIG,'--workers=1','--retries=0','--reporter=json','--output='+str(artifact_dir)]


def _registry_path():return c.ROOT/'.tmp/next-ten-20261014'/REGISTRY


def _registry(raw,*,admission,manifest,source):
    producer,evidence=modules();wrapper=evidence.witness.decode(raw)
    c.require(raw==evidence.p.canonical(wrapper),'noncanonical browser registry')
    registry,authority=producer.verify_registry(wrapper,purpose='browser',source=source,
        identities=manifest['identities'],manifest=manifest,binding_value=admission['binding_value'],
        reader=producer.private_reader,source_reader=admission['source_reader'])
    c.require(registry.get('project')==c.PROJECT and registry.get('source')==source
        and registry.get('identities')==manifest['identities']
        and type(registry.get('cases')) is dict,'foreign browser registry')
    _uuid(registry.get('runId'))
    return wrapper,registry,authority


def run(execution,manifest,parsers,private_output):
    """Root only: replay producer before Playwright and pin all consumed Source."""
    names=sources(execution.criterion)
    before={name:c.digest(c.source_file(name)) for name in names}
    raw=c.regular(_registry_path(),_registry_path().parent,True,2*1024*1024)
    _registry(raw,admission=execution.admission_input,manifest=manifest,source=execution.bound_source)
    retained=execution.directory/'browser-producer-input.json';private_output(retained,raw.decode())
    execution.verify_runtime(manifest)
    artifact_dir=execution.directory/'browser';artifact_dir.mkdir(mode=0o700)
    out,_,record=execution.execute(argv(execution.criterion,artifact_dir),timeout=600)
    record['browser_input']={'path':str(retained),'sha256':c.digest(raw)}
    with execution.postflight(record,before,'after-browser') as pending:
        pending.check()
        c.require(before=={name:c.digest(c.source_file(name)) for name in names},
                  'browser dependency changed during execution')
        c.require(c.regular(_registry_path(),_registry_path().parent,True,2*1024*1024)==raw,
                  'browser producer changed during execution')
        parsed=parsers.browser(out,execution.criterion,artifact_dir,
            admission=execution.admission_input,manifest=manifest,source=execution.bound_source,
            record=record,attempt_dir=execution.directory)
        pending.check();record['results']=parsed;pending.verify(manifest,execution.commands)


def context(*,admission,manifest,source,record,attempt_dir):
    path=attempt_dir/'browser-producer-input.json'
    raw=c.regular(path,attempt_dir,True,2*1024*1024)
    c.require(record.get('browser_input')=={'path':str(path),'sha256':c.digest(raw)},
              'unbound browser producer input')
    c.require(c.regular(_registry_path(),_registry_path().parent,True,2*1024*1024)==raw,
              'changed browser producer input')
    wrapper,registry,authority=_registry(raw,admission=admission,manifest=manifest,source=source)
    producer,evidence=modules()
    parent={key:datetime.fromtimestamp(record[key],timezone.utc).isoformat()
            for key in ('started_at','completed_at')
            if type(record.get(key)) in (int,float) and math.isfinite(record[key])}
    evidence.interval(parent)
    return dict(admission=admission,manifest=manifest,source=source,wrapper=wrapper,
        registry=registry,authority=authority,parent=parent,entries=set(),nonces=set(),cases=set())


def _uuid(value):
    c.require(type(value) is str and re.fullmatch(
        r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}',value) is not None,
        'invalid browser UUID')


def _hash(value):
    c.require(type(value) is str and re.fullmatch('[0-9a-f]{64}',value) is not None,
              'invalid browser digest')


def _counts(value):
    c.require(type(value) is dict and len(value)<=20000 and all(type(k) is str
        and type(v) is int and v>=0 for k,v in value.items()),'invalid browser counts')


def observation(value,*,criterion,matrix,challenge,case_interval):
    """Pure Node argv/nonce/wait validation; never infers PID or group state."""
    producer,evidence=modules();p=evidence.p
    p.exact(value,('version','kind','action','criterion','matrix','challenge','entryChallenge',
                   'argv','startedAt','completedAt','exitCode'))
    p.enum(value['action'],('bind','attest','readback'));p.hex_value(value['entryChallenge'],32)
    c.require(type(value['version']) is int and value['version']==2
        and value['kind']=='next-ten-node-driver-wait' and value['criterion']==criterion
        and value['matrix']==matrix and value['challenge']==challenge
        and type(value['exitCode']) is int and value['exitCode']==0,'foreign Node driver observation')
    expected=[producer.launch.PYTHON,'-I','-B',str(c.ROOT/'scripts/acceptance/next-ten/browser-driver.py'),
        value['action'],criterion,'--matrix',matrix,'--challenge',challenge,
        '--manifest',str(c.MANIFEST),'--v2','--entry-challenge',value['entryChallenge']]
    c.require(value['argv']==expected,'wrong actual Node driver argv')
    interval={'started_at':value['startedAt'],'completed_at':value['completedAt']}
    start,end=evidence.interval(interval);first,last=evidence.interval(case_interval)
    c.require(first<=start<=end<=last and (end-start).total_seconds()<=130,
              'driver wait outside actual Playwright case')
    return interval


def case_interval(result,parent):
    _,evidence=modules();first,last=evidence.interval(parent)
    duration=result.get('duration')
    c.require(type(duration) in (int,float) and math.isfinite(duration) and 0<=duration<=120000,
              'invalid actual Playwright duration')
    start=evidence.p._time(result.get('startTime'));end=start+timedelta(milliseconds=duration)
    c.require(first<=start<=end<=last,'Playwright case outside actual Root command')
    return dict(started_at=start.isoformat(),completed_at=end.isoformat())


def consume_case(result,*,criterion,matrix,images,ctx):
    """Authenticate every secret-free entry against its independent Node interval."""
    _,evidence=modules();p=evidence.p
    c.require(matrix in MATRIX and matrix not in ctx['cases'],'duplicate browser matrix case')
    interval=case_interval(result,ctx['parent'])
    items=[x for x in result.get('attachments',[]) if x.get('name')==ATTACHMENT]
    c.require(len(items)==1 and items[0].get('contentType')=='application/json'
        and type(items[0].get('body')) is str and 'path' not in items[0],
        'missing actual browser entry attachment')
    encoded=items[0]['body'];c.require(len(encoded)<=2*1024*1024,'oversized browser attachment')
    try:raw=base64.b64decode(encoded,validate=True)
    except ValueError:raise c.Refusal('invalid browser attachment encoding') from None
    body=evidence.witness.decode(raw);p.exact(body,OUTER)
    c.require(body['project']==c.PROJECT and body['criterion']==criterion and body['matrix']==matrix
        and body['runId']==ctx['registry']['runId'] and body['sourceSha256']==ctx['source']['tree_sha256']
        and body['ownershipSha256']==ctx['manifest']['ownership_sha256'],'foreign browser readback')
    for name in ('caseId','challenge','runId'):_uuid(body[name])
    for name in ('sourceSha256','ownershipSha256','querySha256','previewSha256','screenshotSha256'):_hash(body[name])
    _counts(body['beforeCounts']);_counts(body['afterCounts'])
    c.require(body['screenshotSha256'] in images,'browser attachment has foreign screenshot')
    stages=body['visualStages'];keys=body['observedOperationKeys']
    c.require(type(stages) is list and len(stages)<=32 and all(type(x) is str for x in stages)
        and len(set(stages))==len(stages) and {'focused','dirty','recovery','final'}<=set(stages),
        'missing actual visual checkpoints')
    c.require(type(keys) is list and len(keys)<=20000,'invalid observed operation keys')
    for key in keys:_uuid(key)
    if keys:c.require('uncertain' in stages,'missing retained uncertainty checkpoint')
    continuity=body['browserV2'];p.exact(continuity,('admission','producer','registrySha256','entries'))
    c.require(continuity['producer']==ctx['wrapper']['producer']
        and continuity['admission']==ctx['wrapper']['admission']
        and continuity['registrySha256']==p.digest(p.canonical(ctx['wrapper'])),
        'browser producer continuity changed')
    entries=continuity['entries'];c.require(type(entries) is list and 3<=len(entries)<=128,
        'missing or excessive browser entries')
    previous=evidence.interval(interval)[0];actions=[];reference_binding=None;verified=[]
    for item in entries:
        p.exact(item,('entry','projection','driver'));projection=item['projection']
        c.require(type(projection) is dict,'invalid browser projection')
        action=projection.get('action');p.enum(action,('bind','attest','readback'))
        p.exact(projection,('action','binding') if action=='attest' else ('action','binding','counts'))
        bound=projection['binding'];p.exact(bound,BINDING)
        c.require(type(bound['version']) is int and bound['version']==1 and bound['project']==c.PROJECT
            and bound['app']==c.APP and all(bound[name]==body[name] for name in
                ('criterion','matrix','caseId','challenge','runId','sourceSha256','ownershipSha256',
                 'querySha256','previewSha256')),'foreign browser projection binding')
        stable={name:bound[name] for name in BINDING if name!='observedAt'}
        if reference_binding is None:reference_binding=stable
        c.require(stable==reference_binding,'browser entry changed binding')
        actual=observation(item['driver'],criterion=criterion,matrix=matrix,
            challenge=body['challenge'],case_interval=interval)
        start,end=evidence.interval(actual);observed=p._time(bound['observedAt'])
        c.require(previous<=start<=observed<=end,'browser entries overlap or observation outside wait')
        previous=end;c.require(item['driver']['action']==action,'browser action changed')
        nonce=item['driver']['entryChallenge'];evidence.evidence_root(item['entry'])
        path=item['entry']['path']
        c.require(nonce not in ctx['nonces'] and path not in ctx['entries'],
                  'reused browser invocation or entry')
        if action!='attest':_counts(projection['counts'])
        checked=evidence.verify_browser_entry(item['entry'],projection=projection,source=ctx['source'],
            identities=ctx['manifest']['identities'],criterion=criterion,matrix=matrix,action=action,
            challenge=nonce,producer=continuity['producer'],registry_sha256=continuity['registrySha256'],
            manifest=ctx['manifest'],execution_interval=actual,**ctx['admission'])
        ctx['nonces'].add(nonce);ctx['entries'].add(path);actions.append(action);verified.append(checked)
    c.require(actions[0]=='bind' and actions.count('bind')==1 and actions[-1]=='readback'
        and 'attest' in actions and entries[0]['projection']['counts']==body['beforeCounts']
        and entries[-1]['projection']['counts']==body['afterCounts'],'incomplete browser entry sequence')
    ctx['cases'].add(matrix)
    return {'matrix':matrix,'case_id':body['caseId'],'challenge':body['challenge'],
            'entries':verified,'producer':continuity['producer']}
