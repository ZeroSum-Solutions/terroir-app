"""Stopped archive integrity/coverage checks. Never extracts or restores files."""
import hashlib
import base64
import os
from pathlib import Path,PurePosixPath
from collections.abc import Mapping
import posixpath
import re
import stat
import struct
import tarfile
import witness_protocol as p
import witness_disposal_pg as pg
from witness_disposal_state import PATHS

SOURCE_FILES=('scripts/local/next-ten/witness_disposal_archive.py',*pg.SOURCE_FILES)
MAX_BYTES=16*1024**3
MAX_MEMBERS=200000
MAX_TEXT=1024*1024
MAX_INVENTORY_BYTES=8*1024*1024
PAX_KEYS={'path','linkpath','size','uid','gid','uname','gname','mtime','atime','ctime'}
# PostgreSQL REL_17_6 control/CRC/WAL predicates live in witness_disposal_pg.
# Validation of retained bytes does not establish restoration behavior.
CLUSTER_DIRS=('base','global','pg_commit_ts','pg_dynshmem','pg_logical','pg_multixact',
 'pg_notify','pg_replslot','pg_serial','pg_snapshots','pg_stat','pg_stat_tmp',
 'pg_subtrans','pg_tblspc','pg_twophase','pg_wal','pg_xact')


def private_file(path,*,allow_empty=False,deadline=None):
    p.read_budget(deadline);p.require(isinstance(path,Path),'PATH')
    if deadline is not None:p.validate_root(path.parent,deadline=deadline)
    p.read_budget(deadline);info=path.lstat()
    p.require(stat.S_ISREG(info.st_mode) and info.st_nlink==1 and info.st_uid==os.getuid()
      and stat.S_IMODE(info.st_mode)==0o600 and (0 if allow_empty else 1)<=info.st_size<=MAX_BYTES,'PERMISSION')
    p.read_budget(deadline);return info


def _fields(info,*,deadline=None):
    if deadline is not None:p.require(stat.S_ISREG(info.st_mode) and info.st_uid==os.getuid(),'PERMISSION')
    return (info.st_dev,info.st_ino,info.st_mode,info.st_nlink,info.st_size,info.st_mtime_ns)


class _ArchiveReader:
    """Fixed retained-archive operations, all using the original read budget."""
    def __init__(self,raw,deadline):self.raw,self.deadline=raw,deadline
    def read(self,size=-1):
        p.read_budget(self.deadline)
        p.require(type(size) is int and 0<=size<=1024*1024,'LIMIT')
        return self.raw.read(size)
    def seek(self,*args):p.read_budget(self.deadline);return self.raw.seek(*args)
    def tell(self):p.read_budget(self.deadline);return self.raw.tell()
    def fileno(self):return self.raw.fileno()


def _open(path,before,deadline):
    p.read_budget(deadline)
    fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|(os.O_NONBLOCK if deadline is not None else 0))
    try:
        info=os.fstat(fd)
        p.require(stat.S_ISREG(info.st_mode) and info.st_uid==os.getuid() and _fields(info)==_fields(before),'IO')
        raw=os.fdopen(fd,'rb',buffering=0 if deadline is not None else -1)
    except BaseException:os.close(fd);raise
    return raw


def _logical(name,root):
    p.require(type(name) is str and name and not name.startswith('/') and '\\' not in name
      and '\x00' not in name and '..' not in name.split('/'),'PATH')
    name=name.removeprefix('./').rstrip('/')
    if root=='/':
        if name in ('','.'):return '/'
        p.require(all(part not in ('','.','..') for part in name.split('/')),'PATH')
        return '/'+name
    p.require(all(part not in ('','.','..') for part in name.split('/')),'PATH')
    prefix=PurePosixPath(root).name
    p.require(name==prefix or name.startswith(prefix+'/'),'COVERAGE')
    suffix=name[len(prefix):]
    return root+suffix


