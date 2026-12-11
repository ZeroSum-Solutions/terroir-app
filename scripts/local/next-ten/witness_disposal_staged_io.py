"""Fixed staged sidecar/leaf IO; never an input-selected path or live cap."""
import json
import os
from pathlib import Path
import stat
import witness_protocol as p
import witness_disposal_staged_contract as contract

SOURCE_FILES=('scripts/local/next-ten/witness_disposal_staged_io.py',*contract.SOURCE_FILES)


def _json(raw):
    try:value=json.loads(raw,object_pairs_hook=p._pairs,parse_constant=p._nonfinite)
    except (ValueError,UnicodeError,RecursionError):raise p.ProtocolError('VALUE') from None
    p.require(p.canonical(value)==raw,'HASH');return value


def expected(session):
    return dict(binding=session.parent.binding,epoch=session.parent.epoch,
      policy_sha256=session.source_policy_sha,workdir=str(__import__('witness_disposal').f.WORKDIR),
      destination=str(session.destination))


def prepare(session):
    import witness_disposal as legacy
    bound=session.deadline;p.read_budget(bound)
    # Derivation itself did no filesystem IO and creates/adopts no destination.
    session.destination=legacy.WORK_ARCHIVES/session.parent.binding['attempt_id']
    folder=session.folder;work=legacy.f.WORKDIR;destination=session.destination
    p.validate_root(folder,deadline=bound);p.validate_root(work,deadline=bound)
    p.read_budget(bound)
    current=destination.parent
    while True:
        p.read_budget(bound)
        try:info=current.lstat()
        except FileNotFoundError:pass
        else:p.require(stat.S_ISDIR(info.st_mode) and not stat.S_ISLNK(info.st_mode),'PATH')
        if current==current.parent:break
        current=current.parent
    p.read_budget(bound)
    try:destination.lstat()
    except FileNotFoundError:pass
    else:raise p.ProtocolError('EXISTS')
    for left,right in ((folder,work),(folder,destination)):
        p.read_budget(bound)
        p.require(not left.is_relative_to(right) and not right.is_relative_to(left),'PATH')
    data=dict(version=1,kind='next-ten-staged-work-inventory',inventory=session.work,**expected(session))
    raw=contract.encode_work(data,**expected(session));session._space(len(raw))
    session.work_ref={'path':str(folder/'work-inventory.json'),'sha256':p.digest(raw)}
    legacy.io.write(folder/'work-inventory.json',raw,deadline=bound)
    p.require(p.read_ref(session.work_ref,root=folder,limit=contract.MAX_WORK_BYTES,deadline=bound)==raw,'HASH')
    p.read_budget(bound)


def read_work(folder,reference,*,expected_values,deadline):
    p.read_budget(deadline);p.validate_record('ArtifactRef',reference)
    p.require(reference['path']==str(folder/'work-inventory.json'),'PATH')
    raw=p.read_ref(reference,root=folder,limit=contract.MAX_WORK_BYTES,deadline=deadline)
    value=contract.validate_work(_json(raw),**expected_values)
    p.read_budget(deadline);return value


def check_leaves(folder,*,phase,deleted,deadline):
    p.read_budget(deadline);p.validate_root(folder,deadline=deadline)
    allowed=contract.leaves(phase,deleted=deleted);seen=set()
    p.read_budget(deadline)
    fd=os.open(folder,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW|os.O_NONBLOCK)
    try:
        opened=os.fstat(fd);p.require(stat.S_ISDIR(opened.st_mode),'PERMISSION')
        with os.scandir(fd) as entries:
            while True:
                p.read_budget(deadline)
                try:entry=next(entries)
                except StopIteration:break
                name=entry.name;p.require(name in allowed and name not in seen,'PATH');seen.add(name)
                p.read_budget(deadline);info=os.stat(name,dir_fd=fd,follow_symlinks=False)
                p.require(stat.S_ISREG(info.st_mode) and info.st_nlink==1
                  and info.st_uid==os.getuid() and stat.S_IMODE(info.st_mode)==0o600,'PERMISSION')
        p.require(seen==allowed,'PATH')
        after=os.fstat(fd);p.require((opened.st_dev,opened.st_ino)==(after.st_dev,after.st_ino),'IDENTITY')
    finally:os.close(fd)
    p.read_budget(deadline)


def source_mkdir(path,*,deadline):
    import witness_disposal as legacy
    p.read_budget(deadline);p.require(path==legacy.WORK_ARCHIVES,'PATH')
    try:info=path.lstat()
    except FileNotFoundError:legacy.io.directory(path,deadline=deadline)
    else:p.require(stat.S_ISDIR(info.st_mode) and not stat.S_ISLNK(info.st_mode),'PATH')
    p.validate_root(path,deadline=deadline);p.read_budget(deadline)


def backup_folder(parent,*,deadline):
    import witness_disposal as legacy
    p.read_budget(deadline);container=legacy.BACKUPS.parent
    p.read_budget(deadline)
    try:info=container.lstat()
    except FileNotFoundError:legacy.io.directory(container,deadline=deadline)
    else:p.require(stat.S_ISDIR(info.st_mode) and info.st_uid==os.getuid()
      and not stat.S_IMODE(info.st_mode)&0o022,'PERMISSION')
    p.read_budget(deadline)
    try:legacy.BACKUPS.lstat()
    except FileNotFoundError:legacy.io.directory(legacy.BACKUPS,deadline=deadline)
    p.validate_root(legacy.BACKUPS,deadline=deadline)
    path=legacy.BACKUPS/parent.binding['attempt_id']
    legacy.io.directory(path,deadline=deadline);p.validate_root(path,deadline=deadline);return path


def rename_work(source,destination,*,deadline):
    import witness_disposal as legacy
    p.read_budget(deadline)
    p.require(source==legacy.f.WORKDIR and destination.parent==legacy.WORK_ARCHIVES,'PATH')
    p.read_budget(deadline);left=source.stat();p.read_budget(deadline);right=destination.parent.stat()
    p.require(left.st_dev==right.st_dev,'PATH')
    legacy.durable.rename_exclusive(source,destination,deadline=deadline)
    legacy.io.sync(source.parent,deadline=deadline);legacy.io.sync(destination.parent,deadline=deadline)
    p.read_budget(deadline)
