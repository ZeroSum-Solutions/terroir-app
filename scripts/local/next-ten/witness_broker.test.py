"""Fixed pipe policy and actual owned fake-family termination; no native runtime."""
from contextlib import ExitStack,contextmanager
from copy import deepcopy
from datetime import datetime,timezone,timedelta
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import threading
import time
from types import SimpleNamespace
import unittest
from unittest.mock import Mock,patch
import witness_broker as b
import witness_launch as launch
import witness_launch_process as outer
import witness_broker_quarantine as q
from witness_test_fixtures import BINDING

p,m=b.p,b.process
REAL_ROOT=m.f.ROOT
OBSERVATIONS=[]
FAKE_WORKER=r'''
import json,os,signal,subprocess,sys,time
value=json.load(sys.stdin);fd=int(sys.argv[1]);facts=sys.argv[2]
assert value['version']==1 and value['deadline_at'] is not None
child=subprocess.Popen([sys.executable,'-I','-c','import time;time.sleep(30)'])
def stop(_signal,_frame):
 child.terminate();child.wait(timeout=2);sys.exit(2)
signal.signal(signal.SIGTERM,stop)
with open(facts,'x') as out:json.dump({'pid':os.getpid(),'pgid':os.getpgrp(),'native_pid':child.pid,'native_pgid':os.getpgid(child.pid),'uid':os.getuid(),'deadline':value['attempt_deadline']},out)
os.write(fd,(json.dumps({'event':'started','pid':child.pid,'pgid':os.getpgrp()})+'\n').encode())
child.wait();os.write(fd,b'{"event":"finished","exit":0}\n')
'''
FAKE_CONTROLLER=r'''
import json,os,sys,time
raw=sys.stdin.buffer.read();assert raw.endswith(b'\n')
os.write(int(sys.argv[1]),raw)
time.sleep(30)
'''

FAKE_IDENTITY=r'''
import json,os,subprocess,sys
value=json.load(sys.stdin);fd=int(sys.argv[1]);assert value['deadline_at']
raw=json.dumps(dict(system_identifier='12345',database='postgres',current_user='postgres',session_user='postgres',server_version_num=170006,server_port=5432))
child=subprocess.Popen([sys.executable,'-I','-c','print('+repr(raw)+')'],stdout=subprocess.PIPE,stderr=subprocess.PIPE)
os.write(fd,(json.dumps(dict(event='started',pid=child.pid,pgid=os.getpgrp()))+'\n').encode())
out,err=child.communicate();os.write(1,out);os.write(2,err)
os.write(fd,(json.dumps(dict(event='finished',exit=child.returncode))+'\n').encode())
'''


