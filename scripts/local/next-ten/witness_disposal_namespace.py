"""Pure full-byte namespace/finite mount predicates; no extraction or daemon IO."""
from copy import deepcopy
import posixpath
import re
import witness_protocol as p
import witness_profile as f
import witness_disposal_archive as archive
import witness_disposal_pg as pg
import witness_disposal_config as config
import witness_disposal_metadata as metadata
import witness_disposal_policy as disposal_policy
from witness_disposal_state import PATHS

SOURCE_FILES=('scripts/local/next-ten/witness_disposal_namespace.py',*archive.SOURCE_FILES,*config.SOURCE_FILES,*disposal_policy.SOURCE_FILES)
PGDATA=PATHS[0]
PHYSICAL_DEPTH=64
PHYSICAL_WORK=archive.MAX_MEMBERS*(len(PATHS)+1)
PG_SCRIPT='/usr/lib/postgresql/bin/pgsodium_getkey.sh'
PG_SCRIPT_SHA='359296e6e9d3ceb2f110e10f4f7c43d878b3bf339b4cd67a6c1b9b02d2044e43'
PG_KEY='/etc/postgresql-custom/pgsodium_root.key'
INFO={'ID':'695c2566-98fa-486d-b0cb-d3e9fd690845','Name':'orbstack',
      'ServerVersion':'29.8.2','Driver':'overlayfs','DockerRootDir':'/var/lib/docker',
      'DriverStatus':[['driver-type','io.containerd.snapshotter.v1']]}


def absolute(path):
    p.require(type(path) is str and path.startswith('/') and path!='/' and '\\' not in path
      and '\x00' not in path and not set(path.split('/'))&{'.','..'} and '//' not in path and not path.endswith('/'),'PATH')
    return path


def info(value):
    p.require(type(value) is dict and {key:value.get(key) for key in INFO}==INFO,'IDENTITY')
    return deepcopy(INFO)


def profile(value):
    """Fact profile is supplied ONLY by the separately validated parent capability."""
    p.exact(value,('version','daemon','log_config','ipc_mode','shm_size','implicit_paths',
      'special_members','limits','vault','process','socket'))
    p.require(type(value['version']) is int and value['version']==1,'TYPE');info(value['daemon'])
    socket=value['socket'];p.exact(socket,('path','device','inode','uid'))
    p.require(socket['path']==posixpath.expanduser('~/.orbstack/run/docker.sock'),'PATH')
    for key in ('device','inode','uid'):p.integer(socket[key],0,2**63-1)
    process=value['process'];p.exact(process,('Cmd','Entrypoint'))
    for args in process.values():
        p.require(type(args) is list and len(args)<=128 and all(type(x) is str and 0<len(x)<=4096
          and '\x00' not in x for x in args),'PROFILE')
        for i,arg in enumerate(args):
            if 'vault.getkey_script' in arg.lower():
                p.require(i>0 and args[i-1]=='-c' and arg=='vault.getkey_script='+PG_SCRIPT,'UNSUPPORTED')
    log=value['log_config'];p.exact(log,('Type','Config'))
    p.require(log['Type']=='json-file' and type(log['Config']) is dict,'PROFILE')
    # Unknown log-driver options require a reviewed source profile, not a default.
    p.require(set(log['Config'])<=set(('max-size','max-file','compress','labels','env')),'PROFILE')
    p.require(all(type(k) is str and type(v) is str and len(v)<=4096 for k,v in log['Config'].items()),'TYPE')
    p.require(value['ipc_mode'] in ('private','none'),'PROFILE')
    p.integer(value['shm_size'],0,1024**3)
    p.exact(value['implicit_paths'],('HostsPath','HostnamePath','ResolvConfPath'))
    for path in value['implicit_paths'].values():absolute(path)
    p.require(len(set(value['implicit_paths'].values()))==3,'IDENTITY')
    p.require(type(value['special_members']) is list and len(value['special_members'])<=1024,'LIMIT')
    for item in value['special_members']:
        p.exact(item,('path','kind','uid','gid','mode','major','minor'));absolute(item['path'])
        p.require(item['kind'] in ('character','block','fifo'),'PROFILE')
        for key in ('uid','gid','major','minor'):p.integer(item[key],0,2**32-1)
        p.integer(item['mode'],0,0o7777)
    limits=value['limits'];p.exact(limits,('archive_bytes','total_bytes','logs_bytes'))
    p.integer(limits['archive_bytes'],10240,archive.MAX_BYTES)
    p.integer(limits['total_bytes'],10240,32*1024**3)
    p.integer(limits['logs_bytes'],0,1024**3)
    # This actual vault path is still unobserved. Only the audited local script
    # is supported; unknown code/key/provider dependencies refuse, never PASS.
    vault=value['vault'];p.exact(vault,('script','script_sha256','key','config_files','catalog'))
    p.require(vault['script']==PG_SCRIPT and vault['script_sha256']==PG_SCRIPT_SHA
      and vault['key']==PG_KEY,'UNSUPPORTED')
    p.require(type(vault['config_files']) is list and 0<len(vault['config_files'])<=128,'LIMIT')
    names=set()
    for row in vault['config_files']:
        p.exact(row,('path','sha256'));absolute(row['path']);p.hex_value(row['sha256'])
        p.require(row['path'] not in names,'IDENTITY');names.add(row['path'])
    p.validate_record('ArtifactRef',vault['catalog'])
    return deepcopy(value)


