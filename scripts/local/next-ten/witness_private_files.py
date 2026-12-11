"""Fixed private Ready descriptor reads; no custody, effects or alternate paths."""
import os
import stat
import witness_protocol as p
import witness_profile as f
import witness_parent_store as store

SOURCE_FILES=('scripts/local/next-ten/witness_private_files.py',)


def _readonly_record(value,*,deadline=None):
    store.budget(deadline);p.exact(value,('dev','ino','sha256'))
    import completion_lifetime as lifetime
    import witness_broker_quarantine as q
    path=q.location(f.ROOT).parent/lifetime.READONLY_NAME
    info=path.lstat();p.require(stat.S_ISREG(info.st_mode) and info.st_nlink==1
        and stat.S_IMODE(info.st_mode)==0o600 and info.st_uid==os.getuid()
        and (info.st_dev,info.st_ino)==(value['dev'],value['ino']),'IDENTITY')
    store.budget(deadline)
    with os.fdopen(os.open(path,os.O_RDONLY|os.O_NOFOLLOW|(os.O_NONBLOCK if deadline is not None else 0)),'rb') as stream:
        opened=os.fstat(stream.fileno());p.require(stat.S_ISREG(opened.st_mode) and opened.st_nlink==1
            and stat.S_IMODE(opened.st_mode)==0o600 and opened.st_uid==os.getuid()
            and (opened.st_dev,opened.st_ino)==(value['dev'],value['ino']),'IDENTITY')
        store.budget(deadline);raw=stream.read(4097)
    after=path.lstat()
    p.require((opened.st_dev,opened.st_ino)==(after.st_dev,after.st_ino)==(info.st_dev,info.st_ino)
        and len(raw)<=4096 and p.digest(raw)==value['sha256'],'HASH');store.budget(deadline)


def _child_marker(expected,*,deadline=None):
    """Read only the fixed live preparation marker through its pinned directory."""
    store.budget(deadline);p.exact(expected,('dev','ino','directory_dev','directory_ino','sha256'))
    for key in ('dev','ino','directory_dev','directory_ino'):p.integer(expected[key],1)
    p.hex_value(expected['sha256'])
    import witness_broker_quarantine as q
    path=q.location(f.ROOT);directory=path.parent
    before=directory.lstat()
    p.require(stat.S_ISDIR(before.st_mode) and before.st_uid==os.getuid()
        and stat.S_IMODE(before.st_mode)==0o700 and (before.st_dev,before.st_ino)==
        (expected['directory_dev'],expected['directory_ino']),'IDENTITY')
    store.budget(deadline);fd=os.open(directory,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try:
        opened=os.fstat(fd)
        p.require((opened.st_dev,opened.st_ino)==(before.st_dev,before.st_ino),'IDENTITY')
        store.budget(deadline);marker=os.open(path.name,os.O_RDONLY|os.O_NOFOLLOW|(os.O_NONBLOCK if deadline is not None else 0),dir_fd=fd)
        with os.fdopen(marker,'rb') as stream:
            info=os.fstat(stream.fileno());p.require(stat.S_ISREG(info.st_mode) and info.st_nlink==1
                and info.st_uid==os.getuid() and stat.S_IMODE(info.st_mode)==0o600
                and (info.st_dev,info.st_ino)==(expected['dev'],expected['ino']),'IDENTITY')
            store.budget(deadline);raw=stream.read(4097)
        after=os.stat(path.name,dir_fd=fd,follow_symlinks=False)
        p.require(stat.S_ISREG(info.st_mode) and info.st_nlink==1 and info.st_uid==os.getuid()
            and stat.S_IMODE(info.st_mode)==0o600 and (info.st_dev,info.st_ino)==
            (after.st_dev,after.st_ino)==(expected['dev'],expected['ino'])
            and len(raw)<=4096 and p.digest(raw)==expected['sha256'],'BINDING')
        store.budget(deadline);final=directory.lstat()
        p.require((final.st_dev,final.st_ino)==(opened.st_dev,opened.st_ino),'IDENTITY');store.budget(deadline)
    finally:os.close(fd)


def _binding(c,*,expected=None,deadline=None):
    """Retain identity as well as bytes across preparation and child handoff."""
    store.budget(deadline);path=c.types.SCHEMA_BINDING
    p.require(path.is_absolute() and path.is_relative_to(c.GOAL) and '..' not in path.parts,'PATH')
    for parent in path.parents:
        store.budget(deadline);p.require(not parent.is_symlink() and parent.is_dir(),'PATH')
    store.budget(deadline);before=path.lstat();store.budget(deadline)
    p.require(stat.S_ISREG(before.st_mode) and before.st_nlink==1
        and before.st_uid==os.getuid() and stat.S_IMODE(before.st_mode)==0o600,'IDENTITY')
    identity={'dev':before.st_dev,'ino':before.st_ino}
    if expected is not None:
        p.exact(expected,('dev','ino'))
        for name in ('dev','ino'):p.integer(expected[name],1)
        p.require(identity==expected,'IDENTITY')
    store.budget(deadline)
    with os.fdopen(os.open(path,os.O_RDONLY|os.O_NOFOLLOW|(os.O_NONBLOCK if deadline is not None else 0)),'rb') as stream:
        opened=os.fstat(stream.fileno())
        p.require((opened.st_dev,opened.st_ino)==(before.st_dev,before.st_ino)
            and stat.S_ISREG(opened.st_mode) and opened.st_nlink==1
            and opened.st_uid==os.getuid() and stat.S_IMODE(opened.st_mode)==0o600,'IDENTITY')
        store.budget(deadline);raw=stream.read(1024*1024+1);final=os.fstat(stream.fileno())
        p.require(len(raw)<=1024*1024 and (opened.st_dev,opened.st_ino,opened.st_size,opened.st_mtime_ns)
            ==(final.st_dev,final.st_ino,final.st_size,final.st_mtime_ns),'IDENTITY')
    after=path.lstat()
    p.require(stat.S_ISREG(after.st_mode) and after.st_nlink==1
        and after.st_uid==os.getuid() and stat.S_IMODE(after.st_mode)==0o600
        and (after.st_dev,after.st_ino)==(before.st_dev,before.st_ino),'IDENTITY')
    store.budget(deadline);return raw,identity
