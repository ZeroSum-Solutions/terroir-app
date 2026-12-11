"""Inert complete modeled native gateway, immutable raw frames and strict negatives."""
from copy import deepcopy
from dataclasses import replace
from pathlib import Path
import runpy
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import witness_protocol as p
import witness_profile as f
import witness_docker as d
import witness_docker_native as n
import witness_docker_v2 as v
import witness_bootstrap as b
import witness_docker_transport as t
from witness_framing import decode_response, decode_request

M = runpy.run_path(str(Path(__file__).with_name('witness_docker.test.py')))
NONCE = 'a'*64
ROOT = f.ROOT/'.tmp/w-0123456789abcdef'
PROTECTED = frozenset({'0'*64,'original'})


class Model:
    def __init__(self, epoch='prefixture', root=ROOT, retainer=None):
        self.epoch,self.root,self.retainer=epoch,root,retainer
        self.policy=n.policy_v2(expected_epoch=epoch,creation_label=NONCE)
        self.state=v.initial_state(binding=M['BINDING'],protected=PROTECTED,ctx=M['ctx'](),
            root=root,expected_epoch=epoch,native_policy=self.policy,creation_label=NONCE)
        self.raw={};self.script=[]

    def run(self, log_body=None, chunked=False):
        old=M['Harness']().prepare().add('db').add('storage').finish('storage').add('auth').finish('auth')
        for request,_decision,response in old.script:
            body=None
            if '/logs?' in request.target and log_body is not None:
                response=M['resp'](200,log_body,chunked=chunked)
            if request.target.endswith('/volumes/create'):
                body=d.load_json(response.body);body['Labels'][n.CREATION_LABEL]=NONCE
            elif request.target.endswith('/json') and request.target.startswith('/v1.51/containers/') and response.status==200:
                body=d.load_json(response.body)
                if body['Id']==M['IDS']['db']:body['HostConfig']['RestartPolicy']={'Name':'no','MaximumRetryCount':0}
            if body is not None:response=M['resp'](response.status,body,method=request.method)
            decision=v.evaluate(request,self.state,profile=f.fixed_profile())
            frames=v.frame_refs(root=self.root,seq=len(self.state.events)+1,
                native=request.raw,effective=decision.wire,response=response.raw)
            for key,data in (('native_request',request.raw),('effective_request',decision.wire),('daemon_response',response.raw)):
                self.raw[frames[key]['path']]=data
            if self.retainer is not None:
                actual=self.retainer.capture_frames(seq=len(self.state.events)+1,
                    native=request.raw,effective=decision.wire,response=response.raw)
                assert actual==frames
            self.state,event=v.observe(decision,response,self.state,at='2026-10-15T00:00:00Z',
                request_id=f'{len(self.script)+1:032x}',frames=frames)
            assert not self.state.failed
            if self.retainer is not None:
                self.retainer(event,response.body if decision.endpoint=='logs' else None)
            self.script.append((request,decision,response))
        return self

    def jobs(self):
        result=[]
        for role in ('storage','auth'):
            cid=M['IDS'][role];events=[x for x in self.state.events if x['resource_id']==cid]
            fields={}
            for key,endpoint in (('created_event','create'),('started_event','start'),
                ('wait_event','logs'),('inspected_exit_event','inspect'),('delete_event','delete')):
                event=next(e for e in events if e['endpoint_id']==endpoint)
                path=str(self.root/f'{role}-{key}.json');data=p.canonical(event)
                self.raw[path]=data;fields[key]={'path':path,'sha256':p.digest(data)}
            data=next(response.body for request,decision,response in self.script
                      if decision.endpoint=='logs' and decision.target==cid)
            path=str(self.root/f'{role}.logs');self.raw[path]=data
            pin=next(pin for pin in f.IMAGES if pin.role==role)
            result.append(dict(version=1,binding=M['BINDING'],role=role,container_id=cid,
                image_id=pin.image_id,repo_digest=pin.repo_digest,network_id=M['NET'],
                command_profile=role+'-migrate',logs={'path':path,'sha256':p.digest(data)},**fields))
        return result

    def replay(self,events=None,reader=None,**changes):
        jobs=self.jobs();args=dict(binding=M['BINDING'],root=self.root,protected=PROTECTED,
            profile=f.fixed_profile(),reader=reader or (lambda ref:self.raw[ref['path']]),
            ctx=M['ctx'](),expected_epoch=self.epoch,native_policy=self.policy,creation_label=NONCE)
        args.update(changes)
        return v.validate_ledger(self.state.events if events is None else events,jobs,**args)


