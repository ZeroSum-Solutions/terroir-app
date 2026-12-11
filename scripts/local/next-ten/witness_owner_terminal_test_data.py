"""Synthetic terminal bytes only, never a Root/live/custody/CompletedDisposal cap.

No filesystem or process operations. Before/launch inputs model independently
validated upstream records; these fixtures do not prove that upstream IO ran.
"""
from copy import deepcopy
from datetime import datetime,timedelta,timezone
import witness_owner_commit_records as terminal

p=terminal.p
owner=terminal.owner
NS=terminal.SECOND


def fixture(epoch='prefixture'):
    root=owner.f.ROOT/'.tmp/w-0123456789abcdef'
    start=datetime(2026,10,16,tzinfo=timezone.utc)
    at=lambda seconds:(start+timedelta(seconds=seconds)).isoformat()
    h=lambda text:p.digest(text.encode())
    ref=lambda name,body:dict(path=str(owner.stage_path(root,'owner-launch').parent/
        (root.name+'.'+name+'.json')),sha256=p.digest(p.canonical(body)))
    public=lambda name:dict(path=str(root/p.ARTIFACT_NAMES[name]),sha256=h(name))
    policy=h('independently-selected-synthetic-current-policy')
    protected=dict(ids=dict(containers=[],networks=[],volumes=[]),containers={},networks={},volumes={})
    source=dict(revision='a'*40,tree_sha256='b'*64,committed=True,revision_role='exact-committed-source')
    binding=dict(version=1,attempt_id='1'*32,challenge='2'*32,source=source,
        profile_sha256=h('profile'),manifest_sha256=h('manifest'),
        installed_identity_sha256=h('identities'),protected_inventory_sha256=p.digest(p.canonical(protected)))
    def descriptor(fd,access,kind='regular'):
        return dict(fd=fd,dev=f'{(1 if kind=="regular" else 0):016x}',ino=f'{fd:016x}',
            mode=0o600 if kind=='regular' else 0o660,uid=501,access=access,kind=kind)
    fds=dict(leases=[dict(role=role,descriptor=descriptor(i,'readwrite'))
        for i,role in enumerate(owner.ROLES,10)],visibility=descriptor(13,'readwrite'),
        request=descriptor(14,'read','pipe'),response=descriptor(15,'write','pipe'))
    launch=dict(version=2,kind='next-ten-witness-owner-launch-v2',epoch=epoch,root=str(root),
        source=deepcopy(source),nonce='c'*64,argv=owner.argv(root,epoch=epoch,fds=fds),
        env=owner.launch.clean_env(),cwd=str(owner.f.ROOT),
        python=dict(path=owner.launch.PYTHON,sha256=owner.launch.PYTHON_SHA256),
        pid=70000,pgid=70000,pass_fds=list(range(10,16)),fds=fds,
        started_at=at(0),spawned_at=at(30),deadline_at=at(2400),
        clock=dict(started_ns=100*NS,spawned_ns=130*NS,deadline_ns=2500*NS),
        source_files={name:h('synthetic:'+name) for name in owner.engine.ENGINE_FILES},
        preflight=ref('owner-preflight',{'synthetic_preflight':True}),policy_sha256=policy,
        marker=dict(dev=1,ino=2,directory_dev=1,directory_ino=3,sha256=h('actual-modeled-marker')))
    launch_ref=ref('owner-launch',launch)
    resources=dict(project=p.PROJECT,db_container='1'*64,network='2'*64,volume=p.VOLUME,jobs=['3'*64,'4'*64])
    checkpoint=dict(version=1,kind='next-ten-parent-witness-resource-creation',binding=deepcopy(binding),
        resources=deepcopy(resources),creation_label='d'*64,created_at=at(95),captured_at=at(100),
        container=dict(container_id=resources['db_container'],image_id=owner.f.IMAGES[0].image_id,
            name='/'+owner.f.DB_CONTAINER_NAME,network_id=resources['network'],volume=p.VOLUME,
            config_sha256=h('config'),host_sha256=h('host'),mounts_sha256=h('mounts'),
            running=True,status='running',exit_code=0),
        volume=dict(Name=p.VOLUME,Driver='local',Scope='local',
            Mountpoint='/var/lib/docker/volumes/'+p.VOLUME+'/_data',CreatedAt=at(95),
            Labels={**dict(owner.f.LABELS),'com.terroir.witness.creation':'d'*64},Options=None),
        network=dict(Id=resources['network'],Name=owner.f.NETWORK,Driver='bridge',Internal=True,
            Labels=dict(owner.f.LABELS),Options=dict(owner.f.NETWORK_OPTIONS)),
        running_lifecycle=dict(started_at=at(96),finished_at='0001-01-01T00:00:00Z',restart_count=0,
            pid=80,running=True,paused=False,restarting=False,oom_killed=False,dead=False),
        witness_identity=dict(system_identifier='123',command=public('phase:BOOTSTRAP_IDENTITY:receipt.json')))
    checkpoint_ref=ref('checkpoint',checkpoint)
    inventory=ref('inventory',{'synthetic_inventory':True})
    before=dict(version=2,kind='next-ten-witness-parent-before',epoch=epoch,root=str(root),
        binding=deepcopy(binding),expected_source=source,
        expected_installed=dict(protected=protected),expected_legacy={},source_refs={},
        execution_inventory=inventory,engine_id='next-ten-witness-replay-v2-1',creation_label='d'*64,
        disposal_policy_sha256=policy,preflight=ref('preflight',{'synthetic':True}),
        prior_origin=None if epoch=='prefixture' else ref('prior-origin',{'synthetic':True}),
        owner_launch=launch_ref,owner_handoff=ref('owner-handoff',{'synthetic_handoff':True}),
        owner_nonce=launch['nonce'],prepared_at=at(0),preparation_completed_at=at(90),deadline_at=at(2400))
    before_ref=ref('before',before)
    published=dict(version=2,kind='next-ten-witness-parent-published',epoch=epoch,root=str(root),
        binding=deepcopy(binding),before=before_ref,created=ref('created',{'synthetic':True}),
        identity=ref('identity',{'synthetic':True}),checkpoint=checkpoint_ref,execution_inventory=inventory,
        controller_wait=public('controller-exit'),conformance=public('conformance'),published_at=at(200))
    published_ref=ref('published',published)
    common=dict(version=2,epoch=epoch,root=str(root),binding=deepcopy(binding),owner_nonce=launch['nonce'],
        owner_launch=launch_ref,owner_handoff=before['owner_handoff'],before=before_ref,published=published_ref,
        policy_sha256=policy)
    anchor=dict(common,kind=terminal.KINDS['publication-anchor'],conformance=published['conformance'],
        event_ns=301*NS,deadline_ns=1201*NS,event_utc_derived=at(201))
    anchor_ref=ref('publication-anchor',anchor)
    backup_root=owner.preflight.BACKUP_ROOT/binding['attempt_id']
    completion=dict(path=str(backup_root/'complete.json'),sha256=h('independent-completion'))
    manifest=dict(path=str(backup_root/'backup-manifest.json'),sha256=h('independent-manifest'))
    commit=dict(common,kind=terminal.KINDS['disposal-commit'],anchor=anchor_ref,
        conformance=published['conformance'],checkpoint=checkpoint_ref,controller_wait=published['controller_wait'],
        completion=completion,backup_manifest=manifest,resources=resources,
        protected_sha256=p.digest(p.canonical(protected)),notice_sha256=h('actual-notice-bytes'),
        ack_sha256=h('actual-accepted-ack-bytes'),attested_ns=400*NS)
    commit_ref=ref('disposal-commit',commit)
    exit_value=dict(common,kind=terminal.KINDS['owner-exit'],anchor=anchor_ref,disposal_commit=commit_ref,
        controller_wait=published['controller_wait'],notice_sha256=commit['notice_sha256'],ack_sha256=commit['ack_sha256'],
        pid=70000,pgid=70000,actual_exit=0,reaped=True,group_absent=True,
        wait_started_ns=302*NS,wait_completed_ns=401*NS)
    exit_ref=ref('owner-exit',exit_value)
    fresh={key:h('independent-fresh:'+key) for key in terminal.FRESH}
    fresh['protected_sha256']=commit['protected_sha256']
    observation=dict(common,kind=terminal.KINDS['commit-observation'],anchor=anchor_ref,
        disposal_commit=commit_ref,owner_exit=exit_ref,completion=completion,backup_manifest=manifest,
        checkpoint=checkpoint_ref,resources=resources,**fresh,observed_ns=402*NS)
    observation_ref=ref('commit-observation',observation)
    clearance=dict(common,kind=terminal.KINDS['clearance'],anchor=anchor_ref,disposal_commit=commit_ref,
        owner_exit=exit_ref,commit_observation=observation_ref,semantic_cutoff_ns=403*NS,semantic_deadline_ns=1201*NS)
    result=dict(root=root,before=before,before_ref=before_ref,launch_value=launch,launch_ref=launch_ref,
        published=published,published_ref=published_ref,expected_policy_sha256=policy,
        anchor=anchor,anchor_ref=anchor_ref,checkpoint=checkpoint,checkpoint_ref=checkpoint_ref,
        expected_completion=completion,expected_backup_manifest=manifest,disposal_commit=commit,
        disposal_commit_ref=commit_ref,owner_exit=exit_value,owner_exit_ref=exit_ref,
        observation=observation,observation_ref=observation_ref,expected_fresh_hashes=fresh,clearance=clearance)
    return {key:deepcopy(value) for key,value in result.items()}


