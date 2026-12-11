"""Concrete synthetic owner fixture data; never a live owner/OFD capability.

Only source-fixed production builders/validators may authenticate these modeled
records. A constructed shape does not prove Popen, inheritance or execution.
"""
from copy import deepcopy
import witness_docker_native as native
import witness_egress as egress
import witness_engine as engine
import witness_launch as launch
import witness_parent_store as store
import witness_profile as profile
import witness_protocol as p
import witness_ready_test_data as ready
import witness_test_fixtures as public

BROKER={'protocol':'anonymous-pipes-v1','request_fd':10,'response_fd':11,
    'request_dev':'0'*16,'request_ino':'1'*16,'response_dev':'0'*16,'response_ino':'2'*16}


def bind_prepared(model,parent,*,legacy_bytes):
    """Test artifacts from ONE real prepared cap; never mint or advance a cap."""
    import witness_parent_authority as authority
    import witness_owner_runtime as runtime
    import witness_legacy as legacy
    authority.validate_parent(parent,stage='prepared');parent.guard()
    owner=runtime.validate(parent._owner_runtime)
    p.require(owner._parent is parent and owner._leases is parent._leases
        and owner._marker is parent._marker,'BINDING')
    reader=parent.source_reader;inventory=engine.validate_reader(reader,expected_source=parent.expected_source)
    before=parent.before
    store.validate_before(before,root=parent.root,expected_source=parent.expected_source,
        expected_epoch=parent.epoch,identities=parent.expected_installed['identities'])
    p.require(reader.parent_before==before and reader.parent_before_ref==parent.before_ref
        and reader.owner_evidence==owner.evidence,'BINDING')
    p.require(type(legacy_bytes) is dict and set(legacy_bytes)==set(legacy.KEYS),'SOURCE')
    model.root=parent.root;model.epoch=parent.epoch;model.binding=deepcopy(parent.binding)
    model.before=before;model.before_ref=parent.before_ref;model.expected=deepcopy(parent.expected_installed)
    model.protected=deepcopy(model.expected['protected']);model.source=reader
    model.owner_evidence=reader.owner_evidence;model.hashes=inventory['execution_files']
    model.files={name:reader(name,deadline=parent.deadline) for name in inventory['execution_files']}
    model.legacy=deepcopy(parent.expected_legacy);model._prepared_at=p._time(before['preparation_completed_at'])
    model._prepared_deadline=parent.deadline
    for key,raw in legacy_bytes.items():
        wanted=model.legacy[key] if '.' not in key else model.legacy[key.split('.')[0]][key.split('.')[1]]
        p.require(type(raw) is bytes and p.digest(raw)==wanted['sha256'],'HASH');model.raw[wanted['path']]=raw
    for name in ('before','inventory','owner-launch','owner-bootstrap','owner-handoff','owner-preflight'):
        value,ref=store.read_stage(model.root,name,deadline=parent.deadline)
        p.require(model.private_obj(name,value)==ref,'HASH')
    if parent.epoch=='ready':
        value,ref=store.read_stage(model.root,'prior-origin',expected_ref=before['prior_origin'],deadline=parent.deadline)
        p.require(model.private_obj('prior-origin',value)==ref,'HASH')
    model.launch=controller_launch(model.root,epoch=model.epoch,binding=model.binding,at=model.at)
    parent.guard();p.read_budget(parent.deadline)


def controller_launch(root,*,epoch,binding,at):
    """Synthetic controller record only; not a process/Owner admission."""
    return dict(version=2,epoch=epoch,binding=binding,broker=deepcopy(BROKER),pass_fds=[10,11],
        argv=launch.canonical_argv_v2(root,expected_epoch=epoch,broker=BROKER),env=launch.clean_env(),
        cwd=str(profile.ROOT),python=dict(path=launch.PYTHON,sha256=launch.PYTHON_SHA256),
        policy=launch.ref(root,'native-network.sb',p.digest(egress.policy(root))),source_files={},
        started_at=at(0),deadline_at=at(2400),pid=98765,pgid=98765,
        program=launch.ref(root,'present-program.json',launch.present.PROGRAM_SHA256),program_selected_at=at(0),
        parent_before=dict(path=str(store.paths(root)[1]['before']),sha256='0'*64),
        execution_inventory=dict(path=str(store.paths(root)[1]['inventory']),sha256='0'*64),
        native_policy=native.policy_v2(expected_epoch=epoch,creation_label='8'*64))


