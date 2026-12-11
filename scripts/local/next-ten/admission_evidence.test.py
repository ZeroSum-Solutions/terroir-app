"""Pure shape/nonce wiring tests; mocked graph boundary is never a proof claim."""
from copy import deepcopy
import importlib.util
from pathlib import Path
import json
import os,tempfile,time
import unittest
from unittest.mock import Mock,patch
from types import SimpleNamespace
import admission_evidence as e
import fixture_completion_v2_root as ready

spec=importlib.util.spec_from_file_location('entry_evidence_fixture',Path(__file__).with_name('witness_admission.test.py'))
f=importlib.util.module_from_spec(spec);spec.loader.exec_module(f)


def fixture():
    bound=deepcopy(f.fixture()[0]);bound['epoch']='ready';manifest={'migrations':bound['migrations']}
    run=e.run_binding(purpose='auth',criterion='C1',challenge='4'*32)
    window=e.parent_window(run);root=e._root(window);blobs={}
    def retain(path,value):
        raw=e.p.canonical(value);ref={'path':str(path),'sha256':e.p.digest(raw)};blobs[ref['path']]=raw;return ref
    guards=[]
    for phase in ('before','after'):
        nonce=e.capture_membership(run,phase)['window']
        guards.append({'phase':phase,'window':nonce,'guard':retain(e._root(nonce)/'ready-guard.json',{'synthetic':'guard'})})
    report={'version':1,'substantive':'unchanged'}
    value={'version':2,'kind':e.KIND,'source':deepcopy(f.SOURCE),'identities':deepcopy(f.IDS),
        'run':run,
        'report_sha256':e.p.digest(e.p.canonical(report)),'window':window,
        'binding':retain(root/'binding.json',bound),'manifest':retain(root/'manifest.json',manifest),
        'target':'123','protected':{},'trusted':{'completion':{},'prerequisites':{}},'origin':{},'guards':guards}
    ref=retain(root/'admission.json',value)
    expected={'source':f.SOURCE,'identities':f.IDS,'purpose':'auth','criterion':'C1','challenge':'4'*32,
        'report':report,'binding_value':bound,'manifest':manifest,'reader':lambda ref:blobs[ref['path']],
        'source_reader':lambda name:(_ for _ in ()).throw(AssertionError('no live/source IO in structural test')),
        'execution_interval':dict(started_at='2026-10-15T00:59:00+00:00',completed_at='2026-10-15T01:01:00+00:00')}
    return value,ref,blobs,expected


