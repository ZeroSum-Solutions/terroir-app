"""Pure owner-record joins only; no Popen, Root custody, handoff or admission claim."""
from copy import deepcopy
from datetime import datetime,timedelta,timezone
import os
from pathlib import Path
import unittest
import witness_parent_owner_records as records
import witness_protocol as p
import witness_engine as engine
import witness_launch as launch
from witness_test_fixtures import BINDING


def fixture():
    root=records.f.ROOT/'.tmp/w-0123456789abcdef';uid=os.getuid()
    def descriptor(fd,ino,access,kind='regular'):
        return dict(fd=fd,dev=f'{(1 if kind=="regular" else 0):016x}',ino=f'{ino:016x}',
            mode=0o600 if kind=='regular' else 0o660,uid=uid,access=access,kind=kind)
    fds=dict(leases=[dict(role=role,descriptor=descriptor(i,100+i,'readwrite'))
        for i,role in enumerate(records.ROLES,10)],visibility=descriptor(13,113,'readwrite'),
        request=descriptor(14,114,'read','pipe'),response=descriptor(15,115,'write','pipe'))
    files={name:p.digest((records.f.ROOT/name).read_bytes()) for name in
        (*engine.ENGINE_FILES,'scripts/local/next-ten/witness_parent_owner_records.py')}
    source=deepcopy(BINDING['source']);start=datetime(2026,10,16,tzinfo=timezone.utc)
    ref=lambda stage,body:dict(path=str(records.stage_path(root,stage)),sha256=p.digest(p.canonical(body)))
    import witness_parent_preflight as preflight
    disk=dict(version=2,kind='next-ten-witness-owner-preflight-v2',epoch='prefixture',root=str(root),
        nonce='c'*64,policy_sha256=preflight.policy.POLICY_SHA256,
        observed_at=(start+timedelta(seconds=1)).isoformat(),elapsed_ns=1000000000,
        storage=dict(roots=[dict(selector=selector,requested_root=str(path),ancestor=str(path.parent),dev=1,ino=i)
            for i,(selector,path) in enumerate((('SOURCE-attempt',root),('SOURCE-backup',preflight.BACKUP_ROOT)),1)],
            filesystems=[dict(dev=1,bavail=16*1024**3//4096,frsize=4096,free_bytes=16*1024**3)]))
    value=dict(version=2,kind='next-ten-witness-owner-launch-v2',epoch='prefixture',root=str(root),
        source=source,nonce='c'*64,argv=records.argv(root,epoch='prefixture',fds=fds),env=launch.clean_env(),
        cwd=str(records.f.ROOT),python=dict(path=launch.PYTHON,sha256=launch.PYTHON_SHA256),
        pid=70000,pgid=70000,pass_fds=list(range(10,16)),fds=fds,started_at=start.isoformat(),
        spawned_at=(start+timedelta(seconds=30)).isoformat(),deadline_at=(start+timedelta(seconds=2400)).isoformat(),
        clock=dict(started_ns=100000000000,spawned_ns=130000000000,deadline_ns=2500000000000),
        source_files=files,preflight=ref('owner-preflight',disk),policy_sha256=preflight.policy.POLICY_SHA256,
        marker=dict(dev=1,ino=2,directory_dev=1,directory_ino=3,sha256='9'*64))
    launch_ref=ref('owner-launch',value)
    ack=dict(version=2,kind='next-ten-witness-owner-bootstrap-v2',epoch='prefixture',root=str(root),
        nonce=value['nonce'],pid=value['pid'],pgid=value['pgid'],fds=deepcopy(fds))
    handoff=dict(version=2,kind='next-ten-witness-owner-handoff-v2',epoch='prefixture',root=str(root),
        nonce=value['nonce'],launch=launch_ref,fds=deepcopy(fds),ack=ref('owner-bootstrap',ack),
        parent_lease_closes=[dict(role=row['role'],fd=row['descriptor']['fd'],closed=True,unknown=False)
            for row in fds['leases']],ack_elapsed_ns=31000000000,go_elapsed_ns=32000000000)
    before=dict(epoch='prefixture',root=str(root),expected_source=source,owner_nonce=value['nonce'],disposal_policy_sha256=value['policy_sha256'],
        owner_launch=launch_ref,owner_handoff=ref('owner-handoff',handoff),creation_label='d'*64,
        prepared_at=value['started_at'],deadline_at=value['deadline_at'],
        preparation_completed_at=(start+timedelta(seconds=90)).isoformat())
    return dict(root=root,source=source,uid=uid,files=files,launch=value,ack=ack,handoff=handoff,before=before,preflight=disk)


def join(f):
    return records.validate_before_launch_handoff(f['before'],root=f['root'],expected_source=f['source'],
        expected_epoch='prefixture',launch_value=f['launch'],launch_ref=f['before']['owner_launch'],
        bootstrap_value=f['ack'],handoff_value=f['handoff'],handoff_ref=f['before']['owner_handoff'],
        preflight_value=f['preflight'],expected_files=f['files'],expected_uid=f['uid'])


def reader_fixture():
    f=fixture();files={name:(records.f.ROOT/name).read_bytes() for name in engine.required_paths()}
    hashes={name:p.digest(raw) for name,raw in files.items()}
    inventory=engine.build_inventory(f['source'],execution_files=hashes,
        git_blobs={name:engine.blob_oid(raw,object_format='sha1') for name,raw in files.items()},object_format='sha1')
    f['launch']['source_files']=hashes
    launch_ref=dict(path=str(records.stage_path(f['root'],'owner-launch')),sha256=p.digest(p.canonical(f['launch'])))
    f['handoff']['launch']=launch_ref;f['before']['owner_launch']=launch_ref
    f['before']['owner_handoff']['sha256']=p.digest(p.canonical(f['handoff']))
    f['before'].update(kind='next-ten-witness-parent-before',execution_inventory={
        'path':str(f['root']/'inventory.json'),'sha256':p.digest(p.canonical(inventory))})
    before_ref=dict(path=str(records.f.ROOT/'.tmp/next-ten-witness-authorities-v2'/(f['root'].name+'.before.json')),
        sha256=p.digest(p.canonical(f['before'])))
    evidence=dict(launch=f['launch'],launch_ref=launch_ref,bootstrap=f['ack'],handoff=f['handoff'],
        handoff_ref=f['before']['owner_handoff'],preflight=f['preflight'],uid=f['uid'])
    return f,inventory,files,before_ref,evidence


class OwnerRecords(unittest.TestCase):
    def test_marker_and_policy_are_required_source_bound_projections(self):
        f=fixture();join(f)
        for field in ('marker','policy_sha256'):
            bad=deepcopy(f);bad['launch'].pop(field)
            with self.subTest(field=field),self.assertRaises(p.ProtocolError):join(bad)
        for field,value in (('dev',True),('ino',0),('directory_dev',-1),('sha256','not-a-hash')):
            bad=deepcopy(f);bad['launch']['marker'][field]=value
            with self.subTest(field=field),self.assertRaises(p.ProtocolError):join(bad)
        bad=deepcopy(f);bad['launch']['policy_sha256']='a'*64
        with self.assertRaises(p.ProtocolError):join(bad)
        bad=deepcopy(f);bad['before']['disposal_policy_sha256']='a'*64
        with self.assertRaises(p.ProtocolError):join(bad)

    def test_owner_preflight_is_disk_only_source_policy_before_actual_spawn(self):
        f=fixture();join(f)
        for change in ('daemon','epoch','nonce','after','elapsed','policy','low','duplicate','foreign'):
            f=fixture();disk=f['preflight']
            if change=='daemon':disk['daemon']={}
            elif change=='epoch':disk['epoch']='ready'
            elif change=='nonce':disk['nonce']='f'*64
            elif change=='after':disk['observed_at']=f['before']['deadline_at']
            elif change=='elapsed':disk['elapsed_ns']=records.TOTAL_NS
            elif change=='policy':disk['policy_sha256']='f'*64
            elif change=='low':disk['storage']['filesystems'][0].update(free_bytes=4096,bavail=1)
            elif change=='duplicate':disk['storage']['filesystems']*=2
            else:disk['storage']['roots'][0]['requested_root']='/foreign'
            f['launch']['preflight']['sha256']=p.digest(p.canonical(disk))
            with self.subTest(change=change),self.assertRaises(p.ProtocolError):
                records.validate_owner_preflight(disk,root=f['root'],launch_value=f['launch'],expected_epoch='prefixture')
    def test_retained_reader_requires_and_rechecks_actual_owner_pair(self):
        f,inventory,files,before_ref,evidence=reader_fixture()
        kw=dict(files=files,parent_before=f['before'],parent_before_ref=before_ref)
        with self.assertRaises(p.ProtocolError):engine.SourceReaderV2(inventory,**kw)
        reader=engine.SourceReaderV2(inventory,owner_evidence=evidence,**kw)
        engine.validate_reader(reader,expected_source=f['source'])
        evidence['launch']['nonce']='e'*64 # constructor retained defensive bytes
        engine.validate_reader(reader,expected_source=f['source'])
        changed=p.canonical(evidence);object.__setattr__(reader,'_owner',changed)
        with self.assertRaises(p.ProtocolError):engine.validate_reader(reader,expected_source=f['source'])

    def test_resealed_owner_pair_cannot_change_retained_parent_timing(self):
        f,inventory,files,before_ref,evidence=reader_fixture()
        evidence['handoff']['ack_elapsed_ns']=1
        evidence['handoff_ref']['sha256']=p.digest(p.canonical(evidence['handoff']))
        f['before']['owner_handoff']=evidence['handoff_ref']
        before_ref['sha256']=p.digest(p.canonical(f['before']))
        with self.assertRaises(p.ProtocolError):engine.SourceReaderV2(inventory,files=files,
            parent_before=f['before'],parent_before_ref=before_ref,owner_evidence=evidence)

    def test_exact_record_pair_authenticates_no_future_completion_or_s(self):
        f=fixture();result=join(f)
        self.assertEqual(result['launch'],f['launch']);self.assertEqual(result['handoff'],f['handoff'])
        self.assertNotIn('clearance',result);self.assertNotIn('commit',result)
        result['launch']['source_files'].clear();self.assertTrue(f['launch']['source_files'])
    def test_original_total_is_not_child_now_plus2400(self):
        f=fixture();join(f)
        f['before']['prepared_at']=f['launch']['spawned_at']
        f['before']['deadline_at']=(p._time(f['launch']['spawned_at'])+timedelta(seconds=2400)).isoformat()
        with self.assertRaises(p.ProtocolError):join(f)
        f=fixture();f['before']['preparation_completed_at']=(p._time(f['launch']['started_at'])+timedelta(seconds=31)).isoformat()
        with self.assertRaises(p.ProtocolError):join(f)
    def test_controller_program_and_launch_follow_actual_prep_completion(self):
        f=fixture();start=p._time(f['before']['preparation_completed_at'])
        value=dict(program_selected_at=start.isoformat(),started_at=(start+timedelta(seconds=1)).isoformat(),
            deadline_at=f['before']['deadline_at'])
        launch.validate_timing_v2(value,before=f['before'])
        for field in ('program_selected_at','started_at'):
            wrong={**value,field:f['launch']['spawned_at']}
            with self.assertRaises(p.ProtocolError):launch.validate_timing_v2(wrong,before=f['before'])
        with self.assertRaises(p.ProtocolError):launch.validate_timing_v2(
            {**value,'deadline_at':(start+timedelta(seconds=2400)).isoformat()},before=f['before'])
        f=fixture();f['before']['preparation_completed_at']=f['before']['deadline_at']
        with self.assertRaises(p.ProtocolError):join(f)
    def test_unknown_duplicate_wrong_order_or_json_flags_cannot_be_handoff(self):
        for change in ('unknown','closed-bool','order','duplicate','ack','early','late'):
            f=fixture()
            if change=='unknown':f['handoff']['parent_lease_closes'][0]['unknown']=True
            elif change=='closed-bool':f['handoff']['parent_lease_closes'][0]['closed']=1
            elif change=='order':f['handoff']['parent_lease_closes'].reverse()
            elif change=='duplicate':f['handoff']['parent_lease_closes'][1]=f['handoff']['parent_lease_closes'][0]
            elif change=='ack':f['ack']['nonce']='e'*64
            elif change=='early':f['handoff']['ack_elapsed_ns']=0
            else:f['handoff']['go_elapsed_ns']=records.TOTAL_NS
            with self.subTest(change=change),self.assertRaises(p.ProtocolError):join(f)
    def test_arbitrary_argv_environment_or_python_never_matches_source(self):
        for change in ('argv','shell','env','python','epoch'):
            f=fixture()
            if change=='argv':f['launch']['argv']+=['--extra']
            elif change=='shell':f['launch']['argv']=['/bin/sh','-c','true']
            elif change=='env':f['launch']['env']['EVIL']='value'
            elif change=='python':f['launch']['python']['sha256']='0'*64
            else:f['launch']['epoch']='ready'
            with self.subTest(change=change),self.assertRaises(p.ProtocolError):join(f)
    def test_private_source_path_bool_clock_and_alias_descriptors_refuse(self):
        for change in ('private','clock','alias','kind','role','pgid','mode','uid'):
            f=fixture()
            if change=='private':f['launch']['source_files']['.tmp/status.json']='0'*64
            elif change=='clock':f['launch']['clock']['started_ns']=True
            elif change=='alias':f['launch']['fds']['response']['fd']=14
            elif change=='kind':f['launch']['fds']['visibility']['kind']='pipe'
            elif change=='role':f['launch']['fds']['leases'][0]['role']='foreign'
            elif change=='pgid':f['launch']['pgid']+=1
            elif change=='mode':f['launch']['fds']['visibility']['mode']=0o644
            else:f['launch']['fds']['visibility']['uid']+=1
            with self.subTest(change=change),self.assertRaises(p.ProtocolError):join(f)
    def test_foreign_stage_or_resealed_launch_cannot_replace_trusted_reference(self):
        for change in ('ref','nonce','hash','source'):
            f=fixture()
            if change=='ref':f['before']['owner_launch']['path']=str(f['root']/'owner-launch.json')
            elif change=='nonce':f['before']['owner_nonce']='e'*64
            elif change=='hash':f['before']['owner_handoff']['sha256']='0'*64
            else:f['source']={**f['source'],'revision':'f'*40}
            with self.subTest(change=change),self.assertRaises(p.ProtocolError):join(f)


if __name__=='__main__':unittest.main(verbosity=2)
