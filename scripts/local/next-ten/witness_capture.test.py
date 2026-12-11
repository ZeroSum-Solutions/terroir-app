"""Pure capture validation with synthetic receipt artifacts, never feature proof."""
from copy import deepcopy
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import witness_capture as c
import witness_commands as commands
import witness_process as process
import witness_protocol as p
import witness_engine as engine
import witness_ready_test_data as ready_data
from witness_test_fixtures import BINDING,SERVER,basic


class Captures(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(dir='/private/tmp');self.addCleanup(self.tmp.cleanup)
        self.base=Path(self.tmp.name).resolve();(self.base/'.tmp').mkdir(mode=0o700)
        self.root=self.base/'.tmp/w-0123456789abcdef';self.root.mkdir(mode=0o700)
        self.patcher=patch.object(process.f,'ROOT',self.base);self.patcher.start();self.addCleanup(self.patcher.stop)
        self.hashes={commands.CATALOG:'a'*64};self.ledger='b'*64;self.output=p.canonical(basic());self.changes={}
        self.plan=process.Plan(('fixed-source-psql',),{},b'fixed readonly query',30,self.base,'not-executed','a'*64)
        self.compiler=patch.object(process,'compile_request',return_value=self.plan);self.compiler.start();self.addCleanup(self.compiler.stop)

    def execute(self,request,*,root,prefix,attempt_deadline,ledger_sha256):
        self.assertEqual(ledger_sha256,self.ledger)
        refs={key:p.write_new(root,prefix+':'+key,raw) for key,raw in (('stdout',self.output),('stderr',b''),('input',self.plan.stdin))}
        control=p.write_new(root,prefix+':control',p.canonical({'event':'started','pid':102,'pgid':101})+p.canonical({'event':'finished','exit':0}))
        command=process.COMMAND_IDS[request['mode']]
        observation=dict(version=1,binding=BINDING,phase_id=request['phase_id'],command_id=command,worker_pid=101,worker_pgid=101,worker_exit=0,control=control,group_absent=True)
        observed=p.write_new(root,prefix+':observation',p.canonical(observation))
        receipt=dict(version=1,binding=BINDING,phase_id=request['phase_id'],command_id=command,argv=list(self.plan.argv),stdin=refs['input'],started_at='2026-10-15T00:00:00Z',completed_at='2026-10-15T00:00:01Z',worker_pid=101,worker_pgid=101,child_pid=102,child_pgid=101,worker_exit=0,child_exit=0,timed_out=False,cancelled=False,reaped=True,gateway_ledger_sha256=self.ledger,observation=observed,stdout=refs['stdout'],stderr=refs['stderr'])
        receipt.update(self.changes)
        suffix='receipt' if prefix.startswith('capture:') else 'receipt.json'
        return receipt,p.write_new(root,prefix+':'+suffix,p.canonical(receipt))

    def capture(self,stage='I0',server=None):
        resources={'actual-original':'synthetic'} if stage in ('I0','I1') else dict(project=c.f.PROJECT,db_container='d'*64,network='e'*64,volume=c.f.VOLUME,jobs=['f'*64,'a'*64])
        return c.capture(stage,target=commands.Target('123'),resources=resources,root=self.root,binding=BINDING,source_hashes=self.hashes,deadline=100,ledger=self.ledger,expected_server=server,executor=self.execute)

    def test_first_catalog_binds_actual_raw_receipt_query_and_server(self):
        result=self.capture()
        self.assertEqual(result.raw,self.output);self.assertEqual(result.record['query_sha256'],'a'*64)
        self.assertEqual(result.record['raw_catalog'],result.receipt['stdout'])
        self.assertEqual(p.decode(c.reader(self.root)(result.reference),'CatalogCapture'),result.record)

    def refuse_exit(self,value):
        self.changes={'child_exit':value}
        with self.assertRaises(p.ProtocolError):self.capture()
        self.assertFalse((self.root/p.ARTIFACT_NAMES['capture:I0']).exists())

    def test_missing_child_exit_cannot_publish_capture(self):self.refuse_exit(None)
    def test_nonzero_child_exit_cannot_publish_capture(self):self.refuse_exit(17)
    def test_boolean_child_exit_cannot_publish_capture(self):self.refuse_exit(True)

    def test_later_catalog_cannot_choose_a_new_server_pin(self):
        changed=deepcopy(SERVER);changed['version_num']=170007
        with self.assertRaises(p.ProtocolError):self.capture('W123',changed)
        self.assertFalse((self.root/p.ARTIFACT_NAMES['capture:W123']).exists())

    def test_unknown_or_duplicate_json_refuses_without_capture_wrapper(self):
        self.output=b'{"version":1,"version":1}'
        with self.assertRaises(p.ProtocolError):self.capture()
        self.assertFalse((self.root/p.ARTIFACT_NAMES['capture:I0']).exists())

    def test_boundary_mapping_is_exact_and_rejects_unknown(self):
        self.assertEqual(c.phase_for('W163_D5'),'DOWN5');self.assertEqual(c.phase_for('W_P5_U_0168'),'P5_U_0168')
        with self.assertRaises(p.ProtocolError):c.phase_for('W999')

    def test_history_requires_source_result_and_keeps_its_command(self):
        with patch.object(commands,'history_result',return_value={'fixture':'decoded'}) as parse:
            value,ref=c.history('FOUNDATION_HISTORY',target=commands.Target('123'),root=self.root,binding=BINDING,source_hashes=self.hashes,deadline=100,ledger=self.ledger,executor=self.execute)
        self.assertEqual(value,{'fixture':'decoded'});parse.assert_called_once_with(self.output)
        self.assertEqual(p.decode(c.reader(self.root)(ref),'CommandReceipt')['command_id'],'witness-history')


class CapturesV2(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        source=Path(__file__).resolve().parents[3]
        cls.files={name:(source/name).read_bytes() for name in engine.required_paths()}
        cls.hashes={name:p.digest(raw) for name,raw in cls.files.items()}
        cls.example=ready_data.example();cls.ready=ready_data.spec();cls.ready_output=ready_data.snapshot()
        cls.binding=deepcopy(BINDING)
        cls.binding.update(source=ready_data.SOURCE,challenge='7'*32,
            installed_identity_sha256=cls.example['expected']['original']['identities_sha256'],
            protected_inventory_sha256=cls.ready['protected_sha256'])
        bound=c.f.validate_source(ready_data.SOURCE,reader=cls.files.__getitem__)
        cls.binding.update(profile_sha256=bound['profile_sha256'],manifest_sha256=bound['manifest_sha256'])

    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(dir='/private/tmp');self.addCleanup(self.tmp.cleanup)
        self.base=Path(self.tmp.name).resolve();(self.base/'.tmp').mkdir(mode=0o700)
        self.root=self.base/'.tmp/w-0123456789abcdef';self.root.mkdir(mode=0o700)
        self.patch=patch.object(c.f,'ROOT',self.base);self.patch.start();self.addCleanup(self.patch.stop)
        self.output=p.canonical(basic());self.changes={};self.observation_changes={};self.executions=[]

    def execute(self,request,*,root,prefix,attempt_deadline,ledger_sha256):
        self.executions.append(deepcopy(request));name=request['epoch']
        plan=process.compile_request_v2(request,expected_epoch=name,reader=self.files.__getitem__)
        refs={key:p.write_new(root,prefix+':'+key,raw) for key,raw in
            (('stdout',self.output),('stderr',b''),('input',plan.stdin))}
        control=p.write_new(root,prefix+':control',p.canonical({'event':'started','pid':102,'pgid':101})+
            p.canonical({'event':'finished','exit':0}))
        command=process.COMMAND_IDS[request['mode']]
        observation=dict(version=2,epoch=name,binding=self.binding,phase_id=request['phase_id'],
            command_id=command,worker_pid=101,worker_pgid=101,worker_exit=0,control=control,group_absent=True)
        observation.update(self.observation_changes)
        observed=p.write_new(root,prefix+':observation',p.canonical(observation))
        receipt=dict(version=2,epoch=name,binding=self.binding,phase_id=request['phase_id'],command_id=command,
            argv=list(plan.argv),stdin=refs['input'],started_at='2026-10-15T00:00:00Z',completed_at='2026-10-15T00:00:01Z',
            worker_pid=101,worker_pgid=101,child_pid=102,child_pgid=101,worker_exit=0,child_exit=0,
            timed_out=False,cancelled=False,reaped=True,gateway_ledger_sha256='b'*64,
            observation=observed,stdout=refs['stdout'],stderr=refs['stderr'])
        receipt.update(self.changes)
        suffix='receipt' if prefix.startswith('capture:') else 'receipt.json'
        return receipt,p.write_new(root,prefix+':'+suffix,p.canonical(receipt))

    def options(self,name='prefixture'):
        return dict(expected_epoch=name,root=self.root,binding=self.binding,source_hashes=self.hashes,
            deadline=100,ledger='b'*64,source_reader=self.files.__getitem__,executor=self.execute)

    def capture(self,name='prefixture',**changes):
        options=self.options(name);options.update(changes)
        return c.capture_v2('I0',target=commands.Target('123'),resources={'actual-original':'synthetic'},**options)

    def test_ref_only_capture_has_authenticated_actual_output_and_no_retained_raw_graph(self):
        result=self.capture('ready')
        self.assertIs(type(result),c.CaptureV2);self.assertFalse(hasattr(result,'raw'))
        self.assertEqual(p.decode(c.reader(self.root)(result.reference),'CatalogCaptureV2'),result.record)
        self.assertEqual(c.reader(self.root)(result.record['raw_catalog']),self.output)
        self.assertEqual(result.record['epoch'],'ready')
        self.assertEqual(result.record['command_receipt']['sha256'],
            p.digest(p.canonical(result.receipt)))
        self.assertEqual(self.executions[0]['epoch'],'ready')
        with self.assertRaises(p.ProtocolError):p.decode(p.canonical(result.record),'CatalogCapture')

    def test_v1_wrong_epoch_or_unwaited_receipt_never_publishes_v2_capture(self):
        for update in ({'version':1},{'epoch':'ready'},{'child_exit':None},{'child_exit':True},
                       {'worker_exit':9},{'reaped':False}):
            with self.subTest(update=update):
                self.changes=update
                with self.assertRaises(p.ProtocolError):self.capture()
                self.assertFalse((self.root/p.ARTIFACT_NAMES['capture:I0']).exists())
                # Fresh artifacts for each negative; immutable receipt IDs cannot be overwritten.
                for path in self.root.iterdir():path.unlink()

    def test_observation_epoch_refuses_even_when_receipt_epoch_is_correct(self):
        self.observation_changes={'epoch':'ready'}
        with self.assertRaises(p.ProtocolError):self.capture()
        self.assertFalse((self.root/p.ARTIFACT_NAMES['capture:I0']).exists())

    def test_missing_engine_or_private_source_path_refuses_before_executor_and_reader(self):
        for kind in ('missing','private'):
            hashes=deepcopy(self.hashes);seen=[]
            if kind=='missing':hashes.pop(engine.ENGINE_FILES[0])
            else:hashes['.tmp/status.json']='a'*64
            with self.subTest(kind=kind),self.assertRaises(p.ProtocolError):
                self.capture(source_hashes=hashes,source_reader=lambda name:seen.append(name))
            self.assertEqual(seen,[]);self.assertEqual(self.executions,[])

    def test_raw_duplicate_keys_and_changed_server_refuse_without_wrapper(self):
        self.output=b'{"version":1,"version":1}'
        with self.assertRaises(p.ProtocolError):self.capture()
        self.assertFalse((self.root/p.ARTIFACT_NAMES['capture:I0']).exists())

    def test_identity_and_both_epoch_preservation_parsers_consume_real_retained_outputs(self):
        self.output=p.canonical(dict(system_identifier='123',database='postgres',current_user='postgres',
            session_user='postgres',server_version_num=170006,server_port=5432))
        target,reference=c.identity_v2(installed=True,**self.options())
        self.assertEqual(target.system_identifier,'123')
        self.assertEqual(p.decode(c.reader(self.root)(reference),'CommandReceiptV2')['phase_id'],'INSTALLED_IDENTITY')
        for name,stage in (('prefixture','I0'),('ready','I1')):
            spec={'version':2,'epoch':'prefixture','original':self.example['expected']['original']}
            output={'auth_sha256':spec['original']['expected']['auth_sha256'],'history_sha256':'f'*64}
            if name=='ready':spec=deepcopy(self.ready);output=deepcopy(self.ready_output)
            self.output=p.canonical(output)
            result,reference=c.preservation_v2(stage,spec=spec,target=commands.Target('123'),**self.options(name))
            self.assertEqual(result,output)
            self.assertEqual(p.decode(c.reader(self.root)(reference),'CommandReceiptV2')['epoch'],name)

    def test_foundation_history_retains_exact123_and_wrong_target_or_epoch_refuses(self):
        history={'version':1,'rows':[{'version':Path(name).name.split('_',1)[0],
            'row_sha256':'a'*64} for name in c.f.FOUNDATION_PATHS]}
        self.output=p.canonical(history)
        value,reference=c.history_v2('FOUNDATION_HISTORY',target=commands.Target('123'),**self.options())
        self.assertEqual(value,{'history':history,'vault':None})
        self.assertIn(b'BEGIN READ ONLY',c.reader(self.root)(p.decode(c.reader(self.root)(reference),'CommandReceiptV2')['stdin']))
        for name in (None,True,'unknown'):
            with self.assertRaises(p.ProtocolError):self.capture(name)

    def test_final_history_consumes_same_command_vault_metadata_without_extra_sql(self):
        import witness_disposal_metadata as metadata
        history={'version':1,'rows':[{'version':Path(name).name.split('_',1)[0],
            'row_sha256':'a'*64} for name in c.f.FOUNDATION_PATHS]}
        provenance=dict(source='configuration file',sourcefile='/etc/postgresql/postgresql.conf',
            sourceline=1,pending_restart=False)
        counts={key:0 for key in metadata.COUNTS}
        vault=dict(version=1,key='vault.getkey_script',system_identifier='123',database='postgres',
            read_all_settings=True,db_role=deepcopy(counts),target_db_function=deepcopy(counts),
            budget_overflow=False,runtime_overflow=False,
            databases=[dict(oid=str(i+1),name=key,connectable=flags[0],template=flags[1])
                for i,(key,flags) in enumerate(metadata.DATABASES.items())],
            runtime={**provenance,'provider_matches':True},
            selectors={key:{**provenance,'value':path} for key,path in metadata.SELECTOR_PATHS.items()})
        output=dict(version=2,kind='next-ten-final-history-disposal-metadata',history=history,vault=vault)
        self.output=p.canonical(output)
        value,ref=c.history_v2('FINAL_HISTORY',target=commands.Target('123'),**self.options('ready'))
        self.assertEqual(value,output);self.assertEqual(len(self.executions),1)
        receipt=p.decode(c.reader(self.root)(ref),'CommandReceiptV2')
        sql=c.reader(self.root)(receipt['stdin'])
        self.assertEqual(sql,commands.history_input_v2('FINAL_HISTORY',target=commands.Target('123'),
            source_reader=self.files.__getitem__))
        self.assertEqual(sql.count(metadata.history_select(commands.Target('123'))),1)


if __name__=='__main__':unittest.main()