def inspect(value,*,resources,expected):
    """All mounted resources accounted; implicit daemon files separately archived."""
    return _inspect(value,resources=resources,expected=profile(expected))


def _inspect(value,*,resources,expected):
    host=value.get('HostConfig');config=value.get('Config')
    p.require(type(host) is dict and type(config) is dict,'SHAPE')
    p.require(host.get('Binds')==[f.VOLUME+':'+PGDATA] and host.get('Tmpfs') in (None,{})
      and host.get('VolumesFrom') in (None,[]) and host.get('Devices') in (None,[])
      and host.get('DeviceRequests') in (None,[]) and host.get('Links') in (None,[])
      and host.get('Init') in (None,False),'PROFILE')
    p.require(type(host.get('Init')) is not int,'TYPE')
    p.require(host.get('NetworkMode')==f.NETWORK and host.get('IpcMode')==expected['ipc_mode']
      and type(host.get('ShmSize')) is int and host['ShmSize']==expected['shm_size'],'PROFILE')
    p.require(all(p.canonical(config.get(key))==p.canonical(args) for key,args in expected['process'].items()),'PROFILE')
    p.require(config.get('Tty') is False and config.get('Volumes')=={PGDATA:{}},'PROFILE')
    p.require(p.canonical(host.get('LogConfig'))==p.canonical(expected['log_config']),'PROFILE')
    for key,path in expected['implicit_paths'].items():p.require(value.get(key)==path,'IDENTITY')
    cid=resources['db_container']
    p.require(value.get('ShmPath')=='/var/lib/docker/containers/'+cid+'/mounts/shm','PROFILE')
    networks=value.get('NetworkSettings',{}).get('Networks')
    p.require(type(networks) is dict and set(networks)=={f.NETWORK}
      and networks[f.NETWORK].get('NetworkID')==resources['network'],'IDENTITY')
    mounts=value.get('Mounts');p.require(type(mounts) is list and len(mounts)==1,'PROFILE')
    mount=mounts[0]
    p.require(mount.get('Type')=='volume' and mount.get('Name')==resources['volume']
      and mount.get('Destination')==PGDATA and mount.get('RW') is True,'PROFILE')
    p.require(host.get('Mounts') in (None,[]),'PROFILE')
    return {'daemon':expected['daemon'],'log_config':expected['log_config'],
      'implicit_paths':expected['implicit_paths'],'virtual_filesystems':['/proc','/sys','/dev/shm']}


def inspect_v2(value,*,resources,expected_process):
    """Process comes from genuine parent's Source-native construction, not tar."""
    policy=disposal_policy.record();p.exact(expected_process,('Cmd','Entrypoint'))
    p.require(type(value.get('Config')) is dict and {'Cmd','Entrypoint'}<=set(value['Config']),'SHAPE')
    for name,args in expected_process.items():
        if name=='Cmd' and args is None:continue
        p.require(type(args) is list and 0<len(args)<=128 and
          all(type(arg) is str and 0<len(arg)<=65536 and '\x00' not in arg for arg in args),'PROFILE')
    cid=resources['db_container'];base=policy['daemon']['DockerRootDir']+'/containers/'+cid
    expected={'daemon':{key:policy['daemon'][key] for key in INFO},
      'ipc_mode':policy['ipc']['mode'],'shm_size':policy['ipc']['shm_size'],
      'log_config':policy['logging'],'process':expected_process,
      'implicit_paths':{name:base+'/'+leaf for name,leaf in
        (('HostsPath','hosts'),('HostnamePath','hostname'),('ResolvConfPath','resolv.conf'))}}
    return _inspect(value,resources=resources,expected=expected)


