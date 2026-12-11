"""Owner-only presemantic backup inputs and fixed shared verification entry.

Private P records are Source-authenticated historical attestations, not a second
execution replay. No fresh result grants S or any semantic transition. Every
failed attempt is consumed permanently; restored bytes never authorize a retry.
"""
from contextlib import contextmanager
import json
import os
import re
import threading
import weakref
import witness_protocol as p
import witness_parent_owner as outer
import witness_parent_store as store
import witness_parent_authority as authority
import witness_parent_preflight as preflight
import witness_owner_commit_records as terminal
import witness_startup_recipe as startup
import witness_docker_native as native
import witness_root_daemon as daemon
import witness_disposal_metadata as metadata
import witness_commands as commands
import witness_broker_program as program
import witness_disposal_staged_contract as staged
import witness_disposal_verify as verification
import witness_original as original

SOURCE_FILES=('scripts/local/next-ten/witness_owner_final_fresh.py',
    'scripts/local/next-ten/witness_historical_inputs.py','scripts/local/next-ten/witness_historical_ready.py',
    'scripts/local/next-ten/witness_prior_origin_schema.py','scripts/local/next-ten/witness_owner_ready.py',
    *outer.SOURCE_FILES,*startup.SOURCE_FILES,*daemon.SOURCE_FILES,
    *metadata.SOURCE_FILES,*terminal.SOURCE_FILES,*staged.SOURCE_FILES,
    *verification.SOURCE_FILES,*original.SOURCE_FILES)
_STATES={}
_DAEMONS={}


def _owner(value):
    outer.validate(value)
    p.require(value._phase=='TERMINAL_LOCKED' and value._returned
        and type(value._child.returncode) is int and value._child.returncode==0
        and type(value._known_waits) is tuple and bool(value._known_waits),'BINDING')
    return value


def _state(owner):
    value=_STATES.get(id(owner))
    if value is None:
        value=dict(owner=owner,lock=threading.Lock(),phase='NEW',thread=None,inputs=None,result=None,result_facts=None,administration=None)
        _STATES[id(owner)]=value
    p.require(value['owner'] is owner,'BINDING');return value


@contextmanager
def _operation(owner):
    """Fixed Source entry only; the same lock belongs to future t1/S/clear gates."""
    _owner(owner);state=_state(owner)
    p.require(state['lock'].acquire(blocking=False),'EXISTS')
    claimed=False
    try:
        p.require(state['phase']=='NEW','EXISTS')
        state['phase']='RUNNING';state['thread']=threading.get_ident();claimed=True
        # The attempt is consumed before any guard, read, socket or verifier IO.
        yield owner
        if state['administration'] is not None:
            __import__('witness_owner_finalize')._settled_context(owner,state);return
        # Only the fixed shared verifier can mint the matching registry result.
        p.require(state['result'] is not None and state['result_facts'] is not None,'UNSUPPORTED')
        actual=verification.owner_result_facts(state['result'],owner=owner)
        p.require(p.canonical(actual)==state['result_facts']
            and actual['expected_inputs_sha256']==p.digest(state['inputs']),'HASH')
        validate_owner_final_fresh(owner);state['phase']='VERIFIED'
    except BaseException:
        if claimed:
            if state['administration'] is not None:__import__('witness_owner_finalize')._failed_context(owner,state)
            else:state['phase']='UNKNOWN';object.__setattr__(owner,'_phase','UNKNOWN')
        raise
    finally:state['thread']=None;state['lock'].release()


def validate_owner_final_fresh(owner):
    _owner(owner);state=_STATES.get(id(owner))
    p.require(state is not None and state['owner'] is owner and state['phase']=='RUNNING'
        and state['thread']==threading.get_ident() and state['lock'].locked(),'BINDING')
    owner.guard();p.read_budget(owner.effect_deadline());return owner


def verify_backup(owner):
    """One actual shared byteproof; its result grants no S or transition."""
    with _operation(owner):
        result=_verify_backup(owner)
    return result


def _verify_backup(owner):
    """Only this fixed path can populate the current once-operation result."""
    import witness_parent_containment as containment
    validate_owner_final_fresh(owner)
    with containment.activated(containment.outer_final_observation(owner),deadline=owner.effect_deadline()):
        result=verification.verify_owner(owner)
        facts=verification.owner_result_facts(result,owner=owner);state=_STATES[id(owner)]
        p.exact(facts,('inputs_sha256','manifest','work_inventory','captures','work_files',
            'environment_before','environment_after','completion','expected_inputs_sha256'))
        p.require(state['inputs'] is not None,'BINDING');inputs=json.loads(state['inputs'])
        p.hex_value(facts['inputs_sha256']);p.integer(facts['captures'],9,9);p.integer(facts['work_files'],0,1024)
        p.require(facts['expected_inputs_sha256']==p.digest(state['inputs'])
            and facts['completion']==inputs['completion_ref'] and facts['manifest']==inputs['backup_manifest']
            and facts['work_inventory']==inputs['work_inventory'],'HASH')
        state['result']=result;state['result_facts']=p.canonical(facts)
        return result


def _json(raw):
    return store._json(raw)


def owner_backup_inputs(owner):
    """The shared fixed historical compiler never grants a fresh result/S."""
    validate_owner_final_fresh(owner)
    import witness_historical_inputs as historical
    facts=historical.compile_owner(owner).facts
    raw=p.canonical(facts);state=_STATES[id(owner)]
    p.require(state['inputs'] is None or state['inputs']==raw,'HASH')
    state['inputs']=raw;validate_owner_final_fresh(owner)
    return json.loads(raw)


