"""Fixed live publication handshake. Cold records never mint either token.

P retains O's marker and borrowed EX. O authenticates the fixed store graph,
never replays SQL proof. Actual publication fsync precedes the once event clock.
"""
from datetime import timedelta
import json
import os
import threading
import selectors
import witness_protocol as p
import witness_parent_store as store
import witness_parent_owner_records as records
import witness_owner_admission as channel
import witness_owner_commit_records as terminal
import witness_disposal_staged_contract as staged

SOURCE_FILES=('scripts/local/next-ten/witness_owner_publication.py',*terminal.SOURCE_FILES,*staged.SOURCE_FILES)
_EVENTS={}
_ACKS={}
_PENDING={}
NOTICE='next-ten-owner-publication-notice-v2'
ACK='next-ten-owner-publication-accepted-v2'


class PublicationEvent:
    def __new__(cls,*_args,**_kwargs):raise p.ProtocolError('UNSUPPORTED')
    def __setattr__(self,*_args):raise p.ProtocolError('UNSUPPORTED')


class AcceptedACK:
    def __new__(cls,*_args,**_kwargs):raise p.ProtocolError('UNSUPPORTED')
    def __setattr__(self,*_args):raise p.ProtocolError('UNSUPPORTED')


def _parent(parent):
    import witness_parent_authority as authority
    import witness_owner_runtime as runtime
    authority.validate_parent(parent,stage='running')
    value=runtime.validate(parent._owner_runtime)
    p.require(value._parent is parent and parent._marker is value._marker
        and parent._leases is value._leases,'BINDING');return value


def _event(value):
    p.require(type(value) is PublicationEvent and _EVENTS.get(id(value)) is value
        and value._pid==os.getpid() and value._thread==threading.get_ident()
        and value._state in ('ANCHORED','WAIT_ACK','ACCEPTED'),'BINDING');return value


def _custody(value):
    value=_event(value);runtime=_parent(value._parent)
    p.read_budget(value._handshake_deadline)
    runtime._leases.guard(deadline=value._handshake_deadline)
    import witness_parent_visibility as visibility
    visibility._check(runtime._visibility,deadline=value._handshake_deadline)
    runtime._marker.verify_owned(deadline=value._handshake_deadline)
    p.read_budget(value._handshake_deadline);return value


def pending_ack(admission):
    event=_PENDING.get(id(admission));_event(event)
    p.require(event._runtime._admission is admission and event._state=='WAIT_ACK','BINDING')
    p.read_budget(event._handshake_deadline);return event


def _arguments(parent,published,published_ref):
    evidence=parent._owner_runtime.evidence
    return dict(root=parent.root,before=parent.before,before_ref=parent.before_ref,
        launch_value=evidence['launch'],launch_ref=evidence['launch_ref'],published=published,
        published_ref=published_ref,expected_policy_sha256=__import__('witness_disposal_policy').POLICY_SHA256)


