"""One fixed external BackupRoot mapping to this test's owned private tree.

Source paths/refs/predicates remain unchanged. Actual file descriptors, bytes,
inodes, exclusive installs and fsyncs operate on owned temporary files. No real
BackupRoot file is opened, created, read, removed or adopted by this model.
"""
from contextlib import contextmanager,ExitStack
import ctypes
import os
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
import witness_disposal as disposal
import witness_protocol as p


@contextmanager
def backup_namespace(fixture):
    source=disposal.BACKUPS;target=fixture.base/'.tmp/backup-model'
    p.require(source==Path.home()/'.terroir-local/next-ten-witness-backups','SOURCE')
    p.validate_root(target)
    def mapped(value):
        if not isinstance(value,(str,bytes,Path)):return value
        path=Path(os.fsdecode(value))
        if path==source or path.is_relative_to(source):
            result=target/path.relative_to(source)
            return os.fsencode(result) if isinstance(value,bytes) else str(result)
        if path in source.parents and path!=Path('/'):
            # Fixed ancestor metadata belongs to the same external namespace
            # model; never inspect the user's real BackupRoot ancestry.
            return os.fsencode(fixture.base) if isinstance(value,bytes) else str(fixture.base)
        return value
    actual_open,actual_stat,actual_lstat,actual_mkdir=os.open,os.stat,os.lstat,os.mkdir
    actual_scandir,actual_statvfs=os.scandir,os.statvfs
    actual_cdll=ctypes.CDLL
    class Rename:
        def __init__(self,actual):self.actual=actual
        def __call__(self,left,right,flags):return self.actual(mapped(left),mapped(right),flags)
        def __setattr__(self,name,value):
            if name in ('argtypes','restype'):setattr(self.actual,name,value)
            else:object.__setattr__(self,name,value)
    class Library:
        def __init__(self,actual):self.actual=actual
        def __getattr__(self,name):
            value=getattr(self.actual,name)
            return Rename(value) if name=='renamex_np' else value
    def library(name,*args,**kwargs):
        actual=actual_cdll(name,*args,**kwargs)
        return Library(actual) if name=='/usr/lib/libSystem.B.dylib' else actual
    def space(path):
        if mapped(path)!=path or Path(path)==target:
            return SimpleNamespace(f_bavail=4*1024**2,f_frsize=4096)
        return actual_statvfs(path)
    with ExitStack() as stack:
        stack.enter_context(patch.object(os,'open',side_effect=lambda path,*a,**kw:actual_open(mapped(path),*a,**kw)))
        stack.enter_context(patch.object(os,'stat',side_effect=lambda path,*a,**kw:actual_stat(mapped(path),*a,**kw)))
        stack.enter_context(patch.object(os,'lstat',side_effect=lambda path,*a,**kw:actual_lstat(mapped(path),*a,**kw)))
        stack.enter_context(patch.object(os,'mkdir',side_effect=lambda path,*a,**kw:actual_mkdir(mapped(path),*a,**kw)))
        stack.enter_context(patch.object(os,'scandir',side_effect=lambda path:actual_scandir(mapped(path))))
        stack.enter_context(patch.object(os,'statvfs',side_effect=space))
        stack.enter_context(patch.object(ctypes,'CDLL',side_effect=library))
        yield target
