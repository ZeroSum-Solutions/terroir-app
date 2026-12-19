"""Root-only success disposal. Importing opens no runtime/private resources."""
from copy import deepcopy
import ctypes
from datetime import datetime,timezone
import errno
import hashlib
import json
import os
from pathlib import Path
import stat
import time
import witness_protocol as p
import witness_profile as f
import witness_proof as proof
import witness_launch as launch
import witness_root_platform as platform
import witness_shutdown as shutdown
import witness_disposal_state as state
import witness_disposal_checkpoint as checkpoint
import witness_disposal_archive as archive
import witness_disposal_stream as io
import witness_disposal_namespace as namespace
import witness_disposal_durable as durable
import witness_disposal_logs as logs

SOURCE_FILES=('scripts/local/next-ten/witness_disposal.py','.gitignore',
 'scripts/local/next-ten/witness_parent_authority.py','scripts/local/next-ten/witness_disposal_stages.py',*state.SOURCE_FILES,
 *checkpoint.SOURCE_FILES,*archive.SOURCE_FILES,*io.SOURCE_FILES,*namespace.SOURCE_FILES)
BACKUPS=Path.home()/'.terroir-local/next-ten-witness-backups'
WORK_ARCHIVES=f.ROOT/'.tmp/next-ten-witness-archives'
SECONDS=900
IGNORE_SHA256="05890c67faf775462cea44311e0c181776c597bdf70026052e6acefaab6401b7"
ARCHIVE_PREFIX=".tmp/next-ten-witness-archives"


def ignore_policy(raw,tracked):
    """Fixed committed ignore rule plus fresh complete tracked-path inventory."""
    p.require(type(raw) is bytes and p.digest(raw)==IGNORE_SHA256
      and raw.splitlines()[82:83]==[b'/.tmp/'],'SOURCE')
    p.require(type(tracked) is bytes and len(tracked)<=p.MAX_BYTES and tracked.endswith(b'\0'),'SOURCE')
    try:names=tracked.decode('utf-8','strict').split('\0')[:-1]
    except UnicodeError:raise p.ProtocolError('SOURCE') from None
    p.require(all(name and not name.startswith('/') and '\\' not in name
      and not set(Path(name).parts)&{'.','..'} for name in names),'SOURCE')
    p.require(len(names)==len(set(names)) and '.gitignore' in names,'SOURCE')
    p.require(not any(name==ARCHIVE_PREFIX or name.startswith(ARCHIVE_PREFIX+'/') for name in names),'SOURCE')
    return {'gitignore_sha256':IGNORE_SHA256,'rule':'/.tmp/','archive_prefix':ARCHIVE_PREFIX,
      'tracked_archive_paths':0}


def parent_module():
    try:import witness_parent_authority
    except ModuleNotFoundError as error:
        if error.name=='witness_parent_authority' or error.args==('witness_parent_authority',):
            raise p.ProtocolError('UNSUPPORTED') from None
        raise
    return witness_parent_authority


def now():return datetime.now(timezone.utc).isoformat()


def _json(raw):
    p.require(type(raw) is bytes and len(raw)<=p.MAX_BYTES,'LIMIT')
    try:value=json.loads(raw,object_pairs_hook=p._pairs,parse_constant=p._nonfinite)
    except (ValueError,UnicodeError,RecursionError):raise p.ProtocolError('JSON_INVALID') from None
    p.json_value(value);return value


def _reader(root,*,deadline=None):return lambda ref:p.read_ref(ref,root=root,limit=p.MAX_BYTES,deadline=deadline)