class GatewayV2(unittest.TestCase):
    def test_complete_actual_production_replay_both_epochs_private_frames_and_v1_refuses(self):
        for epoch in ('prefixture','ready'):
            model=Model(epoch).run();result=model.replay()
            self.assertEqual(result['status'],'PASS');self.assertEqual(result['jobs'],2)
            self.assertEqual(result['events'],len(model.script))
            self.assertEqual(len(model.raw),len(model.script)*3+12)
            self.assertNotIn(M['SECRET'].jwt.encode(),d.ledger(model.state))
            with self.assertRaises(p.ProtocolError):d.evaluate(model.script[0][0],model.state,profile=f.fixed_profile())
            with self.assertRaises(p.ProtocolError):d.validate_ledger(model.state.events,model.jobs(),
                binding=M['BINDING'],protected=PROTECTED,profile=f.fixed_profile(),reader=lambda ref:model.raw[ref['path']])

    def test_native_input_kept_and_exact_effective_restart_volume_nonce_only(self):
        model=Model().run()
        for event,(request,decision,response) in zip(model.state.events,model.script):
            self.assertEqual(model.raw[event['native_request']['path']],request.raw)
            self.assertEqual(model.raw[event['effective_request']['path']],decision.wire)
            self.assertEqual(model.raw[event['daemon_response']['path']],response.raw)
            if decision.endpoint=='volume-create':
                self.assertNotIn(n.CREATION_LABEL,d.load_json(request.body)['Labels'])
                self.assertEqual(d.load_json(decode_request([decision.wire]).body)['Labels'][n.CREATION_LABEL],NONCE)
            if decision.endpoint=='create' and decision.role=='db':
                self.assertEqual(d.load_json(request.body)['HostConfig']['RestartPolicy']['Name'],'unless-stopped')
                self.assertEqual(d.load_json(decode_request([decision.wire]).body)['HostConfig']['RestartPolicy']['Name'],'no')

    def test_raw_tampering_missing_canned_effective_response_or_foreign_ref_refuses(self):
        for change in ('missing','native','effective','response','foreign','alias','hash_only'):
            model=Model().run();events=deepcopy(list(model.state.events));event=next(e for e in events if e['endpoint_id']=='create')
            if change=='foreign':event['native_request']['path']=str(ROOT.parent/'foreign.raw')
            elif change=='alias':event['effective_request']=deepcopy(event['native_request'])
            elif change=='hash_only':del event['native_request']
            elif change=='missing':model.raw.pop(event['native_request']['path'])
            else:
                key={'native':'native_request','effective':'effective_request','response':'daemon_response'}[change]
                model.raw[event[key]['path']]=b'canned';event[key]['sha256']=p.digest(b'canned')
            with self.subTest(change=change),self.assertRaises((p.ProtocolError,KeyError)):
                model.replay(events)

    def test_cannot_choose_epoch_policy_nonce_from_event_and_all_paths_before_reader(self):
        for change in ('epoch','policy','nonce','seq','version','unknown'):
            model=Model().run();events=deepcopy(list(model.state.events));calls=[]
            if change=='epoch':events[0]['epoch']='ready'
            elif change=='policy':events[0]['native_policy_sha256']='b'*64
            elif change=='nonce':events[0]['observation']['facts']['creation_label']=NONCE
            elif change=='seq':events[0]['seq']=10001
            elif change=='version':events[0]['version']=1
            else:events[0]['allow']=True
            with self.subTest(change=change),self.assertRaises(p.ProtocolError):
                model.replay(events,reader=lambda ref:(calls.append(ref),model.raw[ref['path']])[1])
            if change!='nonce':self.assertEqual(calls,[])

    def test_wrong_daemon_volume_nonce_or_restart_and_foreign_mounts_refuse(self):
        for change in ('nonce','restart','mount','loopback','protected'):
            model=Model().run();event=next(e for e in model.state.events if e['endpoint_id']==
                ('volume-create' if change=='nonce' else 'inspect'))
            seq=event['seq'];request,decision,response=model.script[seq-1]
            prior=v.initial_state(binding=M['BINDING'],protected=PROTECTED,ctx=M['ctx'](),root=ROOT,
                expected_epoch=model.epoch,native_policy=model.policy,creation_label=NONCE)
            for i in range(seq-1):
                r,q,a=model.script[i];frames={k:model.state.events[i][k] for k in ('native_request','effective_request','daemon_response')}
                prior,_=v.observe(q,a,prior,at=model.state.events[i]['at'],request_id=model.state.events[i]['request_id'],frames=frames)
            body=d.load_json(response.body)
            if change=='nonce':body['Labels'][n.CREATION_LABEL]='b'*64
            elif change=='restart':body['HostConfig']['RestartPolicy']['Name']='unless-stopped'
            elif change=='mount':body['Mounts'][0]['Name']='foreign'
            elif change=='loopback':body['NetworkSettings']['Ports']['5432/tcp'][0]['HostIp']='0.0.0.0'
            else:body['Id']='0'*64
            response=M['resp'](response.status,body)
            frames=v.frame_refs(root=ROOT,seq=seq,native=request.raw,effective=decision.wire,response=response.raw)
            state,last=v.observe(decision,response,prior,at=event['at'],request_id=event['request_id'],frames=frames)
            with self.subTest(change=change):self.assertTrue(state.failed);self.assertEqual(last['decision'],'DENY')

    def test_byte_budget_exact_frame_per_event_and_duplicate_job_exit_fails(self):
        model=Model().run()
        with patch.object(v,'MAX_RETAINED_BYTES',1),self.assertRaises(p.ProtocolError):model.replay()
        events=deepcopy(list(model.state.events));events[-1]['seq']-=1
        with self.assertRaises(p.ProtocolError):model.replay(events)
        events=deepcopy(list(model.state.events));event=next(e for e in events if e['endpoint_id']=='inspect' and not e['observation']['facts']['running'])
        event['observation']['facts']['exit_code']=False
        with self.assertRaises(p.ProtocolError):model.replay(events)