def arguments(f,kind):
    names=('root','before','before_ref','launch_value','launch_ref','published','published_ref','expected_policy_sha256')
    if kind!='anchor':names+=('anchor','anchor_ref')
    if kind=='disposal_commit':names+=('checkpoint','checkpoint_ref','expected_completion','expected_backup_manifest')
    if kind in ('owner_exit','commit_observation','clearance'):names+=('disposal_commit','disposal_commit_ref')
    if kind in ('commit_observation','clearance'):names+=('owner_exit','owner_exit_ref')
    if kind=='commit_observation':names+=('expected_fresh_hashes',)
    if kind=='clearance':names+=('observation','observation_ref')
    return {key:deepcopy(f[key]) for key in names}


def validate(f,kind):
    key='observation' if kind=='commit_observation' else kind
    return getattr(terminal,'validate_'+kind)(f[key],**arguments(f,kind))


def reseal(f,key,stage):
    f[key+'_ref']['sha256']=p.digest(p.canonical(f[key]))
    return f[key+'_ref']


def rebind(f):
    """Reseal modeled refs, preserving bad semantic fields for negative tests."""
    f['launch_ref']['sha256']=p.digest(p.canonical(f['launch_value']))
    f['before']['owner_launch']=deepcopy(f['launch_ref'])
    reseal(f,'before','before');reseal(f,'checkpoint','checkpoint')
    f['published']['before']=deepcopy(f['before_ref'])
    f['published']['checkpoint']=deepcopy(f['checkpoint_ref']);reseal(f,'published','published')
    for name in ('anchor','disposal_commit','owner_exit','observation','clearance'):
        for key in ('before','published','owner_launch'):f[name][key]=deepcopy(f[key+'_ref' if key!='owner_launch' else 'launch_ref'])
    reseal(f,'anchor','publication-anchor')
    for name in ('disposal_commit','owner_exit','observation','clearance'):f[name]['anchor']=deepcopy(f['anchor_ref'])
    f['disposal_commit']['checkpoint']=deepcopy(f['checkpoint_ref']);reseal(f,'disposal_commit','disposal-commit')
    for name in ('owner_exit','observation','clearance'):f[name]['disposal_commit']=deepcopy(f['disposal_commit_ref'])
    reseal(f,'owner_exit','owner-exit')
    for name in ('observation','clearance'):f[name]['owner_exit']=deepcopy(f['owner_exit_ref'])
    f['observation']['checkpoint']=deepcopy(f['checkpoint_ref']);reseal(f,'observation','commit-observation')
    f['clearance']['commit_observation']=deepcopy(f['observation_ref'])
