"""Full Source model driver: real authority/validators and owned process waits.

Controller, SQL/native effects, daemon and staged filesystem observations are
explicit external synthetic models. This NEVER claims ControllerV2.run, Native,
actual SQL, actual staged workdir, or product completion. It supplies no success
validator replacement or live-cap constructor.
"""
from contextlib import contextmanager
from copy import deepcopy
from datetime import datetime,timezone
import base64
import json
from pathlib import Path
import subprocess
import sys
from unittest.mock import patch
import witness_protocol as p
import witness_broker_program as program
import witness_capture as capture
import witness_commands as commands
import witness_epoch as epoch
import witness_profile as profile
import witness_launch as launch
import witness_launch_process as outer
import witness_parent_launch as parent_launch
import witness_parent_store as store
import witness_disposal_state as state
import witness_shutdown as shutdown
import witness_process as process
import witness_root_compare_v2 as comparison
import witness_proof_v2 as proof
import witness_legacy as legacy
from witness_owner_preparation_test_data import _put
import witness_owner_broker_test_data as broker_data


def stamp():return datetime.now(timezone.utc).isoformat()


@contextmanager
def _stop_model(fixture,resources):
    """Only the exact Source-owned stop CLI is replaced by an actual fake child."""
    parent=fixture.parent;responses=fixture.daemon_responses
    path=fixture.fixture.base/'.tmp/fake-stop.py'
    _put(path,("print("+repr(resources['db_container'])+")\n").encode())
    host=subprocess.Popen;real=fixture.actual_popen
    class FixedStop(host):
        def __init__(self,argv,**kwargs):
            if tuple(argv)==shutdown.stop_argv(resources):
                p.require(kwargs['cwd']==fixture.fixture.base and kwargs['env']==shutdown.stop_env()
                    and kwargs['start_new_session'] is True,'BINDING')
                real.__init__(self,(launch.PYTHON,'-I','-B',str(path)),**kwargs)
                fixture.stop_children.append(self)
            else:super().__init__(argv,**kwargs)
    with patch.object(subprocess,'Popen',FixedStop):yield
    p.require(len(fixture.stop_children)==1,'IDENTITY')
    for child in fixture.stop_children:p.require(child.wait(timeout=0)==0 and process._group_absent(child.pid),'IDENTITY')


def _shutdown(fixture,resources):
    parent=fixture.parent;parent.guard();raw=fixture.daemon_responses['/containers/'+resources['db_container']+'/json']
    before=shutdown.projection_v2(raw,resources=resources,expected_epoch=parent.epoch,
        native_policy=parent.native_policy,creation_label=parent.creation_label)
    protected=parent.expected_installed['protected']
    before_ref=p.write_new(parent.root,'shutdown:protected-before',p.canonical(protected))
    fixture.stop_children=[]
    with _stop_model(fixture,resources):cmd,output=shutdown._stop(resources,deadline=min(parent.deadline,__import__('time').monotonic()+40))
    for name in ('stdout','stderr'):cmd[name]=p.write_new(parent.root,'shutdown:'+name,bytes(output[name]))
    # This is the modeled daemon response to that actually waited fake stop.
    raw['State'].update(Running=False,Status='exited',Pid=0,FinishedAt=cmd['completed_at'])
    after=shutdown.projection_v2(raw,resources=resources,expected_epoch=parent.epoch,
        native_policy=parent.native_policy,creation_label=parent.creation_label)
    state.lifecycle(raw,running=False);parent.guard()
    actual=parent._observer.observe()['protected'];p.require(actual==protected,'IDENTITY')
    after_ref=p.write_new(parent.root,'shutdown:protected-after',p.canonical(actual))
    value=dict(version=1,binding=parent.binding,resources=resources,before=before,after=after,command=cmd,
        protected_before=before_ref,protected_after=after_ref)
    shutdown.validate_shutdown(value,binding=parent.binding,resources=resources,protected=protected,
        reader=lambda ref:p.read_ref(ref,root=parent.root,limit=p.MAX_BYTES,deadline=parent.deadline),
        not_before=cmd['started_at'],not_after=cmd['completed_at'])
    return p.write_new(parent.root,'shutdown',p.canonical(value))