class Namespace:
    """Overlay-aware lookup; hardlinks remain tied to their own archive inode."""
    def __init__(self,packages,*,deadline=None):
        p.read_budget(deadline);self.deadline=deadline
        p.require([meta['root'] for meta,_ in packages]==['/',*PATHS],'COVERAGE')
        self.packages=packages;self.layers=[]
        for meta,files in packages:
            p.read_budget(deadline)
            if deadline is not None:p.require(type(files) is archive.ArchivedFiles and files.deadline==deadline,'LIMIT')
            rows={}
            for row in meta['members']:
                p.read_budget(deadline);rows[row['path']]=row
            self.layers.append((rows,files,meta['root']))
        p.read_budget(deadline)
    def entry(self,path):
        p.read_budget(self.deadline)
        absolute(path)
        for rows,files,root in reversed(self.layers):
            p.read_budget(self.deadline)
            if root=='/' or path==root or path.startswith(root+'/'):
                p.require(path in rows,'COVERAGE');p.read_budget(self.deadline);return rows[path],rows,files
        raise p.ProtocolError('COVERAGE')
    def resolve(self,path,seen=None):
        p.read_budget(self.deadline)
        seen=set() if seen is None else seen;p.require(path not in seen,'COVERAGE');seen.add(path)
        # Resolve all ancestor symlinks against the effective overlaid namespace.
        parts=path.strip('/').split('/')
        for end in range(1,len(parts)):
            p.read_budget(self.deadline)
            prefix='/'+ '/'.join(parts[:end]);row,_,_=self.entry(prefix)
            if row['kind']=='symlink':return self.resolve(posixpath.normpath(archive.traversed_link(row)+'/'+ '/'.join(parts[end:])),seen)
            p.require(row['kind']=='directory','COVERAGE')
        row,rows,files=self.entry(path)
        if row['kind']=='symlink':return self.resolve(archive.traversed_link(row),seen)
        while row['kind']=='hardlink':
            p.read_budget(self.deadline)
            p.require(row['link'] not in seen and row['link'] in rows,'COVERAGE');seen.add(row['link'])
            row=rows[row['link']]
        p.read_budget(self.deadline);return row,files
    def physical_subtree(self):
        p.read_budget(self.deadline)
        """V2: every reachable data-directory descendant has retained bytes."""
        children={};indexed=0
        for rows,_,_ in self.layers:
            p.read_budget(self.deadline)
            for name in rows:
                p.read_budget(self.deadline)
                indexed+=1;p.require(indexed<=PHYSICAL_WORK,'LIMIT')
                owner=next(table for table,_,root in reversed(self.layers)
                  if root=='/' or name==root or name.startswith(root+'/'))
                if owner is rows and name!='/':children.setdefault(posixpath.dirname(name),[]).append(name)
        def persistent(path):
            absolute(path)
            p.require(not any(path==root or path.startswith(root+'/') for root in ('/dev','/proc','/sys')),'COVERAGE')
        def resolve(path):
            seen=set()
            for _ in range(PHYSICAL_DEPTH):
                p.read_budget(self.deadline)
                persistent(path);p.require(path not in seen,'COVERAGE');seen.add(path)
                parts=path.strip('/').split('/');restart=False
                for end in range(1,len(parts)):
                    p.read_budget(self.deadline)
                    prefix='/'+ '/'.join(parts[:end]);row,_,_=self.entry(prefix)
                    if row['kind']=='symlink':
                        path=posixpath.normpath(archive.traversed_link(row)+'/'+ '/'.join(parts[end:]))
                        restart=True;break
                    p.require(row['kind']=='directory','COVERAGE')
                if restart:continue
                row,rows,files=self.entry(path)
                if row['kind']=='symlink':path=archive.traversed_link(row);continue
                while row['kind']=='hardlink':
                    p.read_budget(self.deadline)
                    p.require(row['link'] not in seen and row['link'] in rows,'COVERAGE')
                    p.require(len(seen)<PHYSICAL_DEPTH,'LIMIT');seen.add(row['link']);row=rows[row['link']]
                persistent(row['path']);return row,rows,files
            raise p.ProtocolError('LIMIT')
        stack=[(PGDATA,0,frozenset())];checked=set();work=0;directories=0;files_checked=0
        while stack:
            p.read_budget(self.deadline)
            path,depth,ancestors=stack.pop();work+=1
            p.require(work<=PHYSICAL_WORK and depth<=PHYSICAL_DEPTH,'LIMIT')
            row,rows,files=resolve(path);key=(id(rows),row['path'])
            p.require(key not in ancestors,'COVERAGE')
            if key in checked:continue
            checked.add(key)
            if row['kind']=='directory':
                directories+=1;lineage=ancestors|{key}
                for child in children.get(row['path'],()):
                    p.read_budget(self.deadline);stack.append((child,depth+1,lineage))
            else:
                p.require(row['kind']=='file' and type(files) is archive.ArchivedFiles,'COVERAGE')
                member=files.index.get(row['path']);p.require(type(member) is dict,'COVERAGE')
                p.require(member['size']==row['size'] and member['sha256']==row['sha256'],'HASH')
                # ArchivedFiles streams and verifies ALL file bytes; only its
                # bounded return prefix is retained in memory for large files.
                files[row['path']];files_checked+=1
        p.read_budget(self.deadline)
        return {'directories':directories,'files':files_checked,'work':work}

    def read(self,path):
        p.read_budget(self.deadline)
        row,files=self.resolve(path);p.require(row['kind']=='file','COVERAGE')
        data=files[row['path']];p.read_budget(self.deadline);return row,data

    def read_config(self,path,*,remaining):
        p.read_budget(self.deadline)
        p.integer(remaining,0,config.MAX_TOTAL)
        row,files=self.resolve(path);p.require(row['kind']=='file','COVERAGE')
        p.integer(row['size'],0,min(config.MAX_FILE,remaining))
        p.require(type(row['sha256']) is str,'HASH')
        # Actual archived reader enforces private inode/hash before allocation.
        p.require(type(files) is archive.ArchivedFiles,'TYPE')
        data=files.read_selected(row['path'],limit=min(config.MAX_FILE,remaining))
        p.require(len(data)==row['size'] and p.digest(data)==row['sha256'],'HASH')
        p.read_budget(self.deadline);return row,data
    def _config_directory(self,path):
        p.read_budget(self.deadline)
        if path=='/':
            rows,files,_=self.layers[0];row=rows.get('/')
            p.require(row is not None and row['kind']=='directory','COVERAGE');p.read_budget(self.deadline);return '/'
        row,_=self.resolve(path);p.require(row['kind']=='directory','COVERAGE');p.read_budget(self.deadline);return row['path']
    def config_exists(self,path):
        p.read_budget(self.deadline)
        absolute(path);parent=self._config_directory(posixpath.dirname(path))
        candidate=parent.rstrip('/')+'/'+posixpath.basename(path)
        for rows,_,root in reversed(self.layers):
            p.read_budget(self.deadline)
            if root=='/' or candidate==root or candidate.startswith(root+'/'):
                result=candidate in rows;p.read_budget(self.deadline);return result
        raise p.ProtocolError('COVERAGE')
    def config_directory(self,path):
        p.read_budget(self.deadline)
        parent=self._config_directory(path);candidates=set()
        for rows,_,_ in self.layers:
            p.read_budget(self.deadline)
            for name in rows:
                p.read_budget(self.deadline)
                if posixpath.dirname(name)==parent and name!=parent:candidates.add(name)
        result=[]
        for name in sorted(candidates,key=lambda value:value.encode('utf-8')):
            p.read_budget(self.deadline)
            base=posixpath.basename(name)
            if base.startswith('.') or not base.endswith('.conf') or len(base)<6:continue
            row,_=self.resolve(name)
            if row['kind']=='directory':continue
            p.require(row['kind']=='file','COVERAGE');result.append(name)
        p.require(len(result)<=config.MAX_FILES,'LIMIT');p.read_budget(self.deadline);return result
    def config_manifest(self,*,expected_argv,runtime):
        p.read_budget(self.deadline)
        return config.derive(self,expected_argv=expected_argv,runtime=runtime,deadline=self.deadline)