def preservation_stdout(model):
    """Modeled fixed SQL observation, checked by the actual epoch parser."""
    import witness_epoch as epoch
    spec=model.expected['preservation']
    if model.epoch=='prefixture':
        value=dict(auth_sha256=spec['original']['expected']['auth_sha256'],history_sha256='f'*64)
    else:
        value=ready.snapshot();value.update(spec['expected'])
    raw=p.canonical(value)
    epoch.preservation_result_for_source(raw,spec=spec,expected_epoch=model.epoch,source_reader=model.source)
    return raw


def admitted_runtime_model(*,epoch='prefixture'):
    """Real owned-FD admit/adopt context; O close/OS identity are modeled.

    No Parent, publication, actual inheritance/wait or Native proof is implied.
    The yielded runtime exists only through actual Source admission/adoption.
    """
    from contextlib import contextmanager,ExitStack
    from datetime import datetime,timedelta,timezone
    import fcntl
    import importlib.util
    import os
    import tempfile
    import threading
    import time
    from pathlib import Path
    from types import SimpleNamespace
    from unittest.mock import patch
    import witness_owner_admission as channel
    import witness_owner_runtime as runtime
    import witness_parent_prepare as prepare
    import witness_parent_owner_records as records
    import verify_contract
    p.enum(epoch,('prefixture','ready'))
    files={name:prepare.public_source(name) for name in prepare.execution_paths()}
    def fixture(name):
        path=Path(__file__).with_name(name)
        spec=importlib.util.spec_from_file_location('admitted_model_'+name.replace('.','_'),path)
        value=importlib.util.module_from_spec(spec);spec.loader.exec_module(value);return value
    sample=fixture('witness_parent_owner_records.test.py').fixture()
    preflight=fixture('witness_parent_preflight.test.py')
    @contextmanager
    def owned():
        with ExitStack() as stack:
            base=Path(stack.enter_context(tempfile.TemporaryDirectory(dir='/private/tmp'))).resolve()
            (base/'.tmp').mkdir(mode=0o700);root=base/'.tmp/w-0123456789abcdef'
            # Snapshot only this fresh finite copied Source tree, never scan
            # the active checkout or copy private/historical runtime inputs.
            for name in files:engine.public_path(name)
            for name,raw in files.items():
                target=base/name;target.parent.mkdir(mode=0o700,parents=True,exist_ok=True)
                with open(target,'xb',opener=lambda name,flags:os.open(name,flags,0o600)) as stream:stream.write(raw)
            stack.enter_context(patch.object(verify_contract,'ROOT',base))
            source=verify_contract.snapshot('a'*40,tracked=sorted(files),dirty=False)
            p.validate_record('Source',source)
            stack.enter_context(patch.object(runtime.f,'ROOT',base))
            stack.enter_context(patch.object(runtime.quarantine,'ROOT',base))
            fdlist=[]
            for name in (*('next-ten-20261014-'+role+'.lock' for role in records.ROLES),'next-ten-witness-publication.lock'):
                fd=os.open(base/'.tmp'/name,os.O_RDWR|os.O_CREAT|os.O_EXCL,0o600)
                fdlist.append(fd);fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
            request,request_write=os.pipe();response_read,response=os.pipe()
            channel._register_endpoint(request_write,access='write');channel._register_endpoint(response_read,access='read')
            def close_once(fd):
                held=channel._ENDPOINTS.get(fd)
                if held is not None:
                    if not held['closed']:channel.close_endpoint(fd)
                else:
                    try:os.close(fd)
                    except OSError:pass
            for fd in (request,request_write,response_read,response,*fdlist):stack.callback(close_once,fd)
            marker=runtime.quarantine.begin(base,attempt_root=root);stack.callback(marker.close_unknown)
            fds=dict(leases=[dict(role=role,descriptor=channel._descriptor(fd,access='readwrite',regular=True))
                for role,fd in zip(records.ROLES,fdlist)],visibility=channel._descriptor(fdlist[3],access='readwrite',regular=True),
                request=channel._descriptor(request,access='read',regular=False),response=channel._descriptor(response,access='write',regular=False))
            launched=deepcopy(sample['launch']);start_ns=time.monotonic_ns()-1_000_000_000
            started=datetime.now(timezone.utc)-timedelta(seconds=1);info=os.fstat(marker.directory)
            launched.update(epoch=epoch,source=source,root=str(root),cwd=str(base),argv=records.argv(root,epoch=epoch,fds=fds),
                fds=fds,pass_fds=records.descriptors(fds,uid=os.geteuid()),pid=os.getpid(),pgid=os.getpid(),
                started_at=started.isoformat(),spawned_at=(started+timedelta(seconds=.25)).isoformat(),
                deadline_at=(started+timedelta(seconds=2400)).isoformat(),
                clock=dict(started_ns=start_ns,spawned_ns=start_ns+250_000_000,deadline_ns=start_ns+records.TOTAL_NS),
                source_files={name:p.digest(raw) for name,raw in files.items()},policy_sha256=runtime.policy_gate(),
                marker=dict(dev=marker.inode[0],ino=marker.inode[1],directory_dev=info.st_dev,
                    directory_ino=info.st_ino,sha256=p.digest(marker.raw)))
            storage=preflight.model(root,public.BINDING)[0]['storage']
            disk=dict(version=2,kind='next-ten-witness-owner-preflight-v2',epoch=epoch,root=str(root),nonce=launched['nonce'],
                policy_sha256=launched['policy_sha256'],observed_at=(started+timedelta(seconds=.1)).isoformat(),
                elapsed_ns=100_000_000,storage=storage)
            folder=store.directory(root,create=True)
            def put(stage,value):return store._write(store.paths(root)[1][stage],p.canonical(value),base=folder)
            launched['preflight']=put('owner-preflight',disk);launch_ref=put('owner-launch',launched)
            errors=[]
            def parent_channel():
                try:
                    channel._send(request_write,dict(version=2,kind='next-ten-owner-bootstrap-request-v2',epoch=epoch,
                        nonce=launched['nonce'],launch=launch_ref),deadline=launched['clock']['deadline_ns']/1e9)
                    ack=channel._receive(response_read,deadline=launched['clock']['deadline_ns']/1e9)
                    ack_ref=put('owner-bootstrap',ack);now=time.monotonic_ns()-start_ns
                    handoff=dict(version=2,kind='next-ten-witness-owner-handoff-v2',epoch=epoch,root=str(root),
                        nonce=launched['nonce'],launch=launch_ref,fds=fds,ack=ack_ref,
                        parent_lease_closes=[dict(role=row['role'],fd=row['descriptor']['fd'],closed=True,unknown=False)
                            for row in fds['leases']],ack_elapsed_ns=now,go_elapsed_ns=now+1)
                    records.validate_handoff(handoff,root=root,launch_value=launched,launch_ref=launch_ref,
                        bootstrap_value=ack,expected_epoch=epoch)
                    ref=put('owner-handoff',handoff)
                    channel._send(request_write,dict(version=2,kind='next-ten-owner-preparation-go-v2',epoch=epoch,
                        nonce=launched['nonce'],handoff=ref),deadline=launched['clock']['deadline_ns']/1e9)
                except BaseException as error:
                    errors.append(error);close_once(request_write)
            def retained_source(name,*,deadline=None):store.budget(deadline);return files[name]
            stack.enter_context(patch.object(prepare,'public_source',side_effect=retained_source))
            stack.enter_context(patch.object(channel.os,'environ',channel.launch.clean_env()))
            stack.enter_context(patch.object(channel.sys,'orig_argv',launched['argv']))
            stack.enter_context(patch.object(channel.os,'getpgrp',return_value=os.getpid()))
            thread=threading.Thread(target=parent_channel);thread.start()
            try:admitted=channel.admit(root,expected_epoch=epoch,fds=fds)
            except BaseException:
                close_once(response);close_once(request_write);raise
            finally:thread.join(timeout=10)
            p.require(not thread.is_alive() and not errors,'IO')
            borrowed=runtime.adopt(admitted)
            try:yield SimpleNamespace(base=base,root=root,files=files,source=source,runtime=borrowed,
                admitted=admitted,marker=marker,fdlist=fdlist,request_write=request_write,response_read=response_read)
            finally:
                try:
                    if not borrowed._marker.closed:
                        if borrowed._phase=='BORROWED':borrowed._marker.close_unknown()
                        else:os.close(borrowed._marker.directory) # model's owned FD; no authority repair
                finally:
                    for handle in borrowed._leases._handles:
                        if not handle.closed:handle.detach()
                    borrowed._leases._stack.pop_all()
                    runtime._RUNTIMES.pop(id(borrowed),None);runtime._ADOPTED.pop(id(admitted),None)
    return owned()


