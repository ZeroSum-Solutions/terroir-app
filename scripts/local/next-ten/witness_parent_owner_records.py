"""Pure fixed owner launch/handoff validation. Never mints live authority.

Production expectations come from the actual observer/admission or independently
retained private custody. A self-consistent record is not execution admission.
"""
from copy import deepcopy
from pathlib import Path
from datetime import timedelta
import witness_protocol as p
import witness_profile as f
import witness_egress as e
import witness_engine as engine
import witness_launch as launch
import witness_parent_preflight as preflight

SOURCE_FILES=('scripts/local/next-ten/witness_parent_owner_records.py',
    'scripts/local/next-ten/witness_protocol.py','scripts/local/next-ten/witness_profile.py',
    'scripts/local/next-ten/witness_egress.py','scripts/local/next-ten/witness_engine.py',
    'scripts/local/next-ten/witness_launch.py',*preflight.SOURCE_FILES)
STAGES=('owner-preflight','owner-bootstrap','owner-launch','owner-handoff',
        'publication-anchor','owner-exit','commit-observation','disposal-commit','clearance')
ROLES=('controller','preview','witness')
TOTAL_NS=2400*1000000000


def stage_path(root,stage):
    e.attempt_root(root);p.enum(stage,STAGES)
    return f.ROOT/'.tmp/next-ten-witness-authorities-v2'/(root.name+'.'+stage+'.json')


def stage_ref(value,*,root,stage):
    p.validate_record('ArtifactRef',value)
    p.require(value['path']==str(stage_path(root,stage)),'PATH');return value


def validate_owner_preflight(value,*,root,launch_value,expected_epoch):
    """Disk-only observation before Popen; no daemon or backup feasibility fact."""
    p.exact(value,('version','kind','epoch','root','nonce','policy_sha256','observed_at','elapsed_ns','storage'))
    _header(value,root=root,kind='next-ten-witness-owner-preflight-v2',epoch=expected_epoch)
    p.require(value['nonce']==launch_value['nonce'],'BINDING')
    preflight.source_policy();p.require(value['policy_sha256']==launch_value['policy_sha256']==preflight.policy.POLICY_SHA256,'SOURCE')
    p.integer(value['elapsed_ns'])
    p.require(value['elapsed_ns']<=launch_value['clock']['spawned_ns']-launch_value['clock']['started_ns'],'LIMIT')
    p.require(p._time(launch_value['started_at'])<=p._time(value['observed_at'])
        <=p._time(launch_value['spawned_at']),'LIMIT')
    preflight.validate_disks(value['storage'],root=root,floor='prelaunch')
    p.require(p.digest(p.canonical(value))==launch_value['preflight']['sha256'],'HASH')
    return deepcopy(value)


def _header(value,*,root,kind,epoch):
    e.attempt_root(root);p.enum(epoch,('prefixture','ready'))
    p.require(type(value['version']) is int and value['version']==2
        and value['kind']==kind and value['epoch']==epoch and value['root']==str(root),'BINDING')
    p.hex_value(value['nonce'])


def _descriptor(row,*,access,uid,regular):
    keys=('fd','dev','ino','mode','uid','access','kind')
    p.exact(row,keys);p.integer(row['fd'],3,1048575)
    p.hex_value(row['dev'],16);p.hex_value(row['ino'],16)
    p.integer(row['uid']);p.integer(row['mode'])
    p.require(row['uid']==uid and row['access']==access,'IDENTITY')
    p.require(row['mode']==(0o600 if regular else 0o660)
        and row['kind']==('regular' if regular else 'pipe'),'PERMISSION')
    if not regular:p.require(row['dev']=='0'*16,'IDENTITY')
    return row['fd']


