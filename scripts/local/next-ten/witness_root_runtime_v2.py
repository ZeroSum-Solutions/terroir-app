"""Source-fixed v2 child factory; no import-time private or runtime operations."""
from datetime import datetime,timezone
import time
from types import SimpleNamespace
import weakref
import witness_protocol as p
import witness_profile as f
import witness_engine as engine
import witness_epoch as epoch
import witness_original as original
import witness_legacy as legacy
import witness_shutdown as shutdown
import witness_runtime_v2 as runtime
import witness_docker_native as native
import witness_docker as docker
import witness_docker_transport as transport
import witness_disposal_state as state
import witness_root_platform as platform
import witness_root_daemon as daemon
import witness_root_preflight as preflight
import witness_root_compare_v2 as comparison

SOURCE_FILES=('scripts/local/next-ten/witness_root_runtime_v2.py',
    *runtime.SOURCE_FILES,*comparison.SOURCE_FILES,*preflight.SOURCE_FILES,
    *platform.SOURCE_FILES,*daemon.SOURCE_FILES,*original.SOURCE_FILES,
    *legacy.SOURCE_FILES,*shutdown.SOURCE_FILES,*native.SOURCE_FILES,
    'scripts/local/next-ten/witness_origin_private.py','scripts/local/next-ten/witness_parent_ready.py')
_RUNTIMES={}


class RootRuntimeV2:
    """Only the fixed builder registers an actual child runtime; never JSON."""
    def __new__(cls,*_args,**_kwargs):raise p.ProtocolError('UNSUPPORTED')
    def __setattr__(self,*_args):raise p.ProtocolError('UNSUPPORTED')


def validate_runtime(value,*,admission):
    runtime.validate_admission(admission);ref=_RUNTIMES.get(id(value))
    p.require(type(value) is RootRuntimeV2 and ref is not None and ref() is value
        and value.context.admission is admission,'BINDING');return value


