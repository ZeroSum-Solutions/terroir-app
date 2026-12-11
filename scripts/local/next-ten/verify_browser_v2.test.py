"""Pure browser-consumer negatives; no runtime, browser or admission success."""
import base64
from copy import deepcopy
import importlib.util
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import verify_browser_v2 as v
import verify_contract as c

v.install(c)
PRODUCER,E=v.modules()
ROOT_INTERVAL={'started_at':'2026-10-15T00:00:00+00:00','completed_at':'2026-10-15T00:02:00+00:00'}
CASE_INTERVAL={'started_at':'2026-10-15T00:00:01+00:00','completed_at':'2026-10-15T00:01:01+00:00'}
CHALLENGE='11111111-1111-4111-8111-111111111111'


def driver(action='bind',nonce='a'*32):
    result=dict(version=2,kind='next-ten-node-driver-wait',action=action,criterion='C1',
        matrix='320-daylight',challenge=CHALLENGE,entryChallenge=nonce,
        startedAt='2026-10-15T00:00:02Z',completedAt='2026-10-15T00:00:03Z',exitCode=0)
    result['argv']=[PRODUCER.launch.PYTHON,'-I','-B',str(c.ROOT/'scripts/acceptance/next-ten/browser-driver.py'),
        action,'C1','--matrix','320-daylight','--challenge',CHALLENGE,'--manifest',str(c.MANIFEST),
        '--v2','--entry-challenge',nonce]
    return result


def kwargs():return dict(criterion='C1',matrix='320-daylight',challenge=CHALLENGE,case_interval=CASE_INTERVAL)


def case():
    producer=dict(path=str(PRODUCER.path('c'*32,'before.json')),sha256='d'*64)
    origin=dict(path=str(E._root('e'*32)/'admission.json'),sha256='f'*64)
    wrapper=dict(version=2,kind=E.REGISTRY,registry={},producer=producer,admission=origin)
    body=dict(project=c.PROJECT,criterion='C1',matrix='320-daylight',caseId=CHALLENGE,
        challenge=CHALLENGE,runId=CHALLENGE,sourceSha256='1'*64,ownershipSha256='2'*64,
        querySha256='3'*64,previewSha256='4'*64,visualStages=['focused','dirty','recovery','final'],
        screenshotSha256='5'*64,beforeCounts={'stock_lots':1},afterCounts={'stock_lots':2},observedOperationKeys=[])
    entries=[]
    for i,action in enumerate(('bind','attest','readback')):
        actual=driver(action,format(i+1,'032x'))
        actual.update(startedAt=f'2026-10-15T00:00:{2+i*2:02d}Z',completedAt=f'2026-10-15T00:00:{3+i*2:02d}Z')
        bound={name:body[name] for name in v.BINDING if name not in ('version','app','observedAt')}
        bound.update(version=1,app=c.APP,observedAt=actual['completedAt'])
        projection=dict(action=action,binding=bound)
        if action!='attest':projection['counts']=body['beforeCounts' if action=='bind' else 'afterCounts']
        run=E.run_binding(purpose='browser',criterion='C1',challenge=actual['entryChallenge'],
            browser=dict(matrix='320-daylight',action=action,producer=producer,registry_sha256=E.p.digest(E.p.canonical(wrapper))))
        ref=dict(path=str(E._root(E.parent_window(run))/'admission.json'),sha256='6'*64)
        entries.append(dict(entry=ref,projection=projection,driver=actual))
    body['browserV2']=dict(admission=origin,producer=producer,registrySha256=E.p.digest(E.p.canonical(wrapper)),entries=entries)
    ctx=dict(parent=ROOT_INTERVAL,registry=dict(runId=CHALLENGE),source=dict(tree_sha256='1'*64),
        manifest=dict(identities={'db':'7'*64},ownership_sha256='2'*64),wrapper=wrapper,
        admission=dict(binding_value={},reader=None,source_reader=None),entries=set(),nonces=set(),cases=set())
    result=dict(startTime=CASE_INTERVAL['started_at'],duration=60000,attachments=[])
    def retain():result['attachments']=[dict(name=v.ATTACHMENT,contentType='application/json',
        body=base64.b64encode(E.p.canonical(body)).decode())]
    retain()
    return body,result,ctx,retain


class NodeWait(unittest.TestCase):
    def test_fixed_actual_node_wait_is_bounded_by_real_case(self):
        self.assertEqual(v.observation(driver(),**kwargs()),
            dict(started_at='2026-10-15T00:00:02Z',completed_at='2026-10-15T00:00:03Z'))

    def test_self_reported_success_cannot_change_argv_nonce_identity_or_time(self):
        for key,value in (('exitCode',False),('exitCode',1),('version',True),('kind','PASS'),
                ('entryChallenge','b'*32),('argv',['python','arbitrary']),('matrix','390-daylight'),
                ('criterion','C2'),('challenge','22222222-2222-4222-8222-222222222222'),
                ('startedAt','2026-10-14T23:59:59Z'),('completedAt','2026-10-15T00:03:00Z')):
            actual=driver();actual[key]=value
            with self.subTest(key=key,value=value),self.assertRaises(ValueError):v.observation(actual,**kwargs())
        actual=driver();actual['pid']=123
        with self.assertRaises(ValueError):v.observation(actual,**kwargs())

    def test_real_case_interval_never_uses_a_generator_interval(self):
        result=dict(startTime=CASE_INTERVAL['started_at'],duration=60000)
        self.assertEqual(v.case_interval(result,ROOT_INTERVAL),CASE_INTERVAL)
        for change in (dict(duration=True),dict(duration=120001),dict(duration=float('nan')),
                dict(startTime='2026-10-14T23:00:00Z'),dict(startTime=None),dict(duration=-1)):
            with self.subTest(change=change),self.assertRaises((ValueError,TypeError)):
                v.case_interval({**result,**change},ROOT_INTERVAL)


