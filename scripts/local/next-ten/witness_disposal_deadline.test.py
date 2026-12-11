"""Synthetic retained-byte deadline tests; no daemon, SQL or disposal effects."""
import importlib.util
import io
import os
from pathlib import Path
import stat
import struct
import tarfile
import tempfile
import time
import unittest
from unittest.mock import patch
import witness_protocol as p
import witness_disposal_archive as a
import witness_disposal_logs as logs
import witness_disposal_stream as stream
import witness_disposal_namespace as namespace
import witness_disposal_config as config
import witness_disposal as disposal


def tar():
    output=io.BytesIO()
    with tarfile.open(fileobj=output,mode='w') as body:
        entry=tarfile.TarInfo('data/a');raw=b'x'*(2*1024*1024+3)
        entry.size=len(raw);body.addfile(entry,io.BytesIO(raw))
    return output.getvalue()


class DeadlineLeaves(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name).resolve();self.root.chmod(0o700)
        self.clock=10.;self.deadline=20.
        self.addCleanup(patch.stopall)
        patch.object(p.time,'monotonic',side_effect=lambda:self.clock).start()

    def write(self,name,raw):
        path=self.root/name;path.write_bytes(raw);path.chmod(0o600);return path

    def receipt(self,path):
        raw=path.read_bytes()
        return {'archive':str(path),'bytes':len(raw),'sha256':p.digest(raw),'complete':True}

    def test_expired_entry_opens_nothing(self):
        self.clock=20.
        with patch.object(os,'open',side_effect=AssertionError('late open')):
            for call in (lambda:a.inventory(self.root/'none',root=a.PATHS[0],deadline=self.deadline),
              lambda:logs.inspect(self.root/'none',deadline=self.deadline),
              lambda:stream.verify_capture({'archive':str(self.root/'none')},deadline=self.deadline),
              lambda:disposal._work_inventory(self.root,deadline=self.deadline)):
                with self.subTest(call=call),self.assertRaisesRegex(p.ProtocolError,'LIMIT'):call()

    def test_invalid_deadline_types_refuse_before_io(self):
        for bad in (True,20,float('inf'),float('nan')):
            with self.subTest(bad=bad),patch.object(os,'open',side_effect=AssertionError('open')):
                with self.assertRaisesRegex(p.ProtocolError,'LIMIT'):a.private_file(self.root/'none',deadline=bad)

    def test_archive_and_lazy_same_original_deadline(self):
        path=self.write('archive',tar())
        meta,files=a.inventory(path,root=a.PATHS[0],deadline=self.deadline)
        self.assertEqual(meta['bytes'],path.stat().st_size)
        self.assertIs(files.deadline,self.deadline)
        self.assertEqual(len(files.read_selected(a.PATHS[0]+'/a',limit=8*1024**2)),2*1024*1024+3)
        self.clock=20.
        with patch.object(os,'open',side_effect=AssertionError('late lazy open')):
            with self.assertRaisesRegex(p.ProtocolError,'LIMIT'):files[a.PATHS[0]+'/a']

    def test_archive_preopen_rechecks_after_lstat(self):
        path=self.write('archive',tar());real=a.private_file
        def observed(*args,**kwargs):
            result=real(*args,**kwargs);self.clock=20.;return result
        with patch.object(a,'private_file',side_effect=observed),patch.object(os,'open',side_effect=AssertionError('late open')):
            with self.assertRaisesRegex(p.ProtocolError,'LIMIT'):a.inventory(path,root=a.PATHS[0],deadline=self.deadline)

    def test_archive_first_body_crossing_stops_before_next_read_and_is_not_reclassified(self):
        path=self.write('archive',tar());real=a._ArchiveReader.read;calls=[]
        def read(reader,size=-1):
            value=real(reader,size);calls.append(size);self.clock=20.;return value
        with patch.object(a._ArchiveReader,'read',read):
            with self.assertRaisesRegex(p.ProtocolError,'LIMIT'):a.inventory(path,root=a.PATHS[0],deadline=self.deadline)
        self.assertEqual(calls,[1024*1024])

    def test_archive_fstat_must_be_regular_even_after_preflight_race(self):
        path=self.write('data',b'x');before=a.private_file(path);fifo=self.root/'fifo';os.mkfifo(fifo,0o600)
        with patch.object(a,'private_file',return_value=before):
            # NONBLOCK prevents FIFO hang; opened descriptor's type is checked.
            with self.assertRaisesRegex(p.ProtocolError,'IO'):a.inventory(fifo,root=a.PATHS[0],deadline=self.deadline)

    def test_symlink_fifo_and_hardlink_refuse_without_body(self):
        path=self.write('data',b'x');link=self.root/'link';link.symlink_to(path)
        fifo=self.root/'fifo';os.mkfifo(fifo,0o600);hard=self.root/'hard';os.link(path,hard)
        for item in (link,fifo,hard):
            with self.subTest(item=item),self.assertRaises(p.ProtocolError):logs.inspect(item,deadline=self.deadline)

    def test_open_flags_and_actual_fd_close_on_expiry(self):
        path=self.write('log',struct.pack('>B3xI',1,1)+b'x');real=os.open;fds=[]
        def opened(*args,**kwargs):
            self.assertTrue(args[1]&os.O_NOFOLLOW);self.assertTrue(args[1]&os.O_NONBLOCK)
            fd=real(*args,**kwargs);fds.append(fd);self.clock=20.;return fd
        with patch.object(os,'open',side_effect=opened):
            with self.assertRaisesRegex(p.ProtocolError,'LIMIT'):logs.inspect(path,deadline=self.deadline)
        for fd in fds:
            with self.assertRaises(OSError):os.fstat(fd)

    def test_logs_and_receipt_success_parity_none(self):
        path=self.write('log',struct.pack('>B3xI',1,1)+b'x')
        self.assertEqual(logs.inspect(path),logs.inspect(path,deadline=self.deadline))
        self.assertTrue(stream.verify_capture(self.receipt(path),deadline=self.deadline))

    def test_receipt_final_expiry_rejects_valid_digest(self):
        path=self.write('body',b'x');receipt=self.receipt(path);real=a._fields;calls=[]
        def fields(info,**kwargs):
            calls.append(None)
            if len(calls)==6:self.clock=20.
            return real(info,**kwargs)
        with patch.object(a,'_fields',side_effect=fields):
            with self.assertRaisesRegex(p.ProtocolError,'LIMIT'):stream.verify_capture(receipt,deadline=self.deadline)
        self.assertEqual(len(calls),6)

    def test_lazy_body_crossing_closes_and_has_no_followup_read(self):
        path=self.write('archive',tar());_,files=a.inventory(path,root=a.PATHS[0],deadline=self.deadline)
        real=a._open
        class Body:
            def __init__(self,raw):self.raw=raw;self.reads=0
            def __enter__(self):self.raw.__enter__();return self
            def __exit__(self,*args):return self.raw.__exit__(*args)
            def fileno(self):return self.raw.fileno()
            def seek(self,*args):return self.raw.seek(*args)
            def read(self,size):
                self.reads+=1;self.assert_read();value=self.raw.read(size);self_clock[0].clock=20.;return value
            def assert_read(self):
                if self.reads>1:raise AssertionError('second body read')
        self_clock=[self];bodies=[]
        def opened(*args):
            body=Body(real(*args));bodies.append(body);return body
        with patch.object(a,'_open',side_effect=opened):
            with self.assertRaisesRegex(p.ProtocolError,'LIMIT'):files[a.PATHS[0]+'/a']
        self.assertTrue(bodies[0].raw.closed)

    def test_archive_postread_fstat_expiry_returns_no_inventory(self):
        path=self.write('archive',tar());real=a._fields;calls=[]
        def fields(info,**kwargs):
            calls.append(None)
            if len(calls)==6:self.clock=20.
            return real(info,**kwargs)
        with patch.object(a,'_fields',side_effect=fields):
            with self.assertRaisesRegex(p.ProtocolError,'LIMIT'):
                a.inventory(path,root=a.PATHS[0],deadline=self.deadline)
        self.assertEqual(len(calls),6)

    def test_log_postread_fstat_expiry_returns_no_digest(self):
        path=self.write('log',struct.pack('>B3xI',1,1)+b'x');real=logs._fields;calls=[]
        def fields(info,**kwargs):
            calls.append(None)
            if len(calls)==4:self.clock=20.
            return real(info,**kwargs)
        with patch.object(logs,'_fields',side_effect=fields):
            with self.assertRaisesRegex(p.ProtocolError,'LIMIT'):logs.inspect(path,deadline=self.deadline)
        self.assertEqual(len(calls),4)

    def test_lazy_postread_fstat_expiry_returns_no_selected_bytes(self):
        path=self.write('archive',tar());_,files=a.inventory(path,root=a.PATHS[0],deadline=self.deadline)
        real=a._fields;calls=[]
        def fields(info,**kwargs):
            calls.append(None)
            if len(calls)==5:self.clock=20.
            return real(info,**kwargs)
        with patch.object(a,'_fields',side_effect=fields):
            with self.assertRaisesRegex(p.ProtocolError,'LIMIT'):
                files.read_selected(a.PATHS[0]+'/a',limit=8*1024**2)
        self.assertEqual(len(calls),5)

    def test_work_active_canonical_order_and_legacy_parity(self):
        (self.root/'z').mkdir(mode=0o700);(self.root/'a').mkdir(mode=0o700)
        self.write('z/b',b'z');self.write('a/c',b'a');self.write('file',b'f')
        actual=disposal._work_inventory(self.root,deadline=self.deadline)
        self.assertEqual([x['path'] for x in actual],['a/c','file','z/b'])
        self.assertEqual(actual,sorted(disposal._work_inventory(self.root),key=lambda row:row['path'].encode()))

    def test_work_refuses_non_utf8_names(self):
        class Entry:name='bad\udcff'
        class Entries:
            def __enter__(self):return iter([Entry()])
            def __exit__(self,*args):pass
        # APFS refuses illegal bytes at creation; model only the readdir edge.
        with patch.object(os,'scandir',return_value=Entries()):
            with self.assertRaisesRegex(p.ProtocolError,'PATH'):disposal._work_inventory(self.root,deadline=self.deadline)

    def test_work_cap_before_1025th_file_open(self):
        for n in range(1025):self.write(str(n),b'')
        real=os.open;opened=[]
        def open_file(*args,**kwargs):
            if 'dir_fd' in kwargs:opened.append(args[0])
            return real(*args,**kwargs)
        with patch.object(os,'open',side_effect=open_file):
            with self.assertRaisesRegex(p.ProtocolError,'LIMIT'):disposal._work_inventory(self.root,deadline=self.deadline)
        self.assertEqual(len(opened),1024)

    def test_work_body_expiry_stops_next_read_and_releases_all_fds(self):
        self.write('file',b'x'*(1024*1024+1));real_read=os.read;real_open=os.open;calls=[];fds=[]
        def read(*args):
            calls.append(None);value=real_read(*args);self.clock=20.;return value
        def opened(*args,**kwargs):
            fd=real_open(*args,**kwargs);fds.append(fd);return fd
        with patch.object(os,'read',side_effect=read),patch.object(os,'open',side_effect=opened):
            with self.assertRaisesRegex(p.ProtocolError,'LIMIT'):disposal._work_inventory(self.root,deadline=self.deadline)
        self.assertEqual(len(calls),1)
        for fd in fds:
            with self.assertRaises(OSError):os.fstat(fd)

    def test_work_directory_symlink_swap_fails_without_following(self):
        nested=self.root/'nested';nested.mkdir(mode=0o700);other=self.root/'other';other.mkdir(mode=0o700)
        self.write('other/file',b'x');real=os.open;done=False
        def opened(name,flags,*args,**kwargs):
            nonlocal done
            if name=='nested' and not done:
                done=True;nested.rmdir();nested.symlink_to(other)
            return real(name,flags,*args,**kwargs)
        with patch.object(os,'open',side_effect=opened):
            with self.assertRaises(OSError):disposal._work_inventory(self.root,deadline=self.deadline)

    def test_namespace_requires_exact_original_lazy_budget(self):
        path=self.write('archive',tar());pair=a.inventory(path,root=a.PATHS[0])
        pairs=[({'root':root,'members':[]},pair[1]) for root in ('/',*a.PATHS)]
        with self.assertRaisesRegex(p.ProtocolError,'LIMIT'):
            namespace.Namespace(pairs,deadline=self.deadline)

    def test_config_expired_before_namespace_callback(self):
        self.clock=20.
        class NoIO:
            def read_config(self,*args,**kwargs):raise AssertionError('expired config IO')
        with self.assertRaisesRegex(p.ProtocolError,'LIMIT'):
            config.derive(NoIO(),expected_argv=(),runtime={},deadline=self.deadline)

    def config_space(self,*,main=None,root=()):
        spec=importlib.util.spec_from_file_location('deadline_config_data',
          Path(__file__).with_name('witness_disposal_config.test.py'))
        data=importlib.util.module_from_spec(spec);spec.loader.exec_module(data)
        kwargs={'root':root}
        if main is not None:kwargs['main']=main
        old=data.inputs(self.root,**kwargs)
        pairs=[a.inventory(Path(meta['path']),root=meta['root'],deadline=self.deadline)
          for meta,_ in old.packages]
        return namespace.Namespace(pairs,deadline=self.deadline),data

    def test_actual_config_closure_and_physical_reads_use_same_deadline(self):
        space,data=self.config_space()
        result=config.derive(space,expected_argv=data.ARGV,runtime=data.runtime(),deadline=self.deadline)
        self.assertEqual(result['files'][0]['sha256'],p.digest(data.CONFIG))
        facts=space.physical_subtree();self.assertGreater(facts['files'],0)
        self.clock=20.
        with patch.object(os,'open',side_effect=AssertionError('late namespace IO')):
            for call in (lambda:space.read(namespace.PGDATA+'/PG_VERSION'),
              lambda:space.config_directory('/etc/postgresql'),lambda:space.physical_subtree()):
                with self.assertRaisesRegex(p.ProtocolError,'LIMIT'):call()

    def test_include_expiry_dispatches_no_second_config_open(self):
        space,data=self.config_space(main=(b"include 'extra.conf'\n"),
          root=[('etc/postgresql/extra.conf','file',b"unrelated='value'\n")])
        real=a.ArchivedFiles.read_selected;opened=[]
        def read(files,name,**kwargs):
            result=real(files,name,**kwargs);opened.append(name)
            if name==data.MAIN:self.clock=20.
            return result
        with patch.object(a.ArchivedFiles,'read_selected',read):
            with self.assertRaisesRegex(p.ProtocolError,'LIMIT'):
                config.derive(space,expected_argv=data.ARGV,runtime=data.runtime(),deadline=self.deadline)
        self.assertEqual(opened,[namespace.PGDATA+'/postmaster.opts',data.MAIN])

    def test_config_directory_next_entry_checks_original_clock(self):
        space,data=self.config_space(root=[('etc/postgresql/a.conf','file',b'x'),
          ('etc/postgresql/b.conf','file',b'y')])
        real=space.resolve;names=[]
        def resolve(name,*args):
            value=real(name,*args);names.append(name)
            if name.endswith('/a.conf'):self.clock=20.
            return value
        with patch.object(space,'resolve',side_effect=resolve):
            with self.assertRaisesRegex(p.ProtocolError,'LIMIT'):space.config_directory('/etc/postgresql')
        self.assertNotIn('/etc/postgresql/b.conf',names)

    def test_member_expiry_cannot_dispatch_next_tar_member(self):
        raw=io.BytesIO()
        with tarfile.open(fileobj=raw,mode='w') as body:
            for name in ('data','data/sub'):
                row=tarfile.TarInfo(name);row.type=tarfile.DIRTYPE;body.addfile(row)
        path=self.write('archive',raw.getvalue());real=tarfile.TarFile.__iter__
        real_pax=a._pax_inventory;dispatches=[]
        class Members:
            def __init__(self,body):self.iterator=real(body)
            def __iter__(self):return self
            def __next__(self):dispatches.append(None);return next(self.iterator)
        def metadata(values):
            result=real_pax(values);self.clock=20.;return result
        with patch.object(tarfile.TarFile,'__iter__',lambda body:Members(body)),patch.object(a,'_pax_inventory',side_effect=metadata):
            with self.assertRaisesRegex(p.ProtocolError,'LIMIT'):a.inventory(path,root=a.PATHS[0],deadline=self.deadline)
        self.assertEqual(len(dispatches),1)

    def test_tar_structure_boundary_stops_before_content_io(self):
        path=self.write('archive',tar());real=a._structure
        def structure(raw,total):self.clock=20.;return real(raw,total)
        with patch.object(a,'_structure',side_effect=structure):
            with self.assertRaisesRegex(p.ProtocolError,'LIMIT'):a.inventory(path,root=a.PATHS[0],deadline=self.deadline)

    def test_work_directory_iteration_expiry_before_next_stat(self):
        self.write('a',b'a');self.write('b',b'b');real=os.scandir;observed=[]
        class Entries:
            def __init__(self,fd):self.raw=real(fd);self.count=0
            def __enter__(self):return self
            def __exit__(self,*args):return self.raw.__exit__(*args)
            def __next__(self):
                value=next(self.raw);self.count+=1;observed.append(value.name)
                if self.count==1:self_clock[0].clock=20.
                return value
        self_clock=[self]
        with patch.object(os,'scandir',side_effect=Entries):
            with self.assertRaisesRegex(p.ProtocolError,'LIMIT'):disposal._work_inventory(self.root,deadline=self.deadline)
        self.assertEqual(len(observed),1)


if __name__=='__main__':unittest.main()