def targeted_vault(namespace,vault):
    """Only one key, from parent-bound complete include/auto file inventory."""
    found=[]
    for item in vault['config_files']:
        row,data=namespace.read(item['path']);p.require(row['sha256']==item['sha256'] and row['size']==len(data)<=archive.MAX_TEXT,'HASH')
        try:lines=data.decode('utf-8','strict').splitlines()
        except UnicodeError:raise p.ProtocolError('CONFIG_SYNTAX') from None
        for raw in lines:
            if not re.match(r'(?i)^\s*vault\.getkey_script(?:\s|=)',raw):continue
            active=archive._active(raw)
            if re.match(r'(?i)^vault\.getkey_script(?:\s|=)',active):
                match=re.fullmatch(r"vault\.getkey_script\s*(?:=\s*)?'([^']*)'",active,re.I)
                p.require(match is not None and match[1]==vault['script'],'COVERAGE');found.append(match[1])
    p.require(found,'COVERAGE')
    return len(found)


def coverage(packages,*,system_identifier,profile_value,changes):
    policy=profile(profile_value)
    result,space=_physical_coverage(packages,system_identifier=system_identifier,policy=policy,changes=changes)
    targeted_vault(space,policy['vault'])
    return {**result,'vault_catalog':policy['vault']['catalog']}