class Consumption(unittest.TestCase):
    def test_registry_uses_fixed_parent_reader_before_graph_refusal(self):
        _,_,ctx,_=case()
        class ExpectedGraphRefusal(ValueError):pass
        def refuse(*args,**expected):
            self.assertIs(expected['reader'],PRODUCER.private_reader)
            self.assertIsNot(expected['reader'],ctx['admission']['reader'])
            raise ExpectedGraphRefusal('No registered producer success is modeled')
        with patch.object(PRODUCER,'verify_registry',side_effect=refuse) as verifier,self.assertRaises(ExpectedGraphRefusal):
            v._registry(E.p.canonical(ctx['wrapper']),admission=ctx['admission'],manifest=ctx['manifest'],source=ctx['source'])
        verifier.assert_called_once()

    def test_browser_projection_reaches_graph_with_actual_node_interval_then_refuses(self):
        body,result,ctx,_=case()
        class ExpectedGraphRefusal(ValueError):pass
        def refuse(ref,**expected):
            self.assertEqual(expected['execution_interval'],dict(started_at=body['browserV2']['entries'][0]['driver']['startedAt'],
                completed_at=body['browserV2']['entries'][0]['driver']['completedAt']))
            self.assertEqual(expected['challenge'],format(1,'032x'))
            self.assertEqual(expected['projection'],body['browserV2']['entries'][0]['projection'])
            raise ExpectedGraphRefusal('No successful authority is modeled')
        with patch.object(E,'verify_browser_entry',side_effect=refuse) as verifier,self.assertRaises(ExpectedGraphRefusal):
            v.consume_case(result,criterion='C1',matrix='320-daylight',images=['5'*64],ctx=ctx)
        verifier.assert_called_once();self.assertEqual(ctx['cases'],set())

    def test_foreign_missing_leaking_and_reused_entry_refuse_before_graph(self):
        for change in ('missing','pathbody','secret','source','producer','nonce','entry','outside','binding','screenshot','observed'):
            body,result,ctx,retain=case();entry=body['browserV2']['entries'][0]
            if change=='missing':body.pop('browserV2')
            elif change=='pathbody':pass
            elif change=='secret':body['password']='must never be retained'
            elif change=='source':body['sourceSha256']='8'*64
            elif change=='producer':body['browserV2']['producer']={**body['browserV2']['producer'],'sha256':'8'*64}
            elif change=='nonce':ctx['nonces'].add(entry['driver']['entryChallenge'])
            elif change=='entry':ctx['entries'].add(entry['entry']['path'])
            elif change=='outside':entry['driver']['completedAt']='2026-10-15T00:01:30Z'
            elif change=='binding':entry['projection']['binding']['caseId']='22222222-2222-4222-8222-222222222222'
            elif change=='screenshot':body['screenshotSha256']='8'*64
            else:entry['projection']['binding']['observedAt']='2026-10-15T00:01:30Z'
            retain()
            if change=='pathbody':result['attachments'][0]['path']='/private/elsewhere'
            with self.subTest(change=change),patch.object(E,'verify_browser_entry') as verifier,self.assertRaises(ValueError):
                v.consume_case(result,criterion='C1',matrix='320-daylight',images=['5'*64],ctx=ctx)
            verifier.assert_not_called()

    def test_v2_plan_uses_explicit_config_and_all_source_dependencies(self):
        args=v.argv('C1',Path('/private/artifacts'))
        self.assertIn('--config='+v.CONFIG,args);self.assertNotIn('--config=e2e/next-ten/playwright.config.ts',args)
        names=v.sources('C1')
        for name in (*v.SOURCE_FILES,'e2e/next-ten/driver-invocation.ts','e2e/next-ten/storage-privacy.ts',
                'scripts/acceptance/next-ten/browser_sql.py','e2e/next-ten/C1.spec.ts',v.CONFIG):
            self.assertIn(name,names)
        self.assertEqual(len(names),len(set(names)))
        spec=importlib.util.spec_from_file_location('actual_browser_packet',Path(__file__).with_name('schema_admission_source.test.py'))
        packet=importlib.util.module_from_spec(spec);spec.loader.exec_module(packet)
        for name in ('scripts/local/next-ten/verify_browser_v2.test.py','scripts/local/next-ten/browser_preview.test.py',
                'scripts/local/next-ten/sql_execution_deadline.test.py','scripts/acceptance/next-ten/browser-driver.test.py'):
            self.assertIn(name,packet.FILES)
        self.assertEqual(set(packet.FILES),set(c.ADMISSION_SOURCE_TESTS)-{c.ADMISSION_SOURCE_RUNNER})
        support=c.source_command_files(['python3','-B',c.ADMISSION_SOURCE_RUNNER],list(c.ADMISSION_SOURCE_TESTS))
        for name in ('scripts/local/next-ten/verify_browser_v2.py','scripts/local/next-ten/browser_preview.py',
                'scripts/acceptance/next-ten/browser-driver.py','scripts/acceptance/next-ten/browser_sql.py'):
            self.assertIn(name,support)


if __name__=='__main__':unittest.main(verbosity=2)