def replay(parent):
    """No marker/JSON-selected verifier or expected-source fallback."""
    parent_module().validate_parent(parent,stage='published')
    common={'root':parent.root,'expected_source':parent.expected_source,
      'expected_installed':parent.expected_installed,'expected_legacy':parent.expected_legacy,
      'source_reader':launch.public_source_reader,'route':'PRESENTLAYOUTCONFORMANCE'}
    epoch=parent.expected_installed.get('epoch')
    if epoch in ('prefixture','ready'):
        method=getattr(proof,'replay_v2',None);p.require(callable(method),'UNSUPPORTED')
        method(parent.record,expected_epoch=epoch,**common)
    else:proof.replay(parent.record,**common)
    reader=_reader(parent.root);index=p.decode(reader(parent.record['captured_application']),'AttemptIndex')
    resources=p.validate_record('ResourceIds',parent.record['rehearsal_identities'])
    reference=p.validate_record('ArtifactRef',index.get('disposal_checkpoint'))
    raw=reader(reference)
    p.require(reference['sha256']==parent.checkpoint_ref['sha256']
      and raw==p.canonical(parent.checkpoint),'HASH')
    stopped=_json(reader(index['shutdown']))
    value=checkpoint.validate(parent.checkpoint,binding=index['binding'],resources=resources,
      creation_label=parent.creation_label,not_after=stopped['command']['started_at'])
    p.require({k:v for k,v in value['container'].items() if k not in ('running','status','exit_code')}
      =={k:v for k,v in stopped['after'].items() if k not in ('running','status','exit_code')},'IDENTITY')
    p.require(index['binding']==parent.binding,'BINDING')
    target_ref=_json(reader(index['resources']))['target_identity']
    target=p.decode(reader(target_ref),'CommandReceipt')
    from witness_commands import identity_result
    identifier=identity_result(reader(target['stdout'])).system_identifier
    p.require(identifier==value['witness_identity']['system_identifier']
      and target_ref==value['witness_identity']['command'],'IDENTITY')
    wait=_json(reader(index['controller_wait']))
    return index,resources,stopped,value,identifier,wait


def graph(record,*,root,deadline=None):
    """Freeze every reachable private graph Ref after real full proof replay."""
    seen={};pending=[record];reader=_reader(root,deadline=deadline)
    while pending:
        p.read_budget(deadline);value=pending.pop()
        if type(value) is dict:
            if set(value)=={'path','sha256'} and type(value['path']) is str and value['path'].startswith('/'):
                ref=p.validate_record('ArtifactRef',value);path=ref['path']
                if path in seen:p.require(seen[path]==ref['sha256'],'HASH');continue
                p.require(len(seen)<10000,'LIMIT');raw=reader(ref);seen[path]=ref['sha256']
                if raw.lstrip().startswith((b'{',b'[')):pending.append(_json(raw))
            else:pending.extend(value.values())
        elif type(value) is list:pending.extend(value)
    p.read_budget(deadline);return seen


def _mkdir(path,*,deadline=None):
    if deadline is not None:return __import__('witness_disposal_staged_io').source_mkdir(path,deadline=deadline)
    if path.exists():p.validate_root(path);return
    p.validate_root(path.parent);io.directory(path);p.validate_root(path)


def _backup_folder(parent,*,deadline=None):
    if deadline is not None:return __import__('witness_disposal_staged_io').backup_folder(parent,deadline=deadline)
    # The existing backup container may be traversable, but not writable by other
    # users. Every new link is synced; the service/attempt leaves remain 0700.
    container=BACKUPS.parent
    if container.exists():
        observed=container.lstat()
        p.require(stat.S_ISDIR(observed.st_mode) and observed.st_uid==os.getuid()
          and not stat.S_IMODE(observed.st_mode)&0o022,'PERMISSION')
    else:
        observed=container.parent.lstat()
        p.require(stat.S_ISDIR(observed.st_mode) and observed.st_uid==os.getuid()
          and not stat.S_IMODE(observed.st_mode)&0o022,'PERMISSION')
        io.directory(container)
    if BACKUPS.exists():p.validate_root(BACKUPS)
    else:io.directory(BACKUPS)
    path=BACKUPS/parent.binding['attempt_id'];io.directory(path);p.validate_root(path);return path


