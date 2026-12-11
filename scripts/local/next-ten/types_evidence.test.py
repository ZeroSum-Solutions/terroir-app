"""Synthetic in-memory artifacts; no private inputs, CLI or SQL execute."""
from copy import deepcopy
from datetime import datetime,timezone
import importlib.util
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import types_evidence as e
import witness_admission as a
import witness_commands as commands
import witness_protocol as p

spec=importlib.util.spec_from_file_location('types_evidence_real_types',Path(__file__).parents[1]/'next-ten-types.py')
t=importlib.util.module_from_spec(spec);spec.loader.exec_module(t)
SOURCE={'revision':'a'*40,'tree_sha256':'b'*64,'committed':True,'revision_role':'exact-committed-source'}
IDS={'containers':{'db':'d'*64},'network':'owned-network','volumes':{}}
GOAL=Path('/private/tmp/next-ten-synthetic-types-goal')


def fixture(mode='check',token='1'):
    files={};folder=GOAL/'attempts'/('types-'+token*32)
    def save(path,raw):
        if not isinstance(raw,bytes):raw=p.canonical(raw)
        files[str(path)]=raw;return {'path':str(path),'sha256':p.digest(raw)}
    migrations=[dict(path=name,sha256='f'*64) for name in (*commands.f.FOUNDATION_PATHS,*commands.UP_PATHS)]
    witness={'path':str(commands.f.ROOT/'.tmp/w-0123456789abcdef/conformance.json'),'sha256':'e'*64}
    catalog=p.canonical(dict(server='170006',database='postgres',schema=[dict(kind='schema',name='synthetic-'+str(n),value='synthetic-only') for n in range(101)]))
    binding=dict(version=2,kind=a.KIND,route=a.ROUTE,epoch='prefixture',project=a.PROJECT,
        source=SOURCE,identities=IDS,migrations=migrations,schema_sha256=p.digest(catalog),witness=witness)
    manifest=dict(version=1,source=SOURCE,identities=IDS,project=a.PROJECT,migrations=migrations,
        worktree=str(t.p.ROOT),api=t.c.API,app=t.c.APP,ports=t.c.PORTS,network=t.p.NETWORK,
        ownership_sha256='f'*64,synthetic=True)
    raw=(b'export type Json = string\nexport type Database = {\n public: {\n'
        b'actors: {}\nscope_grants: {}\nstock_operations: {}\ntenants: {}\nvenues: {}\npilot_commit_receipt: {}\n'+b' '*17000+b'\n }}\n\n')
    generated=t.compose(raw);preimage=b'old synthetic types\n' if mode=='write' else generated
    inventory=dict(ids=dict(containers=['d'*64],networks=['owned-network'],volumes=[]),
        states={'d'*64:'running'},networks={'owned-network':{}},volumes={})
    timestamp=datetime.now(timezone.utc).timestamp()
    helper=dict(id='c'*64,created=datetime.fromtimestamp(timestamp,timezone.utc).isoformat(),
        image=t.IMAGE_ID,network=IDS['network'],database_metadata_verified=True,auto_remove=True,mounts=[],ports=[])
    extra=dict(route=a.ROUTE,epoch='prefixture',witness=witness,
        binding=save(folder/'schema-binding.json',binding),manifest=save(folder/'runtime-manifest.json',manifest),
        preimage=save(folder/'database.before.ts.private',preimage),postimage=save(folder/'database.after.ts.private',generated))
    streams={'generator.stdout.private':raw,'generator.stderr.private':b''}
    for name,body in streams.items():save(folder/name,body)
    save(folder/'database.generated.ts.private',generated)
    for name in ('catalog-before.private','catalog-after.private'):save(folder/name,catalog)
    receipt=dict(version=2,kind='next-ten-types-witness',project=a.PROJECT,mode=mode,status='PASS',
        source=SOURCE,identities=IDS,actual_exit=0,process_group_absent=True,started_at=timestamp,
        completed_at=timestamp+.5,elapsed_seconds=.5,argv=t.argv(),image=dict(image=t.IMAGE,id=t.IMAGE_ID,repo_digest=t.REPO_DIGEST),
        before=inventory,after=deepcopy(inventory),helper=helper,manifest_sha256=extra['manifest']['sha256'],
        schema_binding_sha256=extra['binding']['sha256'],artifact_sha256=p.digest(generated),raw_sha256=p.digest(raw),
        schema_sha256=p.digest(catalog),captures={name:dict(bytes=len(body),sha256=p.digest(body)) for name,body in streams.items()},
        child_spawned=True,helper_observation='MATCHED',helper_observations=['UNOBSERVED','MATCHED'],helper_ownership='UNPROVEN',
        helper_cleanup='CLI_AUTO_REMOVE_ONLY',helper_stop_authority=False,inventory_status='IDENTICAL',inventory_observations=['IDENTICAL'],
        cancelled=False,timed_out=False,promotion_performed=mode=='write',reconciliation_required=False,admission=extra)
    ref=save(folder/'receipt.json',receipt)
    return dict(files=files,folder=folder,save=save,receipt=receipt,ref=ref,binding=binding,
                generated=generated,preimage=preimage,witness=witness)


