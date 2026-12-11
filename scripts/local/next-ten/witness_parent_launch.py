"""Root-only fixed v2 parent. Imports never create resources or child processes."""
from pathlib import Path
import os
import subprocess
import witness_broker as broker
import witness_broker_quarantine as quarantine
import witness_launch as launch
import witness_launch_process as outer
import witness_parent_authority as authority
import witness_protocol as p

SOURCE_FILES=('scripts/local/next-ten/witness_parent_launch.py',)


def _dependencies():
    # Refuse BEFORE Popen when a complete SOURCE producer/replayer is absent.
    # No callback, artifact, CLI module name or successful stub is accepted.
    import witness_proof as proof
    import witness_root_runtime as factory
    for module,name in ((proof,'assemble_v2'),(proof,'replay_v2'),
                        (factory,'build_runtime_v2'),(launch,'admit_child_v2')):
        p.require(callable(getattr(module,name,None)),'UNSUPPORTED')
    return proof


def _write(cap,name,raw=b''):
    return outer.exclusive_v2(cap,name,raw)


def _precreate(cap):
    root=cap.root;cap.guard()
    p.require(not root.exists() and not root.is_symlink(),'EXISTS')
    root.mkdir(mode=0o700);outer.persist_attempt_link(root);cap.guard()
    _write(cap,'profile.json',p.canonical(launch.f.fixed_profile().record()))
    _write(cap,'manifest.json',cap.source_reader(launch.f.SOURCE_FILES[2]))
    policy=_write(cap,'native-network.sb',launch.e.policy(root))
    program=_write(cap,'present-program.json',cap.source_reader(launch.present.PROGRAM_PATH))
    selected=outer.now();_write(cap,'controller.stdout');_write(cap,'controller.stderr')
    return policy,program,selected


def _index(cap,*,launch_ref,wait_ref,wait):
    """No child may self-attest outer exit; only this direct-wait caller assembles."""
    read=lambda ref:p.read_ref(ref,root=cap.root,limit=p.MAX_BYTES,deadline=cap.deadline)
    raw=launch.private_bytes(cap.root/'controller-result.json',cap.root,deadline=cap.deadline)
    value=__import__('witness_parent_store')._json(raw)
    p.exact(value,('version','epoch','binding','status','complete','phases','captures','references','failure'))
    p.require(type(value['version']) is int and value['version']==2 and value['epoch']==cap.epoch
        and value['status']=='CAPTURED' and value['complete'] is False and value['failure'] is None,'VALUE')
    p.validate_binding(value['binding'],cap.binding)
    p.require(type(value['captures']) is dict and set(value['captures'])==set(p.STAGES),'SOURCE')
    for reference in value['captures'].values():p.validate_record('ArtifactRef',reference)
    expected=('profile','protected_before','protected_after','installed_before','installed_after',
        'resources','gateway','comparison','shutdown','rehearsal_catalog','legacy_provenance')
    refs=value['references'];p.exact(refs,expected)
    for ref in refs.values():p.validate_record('ArtifactRef',ref)
    p.require(cap._checkpoint is not None and cap._identity is not None,'IDENTITY')
    checkpoint={'path':str(cap.root/p.ARTIFACT_NAMES['disposal-resource-checkpoint']),
                'sha256':p.digest(cap._checkpoint)}
    p.require(read(checkpoint)==cap._checkpoint,'HASH')
    index=dict(version=2,epoch=cap.epoch,binding=cap.binding,phases=value['phases'],
        **{key:refs[key] for key in expected if key not in ('rehearsal_catalog','legacy_provenance')},
        controller_launch=launch_ref,controller_wait=wait_ref,controller_exit=wait['actual_exit'],
        status='PASS',disposal_checkpoint=checkpoint)
    index=p.validate_record('AttemptIndexV2',index)
    return _write(cap,'attempt-index.json',p.canonical(index)),refs


