"""Bounded Docker multiplex inspection; retained payload is never printed."""
import hashlib
import os
from pathlib import Path
import struct
import witness_protocol as p
from witness_disposal_archive import private_file,_fields,_open

SOURCE_FILES=('scripts/local/next-ten/witness_disposal_logs.py',)
MAX_FRAME=16*1024*1024
MAX_LOG=1024*1024*1024


def inspect(path,*,deadline=None):
    p.read_budget(deadline);before=private_file(path,allow_empty=True,deadline=deadline);p.require(before.st_size<=MAX_LOG,'LIMIT')
    frames=0;counts={1:0,2:0};digest=hashlib.sha256()
    with _open(path,before,deadline) as stream:
        p.require(_fields(os.fstat(stream.fileno()),deadline=deadline)==_fields(before),'IO')
        while True:
            p.read_budget(deadline);head=stream.read(8)
            if not head:break
            p.require(len(head)==8 and head[0] in counts and head[1:4]==b'\0'*3,'LOG_FRAMING')
            size=struct.unpack('>I',head[4:])[0];p.require(size<=MAX_FRAME,'LIMIT')
            digest.update(head);remaining=size
            while remaining:
                p.read_budget(deadline);block=stream.read(min(65536,remaining));p.require(block,'LOG_FRAMING')
                digest.update(block);remaining-=len(block)
            frames+=1;p.require(frames<=1000000,'LIMIT');counts[head[0]]+=size
        p.require(_fields(os.fstat(stream.fileno()),deadline=deadline)==_fields(before),'IO')
    p.read_budget(deadline)
    return {'bytes':before.st_size,'sha256':digest.hexdigest(),'frames':frames,
            'stdout_bytes':counts[1],'stderr_bytes':counts[2],'format':'docker-multiplex'}
