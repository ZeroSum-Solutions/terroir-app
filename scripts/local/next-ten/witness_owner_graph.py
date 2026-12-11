"""Fixed historical owner/S joins, never current fresh proof or a live cap.

S is the accepted Source branch attestation. These hashes do not re-prove
historical fsync returns, waits, resource absence or archive contents.
"""
from copy import deepcopy
import witness_protocol as p
import witness_profile as f
import witness_parent_preflight as preflight
import witness_disposal_policy as policy
import witness_owner_commit_records as records
import witness_disposal_staged_contract as staged

SOURCE_FILES=('scripts/local/next-ten/witness_owner_graph.py',
              *records.SOURCE_FILES,*staged.SOURCE_FILES,*policy.SOURCE_FILES)


def load(root,*,before,before_ref,published,published_ref,launch_value,launch_ref,deadline=None):
    """Called only after the normal retained Before/Source/owner validation.

    Paths derive from the known attempt, not an artifact reader or callback.
    The normal full replay and operational fresh predicates remain mandatory.
    """
    import witness_parent_store as store
    p.read_budget(deadline);store.e.attempt_root(root)
    args=dict(root=root,before=before,before_ref=before_ref,published=published,
        published_ref=published_ref,launch_value=launch_value,launch_ref=launch_ref,
        expected_policy_sha256=policy.POLICY_SHA256)
    def read(stage):
        p.read_budget(deadline);value,ref=store.read_stage(root,stage,deadline=deadline)
        p.read_budget(deadline);return value,ref
    anchor,anchor_ref=read('publication-anchor')
    records.validate_anchor(anchor,**args)
    commit,commit_ref=read('disposal-commit');pin,pin_ref=read('checkpoint')
    folder=preflight.BACKUP_ROOT/before['binding']['attempt_id']
    destination=f.ROOT/'.tmp/next-ten-witness-archives'/before['binding']['attempt_id']
    completion_ref=p.validate_record('ArtifactRef',commit.get('completion'))
    p.require(completion_ref['path']==str(folder/'complete.json'),'PATH')
    complete=store._json(p.read_ref(completion_ref,root=folder,limit=65536,deadline=deadline))
    complete=staged.validate_complete(complete,binding=before['binding'],source=before['expected_source'],
        parent_publication=published_ref,checkpoint=pin_ref,resources=pin['resources'],
        policy_sha256=policy.POLICY_SHA256,destination=str(destination))
    records.validate_disposal_commit(commit,**args,anchor=anchor,anchor_ref=anchor_ref,
        checkpoint=pin,checkpoint_ref=pin_ref,expected_completion=completion_ref,
        expected_backup_manifest=complete['backup_manifest'])
    work=p.validate_record('ArtifactRef',complete['work_inventory'])
    manifest=p.validate_record('ArtifactRef',complete['backup_manifest'])
    p.require(work['path']==str(folder/'work-inventory.json')
        and manifest['path']==str(folder/'backup-manifest.json'),'PATH')
    sidecar=store._json(p.read_ref(work,root=folder,limit=staged.MAX_WORK_BYTES,deadline=deadline))
    staged.validate_work(sidecar,binding=before['binding'],epoch=before['epoch'],
        policy_sha256=policy.POLICY_SHA256,workdir=str(f.WORKDIR),destination=str(destination))
    manifest_value=store._json(p.read_ref(manifest,root=folder,limit=p.MAX_BYTES,deadline=deadline))
    staged.validate_manifest(manifest_value,work_ref=work)
    notice=dict(version=2,kind='next-ten-owner-publication-notice-v2',root=str(root),epoch=before['epoch'],
        nonce=before['owner_nonce'],before=before_ref,published=published_ref,publication_anchor=anchor_ref)
    ack={key:('next-ten-owner-publication-accepted-v2' if key=='kind' else notice[key])
        for key in ('version','kind','root','epoch','nonce','publication_anchor')}
    p.require(commit['notice_sha256']==p.digest(p.canonical(notice))
        and commit['ack_sha256']==p.digest(p.canonical(ack)),'HASH')
    exited,exit_ref=read('owner-exit');observation,observation_ref=read('commit-observation')
    clearance,clearance_ref=read('clearance')
    records.validate_clearance(clearance,**args,anchor=anchor,anchor_ref=anchor_ref,
        disposal_commit=commit,disposal_commit_ref=commit_ref,owner_exit=exited,owner_exit_ref=exit_ref,
        observation=observation,observation_ref=observation_ref)
    p.read_budget(deadline)
    return deepcopy(dict(anchor=anchor,anchor_ref=anchor_ref,disposal_commit=commit,disposal_commit_ref=commit_ref,
        owner_exit=exited,owner_exit_ref=exit_ref,observation=observation,observation_ref=observation_ref,
        clearance=clearance,clearance_ref=clearance_ref,completion=complete,completion_ref=completion_ref,
        work_inventory=work,backup_manifest=manifest))
