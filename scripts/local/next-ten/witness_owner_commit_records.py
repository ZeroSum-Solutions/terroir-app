"""Pure terminal-record joins, not live custody or proof of the attested IO.

The caller independently authenticates Before/launch and prior record refs.
Completion/backup refs and fresh hashes come from actual Source validators.
Nothing here reads artifacts, selects policy, validates wire frames or mints caps.
"""
from copy import deepcopy
from datetime import timedelta
import witness_protocol as p
import witness_parent_owner_records as owner
import witness_disposal_checkpoint as checkpoint_validator

SOURCE_FILES=('scripts/local/next-ten/witness_owner_commit_records.py',
              *owner.SOURCE_FILES,*checkpoint_validator.SOURCE_FILES)
SECOND=1000000000
DISPOSAL_NS=900*SECOND
COMMON=('version','kind','epoch','root','binding','owner_nonce','owner_launch',
        'owner_handoff','before','published','policy_sha256')
FIELDS={
 'publication-anchor':('conformance','event_ns','deadline_ns','event_utc_derived'),
 'disposal-commit':('anchor','conformance','checkpoint','controller_wait','completion',
    'backup_manifest','resources','protected_sha256','notice_sha256','ack_sha256','attested_ns'),
 'owner-exit':('anchor','disposal_commit','controller_wait','notice_sha256','ack_sha256',
    'pid','pgid','actual_exit','reaped','group_absent','wait_started_ns','wait_completed_ns'),
 'commit-observation':('anchor','disposal_commit','owner_exit','completion','backup_manifest',
    'checkpoint','resources','protected_sha256','backup_verification_sha256',
    'config_verification_sha256','resource_absence_sha256','observed_ns'),
 'clearance':('anchor','disposal_commit','owner_exit','commit_observation',
    'semantic_cutoff_ns','semantic_deadline_ns')}
KINDS={stage:'next-ten-witness-'+name+'-v2' for stage,name in (
 ('publication-anchor','publication-anchor'),('disposal-commit','owner-disposal-commit'),
 ('owner-exit','owner-exit'),('commit-observation','owner-commit-observation'),
 ('clearance','source-clearance-authorization'))}
FRESH=('backup_verification_sha256','config_verification_sha256',
       'resource_absence_sha256','protected_sha256')


def _equal(actual,expected,code='BINDING'):
    p.require(p.canonical(actual)==p.canonical(expected),code)


def _ref(value,*,root,stage,body=None):
    p.validate_record('ArtifactRef',value)
    # Owner's fixed authority family also contains Before/Published/checkpoint.
    p.enum(stage,('before','published','created','identity','checkpoint',*owner.STAGES))
    folder=owner.stage_path(root,'owner-launch').parent
    p.require(value['path']==str(folder/(root.name+'.'+stage+'.json')),'PATH')
    if body is not None:p.require(value['sha256']==p.digest(p.canonical(body)),'HASH')
    return value


def _public_ref(value,*,root,name):
    p.validate_record('ArtifactRef',value)
    p.require(value['path']==str(root/p.ARTIFACT_NAMES[name]),'PATH')


