"""Synthetic inventory checks; no Git, private metadata or child execution."""
from copy import deepcopy
import unittest
from unittest.mock import patch
import witness_engine as e
import witness_protocol as p

SOURCE={'revision':'1'*40,'tree_sha256':'2'*64,'committed':True,
        'revision_role':'exact-committed-source'}


def fixture(fmt='sha1'):
    files={name:('synthetic public '+name).encode() for name in e.required_paths()}
    hashes={name:p.digest(raw) for name,raw in files.items()}
    inventory=e.build_inventory(SOURCE,execution_files=hashes,
        git_blobs={name:e.blob_oid(raw,object_format=fmt) for name,raw in files.items()},object_format=fmt)
    return files,inventory


class InventoryTests(unittest.TestCase):
    def test_actual_producer_inventory_binds_private_helpers_without_engine_retag(self):
        import witness_parent_prepare as prepare
        inventory=prepare.execution_paths()
        for name in ('witness_private_files.py','witness_private_registration.py','witness_owner_ready.py'):
            path='scripts/local/next-ten/'+name
            self.assertIn(path,inventory);self.assertNotIn(path,e.ENGINE_FILES)
    def test_compatible_stops_each_reader_at_same_absolute_deadline(self):
        files,value=fixture();clock=[599.9];seen=[]
        def read(name,*,deadline=None):
            self.assertEqual(deadline,600.0);seen.append(name);clock[0]=601.0;return files[name]
        with patch.object(e.time,'monotonic',side_effect=lambda:clock[0]),self.assertRaises(p.ProtocolError):
            e.compatible(value,expected_source=SOURCE,current_reader=read,deadline=600.0)
        self.assertEqual(seen,[e.ENGINE_FILES[0]])
        seen.clear()
        with patch.object(e.time,'monotonic',return_value=601.0),self.assertRaises(p.ProtocolError):
            e.compatible(value,expected_source=SOURCE,current_reader=read,deadline=600.0)
        self.assertEqual(seen,[])

    def test_current_callback_expiry_before_content_prevents_first_read(self):
        files,value=fixture();clock=[599.9];reads=[]
        def read(name,*,deadline):
            self.assertEqual(deadline,600.0);clock[0]=601.0
            e.budget(deadline);reads.append(name);return files[name]
        with patch.object(e.time,'monotonic',side_effect=lambda:clock[0]),self.assertRaises(p.ProtocolError):
            e.compatible(value,expected_source=SOURCE,current_reader=read,deadline=600.0)
        self.assertEqual(reads,[])

    def test_exact_public_root_files_are_retained_and_verified(self):
        files,value=fixture()
        for name in sorted(e.PUBLIC_ROOT_FILES):
            self.assertEqual(e.public_path(name),name)
            files[name]=('synthetic public root '+name).encode()
        value=e.build_inventory(SOURCE,execution_files={n:p.digest(v) for n,v in files.items()},
            git_blobs={n:e.blob_oid(v,object_format='sha1') for n,v in files.items()},object_format='sha1')
        self.assertEqual(p.decode(p.canonical(value),'SourceInventoryV2'),value)
        seen=[]
        actual=e.verify_bytes(value,expected_source=SOURCE,
            reader=lambda name:(seen.append(name),files[name])[1])
        self.assertEqual(actual,files)
        self.assertTrue(e.PUBLIC_ROOT_FILES<=set(seen))

    def test_exact115_engine_and_both_git_object_formats(self):
        self.assertEqual(len(e.ENGINE_FILES),115)
        self.assertEqual(len(set(e.ENGINE_FILES)),115)
        for name in ('witness_owner_graph.py','witness_owner_commit_records.py','witness_disposal_staged_contract.py'):
            self.assertIn('scripts/local/next-ten/'+name,e.ENGINE_FILES)
        self.assertNotIn('scripts/local/next-ten/witness_owner_final_fresh.py',e.ENGINE_FILES)
        for name in ('witness_historical_inputs.py','witness_historical_ready.py','witness_prior_origin_schema.py',
                     'witness_registered.py','fixture_completion_v2.py','fixture_completion_v2_root.py',
                     'verify_admission_inventory.py','witness_owned_projection.py'):
            self.assertIn('scripts/local/next-ten/'+name,e.ENGINE_FILES)
        for name in ('next-ten-startup-image-config.json','next-ten-startup-recipe.json','next-ten-startup-claims.json'):
            self.assertIn('docs/contracts/'+name,e.ENGINE_FILES)
        for name in ('witness_owner_ready.py','witness_private_registration.py','witness_private_files.py'):
            self.assertNotIn('scripts/local/next-ten/'+name,e.ENGINE_FILES)
        self.assertIn('scripts/local/next-ten/witness_view_output_v2.py',e.ENGINE_FILES)
        self.assertIn('scripts/local/next-ten/witness_seen_v2.py',e.ENGINE_FILES)
        self.assertIn('scripts/local/next-ten/witness_parent_owner_records.py',e.ENGINE_FILES)
        self.assertIn('scripts/local/next-ten/witness_datum.py',e.ENGINE_FILES)
        self.assertIn('scripts/local/next-ten/witness_disposal_checkpoint.py',e.ENGINE_FILES)
        self.assertIn('scripts/local/next-ten/witness_disposal_state.py',e.ENGINE_FILES)
        self.assertIn('scripts/local/next-ten/witness_process_v2.py',e.ENGINE_FILES)
        self.assertEqual(e.PUBLIC_ROOT_FILES,{'package.json','pnpm-lock.yaml','tsconfig.json','playwright.config.ts','.gitignore'})
        self.assertNotIn('.gitignore',e.ENGINE_FILES)
        for fmt in ('sha1','sha256'):
            files,value=fixture(fmt)
            self.assertEqual(e.verify_bytes(value,expected_source=SOURCE,reader=files.__getitem__),files)
            self.assertEqual(e.compatible(value,expected_source=SOURCE,current_reader=files.__getitem__),value)
            self.assertEqual(len(e.blob_oid(b'',object_format=fmt)),40 if fmt=='sha1' else 64)
        self.assertEqual(e.blob_oid(b'',object_format='sha1'),'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391')

    def test_all_paths_authorized_before_any_callback(self):
        for bad in ('.tmp/status.json','scripts/.private/secret','/absolute','scripts/../status','node_modules/x',
                    '.package.json','package.json/private','package.json/../private',
                    'package.json/.private','private/package.json','./package.json',
                    'package.json/','package.json\x00','PACKAGE.JSON','.gitignore/private',
                    'scripts/.gitignore','private/.gitignore','./.gitignore','.gitignore/../secret',
                    '.gitignore\x00','.GITIGNORE'):
            files,value=fixture();value['execution_files'][bad]='3'*64
            value['git_blobs'][bad]='4'*40;seen=[]
            with self.assertRaises(p.ProtocolError):
                e.verify_bytes(value,expected_source=SOURCE,reader=lambda name:seen.append(name))
            self.assertEqual(seen,[])
            with self.assertRaises(p.ProtocolError):e.public_path(bad)
            with self.assertRaises(p.ProtocolError):p.decode(p.canonical(value),'SourceInventoryV2')
        for bad in (None,True,1,b'package.json'):
            with self.assertRaises(p.ProtocolError):e.public_path(bad)

    def test_missing_extra_engine_source_and_blob_mismatch_refuse(self):
        for kind in ('missing_engine','extra_engine','missing_migration','wrong_source','bool_version','format_width','blob','bytes'):
            with self.subTest(kind=kind):
                files,value=fixture();first=e.ENGINE_FILES[0]
                if kind=='missing_engine':value['engine_files'].pop(first)
                elif kind=='extra_engine':value['engine_files']['src/extra.ts']='3'*64
                elif kind=='missing_migration':
                    name=next(n for n in e.required_paths() if n.startswith('supabase/migrations/'))
                    value['execution_files'].pop(name);value['git_blobs'].pop(name)
                elif kind=='wrong_source':value['source']['revision']='9'*40
                elif kind=='bool_version':value['version']=True
                elif kind=='format_width':value['object_format']='sha256'
                elif kind=='blob':value['git_blobs'][first]='0'*40
                else:files[first]=b'different public bytes'
                with self.assertRaises(p.ProtocolError):e.verify_bytes(value,expected_source=SOURCE,reader=files.__getitem__)

    def test_unrelated_execution_change_does_not_weaken_engine_compatibility(self):
        files,value=fixture();name='scripts/local/next-ten/auth_http.py';files[name]=b'old producer'
        value=e.build_inventory(SOURCE,execution_files={n:p.digest(v) for n,v in files.items()},
            git_blobs={n:e.blob_oid(v,object_format='sha1') for n,v in files.items()},object_format='sha1')
        current={**files,name:b'new unrelated producer'}
        e.compatible(value,expected_source=SOURCE,current_reader=current.__getitem__)
        self.assertEqual(e.verify_bytes(value,expected_source=SOURCE,reader=files.__getitem__)[name],b'old producer')
        current[e.ENGINE_FILES[0]]=b'changed consumed engine'
        with self.assertRaises(p.ProtocolError):e.compatible(value,expected_source=SOURCE,current_reader=current.__getitem__)

    def test_retained_reader_is_opaque_defensive_and_rejects_unlisted_source(self):
        files,value=fixture()
        before={'expected_source':deepcopy(SOURCE),'execution_inventory':
            {'path':'/synthetic/inventory.json','sha256':p.digest(p.canonical(value))}}
        ref={'path':'/synthetic/before.json','sha256':p.digest(p.canonical(before))}
        reader=e.SourceReaderV2(value,files=files,parent_before=before,parent_before_ref=ref)
        first=e.ENGINE_FILES[0];old=files[first];files[first]=b'changed caller dictionary'
        self.assertEqual(reader(first),old)
        reader.execution_inventory['engine_id']='changed'
        reader.parent_before['expected_source']['revision']='9'*40
        self.assertEqual(reader.execution_inventory,value)
        self.assertEqual(reader.parent_before,before)
        for path in ('.tmp/status.json','src/unlisted.ts'):
            with self.assertRaises(p.ProtocolError):reader(path)
        with self.assertRaises(p.ProtocolError):
            e.SourceReaderV2(value,files=fixture()[0],parent_before=before,
                parent_before_ref={**ref,'sha256':'0'*64})
        before['execution_inventory']['sha256']='0'*64
        with self.assertRaises(p.ProtocolError):e.SourceReaderV2(value,files=fixture()[0],parent_before=before,parent_before_ref=ref)


if __name__=='__main__':unittest.main(verbosity=2)