def _link(path,target,hard):
    p.require(type(target) is str and target and '\\' not in target and '\x00' not in target,'PATH')
    if hard:
        # Docker/Go tar hardlinks are archive-root relative, never host paths.
        p.require(not target.startswith('/'),'PATH')
        return target
    return posixpath.normpath(target if target.startswith('/') else posixpath.join(posixpath.dirname(path),target))


def traversed_link(row):
    """Reject ambiguous parent components only for a link we actually follow.

    Lexical '..' elimination is not filesystem traversal when an earlier
    component is itself a symlink. Passive archive members remain verbatim.
    """
    p.require(type(row) is dict and row.get('kind')=='symlink','COVERAGE')
    text=row.get('link_text')
    p.require(type(text) is str and text and '..' not in text.split('/'),'COVERAGE')
    return row['link']


def _pax_records(raw):
    p.require(len(raw)<=MAX_TEXT,'LIMIT');offset=0;seen={}
    while offset<len(raw):
        end=raw.find(b' ',offset);p.require(offset<end<offset+16,'ARCHIVE_INVALID')
        prefix=raw[offset:end];p.require(prefix.isdigit(),'ARCHIVE_INVALID')
        size=int(prefix);p.require(size>len(prefix)+3 and offset+size<=len(raw),'ARCHIVE_INVALID')
        record=raw[end+1:offset+size];p.require(record.endswith(b'\n') and b'=' in record,'ARCHIVE_INVALID')
        key=record.split(b'=',1)[0]
        p.require(re.fullmatch(rb'[A-Za-z0-9_.-]+',key) is not None,'ARCHIVE_INVALID')
        key=key.decode('ascii');p.require(key not in seen,'ARCHIVE_INVALID');seen[key]=record.split(b'=',1)[1][:-1]
        p.require(key in PAX_KEYS or key.startswith('SCHILY.xattr.'),'COVERAGE');offset+=size
    p.require(offset==len(raw),'ARCHIVE_INVALID')
    return seen


