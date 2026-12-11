#!/usr/bin/env python3
"""Synthetic recipe/metadata boundaries only; never construct the root observer."""
from copy import deepcopy
from types import SimpleNamespace
from unittest.mock import Mock, patch
import json
from pathlib import Path
import tempfile
import unittest
import witness_original as original
import witness_protocol as p
import witness_commands as commands


def recipe():
    run='11111111-1111-4111-8111-111111111111'
    return {'version':1,'journal_sha256':'a'*64,'identities_sha256':'b'*64,
      'expected':{key:'c'*64 for key in ('schema_sha256','public_schema_sha256','auth_sha256')},
      'prerequisites':{key:'d'*64 for key in ('initializer','schema','trial')},
      'users':{role:{'id':f'22222222-2222-4222-8222-{n:012d}',
               'email':role.replace('_','-')+'@'+run+'.terroir.test'}
               for n,role in enumerate(original.ROLES)}}


class OriginalBoundaries(unittest.TestCase):
    def test_executed_contract_inventory_import_is_in_retained_source_closure(self):
        import witness_engine as engine
        import witness_parent_prepare as prepare
        import witness_proof as proof
        name='scripts/local/next-ten/verify_admission_inventory.py'
        self.assertIn(name,original.SOURCE_FILES)
        self.assertIn(name,proof.source_names())
        self.assertIn(name,prepare.execution_paths())
        # Historical Ready now consumes this real completion/types import too;
        # its code is therefore part of cold engine compatibility as well.
        self.assertIn(name,engine.ENGINE_FILES)

    def test_retained_inventory_refuses_missing_or_changed_actual_import_file(self):
        import witness_engine as engine
        import witness_parent_prepare as prepare
        name='scripts/local/next-ten/verify_admission_inventory.py'
        names=prepare.execution_paths();self.assertIn(name,names)
        files={path:(commands.f.ROOT/path).read_bytes() for path in names}
        source={'revision':'a'*40,'tree_sha256':'b'*64,'committed':True,
                'revision_role':'exact-committed-source'}
        inventory=engine.build_inventory(source,
            execution_files={path:p.digest(raw) for path,raw in files.items()},
            git_blobs={path:engine.blob_oid(raw,object_format='sha1') for path,raw in files.items()},
            object_format='sha1')
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder);target=root/name;target.parent.mkdir(parents=True)
            target.write_bytes(files[name])
            def read(path):
                return prepare.public_source(path) if path==name else files[path]
            with patch.object(commands.f,'ROOT',root):
                self.assertEqual(engine.verify_bytes(inventory,expected_source=source,reader=read)[name],files[name])
                target.write_bytes(files[name]+b'\n# changed captured import\n')
                with self.assertRaises(p.ProtocolError):
                    engine.verify_bytes(inventory,expected_source=source,reader=read)
                target.unlink()
                with self.assertRaises(p.ProtocolError):
                    engine.verify_bytes(inventory,expected_source=source,reader=read)

    def test_chain_stops_before_dependencies_after_owned_crosses_original600(self):
        clock=[599.9];calls=[]
        def owned(**kwargs):
            calls.append(kwargs);clock[0]=601.0;return {'identities':{}}
        observer=object.__new__(original.OriginalObserver);observer._deadline=600.0
        observer._c=SimpleNamespace(f=SimpleNamespace(r=SimpleNamespace(owned=owned),
            source_dependencies=Mock(side_effect=AssertionError('NO_LATE_SOURCE_READ'))))
        with patch.object(original.time,'monotonic',side_effect=lambda:clock[0]),self.assertRaises(p.ProtocolError):observer._chain()
        self.assertEqual(calls,[dict(deadline=600.0)])

    def test_recipe_has_no_opaque_secret_or_arbitrary_sql_path_fields(self):
        value=recipe();self.assertEqual(original.validate_spec(value),value)
        for key in ('password','accessToken','sql','path','argv','env'):
            with self.subTest(key=key),self.assertRaises(p.ProtocolError):
                original.validate_spec({**value,key:'forbidden'})
        bad=deepcopy(value);bad['users']['cost']['password']='forbidden'
        with self.assertRaises(p.ProtocolError):original.validate_spec(bad)

    def test_identity_and_typed_recipe_mutations_refuse(self):
        for mutate in (
          lambda v:v.update(version=True),
          lambda v:v['users']['cost'].update(id=v['users']['permitted']['id']),
          lambda v:v['users']['cost'].update(email="cost@x'; SELECT secret;--"),
          lambda v:v['users']['cost'].update(email=v['users']['permitted']['email']),
          lambda v:v['expected'].update(schema_sha256=True),
          lambda v:v['expected'].update(extra='e'*64)):
            bad=recipe();mutate(bad)
            with self.assertRaises(p.ProtocolError):original.validate_spec(bad)

    def test_recipe_is_copied_and_invalid_recipe_never_loads_source(self):
        value=recipe();result=original.validate_spec(value)
        result['users']['cost']['id']='changed'
        self.assertNotEqual(result,value)
        with patch.object(original,'completion_module') as source,self.assertRaises(p.ProtocolError):
            original.preservation_input({'version':1},target=commands.Target('123'))
        source.assert_not_called()

    def test_preservation_builder_uses_actual_fixed_source_guards_only(self):
        # This reads only committed migration/source files through the pure
        # existing builders. It never calls OriginalObserver or an executor.
        value=recipe();sql=original.preservation_input(value,target=commands.Target('123'))
        self.assertTrue(sql.startswith(b'BEGIN READ ONLY;\nDO $witness_target$'))
        self.assertTrue(sql.endswith(b'ROLLBACK;\n'))
        for marker in (b'COMPLETION_NOT_EMPTY',b'COMPLETION_STORAGE_NOT_EMPTY',
          b'COMPLETION_PRIVATE_SCHEMA_CHANGED',b'COMPLETION_PUBLIC_SCHEMA_CHANGED',
          b'RETAINED_AUTH_ROWS_CHANGED',b'auth_sha256',b'history_sha256'):
            self.assertIn(marker,sql)
        self.assertNotIn(b'CREATE TABLE',sql);self.assertNotIn(b'INSERT INTO',sql)
        transported=json.loads(p.canonical(value))
        self.assertEqual(sql,original.preservation_input(transported,target=commands.Target('123')))

    def test_preservation_result_requires_exact_hashes_and_no_other_rows(self):
        value={'auth_sha256':'c'*64,'history_sha256':'e'*64}
        self.assertEqual(original.preservation_result(json.dumps(value).encode(),spec=recipe()),value)
        for bad in ({**value,'auth_sha256':'f'*64},{**value,'token':'secret'},
                    {**value,'history_sha256':True}):
            with self.assertRaises(p.ProtocolError):
                original.preservation_result(json.dumps(bad).encode(),spec=recipe())
        with self.assertRaises(p.ProtocolError):
            original.preservation_result(b'{"auth_sha256":"x","auth_sha256":"y"}',spec=recipe())

    def test_protected_observer_rejects_resource_state_drift(self):
        # Bypass construction, inject source-shaped fakes; no actual private
        # chain/runtime read or capability is acquired by this test.
        observer=object.__new__(original.OriginalObserver)
        observer._baseline_ids=observer._baseline_projection=None
        runtime=SimpleNamespace(inventory=Mock(return_value={'containers':['a'*64],
          'networks':[],'volumes':[]}),data=Mock(return_value=[{'Id':'a'*64,
          'Image':'sha256:'+'b'*64,'State':{'Status':'running'},
          'NetworkSettings':{'Networks':{}},'Mounts':[]}]))
        observer._c=SimpleNamespace(f=SimpleNamespace(r=runtime))
        spec=recipe();observer._chain=Mock(return_value=({'identities':{'db':'synthetic'}},spec))
        first=observer.observe();self.assertEqual(first,observer.observe())
        runtime.data.return_value[0]['State']['Status']='exited'
        with self.assertRaises(p.ProtocolError):observer.observe()


