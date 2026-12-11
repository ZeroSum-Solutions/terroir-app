"""Explicit ref-only v2 child lifecycle. Importing grants no runtime authority."""
from dataclasses import dataclass
from datetime import datetime,timezone
import json
import os
from pathlib import Path
import selectors
import sys
import time
import weakref
import witness_protocol as p
import witness_profile as f
import witness_engine as engine
import witness_launch as launch
import witness_parent_store as store
import witness_broker as broker
import witness_capture as capture
import witness_process as process
import witness_runtime as v1
import witness_bootstrap as bootstrap
import witness_commands as commands

SOURCE_FILES=('scripts/local/next-ten/witness_runtime_v2.py',)
_ADMITTED={}


@dataclass(frozen=True,repr=False)
class AdmittedLaunchV2:
    root:Path
    _launch:bytes
    _reader:object
    broker:object
    @property
    def launch(self):return json.loads(self._launch)
    @property
    def binding(self):return self.launch['binding']
    @property
    def epoch(self):return self.launch['epoch']
    @property
    def source_reader(self):return self._reader
    @property
    def source_hashes(self):return self.launch['source_files']
    @property
    def deadline(self):return self._reader.owner_evidence['launch']['clock']['deadline_ns']/1e9


def validate_admission(value):
    ref=_ADMITTED.get(id(value))
    p.require(type(value) is AdmittedLaunchV2 and ref is not None and ref() is value,'BINDING')
    return value


def _go(stream,*,timeout):
    p.require(type(timeout) in (int,float) and 0<timeout<=5,'LIMIT')
    end=time.monotonic()+timeout;raw=bytearray()
    with selectors.DefaultSelector() as selected:
        selected.register(stream,selectors.EVENT_READ)
        while True:
            left=end-time.monotonic();p.require(left>0 and bool(selected.select(left)),'LIMIT')
            block=os.read(stream.fileno(),8193-len(raw))
            if not block:break
            raw.extend(block);p.require(len(raw)<=8192,'LIMIT')
    value=store._json(bytes(raw))
    p.exact(value,('version','epoch','binding','parent_before','execution_inventory','deadline_ns'))
    p.require(type(value['version']) is int and value['version']==2,'TYPE')
    p.integer(value['deadline_ns'],1);p.read_budget(value['deadline_ns']/1e9);return value


