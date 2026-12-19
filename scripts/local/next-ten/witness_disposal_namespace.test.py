"""Full-byte synthetic production-validator model; no runtime observation."""
from copy import deepcopy
import importlib.util
import io
from pathlib import Path
import tarfile
import tempfile
import unittest
import witness_protocol as p
import witness_profile as f
import witness_disposal_archive as a
import witness_disposal_namespace as n
import witness_disposal_state as state


def load(name):
    spec=importlib.util.spec_from_file_location('disposal_model_'+name.replace('.','_'),Path(__file__).with_name(name))
    module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module);return module


pg=load('witness_disposal_pg.test.py')
SCRIPT=b'''#!/bin/bash\n\nset -euo pipefail\n\nKEY_FILE=/etc/postgresql-custom/pgsodium_root.key\n\nif [[ ! -f "${KEY_FILE}" ]]; then\n    head -c 32 /dev/urandom | od -A n -t x1 | tr -d ' \\n' > "${KEY_FILE}"\nfi\ncat $KEY_FILE\n'''
RESOURCES={'project':f.PROJECT,'db_container':'1'*64,'network':'2'*64,'volume':f.VOLUME,'jobs':['3'*64,'4'*64]}
CONFIG=b"vault.getkey_script = '"+n.PG_SCRIPT.encode()+b"'\n"


def policy():
    cid=RESOURCES['db_container'];base='/var/lib/docker/containers/'+cid
    return {'version':1,'daemon':deepcopy(n.INFO),
      'socket':{'path':str(Path.home()/'.orbstack/run/docker.sock'),'device':1,'inode':2,'uid':501},'log_config':{'Type':'json-file','Config':{}},
      'ipc_mode':'private','shm_size':67108864,'implicit_paths':{'HostsPath':base+'/hosts',
      'HostnamePath':base+'/hostname','ResolvConfPath':base+'/resolv.conf'},'special_members':[],
      'process':{'Cmd':['postgres','-c','config_file=/etc/postgresql/postgresql.conf'],'Entrypoint':['docker-entrypoint.sh']},
      'limits':{'archive_bytes':16*1024**3,'total_bytes':32*1024**3,'logs_bytes':1024**3},
      'vault':{'script':n.PG_SCRIPT,'script_sha256':n.PG_SCRIPT_SHA,'key':n.PG_KEY,
      'config_files':[{'path':'/etc/postgresql/postgresql.conf','sha256':p.digest(CONFIG)}],
      'catalog':{'path':'/synthetic/complete-catalog','sha256':'a'*64}}}


def tar(entries):
    raw=io.BytesIO()
    with tarfile.open(fileobj=raw,mode='w',format=tarfile.USTAR_FORMAT) as stream:
        for name,kind,value in entries:
            row=tarfile.TarInfo(name);row.mode=0o700;row.uid=row.gid=70;row.mtime=1700000000
            if kind=='file':row.size=len(value);stream.addfile(row,io.BytesIO(value));continue
            row.type={'directory':tarfile.DIRTYPE,'symlink':tarfile.SYMTYPE,'hardlink':tarfile.LNKTYPE}[kind]
            if kind!='directory':row.linkname=value
            stream.addfile(row)
    return raw.getvalue()


def sources():
    dirs=['etc','etc/postgresql','etc/postgresql-custom','usr','usr/lib','usr/lib/postgresql',
      'usr/lib/postgresql/bin','var','var/lib','var/lib/postgresql','var/lib/postgresql/data']
    root=[('.', 'directory',None),*((x,'directory',None) for x in dirs),
      ('etc/postgresql/postgresql.conf','file',CONFIG),('etc/postgresql-custom/pgsodium_root.key','file',b'a'*64),
      (n.PG_SCRIPT.lstrip('/'),'file',SCRIPT),('etc/hosts','file',b'STALE UNDERLAY'),
      ('var/lib/postgresql/data/PG_VERSION','file',b'STALE UNDERLAY')]
    cluster=[('data','directory',None),*((f'data/{x}','directory',None) for x in a.CLUSTER_DIRS),
      ('data/global/pg_control','file',bytes(pg.control())),('data/PG_VERSION','file',b'17\n'),
      ('data/pg_wal/000000010000000000000010','file',bytes(pg.wal()))]
    return [tar(root),tar(cluster),tar([('hosts','file',b'127.0.0.1 localhost\n')]),
      tar([('hostname','file',b'synthetic\n')]),tar([('resolv.conf','file',b'nameserver 127.0.0.1\n')])]


