"""Pure v2 compile/dispatch checks; never calls a worker/client Popen."""
from contextlib import ExitStack
from copy import deepcopy
from datetime import datetime,timedelta,timezone
import io
import tempfile
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import witness_broker_program as program
import witness_engine as engine
import witness_epoch as epoch
import witness_process as process
import witness_process_v2 as v2
import witness_protocol as p
import witness_ready_test_data as data
import witness_test_fixtures as fx

ROOT=Path(__file__).resolve().parents[3]
ATTEMPT=ROOT/'.tmp/w-0123456789abcdef'


class CompilerV2(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.files={name:(ROOT/name).read_bytes() for name in engine.required_paths()}
        cls.hashes={name:p.digest(raw) for name,raw in cls.files.items()}
        cls.example=data.example();cls.ready=data.spec()
        cls.binding=deepcopy(fx.BINDING);cls.binding.update(source=data.SOURCE,challenge='7'*32,
            installed_identity_sha256=cls.example['expected']['original']['identities_sha256'],
            protected_inventory_sha256=cls.ready['protected_sha256'])
        bound=v2.f.validate_source(data.SOURCE,reader=cls.files.__getitem__)
        cls.binding.update(profile_sha256=bound['profile_sha256'],manifest_sha256=bound['manifest_sha256'])

    def request(self,epoch_name='prefixture',mode='installed_preservation',phase='I0'):
        spec={'version':2,'epoch':'prefixture','original':self.example['expected']['original']}
        if epoch_name=='ready':spec=self.ready
        return process.request_v2(expected_epoch=epoch_name,binding=self.binding,root=ATTEMPT,
            mode=mode,phase_id=phase,source_hashes=self.hashes,
            target=None if mode=='native' or mode.endswith('identity') else '123456',
            preservation=spec if mode=='installed_preservation' else None)

    def compile(self,value,expected_epoch='prefixture',reader=None):
        return process.compile_request_v2(value,expected_epoch=expected_epoch,
            reader=self.files.__getitem__ if reader is None else reader)

    def test_all219_fixed_program_requests_compile_for_both_explicit_epochs(self):
        for epoch_name in ('prefixture','ready'):
            count=0
            for mode,phase,_,_ in program.program():
                request=self.request(epoch_name,mode,phase);plan=self.compile(request,epoch_name);count+=1
                if mode=='native':
                    self.assertEqual(plan.argv,process.e.native_argv(ATTEMPT));self.assertIsNone(plan.stdin)
                else:
                    self.assertIs(type(plan.stdin),bytes)
                    if mode=='mutation':
                        expected=process.c.target_guard(process.c.Target('123456'))+self.files[process.c.MUTATIONS[phase]]+b'\n'
                        self.assertIn('--single-transaction',plan.argv)
                    elif mode.endswith('identity'):expected=process.c.IDENTITY_SQL
                    elif mode=='history':expected=process.c.history_input_v2(phase,target=process.c.Target('123456'),source_reader=self.files.__getitem__)
                    elif mode=='installed_preservation':
                        expected=epoch.preservation_input_for_source(request['preservation'],target=process.c.Target('123456'),
                            expected_epoch=epoch_name,source_reader=self.files.__getitem__)
                    else:expected=process.c.catalog_input(target=process.c.Target('123456'),
                        reader=self.files.__getitem__,query_sha256=self.hashes[process.c.CATALOG])
                    self.assertEqual(p.digest(plan.stdin),p.digest(expected))
                    self.assertEqual(plan.binary,process.c.PSQL)
                self.assertLessEqual(plan.seconds,process.f.BOOTSTRAP_SECONDS)
            self.assertEqual(count,219)

    def test_historical_builders_have_no_filesystem_or_legacy_controller_dependency(self):
        expected={name:self.compile(self.request(name),name).stdin for name in ('prefixture','ready')}
        with ExitStack() as stack:
            for name in ('read_bytes','read_text','open','glob'):
                stack.enter_context(patch.object(Path,name,side_effect=AssertionError('no filesystem')))
            stack.enter_context(patch.object(p,'read_ref',side_effect=AssertionError('no private artifact')))
            import witness_original
            stack.enter_context(patch.object(witness_original,'completion_module',side_effect=AssertionError('no legacy controller')))
            for epoch_name in expected:
                self.assertEqual(self.compile(self.request(epoch_name),epoch_name).stdin,expected[epoch_name])
            self.assertIsNone(self.compile(self.request(mode='native',phase='FOUNDATION123')).stdin)

    def test_epoch_v1_target_shape_and_arbitrary_command_sql_env_refuse(self):
        base=self.request()
        for field,value in (('epoch','ready'),('version',1),('version',True),('mode','generic'),
            ('mode',{}),('phase_id','FOUNDATION123'),('target','1;DROP DATABASE'),('root',True),
            ('argv',['evil']),('sql','SELECT 1'),('env',{'SECRET':'synthetic'})):
            bad=deepcopy(base);bad[field]=value
            with self.subTest(field=field),self.assertRaises(p.ProtocolError):self.compile(bad)
        with self.assertRaises(p.ProtocolError):process.validate_request(base)
        for expected_epoch in (None,False,'ready'):
            with self.assertRaises(p.ProtocolError):self.compile(base,expected_epoch)
        ready=self.request('ready');ready['preservation']['source']['revision']='0'*40
        with self.assertRaises(p.ProtocolError):self.compile(ready,'ready')

    def test_all_source_names_validated_before_reader_and_full_engine_required(self):
        for change in ('private','hidden','missing_engine'):
            bad=self.request();seen=[]
            if change=='private':bad['source_hashes']['.tmp/status.json']='a'*64
            elif change=='hidden':bad['source_hashes']['scripts/.private/key']='a'*64
            else:bad['source_hashes'].pop(engine.ENGINE_FILES[0])
            with self.subTest(change=change),self.assertRaises(p.ProtocolError):
                self.compile(bad,reader=lambda name:seen.append(name))
            self.assertEqual(seen,[])
        for changed in (engine.ENGINE_FILES[0],process.c.UP_PATHS[-1]):
            files={**self.files,changed:b'changed source'}
            with self.assertRaises(p.ProtocolError):self.compile(self.request(),reader=files.__getitem__)

    def test_current_worker_reader_refuses_private_and_unknown_before_io(self):
        with patch.object(Path,'lstat',side_effect=AssertionError('no IO')):
            for name in ('.tmp/status.json','scripts/.hidden/key','/absolute','scripts/local/status.json'):
                with self.subTest(name=name),self.assertRaises(p.ProtocolError):v2.current_source_reader(name)

    def test_fixed_worker_cli_epoch_is_independent_of_envelope_and_request(self):
        request=self.request();future=(datetime.now(timezone.utc)+timedelta(seconds=60)).isoformat()
        envelope={'version':2,'epoch':'prefixture','request':request,'attempt_deadline':123.0,'deadline_at':future}
        stdin=lambda doc:SimpleNamespace(buffer=io.BytesIO(p.canonical(doc)))
        with patch.object(process.sys,'stdin',stdin(envelope)),patch.object(process,'worker_v2',return_value=7) as worker:
            self.assertEqual(process.main(['--worker-v2','10','--epoch','prefixture']),7)
            self.assertEqual(worker.call_args.kwargs['expected_epoch'],'prefixture')
        for change in ('cli','envelope','request','v1','extra'):
            bad=deepcopy(envelope);args=['--worker-v2','10','--epoch','prefixture']
            if change=='cli':args[-1]='ready'
            elif change=='envelope':bad['epoch']='ready'
            elif change=='request':bad['request']['epoch']='ready'
            elif change=='v1':bad['version']=1
            else:args+=['--epoch','ready']
            with self.subTest(change=change),patch.object(process.sys,'stdin',stdin(bad)),\
              patch.object(process,'worker_v2',side_effect=AssertionError('no worker dispatch')),self.assertRaises(p.ProtocolError):
                process.main(args)


class InertExecute(unittest.TestCase):
    setUpClass=classmethod(CompilerV2.setUpClass.__func__)
    request=CompilerV2.request
    compile=CompilerV2.compile
    def simulated(self, epoch_name, *, worker_exit=0, client_exit=0, absent=True):
        temporary=tempfile.TemporaryDirectory(dir='/private/tmp');self.addCleanup(temporary.cleanup)
        root=Path(temporary.name).resolve();root.chmod(0o700)
        value=self.request(epoch_name,mode='installed_identity',phase='INSTALLED_IDENTITY')
        value['root']=str(root)
        class Stream:
            def __init__(self,fd):self.fd=fd;self.closed=False
            def fileno(self):return self.fd
            def close(self):self.closed=True
            def __enter__(self):return self
            def __exit__(self,*args):self.close()
        child=SimpleNamespace(pid=400,returncode=None,stdin=Stream(203),stdout=Stream(201),stderr=Stream(202))
        def wait(**kwargs):child.returncode=worker_exit;return worker_exit
        child.wait=wait;child.poll=lambda:child.returncode
        control=p.canonical({'event':'started','pid':401,'pgid':400})+p.canonical({'event':'finished','exit':client_exit})
        incoming={201:b'actual modeled client stdout',202:b'',100:control};sent=[];calls=[];observed=[]
        def read(fd,count):return incoming.pop(fd,b'')
        def write(fd,raw):sent.append((fd,raw));return len(raw)
        fake_os=SimpleNamespace(pipe=lambda:(100,101),close=lambda fd:None,set_blocking=lambda *args:None,
            fdopen=lambda *args,**kwargs:Stream(100),read=read,write=write)
        fake_signals=SimpleNamespace(getsignal=lambda value:None,signal=lambda *args:None)
        class Selector:
            def __init__(self):self.keys={}
            def __enter__(self):return self
            def __exit__(self,*args):pass
            def register(self,obj,events,key):self.keys[obj]=SimpleNamespace(fileobj=obj,fd=obj.fileno(),data=key)
            def unregister(self,obj):self.keys.pop(obj)
            def get_map(self):return self.keys
            def select(self,timeout):return [(key,None) for key in list(self.keys.values())]
        def popen(argv,**kwargs):calls.append((argv,kwargs));return child
        deadline=(datetime.now(timezone.utc)+timedelta(seconds=60)).isoformat()
        with patch.object(process,'os',fake_os),patch.object(process,'signal',fake_signals),\
             patch.object(process.selectors,'DefaultSelector',Selector),\
             patch.object(process,'reap',return_value=absent),\
             patch.object(process.e,'attempt_root',side_effect=lambda path:path):
            receipt,ref=process.execute_v2(value,expected_epoch=epoch_name,reader=self.files.__getitem__,
                root=root,prefix='phase:INSTALLED_IDENTITY',attempt_deadline=123.0,clock=lambda:1.0,
                deadline_at=deadline,ledger_sha256=p.digest(b''),popen=popen,
                owner_alive=lambda:True,on_observed=lambda value,ref:observed.append((value,ref)))
        self.assertEqual(len(calls),1)
        self.assertEqual(calls[0][0][4:],('--worker-v2','101','--epoch',epoch_name))
        self.assertEqual(calls[0][1]['pass_fds'],(101,));self.assertTrue(calls[0][1]['start_new_session'])
        envelope=p._pairs([]) if not sent else __import__('json').loads(sent[0][1])
        self.assertEqual(envelope['version'],2);self.assertEqual(envelope['epoch'],epoch_name)
        self.assertEqual(envelope['request'],value)
        self.assertEqual(receipt['epoch'],epoch_name);self.assertEqual(receipt['worker_exit'],worker_exit)
        self.assertEqual(receipt['child_exit'],client_exit);self.assertEqual(receipt['reaped'],absent)
        self.assertEqual(observed[0][0]['version'],2);self.assertEqual(observed[0][0]['epoch'],epoch_name)
        self.assertEqual(p.decode(p.read_ref(ref,root=root,limit=p.MAX_BYTES),'CommandReceiptV2'),receipt)
        return root,receipt

    def test_complete_inert_executor_captures_independent_worker_client_waits_and_epoch(self):
        import witness_receipts as receipts
        for epoch_name in ('prefixture','ready'):
            root,value=self.simulated(epoch_name)
            plan=self.compile(self.request(epoch_name,mode='installed_identity',phase='INSTALLED_IDENTITY'),epoch_name)
            streams=receipts.successful_command_v2(value,expected_epoch=epoch_name,binding=self.binding,
                phase_id='INSTALLED_IDENTITY',command_id='installed-identity',argv=plan.argv,stdin=plan.stdin,
                reader=lambda ref:p.read_ref(ref,root=root,limit=p.MAX_BYTES),ledger_sha256=p.digest(b''),
                not_before=value['started_at'],not_after=value['completed_at'],seconds=plan.seconds)
            self.assertEqual(streams['stdout'],b'actual modeled client stdout')
            import witness_capture as capture
            ref={'path':str(root/p.ARTIFACT_NAMES['phase:INSTALLED_IDENTITY:receipt.json']),
                 'sha256':p.digest(p.canonical(value))}
            self.assertEqual(capture.success_v2(value,ref,expected_epoch=epoch_name,root=root,
                binding=self.binding,plan=plan,phase='INSTALLED_IDENTITY',command_id='installed-identity',
                ledger=p.digest(b'')),streams)
            with self.assertRaises(p.ProtocolError):p.validate_record('CommandReceipt',value)

    def test_client_nonzero_worker_nonzero_and_absence_unknown_remain_independent(self):
        import witness_receipts as receipts
        for worker,client,absent in ((0,1,True),(1,0,True),(0,0,False)):
            root,value=self.simulated('prefixture',worker_exit=worker,client_exit=client,absent=absent)
            with self.assertRaises(p.ProtocolError) as caught:receipts.successful_command_v2(value,expected_epoch='prefixture',
                binding=self.binding,phase_id='INSTALLED_IDENTITY',command_id='installed-identity',
                argv=value['argv'],stdin=process.c.IDENTITY_SQL,reader=lambda ref:p.read_ref(ref,root=root,limit=p.MAX_BYTES),
                ledger_sha256=p.digest(b''),not_before=value['started_at'],not_after=value['completed_at'],seconds=90)
            self.assertEqual(caught.exception.code,'VALUE')


if __name__=='__main__':unittest.main(verbosity=2)