def _structure(raw,total):
    """No global PAX/GNU extension can disappear in tarfile's cooked view."""
    offset=0;pending=None
    while True:
        raw.seek(offset);block=raw.read(512);p.require(len(block)==512,'IO')
        if block==b'\0'*512:
            p.require(pending is None and raw.read(512)==b'\0'*512,'IO')
            remaining=total-offset-1024;p.require(0<=remaining<=1024*1024 and remaining%512==0,'LIMIT')
            while data:=raw.read(65536):p.require(not any(data),'IO')
            return
        header=tarfile.TarInfo.frombuf(block,'utf-8','strict')
        p.require(header.type not in (tarfile.XGLTYPE,tarfile.GNUTYPE_SPARSE,tarfile.GNUTYPE_LONGNAME,tarfile.GNUTYPE_LONGLINK),'COVERAGE')
        p.integer(header.size,0,MAX_BYTES)
        size=header.size
        if header.type==tarfile.XHDTYPE:
            p.require(pending is None and header.size<=MAX_TEXT,'COVERAGE');pending=_pax_records(raw.read(header.size))
        else:
            if pending is not None and 'size' in pending:
                p.require(pending['size'].isdigit(),'ARCHIVE_INVALID');size=int(pending['size']);p.integer(size,0,MAX_BYTES)
            pending=None
        padded=((size+511)//512)*512
        raw.seek(offset+512+size);p.require(raw.read(padded-size)==b'\0'*(padded-size),'IO')
        offset+=512+padded;p.require(offset+1024<=total,'IO')


def _pax_inventory(values):
    result={}
    for key,value in values.items():
        p.require(key in PAX_KEYS or key.startswith('SCHILY.xattr.'),'COVERAGE')
        p.require(type(value) is str,'TYPE')
        result[key]=({'base64':base64.b64encode(value.encode('utf-8','surrogateescape')).decode('ascii')}
          if key.startswith('SCHILY.xattr.') else value)
    return result


def inventory(path,*,root,special_members=(),deadline=None):
    p.read_budget(deadline);p.require(root in ('/',*PATHS),'UNSUPPORTED');before=private_file(path,deadline=deadline);result=[];index={};end=0;inventory_bytes=0
    digest=hashlib.sha256()
    with _open(path,before,deadline) as file:
        raw=_ArchiveReader(file,deadline) if deadline is not None else file
        p.require(_fields(os.fstat(raw.fileno()),deadline=deadline)==_fields(before),'IO')
        while block:=raw.read(1024*1024):digest.update(block)
        raw.seek(0)
        try:
            _structure(raw,before.st_size);raw.seek(0)
            with tarfile.open(fileobj=raw,mode='r:',errorlevel=2) as archive:
                seen={}
                members=iter(archive)
                while True:
                    p.read_budget(deadline)
                    try:member=next(members)
                    except StopIteration:break
                    p.require(len(result)<MAX_MEMBERS and not member.issparse(),'LIMIT')
                    name=_logical(member.name,root);p.require(name not in seen,'PATH')
                    special=member.ischr() or member.isblk() or member.isfifo()
                    if special:
                        kind='character' if member.ischr() else 'block' if member.isblk() else 'fifo'
                        expected={'path':name,'kind':kind,'uid':member.uid,'gid':member.gid,
                          'mode':member.mode,'major':member.devmajor,'minor':member.devminor}
                        p.require(root=='/' and any(name==prefix or name.startswith(prefix+'/')
                          for prefix in ('/dev','/proc','/sys')) and expected in special_members,'COVERAGE')
                    p.require(member.isdir() or member.isfile() or member.issym() or member.islnk() or special,'COVERAGE')
                    p.integer(member.uid,0,2**32-1);p.integer(member.gid,0,2**32-1)
                    p.integer(member.mode,0,0o7777);p.integer(member.size,0,MAX_BYTES)
                    p.require(member.isfile() or member.size==0,'COVERAGE')
                    kind=kind if special else 'file' if member.isfile() else 'directory' if member.isdir() else 'symlink' if member.issym() else 'hardlink'
                    row={'path':name,'kind':kind,'uid':member.uid,'gid':member.gid,'mode':member.mode,
                      'size':member.size,'mtime':member.mtime,'link':None,'link_text':None,'sha256':None,
                      'pax':_pax_inventory(member.pax_headers)}
                    if special:row.update(major=member.devmajor,minor=member.devminor)
                    p.json_value(row['mtime'])
                    if kind=='file':
                        file=archive.extractfile(member);p.require(file is not None,'IO')
                        sha=hashlib.sha256();size=0
                        with file:
                            while True:
                                p.read_budget(deadline);data=file.read(1024*1024)
                                if not data:break
                                size+=len(data);p.require(size<=member.size,'IO');sha.update(data)
                        p.require(size==member.size,'IO');row['sha256']=sha.hexdigest()
                        index[name]={'offset':member.offset_data,'size':member.size,'sha256':row['sha256']}
                    elif kind in ('symlink','hardlink'):
                        row['link_text']=member.linkname
                        row['link']=_link(name,member.linkname,kind=='hardlink')
                        if kind=='hardlink':
                            row['link']=_logical(row['link'],root)
                            p.require(row['link']!=name and row['link'] in seen
                              and seen[row['link']]['kind'] in ('file','hardlink'),'COVERAGE')
                    inventory_bytes+=len(p.canonical(row))
                    p.require(inventory_bytes<=MAX_INVENTORY_BYTES,'LIMIT')
                    seen[name]=row;result.append(row)
                    padded=member.offset_data+((member.size+511)//512)*512
                    p.require(padded<=before.st_size,'IO');end=max(end,padded)
                    if member.isfile() and member.size%512:
                        raw.seek(member.offset_data+member.size)
                        p.require(raw.read(512-member.size%512)==b'\0'*(512-member.size%512),'IO')
                raw.seek(end);remaining=before.st_size-end
                p.require(remaining>=1024 and remaining%512==0,'IO')
                while block:=raw.read(1024*1024):p.require(not any(block),'IO')
        except p.ProtocolError:
            if deadline is not None:raise
            raise p.ProtocolError('ARCHIVE_INVALID') from None
        except (tarfile.TarError,EOFError,UnicodeError,OSError,ValueError):
            raise p.ProtocolError('ARCHIVE_INVALID') from None
        p.require(_fields(os.fstat(raw.fileno()),deadline=deadline)==_fields(before),'IO')
    p.read_budget(deadline)
    return {'path':str(path),'sha256':digest.hexdigest(),'bytes':before.st_size,
            'root':root,'members':result},ArchivedFiles(path,_fields(before),index,deadline=deadline)


class ArchivedFiles(Mapping):
    """Lazy disk-backed input reader: no PGDATA file bodies retained in RAM."""
    def __init__(self,path,identity,index,*,deadline=None):
        self.path,self.identity,self.index,self.deadline=path,identity,index,deadline
    def __iter__(self):return iter(self.index)
    def __len__(self):return len(self.index)
    def read_selected(self,name,*,limit):
        """Full bytes ONLY for a bounded Source-selected config dependency."""
        p.read_budget(self.deadline);p.integer(limit,0,8*1024**2)
        if name not in self.index:raise KeyError(name)
        member=self.index[name]
        p.integer(member['offset'],0,self.identity[4]);p.hex_value(member['sha256'])
        p.require(type(member['size']) is int and 0<=member['size']<=limit,'LIMIT')
        p.require(member['offset']+member['size']<=self.identity[4],'LIMIT')
        return self._read(name,member['size'])

    def __getitem__(self,name):
        p.read_budget(self.deadline)
        if name not in self.index:raise KeyError(name)
        size=self.index[name]['size']
        return self._read(name,size if size<=MAX_TEXT else 40)
    def _read(self,name,limit):
        p.read_budget(self.deadline);member=self.index[name];before=private_file(self.path,deadline=self.deadline)
        p.require(_fields(before)==self.identity,'IO')
        digest=hashlib.sha256();remaining=member['size'];retained=bytearray()
        with _open(self.path,before,self.deadline) as raw:
            p.require(_fields(os.fstat(raw.fileno()),deadline=self.deadline)==self.identity,'IO')
            p.read_budget(self.deadline);raw.seek(member['offset'])
            while remaining:
                p.read_budget(self.deadline);block=raw.read(min(1024*1024,remaining));p.require(block,'IO')
                remaining-=len(block);digest.update(block)
                retained.extend(block[:max(0,limit-len(retained))])
            p.require(_fields(os.fstat(raw.fileno()),deadline=self.deadline)==self.identity,'IO')
        p.require(digest.hexdigest()==member['sha256'],'HASH');p.read_budget(self.deadline);return bytes(retained)


def _target(path,rows,*,seen=None):
    seen=set() if seen is None else seen
    p.require(path not in seen and path in rows,'COVERAGE');seen.add(path)
    row=rows[path]
    return _target(row['link'],rows,seen=seen) if row['kind'] in ('symlink','hardlink') else row


def _active(line):
    """Strip comments without silently treating quoted # as a comment."""
    quoted=False;out=[];i=0
    while i<len(line):
        ch=line[i]
        if ch=='\\':raise p.ProtocolError('CONFIG_SYNTAX')
        if ch=="'":
            if quoted and i+1<len(line) and line[i+1]=="'":out.extend((ch,ch));i+=2;continue
            quoted=not quoted
        if ch=='#' and not quoted:break
        out.append(ch);i+=1
    p.require(not quoted,'CONFIG_SYNTAX');return ''.join(out).strip()


def coverage(packages,*,system_identifier,profile_value,changes):
    """Explicit full-byte route; old four-root semantics are not a fallback."""
    import witness_disposal_namespace as namespace
    return namespace.coverage(packages,system_identifier=system_identifier,
      profile_value=profile_value,changes=changes)