class Evidence(unittest.TestCase):
    def test_expired_evidence_entry_does_not_dispatch_a_private_reader(self):
        _,ref,_,expected=fixture();reader=Mock(side_effect=AssertionError('expired dispatch'))
        with patch.object(time,'monotonic',return_value=601.),self.assertRaises(e.p.ProtocolError) as caught:
            e.verify(ref,**{**expected,'reader':reader},deadline=600.)
        self.assertEqual(caught.exception.code,'LIMIT');reader.assert_not_called()

    def test_verifier_input_concrete_source_and_private_leaves_keep_original_bound(self):
        import verify_contract as contract
        import witness_original
        with tempfile.TemporaryDirectory(dir=Path(tempfile.gettempdir()).resolve()) as folder:
            root=Path(folder);attempt=root/'attempt';attempt.mkdir(mode=0o700)
            work=root/'.tmp/next-ten-20261014';work.mkdir(parents=True)
            raw=b'owned synthetic';private=work/'auth-http-fixtures.json';private.write_bytes(raw);private.chmod(0o600)
            (root/'public.py').write_bytes(b'public synthetic')
            value=deepcopy(f.fixture()[0]);value['epoch']='ready';encoded=e.p.canonical(value)
            path=attempt/'schema-admission-input.json';path.write_bytes(encoded);path.chmod(0o600)
            proof=dict(version=2,kind='next-ten-admitted-verification',criterion='C1',source=value['source'],
                admission_input=dict(path=str(path),sha256=e.p.digest(encoded)))
            fake=SimpleNamespace(GOAL=root/'goal',types=SimpleNamespace(c=contract));clock=[599.9]
            with patch.object(contract,'ROOT',root),patch.object(e.commands.f,'ROOT',root),patch.object(witness_original,'completion_module',return_value=fake),patch.object(time,'monotonic',side_effect=lambda:clock[0]):
                bound=e.verifier_input(proof,{'identities':f.IDS,'migrations':value['migrations']},attempt,contract,deadline=600.)
                self.assertEqual(bound['deadline'],600.)
                actual_open,actual_fdopen=os.open,os.fdopen
                for name,arg in (('source_reader','public.py'),('reader',dict(path=str(private),sha256=e.p.digest(raw)))):
                    clock[0]=599.9
                    chain=e.witness._budget_reader(e.witness._budget_reader(bound[name],600.),600.)
                    self.assertEqual(chain(arg,deadline=600.),b'public synthetic' if name=='source_reader' else raw)
                    for altered in (None,True,600,599.,601.):
                        with self.subTest(reader=name,altered=altered),patch.object(os,'open',wraps=actual_open) as opening,self.assertRaises(e.p.ProtocolError) as caught:
                            bound[name](arg,deadline=altered)
                        self.assertEqual(caught.exception.code,'LIMIT');opening.assert_not_called()
                    clock[0]=599.9;reads=[];opened=[]
                    class Watch:
                        def __init__(self,handle):self.handle=handle
                        def __enter__(self):return self
                        def __exit__(self,*args):self.handle.close()
                        def fileno(self):return self.handle.fileno()
                        def read(self,*args):reads.append(True);return self.handle.read(*args)
                    def opening(*args,**kwargs):
                        fd=actual_open(*args,**kwargs);opened.append(fd);clock[0]=601.;return fd
                    with self.subTest(reader=name),patch.object(os,'open',side_effect=opening),patch.object(os,'fdopen',side_effect=lambda *a,**kw:Watch(actual_fdopen(*a,**kw))),self.assertRaises(ValueError):
                        chain(arg,deadline=600.)
                    self.assertEqual(len(opened),1);self.assertEqual(reads,[])

    def test_persistence_refuses_missing_or_invalid_bound_before_open(self):
        with tempfile.TemporaryDirectory(dir=Path(tempfile.gettempdir()).resolve()) as folder:
            for bad in (None,True,600,float('inf'),float('nan')):
                with self.subTest(deadline=bad),patch.object(e.os,'open',wraps=os.open) as opened,self.assertRaises(e.p.ProtocolError) as caught:
                    e._write(Path(folder),'binding.json',b'bounded',deadline=bad)
                self.assertEqual(caught.exception.code,'LIMIT');opened.assert_not_called()
            self.assertEqual(list(Path(folder).iterdir()),[])

    def test_structure_requires_graph_before_replaying_each_nonce_bound_capture(self):
        value,ref,_,expected=fixture()
        with patch.object(e,'_verify_graph') as graph,patch.object(ready,'verify_confirmed') as confirmed,patch.object(e,'verify_guards') as guard:
            result=e.verify(ref,**expected)
        graph.assert_called_once();confirmed.assert_not_called();guard.assert_called_once()
        self.assertEqual(result['ready_windows'],[row['window'] for row in value['guards']])
        self.assertEqual(guard.call_args.kwargs['run'],value['run'])
        self.assertEqual(guard.call_args.kwargs['execution_interval'],expected['execution_interval'])
    def test_actual_graph_refuses_missing_upstream_before_any_command_claim(self):
        _,ref,_,expected=fixture();error=ModuleNotFoundError('synthetic absent');error.name='witness_parent_authority'
        with patch.object(e.witness.importlib,'import_module',side_effect=error),patch.object(ready,'verify_confirmed') as confirmed,self.assertRaisesRegex(ValueError,'UNSUPPORTED'):
            e.verify(ref,**expected)
        confirmed.assert_not_called()
    def test_resealed_wrong_run_source_target_binding_or_report_refuses_before_graph(self):
        mutations=(lambda v:v['run'].update(challenge='5'*32),lambda v:v['source'].update(revision='c'*40),
            lambda v:v.update(identities={}),lambda v:v.update(target=True),lambda v:v.update(report_sha256='a'*64),
            lambda v:v.update(version=True),lambda v:v.update(extra='unknown'),
            lambda v:v['binding'].update(path='/private/tmp/foreign.json'))
        for mutate in mutations:
            with self.subTest(mutate=mutate):
                value,ref,blobs,expected=fixture();mutate(value);raw=e.p.canonical(value)
                blobs[ref['path']]=raw;ref['sha256']=e.p.digest(raw)
                with patch.object(e,'_verify_graph') as graph,self.assertRaises(ValueError):e.verify(ref,**expected)
                graph.assert_not_called()
    def test_old_guard_cannot_be_relabelled_as_another_window_or_duplicate_window(self):
        for mode in ('retag','duplicate','outer','missing'):
            value,ref,blobs,expected=fixture()
            if mode=='retag':value['guards'][0]['window']='9'*32
            elif mode=='duplicate':value['guards'][1]=deepcopy(value['guards'][0])
            elif mode=='outer':value['guards'][0]['window']=value['window']
            else:value['guards'].pop()
            raw=e.p.canonical(value);blobs[ref['path']]=raw;ref['sha256']=e.p.digest(raw)
            with self.subTest(mode=mode),patch.object(e,'_verify_graph') as graph,self.assertRaises(ValueError):e.verify(ref,**expected)
            graph.assert_not_called()
    def test_v2_outer_requires_ref_and_v1_inner_is_not_a_v2_fallback(self):
        _,ref,_,expected=fixture();report=expected.pop('report')
        for value in (report,{'version':2,'kind':e.LIVE,'report':report},
            {'version':2,'kind':e.LIVE,'report':report,'admission':ref,'unknown':True}):
            with self.subTest(value=value),patch.object(e,'verify') as verify,self.assertRaises(ValueError):e.unwrap(value,kind=e.LIVE,**expected)
            verify.assert_not_called()
    def test_forged_publisher_refuses_before_any_artifact_write(self):
        with patch.object(e,'_write') as write,self.assertRaises(ValueError):e.publish(object(),{},criterion='C1',challenge='a'*32)
        write.assert_not_called()
    def test_only_exact_two_registry_outputs_are_allowed_at_work_top_level(self):
        import witness_original
        raw=b'synthetic private registry';read=Mock(return_value=raw)
        fake=SimpleNamespace(GOAL=Path('/private/tmp/synthetic-goal'),types=SimpleNamespace(c=SimpleNamespace(regular=read)))
        work=e.commands.f.ROOT/'.tmp/next-ten-20261014'
        with patch.object(witness_original,'completion_module',return_value=fake):
            for name in ('auth-http-fixtures.json','browser-fixtures.json'):
                self.assertEqual(e.private_reader(dict(path=str(work/name),sha256=e.p.digest(raw))),raw)
            self.assertEqual(read.call_count,2);read.reset_mock()
            for path in (work/'status.json',work/'fixture-state.json',e.commands.f.ROOT/'.tmp/ownership.json',Path('//private/tmp/status.json')):
                with self.subTest(path=path),self.assertRaises(ValueError):e.private_reader(dict(path=str(path),sha256=e.p.digest(raw)))
            read.assert_not_called()
    def test_actual_private_leaf_gets_original_bound_before_body(self):
        import witness_original
        import verify_contract as io_contract
        with tempfile.TemporaryDirectory(dir=Path(tempfile.gettempdir()).resolve()) as folder:
            root=Path(folder);work=root/'.tmp/next-ten-20261014';work.mkdir(parents=True)
            path=work/'auth-http-fixtures.json';raw=b'owned synthetic';path.write_bytes(raw);path.chmod(0o600)
            ref={'path':str(path),'sha256':e.p.digest(raw)};clock=[599.9];reads=[]
            fake=SimpleNamespace(GOAL=root/'goal',types=SimpleNamespace(c=io_contract))
            actual_open,actual_fdopen=os.open,os.fdopen
            class Watch:
                def __init__(self,handle):self.handle=handle
                def __enter__(self):return self
                def __exit__(self,*args):self.handle.close()
                def fileno(self):return self.handle.fileno()
                def read(self,*args):reads.append(True);return self.handle.read(*args)
            def opened(*args,**kwargs):
                fd=actual_open(*args,**kwargs);clock[0]=601.;return fd
            with patch.object(e.commands.f,'ROOT',root),patch.object(witness_original,'completion_module',return_value=fake),patch.object(time,'monotonic',side_effect=lambda:clock[0]),patch.object(os,'open',side_effect=opened),patch.object(os,'fdopen',side_effect=lambda *a,**kw:Watch(actual_fdopen(*a,**kw))),self.assertRaises(ValueError):
                e.private_reader(ref,deadline=600.)
            self.assertEqual(reads,[])
    def test_admission_persistence_stops_before_next_dispatch_after_file_fsync(self):
        with tempfile.TemporaryDirectory(dir=Path(tempfile.gettempdir()).resolve()) as folder:
            root=Path(folder);clock=[599.9];opened=[];syncs=[]
            actual_open,actual_fsync=os.open,os.fsync
            def opening(path,*args,**kwargs):
                opened.append(Path(path));return actual_open(path,*args,**kwargs)
            def syncing(fd):
                actual_fsync(fd);syncs.append(fd);clock[0]=601.
            with patch.object(time,'monotonic',side_effect=lambda:clock[0]),patch.object(os,'open',side_effect=opening),patch.object(os,'fsync',side_effect=syncing),self.assertRaises(ValueError):
                e._write(root,'binding.json',b'owned synthetic',deadline=600.)
            self.assertEqual(opened,[root/'binding.json']);self.assertEqual(len(syncs),1)
            self.assertEqual((root/'binding.json').read_bytes(),b'owned synthetic')
    def test_browser_action_matrix_parent_ref_and_challenge_are_exact(self):
        import producer_record
        details=dict(matrix='320-daylight',action='bind',producer=dict(path=str(producer_record.path('a'*32,'before.json')),sha256='b'*64),registry_sha256='c'*64)
        run=e.run_binding(purpose='browser',criterion='C6',challenge='d'*32,browser=details)
        self.assertEqual(run['producer'],details['producer'])
        for key,value in (('matrix','999-daylight'),('action','execute'),('registry_sha256','bad'),('producer',{'path':'/private/tmp/status.json','sha256':'b'*64})):
            with self.subTest(key=key),self.assertRaises(ValueError):e.run_binding(purpose='browser',criterion='C6',challenge='d'*32,browser={**details,key:value})
        with self.assertRaises(ValueError):e.run_binding(purpose='browser',criterion='T0',challenge='d'*32,browser=details)


