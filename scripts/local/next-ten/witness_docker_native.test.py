"""Pure v2 upstream transformations; no daemon, socket, worker or launch."""
from copy import deepcopy
import importlib.util
from pathlib import Path
import unittest
import witness_docker_native as native
import witness_profile as f
import witness_protocol as p

spec=importlib.util.spec_from_file_location('native_v1_policy_fixture',
    Path(__file__).with_name('witness_docker.test.py'))
model=importlib.util.module_from_spec(spec);spec.loader.exec_module(model)
NONCE='a'*64


class NativeV2(unittest.TestCase):
    def policy(self,epoch='prefixture'):
        return native.policy_v2(expected_epoch=epoch,creation_label=NONCE)

    def effective(self,body,role='db',epoch='prefixture'):
        return native.effective_create_v2(body,role=role,ctx=model.ctx(),policy=self.policy(epoch),
            expected_epoch=epoch,creation_label=NONCE)

    def test_unchanged_native_input_then_only_declared_edits_for_both_epochs_and_three_roles(self):
        for epoch in ('prefixture','ready'):
            for role in ('db','storage','auth'):
                body=model.create(role);before=deepcopy(body)
                result=self.effective(body,role,epoch)
                expected=deepcopy(before)
                expected['HostConfig'].update(Memory=f.DB_MEMORY if role=='db' else f.JOB_MEMORY,
                    NanoCpus=f.DB_NANOCPUS if role=='db' else f.JOB_NANOCPUS)
                if role=='db':expected['HostConfig']['RestartPolicy']={'Name':'no','MaximumRetryCount':0}
                self.assertEqual(p.digest(p.canonical(result)),p.digest(p.canonical(expected)))
                self.assertEqual(p.digest(p.canonical(body)),p.digest(p.canonical(before)))
                self.assertEqual(result['Labels'],dict(f.LABELS))

    def test_volume_only_nonce_unchanged_native_labels_and_no_extra_options(self):
        for body in ({'Name':f.VOLUME,'Labels':dict(f.LABELS)},
                     {'Name':f.VOLUME,'Labels':dict(f.LABELS),'Driver':'','DriverOpts':None}):
            before=deepcopy(body)
            actual=native.effective_volume_v2(body,policy=self.policy(),
                expected_epoch='prefixture',creation_label=NONCE)
            expected={**before,'Labels':{**dict(f.LABELS),native.CREATION_LABEL:NONCE}}
            self.assertEqual(actual,expected);self.assertEqual(body,before)
        for change in ('name','nonce_input','foreign_label','driver','option'):
            body={'Name':f.VOLUME,'Labels':dict(f.LABELS)}
            if change=='name':body['Name']='foreign'
            elif change=='nonce_input':body['Labels'][native.CREATION_LABEL]=NONCE
            elif change=='foreign_label':body['Labels']['foreign']='value'
            elif change=='driver':body['Driver']='local'
            else:body['DriverOpts']={'device':'foreign'}
            with self.subTest(change=change),self.assertRaises(p.ProtocolError):
                native.effective_volume_v2(body,policy=self.policy(),expected_epoch='prefixture',creation_label=NONCE)

    def test_candidate_cannot_send_effective_restart_or_resource_security_overrides(self):
        cases=(('RestartPolicy',{'Name':'no','MaximumRetryCount':0}),
            ('RestartPolicy',{'Name':'always','MaximumRetryCount':0}),('Memory',f.DB_MEMORY),
            ('Privileged',True),('NetworkMode','host'),('Binds',['/etc:/foreign']),
            ('PortBindings',{'5432/tcp':[{'HostIp':'0.0.0.0','HostPort':'58632'}]}))
        for field,value in cases:
            body=model.create('db');body['HostConfig'][field]=value
            with self.subTest(field=field),self.assertRaises(p.ProtocolError):self.effective(body)
        body=model.create('db');body['Labels'][native.CREATION_LABEL]=NONCE
        with self.assertRaises(p.ProtocolError):self.effective(body)

    def test_policy_requires_independent_epoch_nonce_and_exact_finite_fields(self):
        for change in ('epoch','nonce','width','version_bool','restart_bool','restart_extra','extra','id'):
            policy=self.policy()
            if change=='epoch':policy['epoch']='ready'
            elif change=='nonce':policy['creation_label']='b'*64
            elif change=='width':policy['creation_label']='a'*32
            elif change=='version_bool':policy['version']=True
            elif change=='restart_bool':policy['restart_policy']['MaximumRetryCount']=False
            elif change=='restart_extra':policy['restart_policy']['foreign']=True
            elif change=='id':policy['policy_id']='native-bootstrap-resources-v1'
            else:policy['allowed']=True
            with self.subTest(change=change),self.assertRaises(p.ProtocolError):
                native.validate_policy_v2(policy,expected_epoch='prefixture',creation_label=NONCE)
        for epoch,nonce in ((None,NONCE),('prefixture','a'*32),('prefixture',True)):
            with self.assertRaises(p.ProtocolError):native.policy_v2(expected_epoch=epoch,creation_label=nonce)

    def test_inspected_host_v2_is_explicit_and_v1_stays_unless_stopped(self):
        host=model.inspected('db')['HostConfig'];host['RestartPolicy']={'Name':'no','MaximumRetryCount':0}
        native.validate_inspected_host_v2(host,role='db',policy=self.policy(),
            expected_epoch='prefixture',creation_label=NONCE)
        with self.assertRaises(p.ProtocolError):native.validate_inspected_host(host,role='db')
        native.validate_inspected_host(model.inspected('db')['HostConfig'],role='db')
        for key,value in (('RestartPolicy',{'Name':'unless-stopped','MaximumRetryCount':0}),
                          ('Privileged',True),('ExtraHosts',['foreign'])):
            bad=deepcopy(host);bad[key]=value
            with self.assertRaises(p.ProtocolError):native.validate_inspected_host_v2(bad,
                role='db',policy=self.policy(),expected_epoch='prefixture',creation_label=NONCE)

    def test_returned_policy_and_effective_body_do_not_mutate_expected(self):
        policy=self.policy();copy=native.validate_policy_v2(policy,
            expected_epoch='prefixture',creation_label=NONCE)
        copy['restart_policy']['Name']='always'
        self.assertEqual(policy['restart_policy'],{'Name':'no','MaximumRetryCount':0})
        body=model.create('db');actual=self.effective(body);actual['Labels']['foreign']='value'
        self.assertEqual(body['Labels'],dict(f.LABELS))


if __name__=='__main__':unittest.main(verbosity=2)
