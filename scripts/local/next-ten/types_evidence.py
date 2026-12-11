"""Pure strict v2 type-generation evidence; old v1 receipts are never converted."""
from copy import deepcopy
from datetime import datetime
from pathlib import Path
import math
import re
import witness_admission as admission
import witness_original as original
import witness_protocol as p

SOURCE_FILES=('scripts/local/next-ten/types_evidence.py',)
FIELDS={'version','project','mode','status','source','identities','actual_exit','process_group_absent',
 'started_at','completed_at','elapsed_seconds','argv','image','before','after','helper',
 'manifest_sha256','schema_binding_sha256','artifact_sha256','raw_sha256','schema_sha256','captures',
 'child_spawned','helper_observation','helper_observations','helper_ownership','helper_cleanup',
 'helper_stop_authority','inventory_status','inventory_observations','cancelled','timed_out',
 'promotion_performed','reconciliation_required','kind','admission'}


def _body(ref,reader,*,path=None,limit=16*1024*1024):
    p.validate_record('ArtifactRef',ref)
    if path is not None:p.require(ref['path']==str(path),'PATH')
    raw=reader(ref)
    p.require(type(raw) is bytes and len(raw)<=limit and p.digest(raw)==ref['sha256'],'HASH')
    return raw


def _finite(value):return type(value) in (int,float) and math.isfinite(value) and value>=0


def _inventory(value):
    p.exact(value,('ids','states','volumes','networks'))
    p.exact(value['ids'],('containers','volumes','networks'))
    for kind in ('containers','volumes','networks'):
        ids=value['ids'][kind]
        p.require(type(ids) is list and all(type(item) is str and 0<len(item)<=255 for item in ids)
            and ids==sorted(set(ids)),'IDENTITY')
        details=value['states' if kind=='containers' else kind]
        p.require(type(details) is dict and set(details)==set(ids),'IDENTITY')
    p.require(all(item in ('created','running','paused','restarting','removing','exited','dead')
        for item in value['states'].values()),'TYPE')
    p.require(all(type(item) is dict for kind in ('volumes','networks') for item in value[kind].values()),'TYPE')


