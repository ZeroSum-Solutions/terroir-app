"""Synthetic retained multiplex bytes only, never container logs."""
from pathlib import Path
import struct
import tempfile
import unittest
import witness_disposal_logs as logs
import witness_protocol as p


def frame(stream,raw):return bytes((stream,0,0,0))+struct.pack('>I',len(raw))+raw


class Logs(unittest.TestCase):
    def inspect(self,raw):
        with tempfile.TemporaryDirectory() as name:
            path=Path(name)/'synthetic.multiplex';path.write_bytes(raw);path.chmod(0o600)
            return logs.inspect(path)
    def test_complete_interleaved_and_empty_are_explicit(self):
        raw=frame(1,b'private stdout\n')+frame(2,b'private stderr\n')+frame(1,b'')
        value=self.inspect(raw)
        self.assertEqual(value['frames'],3);self.assertEqual(value['stdout_bytes'],15)
        self.assertEqual(value['sha256'],p.digest(raw))
        self.assertEqual(self.inspect(b'')['frames'],0)
        self.assertNotIn('private',str(value))
    def test_short_reserved_unknown_system_and_trailing_bytes_refuse(self):
        for raw in (b'x',frame(0,b'error'),frame(3,b'error'),b'\1\1\0\0'+struct.pack('>I',1)+b'x',
          frame(1,b'abc')[:-1],frame(1,b'x')+b'\0',b'\1\0\0\0'+struct.pack('>I',logs.MAX_FRAME+1)):
            with self.subTest(length=len(raw)),self.assertRaises(p.ProtocolError):self.inspect(raw)


if __name__=='__main__':unittest.main()