def _base(*,root,before,before_ref,launch_value,launch_ref,published,published_ref,
          expected_policy_sha256):
    p.require(type(root) is type(owner.f.ROOT),'PATH');owner.stage_path(root,'owner-launch')
    p.validate_record('ParentBeforeV2',before);p.validate_record('ParentPublishedV2',published)
    policy=p.hex_value(expected_policy_sha256);epoch=p.enum(before['epoch'],('prefixture','ready'))
    _ref(before_ref,root=root,stage='before',body=before)
    _ref(launch_ref,root=root,stage='owner-launch',body=launch_value)
    _ref(published_ref,root=root,stage='published',body=published)
    p.require(before['root']==published['root']==str(root) and published['epoch']==epoch,'BINDING')
    _equal(published['binding'],before['binding']);_equal(published['before'],before_ref)
    _equal(before['owner_launch'],launch_ref)
    _equal(published['execution_inventory'],before['execution_inventory'])
    for field in ('created','identity','checkpoint'):_ref(published[field],root=root,stage=field)
    _public_ref(published['controller_wait'],root=root,name='controller-exit')
    _public_ref(published['conformance'],root=root,name='conformance')
    owner.stage_ref(before['owner_handoff'],root=root,stage='owner-handoff')
    p.require(before['disposal_policy_sha256']==policy,'SOURCE')
    p.exact(launch_value,('version','kind','epoch','root','source','nonce','argv','env','cwd',
        'python','pid','pgid','pass_fds','fds','started_at','spawned_at','deadline_at','clock',
        'source_files','preflight','policy_sha256','marker'));p.json_value(launch_value)
    owner.marker_projection(launch_value['marker'])
    p.require(type(launch_value['version']) is int and launch_value['version']==2
        and launch_value['kind']=='next-ten-witness-owner-launch-v2'
        and launch_value['epoch']==epoch and launch_value['root']==str(root),'BINDING')
    _equal(launch_value['source'],before['expected_source'],'SOURCE')
    _equal(before['binding']['source'],before['expected_source'],'SOURCE')
    p.require(launch_value['policy_sha256']==policy,'SOURCE')
    nonce=p.hex_value(before['owner_nonce']);p.hex_value(launch_value['nonce'])
    p.require(nonce==launch_value['nonce'] and nonce!=before['creation_label'],'BINDING')
    p.integer(launch_value['pid'],1);p.integer(launch_value['pgid'],1)
    p.require(launch_value['pid']==launch_value['pgid'],'IDENTITY')
    clock=p.exact(launch_value['clock'],('started_ns','spawned_ns','deadline_ns'))
    for number in clock.values():p.integer(number,1)
    p.require(clock['deadline_ns']-clock['started_ns']==owner.TOTAL_NS
        and clock['started_ns']<=clock['spawned_ns']<clock['deadline_ns'],'LIMIT')
    started=p._time(launch_value['started_at']);end=p._time(launch_value['deadline_at'])
    prep=p._time(before['preparation_completed_at'])
    p.require(end-started==timedelta(seconds=2400)
        and started<=p._time(launch_value['spawned_at'])<=prep<end
        and before['prepared_at']==launch_value['started_at']
        and before['deadline_at']==launch_value['deadline_at'],'LIMIT')
    p.require(prep<=p._time(published['published_at'])<end,'LIMIT')
    p.require('protected' in before['expected_installed'],'SHAPE')
    protected=before['expected_installed']['protected']
    p.exact(protected,('ids','containers','networks','volumes'))
    p.exact(protected['ids'],('containers','networks','volumes'));p.json_value(protected)
    for names in protected['ids'].values():
        p.require(type(names) is list and all(type(name) is str for name in names),'TYPE')
    p.require(before['binding']['protected_inventory_sha256']==p.digest(p.canonical(protected)),'HASH')
    return dict(root=root,before=before,before_ref=before_ref,launch=launch_value,
        launch_ref=launch_ref,published=published,published_ref=published_ref,
        epoch=epoch,policy=policy,clock=clock,started=started,prep=prep,protected=protected)


def _record(value,stage,c):
    p.exact(value,(*COMMON,*FIELDS[stage]));p.json_value(value)
    p.require(type(value['version']) is int and value['version']==2
        and value['kind']==KINDS[stage] and value['epoch']==c['epoch']
        and value['root']==str(c['root']),'BINDING')
    _equal(value['binding'],c['before']['binding'])
    p.require(p.hex_value(value['owner_nonce'])==c['before']['owner_nonce'],'BINDING')
    p.require(p.hex_value(value['policy_sha256'])==c['policy'],'SOURCE')
    for field,expected in (('owner_launch',c['launch_ref']),('owner_handoff',c['before']['owner_handoff']),
            ('before',c['before_ref']),('published',c['published_ref'])):
        _ref(value[field],root=c['root'],stage=field if field in ('before','published') else field.replace('_','-'))
        _equal(value[field],expected)