def admit_child(root,*,expected_epoch,stream,timeout=5):
    """Only independently retained Root Before plus the actual parent GO mint this."""
    from witness_parent_prepare import public_source
    p.enum(expected_epoch,('prefixture','ready'));go=_go(stream,timeout=timeout)
    deadline=go['deadline_ns']/1e9;p.read_budget(deadline);launch.e.attempt_root(root);p.validate_root(root,deadline=deadline)
    p.require(go['epoch']==expected_epoch,'BINDING')
    before,before_ref=store.read_stage(root,'before',expected_ref=go['parent_before'],deadline=deadline)
    store.validate_before(before,root=root,expected_source=go['binding']['source'],
        expected_epoch=expected_epoch,identities=before['expected_installed']['identities'])
    p.validate_binding(before['binding'],go['binding'])
    inventory,_=store.read_stage(root,'inventory',expected_ref=go['execution_inventory'],deadline=deadline)
    p.require(go['execution_inventory']==before['execution_inventory'],'BINDING')
    engine.compatible(inventory,expected_source=before['expected_source'],current_reader=public_source,deadline=deadline)
    p.require(set(inventory['execution_files'])==set(before['source_refs']),'SOURCE')
    folder=store.source_directory(root);files={};total=0
    for name,reference in before['source_refs'].items():
        p.read_budget(deadline);raw=p.read_ref(reference,root=folder,limit=p.MAX_BYTES,deadline=deadline);total+=len(raw)
        p.require(total<=store.MAX_SOURCE_TOTAL,'LIMIT');files[name]=raw
        p.require(public_source(name,deadline=deadline)==raw,'SOURCE')
    owner_launch,owner_launch_ref=store.read_stage(root,'owner-launch',expected_ref=before['owner_launch'],deadline=deadline)
    p.require(go['deadline_ns']==owner_launch['clock']['deadline_ns'],'LIMIT')
    handoff,handoff_ref=store.read_stage(root,'owner-handoff',expected_ref=before['owner_handoff'],deadline=deadline)
    bootstrap,_=store.read_stage(root,'owner-bootstrap',expected_ref=handoff['ack'],deadline=deadline)
    preflight,_=store.read_stage(root,'owner-preflight',expected_ref=owner_launch['preflight'],deadline=deadline)
    evidence=dict(launch=owner_launch,launch_ref=owner_launch_ref,bootstrap=bootstrap,handoff=handoff,
        handoff_ref=handoff_ref,preflight=preflight,uid=os.geteuid())
    source_reader=engine.SourceReaderV2(inventory,files=files,parent_before=before,parent_before_ref=before_ref,owner_evidence=evidence)
    raw=launch.private_bytes(root/'controller-launch.json',root,deadline=deadline);value=store._json(raw)
    value=launch.validate_launch_v2(value,expected_epoch=expected_epoch,root=root,
        binding=go['binding'],source_reader=source_reader)
    p.require(value['parent_before']==go['parent_before']
        and value['execution_inventory']==go['execution_inventory'],'BINDING')
    p.require(value['pid']==os.getpid() and value['pgid']==os.getpgrp(),'IDENTITY')
    p.require(list(sys.orig_argv)==launch.canonical_argv_v2(root,expected_epoch=expected_epoch,
        broker=value['broker']) and dict(os.environ)==launch.clean_env(),'SOURCE')
    names=set();entries=iter(root.iterdir())
    while True:
        p.read_budget(deadline)
        try:names.add(next(entries).name)
        except StopIteration:break
        p.require(len(names)<=len(launch.PRECREATED),'LIMIT')
    p.require(names==launch.PRECREATED,'PATH')
    p.require(not (root/'home').exists() and not (root/'home').is_symlink(),'PATH')
    expected={'profile.json':p.canonical(f.fixed_profile().record()),
        'manifest.json':source_reader(f.SOURCE_FILES[2]),
        'present-program.json':source_reader(launch.present.PROGRAM_PATH),
        'native-network.sb':launch.e.policy(root),'controller.stdout':b'','controller.stderr':b''}
    for name,data in expected.items():p.require(launch.private_bytes(root/name,root,deadline=deadline)==data,'HASH')
    client=broker.ClientV2(root=root,binding=value['binding'],hashes=value['source_files'],
        meta=value['broker'],expected_epoch=expected_epoch,source_reader=source_reader)
    p.read_budget(deadline);result=AdmittedLaunchV2(root,raw,source_reader,client);identity=id(result)
    _ADMITTED[identity]=weakref.ref(result,lambda _:_ADMITTED.pop(identity,None));return result


