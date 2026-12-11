"""REL_17_6 LP64 little-endian control CRC and shutdown WAL coverage."""
import struct
import witness_protocol as p

SOURCE_FILES=('scripts/local/next-ten/witness_disposal_pg.py',)
# Source: postgres/postgres tag REL_17_6, catalog/pg_control.h, catversion.h,
# common/controldata_utils.c and access/xlog_internal.h. Linux arm64 LP64 only.
CONTROL_VERSION=1700
CATALOG_VERSION=202406281
CRC_OFFSET=288


def crc32c(raw):
    p.require(type(raw) is bytes,'TYPE');value=0xffffffff
    for byte in raw:
        value^=byte
        for _ in range(8):value=(value>>1)^(0x82f63b78 if value&1 else 0)
    return value^0xffffffff


def control(raw,*,system_identifier):
    p.require(type(raw) is bytes and len(raw)==8192,'COVERAGE')
    system,version,catalog,state=struct.unpack_from('<QIII',raw)
    p.require(str(system)==system_identifier and version==CONTROL_VERSION
      and catalog==CATALOG_VERSION and state==1,'IDENTITY')
    p.require(struct.unpack_from('<I',raw,CRC_OFFSET)[0]==crc32c(raw[:CRC_OFFSET]),'HASH')
    checkpoint=struct.unpack_from('<Q',raw,32)[0];redo=struct.unpack_from('<Q',raw,40)[0]
    timeline=struct.unpack_from('<I',raw,48)[0]
    size=struct.unpack_from('<I',raw,228)[0]
    p.require(checkpoint==redo and redo>0 and timeline>0 and 1024**2<=size<=1024**3
      and size&(size-1)==0 and struct.unpack_from('<I',raw,224)[0]==8192,'PROFILE')
    p.require(not any(raw[296:]),'PROFILE')
    segment=redo//size;per=2**32//size
    filename=f'{timeline:08X}{segment//per:08X}{segment%per:08X}'
    return {'system_identifier':system_identifier,'control_version':version,'catalog_version':catalog,
      'cluster_state':'shut down','crc32c':True,'checkpoint':checkpoint,'redo':redo,
      'timeline':timeline,'wal_segment_size':size,'wal_filename':filename,'restore_tested':False}


def wal(header,*,expected,size):
    p.require(type(header) is bytes and len(header)>=40 and type(size) is int
      and size==expected['wal_segment_size'],'COVERAGE')
    magic,info,timeline,page=struct.unpack_from('<HHIQ',header)
    system,segment_size,block_size=struct.unpack_from('<QII',header,24)
    p.require(magic==0xD116 and info&2==2 and info&~15==0
      and timeline==expected['timeline'] and str(system)==expected['system_identifier']
      and segment_size==size and block_size==8192
      and page==(expected['redo']//size)*size,'IDENTITY')
    return True
