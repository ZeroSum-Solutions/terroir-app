"""Actual v2 factory leaf with external observations modeled; no feature proof."""
from datetime import datetime,timezone
from contextlib import ExitStack
import importlib.util
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import witness_root_runtime_v2 as factory
import witness_protocol as p
import witness_original as original
import witness_parent_prepare as prepare
import witness_shutdown as shutdown

spec=importlib.util.spec_from_file_location('runtime_admission_fixture',Path(__file__).with_name('witness_runtime_v2.test.py'))
model=importlib.util.module_from_spec(spec);spec.loader.exec_module(model)


class FactoryV2(unittest.TestCase):
    def setUp(self):
        self.f=model.AdmissionV2('test_actual_source_store_and_inherited_pipe_identity_mint_only_v2_admission')
        self.f.setUp();self.addCleanup(self.f.doCleanups)
        self.admission=self.f.admit();self.addCleanup(self.admission.broker.close)
        self.f.pipes.request_write=self.f.pipes.response_read=None
        self.expected=self.admission.source_reader.parent_before['expected_installed']

    def test_import_and_forged_constructor_have_no_private_or_runtime_effects(self):
        spec=importlib.util.spec_from_file_location('inert_root_v2',Path(factory.__file__))
        m=importlib.util.module_from_spec(spec)
        with patch.object(Path,'read_bytes',side_effect=AssertionError('NO FILE IO')),\
          patch.object(factory.daemon,'Daemon',side_effect=AssertionError('NO DAEMON')):
            spec.loader.exec_module(m)
            with self.assertRaises(p.ProtocolError):m.RootRuntimeV2()
            with self.assertRaises(p.ProtocolError):m.build_runtime_v2({})

    def context(self):
        self.effects=ExitStack();self.addCleanup(self.effects.close)
        self.effects.enter_context(patch.object(factory,'datetime',
            SimpleNamespace(now=lambda _:datetime(2026,10,15,0,0,2,tzinfo=timezone.utc))))
        self.effects.enter_context(patch.object(factory.platform,'source',return_value=self.admission.binding['source']))
        self.effects.enter_context(patch.object(factory.platform,'binary_pins'))
        self.effects.enter_context(patch.object(prepare,'public_source',side_effect=lambda name,*,deadline=None:self.f.files[name]))
        self.effects.enter_context(patch.object(original,'completion_module',return_value=SimpleNamespace()))
        self.effects.enter_context(patch.object(original.OriginalObserver,'observe',return_value=self.expected['observation']))
        self.effects.enter_context(patch.object(original.OriginalObserver,'preservation_spec',return_value=self.expected['preservation']['original']))
        self.effects.enter_context(patch.object(factory.daemon,'Daemon',return_value=SimpleNamespace(open_verified=lambda _:None)))
        self.effects.enter_context(patch.object(factory.preflight,'facts',return_value={}))
        probe={'path':str(self.f.root/'egress-probe.json'),'sha256':'a'*64}
        self.effects.enter_context(patch.object(factory.preflight,'copy_historical_probe',return_value=probe))
        self.effects.enter_context(patch.object(factory.legacy,'write_legacy',return_value=(probe,{})))
        return factory.build_runtime_v2(self.admission)

    def test_real_factory_mints_exact_runtime_from_genuine_admission_and_same_before(self):
        value=self.context()
        self.assertIs(factory.validate_runtime(value,admission=self.admission),value)
        self.assertIs(value.context.reader,self.admission.source_reader)
        self.assertEqual(value.context.expected,self.expected)
        self.assertEqual(value.context.epoch,'prefixture')
        self.assertLess(value.context.deadline-factory.time.monotonic(),2400)
        with self.assertRaises(p.ProtocolError):factory.validate_runtime({},admission=self.admission)

    def test_source_or_original_drift_refuses_from_actual_guard(self):
        value=self.context();context=value.context
        with patch.object(factory.platform,'source',return_value={'changed':'source'}):
            with self.assertRaises(p.ProtocolError):context.guard()
        with patch.object(original.OriginalObserver,'observe',return_value={'changed':'original'}):
            with self.assertRaises(p.ProtocolError):context.guard()

    def test_deadline_rechecked_after_observation_work(self):
        value=self.context();context=value.context;clock=[context.deadline-1]
        def observed():clock[0]=context.deadline+1;return self.expected['observation']
        with patch.object(factory.time,'monotonic',side_effect=lambda:clock[0]),\
          patch.object(original.OriginalObserver,'observe',side_effect=observed),self.assertRaises(p.ProtocolError):
            context.guard()


class ProjectionV2(unittest.TestCase):
    def test_source_v2_no_restart_profile_does_not_relax_old_v1(self):
        spec=importlib.util.spec_from_file_location('shutdown_model',Path(__file__).with_name('witness_shutdown.test.py'))
        m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
        info=m.fx.inspected('db');info['Name']='/'+m.fx.p.DB_CONTAINER_NAME
        info['State'].update(Status='running',OOMKilled=False,Dead=False,Error='')
        info['HostConfig']['RestartPolicy']={'Name':'no','MaximumRetryCount':0}
        native=factory.native;nonce='8'*64;policy=native.policy_v2(expected_epoch='prefixture',creation_label=nonce)
        self.assertTrue(shutdown.projection_v2(info,resources=m.RESOURCES,expected_epoch='prefixture',
            native_policy=policy,creation_label=nonce)['running'])
        with self.assertRaises(p.ProtocolError):shutdown.projection(info,resources=m.RESOURCES)
        info['HostConfig']['RestartPolicy']['Name']='always'
        with self.assertRaises(p.ProtocolError):shutdown.projection_v2(info,resources=m.RESOURCES,
            expected_epoch='prefixture',native_policy=policy,creation_label=nonce)


if __name__=='__main__':unittest.main(verbosity=2)