def packages(folder,raws=None):
    rows=[]
    for index,(root,raw) in enumerate(zip(('/',*state.PATHS),raws or sources())):
        path=folder/(str(index)+'.tar');path.write_bytes(raw);path.chmod(0o600)
        rows.append(a.inventory(path,root=root))
    return rows


class Namespace(unittest.TestCase):
    def test_full_production_coverage_uses_overlay_not_stale_rootfs(self):
        self.assertEqual(p.digest(SCRIPT),n.PG_SCRIPT_SHA)
        with tempfile.TemporaryDirectory() as name:
            rows=packages(Path(name));value=n.coverage(rows,system_identifier='123',profile_value=policy(),changes=[])
            self.assertIs(value['restore_tested'],False)
            space=n.Namespace(rows)
            self.assertEqual(space.read(n.PGDATA+'/PG_VERSION')[1],b'17\n')
            self.assertEqual(space.read('/etc/hosts')[1],b'127.0.0.1 localhost\n')
    def test_actual_added_changed_deleted_members_bound_to_rootfs(self):
        with tempfile.TemporaryDirectory() as name:
            rows=packages(Path(name));good=[{'Path':'/etc','Kind':0},{'Path':n.PG_SCRIPT,'Kind':1},{'Path':'/gone','Kind':2}]
            n.coverage(rows,system_identifier='123',profile_value=policy(),changes=good)
            for change in ({'Path':'/missing','Kind':1},{'Path':'/etc/hosts','Kind':2}):
                with self.assertRaises(p.ProtocolError):n.coverage(rows,system_identifier='123',profile_value=policy(),changes=[change])
    def test_unobserved_vault_provider_config_hash_or_caps_refuses(self):
        for mutate in (lambda x:x['vault'].update(script='/unobserved/vault'),
          lambda x:x['vault'].update(key='/external/key'),lambda x:x['limits'].update(total_bytes=True),
          lambda x:x.update(log_config={'Type':'journald','Config':{}}),
          lambda x:x['process']['Cmd'].extend(['-c','vault.getkey_script=/other'])):
            value=policy();mutate(value)
            with self.assertRaises(p.ProtocolError):n.profile(value)
        with tempfile.TemporaryDirectory() as name:
            rows=packages(Path(name));value=policy();value['vault']['config_files'][0]['sha256']='b'*64
            with self.assertRaises(p.ProtocolError):n.coverage(rows,system_identifier='123',profile_value=value,changes=[])
    def test_hardlink_inode_does_not_follow_later_overlay_and_symlink_does(self):
        raws=sources();raws[0]=tar([('etc','directory',None),('etc/hosts','file',b'underlay'),
          ('etc/hard','hardlink','etc/hosts'),('etc/sym','symlink','hosts')])
        with tempfile.TemporaryDirectory() as name:
            space=n.Namespace(packages(Path(name),raws))
            self.assertEqual(space.read('/etc/hard')[1],b'underlay')
            self.assertEqual(space.read('/etc/sym')[1],b'127.0.0.1 localhost\n')
    def test_config_selected_member_missing_overlay_cannot_use_underlay(self):
        with tempfile.TemporaryDirectory() as name:
            raws=sources();raws[1]=tar([('data','directory',None)])
            with self.assertRaises(p.ProtocolError):n.coverage(packages(Path(name),raws),system_identifier='123',profile_value=policy(),changes=[])
    def test_cycles_missing_component_and_external_pgdata_links_refuse(self):
        for entries in ([('etc','symlink','elsewhere')],[('etc','directory',None),('etc/a','symlink','a')]):
            with tempfile.TemporaryDirectory() as name:
                raws=sources();raws[0]=tar(entries);space=n.Namespace(packages(Path(name),raws))
                with self.assertRaises(p.ProtocolError):space.read('/etc/a')




