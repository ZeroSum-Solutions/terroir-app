"""Fixed Root prelaunch facts; replay is pure and never claims backup fits."""
import json
import os
from pathlib import Path
import stat
from datetime import datetime,timezone
import witness_disposal_policy as policy
import witness_egress as egress
import witness_profile as f
import witness_protocol as p

SOURCE_FILES=('scripts/local/next-ten/witness_parent_preflight.py',*policy.SOURCE_FILES)
BACKUP_ROOT=Path.home()/'.terroir-local/next-ten-witness-backups'
MAX_RAW=1024*1024
STORAGE=dict(attempt_root='SOURCE-attempt',backup_root='~/.terroir-local/next-ten-witness-backups',
    prelaunch_minimum_free_bytes=12*1024**3,continuous_minimum_free_bytes=4*1024**3,
    same_filesystem='observe-once-bind-both-roots',
    backup_root_resolution='nearest-existing-unlinked-ancestor',claim='headroom-only-not-backup-fit')
INFO_KEYS=('ID','Name','ServerVersion','Architecture','OSType','OperatingSystem','Driver',
    'DriverStatus','DockerRootDir','LoggingDriver','MemTotal','NCPU')


def source_policy():
    value=policy.record();p.require(value.get('storage')==STORAGE,'SOURCE')
    p.require(p.digest(p.canonical(value))==policy.POLICY_SHA256,'SOURCE');return value


def _json(raw):
    p.require(type(raw) is bytes and 0<len(raw)<=MAX_RAW,'LIMIT')
    try:value=json.loads(raw,object_pairs_hook=p._pairs,parse_constant=p._nonfinite)
    except (ValueError,UnicodeError,RecursionError):raise p.ProtocolError('JSON_INVALID') from None
    p.json_value(value);p.require(type(value) is dict,'SHAPE');return value


def daemon_projection(version_raw,info_raw):
    """No proxies, environment, labels or authentication strings escape rawrefs."""
    selected=source_policy();version=_json(version_raw);info=_json(info_raw)
    expected=selected['daemon']
    version_fields=dict(Version=expected['ServerVersion'],ApiVersion=expected['APIVersion'],
        MinAPIVersion=expected['MinAPIVersion'],GitCommit=expected['GitCommit'],
        Os=expected['OS'],Arch=expected['Architecture'])
    for key,value in version_fields.items():p.require(version.get(key)==value,'IDENTITY')
    p.require(all(key in info for key in INFO_KEYS),'SHAPE')
    actual={key:info[key] for key in INFO_KEYS}
    required={key:expected[key] for key in ('ID','Name','ServerVersion','Driver','DriverStatus','DockerRootDir')}
    # Field-specific spellings are independently observed, not generic aliases:
    # /version Arch is arm64; /info Architecture is aarch64 on this daemon.
    required.update(Architecture='aarch64',OSType='linux',OperatingSystem='OrbStack',
                    LoggingDriver=selected['logging']['Type'])
    for key,value in required.items():p.require(p.canonical(actual[key])==p.canonical(value),'IDENTITY')
    for key in ('MemTotal','NCPU'):p.integer(actual[key],1,2**63-1)
    return {'version':{key:version[key] for key in version_fields},'info':actual}


def _ancestors(path):
    while True:
        yield path
        if path==path.parent:break
        path=path.parent


def _safe_directory(path,*,deadline=None):
    p.read_budget(deadline);before=path.lstat()
    p.require(stat.S_ISDIR(before.st_mode) and not stat.S_ISLNK(before.st_mode),'PATH')
    for parent in path.parents:
        p.read_budget(deadline);info=parent.lstat()
        p.require(stat.S_ISDIR(info.st_mode) and not stat.S_ISLNK(info.st_mode),'PATH')
    p.read_budget(deadline);return before


