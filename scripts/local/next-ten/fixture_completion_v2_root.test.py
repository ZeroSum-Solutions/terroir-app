"""Root adapter program replay using synthetic memory artifacts and fake IO."""
import base64
from contextlib import ExitStack
from copy import deepcopy
import importlib.util
import json
from pathlib import Path
from types import SimpleNamespace
import sys
import unittest
from unittest.mock import Mock,patch
import fixture_completion_v2_root as r
import fixture_completion_v2_capture as capture
import fixture_completion_v2_contract as contract
import witness_commands as commands
import witness_protocol as p
import witness_ready as ready
import witness_ready_test_data as fx
import admission_evidence as evidence


def captured(values,root,stage,body,result,expected,window=None,membership=None):
    """Synthetic actual-shaped command, never a claimed execution receipt."""
    folder=root/stage
    def ref(name,raw):
        path=folder/name;values[str(path)]=raw;return capture.reference(path,raw)
    input_ref=ref('input.sql',body)
    launch={'version':2,'stage':stage,'source':expected['source'],'target':'123',
      'prerequisites_sha256':r.ready_prerequisites(expected,window,membership) if stage==capture.READY_GUARD else p.digest(p.canonical(expected)),'argv':list(capture.ARGV),
      'environment':'fixed-local-synthetic-postgres-v1','input':input_ref,
      'pid':12345,'pgid':12345,'started_at':'2026-10-15T01:00:00+00:00'}
    record={'version':2,'kind':'next-ten-ready-admission-guard-sql' if stage==capture.READY_GUARD else 'next-ten-completion-sql',
      'stage':stage,'source':expected['source'],'target':'123',
      'prerequisites_sha256':launch['prerequisites_sha256'],'argv':list(capture.ARGV),
      'started_at':launch['started_at'],'completed_at':'2026-10-15T01:00:01+00:00',
      'pid':12345,'pgid':12345,'actual_exit':0,'reaped':True,'cleanup_required':False,
      'timed_out':False,'cancelled':False,'failure':None,
      'launch':ref('launch.json',p.canonical(launch)),'input':input_ref,
      'stdout':ref('stdout.private',b'NEXT_TEN_FIXTURE='+base64.b64encode(p.canonical(result))+b'\n'),
      'stderr':ref('stderr.private',b''),'result_sha256':p.digest(p.canonical(result))}
    return ref('receipt.json',p.canonical(record))