def application(fixture,*,staged=False):
    """Same genuine prepared P through full219, standalone full replay and publish.

    O must concurrently run actual Source observe_publication. The fixed caller
    supplies only its genuine prepared Parent and the finite external IO model.
    """
    parent=fixture.parent;parent.guard();root=parent.root;binding=parent.binding
    with broker_data.native_checkpoint_context(fixture,staged=staged) as observed:
        model=observed.model;resources=model.resources;phases=[];captures={'I0':observed.catalog}
        spec=parent.expected_installed['preservation'];original_results={'I0':observed.preserved}
        outputs={mode+'/'+phase:base64.b64encode(model.read(model.commands[prefix][1]['stdout'])).decode('ascii')
            for mode,phase,prefix,_ in program.program()}
        p.require(len(outputs)==219,'SOURCE');_put(fixture.fixture.base/'.tmp/command-outputs.json',p.canonical(outputs))
        def write(name,value):return p.write_new(root,name,p.canonical(value))
        def phase_row(request,receipt,ref,*,catalogs=()):
            selected=model.mutations.get(request['phase_id']) if request['mode'] in ('native','mutation') else None
            value=p.validate_record('Phase',dict(id=request['phase_id'],direction=selected[0] if selected else 'READBACK',
                migrations=selected[1] if selected else [],input=receipt['stdin'],command=ref,catalogs=list(catalogs),
                jobs=jobs if request['mode']=='native' else []))
            phases.append(write('phase-record:'+str(len(phases)+1),value))
        gateway_ref=dict(path=str(root/p.ARTIFACT_NAMES['gateway']),sha256=p.digest(launch.private_bytes(root/p.ARTIFACT_NAMES['gateway'],root,deadline=parent.deadline)))
        gateway=store._json(p.read_ref(gateway_ref,root=root,limit=p.MAX_BYTES,deadline=parent.deadline));jobs=gateway['jobs']
        for index,(request,receipt,ref) in enumerate(observed.receipts):
            phase_row(request,receipt,ref,catalogs=[observed.catalog.reference] if index==2 else [])
        protected_before=write('protected-before',parent.expected_installed['protected'])
        originals={}
        def original(stage,cat,preservation_ref):
            value=p.validate_record('OriginalSnapshotV2',dict(version=2,epoch=parent.epoch,binding=binding,
                stage=stage,recipe=spec,preservation=preservation_ref,identity=observed.reference,
                catalog=cat.reference,observation=parent.expected_installed['observation']))
            return write('installed-before' if stage=='I0' else 'installed-after',value)
        originals['I0']=original('I0',observed.catalog,observed.preservation_ref)
        staged_rows=[]
        for index,row in enumerate(model.inventory['foundation'],1):
            raw=parent.source_reader(row['path'],deadline=parent.deadline)
            # The new staged driver uses actual Source stage/readback calls.
            # Old publication35's explicitly modeled path remains reproducible.
            before=(observed.staged_before[index-1] if staged else
                p.write_new(root,'staged:before:'+str(index),raw))
            after=(observed.staged_after[index-1] if staged else
                p.write_new(root,'staged:after:'+str(index),raw))
            staged_rows.append(dict(row,before=before,after=after))
        resource_ref=write('resources',dict(version=2,epoch=parent.epoch,binding=binding,ids=resources,
            target_identity=observed.identity_ref,installed_identity=observed.reference,
            source_pins=observed.broker.hashes,staged_foundation=staged_rows))
        server=p.decode(p.read_ref(observed.catalog.record['raw_catalog'],root=root,limit=p.MAX_BYTES,deadline=parent.deadline),'RawCatalog')['server']
        history=[];preservation_ref=None
        for mode,phase,prefix,target in program.program()[5:]:
            parent.guard();ledger=observed.broker.digest();selected=observed.broker.targets[target] if target else None
            options=dict(expected_epoch=parent.epoch,root=root,binding=binding,source_hashes=observed.broker.hashes,
                deadline=parent.deadline,ledger=ledger,source_reader=parent.source_reader,executor=observed.execute)
            if mode.endswith('catalog'):
                stage=prefix[8:];item=capture.capture_v2(stage,target=selected,
                    resources=parent.expected_installed['identities'] if mode.startswith('installed') else resources,
                    expected_server=server,**options)
                captures[stage]=item;phase_row(*observed.receipts[-1],catalogs=[item.reference])
                if stage=='I1':originals[stage]=original(stage,item,preservation_ref)
            elif mode=='installed_preservation':
                result,preservation_ref=capture.preservation_v2(phase,spec=spec,target=selected,**options)
                original_results[phase]=result;epoch.compare_results_for_source(original_results['I0'],result,
                    spec=spec,expected_epoch=parent.epoch,source_reader=parent.source_reader)
                phase_row(*observed.receipts[-1])
            elif mode=='history':
                result,_=capture.history_v2(phase,target=selected,**options);history.append(result['history'])
                phase_row(*observed.receipts[-1])
            else:
                p.require(mode=='mutation','SOURCE')
                request=process.request_v2(expected_epoch=parent.epoch,binding=binding,root=root,mode=mode,
                    phase_id=phase,source_hashes=observed.broker.hashes,target=selected.system_identifier)
                observed.execute(request,root=root,prefix=prefix,attempt_deadline=parent.deadline,ledger_sha256=ledger)
                phase_row(*observed.receipts[-1])
        p.require(len(captures)==111 and len(phases)==219 and observed.broker.seq==219 and len(history)==2,'SOURCE')
        p.require(p.canonical(history[0])==p.canonical(history[1]),'HASH')
        parent.guard();comparison_ref,wrapper_ref=comparison.recompute_v2(captures,phases,binding,root,
            source_reader=parent.source_reader,expected_epoch=parent.epoch,deadline=parent.deadline,
            resources=resources,installed_target=observed.broker.targets['installed'],
            witness_target=observed.broker.targets['witness'],ledger=observed.broker.digest())
        stopped=_shutdown(fixture,resources);protected_after=write('protected-after',parent.expected_installed['protected'])
        legacy_ref,expected=legacy.write_legacy(root,source_reader=parent.source_reader,deadline=parent.deadline)
        p.require(expected==parent.expected_legacy,'SOURCE')
        references=dict(profile=dict(path=str(root/p.ARTIFACT_NAMES['profile']),sha256=p.digest(p.canonical(profile.fixed_profile().record()))),
            protected_before=protected_before,protected_after=protected_after,installed_before=originals['I0'],installed_after=originals['I1'],
            resources=resource_ref,gateway=gateway_ref,comparison=comparison_ref,shutdown=stopped,
            rehearsal_catalog=wrapper_ref,legacy_provenance=legacy_ref)
        write('controller-result',dict(version=2,epoch=parent.epoch,binding=binding,status='CAPTURED',complete=False,
            phases=phases,captures={key:value.reference for key,value in captures.items()},references=references,failure=None))
        observed.controller.stdin.close()
        waited=outer.collect(observed.controller,root=root,deadline=parent.deadline,cancelled=[False],broker_parent=observed.broker)
        p.require(waited['reaped'] is True and waited['actual_exit']==0,'IDENTITY')
        wait=dict(version=2,epoch=parent.epoch,binding=binding,launch=observed.launch_ref,pid=observed.controller.pid,
            pgid=observed.controller.pid,actual_exit=waited['actual_exit'],started_at=observed.started_at,completed_at=stamp(),
            reaped=waited['reaped'],timed_out=waited['timed_out'],cancelled=waited['cancelled'],workers=waited['workers'],
            all_worker_groups_absent=waited['all_worker_groups_absent'],cleanup_status=waited['cleanup_status'],
            **{name:dict(path=str(root/('controller.'+name)),sha256=p.digest(launch.private_bytes(root/('controller.'+name),root,deadline=parent.deadline))) for name in ('stdout','stderr')})
        wait_ref=write('controller-exit',wait)
        launch.validate_wait_v2(wait,expected_epoch=parent.epoch,launch=observed.launch,launch_ref=observed.launch_ref,
            reader=lambda ref:p.read_ref(ref,root=root,limit=p.MAX_BYTES,deadline=parent.deadline),source_reader=parent.source_reader)
        index,refs=parent_launch._index(parent,launch_ref=observed.launch_ref,wait_ref=wait_ref,wait=wait)
        record=proof.assemble_v2(index,rehearsal_catalog_ref=refs['rehearsal_catalog'],legacy_ref=refs['legacy_provenance'],
            root=root,expected_source=parent.expected_source,expected_installed=parent.expected_installed,
            expected_legacy=parent.expected_legacy,source_reader=parent.source_reader,expected_epoch=parent.epoch,deadline=parent.deadline)
        write('conformance',record)
        result=parent.publish() # mandatory real full219/111 replay then genuine O notice/ACK
        parent.guard();accepted=__import__('witness_owner_publication').validate_accepted(parent._owner_runtime._accepted_ack,parent=parent)
        return dict(kind='synthetic-genuine-owner-parent-published',published=parent.published_ref,
            before=parent.before_ref,record_sha256=p.digest(p.canonical(record)),coverage=result['coverage'],
            captures=len(captures),actual_worker_waits=len(waited['workers']),phase=parent._phase,
            accepted_ack_type=type(accepted).__name__,stopped=stopped)


def application_and_dispose(fixture):
    """Genuine P stages only; daemon/SQL/controller effects remain modeled."""
    import witness_disposal_stages as stages
    import witness_owner_backup_io_test_data as backing
    import witness_owner_disposal_test_data as wire
    with backing.backup_namespace(fixture.fixture):
        published=application(fixture,staged=True)
        bound=fixture.parent.disposal_deadline
        with wire.disposal_wire(fixture) as external:
            admission=stages.begin_capture(fixture.parent)
            ready=stages.capture_all(admission)
            stages.validate_disposal(ready)
            outcome=stages.dispose(ready)
            p.require(external['gone']=={'container','volume','network'},'IDENTITY')
        p.read_budget(bound)
        return {**published,'kind':'synthetic-genuine-owner-parent-committed',
            'phase':fixture.parent._phase,'completion':outcome,'resources':external['resources'],
            'effect_deadline':bound}
