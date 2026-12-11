"""Independent LP64 C-layout model plus CRC vectors; no database files read."""
import ctypes as t
import struct
import unittest
import witness_disposal_pg as pg
import witness_protocol as p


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


def control():
    value=Control();value.system=123;value.version=1700;value.catalog=202406281;value.state=1
    value.checkpoint=value.copy.redo=0x1000028;value.copy.tli=1;value.walsize=1024**2;value.walblock=8192
    raw=bytearray(8192);raw[:t.sizeof(value)]=bytes(value)
    struct.pack_into('<I',raw,Control.crc.offset,pg.crc32c(bytes(raw[:Control.crc.offset])))
    return raw


def wal():
    raw=bytearray(1024**2);struct.pack_into('<HHIQ',raw,0,0xD116,2,1,0x1000000)
    struct.pack_into('<QII',raw,24,123,len(raw),8192);return raw


class PG(unittest.TestCase):
    def test_lp64_offsets_are_derived_from_separate_c_struct_model(self):
        self.assertEqual(t.sizeof(CheckPoint),88);self.assertEqual(t.sizeof(Control),296)
        self.assertEqual((Control.checkpoint.offset,Control.copy.offset,Control.walsize.offset,Control.crc.offset),(32,40,228,288))
        self.assertEqual(CheckPoint.tli.offset+Control.copy.offset,48)
        self.assertEqual(pg.crc32c(b'123456789'),0xe3069283)
        facts=pg.control(bytes(control()),system_identifier='123')
        self.assertEqual(facts['wal_filename'],'000000010000000000000010')
        self.assertTrue(pg.wal(bytes(wal()[:40]),expected=facts,size=1024**2))
        self.assertIs(facts['restore_tested'],False)

    def test_changed_crc_and_recomputed_wrong_identity_state_or_redo_refuse(self):
        raw=control();raw[100]^=1
        with self.assertRaises(p.ProtocolError):pg.control(bytes(raw),system_identifier='123')
        for offset,fmt,value in ((0,'<Q',456),(8,'<I',1300),(12,'<I',1),(16,'<I',6),
          (32,'<Q',123),(228,'<I',1000)):
            raw=control();struct.pack_into(fmt,raw,offset,value)
            struct.pack_into('<I',raw,288,pg.crc32c(bytes(raw[:288])))
            with self.subTest(offset=offset),self.assertRaises(p.ProtocolError):pg.control(bytes(raw),system_identifier='123')

    def test_wal_file_header_identity_timeline_address_and_size_refuse(self):
        facts=pg.control(bytes(control()),system_identifier='123')
        for offset,fmt,value in ((0,'<H',0),(2,'<H',0),(4,'<I',2),(8,'<Q',0),
          (24,'<Q',456),(32,'<I',0),(36,'<I',4096)):
            raw=wal();struct.pack_into(fmt,raw,offset,value)
            with self.subTest(offset=offset),self.assertRaises(p.ProtocolError):pg.wal(bytes(raw[:40]),expected=facts,size=len(raw))


if __name__=='__main__':unittest.main()