def _work_inventory(path,*,deadline=None):
    if deadline is not None:
        p.read_budget(deadline);p.validate_root(path,deadline=deadline);rows=[];visited=0
        fields=lambda v:(v.st_dev,v.st_ino,v.st_mode,v.st_uid,v.st_nlink,v.st_size,v.st_mtime_ns)
        def walk(fd,prefix,depth):
            nonlocal visited
            p.read_budget(deadline);p.require(depth<=128,'LIMIT')
            with os.scandir(fd) as entries:
                while True:
                    p.read_budget(deadline)
                    try:entry=next(entries)
                    except StopIteration:break
                    visited+=1;p.require(visited<=4096,'LIMIT')
                    try:name=entry.name;name.encode('utf-8','strict')
                    except UnicodeError:raise p.ProtocolError('PATH') from None
                    p.require(name not in ('','.','..') and '/' not in name,'PATH')
                    relative=prefix+name
                    p.require(len(relative.encode('utf-8'))<=4096,'LIMIT')
                    p.read_budget(deadline);before=os.stat(name,dir_fd=fd,follow_symlinks=False)
                    directory=stat.S_ISDIR(before.st_mode)
                    p.require(before.st_uid==os.getuid() and (directory or
                      stat.S_ISREG(before.st_mode) and before.st_nlink==1 and before.st_size<=p.MAX_BYTES),'PERMISSION')
                    if not directory:p.require(len(rows)<1024,'LIMIT')
                    p.read_budget(deadline)
                    child=os.open(name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|
                      (os.O_DIRECTORY if directory else 0),dir_fd=fd)
                    try:
                        opened=os.fstat(child);p.require(fields(before)==fields(opened),'IO')
                        p.require(stat.S_ISDIR(opened.st_mode) if directory else stat.S_ISREG(opened.st_mode),'IO')
                        if directory:
                            p.require(stat.S_IMODE(opened.st_mode)==0o700,'PERMISSION')
                            walk(child,relative+'/',depth+1)
                        else:
                            sha=hashlib.sha256();size=0
                            while True:
                                p.read_budget(deadline);raw=os.read(child,min(1024*1024,p.MAX_BYTES+1-size))
                                if not raw:break
                                size+=len(raw);p.require(size<=before.st_size,'IO');sha.update(raw)
                            p.require(size==before.st_size,'IO')
                            rows.append({'path':relative,'sha256':sha.hexdigest(),
                              'device':before.st_dev,'inode':before.st_ino,'mode':stat.S_IMODE(before.st_mode)})
                        p.require(fields(opened)==fields(os.fstat(child)),'IO')
                    finally:os.close(child)
            p.read_budget(deadline)
        p.read_budget(deadline);before=path.lstat();p.read_budget(deadline)
        root=os.open(path,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW|os.O_NONBLOCK)
        try:
            p.require(fields(before)==fields(os.fstat(root)),'IO');walk(root,'',0)
            p.require(fields(before)==fields(os.fstat(root)),'IO')
        finally:os.close(root)
        rows.sort(key=lambda row:row['path'].encode('utf-8'));p.read_budget(deadline);return rows
    p.validate_root(path);rows=[]
    for directory,names,files in os.walk(path,followlinks=False):
        p.validate_root(Path(directory))
        for name in sorted(names):p.validate_root(Path(directory)/name)
        for name in sorted(files):
            item=Path(directory)/name;info=item.lstat()
            p.require(stat.S_ISREG(info.st_mode) and info.st_nlink==1
              and info.st_uid==os.getuid() and info.st_size<=p.MAX_BYTES,'PERMISSION')
            with os.fdopen(os.open(item,os.O_RDONLY|os.O_NOFOLLOW),'rb') as stream:
                opened=os.fstat(stream.fileno());raw=stream.read(p.MAX_BYTES+1);after=os.fstat(stream.fileno())
            fields=lambda s:(s.st_dev,s.st_ino,s.st_size,s.st_mtime_ns,s.st_mode,s.st_nlink)
            p.require(fields(info)==fields(opened)==fields(after) and len(raw)==info.st_size,'IO')
            rows.append({'path':str(item.relative_to(path)),'sha256':p.digest(raw),
              'device':info.st_dev,'inode':info.st_ino,'mode':stat.S_IMODE(info.st_mode)})
    p.require(len(rows)<=1024,'LIMIT');return rows