def historical_terminal(model,record_ref):
    """Cold synthetic Source attestations ONLY; never an Owner/ACK/S live cap.

    Caller separately produces/replays conformance. This data does not prove
    actual archive bytes, waits, durability or deletion and cannot publish P.
    """
    import importlib.util
    from pathlib import Path
    import witness_owner_commit_records as terminal
    import witness_disposal_staged_contract as staged
    import witness_disposal_policy as policy
    path=Path(__file__).with_name('witness_owner_terminal_test_data.py')
    spec=importlib.util.spec_from_file_location('historical_terminal_shapes',path)
    sample=importlib.util.module_from_spec(spec);spec.loader.exec_module(sample)
    f=sample.fixture(model.epoch);published=model.private['published'][0]
    p.require(published['conformance']==record_ref,'BINDING')
    f.update(root=model.root,before=deepcopy(model.before),before_ref=deepcopy(model.before_ref),
        launch_value=deepcopy(model.owner_evidence['launch']),launch_ref=deepcopy(model.owner_evidence['launch_ref']),
        published=deepcopy(published),published_ref=deepcopy(model.private['published'][1]),
        checkpoint=deepcopy(model.private['checkpoint'][0]),checkpoint_ref=deepcopy(model.private['checkpoint'][1]),
        expected_policy_sha256=policy.POLICY_SHA256)
    folder=terminal.owner.preflight.BACKUP_ROOT/model.binding['attempt_id']
    destination=profile.ROOT/'.tmp/next-ten-witness-archives'/model.binding['attempt_id']
    def body(name,value):
        raw=p.canonical(value);ref=dict(path=str(folder/name),sha256=p.digest(raw));model.raw[ref['path']]=raw;return ref
    work=dict(version=1,kind='next-ten-staged-work-inventory',binding=model.binding,epoch=model.epoch,
        policy_sha256=policy.POLICY_SHA256,workdir=str(profile.WORKDIR),destination=str(destination),inventory=[])
    work_ref=body('work-inventory.json',work)
    manifest=dict(version=3,kind='stopped-witness-full-byte-backup',work_inventory=work_ref,
        captures=[dict(archive=str(folder/name),sha256=p.digest(('historical:'+name).encode()),bytes=1,complete=True)
            for name in staged.CAPTURE_NAMES],inventories=[{} for _ in range(5)],coverage={},rootfs_changes=[],
        log_integrity={},limits={},restore_tested=False,host_backup_custody='existing-authorized-host-custody',
        exclusion_claim=False,external_daemon_exclusion_atomic=False)
    manifest_ref=body('backup-manifest.json',manifest)
    complete=dict(version=3,kind='next-ten-staged-disposal',status='COMPLETE',started_at=model.at(512),
        completed_at=model.at(515),source=model.binding['source'],binding=model.binding,
        parent_publication=f['published_ref'],checkpoint=f['checkpoint_ref'],resources=model.resources,
        policy_sha256=policy.POLICY_SHA256,restore_tested=False,work_inventory=work_ref,
        actions=[{}, {}, {}],backup_manifest=manifest_ref,workdir_archive=str(destination))
    f['expected_completion']=body('complete.json',complete);f['expected_backup_manifest']=manifest_ref
    common=dict(root=str(model.root),epoch=model.epoch,binding=model.binding,owner_nonce=model.before['owner_nonce'],
        owner_launch=f['launch_ref'],owner_handoff=model.before['owner_handoff'],before=f['before_ref'],
        published=f['published_ref'],policy_sha256=policy.POLICY_SHA256)
    for name in ('anchor','disposal_commit','owner_exit','observation','clearance'):f[name].update(deepcopy(common))
    for key,stage in (('anchor','publication-anchor'),('disposal_commit','disposal-commit'),('owner_exit','owner-exit'),
                      ('observation','commit-observation'),('clearance','clearance')):
        f.setdefault(key+'_ref',{})['path']=str(terminal.owner.stage_path(model.root,stage))
    clock=f['launch_value']['clock'];base=clock['started_ns'];second=terminal.SECOND
    f['anchor'].update(conformance=record_ref,event_ns=base+511*second,deadline_ns=base+1411*second,
        event_utc_derived=model.at(511))
    protected=p.digest(p.canonical(model.protected))
    f['disposal_commit'].update(conformance=record_ref,checkpoint=f['checkpoint_ref'],controller_wait=published['controller_wait'],
        resources=model.resources,completion=f['expected_completion'],backup_manifest=manifest_ref,
        protected_sha256=protected,attested_ns=base+516*second)
    f['owner_exit'].update(controller_wait=published['controller_wait'],pid=f['launch_value']['pid'],
        pgid=f['launch_value']['pgid'],wait_started_ns=base+511*second,wait_completed_ns=base+517*second)
    f['observation'].update(completion=f['expected_completion'],backup_manifest=manifest_ref,checkpoint=f['checkpoint_ref'],
        resources=model.resources,protected_sha256=protected,observed_ns=base+518*second)
    f['expected_fresh_hashes']['protected_sha256']=protected
    f['clearance'].update(semantic_cutoff_ns=base+519*second,semantic_deadline_ns=base+1411*second)
    sample.rebind(f)
    notice=dict(version=2,kind='next-ten-owner-publication-notice-v2',root=str(model.root),epoch=model.epoch,
        nonce=model.before['owner_nonce'],before=f['before_ref'],published=f['published_ref'],publication_anchor=f['anchor_ref'])
    ack={key:('next-ten-owner-publication-accepted-v2' if key=='kind' else notice[key])
        for key in ('version','kind','root','epoch','nonce','publication_anchor')}
    for name in ('disposal_commit','owner_exit'):
        f[name].update(notice_sha256=p.digest(p.canonical(notice)),ack_sha256=p.digest(p.canonical(ack)))
    sample.rebind(f)
    f['clearance_ref']['sha256']=p.digest(p.canonical(f['clearance']))
    for name in ('anchor','disposal_commit','owner_exit','commit_observation','clearance'):sample.validate(f,name)
    for name,stage in (('anchor','publication-anchor'),('disposal_commit','disposal-commit'),('owner_exit','owner-exit'),
                       ('observation','commit-observation'),('clearance','clearance')):
        p.require(model.private_obj(stage,f[name])==f[name+'_ref'],'HASH')
    return f