class MountedProfile(unittest.TestCase):
    def value(self):
        r=RESOURCES;expected=policy();cid=r['db_container']
        return {'Config':{'Tty':False,'Volumes':{n.PGDATA:{}},**expected['process']},
          'HostConfig':{'Binds':[f.VOLUME+':'+n.PGDATA],'Tmpfs':None,'VolumesFrom':None,
            'Devices':None,'DeviceRequests':None,'Links':None,'Init':None,'Mounts':None,
            'NetworkMode':f.NETWORK,'IpcMode':'private','ShmSize':67108864,'LogConfig':expected['log_config']},
          'Mounts':[{'Type':'volume','Name':r['volume'],'Destination':n.PGDATA,'RW':True}],
          'NetworkSettings':{'Networks':{f.NETWORK:{'NetworkID':r['network']}}},
          'ShmPath':'/var/lib/docker/containers/'+cid+'/mounts/shm',**expected['implicit_paths']}
    def test_actual_mount_log_tty_implicit_path_and_process_mismatches_refuse(self):
        value=self.value();n.inspect(value,resources=RESOURCES,expected=policy())
        mutations=(lambda x:x['Config'].update(Tty=True),lambda x:x['HostConfig'].update(Init=0),
          lambda x:x['HostConfig'].update(Init=True),lambda x:x['HostConfig'].update(Tmpfs={'/secret':''}),
          lambda x:x['HostConfig'].update(VolumesFrom=['foreign']),lambda x:x['Mounts'].append({}),
          lambda x:x['HostConfig'].update(LogConfig={'Type':'syslog','Config':{}}),
          lambda x:x.update(HostsPath='/foreign/hosts'),lambda x:x['Config'].update(Cmd=['changed']),
          lambda x:x['NetworkSettings']['Networks'].update({'foreign':{}}),
          lambda x:x['Config']['Volumes'].update({'/uncovered':{}}))
        for mutate in mutations:
            bad=deepcopy(value);mutate(bad)
            with self.subTest(mutate=mutate),self.assertRaises(p.ProtocolError):n.inspect(bad,resources=RESOURCES,expected=policy())
    def test_only_targeted_setting_parsed_unrelated_escaped_values_remain_byte_preserved(self):
        config=b"archive_command='unrelated\\quoted'\n"+CONFIG
        raws=sources();old=CONFIG
        # Replace the exact Source-selected config member, not an unrelated hash.
        entries=[('etc','directory',None),('etc/postgresql','directory',None),
          ('etc/postgresql/postgresql.conf','file',config)]
        raws[0]=tar(entries)
        with tempfile.TemporaryDirectory() as name:
            space=n.Namespace(packages(Path(name),raws));expected=policy()['vault']
            expected['config_files'][0]['sha256']=p.digest(config)
            self.assertEqual(n.targeted_vault(space,expected),1)
    def test_oversized_selected_config_cannot_validate_truncated_prefix(self):
        raw=CONFIG+b'#'+b'x'*(a.MAX_TEXT+1)
        raws=sources();raws[0]=tar([('etc','directory',None),('etc/postgresql','directory',None),
          ('etc/postgresql/postgresql.conf','file',raw)])
        with tempfile.TemporaryDirectory() as name:
            space=n.Namespace(packages(Path(name),raws));expected=policy()['vault']
            expected['config_files'][0]['sha256']=p.digest(raw)
            with self.assertRaises(p.ProtocolError):n.targeted_vault(space,expected)