def verify(ref,*,mode,source,identities,reader,binding_value=None):
    """Reader is root's fixed private-artifact reader, never artifact-selected IO."""
    p.enum(mode,('check','write','capture'));p.validate_record('Source',source)
    c=original.completion_module();t=c.types
    p.validate_record('ArtifactRef',ref);path=Path(ref['path']);folder=path.parent
    p.require(folder.parent==c.GOAL/'attempts' and re.fullmatch(r'types-[0-9a-f]{32}',folder.name)
        is not None and path.name=='receipt.json','PATH')
    value=admission.decode(_body(ref,reader,limit=1024*1024));p.exact(value,FIELDS)
    p.require(type(value['version']) is int and value['version']==2
        and value['kind']=='next-ten-types-witness' and value['project']==admission.PROJECT
        and value['status']=='PASS' and value['mode']==mode and value['source']==source
        and value['identities']==identities,'SOURCE')
    p.require(type(value['actual_exit']) is int and value['actual_exit']==0
        and value['child_spawned'] is True and value['process_group_absent'] is True,'IO')
    for key in ('cancelled','timed_out','reconciliation_required','helper_stop_authority'):
        p.require(value[key] is False,'IO')
    p.require(value['promotion_performed'] is (mode=='write'),'IO')
    p.require(value['helper_observation']=='MATCHED' and value['helper_ownership']=='UNPROVEN'
        and value['helper_cleanup']=='CLI_AUTO_REMOVE_ONLY' and value['inventory_status']=='IDENTICAL','IO')
    observations=value['helper_observations']
    p.require(type(observations) is list and 0<len(observations)<=10000
        and all(item in ('UNOBSERVED','MATCHED') for item in observations)
        and observations[-1]=='MATCHED' and value['inventory_observations']==['IDENTICAL'],'IO')
    p.require(all(_finite(value[key]) for key in ('started_at','completed_at','elapsed_seconds'))
        and value['started_at']<=value['completed_at']
        and value['completed_at']-value['started_at']<=130 and value['elapsed_seconds']<=130,'LIMIT')
    p.require(value['argv']==t.argv() and value['image']=={'image':t.IMAGE,'id':t.IMAGE_ID,'repo_digest':t.REPO_DIGEST},'SOURCE')
    for key in ('before','after'):_inventory(value[key])
    p.require(value['before']==value['after'],'IDENTITY')
    helper=value['helper'];p.exact(helper,('id','created','image','network','database_metadata_verified','auto_remove','mounts','ports'))
    p.hex_value(helper['id'])
    try:created=datetime.fromisoformat(helper['created'].replace('Z','+00:00'))
    except (TypeError,ValueError,AttributeError):raise p.ProtocolError('TYPE') from None
    p.require(created.tzinfo is not None and value['started_at']<=created.timestamp()<=value['completed_at']+1
        and helper['id'] not in value['before']['ids']['containers']
        and helper['network']==identities['network'] and helper['image']==t.IMAGE_ID
        and helper['database_metadata_verified'] is True and helper['auto_remove'] is True
        and helper['mounts']==[] and helper['ports']==[],'IDENTITY')
    extra=value['admission'];p.exact(extra,('route','epoch','witness','binding','manifest','preimage','postimage'))
    for key in ('binding','manifest','preimage','postimage','witness'):p.validate_record('ArtifactRef',extra[key])
    raw_binding=_body(extra['binding'],reader,path=folder/'schema-binding.json',limit=1024*1024)
    raw_manifest=_body(extra['manifest'],reader,path=folder/'runtime-manifest.json',limit=1024*1024)
    bound=admission.decode(raw_binding);manifest=admission.decode(raw_manifest)
    p.exact(manifest,t.c.FIELDS)
    p.require(type(manifest['version']) is int and manifest['version']==1 and manifest['synthetic'] is True
        and manifest['worktree']==str(t.p.ROOT) and manifest['api']==t.c.API and manifest['app']==t.c.APP
        and manifest['ports']==t.c.PORTS and manifest['network']==t.p.NETWORK,'SOURCE')
    p.hex_value(manifest['ownership_sha256'])
    admission.binding(bound,source=source,identities=identities,migrations=manifest['migrations'],purpose='types')
    p.require(manifest['source']==source and manifest['identities']==identities
        and manifest['project']==admission.PROJECT and manifest['migrations']==bound['migrations'],'SOURCE')
    p.require(extra['route']==admission.ROUTE and extra['epoch']==bound['epoch']
        and extra['witness']==bound['witness'] and value['schema_binding_sha256']==p.digest(raw_binding)
        and value['manifest_sha256']==p.digest(raw_manifest),'HASH')
    if binding_value is not None:p.require(bound==binding_value,'SOURCE')
    before=_body(extra['preimage'],reader,path=folder/'database.before.ts.private')
    after=_body(extra['postimage'],reader,path=folder/'database.after.ts.private')
    p.exact(value['captures'],('generator.stdout.private','generator.stderr.private'))
    streams={}
    for name in value['captures']:
        capture=value['captures'][name];p.exact(capture,('bytes','sha256'))
        p.integer(capture['bytes'],0,16*1024*1024);p.hex_value(capture['sha256'])
        raw=_body({'path':str(folder/name),'sha256':capture['sha256']},reader)
        p.require(len(raw)==capture['bytes'],'HASH');streams[name]=raw
    generated=t.compose(streams['generator.stdout.private'])
    artifact=_body({'path':str(folder/'database.generated.ts.private'),'sha256':value['artifact_sha256']},reader)
    p.require(generated==artifact and value['raw_sha256']==p.digest(streams['generator.stdout.private']),'HASH')
    if mode!='capture':p.require(artifact==after,'HASH')
    if mode in ('check','capture'):p.require(before==after,'HASH')
    cat_before=_body({'path':str(folder/'catalog-before.private'),'sha256':value['schema_sha256']},reader)
    cat_after=_body({'path':str(folder/'catalog-after.private'),'sha256':value['schema_sha256']},reader)
    p.require(cat_before==cat_after and p.digest(cat_before)==bound['schema_sha256'],'HASH')
    catalog=admission.decode(cat_before,limit=16*1024*1024);p.exact(catalog,('server','database','schema'))
    p.require(catalog['server']=='170006' and catalog['database']=='postgres'
        and type(catalog['schema']) is list and 100<len(catalog['schema'])<=100000
        and p.canonical(catalog)==cat_before,'IDENTITY')
    return deepcopy({'source':source,'mode':mode,'witness':extra['witness'],'binding':bound,
        'schema_sha256':value['schema_sha256'],'generated_sha256':p.digest(generated),
        'preimage_sha256':p.digest(before),'postimage_sha256':p.digest(after),'receipt':ref,
        'helper_id':helper['id'],'started_at':value['started_at'],'completed_at':value['completed_at']})