def baseline(root,*,epoch,at):
    """Build public raw inputs before a full owner-bound reader can exist."""
    p.require(epoch=='prefixture','UNSUPPORTED')
    example=ready.example();identities=example['guard']['identities'];protected=example['guard']['protected']
    spec=dict(version=2,epoch=epoch,original=example['expected']['original'])
    binding=deepcopy(public.BINDING);binding.update(source=deepcopy(ready.SOURCE),challenge='7'*32,
        installed_identity_sha256=p.digest(p.canonical(identities)),
        protected_inventory_sha256=p.digest(p.canonical(protected)))
    names=store.paths(root)[1];observed=dict(identities=identities,protected=protected,preservation={
        'journal_sha256':spec['original']['journal_sha256'],'identities_sha256':spec['original']['identities_sha256'],
        'protected_sha256':p.digest(p.canonical(protected))})
    before=dict(prior_origin=None,version=2,epoch=epoch,kind='next-ten-witness-parent-before',root=str(root),
        binding=binding,expected_source=deepcopy(ready.SOURCE),expected_installed=dict(epoch=epoch,
            identities=identities,protected=protected,preservation=spec,observation=observed),
        expected_legacy={},source_refs={},execution_inventory=dict(path=str(names['inventory']),sha256='0'*64),
        engine_id=engine.ENGINE_ID,creation_label='8'*64,
        disposal_policy_sha256=__import__('witness_disposal_policy').POLICY_SHA256,
        preflight=dict(path=str(names['preflight']),sha256='0'*64),prepared_at=at(0),deadline_at=at(2400))
    value=dict(version=2,epoch=epoch,binding=binding,broker=deepcopy(BROKER),pass_fds=[10,11],
        argv=launch.canonical_argv_v2(root,expected_epoch=epoch,broker=BROKER),env=launch.clean_env(),
        cwd=str(profile.ROOT),python=dict(path=launch.PYTHON,sha256=launch.PYTHON_SHA256),
        policy=launch.ref(root,'native-network.sb',p.digest(egress.policy(root))),source_files={},
        started_at=at(0),deadline_at=at(2400),pid=98765,pgid=98765,
        program=launch.ref(root,'present-program.json',launch.present.PROGRAM_SHA256),program_selected_at=at(0),
        parent_before=dict(path=str(names['before']),sha256='0'*64),execution_inventory=before['execution_inventory'],
        native_policy=native.policy_v2(expected_epoch=epoch,creation_label=before['creation_label']))
    return value,before


