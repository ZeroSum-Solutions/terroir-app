"""SOURCE ONLY; synthetic Docker replies and generated text, no runtime/private IO."""
from copy import deepcopy
import importlib.util
import json
from pathlib import Path
from types import SimpleNamespace
import time
import unittest
from unittest.mock import Mock,patch
import direct_type_capture as d


def fixtures():
    types=SimpleNamespace(IMAGE_ID='sha256:'+'a'*64,
                          p=SimpleNamespace(NETWORK='terroir-next-ten-20261014-loopback'))
    cid,network,name,nonce='b'*64,'c'*64,'SOURCE_ONLY_NAME','d'*32
    base={'Entrypoint':['docker-entrypoint.sh'],'Cmd':['node','dist/server/server.js'],
        'WorkingDir':'/usr/src/app','User':None,'ExposedPorts':{'8080/tcp':{}},'Volumes':None,
        'Env':['PATH=/SOURCE_ONLY','NODE_VERSION=SOURCE_ONLY','YARN_VERSION=SOURCE_ONLY','PG_META_PORT=8080']}
    values={'PG_META_DB_URL':'SOURCE_ONLY_PRIVATE_CONNECTION', 'PG_META_GENERATE_TYPES':'typescript',
            'PG_META_GENERATE_TYPES_INCLUDED_SCHEMAS':'public'}
    config=dict(base,Image=types.IMAGE_ID,Entrypoint=[],User='',Labels={d.LABEL:nonce},
                Env=base['Env']+[key+'='+value for key,value in values.items()])
    value={'Id':cid,'Name':'/'+name,'Image':types.IMAGE_ID,'Config':config,
        'HostConfig':{'Memory':d.MEMORY,'MemorySwap':d.MEMORY,'NanoCpus':1000000000,
            'PidsLimit':128,'NetworkMode':network,'AutoRemove':False,
            'RestartPolicy':{'Name':'no','MaximumRetryCount':0},'IpcMode':'private'},
        'NetworkSettings':{'Ports':{'8080/tcp':None},'Networks':{types.p.NETWORK:{'NetworkID':''}}},
        'Mounts':[],'State':{'Status':'created','Running':False,'ExitCode':0,'OOMKilled':False,'Dead':False,'Error':''}}
    image={'Id':types.IMAGE_ID,'Config':base}
    return types,cid,network,name,nonce,values,value,image


def fake_docker(overrides=None):
    types,cid,network,name,nonce,values,value,image=fixtures()
    calls=[];inspects=0
    def run(args,*,env,deadline):
        nonlocal inspects
        calls.append(args)
        require_override=(overrides or {}).get(args[0])
        if isinstance(require_override,BaseException): raise require_override
        if args[0]=='create': output=(cid+'\n').encode()
        elif args[0]=='inspect':
            current=deepcopy(value);inspects+=1
            if inspects>1:current['State']['Status']='exited'
            if require_override:require_override(current,inspects)
            output=json.dumps([current]).encode()
        elif args[0]=='start':output=b'SOURCE_ONLY_GENERATED_BODY'
        elif args[0]=='wait':output=b'0\n'
        else:output=b''
        return {'argv':['docker','--host','unix://'+str(Path.home()/'.orbstack/run/docker.sock'),*args], 'actual_wait_exit':0,
                'group_absent':True,'failure':None,'stdout':output,'stderr':b''}
    kwargs=dict(types=types,before={'ids':{'containers':['e'*64]}},
        state={'identities':{'network':network}},image=image,env={},values=values,
        name=name,nonce=nonce,deadline=time.monotonic()+300.)
    return run,calls,kwargs,cid


