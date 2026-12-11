"""Pure expected startup gates; no image/process/archive/runtime execution."""
from copy import deepcopy
import importlib.util
import json
from pathlib import Path
import unittest
from unittest.mock import patch
import witness_startup_recipe as recipe
import witness_protocol as p
import witness_profile as f
import witness_docker_native as native
import witness_disposal_state as state

LOCAL=Path(__file__).parent;REPO=LOCAL.parents[2]

def module(name):
    spec=importlib.util.spec_from_file_location(name.replace('.','_'),LOCAL/name)
    value=importlib.util.module_from_spec(spec);spec.loader.exec_module(value);return value

DOCKER=module('witness_docker.test.py');CHECK=module('witness_disposal_checkpoint.test.py')

def source(name):return (REPO/name).read_bytes()


def model():
    joined=CHECK.model();resources=joined['resources'];ctx=DOCKER.ctx()
    raw=DOCKER.inspected('db');raw.update(Id=resources['db_container'],Name='/'+f.DB_CONTAINER_NAME,
        Created=joined['created_at'],RestartCount=0)
    raw['NetworkSettings']['Networks'][f.NETWORK]['NetworkID']=resources['network']
    raw['HostConfig']['RestartPolicy']={'Name':'no','MaximumRetryCount':0}
    raw['State'].update(Pid=80,Paused=False,Restarting=False,
        StartedAt=joined['running_lifecycle']['started_at'],FinishedAt=joined['running_lifecycle']['finished_at'])
    image=json.loads(source(recipe.ASSETS[0][0]))['Config']
    keys={entry.split('=',1)[0] for entry in raw['Config']['Env']}
    raw['Config']['Env'] += [entry for entry in image['Env'] if entry.split('=',1)[0] not in keys]
    raw['Config'].update(User='',WorkingDir='/')
    for key,value in (('config_sha256',raw['Config']),('host_sha256',raw['HostConfig']),('mounts_sha256',raw['Mounts'])):
        joined['container'][key]=p.digest(p.canonical(value))
    created=dict(version=2,epoch='prefixture',binding=joined['binding'],resources=resources,
        creation_label=CHECK.NONCE,observed_at=joined['captured_at'],container=raw,
        volume=joined['volume'],network=joined['network'])
    preflight={'daemon':{'projection':{'version':{'Arch':'arm64','Os':'linux'},
        'info':{'Architecture':'aarch64','OSType':'linux'}}}}
    return created,joined,preflight,ctx


def validate(created=None,joined=None,preflight=None,ctx=None,reader=source):
    base=model();created=base[0] if created is None else created;joined=base[1] if joined is None else joined
    return recipe.validate_created(created,joined,base[2] if preflight is None else preflight,
        binding=base[1]['binding'],native_policy=native.policy_v2(expected_epoch='prefixture',creation_label=CHECK.NONCE),
        creation_label=CHECK.NONCE,ctx=base[3] if ctx is None else ctx,reader=reader)