class RootAdapter(unittest.TestCase):
    def setUp(self):
        self.stack=ExitStack();self.e=fx.example();self.c=r.legacy();self.f=self.c.f
        self.stack.enter_context(patch.object(r,'legacy',return_value=self.c))
        self.stack.enter_context(patch.object(r.original,'completion_module',return_value=self.c))
        self.stack.enter_context(patch.object(self.c,'private',side_effect=AssertionError('NO PRIVATE IO')))
        self.deps={**self.e['state']['sourceDependencies'],self.c.CHANGED:'a'*64}
        state=json.loads(self.e['original_raw']);state['sourceDependencies']={**self.deps,self.c.CHANGED:'b'*64}
        state['seedSha256']=p.digest(self.f.p.regular(self.f.SEED));self.original_raw=p.canonical(state)
        self.stack.enter_context(patch.object(self.f,'source_dependencies',return_value=deepcopy(self.deps)))
        self.stack.enter_context(patch.object(self.f,'validate_registry',side_effect=lambda value,_:self.assertEqual(value,{'schema':1,'synthetic':True})))
        self.stack.enter_context(patch.object(self.f,'fixture_common',return_value={'synthetic':True}))
        self.expected=deepcopy(self.e['expected']);self.expected['original']['journal_sha256']=p.digest(self.original_raw)
        self.expected['w0']['original_sha256']=p.digest(p.canonical(self.expected['original']))
        self.values={str(fx.ROOT/'original.private'):self.original_raw,
          self.expected['origin']['path']:p.canonical(self.e['origin']),
          self.e['origin']['binding']['path']:self.e['origin']['binding_text'].encode()}
        self.registry={'schema':1,'synthetic':True};self.record=deepcopy(self.e['receipt'])
        self.record.update(prerequisites=self.expected,original_journal_sha256=p.digest(self.original_raw),
          registry_sha256=p.digest(p.canonical(self.registry)),stages=[])
        for stage in contract.STAGES:
            result={'empty-readback':{'unchanged':True},'identity-before':fx.snapshot(),
              'canonical-seed':self.registry,'authority-validation':{'validated':True},
              'ready-readback':fx.snapshot(business=1)}[stage]
            body=r.core.compile_stage(stage,state,self.expected['original'],
              self.registry if stage=='authority-validation' else None,commands.Target('123'))
            ref=captured(self.values,fx.ROOT,stage,body,result,self.expected)
            self.record['stages'].append({'name':stage,'input_sha256':p.digest(body),
              'result_sha256':p.digest(p.canonical(result)),'command':ref})
        self.retain_confirmed()

    def tearDown(self):self.stack.close()
    def retain_confirmed(self):self.values[str(fx.ROOT/'confirmed.json')]=p.canonical(self.record)
    def reader(self,ref):return self.values[ref['path']]
    def verify(self):return r.verify_confirmed(self.record,expected=self.expected,
      identities=self.e['guard']['identities'],target=commands.Target('123'),reader=self.reader,root=fx.ROOT)

    def test_active_original600_reconstructs_identical_five_source_sql_inputs(self):
        with patch.object(r.original.time,'monotonic',return_value=599.9):
            actual=r.verify_confirmed(self.record,expected=self.expected,
                identities=self.e['guard']['identities'],target=commands.Target('123'),
                reader=self.reader,root=fx.ROOT,deadline=600.0)
        self.assertEqual(actual,self.record)

    def test_all_five_stage_inputs_results_actual_waits_and_origin_bytes_replay(self):
        self.assertEqual(self.verify(),self.record)
        self.assertNotIn('synthetic-token',str(self.record));self.assertNotIn('synthetic-password',str(self.record))

    def test_changed_actual_receipt_input_or_origin_never_becomes_confirmed(self):
        for field,value in (('actual_exit',False),('prerequisites_sha256','0'*64),('reaped',False)):
            saved=deepcopy(self.values);record=deepcopy(self.record)
            ref=self.record['stages'][2]['command'];wire=json.loads(self.values[ref['path']]);wire[field]=value
            raw=p.canonical(wire);self.values[ref['path']]=raw;ref['sha256']=p.digest(raw);self.retain_confirmed()
            with self.subTest(field=field),self.assertRaises(p.ProtocolError):self.verify()
            self.values=saved;self.record=record
        path=self.e['origin']['binding']['path'];self.values[path]+=b' '
        with self.assertRaises(p.ProtocolError):self.verify()

    def test_readback_only_markers_and_changed_canonical_seed_refuse(self):
        row=self.record['stages'][2];wire=json.loads(self.values[row['command']['path']])
        self.values[wire['input']['path']]=b'other SQL'
        wire['input']['sha256']=p.digest(b'other SQL')
        self.values[row['command']['path']]=p.canonical(wire)
        row['command']['sha256']=p.digest(p.canonical(wire));self.retain_confirmed()
        with self.assertRaises(p.ProtocolError):self.verify()

    def test_forged_context_fails_before_any_private_or_runtime_edge(self):
        module=SimpleNamespace(validate_completion=Mock(side_effect=ValueError('unminted')),
          validate_ready=Mock(side_effect=ValueError('unminted')))
        with patch.object(r,'schema',return_value=module),patch.object(r,'legacy') as old:
            with self.assertRaises(ValueError):r.RootCompletion(SimpleNamespace(),Mock())
            with self.assertRaises(ValueError):r.build_ready_authority(SimpleNamespace())
            old.assert_not_called()