class ActualReadyCommandReplay(unittest.TestCase):
    def pair(self,challenge='a'*32):
        spec=importlib.util.spec_from_file_location('genuine_ready_fixture',Path(__file__).with_name('fixture_completion_v2_root.test.py'))
        module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
        blobs={};guards=[];records=[]
        for phase in ('before','after'):
            _,root,values,expected,record,_=module.ReadyAndCLI().guard_fixture(window=challenge,phase=phase)
            blobs.update(values);raw=e.p.canonical(record)
            ref=dict(path=str(root/'ready-guard.json'),sha256=e.p.digest(raw));blobs[ref['path']]=raw
            guards.append(dict(phase=phase,window=expected['window'],guard=ref));records.append(record)
        value=dict(trusted={key:expected[key] for key in ('completion','prerequisites')},protected=expected['protected'],guards=guards)
        kwargs=dict(run=expected['membership']['run'],source=expected['source'],identities=records[0]['before']['identities'],
            target=e.commands.Target('123'),reader=lambda ref:blobs[ref['path']],execution_interval=expected['execution_interval'])
        return value,blobs,records,kwargs

    def test_genuine_pair_parses_actual_sql_launch_receipts_and_order(self):
        value,_,_,kwargs=self.pair();e.verify_guards(value,**kwargs)
        self.assertEqual([row['phase'] for row in value['guards']],['before','after'])

    def test_stale_a_actual_sql_cannot_satisfy_resealed_b(self):
        old,oldblobs,oldrecords,_=self.pair('a'*32)
        value,blobs,records,kwargs=self.pair('b'*32)
        with self.assertRaises(ValueError):
            e.verify_guards(old,**{**kwargs,'reader':lambda ref:oldblobs[ref['path']]})
        e.verify_guards(value,**kwargs)  # B's genuine graph is valid first.
        for index,record in enumerate(records):
            oldwire=json.loads(oldblobs[oldrecords[index]['command']['path']]);ref=record['command']
            wire=json.loads(blobs[ref['path']]);launch=json.loads(blobs[wire['launch']['path']])
            stale=oldblobs[oldwire['input']['path']];blobs[wire['input']['path']]=stale
            wire['input']['sha256']=e.p.digest(stale);launch['input']=deepcopy(wire['input'])
            raw=e.p.canonical(launch);blobs[wire['launch']['path']]=raw;wire['launch']['sha256']=e.p.digest(raw)
            raw=e.p.canonical(wire);blobs[ref['path']]=raw;ref['sha256']=e.p.digest(raw)
            raw=e.p.canonical(record);row=value['guards'][index];blobs[row['guard']['path']]=raw;row['guard']['sha256']=e.p.digest(raw)
        # B windows/membership/paths/prerequisites/times and every outer hash
        # are valid. Only the actual captured SQL is from A. No verifier patch.
        with self.assertRaises(ValueError):e.verify_guards(value,**kwargs)

    def test_wrong_phase_parent_or_external_interval_refuses(self):
        for change in ('swap','duplicate','missing','outside','overlap','unknown-interval'):
            value,blobs,records,kwargs=self.pair()
            if change=='swap':value['guards'].reverse()
            elif change=='duplicate':value['guards'][1]=deepcopy(value['guards'][0])
            elif change=='missing':value['guards'].pop()
            elif change=='unknown-interval':kwargs['execution_interval']=None
            elif change=='outside':kwargs['execution_interval']={**kwargs['execution_interval'],'started_at':'2026-10-15T01:00:01+00:00'}
            else:
                record=records[1];wire=json.loads(blobs[record['command']['path']]);launch=json.loads(blobs[wire['launch']['path']])
                wire['started_at']=launch['started_at']='2026-10-15T01:00:00+00:00'
                raw=e.p.canonical(launch);blobs[wire['launch']['path']]=raw;wire['launch']['sha256']=e.p.digest(raw)
                raw=e.p.canonical(wire);blobs[record['command']['path']]=raw;record['command']['sha256']=e.p.digest(raw)
                raw=e.p.canonical(record);ref=value['guards'][1]['guard'];blobs[ref['path']]=raw;ref['sha256']=e.p.digest(raw)
            with self.subTest(change=change),self.assertRaises(ValueError):e.verify_guards(value,**kwargs)

    def test_capture_parent_and_browser_action_are_independently_derived(self):
        run=e.run_binding(purpose='auth',criterion='C1',challenge='a'*32)
        before=e.capture_membership(run,'before');after=e.capture_membership(run,'after')
        self.assertEqual(before['parent_window'],e.parent_window(run))
        self.assertEqual(len({before['window'],after['window'],before['parent_window']}),3)
        other={**run,'challenge':'b'*32};self.assertNotEqual(before,e.capture_membership(other,'before'))
        import producer_record
        detail=dict(matrix='320-daylight',action='bind',producer=dict(path=str(producer_record.path('c'*32,'before.json')),sha256='d'*64),registry_sha256='e'*64)
        first=e.run_binding(purpose='browser',criterion='C1',challenge='a'*32,browser=detail)
        second=e.run_binding(purpose='browser',criterion='C1',challenge='a'*32,browser={**detail,'action':'readback'})
        self.assertNotEqual(e.parent_window(first),e.parent_window(second))


if __name__=='__main__':unittest.main(verbosity=2)
