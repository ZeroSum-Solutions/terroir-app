"""Root-owned witness lifecycle orchestration. Capabilities never come from JSON."""
from dataclasses import dataclass
from pathlib import Path
from datetime import datetime,timezone
import time
import signal
import witness_protocol as p
import witness_profile as f
import witness_egress as e
import witness_commands as commands
import witness_process as process
import witness_capture as capture
import witness_compare as compare
import witness_bootstrap as bootstrap
from witness_docker_native import context, Secrets

SOURCE_FILES = ('scripts/local/next-ten/witness_runtime.py',)
STANDARD = tuple('U1_' + str(n).zfill(4) for n in range(152,169)) + tuple('D1_' + str(n).zfill(4) for n in range(168,151,-1)) + tuple('U2_' + str(n).zfill(4) for n in range(152,169))
BOUNDARIES = {'U1_0163':'W163', 'U1_0168':'W168_U1', 'D1_0164':'W163_D5', 'D1_0152':'W123_D12', 'U2_0168':'W168_U2'}


class ControlledStop(BaseException):
    """A handled outer cancellation, never a completed command exit."""


class Cancellation:
    """Installed before capabilities; cleanup records repeated signals safely."""
    def __init__(self):self.received=[];self.cleaning=False;self.previous={}
    def __enter__(self):
        self.previous={sig:signal.getsignal(sig) for sig in process.SIGNALS}
        for sig in process.SIGNALS:signal.signal(sig,self._signal)
        return self
    def _signal(self,number,_frame):
        self.received.append(number)
        if not self.cleaning:raise ControlledStop()
    def __exit__(self,*_):
        for sig,handler in self.previous.items():signal.signal(sig,handler)



@dataclass(frozen=True, repr=False)
class RootRuntime:
    """Construct in reviewed root code only. No CLI/manifest import overrides.

    preflight obtains actual pins/ports/headroom/empty-target facts. network
    creates only the fixed fresh internal bridge and returns inspected metadata.
    checkpoint independently verifies the complete actual owned DB/network/volume
    config, running state and cache pins; return the same exact ResourceIds.
    compare runs the fixed pure PG/layout comparator and durably returns its ref.
    shutdown is root's exact-ID RootShutdown capability, not arbitrary commands.
    """
    source: object
    source_hashes: object
    original_factory: object
    preflight: object
    network: object
    upstream: object
    checkpoint: object
    compare: object
    shutdown: object


def validate_preflight(value):
    p.exact(value, ('pins','ports','headroom','target','executables','egress_probe'))
    f.validate_pins(value['pins']); f.validate_ports(value['ports']); f.validate_headroom(value['headroom'])
    f.validate_target_inventory(value['target'])
    expected = {'psql':{'path':commands.PSQL,'sha256':commands.PSQL_SHA256},
                'sandbox':{'path':e.SANDBOX,'sha256':e.SANDBOX_SHA256}}
    p.require(p.canonical(value['executables']) == p.canonical(expected), 'PROFILE')
    # Root must bind actual reviewed sandbox/native feasibility evidence; a
    # boolean/claimed PASS cannot stand in for the explicit private artifact.
    p.validate_record('ArtifactRef', value['egress_probe'])
    return value


def validate_network(value, protected):
    p.exact(value, ('id','name','internal','driver','options','labels'))
    p.hex_value(value['id']); p.require(value['id'] not in protected, 'IDENTITY')
    p.require(value['name'] == f.NETWORK and value['internal'] is True and value['driver'] == 'bridge'
              and value['options'] == dict(f.NETWORK_OPTIONS) and value['labels'] == dict(f.LABELS), 'PROFILE')