class ReadyAndCLI(unittest.TestCase):
    def guard_fixture(self,result=None,window=None,phase='before'):
        e=fx.example()
        run=evidence.run_binding(purpose='auth',criterion='C1',challenge=window or 'a'*32)
        member=evidence.capture_membership(run,phase);e['guard']['window']=member['window']
        root=r.ready_root(e['guard']['window']);values={}
        expected={'source':deepcopy(fx.SOURCE),'completion':e['receipt'],'prerequisites':e['expected'],
          'protected':e['guard']['protected'],'window':e['guard']['window'],'membership':member,
          'execution_interval':dict(started_at='2026-10-15T00:59:00+00:00',completed_at='2026-10-15T01:01:00+00:00')}
        authority=ready.ReadyAuthority(lambda:deepcopy(e['guard']),
          lambda:(e['ready_raw'],deepcopy(e['receipt']),deepcopy(e['expected'])),lambda *_:None)
        observer=ready.ReadyEpochObserver(authority);observation=observer.observe();spec=observer.preservation_spec()
        body=r.ready_input(spec,target=commands.Target('123'),window=expected['window'],membership=member)
        result=fx.snapshot(business=3,auth_count=2) if result is None else result
        command=captured(values,root,capture.READY_GUARD,body,result,e['expected'],expected['window'],member)
        if phase=='after':
            wire=json.loads(values[command['path']]);launch=json.loads(values[wire['launch']['path']])
            wire['started_at']=launch['started_at']='2026-10-15T01:00:02+00:00'
            wire['completed_at']='2026-10-15T01:00:03+00:00'
            raw=p.canonical(launch);values[wire['launch']['path']]=raw;wire['launch']['sha256']=p.digest(raw)
            raw=p.canonical(wire);values[command['path']]=raw;command['sha256']=p.digest(raw)
        record={'version':2,'kind':'next-ten-ready-admission-guard','source':deepcopy(fx.SOURCE),
          'completion_sha256':p.digest(p.canonical(e['receipt'])),'before':observation,
          'after':deepcopy(observation),'command':command,'snapshot_sha256':p.digest(p.canonical(result)),'membership':member}
        return e,root,values,expected,record,result

    def test_explicit_guard_replays_full_command_without_runtime_or_hidden_sql(self):
        e,root,values,expected,record,result=self.guard_fixture()
        with patch.object(r,'schema',side_effect=AssertionError('NO LIVE AUTHORITY')) as schema,\
          patch.object(r.capture,'execute',side_effect=AssertionError('NO SQL')) as execute:
            actual=r.verify_ready_guard(record,expected=expected,identities=e['guard']['identities'],
              target=commands.Target('123'),reader=lambda ref:values[ref['path']],root=root)
        self.assertEqual(actual,result);schema.assert_not_called();execute.assert_not_called()
        # Current business and Auth digests may legitimately differ from the
        # original completion; immutable identity/history/schema must not.
        self.assertNotEqual(result['auth'],e['receipt']['snapshots'][0]['auth'])

    def test_guard_wrong_scope_nonce_lineage_or_command_is_not_self_authenticated(self):
        for mutate in (
          lambda x:x.update(version=True),lambda x:x.update(kind='witness-command'),
          lambda x:x['source'].update(revision='0'*40),lambda x:x.update(completion_sha256='0'*64),
          lambda x:x['before'].update(window='0'*32),lambda x:x['after'].update(window='0'*32),
          lambda x:(x['before'].update(window='0'*32),x['after'].update(window='0'*32)),
          lambda x:x['membership'].update(parent_window='0'*32),
          lambda x:x['membership'].update(phase='after'),
          lambda x:x['after']['preservation'].update(journal_sha256='0'*64),
          lambda x:x.update(snapshot_sha256='0'*64),lambda x:x['command'].update(path='/foreign/receipt.json')):
            e,root,values,expected,record,_=self.guard_fixture();mutate(record)
            with self.subTest(change=mutate),self.assertRaises(p.ProtocolError):
                r.verify_ready_guard(record,expected=expected,identities=e['guard']['identities'],
                  target=commands.Target('123'),reader=lambda ref:values[ref['path']],root=root)
        for key in ('identity_sha256','history_sha256','schema_sha256'):
            wrong=fx.snapshot();wrong[key]='0'*64
            e,root,values,expected,record,_=self.guard_fixture(wrong)
            with self.subTest(key=key),self.assertRaises(p.ProtocolError):
                r.verify_ready_guard(record,expected=expected,identities=e['guard']['identities'],
                  target=commands.Target('123'),reader=lambda ref:values[ref['path']],root=root)

    def test_guard_recomputed_receipt_cannot_weaken_exit_or_replace_fixed_sql(self):
        for change in ('boolean-exit','other-sql','other-prerequisites'):
            e,root,values,expected,record,_=self.guard_fixture();ref=record['command']
            wire=json.loads(values[ref['path']])
            if change=='boolean-exit':wire['actual_exit']=False
            elif change=='other-prerequisites':wire['prerequisites_sha256']='0'*64
            else:
                values[wire['input']['path']]=b'other SQL';wire['input']['sha256']=p.digest(b'other SQL')
                launch=json.loads(values[wire['launch']['path']]);launch['input']=deepcopy(wire['input'])
                raw=p.canonical(launch);values[wire['launch']['path']]=raw;wire['launch']['sha256']=p.digest(raw)
            raw=p.canonical(wire);values[ref['path']]=raw;ref['sha256']=p.digest(raw)
            with self.subTest(change=change),self.assertRaises(p.ProtocolError):
                r.verify_ready_guard(record,expected=expected,identities=e['guard']['identities'],
                  target=commands.Target('123'),reader=lambda ref:values[ref['path']],root=root)

    def test_retained_w1_command_cannot_be_retagged_as_authenticated_w2(self):
        e,oldroot,values,expected,record,_=self.guard_fixture();oldwindow=expected['window']
        expected['membership']=evidence.capture_membership(evidence.run_binding(purpose='auth',criterion='C1',challenge='8'*32),'before')
        expected['window']=expected['membership']['window'];record['membership']=deepcopy(expected['membership'])
        record['before']['window']=record['after']['window']=expected['window']
        reader=Mock(side_effect=lambda ref:values[ref['path']])
        with self.assertRaises(p.ProtocolError):r.verify_ready_guard(record,expected=expected,
          identities=e['guard']['identities'],target=commands.Target('123'),reader=reader,root=oldroot)
        reader.assert_not_called()  # exact Source root is checked before graph IO
        newroot=r.ready_root(expected['window'])
        changed={str(path).replace(str(oldroot),str(newroot),1):raw for path,raw in values.items()}
        folder=newroot/capture.READY_GUARD
        launch=json.loads(changed[str(folder/'launch.json')]);wire=json.loads(changed[str(folder/'receipt.json')])
        digest=r.ready_prerequisites(expected['prerequisites'],expected['window'],expected['membership'])
        for item in (launch,wire):
            item['prerequisites_sha256']=digest
            for value in item.values():
                if type(value) is dict and set(value)=={'path','sha256'}:
                    value['path']=value['path'].replace(str(oldroot),str(newroot),1)
        raw=p.canonical(launch);changed[str(folder/'launch.json')]=raw;wire['launch']['sha256']=p.digest(raw)
        raw=p.canonical(wire);changed[str(folder/'receipt.json')]=raw
        record['command']={'path':str(folder/'receipt.json'),'sha256':p.digest(raw)}
        # All wrappers, paths, receipt prerequisite digests and launch hashes are
        # W2-shaped. The actual retained SQL bytes still carry W1 and must fail.
        self.assertIn(oldwindow.encode(),changed[str(folder/'input.sql')])
        with self.assertRaises(p.ProtocolError):r.verify_ready_guard(record,expected=expected,
          identities=e['guard']['identities'],target=commands.Target('123'),
          reader=lambda ref:changed[ref['path']],root=newroot)
        e,root,values,expected,record,result=self.guard_fixture(window='8'*32)
        self.assertEqual(r.verify_ready_guard(record,expected=expected,identities=e['guard']['identities'],
          target=commands.Target('123'),reader=lambda ref:values[ref['path']],root=root),result)

    def test_metadata_observation_never_issues_sql(self):
        e=fx.example();member=evidence.capture_membership(evidence.run_binding(purpose='auth',criterion='C1',challenge='a'*32),'before')
        e['guard']['window']=member['window'];authority=ready.ReadyAuthority(lambda:deepcopy(e['guard']),
          lambda:(e['ready_raw'],deepcopy(e['receipt']),deepcopy(e['expected'])),lambda *_:None)
        with patch.object(r.capture,'execute',side_effect=AssertionError('HIDDEN SQL')) as execute:
            observer=ready.ReadyEpochObserver(authority)
            observer.observe();observer.preservation_spec();execute.assert_not_called()

    def test_explicit_ready_guard_is_distinct_readonly_capture_not_witness_phase(self):
        e=fx.example();member=evidence.capture_membership(evidence.run_binding(purpose='auth',criterion='C1',challenge='a'*32),'before')
        e['guard']['window']=member['window'];authority=ready.ReadyAuthority(lambda:deepcopy(e['guard']),
          lambda:(e['ready_raw'],deepcopy(e['receipt']),deepcopy(e['expected'])),lambda *_:None)
        # All runtime/private paths are replaced before the SOURCE adapter runs.
        root=r.ready_root(e['guard']['window']);values={};owner=object()
        context=SimpleNamespace(root=root,source=fx.SOURCE,target=commands.Target('123'),deadline=10**12*1.0,
          trusted={'prerequisites':e['expected']},readonly=owner,window=e['guard']['window'],membership=member)
        def execute(stage,body,**kwargs):
            self.assertEqual(stage,capture.READY_GUARD);self.assertIs(kwargs['owner'],owner)
            self.assertIn(b'repeatable read read only',body)
            self.assertIn(('-- next-ten-ready-admission-window:'+context.window).encode(),body)
            self.assertEqual(kwargs['prerequisites_sha256'],r.ready_prerequisites(e['expected'],context.window,member))
            return fx.snapshot(),captured(values,root,stage,body,fx.snapshot(),e['expected'],context.window,member)
        fake_legacy=SimpleNamespace(f=SimpleNamespace(p=SimpleNamespace(WORK=Path('/synthetic-only/work'))))
        with patch.object(r,'build_ready_authority',return_value=authority),\
          patch.object(r,'root_path',return_value=fx.ROOT),patch.object(r,'legacy',return_value=fake_legacy),\
          patch.object(r.core,'snapshot_input',return_value='set transaction isolation level repeatable read read only;\n'),\
          patch.object(r.capture,'execute',side_effect=execute),patch.object(r,'read_ref',side_effect=lambda ref,**kw:values[ref['path']]),\
          patch.object(r.capture,'write') as write:
            result,ref=r.capture_ready_guard(context)
        self.assertEqual(result,fx.snapshot());self.assertEqual(ref['path'],str(root/'ready-guard.json'))
        wire=json.loads(write.call_args.args[1]);self.assertEqual(wire['kind'],'next-ten-ready-admission-guard')
        self.assertEqual(wire['completion_sha256'],p.digest(p.canonical(e['receipt'])))

    def test_cli_v2_failure_cannot_fall_back_to_v1(self):
        path=Path(__file__).resolve().parents[1]/'next-ten-fixture-complete.py'
        spec=importlib.util.spec_from_file_location('synthetic_completion_cli',path)
        module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
        fake=SimpleNamespace(main=Mock(side_effect=ValueError('v2 refused')))
        oldpath=list(sys.path)
        try:
            with patch.dict(sys.modules,{'fixture_completion_v2_root':fake}),\
              patch.object(module.importlib.util,'spec_from_file_location') as load:
                with self.assertRaises(ValueError):module.main(['complete-v2'])
                load.assert_not_called();fake.main.assert_called_once_with(['complete-v2'])
        finally:sys.path[:]=oldpath


