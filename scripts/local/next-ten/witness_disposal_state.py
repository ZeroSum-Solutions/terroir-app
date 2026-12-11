"""Pure exact-resource predicates for successful-witness disposal only."""
from copy import deepcopy
import re
import posixpath
from pathlib import PurePosixPath
import witness_profile as f
import witness_protocol as p
import witness_shutdown as shutdown
import witness_docker_native as native

SOURCE_FILES=('scripts/local/next-ten/witness_disposal_state.py',*shutdown.SOURCE_FILES)
PATHS=('/var/lib/postgresql/data','/etc/hosts','/etc/hostname','/etc/resolv.conf')
CREATION_LABEL='com.terroir.witness.creation'


def volume(value,*,creation_label):
    p.hex_value(creation_label)
    p.require(type(value) is dict,'SHAPE')
    keys=('Name','Driver','Scope','Mountpoint','CreatedAt','Labels','Options')
    p.require(all(key in value for key in keys),'SHAPE')
    p.require(value['Name']==f.VOLUME and value['Driver']=='local' and value['Scope']=='local'
      and value['Labels']=={**dict(f.LABELS),CREATION_LABEL:creation_label} and (value['Options'] is None or type(value['Options']) is dict and not value['Options'])
      and value['Mountpoint']=='/var/lib/docker/volumes/'+f.VOLUME+'/_data','IDENTITY')
    p._time(value['CreatedAt'])
    return {key:deepcopy(value[key]) for key in keys}


def network(value,*,resources,peers):
    p.require(type(value) is dict and value.get('Id')==resources['network']
      and value.get('Name')==f.NETWORK and value.get('Driver')=='bridge'
      and value.get('Internal') is True and value.get('Labels')==dict(f.LABELS)
      and value.get('Options')==dict(f.NETWORK_OPTIONS),'IDENTITY')
    p.require(type(value.get('Containers')) is dict and set(value['Containers'])==set(peers),'IDENTITY')
    # Full safe network metadata is retained; changing peers are checked above.
    return {key:deepcopy(item) for key,item in value.items() if key!='Containers'}


def stopped(info,*,resources,expected,volume_pin):
    # Explicit disposal-v2 profile: native-v1 remains unchanged elsewhere.
    p.require(type(info) is dict and info.get('Id')==resources['db_container']
      and info.get('Image')==f.IMAGES[0].image_id and info.get('Name')=='/'+f.DB_CONTAINER_NAME,'IDENTITY')
    config,host=info.get('Config'),info.get('HostConfig')
    p.require(type(config) is dict and type(config.get('Labels')) is dict
      and all(config['Labels'].get(k)==v for k,v in f.LABELS),'IDENTITY')
    wanted=native.inspected_host('db');wanted['RestartPolicy']={'Name':'no','MaximumRetryCount':0}
    p.require(p.canonical(host)==p.canonical(wanted),'PROFILE')
    networks=info.get('NetworkSettings',{}).get('Networks');mounts=info.get('Mounts')
    p.require(type(networks) is dict and set(networks)=={f.NETWORK}
      and networks[f.NETWORK].get('NetworkID')==resources['network'],'IDENTITY')
    p.require(type(mounts) is list and len(mounts)==1 and mounts[0].get('Type')=='volume'
      and mounts[0].get('Name')==resources['volume'] and mounts[0].get('Destination')==PATHS[0],'IDENTITY')
    status=info.get('State');p.require(type(status) is dict and status.get('Error')=='','IDENTITY')
    value={'container_id':info['Id'],'image_id':info['Image'],'name':info['Name'],
      'network_id':resources['network'],'volume':resources['volume'],
      'config_sha256':p.digest(p.canonical(config)),'host_sha256':p.digest(p.canonical(host)),
      'mounts_sha256':p.digest(p.canonical(mounts)), 'running':status.get('Running'),
      'status':status.get('Status'),'exit_code':status.get('ExitCode')}
    p.require(p.canonical(value)==p.canonical(expected) and value['running'] is False
      and value['status']=='exited' and type(value['exit_code']) is int and value['exit_code']==0,'IDENTITY')
    p._time(info.get('Created'))
    mount=info['Mounts'][0]
    p.require(mount.get('Source')==volume_pin['Mountpoint'] and mount.get('RW') is True
      and mount.get('Driver')=='local','IDENTITY')
    return {**value,'created_at':info['Created'],'lifecycle':lifecycle(info,running=False)}


def lifecycle(info,*,running):
    status=info.get('State');host=info.get('HostConfig')
    p.require(type(status) is dict and type(host) is dict,'SHAPE')
    policy=host.get('RestartPolicy')
    p.require(type(policy) is dict and policy.get('Name') in ('','no')
      and type(policy.get('MaximumRetryCount')) is int and policy['MaximumRetryCount']==0
      and host.get('AutoRemove') is False,'PROFILE')
    for key in ('OOMKilled','Dead','Paused','Restarting'):p.require(status.get(key) is False,'IDENTITY')
    p.require(status.get('Running') is running,'IDENTITY')
    p.integer(status.get('Pid'),0,2147483647)
    p.require(status['Pid']>1 if running else status['Pid']==0,'IDENTITY')
    p.integer(info.get('RestartCount'),0,2147483647)
    p._time(status.get('StartedAt'))
    if not running:
        p._time(status.get('FinishedAt'))
        p.require(status.get('Status')=='exited' and type(status.get('ExitCode')) is int
          and status['ExitCode']==0,'IDENTITY')
    return {'started_at':status['StartedAt'],'finished_at':status.get('FinishedAt'),
      'restart_count':info['RestartCount'],'pid':status['Pid'],'running':running,
      'paused':False,'restarting':False,'oom_killed':False,'dead':False,
      **({} if running else {'exit_code':status['ExitCode'],'status':status['Status']})}