class DurableV2(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(dir='/private/tmp');self.addCleanup(self.temp.cleanup)
        self.base=Path(self.temp.name).resolve();(self.base/'.tmp').mkdir(mode=0o700)
        self.root=self.base/'.tmp/w-0123456789abcdef';self.root.mkdir(mode=0o700)
        self.patch=patch.object(f,'ROOT',self.base);self.patch.start();self.addCleanup(self.patch.stop)
        self.policy=n.policy_v2(expected_epoch='prefixture',creation_label=NONCE);self.ctx=M['ctx']()

    def retainer(self):return b.RetainerV2(root=self.root,binding=M['BINDING'],expected_epoch='prefixture',
        native_policy=self.policy,creation_label=NONCE,ctx=self.ctx)

    def test_complete_durable_before_release_roundtrip_exact_rawbytes_hashes_private_modes(self):
        retainer=self.retainer();model=Model(root=self.root,retainer=retainer).run()
        result={'failed':False,'events':model.state.events,'ledger':d.ledger(model.state),
            'logs':{M['IDS'][r]:b'\x01\0\0\0\0\0\0\x02ok' for r in ('storage','auth')}}
        resources,ref,jobs=retainer.finish(result,protected=PROTECTED)
        self.assertEqual(len(jobs),2);self.assertEqual(resources['volume'],f.VOLUME)
        envelope=d.load_json(p.read_ref(ref,root=self.root,limit=p.MAX_BYTES))
        self.assertEqual(envelope['version'],2)
        for event in model.state.events:
            for key in ('native_request','effective_request','daemon_response'):
                self.assertEqual(p.read_ref(event[key],root=self.root,limit=p.MAX_BYTES),model.raw[event[key]['path']])
        for file in self.root.iterdir():self.assertEqual(file.stat().st_mode&0o777,0o600)

    def test_missing_changed_retention_cannot_retain_event_or_publish(self):
        retainer=self.retainer();model=Model(root=self.root).run();event=model.state.events[0]
        with self.assertRaises(p.ProtocolError):retainer(event,None)
        r,q,a=model.script[0];retainer.capture_frames(seq=1,native=r.raw,effective=q.wire,response=a.raw)
        (Path(event['native_request']['path'])).write_bytes(b'changed')
        with self.assertRaises(p.ProtocolError):retainer(event,None)
        self.assertEqual(retainer.events,[])

    def test_budget_and_duplicate_retention_refuse_before_another_write(self):
        retainer=self.retainer()
        with patch.object(v,'MAX_RETAINED_BYTES',1),self.assertRaises(p.ProtocolError):
            retainer.capture_frames(seq=1,native=b'aa',effective=b'bb',response=None)
        self.assertEqual(list(self.root.iterdir()),[])
        retainer.capture_frames(seq=1,native=b'a',effective=b'b',response=None)
        with self.assertRaises(p.ProtocolError):retainer.capture_frames(seq=1,native=b'a',effective=b'b',response=None)

    def test_v1_session_refuses_v2_retainer_and_v2_constructor_selects_fixed_serve_without_socket(self):
        upstream=t.FixedDockerSocket(lambda timeout:None);retainer=self.retainer()
        with self.assertRaises(p.ProtocolError):b.GatewaySession(root=self.root,binding=M['BINDING'],protected=PROTECTED,
            upstream=upstream,ctx=self.ctx,retainer=retainer)
        with patch('socket.socket',side_effect=AssertionError('NO_SOCKET')):
            session=b.GatewaySessionV2(root=self.root,binding=M['BINDING'],protected=PROTECTED,
                upstream=upstream,ctx=self.ctx,retainer=retainer,expected_epoch='prefixture',
                native_policy=self.policy,creation_label=NONCE)
        self.assertIs(session.serve,t.serve_v2);self.assertIsNone(session.thread)
        with self.assertRaises(p.ProtocolError):b.GatewaySessionV2(root=self.root,binding=M['BINDING'],protected=PROTECTED,
            upstream=upstream,ctx=self.ctx,retainer=retainer,expected_epoch='ready',
            native_policy=n.policy_v2(expected_epoch='ready',creation_label=NONCE),creation_label=NONCE)

    def test_session_finish_shuts_active_descriptors_before_joining(self):
        upstream=t.FixedDockerSocket(lambda timeout:None);retainer=self.retainer()
        session=b.GatewaySessionV2(root=self.root,binding=M['BINDING'],protected=PROTECTED,
            upstream=upstream,ctx=self.ctx,retainer=retainer,expected_epoch='prefixture',
            native_policy=self.policy,creation_label=NONCE)
        order=[]
        # A hashable inert descriptor stands in for a root-registered connection.
        class Descriptor:
            def shutdown(self,how):order.append('shutdown')
        session.stop.register(Descriptor());session.listener=SimpleNamespace(close=lambda:order.append('listener-close'))
        session.thread=SimpleNamespace(join=lambda timeout:order.append('join'),is_alive=lambda:False)
        session.result={'unit':'only'};self.assertEqual(session.finish(),{'unit':'only'})
        self.assertEqual(order,['shutdown','listener-close','join'])


class InertTransport(unittest.TestCase):
    def test_effective_bytes_forwarded_and_raw_frames_retained_before_response_no_actual_socket(self):
        self.run_transport(False)

    def test_retention_failure_never_releases_actual_daemon_response(self):
        self.run_transport(True)

    def run_transport(self, fail=False, *, initial=None, request=None, response=None, cancel=None, retained=None):
        order=[];flag=t.GatewayCancellation()
        request=request or M['req']('HEAD','/_ping')
        response=response or M['resp'](200,headers={'Api-Version':f.DAEMON_API_VERSION},method='HEAD')
        class Connection:
            def __init__(self,raw,client=False):self.raw=raw;self.client=client;self.sent=[];self.shutdowns=[];self.reads=0
            def settimeout(self,timeout):
                if not self.client and cancel=='send':flag.set()
            def shutdown(self,how):self.shutdowns.append(how)
            def recv(self,count):
                self.reads+=1
                if self.client and cancel=='header' and self.reads==1:
                    raw,self.raw=self.raw[:-2],self.raw[-2:];return raw
                if self.client and cancel=='header':flag.set()
                raw,self.raw=self.raw[:count],self.raw[count:];return raw
            def sendall(self,data):
                self.sent.append(data);order.append('client-response' if self.client else 'upstream-send')
                if self.client:flag.set()
            def __enter__(self):return self
            def __exit__(self,*args):pass
        client=Connection(request.raw,True);daemon=Connection(response.raw)
        class Listener:
            def settimeout(self,timeout):pass
            def accept(self):return client,None
        class Owned:
            def __init__(self):self.listener=Listener()
        class Upstream:
            def acquire(self,*args,**kwargs):return daemon
        class Retainer:
            def capture_frames(self,**args):
                order.append('retain-frames')
                if fail:raise p.ProtocolError('IO')
                return v.frame_refs(root=ROOT,**args)
            def __call__(self,event,logs):
                order.append('retain-event');self.event=event
        retainer=retained or Retainer();policy=n.policy_v2(expected_epoch='prefixture',creation_label=NONCE)
        with patch.object(t,'OwnedSocket',Owned),patch.object(t,'FixedDockerSocket',Upstream),\
             patch('socket.socket',side_effect=AssertionError('NO_NETWORK')),\
             patch.object(v,'initial_state',side_effect=(lambda **kwargs:initial) if initial is not None else v.initial_state):
            result=t.serve_v2(Owned(),Upstream(),binding=M['BINDING'],profile=f.fixed_profile(),
                stop=flag,protected=PROTECTED,ctx=M['ctx'](),retain=retainer,root=initial.root if initial is not None else ROOT,
                expected_epoch='prefixture',native_policy=policy,creation_label=NONCE)
        if cancel or initial is not None:
            return SimpleNamespace(result=result,client=client,daemon=daemon,order=order,retainer=retainer,stop=flag)
        self.assertEqual(daemon.sent,[request.raw])
        if fail:
            self.assertTrue(result['failed']);self.assertEqual(client.sent,[])
            self.assertEqual(order,['upstream-send','retain-frames'])
        else:
            self.assertFalse(result['failed']);self.assertEqual(client.sent,[response.raw])
            self.assertEqual(order,['upstream-send','retain-frames','retain-event','client-response'])
            self.assertEqual(retainer.event['epoch'],'prefixture')


    def prefix(self, model, count):
        state=v.initial_state(binding=M['BINDING'],protected=PROTECTED,ctx=M['ctx'](),root=model.root,
            expected_epoch=model.epoch,native_policy=model.policy,creation_label=NONCE)
        for index in range(count):
            request,decision,response=model.script[index];event=model.state.events[index]
            state,_=v.observe(decision,response,state,at=event['at'],request_id=event['request_id'],
                frames={k:event[k] for k in ('native_request','effective_request','daemon_response')})
        return state

    def test_partial_start_header_cancel_and_final_send_cancel_cannot_forward_mutation(self):
        model=Model().run();index=next(i for i,(_,decision,_) in enumerate(model.script)
                                      if decision.endpoint=='start' and decision.role=='db')
        initial=self.prefix(model,index);request=model.script[index][0]
        self.assertEqual([(x['id'],x['started']) for x in initial.containers],[(M['IDS']['db'],False)])
        for cancel in ('header','send'):
            result=self.run_transport(initial=initial,request=request,cancel=cancel)
            with self.subTest(cancel=cancel):
                self.assertTrue(result.result['failed']);self.assertTrue(result.stop.is_set())
                self.assertEqual(result.daemon.sent,[]);self.assertEqual(result.client.sent,[])
                self.assertTrue(result.client.shutdowns)
                if cancel=='send':self.assertTrue(result.daemon.shutdowns)

    def test_large_valid_multiplex_retained_blobs_revalidate_and_replay(self):
        body=b'\x01\0\0\0'+(70000).to_bytes(4,'big')+b'x'*70000
        for chunked in (False,True):
            model=Model().run(log_body=body,chunked=chunked)
            self.assertEqual(model.replay()['status'],'PASS')


class DenyRetention(unittest.TestCase):
    setUp=DurableV2.setUp
    retainer=DurableV2.retainer
    def test_policy_deny_hashes_actual_empty_effective_wire_and_persists_event(self):
        retainer=self.retainer();model=Model(root=self.root,retainer=retainer).run()
        request=M['req']('POST',M['path']('/containers/prune'))
        decision=v.evaluate(request,model.state,profile=f.fixed_profile())
        self.assertFalse(decision.allowed);self.assertEqual(decision.wire,b'')
        self.assertEqual(decision.after,p.digest(b''))
        frames=retainer.capture_frames(seq=len(model.state.events)+1,native=request.raw,effective=b'',response=None)
        state,event=v.observe(decision,None,model.state,at='2026-10-15T00:00:00Z',request_id='9'*32,frames=frames)
        retainer(event,None)
        self.assertTrue(state.failed);self.assertEqual(event['decision'],'DENY')
        reference=retainer.references[event['seq']]
        self.assertEqual(p.decode(p.read_ref(reference,root=self.root,limit=p.MAX_BYTES),'GatewayEventV2'),event)
        self.assertEqual(p.read_ref(event['effective_request'],root=self.root,limit=p.MAX_BYTES),b'')


    def test_rejected_logs_no_job_projection_but_real_private_deny_and_frames_durable(self):
        retainer=self.retainer();model=Model(root=self.root).run();helper=InertTransport()
        index=next(i for i,(_,decision,_) in enumerate(model.script) if decision.endpoint=='logs')
        initial=helper.prefix(model,index)
        for i in range(index):
            request,decision,response=model.script[i]
            retainer.capture_frames(seq=i+1,native=request.raw,effective=decision.wire,response=response.raw)
            retainer(model.state.events[i],None)
        response=M['resp'](200,b'\x01\x00')
        result=helper.run_transport(initial=initial,request=model.script[index][0],response=response,retained=retainer)
        event=retainer.events[-1]
        self.assertTrue(result.result['failed']);self.assertEqual(event['decision'],'DENY')
        self.assertNotIn('storage',retainer.logs)
        self.assertEqual(p.read_ref(event['daemon_response'],root=self.root,limit=p.MAX_BYTES),response.raw)
        self.assertEqual(p.decode(p.read_ref(retainer.references[event['seq']],root=self.root,
            limit=p.MAX_BYTES),'GatewayEventV2'),event)
        self.assertTrue(result.client.sent[0].startswith(b'HTTP/1.1 403'))


if __name__=='__main__':unittest.main(verbosity=2)