class ReadDeadlines(unittest.TestCase):
    def test_source_loop_stops_before_second_callback_after_original600(self):
        c=r.legacy();clock=[599.9];seen=[]
        def read(path,**kwargs):seen.append((path,kwargs));clock[0]=601.0;return b'synthetic public Source'
        with patch.object(r,'legacy',return_value=c),patch.object(r,'SOURCE_FILES',('scripts/local/a.py','scripts/local/b.py')),\
          patch.object(r,'schema',return_value=SimpleNamespace(admission_sources=lambda:())),\
          patch.object(c.f.p,'regular',side_effect=read),patch.object(r.original.time,'monotonic',side_effect=lambda:clock[0]),\
          self.assertRaises(p.ProtocolError):r.source_hashes(deadline=600.0)
        self.assertEqual(len(seen),1);self.assertEqual(seen[0][1],dict(deadline=600.0))

    def test_expired_ready_ref_refuses_before_legacy_or_private_read(self):
        with patch.object(r.original.time,'monotonic',return_value=601.0),\
          patch.object(r,'legacy',side_effect=AssertionError('NO_LATE_PRIVATE_EDGE')),self.assertRaises(p.ProtocolError):
            r.read_ref(dict(path='/synthetic/read-only',sha256='1'*64),deadline=600.0)


if __name__=='__main__':unittest.main()