class ControllerV2:
    def __init__(self,runtime,*,admission):
        import witness_root_runtime_v2 as factory
        validate_admission(admission);factory.validate_runtime(runtime,admission=admission)
        self.runtime,self.admission,self.root=runtime,admission,admission.root
        self.epoch,self.binding=admission.epoch,admission.binding
        self.hashes,self.source=admission.source_hashes,admission.binding['source']
        self.source_reader=admission.source_reader;self.deadline=runtime.context.deadline
        self.executor=admission.broker.execute;self.refs={};self.captures={};self.phases=[]
        self.resources=None;self.gateway=None;self.ledger=p.digest(b'');self.window=None
        self.original=runtime.context.observer;self.original_before=runtime.context.expected['observation']

    def _guard(self):
        self.runtime.context.guard()
        if self.resources is not None:self.runtime.context.checkpoint(self.resources)
        p.require(time.monotonic()<self.deadline,'LIMIT')

    def options(self):
        return dict(expected_epoch=self.epoch,root=self.root,binding=self.binding,
            source_hashes=self.hashes,deadline=self.deadline,ledger=self.ledger,
            source_reader=self.source_reader,executor=self.executor)

    def _phase(self,phase,direction,reference,*,migrations=(),catalogs=(),jobs=()):
        receipt=p.decode(capture.reader(self.root,deadline=self.deadline)(reference),'CommandReceiptV2')
        p.require(receipt['epoch']==self.epoch,'BINDING');p.validate_binding(receipt['binding'],self.binding)
        value=p.validate_record('Phase',dict(id=phase,direction=direction,migrations=list(migrations),
            input=receipt['stdin'],command=reference,catalogs=list(catalogs),jobs=list(jobs)))
        self.phases.append(p.write_new(self.root,'phase-record:'+str(len(self.phases)+1),p.canonical(value)))

    def _capture(self,stage,target,resources):
        self._guard();result=capture.capture_v2(stage,target=target,resources=resources,
            expected_server=getattr(self,'server',None),**self.options())
        self.captures[stage]=result
        self._phase(capture.phase_for(stage),'READBACK',result.record['command_receipt'],catalogs=[result.reference])
        if stage=='I0':self.server=p.decode(capture.reader(self.root,deadline=self.deadline)(result.record['raw_catalog']),'RawCatalog')['server']
        if stage in ('I0','W123'):
            import witness_compare as compare
            import witness_semantic as semantic
            model=compare.normalize_v2(capture.reader(self.root,deadline=self.deadline)(result.record['raw_catalog']),
                binding=self.binding,expected_server=self.server,deadline=self.deadline)
            try:semantic.validate_catalog_v2(model,binding=self.binding)
            finally:semantic.release_catalog_v2(model)
        self._guard();return result

    def _original(self,stage):
        import witness_epoch as epoch
        self._guard();spec=self.original.preservation_spec()
        if self.epoch=='prefixture':spec=dict(version=2,epoch='prefixture',original=spec)
        spec=epoch.validate_spec(spec,expected_epoch=self.epoch)
        p.require(spec==self.runtime.context.expected['preservation'],'BINDING')
        values,reference=capture.preservation_v2(stage,spec=spec,target=self.installed,**self.options())
        self._phase(stage,'READBACK',reference)
        if stage=='I0':
            self.preserved=values
            if self.epoch=='ready':self.window=self.original.begin_window(values)
        else:
            if self.epoch=='ready':self.original.finish_window(self.window,values);self.window=None
            epoch.compare_results_for_source(self.preserved,values,spec=spec,
                expected_epoch=self.epoch,source_reader=self.source_reader)
        snapshot=self._capture(stage,self.installed,self.original_before['identities'])
        return p.validate_record('OriginalSnapshotV2',dict(version=2,epoch=self.epoch,binding=self.binding,
            stage=stage,recipe=spec,preservation=reference,identity=self.installed_identity,
            catalog=snapshot.reference,observation=self.original_before))

    def _mutation(self,phase):
        self._guard();request=process.request_v2(expected_epoch=self.epoch,binding=self.binding,
            root=self.root,mode='mutation',phase_id=phase,source_hashes=self.hashes,target=self.target.system_identifier)
        plan=process.compile_request_v2(request,expected_epoch=self.epoch,reader=self.source_reader)
        value,ref=self.executor(request,root=self.root,prefix='phase:'+phase,
            attempt_deadline=self.deadline,ledger_sha256=self.ledger)
        capture.success_v2(value,ref,expected_epoch=self.epoch,root=self.root,binding=self.binding,
            plan=plan,phase=phase,command_id='witness-migration',ledger=self.ledger)
        path=commands.MUTATIONS[phase];direction='DOWN' if phase.startswith('D1_') or '_D_' in phase else 'UP'
        self._phase(phase,direction,ref,migrations=[dict(path=path,sha256=self.hashes[path])])
        self._capture('W_'+phase,self.target,self.resources)
        if phase in v1.BOUNDARIES:self._capture(v1.BOUNDARIES[phase],self.target,self.resources)

    def _history(self,phase):
        self._guard();value,reference=capture.history_v2(phase,target=self.target,**self.options())
        self._phase(phase,'READBACK',reference);self._guard();return value['history']

    def run(self):
        with v1.Cancellation() as cancelled:return self._run(cancelled)

    def _run(self,cancelled):
        context=self.runtime.context;status='FAIL';failure=None;started_ns=time.time_ns()
        try:
            self._guard();v1.validate_preflight(context.check_preflight())
            self.refs['profile']={'path':str(self.root/p.ARTIFACT_NAMES['profile']),
                'sha256':p.digest(p.canonical(f.fixed_profile().record()))}
            self.refs['legacy_provenance']=context.legacy_ref
            self.refs['protected_before']=p.write_new(self.root,'protected-before',p.canonical(self.original_before['protected']))
            bound=bootstrap.stage(root=self.root,binding=self.binding,reader=self.source_reader,attempt_started_ns=started_ns)
            self.installed,ref=capture.identity_v2(installed=True,**self.options())
            self.installed_identity=ref;self._phase('INSTALLED_IDENTITY','READBACK',ref)
            before=self._original('I0');self.refs['installed_before']=p.write_new(self.root,'installed-before',p.canonical(before))
            network=context.network();v1.validate_network(network,context.protected)
            options=dict(root=self.root,binding=self.binding,expected_epoch=self.epoch,
                native_policy=self.admission.launch['native_policy'],creation_label=context.before['creation_label'],ctx=context.ctx)
            retainer=bootstrap.RetainerV2(**options)
            self.gateway=bootstrap.GatewaySessionV2(**options,protected=context.protected,
                upstream=context.upstream,retainer=retainer)
            self.gateway.start();staged_before=bootstrap.staged_capture(root=self.root,foundation=bound['foundation'],side='before')
            self._guard();request=process.request_v2(expected_epoch=self.epoch,binding=self.binding,root=self.root,
                mode='native',phase_id='FOUNDATION123',source_hashes=self.hashes)
            plan=process.compile_request_v2(request,expected_epoch=self.epoch,reader=self.source_reader)
            value,ref=self.executor(request,root=self.root,prefix='phase:FOUNDATION123',
                attempt_deadline=self.deadline,ledger_sha256=retainer.digest)
            staged_after=bootstrap.staged_capture(root=self.root,foundation=bound['foundation'],side='after')
            p.require(all(a['sha256']==b['sha256'] for a,b in zip(staged_before,staged_after)),'HASH')
            result=self.gateway.finish();self.gateway=None
            self.resources,gateway_ref,jobs=retainer.finish(result,protected=context.protected)
            self.refs['gateway']=gateway_ref;self.ledger=retainer.digest()
            capture.success_v2(value,ref,expected_epoch=self.epoch,root=self.root,binding=self.binding,
                plan=plan,phase='FOUNDATION123',command_id='native-bootstrap',ledger=self.ledger)
            p.require(self.resources['network']==network['id'],'IDENTITY')
            self._phase('FOUNDATION123','FOUNDATION',ref,migrations=bound['foundation'],jobs=jobs)
            self.admission.broker.creation_checkpoint(attempt_deadline=self.deadline)
            self._guard();self.target,ref=capture.identity_v2(installed=False,**self.options())
            p.require(self.target!=self.installed,'IDENTITY');self._phase('BOOTSTRAP_IDENTITY','READBACK',ref)
            self.refs['resources']=p.write_new(self.root,'resources',p.canonical(dict(version=2,epoch=self.epoch,
                binding=self.binding,ids=self.resources,target_identity=ref,installed_identity=self.installed_identity,
                source_pins=self.hashes,staged_foundation=[dict(row,before=a,after=b)
                    for row,a,b in zip(bound['foundation'],staged_before,staged_after)])))
            self._capture('W123',self.target,self.resources);history=self._history('FOUNDATION_HISTORY')
            for phase in v1.STANDARD:self._mutation(phase)
            self._capture('W168_U2_READBACK',self.target,self.resources)
            for phase in p.PRESENT_PHASE_IDS:self._mutation(phase)
            self._capture('W_PRESENT_READBACK',self.target,self.resources)
            p.require(p.canonical(history)==p.canonical(self._history('FINAL_HISTORY')),'HASH')
            after=self._original('I1');self.refs['installed_after']=p.write_new(self.root,'installed-after',p.canonical(after))
            self._guard();comparison,rehearsal=context.compare(self.captures,self.phases,self.binding,self.root,
                resources=self.resources,installed_target=self.installed,witness_target=self.target,ledger=self.ledger)
            self.refs.update(comparison=comparison,rehearsal_catalog=rehearsal)
            self._guard();self.refs['shutdown']=context.shutdown(self.resources)
            context.guard();self.refs['protected_after']=p.write_new(self.root,'protected-after',p.canonical(self.original_before['protected']))
            status='CAPTURED'
        except BaseException as error:failure=type(error).__name__
        finally:
            cancelled.cleaning=True
            if self.gateway is not None:
                try:self.gateway.finish()
                except BaseException:pass
        if cancelled.received:status='FAIL';failure='ControlledStop'
        result=dict(version=2,epoch=self.epoch,binding=self.binding,status=status,complete=False,
            phases=self.phases,captures={k:v.reference for k,v in self.captures.items()},references=self.refs,failure=failure)
        if self.root.is_dir():p.write_new(self.root,'controller-result',p.canonical(result))
        return result