class Controller:
    def __init__(self, runtime, *, admission, executor=None, clock=time.monotonic):
        from witness_launch import validate_admission
        validate_admission(admission)
        p.require(type(runtime) is RootRuntime, 'IDENTITY'); e.attempt_root(admission.root)
        self.runtime,self.root,self.admission = runtime,admission.root,admission
        self.executor,self.clock=admission.broker.execute if executor is None else executor,clock; self.phases=[];self.captures={};self.resources=None
        self.refs={};self.gateway=None;self.ledger=p.digest(b'');self.binding=admission.binding

    def _guard(self):
        p.require(self.clock() < self.deadline, 'LIMIT')
        p.require(self.runtime.source() == self.source, 'SOURCE')
        p.require(self.runtime.source_hashes() == self.hashes, 'SOURCE')
        fresh=self.original.observe();p.require(fresh == self.original_before, 'IDENTITY')
        if self.resources is not None: p.require(self.runtime.checkpoint(self.resources) == self.resources, 'IDENTITY')

    def _phase(self, phase_id, direction, command, *, migrations=(), catalogs=(), jobs=()):
        value=dict(id=phase_id,direction=direction,migrations=list(migrations),input=None,command=command,catalogs=list(catalogs),jobs=list(jobs))
        receipt=p.decode(capture.reader(self.root)(command),'CommandReceipt');value['input']=receipt['stdin']
        p.validate_record('Phase',value)
        self.phases.append(p.write_new(self.root,'phase-record:'+str(len(self.phases)+1),p.canonical(value)))

    def _capture(self, stage, target, resources):
        self._guard()
        result=capture.capture(stage,target=target,resources=resources,root=self.root,binding=self.binding,
            source_hashes=self.hashes,deadline=self.deadline,ledger=self.ledger,
            expected_server=getattr(self,'server',None),executor=self.executor)
        if stage=='I0':self.server=p.decode(result.raw,'RawCatalog')['server']
        self.captures[stage]=result
        self._phase(capture.phase_for(stage),'READBACK',result.record['command_receipt'],catalogs=[result.reference])
        if stage in ('I0','W123'):
            compare.normalize(result.raw,binding=self.binding,expected_server=self.server)
        self._guard();return result

    def _original(self, stage):
        self._guard();spec=self.original.preservation_spec()
        values,ref=capture.preservation(stage,spec=spec,target=self.installed,root=self.root,binding=self.binding,
            source_hashes=self.hashes,deadline=self.deadline,ledger=self.ledger,executor=self.executor)
        self._phase(stage,'READBACK',ref)
        snapshot=self._capture(stage,self.installed,self.original_before['identities'])
        return dict(version=1,binding=self.binding,stage=stage,recipe=spec,preservation=ref,
            identity=self.installed_identity,catalog=snapshot.reference,observation=self.original_before)

    def _mutation(self, phase):
        self._guard()
        request=process.request(binding=self.binding,root=self.root,mode='mutation',phase_id=phase,
            source_hashes=self.hashes,target=self.target.system_identifier)
        plan=process.compile_request(request)
        value,ref=self.executor(request,root=self.root,prefix='phase:'+phase,attempt_deadline=self.deadline,ledger_sha256=self.ledger)
        capture.success(value,ref,root=self.root,binding=self.binding,plan=plan,phase=phase,
            command_id='witness-migration',ledger=self.ledger)
        path=commands.MUTATIONS[phase];direction='DOWN' if phase.startswith('D1_') or '_D_' in phase else 'UP'
        self._phase(phase,direction,ref,migrations=[dict(path=path,sha256=self.hashes[path])])
        self._capture('W_'+phase,self.target,self.resources)
        if phase in BOUNDARIES:self._capture(BOUNDARIES[phase],self.target,self.resources)

    def _history(self, phase):
        self._guard()
        value,ref=capture.history(phase,target=self.target,root=self.root,binding=self.binding,
            source_hashes=self.hashes,deadline=self.deadline,ledger=self.ledger,executor=self.executor)
        self._phase(phase,'READBACK',ref)
        receipt=p.decode(capture.reader(self.root)(ref),'CommandReceipt')
        return value,capture.reader(self.root)(receipt['stdout'])

    def run(self):
        with Cancellation() as cancellation:return self._run(cancellation)

    def _run(self,cancellation):
        from witness_receipts import instant
        remaining=(instant(self.admission.launch['deadline_at'])-datetime.now(timezone.utc)).total_seconds()
        p.require(0<remaining<=f.ATTEMPT_SECONDS,'LIMIT')
        self.deadline=self.clock()+remaining;started_ns=time.time_ns()
        status='FAIL';failure=None
        try:
            self.source=p.validate_record('Source',self.runtime.source());self.hashes=self.runtime.source_hashes()
            self.original=self.runtime.original_factory();self.original_before=self.original.observe()
            p.exact(self.original_before,('preservation','protected','identities'))
            validate_preflight(self.runtime.preflight())
            p.validate_root(self.root)
            p.require(self.source==self.binding['source'] and self.hashes==self.admission.source_hashes,'SOURCE')
            p.require(self.binding['installed_identity_sha256']==p.digest(p.canonical(self.original_before['identities']))
                and self.binding['protected_inventory_sha256']==p.digest(p.canonical(self.original_before['protected'])),'BINDING')
            raw_profile=p.canonical(f.fixed_profile().record())
            self.refs['profile']={'path':str(self.root / p.ARTIFACT_NAMES['profile']),'sha256':p.digest(raw_profile)}
            p.require(capture.reader(self.root)(self.refs['profile'])==raw_profile,'PROFILE')
            self.refs['protected_before']=p.write_new(self.root,'protected-before',p.canonical(self.original_before['protected']))
            # Witness source staging is a fixed new path, never original data.
            self.bound=bootstrap.stage(root=self.root,binding=self.binding,reader=lambda name:process.source_reader(name),attempt_started_ns=started_ns)
            self._guard()
            self.installed,ref=capture.identity(installed=True,root=self.root,binding=self.binding,source_hashes=self.hashes,deadline=self.deadline,ledger=self.ledger,executor=self.executor)
            self.installed_identity=ref;self._phase('INSTALLED_IDENTITY','READBACK',ref)
            before=self._original('I0');self.refs['installed_before']=p.write_new(self.root,'installed-before',p.canonical(before))
            protected=frozenset(item for values in self.original_before['protected']['ids'].values() for item in values)
            network=self.runtime.network();validate_network(network,protected);self._guard()
            retainer=bootstrap.Retainer(root=self.root,binding=self.binding)
            self.gateway=bootstrap.GatewaySession(root=self.root,binding=self.binding,protected=protected,
                upstream=self.runtime.upstream,ctx=context(Secrets(),reader=process.source_reader),retainer=retainer)
            self.gateway.start()
            staged_before=bootstrap.staged_capture(root=self.root,foundation=self.bound['foundation'],side='before')
            self._guard()
            request=process.request(binding=self.binding,root=self.root,mode='native',phase_id='FOUNDATION123',source_hashes=self.hashes)
            plan=process.compile_request(request)
            value,ref=self.executor(request,root=self.root,prefix='phase:FOUNDATION123',attempt_deadline=self.deadline,ledger_sha256=retainer.digest)
            capture.success(value,ref,root=self.root,binding=self.binding,plan=plan,phase='FOUNDATION123',
                command_id='native-bootstrap',ledger=retainer.digest())
            staged_after=bootstrap.staged_capture(root=self.root,foundation=self.bound['foundation'],side='after')
            p.require(all(a['sha256']==b['sha256'] for a,b in zip(staged_before,staged_after)),'HASH')
            gateway=self.gateway.finish();self.gateway=None
            self.resources,gateway_ref,jobs=retainer.finish(gateway,protected=protected)
            self.refs.update(gateway=gateway_ref);self.ledger=retainer.digest()
            capture.success(value,ref,root=self.root,binding=self.binding,plan=plan,phase='FOUNDATION123',command_id='native-bootstrap',ledger=self.ledger)
            p.require(self.resources['network']==network['id'],'IDENTITY')
            self._phase('FOUNDATION123','FOUNDATION',ref,migrations=self.bound['foundation'],jobs=jobs)
            self._guard()
            self.target,ref=capture.identity(installed=False,root=self.root,binding=self.binding,source_hashes=self.hashes,deadline=self.deadline,ledger=self.ledger,executor=self.executor)
            p.require(self.target!=self.installed,'IDENTITY');self._phase('BOOTSTRAP_IDENTITY','READBACK',ref)
            self.refs['resources']=p.write_new(self.root,'resources',p.canonical(dict(version=1,binding=self.binding,
                ids=self.resources,target_identity=ref,installed_identity=self.installed_identity,
                source_pins=self.hashes,staged_foundation=[dict(item,before=before,after=after)
                    for item,before,after in zip(self.bound['foundation'],staged_before,staged_after)])))
            self._capture('W123',self.target,self.resources)
            foundation_history=self._history('FOUNDATION_HISTORY')
            for phase in STANDARD:self._mutation(phase)
            self._capture('W168_U2_READBACK',self.target,self.resources)
            for phase in p.PRESENT_PHASE_IDS:self._mutation(phase)
            self._capture('W_PRESENT_READBACK',self.target,self.resources)
            p.require(foundation_history==self._history('FINAL_HISTORY'),'HASH')
            after=self._original('I1')
            p.require(all(before[key]==after[key] for key in ('recipe','observation')),'IDENTITY')
            self.refs['installed_after']=p.write_new(self.root,'installed-after',p.canonical(after))
            self._guard()
            self.refs['comparison']=self.runtime.compare(self.captures,self.phases,self.binding,self.root)
            report=p.decode(capture.reader(self.root)(self.refs['comparison']),'ComparisonReport')
            p.validate_binding(report['binding'],self.binding);p.require(report['status']=='PASS' and bool(report['checks']) and all(v['equal'] is True for v in report['checks']),'VALUE')
            self._guard();self.refs['shutdown']=self.runtime.shutdown.shutdown(self.resources)
            # Original-only guards remain required after witness is stopped.
            p.require(self.original.observe()==self.original_before and self.runtime.source()==self.source and self.runtime.source_hashes()==self.hashes,'IDENTITY')
            self.refs['protected_after']=p.write_new(self.root,'protected-after',p.canonical(self.original_before['protected']))
            status='CAPTURED'
        except BaseException as error:failure=type(error).__name__
        finally:
            cancellation.cleaning=True
            if self.gateway is not None:
                try:self.gateway.finish()
                except BaseException:pass
        if cancellation.received:status='FAIL';failure='ControlledStop'
        # This process cannot observe its own outer exit. Root must retain
        # launch/wait observations and independently assemble AttemptIndex.
        result=dict(version=1,binding=self.binding,status=status,complete=False,
            phases=self.phases,captures={k:v.reference for k,v in self.captures.items()},references=self.refs,failure=failure)
        if self.root.is_dir() and self.binding is not None:p.write_new(self.root,'controller-result',p.canonical(result))
        return result