def descriptors(value,*,uid):
    """Shape/ordering only. Actual inherited OFDs require Source Popen evidence."""
    p.integer(uid);p.exact(value,('leases','visibility','request','response'))
    p.require(type(value['leases']) is list and len(value['leases'])==3,'SHAPE')
    result=[]
    for role,row in zip(ROLES,value['leases']):
        p.exact(row,('role','descriptor'));p.require(row['role']==role,'BINDING')
        result.append(_descriptor(row['descriptor'],access='readwrite',uid=uid,regular=True))
    result.append(_descriptor(value['visibility'],access='readwrite',uid=uid,regular=True))
    result.append(_descriptor(value['request'],access='read',uid=uid,regular=False))
    result.append(_descriptor(value['response'],access='write',uid=uid,regular=False))
    p.require(len(set(result))==6,'IDENTITY')
    regular=[row['descriptor'] for row in value['leases']]+[value['visibility']]
    p.require(len({(row['dev'],row['ino']) for row in regular})==4,'IDENTITY')
    return result


def argv(root,*,epoch,fds):
    e.attempt_root(root);p.enum(epoch,('prefixture','ready'))
    # fds were validated before this builder; it grants no descriptor authority.
    return [launch.PYTHON,'-I','-B',str(f.ROOT/'scripts/local/next-ten-witness.py'),
        '--owner-v2',str(root),'--epoch',epoch,
        '--owner-request-fd',str(fds['request']['fd']),
        '--owner-response-fd',str(fds['response']['fd']),
        *[item for row in fds['leases'] for item in
          ('--lease-'+row['role']+'-fd',str(row['descriptor']['fd']))],
        '--visibility-fd',str(fds['visibility']['fd'])]


def marker_projection(value):
    """Cold identity projection only; live Source custody remains mandatory."""
    p.exact(value,('dev','ino','directory_dev','directory_ino','sha256'))
    for key in ('dev','ino','directory_dev','directory_ino'):p.integer(value[key],1)
    p.hex_value(value['sha256']);return deepcopy(value)


def validate_launch(value,*,root,expected_source,expected_epoch,expected_files,expected_uid):
    p.exact(value,('version','kind','epoch','root','source','nonce','argv','env','cwd',
        'python','pid','pgid','pass_fds','fds','started_at','spawned_at','deadline_at','clock','source_files','preflight','marker','policy_sha256'))
    _header(value,root=root,kind='next-ten-witness-owner-launch-v2',epoch=expected_epoch)
    p.require(p.validate_record('Source',value['source'])==
        p.validate_record('Source',expected_source),'SOURCE')
    # Every supplied path is authorized before any caller can use this map.
    actual_files=engine.file_map(value['source_files']);files=engine.file_map(expected_files)
    p.require(actual_files==files and set(engine.ENGINE_FILES)<=set(files),'SOURCE')
    p.exact(value['python'],('path','sha256'))
    p.require(value['python']=={'path':launch.PYTHON,'sha256':launch.PYTHON_SHA256}
        and value['env']==launch.clean_env() and value['cwd']==str(f.ROOT),'SOURCE')
    p.integer(value['pid'],1);p.integer(value['pgid'],1)
    p.require(value['pid']==value['pgid'],'IDENTITY')
    fds=descriptors(value['fds'],uid=expected_uid)
    p.require(value['pass_fds']==fds and all(type(fd) is int for fd in value['pass_fds'])
        and value['argv']==argv(root,epoch=expected_epoch,fds=value['fds']),'SOURCE')
    p.exact(value['clock'],('started_ns','spawned_ns','deadline_ns'))
    for number in value['clock'].values():p.integer(number,1)
    clock=value['clock']
    p.require(clock['deadline_ns']-clock['started_ns']==TOTAL_NS
        and clock['started_ns']<=clock['spawned_ns']<clock['deadline_ns'],'LIMIT')
    p.require(p._time(value['started_at'])<=p._time(value['spawned_at'])<p._time(value['deadline_at'])
        and (p._time(value['deadline_at'])-p._time(value['started_at'])).total_seconds()==2400,'LIMIT')
    stage_ref(value['preflight'],root=root,stage='owner-preflight');marker_projection(value['marker'])
    preflight.source_policy();p.require(value['policy_sha256']==preflight.policy.POLICY_SHA256,'SOURCE')
    return deepcopy(value)