class Evidence(unittest.TestCase):
    def setUp(self):
        self.patch=patch.object(e.original,'completion_module',return_value=SimpleNamespace(types=t,GOAL=GOAL))
        self.patch.start();self.addCleanup(self.patch.stop)
    def verify(self,f,mode='check'):
        return e.verify(f['ref'],mode=mode,source=SOURCE,identities=IDS,
            reader=lambda ref:f['files'][ref['path']],binding_value=f['binding'])
    def reseal(self,f):f['ref']=f['save'](f['folder']/'receipt.json',f['receipt'])
    def test_real_composition_all_captures_and_binding_match(self):
        for mode in ('check','write','capture'):
            f=fixture(mode);result=self.verify(f,mode)
            self.assertEqual(result['generated_sha256'],p.digest(f['generated']))
            self.assertEqual(result['preimage_sha256'],p.digest(f['preimage']))
            self.assertEqual(result['witness'],f['witness'])
    def test_false_flags_unknown_tags_boolean_exit_and_source_reject(self):
        mutations=[('version',True),('version',1),('kind','legacy'),('actual_exit',False),('actual_exit',1),
            ('process_group_absent',False),('promotion_performed',True),('timed_out',True),('child_spawned',False),
            ('cancelled',True),('helper_ownership','PROVEN'),('helper_observations',['UNOBSERVED']),
            ('reconciliation_required',True),('unknown','no')]
        for key,value in mutations:
            f=fixture();f['receipt'][key]=value;self.reseal(f)
            with self.subTest(key=key,value=value),self.assertRaises((ValueError,KeyError)):self.verify(f)
    def test_missing_changed_or_path_swapped_artifact_reject_before_success(self):
        for name in ('schema-binding.json','runtime-manifest.json','database.before.ts.private','database.after.ts.private',
                     'generator.stdout.private','database.generated.ts.private','catalog-after.private'):
            f=fixture();f['files'][str(f['folder']/name)]=b'changed'
            with self.subTest(name=name),self.assertRaises(ValueError):self.verify(f)
        f=fixture();f['receipt']['admission']['preimage']['path']='/private/tmp/foreign.private';self.reseal(f)
        with self.assertRaises(ValueError):self.verify(f)
    def test_resealed_false_current_postimage_or_schema_not_accepted(self):
        f=fixture();f['receipt']['admission']['postimage']=f['save'](f['folder']/'database.after.ts.private',b'forged postimage');self.reseal(f)
        with self.assertRaises(ValueError):self.verify(f)
        f=fixture();f['receipt']['after']['states']['d'*64]='exited';self.reseal(f)
        with self.assertRaises(ValueError):self.verify(f)
    def test_binding_epoch_or_witness_cannot_be_changed_under_seal(self):
        for key,value in (('epoch','ready'),('witness',dict(path='/private/tmp/foreign.json',sha256='c'*64))):
            f=fixture();f['receipt']['admission'][key]=value;self.reseal(f)
            with self.subTest(key=key),self.assertRaises(ValueError):self.verify(f)
    def test_wrong_target_source_mode_or_noncanonical_receipt_path(self):
        f=fixture()
        for kwargs in (dict(source={**SOURCE,'revision':'d'*40}),dict(identities={**IDS,'network':'foreign'}),dict(mode='write')):
            args=dict(mode='check',source=SOURCE,identities=IDS,reader=lambda ref:f['files'][ref['path']]);args.update(kwargs)
            with self.subTest(kwargs=kwargs),self.assertRaises(ValueError):e.verify(f['ref'],**args)
        with self.assertRaises(ValueError):e.verify(dict(path='/private/tmp/status.json',sha256='a'*64),mode='check',source=SOURCE,identities=IDS,reader=lambda _:self.fail('must refuse before IO'))

    def test_resealed_catalog_still_requires_actual_owned_target_and_complete_shape(self):
        for mutate in (lambda v:v.update(server='160014'),lambda v:v.update(database='foreign'),
                lambda v:v.update(schema=[]),lambda v:v.update(extra='unknown')):
            f=fixture();raw=f['files'][str(f['folder']/'catalog-before.private')];catalog=a.decode(raw);mutate(catalog)
            raw=p.canonical(catalog)
            for name in ('catalog-before.private','catalog-after.private'):f['save'](f['folder']/name,raw)
            f['binding']['schema_sha256']=p.digest(raw)
            f['receipt']['admission']['binding']=f['save'](f['folder']/'schema-binding.json',f['binding'])
            f['receipt']['schema_binding_sha256']=f['receipt']['admission']['binding']['sha256']
            f['receipt']['schema_sha256']=p.digest(raw);self.reseal(f)
            with self.subTest(mutate=mutate),self.assertRaises(p.ProtocolError):self.verify(f)

    def test_full_catalog_above_small_metadata_limit_stays_within_generator_bound(self):
        f=fixture();catalog=dict(server='170006',database='postgres',schema=[dict(kind='function',name='synthetic-'+str(n),value='x'*12000) for n in range(101)])
        raw=p.canonical(catalog);self.assertGreater(len(raw),1024*1024)
        for name in ('catalog-before.private','catalog-after.private'):f['save'](f['folder']/name,raw)
        f['binding']['schema_sha256']=p.digest(raw)
        f['receipt']['admission']['binding']=f['save'](f['folder']/'schema-binding.json',f['binding'])
        f['receipt']['schema_binding_sha256']=f['receipt']['admission']['binding']['sha256']
        f['receipt']['schema_sha256']=p.digest(raw);self.reseal(f)
        self.assertEqual(self.verify(f)['schema_sha256'],p.digest(raw))


if __name__=='__main__':unittest.main(verbosity=2)