def _components(value):
    p.require(type(value) is str and value.startswith('/') and '\x00' not in value
      and len(value)<=4096,'PATH')
    # The daemon is pinned Linux: duplicate leading slashes have one root.
    return PurePosixPath(posixpath.normpath('/'+value.lstrip('/'))).parts


def overlapping(left,right):
    left,right=_components(left),_components(right)
    return left[:len(right)]==right or right[:len(left)]==left


def consumers(rows,*,resources,allowed_container,volume_pin):
    p.require(type(rows) is list and len(rows)<=4096,'LIMIT')
    seen=set();uses=[]
    for row in rows:
        p.require(type(row) is dict,'SHAPE');cid=row.get('Id');p.hex_value(cid)
        p.require(cid not in seen,'IDENTITY');seen.add(cid)
        mounts=row.get('Mounts');p.require(type(mounts) is list,'SHAPE')
        host=row.get('HostConfig');networks=row.get('NetworkSettings',{}).get('Networks')
        p.require(type(host) is dict and type(networks) is dict,'SHAPE')
        forbidden={resources['db_container'],f.DB_CONTAINER_NAME,'/'+f.DB_CONTAINER_NAME}
        modes={resources['network'],f.NETWORK,*('container:'+name for name in forbidden)}
        refs=host.get('VolumesFrom');p.require(refs is None or type(refs) is list,'SHAPE')
        referenced=any(name==f.NETWORK or item.get('NetworkID')==resources['network']
          for name,item in networks.items())
        referenced=referenced or any(host.get(key) in modes for key in ('NetworkMode','PidMode','IpcMode'))
        referenced=referenced or any(type(item) is str and item.split(':')[0] in forbidden for item in (refs or []))
        if row['Id']!=allowed_container:p.require(not referenced,'IDENTITY')
        for item in mounts:
            p.require(type(item) is dict,'SHAPE')
            if item.get('Type')=='bind' and cid!=allowed_container:
                p.require(not overlapping(item.get('Source'),volume_pin['Mountpoint']),'IDENTITY')
            if item.get('Name')==resources['volume'] or item.get('Source')==volume_pin['Mountpoint']:
                p.require(item.get('Type')=='volume' and item.get('Name')==resources['volume'],'IDENTITY');uses.append(cid)
    p.require(uses==([] if allowed_container is None else [allowed_container]),'IDENTITY')
    return len(rows)


def changes(value):
    """Every modified/deleted rootfs path must be in the archived closure."""
    p.require(type(value) is list and len(value)<=100000,'LIMIT');seen=set()
    for row in value:
        p.exact(row,('Path','Kind'));path=row['Path']
        p.require(type(path) is str and path.startswith('/') and '\\' not in path
          and '\x00' not in path and not set(path.split('/'))&{'.','..'}
          and path not in seen,'PATH');seen.add(path)
        p.integer(row['Kind'],0,2)
        # Full stopped rootfs export covers every persistent rootfs path.
        # Presence/deletion/type is checked against its actual tar inventory.
    return deepcopy(value)


def delete_request(kind,resources):
    p.validate_record('ResourceIds',resources)
    prefix='/v'+f.SDK_API_MAX
    if kind=='container':return prefix+'/containers/'+resources['db_container']+'?force=false&v=false'
    if kind=='volume':return prefix+'/volumes/'+resources['volume']+'?force=false'
    if kind=='network':return prefix+'/networks/'+resources['network']
    raise p.ProtocolError('UNSUPPORTED')


def workers(wait,*,absent):
    p.require(type(wait) is dict and wait.get('all_worker_groups_absent') is True
      and wait.get('cleanup_status')=='VERIFIED_ABSENT','IDENTITY')
    p.require(type(wait.get('actual_exit')) is int and wait['actual_exit']==0
      and wait.get('reaped') is True and wait.get('timed_out') is False
      and wait.get('cancelled') is False,'VALUE')
    groups=[wait.get('pgid')]
    p.require(type(wait.get('workers')) is list and len(wait['workers'])==219,'SHAPE')
    for row in wait['workers']:
        p.require(type(row.get('actual_exit')) is int and row['actual_exit']==0
          and row.get('group_absent') is True,'VALUE');groups.append(row.get('pgid'))
    p.require(len(groups)==len(set(groups)),'IDENTITY')
    for pgid in groups:p.integer(pgid,2,2147483647);p.require(absent(pgid) is True,'IDENTITY')
    return groups