class OverlayAlias(unittest.TestCase):
    def test_overlay_ancestor_alias_cannot_select_underlay_cluster(self):
        raws=sources();root=[('var','directory',None),('var/lib','directory',None),
          ('var/lib/postgresql','symlink','/elsewhere')]
        raws[0]=tar(root)
        with tempfile.TemporaryDirectory() as name:
            with self.assertRaises(p.ProtocolError):n.coverage(packages(Path(name),raws),system_identifier='123',profile_value=policy(),changes=[])
    def test_targeted_vault_override_and_missing_assignment_refuse(self):
        for raw in (CONFIG+b"vault.getkey_script='/external/provider'\n",b"unrelated='value'\n"):
            raws=sources();raws[0]=tar([('etc','directory',None),('etc/postgresql','directory',None),
              ('etc/postgresql/postgresql.conf','file',raw)])
            with tempfile.TemporaryDirectory() as name:
                space=n.Namespace(packages(Path(name),raws));expected=policy()['vault']
                expected['config_files'][0]['sha256']=p.digest(raw)
                with self.assertRaises(p.ProtocolError):n.targeted_vault(space,expected)




def edits(raw,replacements,extra):
    entries=[]
    with tarfile.open(fileobj=io.BytesIO(raw),mode='r:') as stream:
        for row in stream:
            if row.name in replacements:
                entries.append((row.name,*replacements[row.name]));continue
            if row.isfile():entries.append((row.name,'file',stream.extractfile(row).read()))
            elif row.isdir():entries.append((row.name,'directory',None))
            elif row.issym():entries.append((row.name,'symlink',row.linkname))
            else:raise AssertionError('unexpected synthetic member')
    return tar([*entries,*extra])


class LinkTraversalRegression(unittest.TestCase):
    def validate(self,raws):
        with tempfile.TemporaryDirectory() as name:
            return n.coverage(packages(Path(name),raws),system_identifier='123',profile_value=policy(),changes=[])
    def test_script_alias_parent_component_cannot_certify_other_approved_bytes(self):
        raws=sources();raws[0]=edits(raws[0],{n.PG_SCRIPT.lstrip('/'):('symlink','/opt/alias/../getkey.sh')},[
          ('opt','directory',None),('opt/alias','symlink','/unreviewed/bin'),
          ('opt/getkey.sh','file',SCRIPT),('unreviewed','directory',None),
          ('unreviewed/bin','directory',None),('unreviewed/getkey.sh','file',b'unreviewed script')])
        with self.assertRaises(p.ProtocolError):self.validate(raws)
    def test_ancestor_symlink_parent_component_rejected_before_suffix_normalization(self):
        raws=sources();raws[0]=edits(raws[0],{'usr/lib/postgresql':('symlink','/opt/alias/../postgresql')},[
          ('opt','directory',None),('opt/alias','symlink','/unreviewed/bin'),
          ('opt/postgresql','directory',None),('opt/postgresql/bin','directory',None),
          ('opt/postgresql/bin/pgsodium_getkey.sh','file',SCRIPT)])
        with self.assertRaises(p.ProtocolError):self.validate(raws)
    def test_tablespace_parent_component_cannot_relabel_volatile_target_persistent(self):
        raws=sources();raws[0]=edits(raws[0],{},[('hop','symlink','/dev/shm/nested'),('saved','directory',None)])
        raws[1]=edits(raws[1],{},[('data/pg_tblspc/123','symlink','/hop/../saved')])
        with self.assertRaises(p.ProtocolError):self.validate(raws)
    def test_unambiguous_selected_script_symlink_remains_valid(self):
        raws=sources();raws[0]=edits(raws[0],{n.PG_SCRIPT.lstrip('/'):('symlink','/opt/getkey.sh')},[
          ('opt','directory',None),('opt/getkey.sh','file',SCRIPT)])
        self.assertIs(self.validate(raws)['restore_tested'],False)


class ConfigReader(unittest.TestCase):
    def test_complete_selected_reader_uses_effective_overlay_and_budget(self):
        with tempfile.TemporaryDirectory() as name:
            raws=sources();large=b'#'+b'x'*(2*1024**2)
            raws[1]=edits(raws[1],{},[('data/settings.conf','file',large)])
            space=n.Namespace(packages(Path(name),raws))
            row,raw=space.read_config(n.PGDATA+'/settings.conf',remaining=len(large))
            self.assertEqual(raw,large);self.assertEqual(row['sha256'],p.digest(raw))
            with self.assertRaises(p.ProtocolError):space.read_config(n.PGDATA+'/settings.conf',remaining=40)
            self.assertFalse(space.config_exists(n.PGDATA+'/absent.conf'))
            with self.assertRaises(p.ProtocolError):space.config_exists('/uncovered/absent.conf')