def launch_parent_v2(cap):
    """ROOT ONLY. Reuse the genuine same three leases and original TOTAL.

    Unknown cleanup/publication preserves the global marker and resources. This
    function never reacquires a lease, refreshes a deadline or uses recorded PIDs.
    """
    authority.validate_parent(cap,stage='prepared');proof=_dependencies();cap.guard()
    marker=quarantine._cap(cap._marker) if cap._owner_runtime is None else __import__('witness_owner_runtime').parent_marker(cap)
    try:
        policy,program,selected=_precreate(cap)
        with broker.Pipes() as channel,outer.cancellation() as cancelled:
            cap.guard();p.require(not cancelled[0],'VALUE')
            meta=channel.metadata();argv=launch.canonical_argv_v2(cap.root,expected_epoch=cap.epoch,broker=meta)
            started=outer.now();child=subprocess.Popen(argv,cwd=launch.f.ROOT,env=launch.clean_env(),
                stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,start_new_session=True,
                close_fds=True,pass_fds=channel.child_fds())
            parent=None;launch_ref=None;go=False
            try:
                # Retain the actual Popen now; its launch record is durably
                # pinned below before stdin GO. Numeric PIDs grant no authority.
                marker.track(child,controller=True);channel.parent_ready()
                parent=broker.ParentV2(authority=cap,expected_epoch=cap.epoch,
                    controller=child,channel=channel,marker=marker);parent.cancelled=cancelled
                value=dict(version=2,epoch=cap.epoch,binding=cap.binding,argv=argv,broker=meta,
                    pass_fds=[meta['request_fd'],meta['response_fd']],env=launch.clean_env(),cwd=str(launch.f.ROOT),
                    python={'path':launch.PYTHON,'sha256':launch.PYTHON_SHA256},policy=policy,
                    source_files=cap.source_reader.execution_inventory['execution_files'],started_at=started,
                    deadline_at=cap.before['deadline_at'],pid=child.pid,pgid=child.pid,
                    program=program,program_selected_at=selected,parent_before=cap.before_ref,
                    execution_inventory=cap.before['execution_inventory'],native_policy=cap.native_policy)
                p.require(os.getpgid(child.pid)==child.pid,'IDENTITY')
                launch.validate_launch_v2(value,expected_epoch=cap.epoch,root=cap.root,
                    binding=cap.binding,source_reader=cap.source_reader)
                launch_ref=_write(cap,'controller-launch.json',p.canonical(value))
                cap.guard();p.require(not cancelled[0],'VALUE')
                control=dict(version=2,epoch=cap.epoch,binding=cap.binding,
                    parent_before=cap.before_ref,execution_inventory=cap.before['execution_inventory'],
                    deadline_ns=cap._owner_runtime.evidence['launch']['clock']['deadline_ns'])
                child.stdin.write(p.canonical(control));child.stdin.flush();go=True
            finally:
                try:child.stdin.close()
                except (OSError,BrokenPipeError):cancelled[0]=True
                if not go:cancelled[0]=True
                try:observed=outer.collect(child,root=cap.root,deadline=cap.deadline,
                    cancelled=cancelled,broker_parent=parent)
                except BaseException:marker.invalidate_cleanup();raise
                if observed['reaped'] is not True:marker.invalidate_cleanup()
                wait=dict(version=2,epoch=cap.epoch,binding=cap.binding,launch=launch_ref,
                    pid=child.pid,pgid=child.pid,actual_exit=observed['actual_exit'],started_at=started,
                    completed_at=outer.now(),reaped=observed['reaped'],timed_out=observed['timed_out'],
                    cancelled=observed['cancelled'],workers=observed['workers'],
                    all_worker_groups_absent=observed['all_worker_groups_absent'],cleanup_status=observed['cleanup_status'],
                    **{key:launch.ref(cap.root,'controller.'+key,
                        p.digest(launch.private_bytes(cap.root/('controller.'+key),cap.root,deadline=cap.deadline)))
                        for key in ('stdout','stderr')})
                # Failure evidence may be retained after TOTAL; it never admits.
                wait_ref=outer.exclusive_v2(cap,'controller-exit.json',p.canonical(wait))
            p.require(go and launch_ref is not None,'VALUE');cap.guard()
            read=lambda ref:p.read_ref(ref,root=cap.root,limit=p.MAX_BYTES,deadline=cap.deadline)
            launch.validate_wait_v2(wait,expected_epoch=cap.epoch,launch=value,launch_ref=launch_ref,
                reader=read,source_reader=cap.source_reader)
            index_ref,refs=_index(cap,launch_ref=launch_ref,wait_ref=wait_ref,wait=wait)
            record=proof.assemble_v2(index_ref,rehearsal_catalog_ref=refs['rehearsal_catalog'],
                legacy_ref=refs['legacy_provenance'],root=cap.root,expected_source=cap.expected_source,
                expected_installed=cap.expected_installed,expected_legacy=cap.expected_legacy,
                source_reader=cap.source_reader,expected_epoch=cap.epoch,deadline=cap.deadline)
            _write(cap,'conformance.json',p.canonical(record));return cap.publish()
    except BaseException:
        # No finish() context exit: controller0 alone cannot clear a failed
        # assembly/publication or authorize release/disposal of retained state.
        if not marker.closed:marker.invalidate_cleanup()
        raise
