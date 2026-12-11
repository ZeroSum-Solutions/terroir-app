"""Actual owned pipes/files, modeled external CLI/parser edges; no live authority."""
from contextlib import ExitStack
from copy import deepcopy
import errno
import importlib.util
import json
import os
from pathlib import Path
from types import SimpleNamespace
import tempfile
import time
import unittest
from unittest.mock import Mock,patch

HERE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location('postflight_verifier_entry',HERE.parent/'next-ten-verify.py')
v=importlib.util.module_from_spec(spec);spec.loader.exec_module(v)
c,e,parsers=v.c,v.engine,v.results
p=parsers.postflight
SOURCE={'revision':'a'*40,'tree_sha256':'b'*64,'committed':True,'revision_role':'exact-committed-source'}
CHALLENGE='c'*32
AUTH='scripts/acceptance/next-ten/auth-http.py'


class Clock:
    now=1000.0
    def monotonic(self):return self.now


class Provenance(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.base=Path(self.tmp.name).resolve();self.stack=ExitStack();self.addCleanup(self.stack.close)
        self.stack.enter_context(patch.object(c,'GOAL',self.base/'goal'))
        self.stack.enter_context(patch.object(c,'ROOT',self.base/'source'))
        self.stack.enter_context(patch.object(c,'MANIFEST',c.GOAL/'runtime-manifest.json'))
        c.GOAL.mkdir(mode=0o700);c.ROOT.mkdir(mode=0o700)
        for name in (*p.SOURCE_FILES,AUTH):
            path=c.ROOT/name;path.parent.mkdir(parents=True,exist_ok=True)
            path.write_bytes((HERE.parents[2]/name).read_bytes())
        self.clock=Clock();self.stack.enter_context(patch.object(time,'monotonic',side_effect=self.clock.monotonic))
        self.stack.enter_context(patch.object(v.r.p,'environment'))
        self.stack.enter_context(patch.object(v.r.p,'private',return_value=b'owned'))
        self.manifest={'identities':{'network':'new-network','containers':{'db':'new-db'},'volumes':{}},
            'ownership_sha256':c.digest(b'owned')}
        self.attempt=c.GOAL/'attempts'/'C1-test';self.attempt.mkdir(parents=True,mode=0o700)
        self.before={AUTH:c.digest(c.source_file(AUTH))}
        self.trigger={'argv':['modeled prior driver'],'actual_exit':0,'criterion':'C1','challenge':CHALLENGE,
            'source':SOURCE,'started_at':time.time()-1,'completed_at':time.time(),
            'stdout_sha256':c.digest(b'actual modeled prior envelope'),'source_files':self.before}
        self.commands=[self.trigger]

    def begin(self,position='after-live'):
        return p.begin(criterion='C1',challenge=CHALLENGE,source=SOURCE,trigger=self.trigger,
            source_files=self.before,attempt=self.attempt,index=1,position=position)

    def observed(self,pending):
        value=pending.expected
        return dict(parent_pid=value['parent_pid'],frame_sha256=c.digest(pending.frame),nonce=value['nonce'],
            pipe=deepcopy(pending.parent_fd),pass_fds=[198],close_fds=True,stdin='DEVNULL',
            deadline=pending.deadline,actual_wait_returned=True,actual_exit=0,
            group_absence_observed=True,child_pid=os.getpid()+100000)

    def response(self,pending,*,edit=None,out_edit=None,code=0):
        observation=self.observed(pending)
        if edit:edit(observation)
        output={'status':'PASS','project':c.PROJECT,'identities':self.manifest['identities'],
            'postflight_input':{'nonce':pending.expected['nonce'],'sha256':c.digest(pending.frame)}}
        if out_edit:out_edit(output)
        pending.prepared.close() # actual descriptor lifetime, mocked external process
        return code,json.dumps(output),'',observation

    def replay(self,record):
        return p.replay(record,trigger=self.trigger,before_files=self.before,index=1,attempt=self.attempt,
            manifest=self.manifest,criterion='C1',challenge=CHALLENGE,source=SOURCE,
            position='after-live',out=Path(record['stdout_path']).read_text())

    def test_preframe_is_exclusive_private_exact_and_exists_before_full_parser(self):
        with self.begin() as pending:
            raw=pending.paths['frame'].read_bytes();metadata=json.loads(pending.paths['pending'].read_bytes())
            self.assertEqual(raw,pending.transport.canonical(pending.expected))
            self.assertEqual(c.digest(raw),pending.frame_sha);self.assertEqual(metadata['state'],'PENDING')
            self.assertEqual(metadata['source_files_before'],self.before)
            self.assertEqual(metadata['parent_fd'],pending.parent_fd)
            self.assertEqual(metadata['deadline'],1180.0)
            for path in (pending.paths['frame'],pending.paths['pending']):self.assertEqual(path.stat().st_mode&0o777,0o600)
            with self.assertRaises(FileExistsError):p._write(pending.paths['frame'],raw,pending.deadline)
        with self.assertRaises(OSError):os.fstat(198)

    def test_fixed_actual_four_tuple_and_independent_projection_then_historical_replay(self):
        with self.begin() as pending,patch.object(v.r.process,'postflight_verify',side_effect=lambda prepared,**kw:self.response(pending)) as call:
            record=pending.verify(self.manifest,self.commands)
            self.assertEqual(call.call_args.kwargs['deadline'],1180.0)
            self.assertEqual(call.call_args.kwargs['cwd'],c.ROOT)
            self.assertEqual(record['argv'],p.ARGV)
            self.assertEqual(record['results'],{'owned_runtime_verified':True})
        self.assertEqual(self.replay(record),{'owned_runtime_verified':True})

    def test_actual_metadata_false_claims_retained_before_refusal(self):
        changes=[('actual_wait_returned',False),('group_absence_observed',False),('actual_exit',False),
            ('parent_pid',1),('child_pid',True),('frame_sha256','0'*64),('nonce','0'*32),
            ('deadline',1181.0),('pass_fds',[197]),('close_fds',1),('stdin','PIPE')]
        for key,value in changes:
            with self.subTest(key=key),tempfile.TemporaryDirectory(dir=self.base) as name:
                self.attempt=c.GOAL/'attempts'/Path(name).name;self.attempt.mkdir(mode=0o700)
                self.commands=[deepcopy(self.trigger)];self.trigger=self.commands[0]
                with self.begin() as pending,patch.object(v.r.process,'postflight_verify',side_effect=lambda prepared,**kw:self.response(pending,edit=lambda row:row.update({key:value}))):
                    with self.assertRaises(c.Refusal):pending.verify(self.manifest,self.commands)
                    self.assertTrue(pending.paths['observation'].exists())
                    self.assertTrue(Path(self.commands[-1]['stdout_path']).exists())
                    self.assertNotIn('results',self.commands[-1])

    def test_wrong_child_raw_bytes_projection_cannot_use_prepared_attrs_as_baseline(self):
        with self.begin() as pending,patch.object(v.r.process,'postflight_verify',side_effect=lambda prepared,**kw:self.response(pending,out_edit=lambda value:value['postflight_input'].update(nonce='0'*32,sha256='0'*64))):
            with self.assertRaises(c.Refusal):pending.verify(self.manifest,self.commands)
            self.assertNotIn('results',self.commands[-1])

    def test_consistent_public_prepared_attribute_mutation_refuses_before_spawn(self):
        with self.begin() as pending,patch.object(v.r.process,'postflight_verify') as call:
            changed=deepcopy(pending.expected);changed['nonce']='0'*32
            pending.prepared.frame=pending.transport.canonical(changed)
            pending.prepared.value=changed;pending.prepared.sha256=c.digest(pending.prepared.frame)
            with self.assertRaises(c.Refusal):pending.verify(self.manifest,self.commands)
            call.assert_not_called()

    def test_wrong_target_unknown_fields_nonzero_and_ownership_never_publish_results(self):
        for name in ('project','identity','extra','exit','ownership'):
            self.attempt=c.GOAL/'attempts'/name;self.attempt.mkdir(mode=0o700)
            self.commands=[deepcopy(self.trigger)];self.trigger=self.commands[0]
            with self.begin() as pending:
                def result(prepared,**kw):
                    def change(output):
                        if name=='project':output['project']='foreign'
                        if name=='identity':output['identities']={}
                        if name=='extra':output['accessToken']='forbidden mock value'
                    return self.response(pending,out_edit=change,code=1 if name=='exit' else 0)
                with patch.object(v.r.process,'postflight_verify',side_effect=result),patch.object(v.r.p,'private',return_value=b'changed' if name=='ownership' else b'owned'):
                    with self.assertRaises(c.Refusal):pending.verify(self.manifest,self.commands)
                    self.assertNotIn('results',self.commands[-1])

    def test_process_exception_and_late_enter_close_actual_pipe_once(self):
        pending=self.begin();self.clock.now=1180.0
        with self.assertRaises(c.Refusal):
            with pending:pass
        with self.assertRaises(OSError):os.fstat(198)
        self.clock.now=1000.0;self.attempt=c.GOAL/'attempts'/'exception';self.attempt.mkdir(mode=0o700)
        with self.begin() as pending:
            error=RuntimeError('modeled process failure');error.postflight_observation=self.observed(pending)
            with patch.object(v.r.process,'postflight_verify',side_effect=error),self.assertRaises(RuntimeError):pending.verify(self.manifest,self.commands)
            self.assertTrue(pending.paths['observation'].exists())
        with self.assertRaises(OSError):os.fstat(198)

    def test_frame_pending_or_observation_substitution_fails_replay(self):
        with self.begin() as pending,patch.object(v.r.process,'postflight_verify',side_effect=lambda prepared,**kw:self.response(pending)):
            record=pending.verify(self.manifest,self.commands)
        for name in ('frame','pending','observation'):
            path=pending.paths[name];original=path.read_bytes();path.write_bytes(original+b' ')
            try:
                with self.subTest(name=name),self.assertRaises(ValueError):self.replay(record)
            finally:path.write_bytes(original)
        changed=deepcopy(record);changed['postflight']['position']='after-browser'
        with self.assertRaises(c.Refusal):self.replay(changed)

    def execution(self):
        obj=e.Execution('C1','all');obj.bound_source=SOURCE;obj.admission_input={};obj.nonce=CHALLENGE
        obj.verify_runtime=Mock()
        def execute(*args,**kwargs):
            trigger=deepcopy(self.trigger);obj.commands.append(trigger)
            return 'private modeled prior envelope','',trigger
        obj.execute=Mock(side_effect=execute);return obj

    def test_full_live_parser_late_or_failure_stays_immediate_and_no_next_cli(self):
        for mode in ('late','failure'):
            self.clock.now=1000.0;obj=self.execution()
            def parse(*args,**kwargs):
                self.assertEqual(kwargs['deadline'],1180.0)
                self.assertTrue((obj.directory/'0001.postflight.frame.private').exists())
                if mode=='failure':raise c.Refusal('actual full parser refusal')
                self.clock.now=1180.0;return {'modeled_full_parser':'passed'}
            with patch.object(c,'driver_sources',return_value=[AUTH]),patch.object(parsers,'live_report',side_effect=parse),\
                patch.object(v.r.process,'postflight_verify') as command,self.assertRaises(c.Refusal):obj.driver(AUTH,SOURCE,self.manifest)
            command.assert_not_called();self.assertNotIn('results',obj.commands[0])
            self.assertIn('postflight_pending',obj.commands[0]);self.assertEqual(obj.verify_runtime.call_count,1)
            with self.assertRaises(OSError):os.fstat(198)

    def test_source_drift_keeps_original_pending_map_and_blocks_parser(self):
        obj=self.execution();original=obj.execute.side_effect
        def execute(*args,**kwargs):
            result=original(*args,**kwargs);(c.ROOT/AUTH).write_text('changed after actual wait');return result
        obj.execute.side_effect=execute
        with patch.object(c,'driver_sources',return_value=[AUTH]),patch.object(parsers,'live_report') as parser,\
            patch.object(v.r.process,'postflight_verify') as command,self.assertRaises(c.Refusal):obj.driver(AUTH,SOURCE,self.manifest)
        parser.assert_not_called();command.assert_not_called()
        metadata=json.loads((obj.directory/'0001.postflight.pending.private').read_bytes())
        self.assertEqual(metadata['source_files_before'],self.before)
        self.assertNotEqual(metadata['source_files_before'],{AUTH:c.digest(c.source_file(AUTH))})

    def test_browser_full_parser_late_refuses_before_next_postflight_cli(self):
        obj=self.execution();browser=parsers.browser_v2
        fixture='e2e/next-ten/C1.spec.ts';path=c.ROOT/fixture;path.parent.mkdir(parents=True);path.write_text('public modeled test')
        registry=c.GOAL/'browser-fixtures.json';registry.write_text('{}');registry.chmod(0o600)
        def parse(*args,**kwargs):
            self.assertTrue((obj.directory/'0001.postflight.frame.private').exists())
            self.assertIn('browser_input',obj.commands[0]);self.clock.now=1180.0
            return {'modeled_full_browser':'passed'}
        with patch.object(browser,'sources',return_value=[fixture]),patch.object(browser,'_registry_path',return_value=registry),\
            patch.object(browser,'_registry'),patch.object(parsers,'browser',side_effect=parse),\
            patch.object(v.r.process,'postflight_verify') as command,self.assertRaises(c.Refusal):
            browser.run(obj,self.manifest,parsers,e.private_output)
        command.assert_not_called();self.assertEqual(obj.verify_runtime.call_count,1)
        self.assertNotIn('results',obj.commands[0]);self.assertTrue((obj.directory/'browser-producer-input.json').exists())
        with self.assertRaises(OSError):os.fstat(198)

    def test_safe_metadata_privacy_failure_precedes_historical_unwrap(self):
        import admission_evidence
        # Extra raw report data cannot be made acceptable by a mocked graph.
        raw=json.dumps({'version':2,'kind':'next-ten-admitted-live-run','report':{'rawToken':'forbidden'},'admission':{}})
        with patch.object(admission_evidence,'unwrap') as graph,self.assertRaises(ValueError):
            parsers.live_report(raw,'C1',SOURCE,CHALLENGE,False,self.manifest,{},
                {'started_at':'2026-10-16T00:00:00Z','completed_at':'2026-10-16T00:00:01Z'},deadline=1180.0)
        graph.assert_not_called()

    def test_immediate_metadata_uses_same_fixed_contract_and_original_deadline(self):
        self.assertIs(parsers.live_metadata.c,c)
        # The metadata gate and full graph receive one caller-selected deadline.
        safe={'version':1,'criterion':'C1','source':SOURCE,'challenge':CHALLENGE,
            'project':c.PROJECT,'api':c.API,'app':c.APP,'transport':'owned-local-http',
            'checks':[{'name':name,'passed':True,'assertions':1} for name in parsers.HTTP_CHECKS],
            'requests':[{'case':name,'method':'GET','path':'/api/pilot/stock','status':200 if name=='permitted_scope' else 403}
                for name in parsers.HTTP_CHECKS-{'no_stock_write'}],
            'permitted_auth':'password-session','service_role_used_for_permitted_request':False}
        import admission_evidence
        with patch.object(parsers.live_metadata,'inspect_auth',return_value={'safe':'envelope'}) as metadata,\
            patch.object(admission_evidence,'unwrap',return_value=(safe,{})) as graph:
            parsers.live_report('{}','C1',SOURCE,CHALLENGE,False,self.manifest,{},
                {'started_at':'2026-10-16T00:00:00Z','completed_at':'2026-10-16T00:00:01Z'},deadline=1180.0)
        self.assertEqual(metadata.call_args.kwargs['deadline'],1180.0)
        self.assertEqual(graph.call_args.kwargs['deadline'],1180.0)

    def test_expiry_during_final_ownership_read_cannot_publish_success(self):
        with self.begin() as pending,patch.object(v.r.process,'postflight_verify',side_effect=lambda prepared,**kw:self.response(pending)):
            def ownership(*args,**kwargs):
                self.assertEqual(kwargs['deadline'],1180.0);self.clock.now=1180.0
                return b'owned'
            with patch.object(v.r.p,'private',side_effect=ownership),self.assertRaises(c.Refusal):
                pending.verify(self.manifest,self.commands)
            self.assertNotIn('results',self.commands[-1])
            self.assertTrue(pending.paths['observation'].exists())
            self.assertTrue(Path(self.commands[-1]['stdout_path']).exists())

    def test_v1_driver_argv_and_two_ordinary_verifications_unchanged(self):
        obj=self.execution();del obj.admission_input
        with patch.object(c,'driver_sources',return_value=[AUTH]),patch.object(parsers,'live_report',return_value={'modeled':True}),\
            patch.object(p,'begin',side_effect=AssertionError('V1 must not prepare')):
            obj.driver(AUTH,SOURCE,self.manifest)
        self.assertEqual(obj.verify_runtime.call_count,2)
        self.assertEqual(obj.execute.call_args.args[0],['python3','-B',AUTH,'C1','--manifest',str(c.MANIFEST),'--challenge',CHALLENGE])
        self.assertNotIn('postflight_pending',obj.commands[0])

    def test_source_plan_marks_only_v2_postdriver_and_postbrowser(self):
        for criterion in ('T0','C1','T11'):
            with patch.object(parsers,'sql_paths',return_value=[]),patch.object(c,'source_commands',return_value=[]),patch.object(c,'driver_sources',return_value=[]),\
                patch.object(parsers.browser_v2,'sources',return_value=[]):
                v1=parsers.execution_plan(criterion,self.attempt,CHALLENGE)
                v2=parsers.execution_plan(criterion,self.attempt,CHALLENGE,True)
            self.assertNotIn('postflight',[row[0] for row in v1])
            for index,row in enumerate(v2):
                if row[0]=='postflight':self.assertIn(v2[index-1][0],('bootstrap','live','browser'));self.assertEqual(row[1],p.ARGV)
            self.assertEqual(sum(row[0]=='postflight' for row in v2),0 if criterion=='T11' else 2)

    def test_actual_results_replay_requires_postflight_in_fixed_admitted_position(self):
        import admission_evidence
        raw=b'actual modeled prior envelope'
        for stream,body in (('stdout',raw),('stderr',b'')):
            path=self.attempt/f'0000.{stream}.private';path.write_bytes(body);path.chmod(0o600)
            self.trigger.update({stream+'_path':str(path),stream+'_sha256':c.digest(body),stream+'_characters':len(body.decode())})
        self.trigger['results']={'modeled_full_report':True}
        with self.begin() as pending,patch.object(v.r.process,'postflight_verify',side_effect=lambda prepared,**kw:self.response(pending)):
            record=pending.verify(self.manifest,self.commands)
        proof=dict(criterion='C1',challenge=CHALLENGE,source=SOURCE,commands=self.commands,
            started_at=self.trigger['started_at']-1,completed_at=record['completed_at']+1)
        plan=[('live',self.trigger['argv'],[AUTH]),('postflight',p.ARGV,p.SOURCE_FILES)]
        with patch.object(admission_evidence,'verifier_input',return_value={}),patch.object(parsers,'execution_plan',return_value=plan),\
            patch.object(parsers,'live_report',return_value={'modeled_full_report':True}):
            parsers.replay(proof,self.manifest,self.attempt)
            changed=deepcopy(proof);del changed['commands'][1]['postflight']
            with self.assertRaises(c.Refusal):parsers.replay(changed,self.manifest,self.attempt)
            with patch.object(parsers,'execution_plan',return_value=[('node',self.trigger['argv'],[AUTH]),plan[1]]),\
                self.assertRaises(c.Refusal):parsers.replay(proof,self.manifest,self.attempt)


if __name__=='__main__':unittest.main(verbosity=2)