class BatchedOriginal(unittest.TestCase):
    def fixture(self):
        ids={'containers':[f'{n:064x}' for n in range(1,137)],
             'networks':[f'{n:064x}' for n in range(201,219)],
             'volumes':sorted('protected_volume_'+str(n) for n in range(47))}
        maps={'containers':{cid:{'Id':cid,'Image':'sha256:'+'b'*64,'State':{'Status':'running'},
                'NetworkSettings':{'Networks':{'original':{'NetworkID':ids['networks'][0]}}},'Mounts':[]} for cid in ids['containers']},
              'networks':{nid:{'Id':nid,'Driver':'bridge','Options':{'retained':'yes'}} for nid in ids['networks']},
              'volumes':{name:{'Name':name,'Driver':'local','Labels':{'retained':'yes'}} for name in ids['volumes']}}
        calls=[]
        def data(args):
            calls.append(args)
            prefix={('docker','inspect'):'containers',('docker','network','inspect'):'networks',('docker','volume','inspect'):'volumes'}
            kind=prefix.get(tuple(args[:3]),prefix.get(tuple(args[:2])))
            self.assertIsNotNone(kind);start=2 if kind=='containers' else 3
            self.assertEqual(args[start:],ids[kind])
            return [deepcopy(maps[kind][name]) for name in reversed(args[start:])]
        runtime=SimpleNamespace(inventory=Mock(return_value=deepcopy(ids)),data=Mock(side_effect=data))
        observer=object.__new__(original.OriginalObserver);observer._baseline_ids=observer._baseline_projection=None
        observer._c=SimpleNamespace(f=SimpleNamespace(r=runtime))
        observer._chain=Mock(return_value=({'identities':{'db':'synthetic'}},recipe()))
        return observer,runtime,ids,maps,calls

    def test_all136_containers18_networks47_volumes_exact_three_inspect_calls(self):
        observer,_runtime,ids,_maps,calls=self.fixture();value=observer.observe()
        self.assertEqual(value['protected']['ids'],ids)
        self.assertEqual(calls,[['docker','inspect',*ids['containers']],['docker','network','inspect',*ids['networks']],['docker','volume','inspect',*ids['volumes']]])
        self.assertEqual(len(value['protected']['containers']),136)

    def test_no_guard_cache_every_observation_queries_chain_inventory_and_all_resources(self):
        observer,runtime,_ids,_maps,calls=self.fixture();first=observer.observe();self.assertEqual(first,observer.observe())
        self.assertEqual(len(calls),6);self.assertEqual(calls[:3],calls[3:])
        self.assertEqual(observer._chain.call_count,2);self.assertEqual(runtime.inventory.call_count,2)

    def test_every_container_projection_and_whole_network_volume_metadata_remain_required(self):
        for kind,field in (('containers','Image'),('networks','Options'),('volumes','Labels')):
            observer,_runtime,ids,maps,_calls=self.fixture();observer.observe()
            maps[kind][ids[kind][-1]][field]='changed'
            with self.subTest(kind=kind),self.assertRaises(p.ProtocolError):observer.observe()

    def test_duplicate_missing_extra_foreign_and_nonlist_batch_response_refuse(self):
        for kind in ('containers','networks','volumes'):
            for mode in ('duplicate','missing','extra','foreign','notlist'):
                observer,runtime,ids,maps,_calls=self.fixture();original_data=runtime.data.side_effect
                def bad(args,kind=kind,mode=mode):
                    rows=original_data(args);matches=args[:2]==['docker','inspect'] if kind=='containers' else args[:3]==['docker',kind[:-1] if kind=='volumes' else 'network','inspect']
                    if not matches:return rows
                    if mode=='duplicate':return rows[:-1]+[rows[0]]
                    if mode=='missing':return rows[:-1]
                    if mode=='extra':return rows+[rows[0]]
                    if mode=='notlist':return {}
                    rows[0]['Name' if kind=='volumes' else 'Id']='foreign';return rows
                runtime.data.side_effect=bad
                with self.subTest(kind=kind,mode=mode),self.assertRaises(p.ProtocolError):observer.observe()

    def test_new_witness_resources_not_adopted_and_missing_original_fails(self):
        observer,runtime,ids,_maps,calls=self.fixture();first=observer.observe()
        runtime.inventory.return_value={key:[*values,'new_owned_'+key] for key,values in ids.items()}
        self.assertEqual(first,observer.observe());self.assertEqual(calls[:3],calls[3:])
        runtime.inventory.return_value['containers'].remove(ids['containers'][-1])
        with self.assertRaises(p.ProtocolError):observer.observe()
        self.assertEqual(len(calls),6)

    def test_unsafe_inventory_and_duplicate_names_refuse_before_any_inspect(self):
        for values in (['-flag'],['x','x'],[True],[['unhashable']],{},'not-list'):
            observer,runtime,_ids,_maps,_calls=self.fixture();runtime.inventory.return_value['volumes']=values
            with self.subTest(values=values),self.assertRaises(p.ProtocolError):observer.observe()
            runtime.data.assert_not_called()


if __name__ == '__main__':unittest.main()
