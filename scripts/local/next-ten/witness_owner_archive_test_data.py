"""Prospective TEST-ONLY daemon archive observations, never authority.

These are small synthetic files, not an image/container/backup observation.
The live caller must get identifier/argv/metadata from its genuine published
Parent. This module creates no Parent, ACK, CompletedDisposal, S or phase.
"""
import ctypes as t
import io
import struct
import tarfile
import witness_protocol as p
import witness_disposal_archive as archive
import witness_disposal_config as config
import witness_disposal_metadata as metadata
import witness_disposal_namespace as namespace
import witness_disposal_pg as pg
from witness_commands import Target

SCRIPT=b'''#!/bin/bash\n\nset -euo pipefail\n\nKEY_FILE=/etc/postgresql-custom/pgsodium_root.key\n\nif [[ ! -f "${KEY_FILE}" ]]; then\n    head -c 32 /dev/urandom | od -A n -t x1 | tr -d ' \\n' > "${KEY_FILE}"\nfi\ncat $KEY_FILE\n'''


class CheckPoint(t.Structure):
    _fields_=[('redo',t.c_uint64),('tli',t.c_uint32),('prev',t.c_uint32),('fpw',t.c_bool),
      ('wal_level',t.c_int32),('xid',t.c_uint64),*[(name,t.c_uint32) for name in
      ('oid','multi','offset','oldxid','olddb','oldmulti','oldmultidb')],('time',t.c_int64),
      ('oldcommit',t.c_uint32),('newcommit',t.c_uint32),('active',t.c_uint32)]


class Control(t.Structure):
    _fields_=[('system',t.c_uint64),('version',t.c_uint32),('catalog',t.c_uint32),('state',t.c_int32),
      ('time',t.c_int64),('checkpoint',t.c_uint64),('copy',CheckPoint),('unlogged',t.c_uint64),
      ('minimum',t.c_uint64),('min_tli',t.c_uint32),('backup_start',t.c_uint64),('backup_end',t.c_uint64),
      ('backup_required',t.c_bool),('wal_level',t.c_int32),('wal_hints',t.c_bool),
      *[(name,t.c_int32) for name in ('connections','workers','senders','prepared','locks')],
      ('track',t.c_bool),('align',t.c_uint32),('float',t.c_double),
      *[(name,t.c_uint32) for name in ('block','relseg','walblock','walsize','names','indexes','toast','large')],
      ('byval',t.c_bool),('checksums',t.c_uint32),('nonce',t.c_char*32),('crc',t.c_uint32)]


def _physical(identifier):
    Target(identifier)
    p.require(t.sizeof(CheckPoint)==88 and t.sizeof(Control)==296
        and Control.crc.offset==288,'PROFILE')
    value=Control();value.system=int(identifier);value.version=1700;value.catalog=202406281
    value.state=1;value.checkpoint=value.copy.redo=0x1000028;value.copy.tli=1
    value.walsize=1024**2;value.walblock=8192
    control=bytearray(8192);control[:t.sizeof(value)]=bytes(value)
    struct.pack_into('<I',control,Control.crc.offset,pg.crc32c(bytes(control[:Control.crc.offset])))
    wal=bytearray(1024**2);struct.pack_into('<HHIQ',wal,0,0xD116,2,1,0x1000000)
    struct.pack_into('<QII',wal,24,int(identifier),len(wal),8192)
    facts=pg.control(bytes(control),system_identifier=identifier)
    pg.wal(bytes(wal[:40]),expected=facts,size=len(wal))
    return bytes(control),bytes(wal),facts['wal_filename']


def _tar(entries):
    raw=io.BytesIO()
    with tarfile.open(fileobj=raw,mode='w',format=tarfile.USTAR_FORMAT) as output:
        for name,body in entries:
            row=tarfile.TarInfo(name);row.mode=0o700;row.uid=row.gid=70;row.mtime=1700000000
            if body is None:row.type=tarfile.DIRTYPE;output.addfile(row)
            else:row.size=len(body);output.addfile(row,io.BytesIO(body))
    return raw.getvalue()


def physical_raws(*,identifier,expected_argv,final_metadata):
    """Pure external observation data; real parse/hash/control/WAL checks run.

    Production callers/validators are not replaced. Five fixed paths correspond
    to rootfs, PGDATA and the three daemon-managed overlays.
    """
    vault=metadata.parse(p.canonical(final_metadata),expected_target=Target(identifier))['vault']
    p.require(p.digest(SCRIPT)==namespace.PG_SCRIPT_SHA,'HASH')
    runtime=vault['runtime'];p.require(runtime['source']=='configuration file'
        and runtime['sourcefile']=='/etc/postgresql/postgresql.conf','UNSUPPORTED')
    p.require(type(runtime['sourceline']) is int and 1<=runtime['sourceline']<=1000,'LIMIT')
    configuration=(b'# synthetic line\n'*(runtime['sourceline']-1)
        +b"vault.getkey_script = '"+namespace.PG_SCRIPT.encode()+b"'\n"
        +b"data_directory = '/var/lib/postgresql/data'\n"
        +b"hba_file = '/etc/postgresql/pg_hba.conf'\n")
    opts=config.opts_bytes(expected_argv)
    control,wal,filename=_physical(identifier)
    dirs=('etc','etc/postgresql','etc/postgresql-custom','usr','usr/lib','usr/lib/postgresql',
        'usr/lib/postgresql/bin','var','var/lib','var/lib/postgresql','var/lib/postgresql/data')
    root=[('.',None),*((name,None) for name in dirs),
        ('etc/postgresql/postgresql.conf',configuration),('etc/postgresql/pg_hba.conf',b'# synthetic HBA\n'),
        ('etc/postgresql-custom/pgsodium_root.key',b'a'*64),
        (namespace.PG_SCRIPT.lstrip('/'),SCRIPT),('etc/hosts',b'STALE UNDERLAY'),
        ('var/lib/postgresql/data/PG_VERSION',b'STALE UNDERLAY')]
    cluster=[('data',None),*((f'data/{name}',None) for name in archive.CLUSTER_DIRS),
        ('data/global/pg_control',control),('data/PG_VERSION',b'17\n'),
        ('data/postmaster.opts',opts),('data/postgresql.auto.conf',b''),
        ('data/pg_wal/'+filename,wal)]
    return (_tar(root),_tar(cluster),_tar([('hosts',b'127.0.0.1 localhost\n')]),
        _tar([('hostname',b'synthetic\n')]),_tar([('resolv.conf',b'nameserver 127.0.0.1\n')]))