def _group_absent(owner,pgid):
    """Read-only ESRCH observation, never numeric-PGID signal authority."""
    validate_owner_final_fresh(owner);p.integer(pgid,2,2147483647)
    try:os.killpg(pgid,0)
    except ProcessLookupError:result=True
    else:result=False
    validate_owner_final_fresh(owner);return result


class OwnerReadOnlyDaemon(daemon.Daemon):
    """Direct Daemon subclass: fixed GETs only; no disposal transport inheritance."""
    def __init__(self,owner):
        validate_owner_final_fresh(owner);state=_STATES[id(owner)]
        p.require(state['inputs'] is not None,'UNSUPPORTED')
        self._owner=owner;self._inputs=json.loads(state['inputs'])
        self._targets=_targets(self._inputs);self._absences=None
        super().__init__(deadline=owner.effect_deadline())
        p.require(self.identity==tuple(self._inputs['socket_identity']),'IDENTITY')
        identity=id(self);_DAEMONS[identity]=weakref.ref(self,lambda _:_DAEMONS.pop(identity,None))
    def _remaining(self,seconds=5):
        validate_owner_final_fresh(self._owner);return super()._remaining(seconds)
    def socket_identity(self):
        validate_owner_final_fresh(self._owner);result=super().socket_identity()
        validate_owner_final_fresh(self._owner);return result
    def request(self,method,target,body=None,*,status=200):
        _daemon_cap(self);p.require(method=='GET' and body is None and status==200,'UNSUPPORTED')
        p.require(type(target) is str and target in self._targets,'UNSUPPORTED')
        with self.open_verified(self._remaining()) as connected:
            response=self._exchange(connected,'GET',target,None,self._remaining())
        p.require(response.status==200,'IDENTITY');result=daemon.json_value(response.body)
        validate_owner_final_fresh(self._owner);return result
    def absent(self):
        _daemon_cap(self);resources=self._inputs['resources'];observed=[]
        for path in ('/containers/'+resources['db_container']+'/json',
                     '/volumes/'+resources['volume'],'/networks/'+resources['network']):
            validate_owner_final_fresh(self._owner)
            with self.open_verified(self._remaining()) as connected:
                response=self._exchange(connected,'GET','/v'+daemon.f.SDK_API_MAX+path,None,self._remaining())
            # A replacement at the same volume name is never deleted/adopted.
            p.require(response.status==404,'IDENTITY');validate_owner_final_fresh(self._owner)
            observed.append(dict(target='/v'+daemon.f.SDK_API_MAX+path,status=404,response_sha256=p.digest(response.body)))
        self._absences=p.canonical(observed);return True


def _targets(inputs):
    """Finite GET set from authenticated Before IDs, not first-read inventory."""
    prefix='/v'+daemon.f.SDK_API_MAX
    paths={'/version','/info','/containers/json?all=1','/networks','/volumes'}
    paths.update('/images/'+pin.reference+'/json' for pin in daemon.f.IMAGES)
    ids=inputs['before']['expected_installed']['protected']['ids'];resources=inputs['resources']
    for cid in (*ids['containers'],resources['db_container']):
        p.hex_value(cid);paths.add('/containers/'+cid+'/json')
    for nid in (*ids['networks'],resources['network']):p.hex_value(nid);paths.add('/networks/'+nid)
    for name in (*ids['volumes'],resources['volume']):
        p.require(type(name) is str and re.fullmatch(r'[A-Za-z0-9_.-]{1,255}',name,re.ASCII) is not None,'PATH')
        paths.add('/volumes/'+name)
    return frozenset(prefix+path for path in paths)


def verify_owner_environment(owner,actual):
    """Fresh fixed Original chain/protected/owned/old-resource checks, never S."""
    validate_owner_final_fresh(owner);_daemon_cap(actual);state=_STATES[id(owner)]
    p.require(actual._owner is owner and p.canonical(actual._inputs)==state['inputs'],'BINDING')
    p.require(actual.deadline==owner.effect_deadline() and actual.socket_identity()==actual.identity
        ==tuple(actual._inputs['socket_identity']),'IDENTITY')
    p.require(outer.preparation.platform.source(deadline=owner.effect_deadline())==owner._source,'SOURCE')
    hashes={}
    for name,digest in sorted(owner._launch['source_files'].items()):
        validate_owner_final_fresh(owner)
        raw=outer.preparation.public_source(name,deadline=owner.effect_deadline())
        hashes[name]=p.digest(raw);p.require(hashes[name]==digest,'SOURCE')
    if owner.epoch=='ready':observed=__import__('witness_owner_ready').observe(owner)
    else:
        p.require(owner.epoch=='prefixture','BINDING')
        observer=original.owner_observer(owner);observed=observer.observe()
    p.require(observed==actual._inputs['before']['expected_installed']['observation'],'IDENTITY')
    actual.image_pins();p.require(actual.absent() is True,'IDENTITY')
    p.require(actual.inventory()==dict(containers=[],networks=[],volumes=[]),'IDENTITY')
    validate_owner_final_fresh(owner)
    return dict(protected_sha256=p.digest(p.canonical(observed['protected'])),
        owned_sha256=p.digest(p.canonical(observed['identities'])),
        observation_sha256=p.digest(p.canonical(observed)),source_sha256=p.digest(p.canonical(hashes)),
        resource_absence_sha256=p.digest(actual._absences))


def _daemon_cap(actual):
    reference=_DAEMONS.get(id(actual))
    p.require(type(actual) is OwnerReadOnlyDaemon and reference is not None and reference() is actual,'BINDING')
    validate_owner_final_fresh(actual._owner);return actual