def validate_bootstrap(value,*,root,launch_value,expected_epoch):
    p.exact(value,('version','kind','epoch','root','nonce','pid','pgid','fds'))
    _header(value,root=root,kind='next-ten-witness-owner-bootstrap-v2',epoch=expected_epoch)
    p.integer(value['pid'],1);p.integer(value['pgid'],1)
    p.require(value['nonce']==launch_value['nonce'] and value['fds']==launch_value['fds']
        and value['pid']==value['pgid']==launch_value['pid'],'IDENTITY')
    return deepcopy(value)


def validate_handoff(value,*,root,launch_value,launch_ref,bootstrap_value,expected_epoch):
    p.exact(value,('version','kind','epoch','root','nonce','launch','fds','ack',
        'parent_lease_closes','ack_elapsed_ns','go_elapsed_ns'))
    _header(value,root=root,kind='next-ten-witness-owner-handoff-v2',epoch=expected_epoch)
    stage_ref(launch_ref,root=root,stage='owner-launch')
    p.require(value['launch']==launch_ref and value['nonce']==launch_value['nonce']
        and value['fds']==launch_value['fds'],'BINDING')
    stage_ref(value['ack'],root=root,stage='owner-bootstrap')
    bootstrap=validate_bootstrap(bootstrap_value,root=root,launch_value=launch_value,expected_epoch=expected_epoch)
    p.require(p.digest(p.canonical(bootstrap))==value['ack']['sha256']
        and p.digest(p.canonical(launch_value))==launch_ref['sha256'],'HASH')
    closes=value['parent_lease_closes']
    p.require(type(closes) is list and len(closes)==3,'SHAPE')
    for role,row,source in zip(ROLES,closes,launch_value['fds']['leases']):
        p.exact(row,('role','fd','closed','unknown'))
        p.require(row['role']==role and type(row['fd']) is int
            and row['fd']==source['descriptor']['fd'] and row['closed'] is True
            and row['unknown'] is False,'BINDING')
    p.integer(value['ack_elapsed_ns']);p.integer(value['go_elapsed_ns'])
    spawn=launch_value['clock']['spawned_ns']-launch_value['clock']['started_ns']
    p.require(spawn<=value['ack_elapsed_ns']<=value['go_elapsed_ns']<TOTAL_NS,'LIMIT')
    return deepcopy(value)


def validate_before_launch_handoff(before,*,root,expected_source,expected_epoch,
        launch_value,launch_ref,bootstrap_value,handoff_value,handoff_ref,preflight_value,expected_files,expected_uid):
    """Cold-before-publication join: never requires future commit/S/owner exit."""
    actual=validate_launch(launch_value,root=root,expected_source=expected_source,
        expected_epoch=expected_epoch,expected_files=expected_files,expected_uid=expected_uid)
    preflight=validate_owner_preflight(preflight_value,root=root,launch_value=actual,expected_epoch=expected_epoch)
    handoff=validate_handoff(handoff_value,root=root,launch_value=actual,
        launch_ref=launch_ref,bootstrap_value=bootstrap_value,expected_epoch=expected_epoch)
    stage_ref(handoff_ref,root=root,stage='owner-handoff')
    p.require(p.digest(p.canonical(actual))==launch_ref['sha256']
        and p.digest(p.canonical(handoff))==handoff_ref['sha256'],'HASH')
    p.require(before['owner_launch']==launch_ref and before['owner_handoff']==handoff_ref
        and before['owner_nonce']==actual['nonce'] and before['epoch']==expected_epoch
        and before['expected_source']==expected_source and before['root']==str(root),'BINDING')
    p.require(before['disposal_policy_sha256']==actual['policy_sha256'],'SOURCE')
    p.require(before['prepared_at']==actual['started_at']
        and before['deadline_at']==actual['deadline_at'],'LIMIT')
    go=p._time(actual['started_at'])+timedelta(microseconds=(handoff['go_elapsed_ns']+999)//1000)
    p.require(max(p._time(actual['spawned_at']),go)<=p._time(before['preparation_completed_at'])
        <p._time(actual['deadline_at']),'LIMIT')
    p.require(actual['nonce']!=before['creation_label'],'BINDING')
    return {'launch':actual,'launch_ref':deepcopy(launch_ref),
        'handoff':handoff,'handoff_ref':deepcopy(handoff_ref),'preflight':preflight}