def _anchor(value,c):
    _record(value,'publication-anchor',c);_equal(value['conformance'],c['published']['conformance'])
    event=p.integer(value['event_ns']);deadline=p.integer(value['deadline_ns'])
    p.require(c['clock']['spawned_ns']<=event<c['clock']['deadline_ns']
        and deadline-event==DISPOSAL_NS,'LIMIT')
    derived=c['started']+timedelta(microseconds=(event-c['clock']['started_ns']+999)//1000)
    p.require(c['prep']<=derived and p._time(c['published']['published_at'])<=derived,'LIMIT')
    p._time(value['event_utc_derived']);p.require(value['event_utc_derived']==derived.isoformat(),'VALUE')


def _anchor_join(anchor,anchor_ref,c):
    _anchor(anchor,c);_ref(anchor_ref,root=c['root'],stage='publication-anchor',body=anchor)


def _backup(ref,c,name):
    p.validate_record('ArtifactRef',ref)
    folder=owner.preflight.BACKUP_ROOT/c['before']['binding']['attempt_id']
    p.require(ref['path']==str(folder/name),'PATH')


def _commit(value,anchor,anchor_ref,c):
    _record(value,'disposal-commit',c);_anchor_join(anchor,anchor_ref,c)
    _equal(value['anchor'],anchor_ref);_equal(value['conformance'],c['published']['conformance'])
    _equal(value['checkpoint'],c['published']['checkpoint'])
    _equal(value['controller_wait'],c['published']['controller_wait'])
    _backup(value['completion'],c,'complete.json');_backup(value['backup_manifest'],c,'backup-manifest.json')
    protected=[name for names in c['protected']['ids'].values() for name in names]
    p.validate_resources(value['resources'],protected=protected)
    for key in ('protected_sha256','notice_sha256','ack_sha256'):p.hex_value(value[key])
    p.require(value['protected_sha256']==p.digest(p.canonical(c['protected'])),'HASH')
    p.require(anchor['event_ns']<=p.integer(value['attested_ns'])<anchor['deadline_ns'],'LIMIT')


def _exit(value,anchor,anchor_ref,commit,commit_ref,c):
    _record(value,'owner-exit',c);_commit(commit,anchor,anchor_ref,c)
    _ref(commit_ref,root=c['root'],stage='disposal-commit',body=commit)
    _equal(value['anchor'],anchor_ref);_equal(value['disposal_commit'],commit_ref)
    _equal(value['controller_wait'],c['published']['controller_wait'])
    for key in ('notice_sha256','ack_sha256'):p.hex_value(value[key]);_equal(value[key],commit[key],'HASH')
    p.integer(value['pid'],1);p.integer(value['pgid'],1);p.integer(value['actual_exit'],0,0)
    p.require(value['pid']==value['pgid']==c['launch']['pid']
        and value['reaped'] is True and value['group_absent'] is True,'IDENTITY')
    start=p.integer(value['wait_started_ns']);end=p.integer(value['wait_completed_ns'])
    p.require(anchor['event_ns']<=start<=end<anchor['deadline_ns']
        and commit['attested_ns']<=end,'LIMIT')


def _observation(value,anchor,anchor_ref,commit,commit_ref,exit_value,exit_ref,c):
    _record(value,'commit-observation',c);_exit(exit_value,anchor,anchor_ref,commit,commit_ref,c)
    _ref(exit_ref,root=c['root'],stage='owner-exit',body=exit_value)
    for field,expected in (('anchor',anchor_ref),('disposal_commit',commit_ref),('owner_exit',exit_ref)):
        _equal(value[field],expected)
    for field in ('completion','backup_manifest','checkpoint','resources','protected_sha256'):
        _equal(value[field],commit[field])
    for key in FRESH:p.hex_value(value[key])
    p.require(exit_value['wait_completed_ns']<=p.integer(value['observed_ns'])<anchor['deadline_ns'],'LIMIT')


def validate_anchor(value,*,root,before,before_ref,launch_value,launch_ref,published,published_ref,expected_policy_sha256):
    c=_base(root=root,before=before,before_ref=before_ref,launch_value=launch_value,launch_ref=launch_ref,
        published=published,published_ref=published_ref,expected_policy_sha256=expected_policy_sha256)
    _anchor(value,c);return deepcopy(value)


def validate_disposal_commit(value,*,root,before,before_ref,launch_value,launch_ref,published,published_ref,
        anchor,anchor_ref,checkpoint,checkpoint_ref,expected_completion,expected_backup_manifest,expected_policy_sha256):
    c=_base(root=root,before=before,before_ref=before_ref,launch_value=launch_value,launch_ref=launch_ref,
        published=published,published_ref=published_ref,expected_policy_sha256=expected_policy_sha256)
    _commit(value,anchor,anchor_ref,c)
    p.require(type(checkpoint) is dict and 'resources' in checkpoint,'SHAPE')
    _ref(checkpoint_ref,root=root,stage='checkpoint',body=checkpoint)
    _equal(checkpoint_ref,published['checkpoint']);_equal(value['checkpoint'],checkpoint_ref)
    checked=checkpoint_validator.validate(checkpoint,binding=before['binding'],
        resources=checkpoint['resources'],creation_label=before['creation_label'])
    _equal(value['resources'],checked['resources'])
    _backup(expected_completion,c,'complete.json');_backup(expected_backup_manifest,c,'backup-manifest.json')
    _equal(value['completion'],expected_completion);_equal(value['backup_manifest'],expected_backup_manifest)
    return deepcopy(value)


def validate_owner_exit(value,*,root,before,before_ref,launch_value,launch_ref,published,published_ref,
        anchor,anchor_ref,disposal_commit,disposal_commit_ref,expected_policy_sha256):
    c=_base(root=root,before=before,before_ref=before_ref,launch_value=launch_value,launch_ref=launch_ref,
        published=published,published_ref=published_ref,expected_policy_sha256=expected_policy_sha256)
    _exit(value,anchor,anchor_ref,disposal_commit,disposal_commit_ref,c);return deepcopy(value)


def validate_commit_observation(value,*,root,before,before_ref,launch_value,launch_ref,published,published_ref,
        anchor,anchor_ref,disposal_commit,disposal_commit_ref,owner_exit,owner_exit_ref,
        expected_fresh_hashes,expected_policy_sha256):
    c=_base(root=root,before=before,before_ref=before_ref,launch_value=launch_value,launch_ref=launch_ref,
        published=published,published_ref=published_ref,expected_policy_sha256=expected_policy_sha256)
    _observation(value,anchor,anchor_ref,disposal_commit,disposal_commit_ref,owner_exit,owner_exit_ref,c)
    p.exact(expected_fresh_hashes,FRESH)
    for key in FRESH:p.hex_value(expected_fresh_hashes[key]);_equal(value[key],expected_fresh_hashes[key],'HASH')
    return deepcopy(value)


def validate_clearance(value,*,root,before,before_ref,launch_value,launch_ref,published,published_ref,
        anchor,anchor_ref,disposal_commit,disposal_commit_ref,owner_exit,owner_exit_ref,
        observation,observation_ref,expected_policy_sha256):
    c=_base(root=root,before=before,before_ref=before_ref,launch_value=launch_value,launch_ref=launch_ref,
        published=published,published_ref=published_ref,expected_policy_sha256=expected_policy_sha256)
    _record(value,'clearance',c)
    _observation(observation,anchor,anchor_ref,disposal_commit,disposal_commit_ref,owner_exit,owner_exit_ref,c)
    _ref(observation_ref,root=root,stage='commit-observation',body=observation)
    for field,expected in (('anchor',anchor_ref),('disposal_commit',disposal_commit_ref),
            ('owner_exit',owner_exit_ref),('commit_observation',observation_ref)):_equal(value[field],expected)
    deadline=p.integer(value['semantic_deadline_ns']);cutoff=p.integer(value['semantic_cutoff_ns'])
    p.require(deadline==anchor['deadline_ns'] and max(observation['observed_ns'],
        owner_exit['wait_completed_ns'],disposal_commit['attested_ns'])<=cutoff<deadline,'LIMIT')
    return deepcopy(value)