def attach(model,before,inventory):
    """Validate retained cold records; no live Popen/FD/OFD authority is minted."""
    import os
    import importlib.util
    import witness_parent_owner_records as owner
    path=profile.ROOT/'scripts/local/next-ten/witness_parent_preflight.test.py'
    spec=importlib.util.spec_from_file_location('owner_public_preflight',path)
    module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
    observed,raw,_=module.model(model.root,model.binding);observed['observed_at']=model.at(1)
    for stage,key in (('preflight-version','version_raw'),('preflight-info','info_raw')):
        import json
        model.private_obj(stage,json.loads(raw[observed['daemon'][key]['path']]))
    before['preflight']=model.private_obj('preflight',observed)
    uid=os.getuid();nonce=p.digest(p.canonical(dict(root=str(model.root),source=before['expected_source'])))
    def descriptor(fd,access,kind='regular'):
        return dict(fd=fd,dev=('0'*16 if kind=='pipe' else '0'*15+'1'),ino=f'{100+fd:016x}',mode=(0o660 if kind=='pipe' else 0o600),uid=uid,access=access,kind=kind)
    fds=dict(leases=[dict(role=role,descriptor=descriptor(i,'readwrite')) for i,role in enumerate(owner.ROLES,10)],
        visibility=descriptor(13,'readwrite'),request=descriptor(14,'read','pipe'),response=descriptor(15,'write','pipe'))
    disk=dict(version=2,kind='next-ten-witness-owner-preflight-v2',epoch=model.epoch,root=str(model.root),
        nonce=nonce,policy_sha256=observed['policy_sha256'],observed_at=model.at(.1),elapsed_ns=100000000,
        storage=deepcopy(observed['storage']))
    disk_ref=model.private_obj('owner-preflight',disk)
    launched=dict(version=2,kind='next-ten-witness-owner-launch-v2',epoch=model.epoch,root=str(model.root),
        source=before['expected_source'],nonce=nonce,argv=owner.argv(model.root,epoch=model.epoch,fds=fds),
        env=launch.clean_env(),cwd=str(profile.ROOT),python=dict(path=launch.PYTHON,sha256=launch.PYTHON_SHA256),
        pid=70000,pgid=70000,pass_fds=list(range(10,16)),fds=fds,started_at=model.at(0),
        spawned_at=model.at(.25),deadline_at=model.at(2400),clock=dict(started_ns=100000000000,
            spawned_ns=100250000000,deadline_ns=2500000000000),source_files=inventory['execution_files'],preflight=disk_ref,policy_sha256=before['disposal_policy_sha256'],
        marker=dict(dev=1,ino=2,directory_dev=1,directory_ino=3,sha256=p.digest(p.canonical(dict(synthetic_owner_marker=model.epoch)))))
    launch_ref=model.private_obj('owner-launch',launched)
    bootstrap=dict(version=2,kind='next-ten-witness-owner-bootstrap-v2',epoch=model.epoch,root=str(model.root),
        nonce=nonce,pid=launched['pid'],pgid=launched['pgid'],fds=deepcopy(fds))
    bootstrap_ref=model.private_obj('owner-bootstrap',bootstrap)
    handoff=dict(version=2,kind='next-ten-witness-owner-handoff-v2',epoch=model.epoch,root=str(model.root),nonce=nonce,
        launch=launch_ref,fds=deepcopy(fds),ack=bootstrap_ref,parent_lease_closes=[dict(role=row['role'],
            fd=row['descriptor']['fd'],closed=True,unknown=False) for row in fds['leases']],
        ack_elapsed_ns=500000000,go_elapsed_ns=750000000)
    handoff_ref=model.private_obj('owner-handoff',handoff)
    before.update(owner_launch=launch_ref,owner_handoff=handoff_ref,owner_nonce=nonce,
        prepared_at=launched['started_at'],deadline_at=launched['deadline_at'],preparation_completed_at=model.at(1))
    owner.validate_before_launch_handoff(before,root=model.root,expected_source=before['expected_source'],
        expected_epoch=model.epoch,launch_value=launched,launch_ref=launch_ref,bootstrap_value=bootstrap,
        handoff_value=handoff,handoff_ref=handoff_ref,preflight_value=disk,
        expected_files=inventory['execution_files'],expected_uid=uid)
    return dict(launch=launched,launch_ref=launch_ref,bootstrap=bootstrap,handoff=handoff,
        handoff_ref=handoff_ref,preflight=disk,uid=uid)
