#!/usr/bin/env python3
"""Synthetic Docker metadata and receipts; never stop or inspect a real process."""
from copy import deepcopy
import importlib.util
from pathlib import Path
import unittest
from types import SimpleNamespace
from unittest.mock import patch
import witness_shutdown as shutdown
import witness_protocol as p

spec=importlib.util.spec_from_file_location('shutdown_source_fixtures',Path(__file__).with_name('witness_docker.test.py'))
fx=importlib.util.module_from_spec(spec);spec.loader.exec_module(fx)
RESOURCES={'project':fx.p.PROJECT,'db_container':fx.IDS['db'],'network':fx.NET,
           'volume':fx.p.VOLUME,'jobs':[fx.IDS['storage'],fx.IDS['auth']]}


class Shutdown(unittest.TestCase):
    def setUp(self):
        self.info=fx.inspected('db');self.info['Name']='/'+fx.p.DB_CONTAINER_NAME
        self.info['State'].update(Status='running',OOMKilled=False,Dead=False,Error='')
        self.before=shutdown.projection(self.info,resources=RESOURCES)
        stopped=deepcopy(self.info);stopped['State'].update(Running=False,Status='exited')
        self.after=shutdown.projection(stopped,resources=RESOURCES)
        self.protected={'ids':{'containers':[],'networks':[],'volumes':[]}}
        self.raw={'/synthetic/before':p.canonical(self.protected),'/synthetic/after':p.canonical(self.protected),
                  '/synthetic/stdout':(RESOURCES['db_container']+'\n').encode(),'/synthetic/stderr':b''}
        def ref(name):return {'path':name,'sha256':p.digest(self.raw[name])}
        self.start='2026-10-15T23:00:00Z';self.end='2026-10-15T23:00:01Z'
        self.value={'version':1,'binding':fx.BINDING,'resources':RESOURCES,
          'before':self.before,'after':self.after,'protected_before':ref('/synthetic/before'),
          'protected_after':ref('/synthetic/after'),'command':{'argv':list(shutdown.stop_argv(RESOURCES)),
          'pid':20,'pgid':20,'actual_exit':0,'started_at':self.start,'completed_at':self.end,
          'reaped':True,'timed_out':False,'cancelled':False,'capture_complete':True,
          'stdout':ref('/synthetic/stdout'),'stderr':ref('/synthetic/stderr')}}

    def validate(self,value):
        return shutdown.validate_shutdown(value,binding=fx.BINDING,resources=RESOURCES,
          protected=self.protected,reader=lambda ref:self.raw[ref['path']],
          not_before=self.start,not_after=self.end)

    def test_exact_owned_stop_keeps_identity_and_protection(self):
        self.assertEqual(self.validate(self.value),self.value)
        self.assertEqual(shutdown.stop_argv(RESOURCES)[1:3],
          ('--host','unix://'+str(Path.home()/'.orbstack/run/docker.sock')))
        self.assertNotIn('rm',shutdown.stop_argv(RESOURCES))

    def test_foreign_inspect_identity_scope_and_public_bind_refuse(self):
        mutations=(lambda x:x.update(Id='1'*64),lambda x:x.update(Name='/old-target'),
          lambda x:x['Config']['Labels'].update({'com.supabase.cli.project':'old-target'}),
          lambda x:x['NetworkSettings']['Ports']['5432/tcp'][0].update(HostIp='0.0.0.0'),
          lambda x:x['Mounts'][0].update(Name='old-volume'))
        for mutate in mutations:
            value=deepcopy(self.info);mutate(value)
            with self.assertRaises(p.ProtocolError):shutdown.projection(value,resources=RESOURCES)

    def test_stop_cannot_pass_without_actual_clean_exit_and_complete_capture(self):
        for key,wrong in {'actual_exit':True,'reaped':False,'capture_complete':False,
                          'timed_out':True,'cancelled':True,'pgid':21}.items():
            bad=deepcopy(self.value);bad['command'][key]=wrong
            with self.subTest(key=key),self.assertRaises(p.ProtocolError):self.validate(bad)
        bad=deepcopy(self.value);bad['after']['exit_code']=137
        with self.assertRaises(p.ProtocolError):self.validate(bad)

    def test_wrong_command_or_changed_configuration_and_protected_output_refuse(self):
        bad=deepcopy(self.value);bad['command']['argv'][-1]='1'*64
        with self.assertRaises(p.ProtocolError):self.validate(bad)
        bad=deepcopy(self.value);bad['after']['config_sha256']='1'*64
        with self.assertRaises(p.ProtocolError):self.validate(bad)
        self.raw['/synthetic/after']=b'changed protected resources'
        with self.assertRaises(p.ProtocolError):self.validate(self.value)


class WaitOwnership(unittest.TestCase):
    def model(self,code=0,wait_error=None):
        class Stream:
            closed=False
            def fileno(self):return 80
            def close(self):self.closed=True
        child=SimpleNamespace(pid=991,stdout=Stream(),stderr=Stream(),returncode=None)
        def wait(**kwargs):
            if wait_error is not None:raise wait_error
            child.returncode=code;return code
        child.wait=wait;child.poll=lambda:child.returncode
        class Selector:
            def __enter__(self):return self
            def __exit__(self,*_):pass
            def register(self,*_):pass
            def get_map(self):return {}
        return child,Selector
    def exercise(self,*,code=0,error=None,absent=False):
        child,selected=self.model(code,error);signals=[]
        def probe(pid,value):
            signals.append((pid,value));self.assertEqual(value,0,'NO SIGNAL AFTER WAIT')
            if absent:raise ProcessLookupError()
        raw=b'Source fake Docker binary'
        with patch.object(shutdown.Path,'read_bytes',return_value=raw),\
          patch.object(shutdown,'DOCKER_SHA256',p.digest(raw)),\
          patch.object(shutdown.subprocess,'Popen',return_value=child),\
          patch.object(shutdown.selectors,'DefaultSelector',selected),\
          patch.object(shutdown.os,'set_blocking'),patch.object(shutdown.os,'killpg',side_effect=probe):
            result,_=shutdown._stop(RESOURCES,deadline=10**12*1.0)
        self.assertEqual(signals,[(991,0)]);self.assertTrue(child.stdout.closed and child.stderr.closed)
        return result
    def test_zero_nonzero_and_failed_wait_never_signal_reused_numeric_pgid(self):
        for code in (0,17,-15):
            with self.subTest(code=code):
                result=self.exercise(code=code);self.assertEqual(result['actual_exit'],code)
                self.assertFalse(result['reaped'])
        result=self.exercise(error=OSError('synthetic wait uncertainty'))
        self.assertFalse(result['reaped']);self.assertFalse(result['capture_complete'])
    def test_actual_wait_and_confirmed_absence_is_positive_without_signalling(self):
        self.assertTrue(self.exercise(absent=True)['reaped'])


if __name__=='__main__':unittest.main()