class V2CoverageParity(unittest.TestCase):
    def test_actual_physical_predicates_and_canonical_legacy_result_are_shared(self):
        cfg=load('witness_disposal_config.test.py');metadata=load('witness_disposal_metadata.test.py')
        with tempfile.TemporaryDirectory() as name:
            space=cfg.inputs(Path(name),root=[('etc/postgresql/pg_hba.conf','file',b'local all all trust\n')])
            reference={'path':'/synthetic/final-history.stdout','sha256':'a'*64}
            legacy=policy();legacy['vault']['catalog']=reference
            legacy['vault']['config_files'][0]['sha256']=p.digest(cfg.CONFIG)
            old=n.coverage(space.packages,system_identifier='123',profile_value=legacy,changes=[])
            current=n.coverage_v2(space.packages,system_identifier='123',final_metadata=metadata.value(),
              metadata_ref=reference,expected_argv=cfg.ARGV,changes=[])
            self.assertEqual(p.canonical(old),p.canonical({key:value for key,value in current.items()
              if key not in ('config_manifest','policy_sha256')}))
            broken=metadata.value();broken['vault']['runtime']['pending_restart']=True
            with self.assertRaises(p.ProtocolError):n.coverage_v2(space.packages,system_identifier='123',
              final_metadata=broken,metadata_ref=reference,expected_argv=cfg.ARGV,changes=[])
    def test_source_native_null_cmd_is_exact_and_never_inherits_image_cmd(self):
        value=MountedProfile().value();expected=deepcopy(policy()['process'])
        expected['Cmd']=None;value['Config']['Cmd']=None
        n.inspect_v2(value,resources=RESOURCES,expected_process=expected)
        for cmd in ([],['postgres','-D','/etc/postgresql'],['foreign']):
            changed=deepcopy(value);changed['Config']['Cmd']=cmd
            with self.assertRaises(p.ProtocolError):n.inspect_v2(changed,resources=RESOURCES,expected_process=expected)
        for entry in (None,[],['foreign']):
            changed=deepcopy(value);changed['Config']['Entrypoint']=entry
            with self.assertRaises(p.ProtocolError):n.inspect_v2(changed,resources=RESOURCES,expected_process=expected)
        for missing in ('Cmd','Entrypoint'):
            changed=deepcopy(value);del changed['Config'][missing]
            with self.assertRaises(p.ProtocolError):n.inspect_v2(changed,resources=RESOURCES,expected_process=expected)
        unsupported=deepcopy(expected);unsupported['Entrypoint']=None
        with self.assertRaises(p.ProtocolError):n.inspect_v2(value,resources=RESOURCES,expected_process=unsupported)
    def test_old_and_v2_inspect_share_foreign_mount_and_exact_process_guards(self):
        value=MountedProfile().value();r=RESOURCES;expected=policy()
        self.assertEqual(n.inspect(value,resources=r,expected=expected),
          n.inspect_v2(value,resources=r,expected_process=expected['process']))
        for change in ('mount','process'):
            bad=deepcopy(value)
            if change=='mount':bad['Mounts'].append({'Type':'bind','Source':'/foreign'})
            else:bad['Config']['Cmd']=['foreign']
            for check in (lambda:n.inspect(bad,resources=r,expected=expected),
              lambda:n.inspect_v2(bad,resources=r,expected_process=expected['process'])):
                with self.assertRaises(p.ProtocolError):check()


