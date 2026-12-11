"""Pure staged-v3 schema; never IO, live authority or an old-record conversion."""
from copy import deepcopy
from pathlib import PurePosixPath
import witness_protocol as p

SOURCE_FILES=('scripts/local/next-ten/witness_disposal_staged_contract.py',)
MAX_WORK_BYTES=2*1024*1024
WORK_KEYS=('version','kind','binding','epoch','policy_sha256','workdir','destination','inventory')
BASE_KEYS=('version','kind','status','started_at','source','binding','parent_publication',
           'checkpoint','policy_sha256','resources','restore_tested','work_inventory')
MANIFEST_KEYS=('version','kind','captures','inventories','coverage','rootfs_changes','log_integrity',
               'limits','restore_tested','host_backup_custody','exclusion_claim','external_daemon_exclusion_atomic','work_inventory')
CAPTURE_NAMES=('rootfs.tar','1.tar','2.tar','3.tar','4.tar','logs.multiplex',
               'container-inspect.json','volume-inspect.json','network-inspect.json')
DELETE_KINDS=('container','volume','network')


def _path(value):
    p._path(value);return value


def _size(value):
    """Exact canonical JSON size excluding LF, without the final large encoding."""
    if type(value) is dict:
        return 2+max(0,len(value)-1)+sum(_size(k)+1+_size(v) for k,v in value.items())
    if type(value) is list:return 2+max(0,len(value)-1)+sum(_size(v) for v in value)
    return len(p.canonical(value))-1


def validate_work(value,*,binding,epoch,policy_sha256,workdir,destination):
    p.exact(value,WORK_KEYS)
    p.require(type(value['version']) is int and value['version']==1
      and value['kind']=='next-ten-staged-work-inventory','UNSUPPORTED')
    p.validate_binding(value['binding'],binding)
    p.require(epoch in ('prefixture','ready') and value['epoch']==epoch,'BINDING')
    p.hex_value(policy_sha256);p.require(value['policy_sha256']==policy_sha256,'SOURCE')
    p.require(value['workdir']==_path(workdir) and value['destination']==_path(destination),'PATH')
    rows=value['inventory'];p.require(type(rows) is list and len(rows)<=1024,'LIMIT');names=[]
    for row in rows:
        p.exact(row,('path','sha256','device','inode','mode'));name=row['path']
        p.require(type(name) is str and name and not name.startswith('/') and '\\' not in name
          and all(part not in ('','.','..') for part in name.split('/')),'PATH')
        try:encoded=name.encode('utf-8','strict')
        except UnicodeError:raise p.ProtocolError('PATH') from None
        p.require(len(encoded)<=4096,'LIMIT');names.append(encoded)
        p.hex_value(row['sha256']);p.integer(row['device'],0,2**63-1)
        p.integer(row['inode'],1,2**63-1);p.integer(row['mode'],0,0o7777)
    p.require(names==sorted(set(names)),'PATH')
    p.require(_size(value)+1<=MAX_WORK_BYTES,'LIMIT');return deepcopy(value)


def encode_work(value,**expected):
    checked=validate_work(value,**expected)
    p.require(_size(checked)+1<=MAX_WORK_BYTES,'LIMIT')
    raw=p.canonical(checked);p.require(len(raw)<=MAX_WORK_BYTES,'LIMIT');return raw


def validate_manifest(value,*,work_ref):
    p.exact(value,MANIFEST_KEYS)
    p.require(type(value['version']) is int and value['version']==3
      and value['kind']=='stopped-witness-full-byte-backup','UNSUPPORTED')
    p.validate_record('ArtifactRef',work_ref);p.require(value['work_inventory']==work_ref,'BINDING')
    p.require(type(value['captures']) is list and len(value['captures'])==len(CAPTURE_NAMES),'SHAPE')
    for row in value['captures']:
        p.require(type(row) is dict and {'archive','sha256','bytes','complete'}<=set(row),'SHAPE')
        _path(row['archive']);p.hex_value(row['sha256']);p.integer(row['bytes'],0,16*1024**3)
        p.require(row['complete'] is True,'VALUE')
    p.require(type(value['inventories']) is list and len(value['inventories'])==5,'SHAPE')
    p.require(value['restore_tested'] is False and value['exclusion_claim'] is False
      and value['external_daemon_exclusion_atomic'] is False
      and value['host_backup_custody']=='existing-authorized-host-custody','VALUE')
    p.json_value(value);return deepcopy(value)


def _base(value,*,binding,source,parent_publication,checkpoint,resources,policy_sha256):
    p.require(type(value['version']) is int and value['version']==3
      and value['kind']=='next-ten-staged-disposal','UNSUPPORTED')
    p.validate_binding(value['binding'],binding);p.require(value['source']==source,'SOURCE')
    for key,expected in (('parent_publication',parent_publication),('checkpoint',checkpoint)):
        p.validate_record('ArtifactRef',expected);p.require(value[key]==expected,'BINDING')
    p.require(value['resources']==p.validate_record('ResourceIds',resources),'IDENTITY')
    p.hex_value(policy_sha256);p.require(value['policy_sha256']==policy_sha256,'SOURCE')
    p.require(value['restore_tested'] is False,'VALUE');p._time(value['started_at'])
    p.validate_record('ArtifactRef',value['work_inventory'])


def validate_intent(value,**expected):
    p.exact(value,BASE_KEYS);_base(value,**expected)
    p.require(value['status']=='INCOMPLETE','BINDING');return deepcopy(value)


def validate_complete(value,*,destination,**expected):
    p.exact(value,(*BASE_KEYS,'completed_at','actions','backup_manifest','workdir_archive'))
    _base(value,**expected)
    p.require(value['status']=='COMPLETE' and value['workdir_archive']==_path(destination),'BINDING')
    p.require(p._time(value['started_at'])<=p._time(value['completed_at']),'VALUE')
    p.require(type(value['actions']) is list and len(value['actions'])==3,'SHAPE')
    p.validate_record('ArtifactRef',value['backup_manifest']);p.json_value(value);return deepcopy(value)


def leaves(phase,*,deleted=0):
    """Exact Source phase sets. Failure/pending/foreign names never success."""
    p.integer(deleted,0,3);p.require(phase in ('CAPTURE','READY','DELETING','COMPLETE'),'UNSUPPORTED')
    names={'work-inventory.json','intent.json'}
    if phase!='CAPTURE':
        names.add('backup-manifest.json');names.update(CAPTURE_NAMES)
        names.update(name+'.receipt.json' for name in CAPTURE_NAMES)
    if phase in ('DELETING','COMPLETE'):
        for kind in DELETE_KINDS[:3 if phase=='COMPLETE' else deleted]:
            names.update(('intent-delete-'+kind+'.json','delete-response-'+kind+'.json','deleted-'+kind+'.json'))
    if phase=='COMPLETE':names.update(('intent-rename.json','complete.json'))
    return frozenset(names)
