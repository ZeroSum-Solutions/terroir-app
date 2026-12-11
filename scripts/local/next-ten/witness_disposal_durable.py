"""Darwin durability primitives; errors propagate and never claim power-loss proof."""
import fcntl
import os
import stat
from contextlib import contextmanager
from pathlib import Path
import witness_protocol as p

SOURCE_FILES=('scripts/local/next-ten/witness_disposal_durable.py',)


def flush(fd,*,deadline=None):
    p.read_budget(deadline);os.fsync(fd)
    p.require(hasattr(fcntl,'F_FULLFSYNC'),'UNSUPPORTED')
    p.read_budget(deadline);p.require(fcntl.fcntl(fd,fcntl.F_FULLFSYNC)==0,'IO')
    p.read_budget(deadline)


def directory(path,*,deadline=None):
    if deadline is not None:
        p.read_budget(deadline);p.validate_root(path,deadline=deadline);p.read_budget(deadline)
        fd=os.open(path,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW|os.O_NONBLOCK)
        with _owned(fd):
            before=os.fstat(fd)
            p.require(stat.S_ISDIR(before.st_mode) and before.st_uid==os.getuid()
              and stat.S_IMODE(before.st_mode)==0o700,'PERMISSION')
            flush(fd,deadline=deadline)
            p.require(_identity(before)==_identity(os.fstat(fd)),'IO')
        p.read_budget(deadline);return
    fd=os.open(path,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try:flush(fd)
    finally:os.close(fd)


def publish(path,raw,*,deadline=None):
    """Exclusive same-directory publication; a final name alone is not authority."""
    if deadline is not None:return _publish_active(path,raw,deadline)
    import ctypes
    import hashlib
    import secrets
    p.require(type(raw) is bytes and 0<len(raw)<=16*1024*1024,'LIMIT')
    p.validate_root(path.parent)
    temporary=path.parent/('.manifest-'+secrets.token_hex(16)+'.pending')
    fd=os.open(temporary,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
    with os.fdopen(fd,'wb') as stream:
        stream.write(raw);stream.flush();flush(stream.fileno())
    directory(path.parent)
    rename_exclusive(temporary,path)
    directory(path.parent)
    fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW)
    try:
        info=os.fstat(fd)
        import stat
        p.require(stat.S_ISREG(info.st_mode) and info.st_nlink==1 and info.st_uid==os.getuid()
          and stat.S_IMODE(info.st_mode)==0o600 and info.st_size==len(raw),'PERMISSION')
        with os.fdopen(fd,'rb',closefd=False) as stream:observed=stream.read(len(raw)+1)
        p.require(observed==raw,'HASH')
    finally:os.close(fd)
    return {'path':str(path),'sha256':hashlib.sha256(raw).hexdigest()}


def rename_exclusive(source,destination,*,deadline=None):
    p.read_budget(deadline)
    import ctypes
    method=ctypes.CDLL('/usr/lib/libSystem.B.dylib',use_errno=True).renamex_np
    method.argtypes=(ctypes.c_char_p,ctypes.c_char_p,ctypes.c_uint);method.restype=ctypes.c_int
    p.read_budget(deadline)
    if method(os.fsencode(source),os.fsencode(destination),4)!=0:
        error=ctypes.get_errno();raise OSError(error,os.strerror(error))
    p.read_budget(deadline)


def _identity(info):
    return (info.st_dev,info.st_ino,info.st_mode,info.st_uid,info.st_nlink)


@contextmanager
def _owned(fd):
    """One owned close; preserve both primary and close errors, never retry."""
    try:yield fd
    except BaseException as primary:
        closing,fd=fd,None
        try:os.close(closing)
        except BaseException as cleanup:
            raise BaseExceptionGroup('write and owned close failed',[primary,cleanup]) from None
        raise
    else:
        closing,fd=fd,None;os.close(closing)


def write_new(path,raw,*,deadline):
    """Fixed caller's exclusive private file; preserve incomplete bytes on error."""
    p.require(type(deadline) is float,'LIMIT');p.read_budget(deadline)
    p.require(type(raw) is bytes and len(raw)<=64*1024*1024,'LIMIT')
    p.validate_root(path.parent,deadline=deadline);p.read_budget(deadline)
    fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW|os.O_NONBLOCK,0o600)
    with _owned(fd):
        before=os.fstat(fd)
        p.require(stat.S_ISREG(before.st_mode) and before.st_nlink==1
          and before.st_uid==os.getuid() and stat.S_IMODE(before.st_mode)==0o600,'PERMISSION')
        offset=0
        while offset<len(raw):
            chunk=raw[offset:offset+1024*1024];p.read_budget(deadline);size=os.write(fd,chunk)
            p.require(type(size) is int and 0<size<=min(1024*1024,len(raw)-offset),'IO');offset+=size
        # os.write is unbuffered: no Python buffer is implicitly flushed by close.
        flush(fd,deadline=deadline)
        after=os.fstat(fd)
        p.require(_identity(before)==_identity(after) and after.st_size==len(raw),'IO')
    p.read_budget(deadline)


def _publish_active(path,raw,deadline):
    import hashlib
    import secrets
    p.read_budget(deadline)
    p.require(type(raw) is bytes and 0<len(raw)<=16*1024*1024,'LIMIT')
    p.validate_root(path.parent,deadline=deadline);p.read_budget(deadline)
    temporary=path.parent/('.manifest-'+secrets.token_hex(16)+'.pending')
    write_new(temporary,raw,deadline=deadline)
    directory(path.parent,deadline=deadline)
    rename_exclusive(temporary,path,deadline=deadline)
    directory(path.parent,deadline=deadline)
    ref={'path':str(path),'sha256':hashlib.sha256(raw).hexdigest()}
    observed=p.read_ref(ref,root=path.parent,limit=16*1024*1024,deadline=deadline)
    p.require(observed==raw,'HASH');p.read_budget(deadline);return ref