class V2PhysicalSubtree(unittest.TestCase):
    def inputs(self,folder,extra):
        cfg=load('witness_disposal_config.test.py');raws=sources()
        raws[0]=edits(raws[0],{cfg.MAIN.lstrip('/'):('file',cfg.CONFIG)},
          [('etc/postgresql/pg_hba.conf','file',b'local all all trust\n'),('savedbase','directory',None),*extra])
        raws[1]=edits(raws[1],{'data/base':('symlink','/savedbase')},
          [('data/postmaster.opts','file',cfg.c.opts_bytes(cfg.ARGV))])
        return n.Namespace(packages(folder,raws)),cfg
    def coverage(self,space,cfg):
        return n.coverage_v2(space.packages,system_identifier='123',final_metadata=cfg.metadata.value(),
          metadata_ref={'path':'/synthetic/final-history.stdout','sha256':'a'*64},expected_argv=cfg.ARGV,changes=[])
    def test_nested_external_directories_aliases_and_hardlink_bytes_are_fully_retained(self):
        extra=[('savedbase/5','symlink','/alias/db'),('alias','symlink','/tables'),
          ('tables','directory',None),('tables/db','directory',None),('tables/db/relation','file',b'actual relation bytes'),
          ('tables/db/more','symlink','/more'),('more','directory',None),('more/same','hardlink','tables/db/relation')]
        with tempfile.TemporaryDirectory() as name:
            space,cfg=self.inputs(Path(name),extra);self.coverage(space,cfg)
            result=space.physical_subtree();self.assertGreaterEqual(result['files'],5)
            self.assertLessEqual(result['work'],n.PHYSICAL_WORK)
    def test_exact_transitive_virtual_target_refuses_even_if_rootfs_claims_bytes(self):
        extra=[('savedbase/5','symlink','/dev/shm/db5'),('dev','directory',None),
          ('dev/shm','directory',None),('dev/shm/db5','file',b'not persistent data')]
        with tempfile.TemporaryDirectory() as name:
            space,cfg=self.inputs(Path(name),extra)
            # Historical v1 predicate is preserved; it is not a v2 promotion.
            old=policy();old['vault']['config_files'][0]['sha256']=p.digest(cfg.CONFIG)
            n.coverage(space.packages,system_identifier='123',profile_value=old,changes=[])
            with self.assertRaisesRegex(p.ProtocolError,'UNSUPPORTED'):self.coverage(space,cfg)
    def test_ancestor_alias_virtual_missing_and_directory_cycle_refuse(self):
        cases=([('savedbase/5','symlink','/alias/db5'),('alias','symlink','/dev/shm')],
          [('savedbase/5','symlink','/missing/db5')],
          [('savedbase/5','symlink','/other'),('other','directory',None),('other/back','symlink','/savedbase')],
          [('savedbase/5','symlink','/one'),('one','symlink','/two'),('two','symlink','/one')])
        for extra in cases:
            with self.subTest(extra=extra),tempfile.TemporaryDirectory() as name:
                space,cfg=self.inputs(Path(name),extra)
                with self.assertRaises(p.ProtocolError):self.coverage(space,cfg)
    def test_source_depth_and_work_limits_refuse_without_skipping_subtrees(self):
        extra=[];path='savedbase'
        for index in range(n.PHYSICAL_DEPTH+1):
            path+='/d';extra.append((path,'directory',None))
        with tempfile.TemporaryDirectory() as name:
            space,cfg=self.inputs(Path(name),extra)
            with self.assertRaisesRegex(p.ProtocolError,'LIMIT'):self.coverage(space,cfg)
        with tempfile.TemporaryDirectory() as name:
            space,_=self.inputs(Path(name),[])
            from unittest.mock import patch
            with patch.object(n,'PHYSICAL_WORK',4):
                with self.assertRaisesRegex(p.ProtocolError,'LIMIT'):space.physical_subtree()
    def test_captured_external_file_loss_after_inventory_is_not_empty_byte_success(self):
        with tempfile.TemporaryDirectory() as name:
            space,_=self.inputs(Path(name),[('savedbase/5','file',b'real bytes')])
            self.assertGreater(space.physical_subtree()['files'],0)
            Path(space.packages[0][0]['path']).write_bytes(b'')
            with self.assertRaises(p.ProtocolError):space.physical_subtree()


if __name__=='__main__':unittest.main()