class RootContextV2:
    def __init__(self,admission):
        runtime.validate_admission(admission)
        self.admission,self.root,self.binding=admission,admission.root,admission.binding
        self.epoch=admission.epoch;self.reader=admission.source_reader
        engine.validate_reader(self.reader,expected_source=self.binding['source'])
        self.before=self.reader.parent_before;self.expected=self.before['expected_installed']
        p.require(self.before['epoch']==self.epoch and self.before['binding']==self.binding,'BINDING')
        epoch.validate_spec(self.expected['preservation'],expected_epoch=self.epoch)
        self.deadline=admission.deadline;p.read_budget(self.deadline)
        self.hashes=admission.source_hashes;self.source();self.source_hashes();platform.binary_pins(deadline=self.deadline)
        self.private=None
        if self.epoch=='prefixture':self.observer=original.OriginalObserver(deadline=self.deadline)
        else:
            import witness_origin_private as prior
            import witness_parent_ready as parent_ready
            self.private=prior.for_child(admission,deadline=self.deadline)
            self.observer=parent_ready.child_observer(admission,self.private,deadline=self.deadline)
        p.require(self.observer.observe()==self.expected['observation'],'IDENTITY')
        actual=self.observer.preservation_spec()
        p.require(actual==(self.expected['preservation']['original'] if self.epoch=='prefixture'
            else self.expected['preservation']),'BINDING')
        self.protected=frozenset(name for group in self.expected['protected']['ids'].values() for name in group)
        self.daemon=daemon.Daemon(deadline=self.deadline)
        self.ctx=native.context(native.Secrets(),reader=self.reader)
        self.upstream=transport.FixedDockerSocket(self.daemon.open_verified)
        self.guard();preflight.facts(self)
        self.probe=preflight.copy_historical_probe(self.root)
        self.legacy_ref,expected=legacy.write_legacy(self.root,source_reader=self.reader,deadline=self.deadline)
        p.require(expected==self.before['expected_legacy'],'BINDING');self.guard()

    def source(self):
        value=platform.source(deadline=self.deadline)
        p.require(value==self.binding['source'],'SOURCE');return value

    def source_hashes(self):
        from witness_parent_prepare import public_source
        engine.validate_reader(self.reader,expected_source=self.binding['source'])
        for name,digest in self.hashes.items():
            engine.public_path(name);raw=public_source(name,deadline=self.deadline)
            p.require(raw==self.reader(name) and p.digest(raw)==digest,'SOURCE')
        return dict(self.hashes)

    def guard(self):
        p.require(time.monotonic()<self.deadline,'LIMIT')
        if self.private is not None:__import__('witness_origin_private').guard(self.private,scope_deadline=self.deadline)
        self.source();self.source_hashes();platform.binary_pins(deadline=self.deadline)
        p.require(self.observer.observe()==self.expected['observation'],'IDENTITY')
        if self.private is not None:__import__('witness_origin_private').guard(self.private,scope_deadline=self.deadline)
        p.require(time.monotonic()<self.deadline,'LIMIT')

    def check_preflight(self):
        self.guard();value=preflight.facts(self)
        p.require(p.read_ref(self.probe,root=self.root,limit=p.MAX_BYTES)==preflight.historical_probe(),'HASH')
        value['egress_probe']=self.probe;return value

    def network(self):
        self.guard();preflight.ready_to_create(self)
        return self.daemon.create_network(protected=self.protected)

    def projection(self,info,resources):
        return shutdown.projection_v2(info,resources=resources,expected_epoch=self.epoch,
            native_policy=self.admission.launch['native_policy'],creation_label=self.before['creation_label'])

    def checkpoint(self,resources):
        self.guard();resources=p.validate_resources(resources,protected=self.protected)
        platform.cache(root=self.root,started_ns=preflight.started_ns(self.admission));self.daemon.image_pins()
        info=self.daemon.get('/containers/'+resources['db_container']+'/json')
        def host(value,*,role):return native.validate_inspected_host_v2(value,role=role,
            policy=self.admission.launch['native_policy'],expected_epoch=self.epoch,
            creation_label=self.before['creation_label'])
        docker._inspect(info,{'id':resources['db_container'],'role':'db','started':True,'logs':''},
            SimpleNamespace(ctx=self.ctx,images=tuple(self.daemon.images.items()),network=resources['network']),host_validator=host)
        p.require(self.projection(info,resources)['running'] is True,'IDENTITY')
        state.lifecycle(info,running=True)
        daemon.network_projection(self.daemon.get('/networks/'+resources['network']),protected=self.protected,
            network_id=resources['network'],containers=(resources['db_container'],))
        state.volume(self.daemon.get('/volumes/'+resources['volume']),creation_label=self.before['creation_label'])
        p.require(self.daemon.inventory()=={'containers':[resources['db_container']],
            'networks':[resources['network']],'volumes':[f.VOLUME]},'IDENTITY');self.guard();return resources

    def compare(self,captures,phase_records,binding,root,*,resources,installed_target,witness_target,ledger):
        p.require(root==self.root and binding==self.binding,'BINDING');self.guard()
        p.validate_resources(resources,protected=self.protected)
        return comparison.recompute_v2(captures,phase_records,binding,root,
            source_reader=self.reader,expected_epoch=self.epoch,deadline=self.deadline,
            resources=resources,installed_target=installed_target,witness_target=witness_target,ledger=ledger)

    def shutdown(self,resources):
        self.checkpoint(resources);protected=self.expected['protected']
        before=self.projection(self.daemon.get('/containers/'+resources['db_container']+'/json'),resources)
        p.require(before['running'] is True,'IDENTITY')
        before_ref=p.write_new(self.root,'shutdown:protected-before',p.canonical(protected))
        command,output=shutdown._stop(resources,deadline=min(self.deadline,time.monotonic()+40))
        for key in ('stdout','stderr'):command[key]=p.write_new(self.root,'shutdown:'+key,bytes(output[key]))
        info=self.daemon.get('/containers/'+resources['db_container']+'/json')
        after=self.projection(info,resources);state.lifecycle(info,running=False);self.guard()
        after_ref=p.write_new(self.root,'shutdown:protected-after',p.canonical(self.observer.observe()['protected']))
        value=dict(version=1,binding=self.binding,resources=resources,before=before,after=after,
            command=command,protected_before=before_ref,protected_after=after_ref)
        shutdown.validate_shutdown(value,binding=self.binding,resources=resources,protected=protected,
            reader=lambda ref:p.read_ref(ref,root=self.root,limit=p.MAX_BYTES),
            not_before=command['started_at'],not_after=command['completed_at'])
        return p.write_new(self.root,'shutdown',p.canonical(value))


def build_runtime_v2(admission):
    """ROOT ONLY. All runtime methods are fixed Source, never supplied callbacks."""
    context=RootContextV2(admission);value=object.__new__(RootRuntimeV2)
    object.__setattr__(value,'context',context);identity=id(value)
    _RUNTIMES[identity]=weakref.ref(value,lambda _:_RUNTIMES.pop(identity,None))
    return validate_runtime(value,admission=admission)