class Broker(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(dir='/private/tmp');self.addCleanup(self.tmp.cleanup)
        self.base=Path(self.tmp.name).resolve();(self.base/'.tmp').mkdir(mode=0o700)
        self.root=self.base/'.tmp/w-0123456789abcdef';self.root.mkdir(mode=0o700)
        self.stack=ExitStack();self.addCleanup(self.stack.close)
        self.stack.enter_context(patch.object(m.f,'ROOT',self.base));self.stack.enter_context(patch.object(q,'ROOT',self.base))
        self.source={name:(REAL_ROOT/name).read_bytes() for name in launch.source_names()};self.hashes={name:p.digest(raw) for name,raw in self.source.items()}
        self.binding=deepcopy(BINDING)
        self.channel=b.Pipes();self.addCleanup(self.channel.close)
        self.controller=SimpleNamespace(poll=lambda:None)
        self.deadline=time.monotonic()+5;self.date=(datetime.now(timezone.utc)+timedelta(seconds=5)).isoformat()
        self.parent=b.Parent(root=self.root,binding=self.binding,hashes=self.hashes,controller=self.controller,channel=self.channel,deadline=self.deadline,deadline_at=self.date,source_reader=self.source.__getitem__)
        self.value=m.request(binding=self.binding,root=self.root,mode='installed_identity',phase_id='INSTALLED_IDENTITY',source_hashes=self.hashes)
    def packet(self):return dict(version=1,binding=self.binding,seq=1,request=self.value,prefix='phase:INSTALLED_IDENTITY')
    def test_program_exact_order_all219_prefixes_are_fixed_not_artifact_selected(self):
        rows=b.program.program();self.assertEqual(len(rows),219);self.assertEqual(len({r[2] for r in rows}),219)
        self.assertEqual(rows[0][:3],('installed_identity','INSTALLED_IDENTITY','phase:INSTALLED_IDENTITY'))
        self.assertEqual(rows[3][:3],('native','FOUNDATION123','phase:FOUNDATION123'));self.assertEqual(rows[-1][:3],('installed_catalog','I1','capture:I1'))
        self.assertEqual(sum(r[0]=='mutation' for r in rows),101)
    def test_standard_mutations_match_actual_controller_and_proof_reverse_down_chain(self):
        import witness_runtime as controller
        import witness_proof_phases as proof
        rows=b.program.program()
        standard=tuple(phase for mode,phase,_prefix,_target in rows if mode=='mutation' and not phase.startswith('P'))
        self.assertEqual(standard,controller.STANDARD);self.assertEqual(standard,proof.STANDARD_PHASES)
        down=[phase for phase in standard if phase.startswith('D1_')]
        self.assertEqual(down,[f'D1_{n:04}' for n in range(168,151,-1)])
        first=next(i for i,row in enumerate(rows) if row[0:2]==('mutation','D1_0168'))
        self.assertEqual(rows[first-1][2],'capture:W168_U1')
        fifth=next(i for i,row in enumerate(rows) if row[0:2]==('mutation','D1_0164'))
        self.assertEqual([r[2] for r in rows[fifth+1:fifth+3]],['capture:W_D1_0164','capture:W163_D5'])
        last=next(i for i,row in enumerate(rows) if row[0:2]==('mutation','D1_0152'))
        self.assertEqual([r[2] for r in rows[last+1:last+4]],['capture:W_D1_0152','capture:W123_D12','phase:U2_0152'])

    def test_duplicate_nonfinite_noncanonical_extra_frames_and_boolean_records_refuse(self):
        for raw in (b'{"a":1,"a":2}\n',b'{"a":NaN}\n',b'{}',b'{}\n{}\n',b'x'* (b.LIMIT+1)):
            with self.subTest(raw=raw[:30]),self.assertRaises(p.ProtocolError):b.decode(raw)
        for change in ({'seq':True},{'seq':2},{'prefix':'phase:FOUNDATION123'},{'request':{**self.value,'mode':'generic'}},{'binding':{**self.binding,'challenge':'a'*32}},{'extra':'ignored'}):
            parent=b.Parent(root=self.root,binding=self.binding,hashes=self.hashes,controller=self.controller,channel=self.channel,deadline=self.deadline,deadline_at=self.date,source_reader=self.source.__getitem__)
            with patch.object(m,'execute') as execute,self.assertRaises(p.ProtocolError):parent.feed(p.canonical(self.packet()|change))
            execute.assert_not_called();self.assertTrue(parent.failed)
    def test_missing_or_changed_source_refuses_before_process_spawn(self):
        for missing in (False,True):
            path='scripts/local/next-ten/witness_process.py';original=self.source[path]
            if missing:self.source.pop(path)
            else:self.source[path]+=b'\n# drift\n'
            with patch.object(m,'execute') as execute,self.assertRaises((p.ProtocolError,KeyError)):self.parent.handle(self.packet())
            execute.assert_not_called();self.source[path]=original;self.parent.seq=0
    def test_real_fds_require_exact_identity_direction_and_single_ownership(self):
        meta=self.channel.metadata();b.verify_fds(meta)
        for change in ({'request_fd':True},{'request_ino':'f'*16},{'response_fd':meta['request_fd']},{'protocol':'socket'}):
            with self.subTest(change=change),self.assertRaises(p.ProtocolError):b.verify_fds(meta|change)
        client=b.Client(root=self.root,binding=self.binding,hashes=self.hashes,meta=meta)
        # Transfer child ends, just as fork/exec creates independent fd tables.
        self.channel.request_write=self.channel.response_read=None
        client.close();newread,newwrite=os.pipe()
        try:client.close();os.fstat(newread);os.fstat(newwrite)
        finally:os.close(newread);os.close(newwrite)
        with self.assertRaises(p.ProtocolError):client.execute(self.value,root=self.root,prefix='phase:INSTALLED_IDENTITY',attempt_deadline=self.deadline,ledger_sha256=p.digest(b''))
    def test_unknown_target_or_out_of_order_phase_cannot_create_worker(self):
        self.parent.seq=2
        value=m.request(binding=self.binding,root=self.root,mode='installed_catalog',phase_id='I0',source_hashes=self.hashes,target='12345')
        with patch.object(m,'execute') as execute,self.assertRaises(p.ProtocolError):self.parent.handle(dict(version=1,binding=self.binding,seq=3,request=value,prefix='capture:I0'))
        execute.assert_not_called()
    def test_worker_gets_absolute_attempt_deadline_before_any_client_compile_or_spawn(self):
        read,write=os.pipe()
        try:
            for deadline in (False,float('nan'),float('inf'),time.monotonic()-1):
                with patch.object(m,'compile_request') as compile,patch.object(m,'_binary') as binary,self.assertRaises(p.ProtocolError):m.worker(self.value,write,attempt_deadline=deadline)
                compile.assert_not_called();binary.assert_not_called()
        finally:os.close(read);os.close(write)
    def test_client_rejects_source_mismatch_without_transmitting_or_local_fallback(self):
        meta=self.channel.metadata();client=b.Client(root=self.root,binding=self.binding,hashes=self.hashes,meta=meta)
        self.channel.request_write=self.channel.response_read=None;self.addCleanup(client.close)
        with patch.object(b,'send') as send,patch.object(m,'execute') as execute,self.assertRaises(p.ProtocolError):client.execute({**self.value,'source_hashes':{'scripts/local/x.py':'a'*64}},root=self.root,prefix='phase:INSTALLED_IDENTITY',attempt_deadline=self.deadline,ledger_sha256=p.digest(b''))
        send.assert_not_called();execute.assert_not_called()
    def test_real_anonymous_pipe_roundtrip_preserves_parent_waited_receipt_and_identity(self):
        meta=self.channel.metadata();meta['request_fd']=os.dup(meta['request_fd']);meta['response_fd']=os.dup(meta['response_fd'])
        client=b.Client(root=self.root,binding=self.binding,hashes=self.hashes,meta=meta);self.addCleanup(client.close);self.channel.parent_ready()
        results=[];errors=[]
        def consumer():
            try:results.append(client.execute(self.value,root=self.root,prefix='phase:INSTALLED_IDENTITY',attempt_deadline=self.deadline,ledger_sha256=p.digest(b'')))
            except BaseException as error:errors.append(error)
        def spawn(argv,**kwargs):
            self.assertEqual(argv[:5],(launch.PYTHON,'-I','-B',str(Path(m.__file__)),'--worker'));self.assertEqual(kwargs['pass_fds'],(int(argv[5]),))
            return subprocess.Popen([launch.PYTHON,'-I','-B','-c',FAKE_IDENTITY,argv[5]],**kwargs)
        self.parent.popen=spawn;thread=threading.Thread(target=consumer);thread.start()
        try:
            packet=b.receive(self.channel.request_read,self.deadline)
            plan=m.Plan(('source-fixed-synthetic',),{},None,5,self.base,'not-native','a'*64)
            with patch.object(m,'compile_request',return_value=plan):self.parent.handle(packet)
        finally:thread.join(timeout=6)
        self.assertFalse(thread.is_alive());self.assertEqual(errors,[]);self.assertEqual(len(results),1)
        receipt,reference=results[0];self.assertEqual(receipt['worker_exit'],0);self.assertEqual(receipt['child_exit'],0);self.assertTrue(receipt['reaped'])
        self.assertEqual(self.parent.targets['installed'].system_identifier,'12345');self.assertEqual(self.parent.workers[0]['observation'],receipt['observation']);self.assertEqual(client.seq,1)
        self.assertEqual(p.decode(p.read_ref(reference,root=self.root,limit=p.MAX_BYTES),'CommandReceipt'),receipt)
        self.assertTrue(self.parent.cleanup()[0]['group_absent'])

    def test_sigkill_controller_during_silent_fake_native_is_waited_and_reaped_before_all_leases_exit(self):
        fake=self.base/'fake.py';fake.write_text(FAKE_WORKER);facts=self.base/'facts.json';events=[];killed=[]
        meta=self.channel.metadata()
        controller=subprocess.Popen([launch.PYTHON,'-I','-B','-c',FAKE_CONTROLLER,str(meta['request_fd'])],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,pass_fds=self.channel.child_fds(),start_new_session=True)
        self.addCleanup(lambda:controller.poll() is None and controller.kill());self.addCleanup(controller.wait,timeout=3)
        self.channel.parent_ready();self.parent.controller=controller;self.parent.deadline=time.monotonic()+8
        plan=m.Plan(('source-fixed-synthetic',),{},None,8,self.base,'not-native','a'*64)
        def spawn(argv,**kwargs):
            self.assertEqual(argv[:3],(launch.PYTHON,'-I','-B'));self.assertEqual(argv[3:5],(str(Path(m.__file__)),'--worker'))
            self.assertEqual(kwargs['pass_fds'],(int(argv[5]),));self.assertEqual(kwargs['env'],{'HOME':str(self.root/'home'),'PATH':m.f.PATH,'LANG':'en_US.UTF-8','LC_ALL':'en_US.UTF-8'});self.assertTrue(kwargs['start_new_session'])
            return subprocess.Popen([launch.PYTHON,'-I','-B',str(fake),argv[5],str(facts)],**kwargs)
        self.parent.popen=spawn
        def kill_owned_controller():
            until=time.monotonic()+4
            while time.monotonic()<until:
                if facts.exists():
                    try:data=json.loads(facts.read_bytes())
                    except ValueError:time.sleep(.005);continue
                    if data['pid']==self.parent.workers[0]['child'].pid:
                        os.kill(controller.pid,signal.SIGKILL);killed.append(data);OBSERVATIONS.append(dict(case='owned-fake-controller-sigkill',controller_pid=controller.pid,family=data));return
                time.sleep(.005)
        @contextmanager
        def lease(name):
            events.append('enter:'+name)
            try:yield
            finally:
                self.assertTrue(self.parent.workers);self.assertTrue(all(v['child'].poll() is not None and m._group_absent(v['child'].pid) for v in self.parent.workers))
                with self.assertRaisesRegex(ValueError,'RECONCILIATION'):q.assert_clear(self.base)
                events.append('exit:'+name)
        for name in ('stdout','stderr'):outer.exclusive(self.root/('controller.'+name))
        watcher=threading.Thread(target=kill_owned_controller);watcher.start()
        try:
            with self.assertRaisesRegex(ValueError,'UNKNOWN'),ExitStack() as locks:
                for name in ('controller','preview','witness'):locks.enter_context(lease(name))
                marker=locks.enter_context(q.begin(self.base,attempt_root=self.root));marker.track(controller,controller=True);self.parent.marker=marker
                controller.stdin.write(p.canonical(self.packet()));controller.stdin.close()
                with patch.object(m,'compile_request',return_value=plan):result=outer.collect(controller,root=self.root,deadline=self.parent.deadline,cancelled=[False],broker_parent=self.parent)
                events.append('parent-waited');self.assertEqual(result['actual_exit'],-signal.SIGKILL);self.assertTrue(result['all_worker_groups_absent']);self.assertFalse(result['reaped']);self.assertEqual(result['cleanup_status'],'UNKNOWN');self.assertTrue(result['cancelled'])
        finally:watcher.join(timeout=5)
        self.assertFalse(watcher.is_alive());self.assertEqual(len(killed),1);self.assertEqual(killed[0]['pgid'],killed[0]['native_pgid']);self.assertEqual(killed[0]['uid'],os.getuid());self.assertLessEqual(killed[0]['deadline'],self.parent.deadline)
        self.assertEqual(events[-4:],['parent-waited','exit:witness','exit:preview','exit:controller']);self.assertTrue(q.location(self.base).exists())
        OBSERVATIONS.append(dict(case='owned-fake-parent-cleanup',result=result,events=events,parent_pid=os.getpid(),uid=os.getuid()))
        observed=result['workers'][0];self.assertEqual(observed['pid'],killed[0]['pid']);self.assertTrue(observed['group_absent']);self.assertIsNotNone(observed['actual_exit'])
        # Existing raw observation is retained even though first command failed.
        path=self.root/p.ARTIFACT_NAMES['phase:INSTALLED_IDENTITY:observation'];self.assertTrue(path.exists())
    def test_unknown_cleanup_keeps_begin_marker_before_any_lease_exit_and_blocks_new_admission(self):
        child=subprocess.Popen([launch.PYTHON,'-I','-B','-c','pass'],stdout=subprocess.PIPE,stderr=subprocess.PIPE,start_new_session=True)
        child.wait(timeout=3);self.addCleanup(child.stdout.close);self.addCleanup(child.stderr.close)
        self.parent.workers=[dict(child=child,seq=1,phase_id='INSTALLED_IDENTITY',command_id='installed-identity',absent=False,observation=None)]
        for name in ('stdout','stderr'):outer.exclusive(self.root/('controller.'+name))
        @contextmanager
        def lease():
            yield
            with self.assertRaisesRegex(ValueError,'RECONCILIATION'):q.assert_clear(self.base)
        with patch.object(q,'_absent',return_value=False),self.assertRaisesRegex(ValueError,'UNKNOWN'),ExitStack() as locks:
            for _ in range(3):locks.enter_context(lease())
            marker=locks.enter_context(q.begin(self.base,attempt_root=self.root));marker.handles=[child]
            with patch.object(m,'reap',return_value=False):
                result=outer.collect(child,root=self.root,deadline=time.monotonic()+1,cancelled=[False],broker_parent=self.parent)
                self.assertFalse(result['reaped']);self.assertFalse(result['all_worker_groups_absent'])
            self.assertEqual(json.loads(q.location(self.base).read_bytes())['status'],'INFLIGHT')


class BrokerV2Pure(unittest.TestCase):
    """Only packet validators/inert endpoint state; never a minted parent model."""
    def packet(self,epoch='prefixture'):
        return dict(version=2,epoch=epoch,binding=BINDING,seq=4,control='creation-checkpoint')

    def test_control_is_zero_payload_not_an_additional_program_command(self):
        for epoch in ('prefixture','ready'):
            self.assertEqual(b.validate_control(self.packet(epoch),expected_epoch=epoch,binding=BINDING),self.packet(epoch))
        self.assertEqual(len(b.program.program()),219)
        self.assertEqual(b.program.program()[3][:2],('native','FOUNDATION123'))
        self.assertEqual(b.program.program()[4][:2],('identity','BOOTSTRAP_IDENTITY'))
        self.assertEqual(123+sum(mode=='mutation' for mode,_,_,_ in b.program.program()),224)

    def test_control_rejects_extra_candidate_metadata_epoch_bool_count_or_request(self):
        for change in ({'version':1},{'version':True},{'epoch':'ready'},{'seq':True},{'seq':5},
            {'control':'identity'},{'resources':{}},{'native_exit':0},{'policy':{}},{'request':{}},
            {'binding':{**BINDING,'challenge':'9'*32}}):
            with self.subTest(change=change),self.assertRaises(p.ProtocolError):
                b.validate_control(self.packet()|change,expected_epoch='prefixture',binding=BINDING)

    def test_parent_constructor_without_genuine_minted_authority_refuses_before_io(self):
        with patch.object(b,'send',side_effect=AssertionError('NO_IO')),\
             patch.object(m,'execute_v2',side_effect=AssertionError('NO_PROCESS')):
            for value in (None,{},SimpleNamespace(before={'epoch':'prefixture'})):
                with self.subTest(value=type(value).__name__),self.assertRaises(p.ProtocolError) as caught:
                    b.ParentV2(authority=value,expected_epoch='prefixture',controller=None,channel=None)
                self.assertEqual(caught.exception.code,'UNSUPPORTED')

    def client(self):
        client=object.__new__(b.ClientV2)
        client.root=REAL_ROOT/'.tmp/w-0123456789abcdef';client.binding=BINDING
        client.epoch='prefixture';client.seq=4;client.created_ref=None
        client.failed=False;client.write=101;client.read=102
        return client

    def test_client_control_only_fixed_parent_ref_without_reading_external_baseline(self):
        import witness_parent_store as store
        client=self.client();reference={'path':str(store.paths(client.root)[1]['created']),'sha256':'a'*64}
        answer=dict(**self.packet(),created=reference)
        with patch.object(b,'send') as send,patch.object(b,'receive',return_value=answer),\
             patch.object(p,'read_ref',side_effect=AssertionError('NO_EXTERNAL_BASELINE_READ')):
            self.assertEqual(client.creation_checkpoint(attempt_deadline=123),reference)
        self.assertEqual(b.decode(send.call_args.args[1]),self.packet())
        self.assertEqual(client.seq,4);self.assertFalse(client.failed)
        with patch.object(b,'send') as send,self.assertRaises(p.ProtocolError):client.creation_checkpoint(attempt_deadline=123)
        send.assert_not_called()

    def test_client_control_wrong_order_foreign_parent_ref_or_epoch_latches_failure(self):
        import witness_parent_store as store
        for change in ('before_native','after_identity','epoch','path','payload','v1'):
            client=self.client();reference={'path':str(store.paths(client.root)[1]['created']),'sha256':'a'*64}
            answer=dict(**self.packet(),created=reference)
            if change=='before_native':client.seq=3
            elif change=='after_identity':client.seq=5
            elif change=='epoch':answer['epoch']='ready'
            elif change=='path':answer['created']['path']='/foreign/created.json'
            elif change=='payload':answer['resources']={}
            else:answer['version']=1
            with self.subTest(change=change),patch.object(b,'send') as send,\
                 patch.object(b,'receive',return_value=answer),self.assertRaises(p.ProtocolError):
                client.creation_checkpoint(attempt_deadline=123)
            if change in ('before_native','after_identity'):send.assert_not_called()
            else:self.assertTrue(client.failed)


if __name__=='__main__':unittest.main(verbosity=2)