class StartupRecipe(unittest.TestCase):
    def test_complete_modeled_source_creation_constructs_expected_profile_path_only(self):
        result=validate();self.assertEqual(result['expected_argv'],recipe.EXPECTED_ARGV)
        self.assertEqual(result['process']['Cmd'],None)
        self.assertEqual(result['process']['Entrypoint'][0:2],['sh','-c'])
        self.assertEqual(p.digest(recipe.EXPECTED_OPTS),recipe.OPTS_SHA256)
        self.assertEqual(result['unknown'],dict.fromkeys(recipe.UNKNOWN,'UNKNOWN'))
        self.assertNotIn('/nix/store/',result['expected_argv'][0])

    def test_each_source_asset_tamper_fails_before_using_any_untrusted_expectation(self):
        for path,_ in recipe.ASSETS:
            def reader(name):return source(name)+b' ' if name==path else source(name)
            with self.subTest(path=path),self.assertRaises(p.ProtocolError):validate(reader=reader)

    def test_missing_asset_and_exact_producer_execution_inventory_refuse_or_bind(self):
        import witness_parent_prepare as prepare
        names=prepare.execution_paths()
        self.assertTrue(set(recipe.SOURCE_FILES).issubset(names))
        for path,_ in recipe.ASSETS:
            def reader(name):
                if name==path:raise FileNotFoundError('synthetic missing Source asset')
                return source(name)
            with self.subTest(path=path),self.assertRaises(p.ProtocolError):validate(reader=reader)

    def test_all_seven_patches_two_derivations_five_hops_and_elf_remain_source_bound(self):
        image,derived,claims=recipe._assets(source)
        pins={row['copy']:row['sha256'] for row in derived['source_pins']}
        self.assertEqual(sum('patch' in name and not name.endswith('.drv') for name in pins),7)
        self.assertEqual(pins['base.drv'],'b8090121c6cf52004da08d3b5c95e572bc608be78371b6161c428455b4c1e30a')
        self.assertEqual(pins['plugin.drv'],'526839d737874a46fd6854e42e038af931443d1307c913bce8ad13909a94ba6e')
        self.assertEqual(len(derived['hops']),5)
        self.assertEqual({row['sha256'] for row in derived['elf']},{'c6f1950a6ba2c4079fb7ffdd3d2ffaaf71540007c52de28167fd248a561117ab'})
        self.assertTrue(all(row['executed'] is False for row in derived['elf']))

    def test_configured_controls_functions_files_initdb_and_path_cannot_drift(self):
        for entry in ('BASH_FUNC_exec%%=() { ignored; }','PGDATA_FILE=/other','ENV=/other',
            'POSTGRES_INITDB_ARGS=--other','PATH=/tmp','LD_PRELOAD=/other','QEMU_SET_ENV=x'):
            created,joined,_,_=model();env=created['container']['Config']['Env'];key=entry.split('=',1)[0]
            env[:]=[item for item in env if item.split('=',1)[0]!=key]+[entry]
            with self.subTest(key=key),self.assertRaises(p.ProtocolError):validate(created=created,joined=joined)

    def test_exact_recipe_cmd_cwd_user_mount_and_groups_refuse_overrides(self):
        for change in ('entrypoint','cmd','cwd','user','mount','group'):
            created,joined,_,_=model();raw=created['container']
            if change=='entrypoint':raw['Config']['Entrypoint'][2]+='\ncd /tmp'
            elif change=='cmd':raw['Config']['Cmd']=['postgres']
            elif change=='cwd':raw['Config']['WorkingDir']='/tmp'
            elif change=='user':raw['Config']['User']='100'
            elif change=='mount':raw['Mounts'].append({'Type':'bind','Source':'/tmp','Destination':'/nix'})
            else:raw['HostConfig']['GroupAdd']=['0']
            with self.subTest(change=change),self.assertRaises(p.ProtocolError):validate(created=created,joined=joined)

    def test_lifecycle_creation_nonce_private_hash_and_platform_mismatch_refuse(self):
        for change in ('restart','nonce','hash','start','daemon','image'):
            created,joined,preflight,_=model()
            if change=='restart':created['container']['RestartCount']=1
            elif change=='nonce':created['creation_label']='0'*64
            elif change=='hash':joined['container']['config_sha256']='0'*64
            elif change=='start':created['container']['State']['StartedAt']='2026-10-15T03:00:00Z'
            elif change=='daemon':preflight['daemon']['projection']['info']['Architecture']='arm64'
            else:created['container']['Image']='sha256:'+'0'*64
            with self.subTest(change=change),self.assertRaises(p.ProtocolError):validate(created,joined,preflight)

    def test_forged_parent_cannot_reach_source_private_inspection_or_expected_getter(self):
        import witness_parent_authority as authority
        for value in ({},None,object()):
            with patch.object(recipe,'_assets',side_effect=AssertionError('NO_READER')),\
              self.assertRaises(p.ProtocolError):recipe.for_parent(value)
        for descriptor in ('disposal_process','expected_postmaster_argv'):
            with self.assertRaises(p.ProtocolError):getattr(authority.ParentAuthority,descriptor).fget(object())

    def test_assets_have_truthful_supersession_and_no_cpu_or_process_observation(self):
        _,_,claims=recipe._assets(source)
        self.assertEqual(claims['unknown'],dict.fromkeys(recipe.UNKNOWN,'UNKNOWN'))
        self.assertIn('withdrawn',claims['supersedes']['max03_A'])
        self.assertIn('withdrawn',claims['supersedes']['max03_B'])
        self.assertIn('No getter',claims['admission'])
        self.assertIn('configured',claims['supersedes']['startup02_gate5'])


if __name__=='__main__':unittest.main(verbosity=2)