def rename_exclusive(source,destination,*,deadline=None):
    if deadline is not None:return __import__('witness_disposal_staged_io').rename_work(source,destination,deadline=deadline)
    """Darwin RENAME_EXCL prevents overwriting even an empty competing folder."""
    p.require(source.stat().st_dev==destination.parent.stat().st_dev,'PATH')
    library=ctypes.CDLL('/usr/lib/libSystem.B.dylib',use_errno=True)
    method=library.renamex_np;method.argtypes=(ctypes.c_char_p,ctypes.c_char_p,ctypes.c_uint);method.restype=ctypes.c_int
    if method(os.fsencode(source),os.fsencode(destination),4)!=0:
        error=ctypes.get_errno();raise OSError(error,os.strerror(error))
    io.sync(source.parent);io.sync(destination.parent)


class Disposal:
    def __init__(self,parent):
        # Validate the real source-minted published capability before ANY path,
        # daemon or Source operation; missing authority is an explicit refusal.
        p.require(getattr(parent,'epoch',None) not in ('prefixture','ready'),'UNSUPPORTED')
        authority=parent_module();authority.validate_parent(parent,stage='published')
        validator=getattr(authority,'validate_disposal',None);p.require(callable(validator),'UNSUPPORTED')
        p.require(validator(parent) is parent,'IDENTITY')
        self.policy=namespace.profile(parent.disposal_profile)
        self.parent=parent;self.pending=[];self.deadline=time.monotonic()+SECONDS;self.done=[];self.closed=False
        parent.guard();p.require(platform.source(deadline=self.deadline)==parent.expected_source,'SOURCE')
        self.index,self.resources,self.shutdown,self.pin,self.identifier,self.wait=replay(parent)
        self.refs=graph(parent.record,root=parent.root)
        self.before=p.canonical(parent.observer.observe())
        p.require(self.before==p.canonical(parent.before_observation),'IDENTITY')
        self.protected=frozenset(item for group in parent.expected_installed['protected']['ids'].values() for item in group)
        p.validate_resources(self.resources,protected=self.protected)
        self.daemon=io.DisposalDaemon(deadline=self.deadline)
        socket=self.policy['socket']
        p.require(self.daemon.identity==(socket['path'],socket['device'],socket['inode'],socket['uid']),'IDENTITY')
        self.folder=None;self.stopped_lifecycle=None;self.work=_work_inventory(f.WORKDIR);self.guard('all')

    def _ignore_source(self):return launch.public_source_reader('.gitignore')

    def _inspect(self,info):
        return namespace.inspect(info,resources=self.resources,expected=self.policy)

    def _publish_manifest(self,raw):
        return durable.publish(self.folder/'backup-manifest.json',raw)

    def _coverage(self,packages,changes):
        return namespace.coverage(packages,system_identifier=self.identifier,
          profile_value=self.policy,changes=changes)

    def guard(self,phase):
        parent=self.parent;parent_module().validate_parent(parent,stage='published');parent.guard()
        p.require(time.monotonic()<self.deadline and platform.source(deadline=self.deadline)==parent.expected_source,'SOURCE')
        p.require(p.canonical(parent.observer.observe())==self.before,'IDENTITY')
        ignore_policy(self._ignore_source(),platform.command('tracked',deadline=self.deadline))
        state.workers(self.wait,absent=shutdown._absent)
        for path,digest in self.refs.items():p.read_ref({'path':path,'sha256':digest},root=parent.root,limit=p.MAX_BYTES,deadline=self._capture_deadline())
        inventory=self.daemon.inventory();remaining={'containers':[],'volumes':[],'networks':[]}
        if phase=='all':remaining['containers']=[self.resources['db_container']]
        if phase in ('all','container-gone'):remaining['volumes']=[self.resources['volume']]
        if phase in ('all','container-gone','volume-gone'):remaining['networks']=[self.resources['network']]
        p.require(inventory==remaining,'IDENTITY')
        if phase=='all':
            info=self.daemon.get('/containers/'+self.resources['db_container']+'/json')
            observed=state.stopped(info,resources=self.resources,expected=self.shutdown['after'],volume_pin=self.pin['volume'])
            self._inspect(info)
            p.require(observed['created_at']==self.pin['created_at'],'IDENTITY')
            life=observed['lifecycle'];running=self.pin['running_lifecycle']
            p.require(life['started_at']==running['started_at'] and life['restart_count']==running['restart_count']
              and p._time(self.shutdown['command']['started_at'])<=p._time(life['finished_at'])
              <=p._time(self.shutdown['command']['completed_at']),'IDENTITY')
            if self.stopped_lifecycle is None:self.stopped_lifecycle=deepcopy(life)
            p.require(life==self.stopped_lifecycle,'IDENTITY')
        if phase in ('all','container-gone'):
            volume=state.volume(self.daemon.get('/volumes/'+self.resources['volume']),creation_label=parent.creation_label)
            p.require(volume==self.pin['volume'],'IDENTITY')
        if phase!='gone':
            network=state.network(self.daemon.get('/networks/'+self.resources['network']),resources=self.resources,
              peers=(self.resources['db_container'],) if phase=='all' else ())
            p.require(network==self.pin['network'],'IDENTITY')
        # All daemon containers, including unrelated/protected ones, are scanned
        # for volume references. No foreign record is persisted.
        listed=self.daemon.get('/containers/json?all=1');p.require(type(listed) is list and len(listed)<=4096,'LIMIT')
        inspected=[]
        for row in listed:
            p.require(type(row) is dict,'SHAPE');p.hex_value(row.get('Id'))
            inspected.append(self.daemon.get('/containers/'+row['Id']+'/json'))
        state.consumers(inspected,resources=self.resources,volume_pin=self.pin['volume'],
          allowed_container=self.resources['db_container'] if phase=='all' else None)

    def _capture_core(self):
        """Complete private preservation before the first delete intent."""
        bound=self._capture_deadline();self.guard('all');cid=self.resources['db_container'];limits=self.policy['limits']
        changes=state.changes(self.daemon.changes(cid));captures=[];packages=[]
        for kind,path in [('rootfs','/'),*(('archive',path) for path in state.PATHS)]:
            self.guard('all')
            output,capture=self.daemon.capture(cid,kind=kind,path=path,folder=self.folder,
              limit=min(limits['archive_bytes'],limits['total_bytes']-sum(row['bytes'] for row in captures)))
            self.guard('all')
            metadata,files=archive.inventory(output,root=path,special_members=self.policy['special_members'],deadline=bound)
            p.require(metadata['sha256']==capture['sha256'] and metadata['bytes']==capture['bytes'],'HASH')
            packages.append((metadata,files));captures.append(capture)
        integrity=self._coverage(packages,changes)
        self.guard('all')
        output,capture=self.daemon.capture(cid,kind='logs',folder=self.folder,limit=min(limits['logs_bytes'],
          limits['total_bytes']-sum(row['bytes'] for row in captures)))
        log_integrity=logs.inspect(output,deadline=bound);p.require(log_integrity['sha256']==capture['sha256'],'HASH')
        captures.append(capture)
        for kind,path in (('container-inspect',cid),('volume-inspect',self.resources['volume']),
          ('network-inspect',self.resources['network'])):
            self.guard('all')
            output,capture=self.daemon.capture(cid,kind=kind,path=path,folder=self.folder,
              limit=min(8*1024*1024,limits['total_bytes']-sum(row['bytes'] for row in captures)))
            raw=p.read_ref({'path':str(output),'sha256':capture['sha256']},root=self.folder,limit=8*1024*1024,deadline=bound)
            observed=_json(raw)
            if kind=='container-inspect':
                self._inspect(observed)
                value=state.stopped(observed,resources=self.resources,expected=self.shutdown['after'],volume_pin=self.pin['volume'])
                p.require(value['lifecycle']==self.stopped_lifecycle,'IDENTITY')
            elif kind=='volume-inspect':p.require(state.volume(observed,creation_label=self.parent.creation_label)==self.pin['volume'],'IDENTITY')
            else:p.require(state.network(observed,resources=self.resources,peers=(cid,))==self.pin['network'],'IDENTITY')
            captures.append(capture)
        p.require(sum(row['bytes'] for row in captures)<=limits['total_bytes'],'LIMIT')
        self.guard('all');p.require(state.changes(self.daemon.changes(cid))==changes,'IDENTITY')
        manifest={'version':2,'kind':'stopped-witness-full-byte-backup','captures':captures,
          'inventories':[row for row,_ in packages],'coverage':integrity,'rootfs_changes':changes,
          'log_integrity':log_integrity,
          'limits':limits,'restore_tested':False,'host_backup_custody':'existing-authorized-host-custody',
          'exclusion_claim':False,'external_daemon_exclusion_atomic':False}
        return manifest

    def _capture_deadline(self):return None

    def capture_all(self):
        manifest=self._capture_core()
        p.require(type(manifest['version']) is int and manifest['version']==2,'UNSUPPORTED')
        manifest_ref=self._publish_manifest(p.canonical(manifest))
        # Full reread of every captured byte, plus final atomically published
        # manifest, BEFORE deletion. No final-name or copied hash acceptance.
        for row in manifest['captures']:io.verify_capture(row)
        p.require(p.read_ref(manifest_ref,root=self.folder,limit=p.MAX_BYTES)==p.canonical(manifest),'HASH')
        return manifest_ref

    def run(self):
        p.require(not self.closed,'VALUE');self.closed=True
        self.folder=_backup_folder(self.parent)
        intent={'version':2,'kind':'next-ten-success-disposal','status':'INCOMPLETE','started_at':now(),
          'source':self.parent.expected_source,'binding':self.parent.binding,
          'parent_publication':self.parent.published_ref,'checkpoint':self.parent.checkpoint_ref,
          'resources':self.resources,'restore_tested':False}
        io.write(self.folder/'intent.json',p.canonical(intent));phase='all'
        try:
            manifest_ref=self.capture_all()
            for kind,after in (('container','container-gone'),('volume','volume-gone'),('network','gone')):
                self.guard(phase)
                action={'version':1,'kind':'delete-intent','resource':kind,
                  'target':state.delete_request(kind,self.resources),'started_at':now(),
                  'unknown_until_outcome':True,'backup_manifest':manifest_ref}
                io.write(self.folder/('intent-delete-'+kind+'.json'),p.canonical(action))
                self.pending.append(action)
                # A transport error is unknown, never retried/reinterpreted as
                # absence success. No later resource action follows it.
                command=self.daemon.delete(kind,self.resources)
                io.write(self.folder/('delete-response-'+kind+'.json'),p.canonical(command))
                p.require(self.daemon.absent(kind,self.resources) is True,'IDENTITY')
                self.pending.pop();self.done.append(command);phase=after;self.guard(phase)
                io.write(self.folder/('deleted-'+kind+'.json'),p.canonical(command))
            p.require(_work_inventory(f.WORKDIR)==self.work,'HASH')
            _mkdir(WORK_ARCHIVES);destination=WORK_ARCHIVES/self.parent.binding['attempt_id']
            p.require(not destination.exists() and not destination.is_symlink(),'EXISTS')
            io.write(self.folder/'intent-rename.json',p.canonical({'version':1,'kind':'rename-intent',
              'source':str(f.WORKDIR),'destination':str(destination),'started_at':now(),'unknown_until_outcome':True}))
            self.guard('gone');rename_exclusive(f.WORKDIR,destination)
            p.require(_work_inventory(destination)==self.work,'HASH');self.guard('gone')
            result={**intent,'status':'COMPLETE','completed_at':now(),'actions':self.done,
              'backup_manifest':manifest_ref,'workdir_archive':str(destination)}
            io.write(self.folder/'complete.json',p.canonical(result));return result
        except BaseException as error:
            value={**intent,'status':'INCOMPLETE','completed_at':now(),'actions':self.done,
              'unknown_actions':self.pending,'failure':type(error).__name__}
            io.write(self.folder/'incomplete.json',p.canonical(value));raise


def dispose(parent):
    if getattr(parent,'epoch',None) in ('prefixture','ready'):
        import witness_disposal_stages as stages
        return stages.dispose(stages.capture_all(stages.begin_capture(parent)))
    return Disposal(parent).run()
