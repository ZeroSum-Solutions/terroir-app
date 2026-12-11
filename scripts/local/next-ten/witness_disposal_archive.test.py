"""Pure retained-tar tests; no Docker, runtime files, extraction or restore."""
import hashlib
import io
import os
from pathlib import Path
import tarfile
import tempfile
import unittest
from unittest.mock import patch
import witness_disposal_archive as a
import witness_protocol as p


def tar_bytes(entries,*,format=tarfile.USTAR_FORMAT,pax_headers=None):
    raw=io.BytesIO()
    with tarfile.open(fileobj=raw,mode='w',format=format,pax_headers=pax_headers) as archive:
        for name,kind,value in entries:
            info=tarfile.TarInfo(name);info.uid=70;info.gid=70;info.mode=0o700;info.mtime=1700000000
            if kind=='file':
                info.size=len(value);archive.addfile(info,io.BytesIO(value))
            else:
                info.type={'directory':tarfile.DIRTYPE,'symlink':tarfile.SYMTYPE,
                  'hardlink':tarfile.LNKTYPE,'fifo':tarfile.FIFOTYPE,'device':tarfile.CHRTYPE}[kind]
                if kind in ('symlink','hardlink'):info.linkname=value
                archive.addfile(info)
    return raw.getvalue()


class ArchiveTest(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.path=Path(self.temp.name)/'captured.tar'
        self.addCleanup(self.temp.cleanup);self.root=a.PATHS[0]

    def inventory(self,raw):
        self.path.write_bytes(raw);self.path.chmod(0o600)
        return a.inventory(self.path,root=self.root)

    def test_full_bytes_metadata_content_and_links_are_retained(self):
        raw=tar_bytes([('data','directory',None),('data/a','file',b'one\n'),
          ('data/b','hardlink','data/a'),('data/c','symlink','a')])
        meta,contents=self.inventory(raw)
        self.assertEqual(meta['sha256'],hashlib.sha256(raw).hexdigest())
        self.assertEqual(meta['bytes'],len(raw));self.assertEqual(contents,{self.root+'/a':b'one\n'})
        self.assertEqual([m['path'] for m in meta['members']],
          [self.root,self.root+'/a',self.root+'/b',self.root+'/c'])
        self.assertEqual(meta['members'][1]['uid'],70)
        self.assertEqual(meta['members'][1]['sha256'],hashlib.sha256(b'one\n').hexdigest())
        self.assertEqual([m['link'] for m in meta['members'][2:]],[self.root+'/a']*2)
        self.assertFalse((Path(self.temp.name)/'data').exists(),'inventory never extracts')

    def test_duplicate_traversal_wrong_root_absolute_and_special_refuse(self):
        cases=[ [('data/a','file',b'a'),('data/a','file',b'b')],
          [('data/../escape','file',b'x')],[('data//alias','file',b'x')],[('data/./alias','file',b'x')],[('/data/a','file',b'x')],
          [('other/a','file',b'x')],[('data/a','fifo',None)],[('data/a','device',None)],
          [('data/a','hardlink','data/not-yet'),('data/not-yet','file',b'x')],
          [('data/a','hardlink','/data/b')],
          [('data','directory',None),('data/a','hardlink','data')],
          [('data/a','symlink','outside'),('data/b','hardlink','data/a')]]
        for entries in cases:
            with self.subTest(entries=entries),self.assertRaises(p.ProtocolError):self.inventory(tar_bytes(entries))

    def test_padding_checksum_truncation_and_extra_records_refuse(self):
        raw=tar_bytes([('data/a','file',b'a')])
        bad_padding=bytearray(raw);bad_padding[513]=1
        bad_checksum=bytearray(raw);bad_checksum[0]^=1
        # Exact end of file payload + only one EOF block is not a complete tar.
        cases=[bytes(bad_padding),bytes(bad_checksum),raw[:1536],raw[:-1],raw+b'x'*512]
        for item in cases:
            with self.subTest(size=len(item)),self.assertRaises(p.ProtocolError):self.inventory(item)

    def test_pax_path_and_xattr_preserved_but_global_and_gnu_extensions_refuse(self):
        name='data/'+('a'*130)
        meta,contents=self.inventory(tar_bytes([(name,'file',b'x')],format=tarfile.PAX_FORMAT))
        self.assertEqual(meta['members'][0]['path'],self.root+'/'+('a'*130))
        self.assertEqual(contents[self.root+'/'+('a'*130)],b'x')
        # A local xattr retains its exact value as private base64 metadata.
        raw=io.BytesIO()
        with tarfile.open(fileobj=raw,mode='w',format=tarfile.PAX_FORMAT) as archive:
            info=tarfile.TarInfo('data/a');info.size=1;info.pax_headers={'SCHILY.xattr.user.test':'exact'}
            archive.addfile(info,io.BytesIO(b'x'))
        meta,_=self.inventory(raw.getvalue())
        self.assertEqual(meta['members'][0]['pax']['SCHILY.xattr.user.test'],{'base64':'ZXhhY3Q='})
        bad=[tar_bytes([('data/a','file',b'x')],format=tarfile.PAX_FORMAT,pax_headers={'uid':'71'}),
          tar_bytes([(name,'file',b'x')],format=tarfile.GNU_FORMAT)]
        for item in bad:
            with self.assertRaises(p.ProtocolError):self.inventory(item)

    def test_pax_record_duplicate_unknown_and_bad_length_refuse(self):
        def record(key,value):
            length=len(key)+len(value)+4
            while True:
                data=f'{length} {key}={value}\n'.encode()
                if len(data)==length:return data
                length=len(data)
        good=record('size','1');self.assertEqual(a._pax_records(good),{'size':b'1'})
        cases=[good+good,record('GNU.sparse.map','0,1'),b'99 size=1\n',b'0 x=y\n']
        for value in cases:
            with self.assertRaises(p.ProtocolError):a._pax_records(value)

    def test_private_mode_link_count_and_nonregular_refuse(self):
        raw=tar_bytes([('data/a','file',b'x')]);self.inventory(raw)
        self.path.chmod(0o644)
        with self.assertRaises(p.ProtocolError):a.inventory(self.path,root=self.root)
        self.path.chmod(0o600);os.link(self.path,Path(self.temp.name)/'duplicate')
        with self.assertRaises(p.ProtocolError):a.inventory(self.path,root=self.root)
        with self.assertRaises(p.ProtocolError):a.inventory(Path(self.temp.name),root=self.root)

    def test_lazy_large_pgdata_stream_and_metadata_limits(self):
        raw=tar_bytes([('data/a','file',b'aa'),('data/b','file',b'bb')])
        payload=b'0123456789abcdef'*(256*1024)
        meta,reader=self.inventory(tar_bytes([('data/base/large','file',payload)]))
        self.assertIsInstance(reader,a.ArchivedFiles)
        self.assertEqual(reader.index[self.root+'/base/large']['size'],len(payload))
        self.assertNotIn('contents',reader.__dict__)
        self.assertEqual(reader[self.root+'/base/large'],payload[:40])
        self.assertEqual(meta['members'][0]['sha256'],hashlib.sha256(payload).hexdigest())
        changed=bytearray(self.path.read_bytes());changed[512]^=1;self.path.write_bytes(changed)
        with self.assertRaises(p.ProtocolError):reader[self.root+'/base/large']
        with patch.object(a,'MAX_INVENTORY_BYTES',8),self.assertRaises(p.ProtocolError):self.inventory(raw)
        with patch.object(a,'MAX_MEMBERS',1),self.assertRaises(p.ProtocolError):self.inventory(raw)

    def test_mutable_reference_cycles_missing_and_syntax_refuse(self):
        rows={self.root+'/a':{'kind':'symlink','link':self.root+'/b'},
          self.root+'/b':{'kind':'symlink','link':self.root+'/a'}}
        with self.assertRaises(p.ProtocolError):a._target(self.root+'/a',rows)
        with self.assertRaises(p.ProtocolError):a._target(self.root+'/missing',rows)
        self.assertEqual(a._active("x='a#b' # comment"),"x='a#b'")
        self.assertEqual(a._active("x='a''b'"),"x='a''b'")
        for line in ("x='unclosed",r"x='back\slash'"):
            with self.assertRaises(p.ProtocolError):a._active(line)




class FullRootfs(unittest.TestCase):
    def inventory(self,raw,**kwargs):
        with tempfile.TemporaryDirectory() as name:
            path=Path(name)/'synthetic.tar';path.write_bytes(raw);path.chmod(0o600)
            return a.inventory(path,root='/',**kwargs)[0]
    def test_root_header_passive_image_symlink_preserved_without_resolving(self):
        raw=tar_bytes([('.','directory',None),('etc','directory',None),('etc/mtab','symlink','/proc/mounts')])
        meta=self.inventory(raw)
        self.assertEqual(meta['members'][0]['path'],'/')
        self.assertEqual(meta['members'][-1]['link'],'/proc/mounts')
        self.assertEqual(meta['members'][-1]['link_text'],'/proc/mounts')
        self.assertFalse(any(row['path']=='/proc/mounts' for row in meta['members']))
    def test_only_exact_parent_pinned_virtual_special_headers_are_supported(self):
        raw=tar_bytes([('dev','directory',None),('dev/null','device',None)])
        wanted={'path':'/dev/null','kind':'character','uid':70,'gid':70,'mode':0o700,'major':0,'minor':0}
        self.assertEqual(self.inventory(raw,special_members=[wanted])['members'][-1]['kind'],'character')
        with self.assertRaises(p.ProtocolError):self.inventory(raw)
        with self.assertRaises(p.ProtocolError):self.inventory(raw,special_members=[{**wanted,'minor':1}])
        raw=tar_bytes([('etc/unexpected','device',None)])
        with self.assertRaises(p.ProtocolError):self.inventory(raw,special_members=[{**wanted,'path':'/etc/unexpected'}])




class TraversedLinks(unittest.TestCase):
    def test_passive_parent_component_link_retained_but_cannot_be_traversed(self):
        raw=tar_bytes([('image-link','symlink','/hop/../saved')])
        with tempfile.TemporaryDirectory() as name:
            path=Path(name)/'synthetic.tar';path.write_bytes(raw);path.chmod(0o600)
            meta,_=a.inventory(path,root='/')
            self.assertEqual(meta['sha256'],p.digest(raw))
            row=meta['members'][0];self.assertEqual(row['link_text'],'/hop/../saved')
            with self.assertRaises(p.ProtocolError):a.traversed_link(row)
    def test_normal_selected_link_and_strict_original_text_requirement(self):
        row={'kind':'symlink','link':'/approved/script','link_text':'../approved/script'}
        with self.assertRaises(p.ProtocolError):a.traversed_link(row)
        row['link_text']='/approved/./script'
        self.assertEqual(a.traversed_link(row),'/approved/script')
        del row['link_text']
        with self.assertRaises(p.ProtocolError):a.traversed_link(row)


class SelectedConfig(unittest.TestCase):
    def test_selected_reader_full_bytes_while_legacy_prefix_is_unchanged(self):
        with tempfile.TemporaryDirectory() as name:
            path=Path(name)/'archive.tar';raw=b'#'+b'x'*(2*1024**2)
            path.write_bytes(tar_bytes([('data/config','file',raw)]));path.chmod(0o600)
            _,files=a.inventory(path,root=a.PATHS[0]);key=a.PATHS[0]+'/config'
            self.assertEqual(len(files[key]),40)
            self.assertEqual(files.read_selected(key,limit=len(raw)),raw)
            with patch.object(files,'_read',side_effect=AssertionError('must refuse before read')):
                for limit in (True,len(raw)-1,8*1024**2+1):
                    with self.assertRaises(p.ProtocolError):files.read_selected(key,limit=limit)
    def test_selected_reader_inode_hardlink_hash_and_index_bounds_refuse(self):
        for change in ('inode','hardlink','hash','offset'):
            with self.subTest(change=change),tempfile.TemporaryDirectory() as name:
                path=Path(name)/'archive.tar';path.write_bytes(tar_bytes([('data/config','file',b'exact')]));path.chmod(0o600)
                _,files=a.inventory(path,root=a.PATHS[0]);key=a.PATHS[0]+'/config'
                if change=='inode':
                    other=Path(name)/'replacement';other.write_bytes(path.read_bytes());other.chmod(0o600);other.replace(path)
                elif change=='hardlink':os.link(path,Path(name)/'link')
                elif change=='hash':files.index[key]['sha256']='0'*64
                else:files.index[key]['offset']=files.identity[4]
                with self.assertRaises(p.ProtocolError):files.read_selected(key,limit=5)


if __name__=='__main__':unittest.main()