def durable_event(parent,published,reference):
    """Only the actual inherited publisher calls after its pending durability."""
    runtime=_parent(parent);p.require(parent._writing=='published' and runtime._publication is None,'BINDING')
    parent.guard();p.validate_record('ParentPublishedV2',published)
    base,names=store.paths(parent.root)
    p.require(reference==dict(path=str(names['published']),sha256=p.digest(p.canonical(published)))
        and store._raw(names['before'],base=base,deadline=parent.deadline)==parent._before
        and store._raw(names['published'],base=base,deadline=parent.deadline)==p.canonical(published),'HASH')
    # Reserve the one bounded anchor BEFORE the semantic publication event.
    parent._storage_guard(pending_bytes=8192)
    p.read_budget(parent.deadline)
    fd=os.open(names['published'],os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    try:
        info=os.fstat(fd);current=names['published'].lstat()
        p.require((info.st_dev,info.st_ino)==(current.st_dev,current.st_ino),'IDENTITY')
        p.read_budget(parent.deadline);os.fsync(fd)
    finally:os.close(fd)
    store._fsync(base);parent.guard();p.read_budget(parent.deadline)
    event_ns=channel.time.monotonic_ns();launch=runtime.evidence['launch'];clock=launch['clock']
    p.require(clock['spawned_ns']<=event_ns<clock['deadline_ns'],'LIMIT')
    anchor=dict(version=2,kind=terminal.KINDS['publication-anchor'],epoch=parent.epoch,root=str(parent.root),
        binding=parent.binding,owner_nonce=launch['nonce'],owner_launch=parent.before['owner_launch'],
        owner_handoff=parent.before['owner_handoff'],before=parent.before_ref,published=reference,
        policy_sha256=parent.before['disposal_policy_sha256'],conformance=published['conformance'],
        event_ns=event_ns,deadline_ns=event_ns+terminal.DISPOSAL_NS,
        event_utc_derived=(p._time(launch['started_at'])+timedelta(
            microseconds=(event_ns-clock['started_ns']+999)//1000)).isoformat())
    terminal.validate_anchor(anchor,**_arguments(parent,published,reference))
    value=object.__new__(PublicationEvent)
    for key,item in dict(_parent=parent,_runtime=runtime,_pid=os.getpid(),_thread=threading.get_ident(),
        _state='ANCHORED',_published=p.canonical(published),_published_ref=p.canonical(reference),
        _anchor=p.canonical(anchor),_anchor_ref=None,_notice=None,_ack=None,
        _handshake_deadline=min(clock['deadline_ns'],anchor['deadline_ns'])/1e9).items():object.__setattr__(value,key,item)
    _EVENTS[id(value)]=value;object.__setattr__(runtime,'_publication',value)
    try:
        _custody(value)
        ref=store._write(names['publication-anchor'],value._anchor,base=base,guard=lambda:_custody(value))
        object.__setattr__(value,'_anchor_ref',p.canonical(ref));_custody(value);return value
    except BaseException:revoke(value);raise


def revoke(value):
    if type(value) is PublicationEvent and _EVENTS.get(id(value)) is value:
        object.__setattr__(value,'_state','UNKNOWN');_PENDING.pop(id(value._runtime._admission),None)
        object.__setattr__(value._runtime,'_phase','UNKNOWN')
        object.__setattr__(value._runtime._admission,'_phase','UNKNOWN')


def _notice(event):
    launch=event._runtime.evidence['launch']
    return dict(version=2,kind=NOTICE,root=str(event._parent.root),epoch=event._parent.epoch,
        nonce=launch['nonce'],before=event._parent.before_ref,published=json.loads(event._published_ref),
        publication_anchor=json.loads(event._anchor_ref))


def _ack(notice):
    return {key:(ACK if key=='kind' else notice[key]) for key in
        ('version','kind','root','epoch','nonce','publication_anchor')}


def accept_publication(event):
    """P's sole ACK reader. A frame alone cannot select or mint its deadline."""
    event=_custody(event);p.require(event._state=='ANCHORED' and event._anchor_ref is not None,'BINDING')
    runtime=event._runtime;fds=runtime.evidence['launch']['fds'];notice=_notice(event)
    object.__setattr__(event,'_state','WAIT_ACK');_PENDING[id(runtime._admission)]=event
    try:
        channel._send(fds['response']['fd'],notice,deadline=event._handshake_deadline)
        actual=channel._receive(fds['request']['fd'],deadline=event._handshake_deadline)
        p.require(p.canonical(actual)==p.canonical(_ack(notice)),'BINDING')
        # A complete ACK followed immediately by EOF is accepted once. The next
        # effect guard observes EOF and refuses; this does not grant an effect.
        p.read_budget(event._handshake_deadline)
        token=object.__new__(AcceptedACK)
        for key,item in dict(_event=event,_pid=os.getpid(),_thread=threading.get_ident()).items():object.__setattr__(token,key,item)
        _ACKS[id(token)]=token;object.__setattr__(event,'_notice',p.canonical(notice))
        object.__setattr__(event,'_ack',p.canonical(actual));object.__setattr__(event,'_state','ACCEPTED')
        object.__setattr__(runtime,'_accepted_ack',token);return token
    except BaseException:revoke(event);raise
    finally:_PENDING.pop(id(runtime._admission),None)


def validate_accepted(value,*,parent):
    p.require(type(value) is AcceptedACK and _ACKS.get(id(value)) is value
        and value._pid==os.getpid() and value._thread==threading.get_ident(),'BINDING')
    event=_event(value._event);p.require(event._state=='ACCEPTED' and event._parent is parent
        and event._runtime._accepted_ack is value,'BINDING')
    return value


def deadline(parent):
    import witness_owner_runtime as runtime
    value=getattr(parent,'_owner_runtime',None);p.require(value is not None,'UNSUPPORTED')
    # Registry only: runtime.validate->_held calls admission_deadline here.
    p.require(type(value) is runtime.OwnerRuntime and runtime._RUNTIMES.get(id(value)) is value
        and value._pid==os.getpid() and value._thread==threading.get_ident() and value._phase=='BORROWED'
        and runtime._ADOPTED.get(id(value._admission)) is value and value._parent is parent,'BINDING')
    token=validate_accepted(value._accepted_ack,parent=parent)
    return json.loads(token._event._anchor)['deadline_ns']/1e9



def admission_deadline(value):
    """Only the genuine accepted token changes the post-publication effect bound."""
    import witness_owner_runtime as runtime
    owner=runtime._ADOPTED.get(id(value))
    if owner is None or owner._parent is None or owner._parent._phase!='published':return value.deadline
    p.require(owner._admission is value,'BINDING')
    return deadline(owner._parent)


def activate_disposal(parent):
    """One accepted event, same O marker/EX/leases; never ACK time plus 900."""
    import witness_parent_authority as authority
    import witness_original as original
    authority.validate_parent(parent,stage='published')
    token=validate_accepted(parent._owner_runtime._accepted_ack,parent=parent);event=token._event
    try:
        p.require(parent._disposal_deadline==deadline(parent),'LIMIT')
        parent._owner_runtime.guard()
        if parent.epoch=='prefixture':
            p.require(type(parent.observer) is original.OriginalObserver
                and getattr(parent.observer,'_disposal_parent',None) is None,'BINDING')
            parent.observer._disposal_parent=parent
        p.require(type(parent._daemon) is __import__('witness_root_daemon').Daemon,'BINDING')
        parent._daemon.deadline=deadline(parent);parent._daemon._disposal_only=True
    except BaseException:revoke(event);raise


def _outer_custody(owner,*,deadline):
    import witness_parent_owner as outer
    outer.validate(owner);p.read_budget(deadline)
    p.require(owner._phase in ('WAIT_PUBLICATION','PUBLICATION_ACCEPTED') and owner._child is not None,'BINDING')
    code=owner._child.poll()
    if code is not None:object.__setattr__(owner,'_returned',True)
    p.require(code is None,'BINDING')
    state=channel.channel_state(owner._pipes['parent'][1])
    p.require(state=='QUIET' or owner._phase=='WAIT_PUBLICATION' and state=='PENDING','BINDING')
    __import__('witness_parent_visibility')._check(owner._visibility,deadline=deadline)
    owner._marker.verify_owned(deadline=deadline);p.read_budget(deadline)


def _publication_inputs(owner,notice,*,deadline):
    """G4 Source-P attestation joins; NOT an independently sampled O baseline.

    Only observe_publication calls this under retained live P/EX/marker custody.
    Pure returned data cannot authorize an ACK or select a live deadline.
    """
    p.read_budget(deadline)
    p.exact(notice,('version','kind','root','epoch','nonce','before','published','publication_anchor'))
    p.require(type(notice['version']) is int and notice['version']==2 and notice['kind']==NOTICE
        and notice['root']==str(owner.root) and notice['epoch']==owner.epoch and notice['nonce']==owner._nonce,'BINDING')
    read=lambda stage,ref:store.read_stage(owner.root,stage,expected_ref=ref,deadline=deadline)
    before,before_ref=read('before',notice['before']);p.validate_record('ParentBeforeV2',before)
    launch,_=read('owner-launch',owner._launch_ref);handoff,_=read('owner-handoff',owner._handoff_ref)
    p.require(p.canonical(launch)==p.canonical(owner._launch)
        and p.canonical(handoff)==p.canonical(owner._handoff),'HASH')
    bootstrap,_=read('owner-bootstrap',handoff['ack']);preflight,_=read('owner-preflight',launch['preflight'])
    p.require(p.canonical(preflight)==p.canonical(owner._preflight),'HASH')
    hashes={name:p.digest(raw) for name,raw in owner._files.items()}
    records.validate_before_launch_handoff(before,root=owner.root,expected_source=owner._source,
        expected_epoch=owner.epoch,launch_value=launch,launch_ref=owner._launch_ref,
        bootstrap_value=bootstrap,handoff_value=handoff,handoff_ref=owner._handoff_ref,
        preflight_value=preflight,expected_files=hashes,expected_uid=os.geteuid())
    inventory,_=read('inventory',before['execution_inventory'])
    p.require(p.canonical(inventory)==p.canonical(owner._inventory)
        and inventory['execution_files']==hashes and set(before['source_refs'])==set(hashes),'SOURCE')
    for name in hashes:p.require(before['source_refs'][name]['sha256']==hashes[name],'SOURCE');p.read_budget(deadline)
    published,published_ref=read('published',notice['published'])
    anchor,anchor_ref=read('publication-anchor',notice['publication_anchor'])
    terminal.validate_anchor(anchor,root=owner.root,before=before,before_ref=before_ref,
        launch_value=launch,launch_ref=owner._launch_ref,published=published,published_ref=published_ref,
        expected_policy_sha256=__import__('witness_disposal_policy').POLICY_SHA256)
    # Identities are P-attested only after the retained O launch/Source and
    # publication graph joins above; they are never a first-read O baseline.
    expected=before['expected_installed'];p.require(type(expected) is dict and type(expected.get('identities')) is dict,'SHAPE')
    store.validate_before(before,root=owner.root,expected_source=owner._source,
        expected_epoch=owner.epoch,identities=json.loads(p.canonical(expected['identities'])))
    p.read_budget(deadline);return before,before_ref,published,published_ref,anchor,anchor_ref


def observe_publication(owner):
    """O's sole notice reader: fixed store joins, ZERO full-proof replay calls."""
    import witness_parent_owner as outer
    outer.validate(owner);p.require(owner._phase=='HANDED_OFF','BINDING')
    object.__setattr__(owner,'_phase','WAIT_PUBLICATION');bound=owner.deadline
    try:
        _outer_custody(owner,deadline=bound)
        with selectors.DefaultSelector() as selected:
            selected.register(owner._pipes['parent'][1],selectors.EVENT_READ)
            while True:
                _outer_custody(owner,deadline=bound)
                ready=selected.select(min(1.0,bound-channel.time.monotonic()))
                _outer_custody(owner,deadline=bound)
                if ready:break
        notice=channel._receive(owner._pipes['parent'][1],deadline=bound)
        _outer_custody(owner,deadline=bound)
        before,before_ref,published,published_ref,anchor,anchor_ref=_publication_inputs(owner,notice,deadline=bound)
        bound=min(owner._deadline_ns,anchor['deadline_ns'])/1e9;_outer_custody(owner,deadline=bound)
        channel._send(owner._pipes['parent'][0],_ack(notice),deadline=bound)
        _outer_custody(owner,deadline=bound)
        object.__setattr__(owner,'_parent_before',p.canonical(before))
        object.__setattr__(owner,'_parent_before_ref',p.canonical(before_ref))
        object.__setattr__(owner,'_parent_published',p.canonical(published))
        object.__setattr__(owner,'_parent_published_ref',p.canonical(published_ref))
        object.__setattr__(owner,'_publication_anchor',p.canonical(anchor))
        object.__setattr__(owner,'_publication_anchor_ref',p.canonical(anchor_ref))
        object.__setattr__(owner,'_notice',p.canonical(notice));object.__setattr__(owner,'_publication_ack',p.canonical(_ack(notice)))
        object.__setattr__(owner,'_phase','PUBLICATION_ACCEPTED');return anchor_ref
    except BaseException:
        object.__setattr__(owner,'_phase','UNKNOWN')
        # The retained outer handle/EX/marker survive. Bounded failed-handshake
        # cleanup is Source-owned by outer.abort_publication, never PID records.
        outer.abort_publication(owner);raise


def complete_disposal(parent,containment,completed):
    """P commits semantic disposal, never clears O's marker or inherited EX."""
    import witness_disposal_stages as stages
    token=validate_accepted(parent._owner_runtime._accepted_ack,parent=parent)
    event=token._event;session=stages._cap(completed,stages.CompletedDisposal)
    p.require(session.parent is parent and session.containment is containment
        and parent._disposal_containment is containment and containment._marker is parent._marker,'BINDING')
    parent.guard()
    stages.validate_complete_record(completed,parent=parent,containment=containment)
    outcome=_completed_record(parent,session)
    if parent.epoch=='ready':
        __import__('completion_lifetime').finalize_for_disposal(parent._leases._readonly,
            parent=parent,containment=containment,completed=completed)
    anchor=json.loads(event._anchor);anchor_ref=json.loads(event._anchor_ref)
    published=json.loads(event._published);published_ref=json.loads(event._published_ref)
    value={key:anchor[key] for key in terminal.COMMON}
    value.update(kind=terminal.KINDS['disposal-commit'],anchor=anchor_ref,
        conformance=published['conformance'],checkpoint=parent.checkpoint_ref,
        controller_wait=published['controller_wait'],completion=session.completed_ref,
        backup_manifest=outcome['backup_manifest'],resources=parent.checkpoint['resources'],
        protected_sha256=p.digest(p.canonical(parent.before['expected_installed']['protected'])),
        notice_sha256=p.digest(event._notice),ack_sha256=p.digest(event._ack),
        attested_ns=channel.time.monotonic_ns())
    terminal.validate_disposal_commit(value,**_arguments(parent,published,published_ref),
        anchor=anchor,anchor_ref=anchor_ref,checkpoint=parent.checkpoint,checkpoint_ref=parent.checkpoint_ref,
        expected_completion=session.completed_ref,expected_backup_manifest=session.manifest)
    reference=parent._write('disposal-commit',value);parent.guard();p.read_budget(parent.disposal_deadline)
    object.__setattr__(parent,'_disposal_commit',p.canonical(reference))
    object.__setattr__(event,'_state','COMMITTED')
    object.__setattr__(parent._owner_runtime,'_phase','SEMANTIC_COMMITTED')
    object.__setattr__(parent._owner_runtime._admission,'_phase','SEMANTIC_COMMITTED')
    object.__setattr__(parent,'_phase','committed')
    return reference


def _completed_record(parent,session):
    """Strict v3 bytes precede readonly finalization and the P commit write."""
    import witness_disposal as disposal
    folder=disposal.BACKUPS/parent.binding['attempt_id']
    destination=disposal.WORK_ARCHIVES/parent.binding['attempt_id']
    bound=parent.disposal_deadline;p.read_budget(bound)
    outcome=staged.validate_complete(session.outcome,destination=str(destination),
        binding=parent.binding,source=parent.expected_source,parent_publication=parent.published_ref,
        checkpoint=parent.checkpoint_ref,resources=parent.checkpoint['resources'],
        policy_sha256=__import__('witness_disposal_policy').POLICY_SHA256)
    p.require(session.folder==folder and session.destination==destination
        and outcome['work_inventory']==session.work_ref
        and outcome['backup_manifest']==session.manifest,'BINDING')
    reference=p.validate_record('ArtifactRef',session.completed_ref)
    p.require(reference['path']==str(folder/'complete.json')
        and outcome['work_inventory']['path']==str(folder/'work-inventory.json')
        and outcome['backup_manifest']['path']==str(folder/'backup-manifest.json'),'PATH')
    p.require(p.read_ref(reference,root=folder,limit=65536,deadline=bound)==p.canonical(outcome),'HASH')
    p.read_budget(bound);return outcome