def observe_disks(root,*,deadline=None):
    """ROOT ONLY fixed selectors. Open ancestor dirfds; never resolve symlinks."""
    p.read_budget(deadline);egress.attempt_root(root);roots=[];filesystems={}
    for selector,requested in (('SOURCE-attempt',root),('SOURCE-backup',BACKUP_ROOT)):
        for ancestor in _ancestors(requested):
            p.read_budget(deadline)
            try:before=_safe_directory(ancestor,deadline=deadline);break
            except FileNotFoundError:continue
        p.require(before.st_uid==os.getuid(),'PERMISSION')
        p.read_budget(deadline);descriptor=os.open(ancestor,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
        try:
            opened=os.fstat(descriptor)
            p.require((opened.st_dev,opened.st_ino)==(before.st_dev,before.st_ino),'IDENTITY')
            dev=opened.st_dev;p.integer(dev,0,2**63-1)
            if dev not in filesystems:
                p.read_budget(deadline);disk=os.fstatvfs(descriptor)
                for number in (disk.f_bavail,disk.f_frsize):p.integer(number,0,2**63-1)
                filesystems[dev]=dict(dev=dev,bavail=disk.f_bavail,frsize=disk.f_frsize,
                    free_bytes=disk.f_bavail*disk.f_frsize)
            after=_safe_directory(ancestor,deadline=deadline)
            p.require((after.st_dev,after.st_ino)==(opened.st_dev,opened.st_ino),'IDENTITY')
            roots.append(dict(selector=selector,requested_root=str(requested),ancestor=str(ancestor),
                              dev=dev,ino=opened.st_ino))
        finally:os.close(descriptor)
    p.read_budget(deadline);return dict(roots=roots,filesystems=[filesystems[key] for key in sorted(filesystems)])


def validate_disks(value,*,root,floor):
    source_policy();egress.attempt_root(root);p.enum(floor,('prelaunch','continuous'))
    p.exact(value,('roots','filesystems'));p.require(type(value['roots']) is list and len(value['roots'])==2,'SHAPE')
    devs=[]
    for row,(selector,path) in zip(value['roots'],(('SOURCE-attempt',root),('SOURCE-backup',BACKUP_ROOT))):
        p.exact(row,('selector','requested_root','ancestor','dev','ino'))
        p.require(row['selector']==selector and row['requested_root']==str(path),'PATH')
        p._path(row['ancestor']);p.require(Path(row['ancestor']) in tuple(_ancestors(path)),'PATH')
        p.integer(row['dev'],0,2**63-1);p.integer(row['ino'],1,2**64-1);devs.append(row['dev'])
    rows=value['filesystems'];p.require(type(rows) is list and len(rows)==len(set(devs)),'SHAPE')
    seen=[];minimum=STORAGE[floor+'_minimum_free_bytes']
    for row in rows:
        p.exact(row,('dev','bavail','frsize','free_bytes'))
        for name in ('dev','bavail','free_bytes'):p.integer(row[name],0,2**63-1)
        p.integer(row['frsize'],1,2**31-1)
        p.require(row['free_bytes']==row['bavail']*row['frsize'] and row['free_bytes']>=minimum,'LIMIT')
        seen.append(row['dev'])
    p.require(seen==sorted(set(devs)),'IDENTITY');return value


def validate(value,*,root,binding,reader):
    """Authenticate actual raw bytes and safe projection; no execution admission."""
    from witness_parent_store import paths
    p.exact(value,('version','kind','binding','policy_sha256','observed_at','daemon','storage'))
    p.require(type(value['version']) is int and value['version']==2
        and value['kind']=='next-ten-witness-parent-preflight','TYPE')
    p.validate_binding(value['binding'],binding);p._time(value['observed_at']);source_policy()
    p.require(value['policy_sha256']==policy.POLICY_SHA256,'SOURCE')
    daemon=value['daemon'];p.exact(daemon,('version_raw','info_raw','projection','socket'))
    # Validate ALL fixed artifact paths before the first supplied reader.
    for key,stage in (('version_raw','preflight-version'),('info_raw','preflight-info')):
        ref=p.validate_record('ArtifactRef',daemon[key]);p.require(ref['path']==str(paths(root)[1][stage]),'PATH')
    socket=daemon['socket'];p.exact(socket,('path','resolved','dev','ino','uid'))
    p.require(socket['path']==source_policy()['daemon']['socket'],'PATH');p._path(socket['resolved'])
    for key in ('dev','ino','uid'):p.integer(socket[key],0,2**64-1)
    p.require(socket['ino']>0 and socket['uid']==os.getuid(),'IDENTITY')
    validate_disks(value['storage'],root=root,floor='prelaunch')
    raw=[]
    for key in ('version_raw','info_raw'):
        item=reader(daemon[key]);p.require(type(item) is bytes and p.digest(item)==daemon[key]['sha256'],'HASH');raw.append(item)
    p.require(daemon_projection(*raw)==daemon['projection'],'IDENTITY');return value


def capture(cap):
    """ROOT ONLY genuine parent; no argument chooses URLs, paths or thresholds."""
    import witness_parent_authority as authority
    authority.validate_parent(cap,stage='preparing');cap.guard();source_policy()
    storage=observe_disks(cap.root,deadline=cap.deadline);validate_disks(storage,root=cap.root,floor='prelaunch')
    version,info=cap._daemon.preflight_raw()
    projection=daemon_projection(version,info)
    from witness_parent_store import paths,directory,_raw
    raw={str(paths(cap.root)[1][stage]):body for stage,body in (
        ('preflight-version',version),('preflight-info',info))}
    version_ref=dict(path=str(paths(cap.root)[1]['preflight-version']),sha256=p.digest(version))
    info_ref=dict(path=str(paths(cap.root)[1]['preflight-info']),sha256=p.digest(info))
    resolved,dev,ino,uid=cap._daemon.socket_identity()
    p.require((resolved,dev,ino,uid)==cap._daemon.identity,'IDENTITY')
    value=dict(version=2,kind='next-ten-witness-parent-preflight',binding=cap.binding,
        policy_sha256=policy.POLICY_SHA256,observed_at=datetime.now(timezone.utc).isoformat(),
        daemon=dict(version_raw=version_ref,info_raw=info_ref,projection=projection,
            socket=dict(path=source_policy()['daemon']['socket'],resolved=resolved,dev=dev,ino=ino,uid=uid)),
        storage=storage)
    validate(value,root=cap.root,binding=cap.binding,reader=lambda ref:raw[ref['path']])
    # This independently validated RAM baseline enables the continuous floor
    # BEFORE any parent-store/source-copy write, including raw evidence files.
    object.__setattr__(cap,'_preflight',p.canonical(value))
    p.require(cap._write_raw('preflight-version',version)==version_ref,'HASH')
    p.require(cap._write_raw('preflight-info',info)==info_ref,'HASH')
    validate(value,root=cap.root,binding=cap.binding,
        reader=lambda ref:_raw(Path(ref['path']),base=directory(cap.root,deadline=cap.deadline),deadline=cap.deadline))
    cap.guard();reference=cap._write('preflight',value)
    object.__setattr__(cap,'_preflight_ref',p.canonical(reference))
    return reference


def validate_reservation(storage,*,root,pending_bytes):
    p.integer(pending_bytes,0,p.MAX_BYTES);validate_disks(storage,root=root,floor='continuous')
    disk=next(row for row in storage['filesystems'] if row['dev']==storage['roots'][0]['dev'])
    allocation=max(1,(pending_bytes+disk['frsize']-1)//disk['frsize'])*disk['frsize']
    p.require(disk['free_bytes']>=STORAGE['continuous_minimum_free_bytes']+allocation,'LIMIT')
    return storage


def guard(cap,*,pending_bytes=0):
    """Fresh continuous headroom, same observed devices and original ancestors."""
    import witness_parent_authority as authority
    authority.validate_parent(cap,stage=cap._phase)
    value=json.loads(cap._preflight);source_policy()
    deadline=cap.disposal_deadline if cap._phase=='published' else cap.deadline;p.read_budget(deadline)
    fresh=validate_reservation(observe_disks(cap.root,deadline=deadline),root=cap.root,pending_bytes=pending_bytes)
    for old,new in zip(value['storage']['roots'],fresh['roots']):
        p.require(old['dev']==new['dev'],'IDENTITY')
        actual=_safe_directory(Path(old['ancestor']),deadline=deadline)
        p.require((actual.st_dev,actual.st_ino)==(old['dev'],old['ino']),'IDENTITY')
    p.require(cap._daemon.socket_identity()==cap._daemon.identity==tuple(value['daemon']['socket'][key]
        for key in ('resolved','dev','ino','uid')),'IDENTITY');p.read_budget(deadline)