def _physical_coverage(packages,*,system_identifier,policy,changes,deadline=None):
    p.read_budget(deadline);space=Namespace(packages,deadline=deadline)
    p.require(sum(meta['bytes'] for meta,_ in packages)<=policy['limits']['total_bytes'],'LIMIT')
    p.require(all(meta['bytes']<=policy['limits']['archive_bytes'] for meta,_ in packages),'LIMIT')
    root_rows=space.layers[0][0]
    # Overlay roots must have literal directory ancestors. Resolving an alias
    # first could otherwise read stale export underlay instead of mounted data.
    for root in PATHS:
        p.read_budget(deadline)
        parts=root.strip('/').split('/')
        for end in range(1,len(parts)):
            p.read_budget(deadline)
            ancestor='/'+ '/'.join(parts[:end])
            p.require(ancestor in root_rows and root_rows[ancestor]['kind']=='directory','COVERAGE')
    for change in changes:
        p.read_budget(deadline)
        path=absolute(change['Path'])
        if change['Kind']==2:p.require(path not in root_rows,'COVERAGE')
        else:p.require(path in root_rows and root_rows[path]['kind'] in
          ('file','directory','symlink','hardlink'),'COVERAGE')
    # Every PGDATA symlink must resolve into captured persistent bytes. External
    # WAL/tablespace targets are accepted only when present in effective rootfs.
    for row in space.layers[1][0].values():
        p.read_budget(deadline)
        if row['kind'] in ('symlink','hardlink'):
            resolved=space.resolve(row['path'])[0]
            p.require(resolved['kind'] in ('file','directory') and not any(resolved['path']==prefix
              or resolved['path'].startswith(prefix+'/') for prefix in ('/dev','/proc','/sys')),'COVERAGE')
    for name in archive.CLUSTER_DIRS:p.require(space.resolve(PGDATA+'/'+name)[0]['kind']=='directory','COVERAGE')
    p.require(space.read(PGDATA+'/PG_VERSION')[1]==b'17\n','PROFILE')
    control=space.read(PGDATA+'/global/pg_control')[1]
    facts=pg.control(control,system_identifier=system_identifier)
    wal,raw=space.read(PGDATA+'/pg_wal/'+facts['wal_filename']);pg.wal(raw,expected=facts,size=wal['size'])
    script,data=space.read(PG_SCRIPT);p.require(p.digest(data)==PG_SCRIPT_SHA,'PROFILE')
    key,data=space.read(PG_KEY);p.require(key['size']==64 and re.fullmatch(rb'[0-9a-f]{64}',data) is not None,'COVERAGE')
    for path in PATHS[1:]:p.require(space.read(path)[0]['kind']=='file','COVERAGE')
    p.read_budget(deadline)
    return ({**facts,'namespace':'rootfs+PGDATA+three-managed-file-overlays','restore_tested':False,
      'members':sum(len(meta['members']) for meta,_ in packages)},space)


def coverage_v2(packages,*,system_identifier,final_metadata,metadata_ref,expected_argv,changes,deadline=None):
    """Actual physical bytes + discovered config closure; no supplied file list."""
    p.read_budget(deadline)
    from witness_commands import Target
    source=disposal_policy.record();p.validate_record('ArtifactRef',metadata_ref)
    runtime=metadata.parse(p.canonical(final_metadata),expected_target=Target(system_identifier))['vault']
    policy={'limits':{'archive_bytes':source['limits']['archive_bytes'],
      'total_bytes':source['limits']['total_archive_bytes']}}
    result,space=_physical_coverage(packages,system_identifier=system_identifier,policy=policy,changes=changes,deadline=deadline)
    space.physical_subtree()
    p.require(space.resolve(runtime['selectors']['hba_file']['value'])[0]['kind']=='file','COVERAGE')
    config_manifest=space.config_manifest(expected_argv=expected_argv,runtime=runtime)
    p.read_budget(deadline)
    return {**result,'vault_catalog':metadata_ref,'config_manifest':config_manifest,
      'policy_sha256':disposal_policy.POLICY_SHA256}
