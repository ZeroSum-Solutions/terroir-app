"""Controlled source lifecycle tests, no daemon/socket/native/SQL execution."""
from copy import deepcopy
from datetime import datetime,timezone,timedelta
import importlib.util
import io
import os
import signal
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock,patch
import witness_runtime as r
import witness_protocol as p
import witness_profile as f
import witness_commands as commands
from witness_test_fixtures import BINDING
import witness_test_fixtures as fx


class Runtime(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(dir='/private/tmp');self.addCleanup(self.tmp.cleanup)
        self.base=Path(self.tmp.name).resolve();(self.base/'.tmp').mkdir(mode=0o700)
        self.root=self.base/'.tmp/w-0123456789abcdef';self.root.mkdir(mode=0o700)
        self.basepatch=patch.object(f,'ROOT',self.base);self.basepatch.start();self.addCleanup(self.basepatch.stop)
        self.validpatch=patch('witness_launch.validate_admission',side_effect=lambda value:value);self.validpatch.start();self.addCleanup(self.validpatch.stop)
        self.binding=deepcopy(BINDING);self.hashes={'scripts/local/next-ten/witness_runtime.py':'a'*64}
        self.original=dict(preservation={'safe':'digest'},protected={'ids':{'containers':['0'*64],'networks':['1'*64],'volumes':['original']}},identities={'db':'owned-original'})
        self.binding['installed_identity_sha256']=p.digest(p.canonical(self.original['identities']))
        self.binding['protected_inventory_sha256']=p.digest(p.canonical(self.original['protected']))
        deadline=(datetime.now(timezone.utc)+timedelta(seconds=120)).isoformat()
        self.admission=SimpleNamespace(root=self.root,binding=self.binding,source_hashes=self.hashes,launch={'deadline_at':deadline})
        self.observer=SimpleNamespace(observe=Mock(return_value=self.original),preservation_spec=Mock(return_value={'safe':'recipe'}))
        self.preflight=Mock(side_effect=p.ProtocolError('PROFILE'))
        self.runtime=r.RootRuntime(source=Mock(return_value=self.binding['source']),source_hashes=Mock(return_value=self.hashes),original_factory=Mock(return_value=self.observer),preflight=self.preflight,network=Mock(),upstream=Mock(),checkpoint=Mock(),compare=Mock(),shutdown=Mock())
        self.controller=r.Controller(self.runtime,admission=self.admission,executor=unittest.mock.Mock())

    def test_unminted_admission_is_rejected_by_real_source_validator(self):
        self.validpatch.stop()
        with self.assertRaises(p.ProtocolError):r.Controller(self.runtime,admission=self.admission,executor=unittest.mock.Mock())
        self.runtime.original_factory.assert_not_called()

    def test_preflight_refusal_retains_failure_without_network_or_commands(self):
        value=self.controller.run()
        self.assertEqual(value['status'],'FAIL');self.assertFalse(value['complete'])
        self.assertEqual(value['failure'],'ProtocolError');self.runtime.network.assert_not_called();self.runtime.compare.assert_not_called();self.runtime.shutdown.shutdown.assert_not_called()
        self.assertTrue((self.root/p.ARTIFACT_NAMES['controller-result']).is_file())

    def test_outer_signal_between_commands_enters_finally_and_restores_handlers(self):
        previous={sig:signal.getsignal(sig) for sig in r.process.SIGNALS}
        gateway=Mock();self.controller.gateway=gateway
        def preflight():os.kill(os.getpid(),signal.SIGTERM)
        self.preflight.side_effect=preflight
        def cleanup():os.kill(os.getpid(),signal.SIGHUP)
        gateway.finish.side_effect=cleanup
        value=self.controller.run()
        self.assertEqual(value['status'],'FAIL');self.assertEqual(value['failure'],'ControlledStop')
        gateway.finish.assert_called_once();self.runtime.network.assert_not_called()
        self.assertEqual({sig:signal.getsignal(sig) for sig in r.process.SIGNALS},previous)

    def test_outer_cleanup_records_repeated_signals_without_aborting_cleanup(self):
        previous={sig:signal.getsignal(sig) for sig in r.process.SIGNALS}
        with r.Cancellation() as cancellation:
            cancellation.cleaning=True
            os.kill(os.getpid(),signal.SIGINT);os.kill(os.getpid(),signal.SIGTERM)
            self.assertEqual(cancellation.received,[signal.SIGINT,signal.SIGTERM])
        self.assertEqual({sig:signal.getsignal(sig) for sig in r.process.SIGNALS},previous)

    def test_expired_parent_deadline_refuses_before_observation(self):
        self.admission.launch['deadline_at']='2020-01-01T00:00:00Z'
        with self.assertRaises(p.ProtocolError):self.controller.run()
        self.runtime.original_factory.assert_not_called()

    def arm_guard(self):
        c=self.controller;c.deadline=9999999999;c.source=self.binding['source'];c.hashes=deepcopy(self.hashes);c.original=self.observer;c.original_before=deepcopy(self.original)
        return c

    def test_every_phase_guard_refuses_source_or_original_drift(self):
        c=self.arm_guard();c._guard()
        self.runtime.source_hashes.return_value={**self.hashes,'changed.py':'b'*64}
        with self.assertRaises(p.ProtocolError):c._guard()
        self.runtime.source_hashes.return_value=self.hashes
        self.observer.observe.return_value={**self.original,'identities':{'db':'foreign'}}
        with self.assertRaises(p.ProtocolError):c._guard()

    def test_checkpoint_requires_exact_retained_ids(self):
        c=self.arm_guard();c.resources={'actual':'owned'};self.runtime.checkpoint.return_value={'actual':'different'}
        with self.assertRaises(p.ProtocolError):c._guard()
        self.runtime.checkpoint.assert_called_once_with(c.resources)

    def test_mutation_uses_fixed_source_path_direction_and_separate_boundary_capture(self):
        c=self.arm_guard();c.target=commands.Target('123');c.resources={'safe':'owned'}
        self.runtime.checkpoint.return_value=c.resources
        request={};ref={'path':str(self.root/'phase-U1_0163.receipt.json'),'sha256':'a'*64}
        plan=SimpleNamespace(argv=('fixed',),stdin=b'fixed SQL',seconds=120)
        c.executor=Mock(return_value=({'actual':'receipt'},ref));c._phase=Mock();c._capture=Mock()
        path=commands.MUTATIONS['U1_0163'];c.hashes[path]='d'*64;self.runtime.source_hashes.return_value=c.hashes
        with patch.object(r.process,'request',return_value=request) as req,patch.object(r.process,'compile_request',return_value=plan),patch.object(r.capture,'success') as success:
            c._mutation('U1_0163')
        self.assertEqual(req.call_args.kwargs['target'],'123');self.assertEqual(req.call_args.kwargs['mode'],'mutation')
        c._phase.assert_called_once_with('U1_0163','UP',ref,migrations=[{'path':path,'sha256':'d'*64}])
        self.assertEqual([call.args[0] for call in c._capture.call_args_list],['W_U1_0163','W163']);success.assert_called_once()

    def test_failed_dualwait_never_records_mutation_or_readback(self):
        c=self.arm_guard();c.target=commands.Target('123');c.resources={};self.runtime.checkpoint.return_value={}
        c.executor=Mock(return_value=({},{}));c._phase=Mock();c._capture=Mock()
        with patch.object(r.process,'request',return_value={}),patch.object(r.process,'compile_request',return_value=Mock()),patch.object(r.capture,'success',side_effect=p.ProtocolError('VALUE')):
            with self.assertRaises(p.ProtocolError):c._mutation('U1_0163')
        c._phase.assert_not_called();c._capture.assert_not_called()

    def initial_catalog_probe(self,unknown):
        raw=fx.basic();fx.int_default(raw)
        if unknown:fx.select(raw,'pg_attrdef')[-1]['adbin']={'raw':'{UNREVIEWED_NODE :x 1}','sql':'1'}
        output=SimpleNamespace(raw=p.canonical(raw),reference={'path':str(self.root/'capture-I0.json'),'sha256':'a'*64},record={'command_receipt':{'path':str(self.root/'synthetic-receipt'),'sha256':'b'*64}})
        self.preflight.side_effect=None;self.runtime.network.side_effect=RuntimeError('pure test stops at network boundary')
        p.write_new(self.root,'profile',p.canonical(f.fixed_profile().record()))
        self.controller._phase=Mock()
        with patch.object(r.bootstrap,'stage',return_value={}),patch.object(r,'validate_preflight'),patch.object(r.capture,'identity',return_value=(commands.Target('123'),output.record['command_receipt'])),patch.object(r.capture,'preservation',return_value=({},output.record['command_receipt'])),patch.object(r.capture,'capture',return_value=output):
            value=self.controller.run()
        self.assertEqual(value['status'],'FAIL');self.assertIn('I0',self.controller.captures)
        return value

    def test_unknown_initial_stored_node_preserves_capture_and_blocks_network_native(self):
        value=self.initial_catalog_probe(True)
        self.assertEqual(value['failure'],'ProtocolError');self.runtime.network.assert_not_called()

    def test_reviewed_initial_default_passes_full_extractor_before_next_boundary(self):
        value=self.initial_catalog_probe(False)
        self.assertEqual(value['failure'],'RuntimeError');self.runtime.network.assert_called_once()

    def test_unknown_foundation_node_blocks_before_up_expansion(self):
        c=self.arm_guard();c.server=fx.SERVER
        raw=fx.basic();fx.int_default(raw);fx.select(raw,'pg_attrdef')[-1]['adbin']={'raw':'{UNREVIEWED_NODE :x 1}','sql':'1'}
        output=SimpleNamespace(raw=p.canonical(raw),reference={'path':str(self.root/'capture-W123.json'),'sha256':'a'*64},record={'command_receipt':{'path':str(self.root/'synthetic-receipt'),'sha256':'b'*64}})
        c._phase=Mock()
        with patch.object(r.capture,'capture',return_value=output),self.assertRaises(p.ProtocolError):c._capture('W123',commands.Target('124'),{})
        self.assertIn('W123',c.captures);self.runtime.network.assert_not_called()

    def test_preflight_rejects_wrong_pins_busy_ports_nonempty_target_and_fake_probe(self):
        base=dict(pins=f.expected_pins(),ports={str(n):False for n in f.RESERVED_PORTS},headroom=f.MIN_HEADROOM,target=dict(workdir_exists=False,home_exists=False,containers=[],networks=[],volumes=[]),executables=dict(psql=dict(path=commands.PSQL,sha256=commands.PSQL_SHA256),sandbox=dict(path=r.e.SANDBOX,sha256=r.e.SANDBOX_SHA256)),egress_probe={'path':str(self.root/'probe.json'),'sha256':'a'*64})
        r.validate_preflight(base)
        changes=[('pins',{}),('ports',{str(n):True for n in f.RESERVED_PORTS}),('headroom',True),('target',{**base['target'],'containers':['foreign']}),('egress_probe',{'PASS':True})]
        for key,value in changes:
            with self.subTest(key=key),self.assertRaises(p.ProtocolError):r.validate_preflight({**base,key:value})

    def test_network_identity_and_loopback_options_are_exact(self):
        value=dict(id='a'*64,name=f.NETWORK,internal=True,driver='bridge',options=dict(f.NETWORK_OPTIONS),labels=dict(f.LABELS))
        r.validate_network(value,frozenset())
        for edit in ({'id':'0'*64},{'internal':False},{'options':{'com.docker.network.bridge.host_binding_ipv4':'0.0.0.0'}}):
            with self.subTest(edit=edit),self.assertRaises(p.ProtocolError):r.validate_network({**value,**edit},frozenset({'0'*64}))


class Entry(unittest.TestCase):
    def test_go_admission_precedes_fixed_factory_and_no_factory_is_refusal(self):
        path=Path(__file__).parents[1]/'next-ten-witness.py';spec=importlib.util.spec_from_file_location('witness_entry_test',path);module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
        with patch('witness_launch.admit_child',side_effect=p.ProtocolError('BINDING')) as gate:
            with self.assertRaises(p.ProtocolError):module.main(['--run','/synthetic','--broker-request-fd','3','--broker-response-fd','4'])
        gate.assert_called_once()
        with patch('witness_launch.admit_child',return_value=Mock()),patch.dict('sys.modules',{'witness_root_runtime':None}):
            with self.assertRaises(p.ProtocolError):module.main(['--run','/synthetic','--broker-request-fd','3','--broker-response-fd','4'])

    def test_entry_installs_cancellation_before_factory(self):
        path=Path(__file__).parents[1]/'next-ten-witness.py';spec=importlib.util.spec_from_file_location('witness_entry_cancel',path);module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
        previous={sig:signal.getsignal(sig) for sig in r.process.SIGNALS}
        def factory(_):os.kill(os.getpid(),signal.SIGTERM)
        with patch('witness_launch.admit_child',return_value=Mock()),patch.dict('sys.modules',{'witness_root_runtime':SimpleNamespace(build_runtime=factory)}):
            with self.assertRaises(r.ControlledStop):module.main(['--run','/synthetic','--broker-request-fd','3','--broker-response-fd','4'])
        self.assertEqual({sig:signal.getsignal(sig) for sig in r.process.SIGNALS},previous)

    def test_generic_runtime_args_refuse_before_go(self):
        path=Path(__file__).parents[1]/'next-ten-witness.py';spec=importlib.util.spec_from_file_location('witness_entry_badargs',path);module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
        with patch('witness_launch.admit_child') as gate:
            with self.assertRaises(p.ProtocolError):module.main(['run','/x','id','challenge'])
        gate.assert_not_called()


if __name__=='__main__':unittest.main()