class SourceOnly(unittest.TestCase):
    def test_entry_import_has_no_child_or_runtime_execution(self):
        path=Path(__file__).parents[1]/'next-ten-type-capture.py'
        loader=importlib.util.spec_from_file_location('source_only_direct_entry',path)
        entry=importlib.util.module_from_spec(loader)
        with patch('subprocess.Popen',side_effect=AssertionError('NO IMPORT EXECUTION')) as child:
            loader.loader.exec_module(entry)
            child.assert_not_called()
        self.assertEqual(entry.READY,'w-168a9a4bcf37681d')

    def test_entry_allows_only_exact_reviewed_shared_wait_fix_source_transition(self):
        path=Path(__file__).parents[1]/'next-ten-type-capture.py'
        loader=importlib.util.spec_from_file_location('source_only_direct_transition',path)
        entry=importlib.util.module_from_spec(loader);loader.loader.exec_module(entry)
        old={entry.CAP_PATH:entry.CAP_OLD,'unchanged_source':'a'*64}
        current=dict(old,**{entry.CAP_PATH:entry.CAP_CURRENT})
        delta=entry.source_transition(old,current)
        self.assertEqual(delta['historical_sha256'],entry.CAP_OLD)
        self.assertEqual(delta['current_sha256'],entry.CAP_CURRENT)
        for bad in (dict(current,extra='b'*64),dict(current,unchanged_source='b'*64),
                    dict(current,**{entry.CAP_PATH:'b'*64}),old):
            with self.assertRaises(Exception):entry.source_transition(old,bad)
        with self.assertRaises(Exception):entry.source_transition(current,current)

    def test_fixed_caps_no_pull_no_secret_argv_and_explicit_entrypoint_clear(self):
        types,_,network,name,nonce,values,_,_=fixtures()
        args=d.create_args(types,name=name,nonce=nonce,network=network)
        for option,value in (('--memory',str(d.MEMORY)),('--memory-swap',str(d.MEMORY)),
                             ('--cpus','1'),('--pids-limit','128'),('--pull','never'),('--entrypoint','')):
            self.assertEqual(args[args.index(option)+1],value)
        self.assertNotIn(values['PG_META_DB_URL'],args)
        self.assertEqual(args[-3:],[types.IMAGE_ID,'node','dist/server/server.js'])
        for forbidden in ('--privileged','--mount','--volume','--publish','--rm'):self.assertNotIn(forbidden,args)

    def test_exact_recipe_rejects_caps_ports_extra_env_mounts_network_and_entrypoint(self):
        types,cid,network,name,nonce,values,value,image=fixtures()
        d.ownership(value,cid=cid,name=name,nonce=nonce,types=types,baseline=[])
        d.inspect_recipe(value,image=image,types=types,network=network,env_values=values)
        mutations=[lambda x:x['HostConfig'].update(Memory=1),lambda x:x['HostConfig'].update(MemorySwap=-1),
            lambda x:x['HostConfig'].update(NanoCpus=0),lambda x:x['HostConfig'].update(PidsLimit=0),
            lambda x:x['HostConfig'].update(PortBindings={'8080/tcp':[{'HostPort':'8080'}]}),
            lambda x:x['Config']['Env'].append('PGPASSWORD=OTHER'),
            lambda x:x.update(Mounts=[{'Source':'/SOURCE_ONLY'}]),
            lambda x:x['HostConfig'].update(NetworkMode='host'),
            lambda x:x['Config'].update(Entrypoint=['docker-entrypoint.sh'])]
        for mutation in mutations:
            changed=deepcopy(value);mutation(changed)
            with self.subTest(mutation=mutations.index(mutation)),self.assertRaises(Exception):
                d.inspect_recipe(changed,image=image,types=types,network=network,env_values=values)
        wrong_namespace=deepcopy(value)
        wrong_namespace['NetworkSettings']['Networks']={'terroir-next-ten-witness-20261015-loopback':{'NetworkID':network}}
        with self.assertRaises(Exception):
            d.inspect_recipe(wrong_namespace,image=image,types=types,network=network,env_values=values)
        with self.assertRaises(Exception):d.ownership(value,cid=cid,name=name,nonce='f'*32,types=types,baseline=[])

    def test_normal_lifecycle_proves_daemon_exit_then_exact_cid_removal(self):
        run,calls,kwargs,cid=fake_docker()
        with patch.object(d,'docker',side_effect=run):result=d.lifecycle(**kwargs)
        self.assertIsNone(result['failure']);self.assertTrue(result['removed_and_absent'])
        self.assertEqual(result['raw'],b'SOURCE_ONLY_GENERATED_BODY')
        self.assertEqual([x[0] for x in calls],['create','inspect','start','wait','inspect','inspect','rm','ps'])
        self.assertEqual(calls[-2],['rm',cid])

    def test_attach_exit_does_not_substitute_for_daemon_exit_or_oom(self):
        for field,bad in (('ExitCode',1),('OOMKilled',True)):
            def mutate(value,n):
                if n==2:value['State'][field]=bad
            run,calls,kwargs,cid=fake_docker({'inspect':mutate})
            with patch.object(d,'docker',side_effect=run):result=d.lifecycle(**kwargs)
            self.assertIsNotNone(result['failure']);self.assertTrue(result['removed_and_absent'])
            self.assertIn(['rm',cid],calls)

    def test_uncertain_create_is_never_adopted_or_cleaned_by_name(self):
        run,calls,kwargs,_=fake_docker({'create':d.cap.UnsafeCleanup('SPAWN_UNKNOWN')})
        with patch.object(d,'docker',side_effect=run),self.assertRaises(d.cap.UnsafeCleanup):d.lifecycle(**kwargs)
        self.assertEqual(len(calls),1)

    def test_unknown_attach_transport_still_cleans_only_inspected_creation_cid_without_artifacts(self):
        run,calls,kwargs,cid=fake_docker({'start':d.cap.UnsafeCleanup('FD_UNKNOWN')})
        with patch.object(d,'docker',side_effect=run),patch.object(d.cap,'write_new') as write:
            with self.assertRaises(d.cap.UnsafeCleanup):d.lifecycle(**kwargs)
            write.assert_not_called()
        self.assertIn(['rm',cid],calls);self.assertEqual(sum(x[0]=='create' for x in calls),1)

    def test_unknown_pipe_close_raises_before_publication(self):
        child=Mock(returncode=0)
        child.stdout.close.side_effect=OSError('SOURCE_ONLY_UNKNOWN_CLOSE')
        selector=Mock();selector.get_map.return_value={}
        with patch.object(d.subprocess,'Popen',return_value=child), \
             patch.object(d.selectors,'DefaultSelector',return_value=selector), \
             patch.object(d.os,'set_blocking'),patch.object(d.cap,'write_new') as write:
            with self.assertRaises(d.cap.UnsafeCleanup):
                d.docker(['ps','--all','--quiet','--no-trunc'],env={},deadline=time.monotonic()+10.)
            write.assert_not_called()

    def test_interrupted_wait_never_signals_reusable_numeric_pid(self):
        child=Mock(returncode=None)
        child.wait.side_effect=KeyboardInterrupt('SOURCE_ONLY_WAIT_UNKNOWN')
        selector=Mock();selector.get_map.return_value={}
        with patch.object(d.subprocess,'Popen',return_value=child), \
             patch.object(d.selectors,'DefaultSelector',return_value=selector), \
             patch.object(d.os,'set_blocking'),patch.object(d.os,'killpg') as kill:
            with self.assertRaises(d.cap.UnsafeCleanup):
                d.docker(['wait','SOURCE_ONLY'],env={},deadline=time.monotonic()+10.)
            kill.assert_not_called()

    def test_direct_composition_replaces_only_exact_legacy_header(self):
        path=Path(__file__).parents[1]/'next-ten-types.py'
        loader=importlib.util.spec_from_file_location('source_only_direct_types',path)
        types=importlib.util.module_from_spec(loader)
        with patch('subprocess.Popen',side_effect=AssertionError('NO IMPORT EXECUTION')):loader.loader.exec_module(types)
        raw=(b'export type Json = string\nexport type Database = {\n  public: {\n'
             b'actors: {};scope_grants: {};stock_operations: {};tenants: {};venues: {};pilot_commit_receipt: {};\n  }\n}\n'
             +b'// SOURCE_ONLY_PADDING\n'*1000)
        legacy=types.compose(raw);direct=d.compose(raw,types=types)
        self.assertTrue(direct.startswith(d.HEADER));self.assertNotIn(types.HEADER.encode(),direct)
        self.assertEqual(direct[len(d.HEADER):],legacy[len(types.HEADER.encode()):])
        with self.assertRaises(Exception):d.compose(b'not generated types',types=types)


if __name__=='__main__':unittest.main()
