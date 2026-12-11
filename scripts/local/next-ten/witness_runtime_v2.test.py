"""Real v2 admission/store/pipe validators with inert synthetic public inputs."""
from copy import deepcopy
from datetime import datetime,timedelta,timezone
from types import SimpleNamespace
import owner_test_data as owner_data
import importlib.util
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import witness_broker as broker
import witness_engine as engine
import witness_launch as launch
import witness_protocol as p
import witness_runtime_v2 as runtime
import witness_parent_prepare as prepare

spec=importlib.util.spec_from_file_location('launch_v2_model',Path(__file__).with_name('witness_launch_v2.test.py'))
model=importlib.util.module_from_spec(spec);spec.loader.exec_module(model)


class AdmissionV2(unittest.TestCase):
    def setUp(self):
        real_root=runtime.f.ROOT
        self.files={name:(real_root/name).read_bytes() for name in prepare.execution_paths()}
        self.tmp=tempfile.TemporaryDirectory(dir='/private/tmp');self.addCleanup(self.tmp.cleanup)
        self.base=Path(self.tmp.name).resolve();(self.base/'.tmp').mkdir(mode=0o700)
        self.root=self.base/'.tmp/w-0123456789abcdef';self.root.mkdir(mode=0o700)
        for name,raw in self.files.items():
            path=self.base/name;path.parent.mkdir(parents=True,exist_ok=True);path.write_bytes(raw)
        target=self.base/'scripts/local/next-ten/witness_parent_preflight.test.py';target.parent.mkdir(parents=True,exist_ok=True)
        target.write_bytes((real_root/'scripts/local/next-ten/witness_parent_preflight.test.py').read_bytes())
        self.scope=patch.object(runtime.f,'ROOT',self.base);self.scope.start();self.addCleanup(self.scope.stop)
        clock=patch.object(runtime.time,'monotonic',return_value=100.5);clock.start();self.addCleanup(clock.stop)
        at=lambda second:(datetime(2026,10,15,tzinfo=timezone.utc)+timedelta(seconds=second)).isoformat()
        self.launch,before=owner_data.baseline(self.root,epoch='prefixture',at=at)
        binding=self.launch['binding'];bound=runtime.f.validate_source(binding['source'],reader=self.files.__getitem__)
        binding.update(profile_sha256=bound['profile_sha256'],manifest_sha256=bound['manifest_sha256'])
        before['binding']=binding
        inventory=engine.build_inventory(binding['source'],execution_files={n:p.digest(v) for n,v in self.files.items()},
            git_blobs={n:engine.blob_oid(v,object_format='sha1') for n,v in self.files.items()},object_format='sha1')
        folder=runtime.store.source_directory(self.root);folder.parent.mkdir(mode=0o700);folder.mkdir(mode=0o700)
        def private_obj(stage,value):return self.write(runtime.store.paths(self.root)[1][stage],p.canonical(value))
        shim=SimpleNamespace(root=self.root,binding=binding,epoch='prefixture',at=at,private_obj=private_obj)
        evidence=owner_data.attach(shim,before,inventory)
        before['execution_inventory']=private_obj('inventory',inventory)
        before['source_refs']={name:{'path':str(folder/f'{i:04}.source'),'sha256':p.digest(self.files[name])}
            for i,name in enumerate(sorted(self.files))}
        for name,ref in before['source_refs'].items():self.write(Path(ref['path']),self.files[name])
        self.before_ref=private_obj('before',before)
        self.reader=engine.SourceReaderV2(inventory,files=self.files,parent_before=before,
            parent_before_ref=self.before_ref,owner_evidence=evidence)
        self.pipes=broker.Pipes();self.addCleanup(self.pipes.close)
        value=self.launch;value.update(broker=self.pipes.metadata(),pass_fds=list(self.pipes.child_fds()),
            cwd=str(self.base),argv=launch.canonical_argv_v2(self.root,expected_epoch='prefixture',broker=self.pipes.metadata()),
            parent_before=self.before_ref,execution_inventory=before['execution_inventory'],source_files=inventory['execution_files'],
            policy=launch.ref(self.root,'native-network.sb',p.digest(launch.e.policy(self.root))),
            program=launch.ref(self.root,'present-program.json',launch.present.PROGRAM_SHA256),started_at=at(1),program_selected_at=at(1))
        expected={'profile.json':p.canonical(runtime.f.fixed_profile().record()),
            'manifest.json':self.files[runtime.f.SOURCE_FILES[2]],
            'present-program.json':self.files[launch.present.PROGRAM_PATH],
            'native-network.sb':launch.e.policy(self.root),'controller.stdout':b'','controller.stderr':b''}
        for name,raw in expected.items():self.write(self.root/name,raw)
        self.go=dict(version=2,epoch='prefixture',binding=value['binding'],
            parent_before=self.before_ref,execution_inventory=before['execution_inventory'],deadline_ns=2500000000000)

    def write(self,path,raw):
        path.write_bytes(raw);path.chmod(0o600);return {'path':str(path),'sha256':p.digest(raw)}

    def admit(self,*,go=None,expected_epoch='prefixture',env=None):
        self.write(self.root/'controller-launch.json',p.canonical(self.launch))
        read,write=os.pipe();os.write(write,p.canonical(self.go if go is None else go));os.close(write)
        with os.fdopen(read,'rb',buffering=0) as stream,\
          patch.object(prepare,'public_source',side_effect=lambda name,*,deadline=None:self.files[name]),\
          patch.object(runtime.os,'getpid',return_value=98765),\
          patch.object(runtime.os,'getpgrp',return_value=98765),\
          patch.object(runtime.sys,'orig_argv',self.launch['argv']),\
          patch.dict(runtime.os.environ,launch.clean_env() if env is None else env,clear=True):
            return launch.admit_child_v2(self.root,expected_epoch=expected_epoch,stream=stream)

    def test_actual_source_store_and_inherited_pipe_identity_mint_only_v2_admission(self):
        cap=self.admit();self.addCleanup(cap.broker.close)
        self.pipes.request_write=self.pipes.response_read=None
        self.assertIs(launch.validate_admission_v2(cap),cap)
        self.assertEqual(cap.source_reader.execution_inventory,self.reader.execution_inventory)
        self.assertIs(type(cap.broker),broker.ClientV2);self.assertEqual(cap.epoch,'prefixture')
        with self.assertRaises(p.ProtocolError):launch.validate_admission(cap)
        forged=runtime.AdmittedLaunchV2(cap.root,cap._launch,cap.source_reader,cap.broker)
        with self.assertRaises(p.ProtocolError):runtime.validate_admission(forged)

    def test_wrong_go_epoch_before_inventory_or_environment_refuses(self):
        for change in ('epoch','before','inventory','env'):
            go=deepcopy(self.go);env=launch.clean_env()
            if change=='epoch':go['epoch']='ready'
            elif change=='before':go['parent_before']['sha256']='0'*64
            elif change=='inventory':go['execution_inventory']['path']='/foreign/inventory.json'
            else:env['BASH_ENV']='not-executed'
            with self.subTest(change=change),self.assertRaises(p.ProtocolError):self.admit(go=go,env=env)

    def test_changed_retained_source_broker_inode_or_home_refuses(self):
        name=next(iter(self.reader.parent_before['source_refs']));ref=self.reader.parent_before['source_refs'][name]
        self.write(Path(ref['path']),b'changed public Source')
        with self.assertRaises(p.ProtocolError):self.admit()
        self.write(Path(ref['path']),self.files[name])
        original=self.launch['broker']['request_ino'];self.launch['broker']['request_ino']='0'*16
        with self.assertRaises(p.ProtocolError):self.admit()
        self.launch['broker']['request_ino']=original
        (self.root/'home').mkdir(mode=0o700)
        with self.assertRaises(p.ProtocolError):self.admit()

    def test_forged_admission_refuses_before_root_factory_or_runtime_operations(self):
        import witness_root_runtime_v2 as factory
        forged=runtime.AdmittedLaunchV2(self.root,p.canonical(self.launch),self.reader,object())
        with patch.object(factory.platform,'source',side_effect=AssertionError('NO RUNTIME')):
            with self.assertRaises(p.ProtocolError):factory.build_runtime_v2(forged)
        with self.assertRaises(p.ProtocolError):runtime.ControllerV2({},admission=forged)


class OriginalGODeadline(unittest.TestCase):
    def test_missing_bool_or_expired_original_ns_cannot_read_private_stages(self):
        root=runtime.f.ROOT/'.tmp/w-0123456789abcdef'
        base=dict(version=2,epoch='prefixture',binding={},parent_before={},execution_inventory={},deadline_ns=600000000000)
        for mode in ('missing','bool','expired'):
            value=deepcopy(base)
            if mode=='missing':value.pop('deadline_ns')
            elif mode=='bool':value['deadline_ns']=True
            read,write=os.pipe();os.write(write,p.canonical(value));os.close(write)
            with self.subTest(mode=mode),os.fdopen(read,'rb',buffering=0) as stream,patch.object(runtime.time,'monotonic',return_value=601.0),patch.object(runtime.store,'read_stage',side_effect=AssertionError('NO_LATE_PRIVATE_STAGE')) as private:
                with self.assertRaises(p.ProtocolError):runtime.admit_child(root,expected_epoch='prefixture',stream=stream)
            private.assert_not_called()


if __name__=='__main__':unittest.main(verbosity=2)
