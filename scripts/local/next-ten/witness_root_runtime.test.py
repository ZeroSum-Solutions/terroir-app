#!/usr/bin/env python3
"""Root factory against a minted synthetic admission and fake host only."""
from contextlib import ExitStack
from copy import deepcopy
from datetime import datetime,timedelta,timezone
import importlib.util
import io
import json
import os
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock,patch
sys.path.insert(0,str(Path(__file__).parent))
import witness_root_runtime as factory
import witness_root_platform as host
import witness_root_preflight as preflight
import witness_launch as launch
import witness_launch_process as launch_process
import witness_test_fixtures as fx

p,f=factory.p,factory.f
REAL_ROOT=f.ROOT
spec=importlib.util.spec_from_file_location('root_recipe_fixture',Path(__file__).with_name('witness_original.test.py'))
recipes=importlib.util.module_from_spec(spec);spec.loader.exec_module(recipes)
VM=b'Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free: 262144.\nPages inactive: 0.\n'


class Factory(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(dir='/tmp');self.project=Path(self.temp.name).resolve()/'project';self.project.mkdir(mode=0o700);(self.project/'.tmp').mkdir(mode=0o700)
        self.root=self.project/'.tmp/w-0123456789abcdef';self.root.mkdir(mode=0o700)
        self.sources={name:(REAL_ROOT/name).read_bytes() for name in launch.source_names()};self.reader=lambda name:self.sources[name]
        self.stack=ExitStack();self.stack.enter_context(patch.object(f,'ROOT',self.project));self.stack.enter_context(patch.object(f,'WORKDIR',self.project/'.tmp/witness-stage'))
        self.stack.enter_context(patch.object(launch,'public_source_reader',side_effect=self.reader))
        self.identities={'network':'1'*64,'containers':{'db':'2'*64},'volumes':{}}
        self.protected={'ids':{'containers':['3'*64],'networks':['4'*64],'volumes':['synthetic-only']},'containers':{},'networks':{},'volumes':{}}
        self.binding=deepcopy(fx.BINDING);self.binding.update(profile_sha256=p.digest(p.canonical(f.fixed_profile().record())),manifest_sha256=f.MANIFEST_SHA256,
            installed_identity_sha256=p.digest(p.canonical(self.identities)),protected_inventory_sha256=p.digest(p.canonical(self.protected)))
        self.recipe=recipes.recipe();self.recipe['identities_sha256']=self.binding['installed_identity_sha256']
        self.observed={'identities':self.identities,'protected':self.protected,
            'preservation':{'journal_sha256':self.recipe['journal_sha256'],'identities_sha256':self.recipe['identities_sha256'],'protected_sha256':self.binding['protected_inventory_sha256']}}
        start=datetime.now(timezone.utc)-timedelta(seconds=1)
        record={'version':1,'binding':self.binding,'argv':launch.canonical_argv(self.root),'env':launch.clean_env(),'cwd':str(f.ROOT),
            'python':{'path':launch.PYTHON,'sha256':launch.PYTHON_SHA256},'policy':launch.ref(self.root,'native-network.sb',p.digest(launch.e.policy(self.root))),
            'source_files':launch.source_hashes(self.reader),'started_at':start.isoformat(),'deadline_at':(start+timedelta(seconds=2400)).isoformat(),
            'pid':98765,'pgid':98765,'program':launch.ref(self.root,'present-program.json',launch.present.PROGRAM_SHA256),'program_selected_at':start.isoformat()}
        for name,raw in {'profile.json':p.canonical(f.fixed_profile().record()),'manifest.json':self.reader(f.SOURCE_FILES[2]),'present-program.json':self.reader(launch.present.PROGRAM_PATH),
            'native-network.sb':launch.e.policy(self.root),'controller-launch.json':p.canonical(record),'controller.stdout':b'','controller.stderr':b''}.items():launch_process.exclusive(self.root/name,raw)
        read,write=os.pipe();os.write(write,p.canonical({key:self.binding[key] for key in ('version','attempt_id','challenge')}));os.close(write)
        with os.fdopen(read,'rb',buffering=0) as stream,patch.object(launch.os,'getpid',return_value=98765),patch.object(launch.os,'getpgrp',return_value=98765),patch.object(launch.sys,'orig_argv',launch.canonical_argv(self.root)),patch.dict(os.environ,launch.clean_env(),clear=True):
            self.admission=launch.admit_child(self.root,stream=stream)
        self.events=[];self.observer=Mock();self.observer.observe.side_effect=lambda:deepcopy(self.observed);self.observer.preservation_spec.return_value=self.recipe
        self.daemon=Mock();self.daemon.inventory.return_value={key:[] for key in ('containers','networks','volumes')};self.daemon.image_pins.return_value=f.expected_pins()['images']
        self.stack.enter_context(patch.object(factory.original,'OriginalObserver',return_value=self.observer))
        self.stack.enter_context(patch.object(factory.daemon,'Daemon',return_value=self.daemon))
        self.source=self.stack.enter_context(patch.object(host,'source',return_value=self.binding['source']))
        self.stack.enter_context(patch.object(host,'binary_pins',side_effect=lambda:self.events.append('pins')))
        self.stack.enter_context(patch.object(host,'ports',return_value={str(n):False for n in f.RESERVED_PORTS}))
        self.stack.enter_context(patch.object(host,'command',return_value=VM));self.cache=self.stack.enter_context(patch.object(host,'cache'))
        self.stack.enter_context(patch.object(preflight,'historical_probe',return_value=b'{}'))
        def probe(root):self.events.append('first-write');return p.write_new(root,'egress-probe',b'{}')
        self.probe=self.stack.enter_context(patch.object(preflight,'copy_historical_probe',side_effect=probe))
        self.legacy=self.stack.enter_context(patch.object(factory.legacy,'write_legacy',return_value=({'path':str(self.root/'legacy-provenance.json'),'sha256':'a'*64},{'synthetic':True})))

    def tearDown(self):self.stack.close();self.temp.cleanup()

    def test_build_uses_real_minted_admission_and_fresh_baseline_before_writes(self):
        value=factory.build_runtime(self.admission)
        self.assertIs(type(value),factory.runtime.RootRuntime);self.assertIs(value.original_factory(),self.observer)
        self.assertLess(self.events.index('pins'),self.events.index('first-write'))
        self.assertGreaterEqual(self.source.call_count,2);self.assertGreaterEqual(self.observer.observe.call_count,2)
        self.assertIs(value.shutdown.observer,self.observer);self.assertEqual(value.preflight()['egress_probe']['sha256'],p.digest(b'{}'))
        self.daemon.create_network.assert_not_called();self.assertFalse((self.root/'home').exists())
        context=value.source.__self__;self.assertEqual(context.expected['preservation'],self.recipe)
        self.assertNotEqual(context.expected['preservation'],self.observed['preservation'])

    def test_forged_or_stale_admission_cannot_open_observer_or_write_metadata(self):
        fake=launch.AdmittedLaunch(self.admission.root,self.admission._raw,self.admission._ref)
        with self.assertRaises(p.ProtocolError):factory.build_runtime(fake)
        self.observer.observe.assert_not_called();self.probe.assert_not_called();self.legacy.assert_not_called()
        self.source.return_value={**self.binding['source'],'tree_sha256':'f'*64}
        with self.assertRaises(p.ProtocolError):factory.build_runtime(self.admission)
        self.observer.observe.assert_not_called();self.probe.assert_not_called()

    def test_foreign_or_changed_originals_and_missing_target_prerequisites_fail_before_write(self):
        for mode in ('initial-identity','mid-read','existing-target','low-memory'):
            with self.subTest(mode=mode):
                self.probe.reset_mock();self.legacy.reset_mock();self.observer.observe.side_effect=lambda:deepcopy(self.observed)
                self.daemon.inventory.return_value={key:[] for key in ('containers','networks','volumes')}
                if mode=='initial-identity':
                    changed=deepcopy(self.observed);changed['identities']['network']='f'*64;self.observer.observe.return_value=changed;self.observer.observe.side_effect=None
                elif mode=='mid-read':
                    changed=deepcopy(self.observed);changed['preservation']['journal_sha256']='f'*64;self.observer.observe.side_effect=[deepcopy(self.observed),changed]
                elif mode=='existing-target':self.daemon.inventory.return_value={'containers':['f'*64],'networks':[],'volumes':[]}
                with patch.object(host,'command',return_value=VM if mode!='low-memory' else VM.replace(b'262144',b'1')),self.assertRaises(p.ProtocolError):factory.build_runtime(self.admission)
                self.probe.assert_not_called();self.legacy.assert_not_called();self.daemon.create_network.assert_not_called()

    def test_network_requires_staged_cache_fresh_source_and_actual_absent_target(self):
        value=factory.build_runtime(self.admission);f.WORKDIR.mkdir(mode=0o700);(self.root/'home').mkdir(mode=0o700)
        value.network();self.cache.assert_called();self.daemon.create_network.assert_called_once()
        self.source.return_value={**self.binding['source'],'revision':'f'*40}
        with self.assertRaises(p.ProtocolError):value.network()
        self.daemon.create_network.assert_called_once()


class Host(unittest.TestCase):
    def test_real_tree_snapshot_requires_clean_complete_tracked_source_without_running_git(self):
        with tempfile.TemporaryDirectory(dir='/tmp') as directory:
            project=Path(directory).resolve();(project/'src').mkdir();tracked=[]
            for index in range(101):
                name=f'src/synthetic_{index:03}.py';(project/name).write_text('# synthetic source only\n');tracked.append(name)
            responses={'revision':('a'*40+'\n').encode(),'dirty':b'','tracked':('\0'.join(tracked)+'\0').encode()}
            with patch.object(host.contract,'ROOT',project),patch.object(host,'command',side_effect=lambda kind,**_:responses[kind]):
                value=host.source(deadline=1);self.assertTrue(value['committed']);self.assertEqual(value['revision'],'a'*40)
                responses['dirty']=b' M src/synthetic_000.py\n'
                with self.assertRaises(p.ProtocolError):host.source(deadline=1)
                responses['dirty']=b'';(project/'src/untracked.py').write_text('# synthetic untracked\n')
                with self.assertRaises(p.ProtocolError):host.source(deadline=1)
    def test_streamed_binary_digest_has_a128mib_source_bound_and_rejects_links(self):
        self.assertEqual(host.EXECUTABLE_LIMIT,128*1024*1024)
        with tempfile.TemporaryDirectory(dir='/tmp') as directory:
            path=Path(directory)/'synthetic-executable';raw=b'bounded-source-only'*100000;path.write_bytes(raw);path.chmod(0o700)
            self.assertEqual(host.executable_digest(path),p.digest(raw))
            linked=path.with_name('linked');linked.symlink_to(path)
            with self.assertRaises(p.ProtocolError):host.executable_digest(linked)
            with patch.object(host,'EXECUTABLE_LIMIT',100),self.assertRaises(p.ProtocolError):host.executable_digest(path)
            path.chmod(0o600)
            with self.assertRaises(p.ProtocolError):host.executable_digest(path)
    def test_conservative_memory_and_no_double_count(self):
        self.assertEqual(host.memory_bytes(VM+b'Pages speculative: 999999999.\nPages purgeable: 999999999.\n'),f.MIN_HEADROOM)
        for raw in (VM.replace(b'262144',b'1'),VM.replace(b'Pages free',b'other'),VM+b'Pages free: 1.\n',b'not vm stat'):
            with self.assertRaises(p.ProtocolError):host.memory_bytes(raw)
    def test_source_command_catalog_has_no_artifact_or_environment_override(self):
        self.assertEqual(set(host.COMMANDS),{'revision','dirty','tracked','memory'})
        self.assertTrue(all('--no-optional-locks' in host.COMMANDS[k] for k in ('revision','dirty','tracked')))
        self.assertNotIn('shell',host.COMMANDS);self.assertNotIn('docker',host.COMMANDS)
        with self.assertRaises(p.ProtocolError):host.command('caller-selected-command',deadline=0)


if __name__=='__main__':unittest.main(verbosity=2)
