"""Synthetic original journal/seed/confirmation bytes; production parsers only."""
import base64
from copy import deepcopy
import importlib.util
import json
from pathlib import Path
import fixture_completion_v2 as core
import fixture_completion_v2_capture as capture
import fixture_completion_v2_contract as contract
import fixture_completion_v2_root as root
import witness_commands as commands
import witness_admission
import witness_original as original
import witness_protocol as p
import witness_ready_test_data as public
from witness_ready_types_test_data import put,CATALOG


def initial(identities):
    """Actual Source dependency/seed bytes plus six explicitly synthetic users."""
    c=original.completion_module();e=public.example();state=json.loads(e['original_raw'])
    deps=c.f.source_dependencies();state['sourceDependencies']={**deps,c.CHANGED:'0'*64}
    state['seedSha256']=p.digest(c.f.p.regular(c.f.SEED))
    state['binding']=p.digest(c.f.encoded(identities));raw=p.canonical(state)
    spec=deepcopy(e['expected']['original']);spec['journal_sha256']=p.digest(raw)
    spec['identities_sha256']=p.digest(p.canonical(identities));spec['expected']['public_schema_sha256']=p.digest(CATALOG)
    c.original_state(raw,{'identities':identities},deps)
    return state,raw,spec


def registry(state):
    # This public fixture creates identifiers only. It never invokes its tests,
    # Auth, SQL or controller. The real validator is called on the result below.
    path=Path(__file__).resolve().parents[1]/'next-ten-fixture.test.py'
    spec=importlib.util.spec_from_file_location('ready_public_registry',path)
    module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
    value=module.ready()['registry'];value['runId']=state['runId']
    for role,user in state['users'].items():value['roles'][role]['actorUserId']=user['id']
    value['actorUserId']=state['users']['permitted']['id']
    original.completion_module().f.validate_registry(value,state)
    return value


def command(values,*,folder,stage,body,result,expected,target,at):
    directory=folder/stage;input_ref=put(values,directory/'input.sql',body)
    launch=dict(version=2,stage=stage,source=expected['source'],target=target.system_identifier,
        prerequisites_sha256=p.digest(p.canonical(expected)),argv=list(capture.ARGV),
        environment='fixed-local-synthetic-postgres-v1',input=input_ref,pid=12345,pgid=12345,started_at=at)
    record=dict(version=2,kind='next-ten-completion-sql',stage=stage,source=expected['source'],
        target=target.system_identifier,prerequisites_sha256=launch['prerequisites_sha256'],argv=list(capture.ARGV),
        started_at=at,completed_at=at,pid=12345,pgid=12345,actual_exit=0,reaped=True,
        cleanup_required=False,timed_out=False,cancelled=False,failure=None,
        launch=put(values,directory/'launch.json',launch),input=input_ref,
        stdout=put(values,directory/'stdout.private',b'NEXT_TEN_FIXTURE='+base64.b64encode(p.canonical(result))+b'\n'),
        stderr=put(values,directory/'stderr.private',b''),result_sha256=p.digest(p.canonical(result)))
    return put(values,directory/'receipt.json',record)


def confirmed(values,*,state,original_raw,expected,target):
    folder=root.root_path();selected=registry(state);before=public.snapshot();after=public.snapshot(business=1)
    for snapshot in (before,after):snapshot['public_schema_sha256']=p.digest(CATALOG)
    ready=deepcopy(state);ready.update(phase='ready',registry=selected);ready_raw=p.canonical(ready)
    value=dict(version=2,kind=contract.KIND,phase='confirmed',project=witness_admission.PROJECT,run_id=state['runId'],
        prerequisites=deepcopy(expected),completion_sources=expected['completion_sources'],
        original_journal_sha256=p.digest(original_raw),ready_journal_sha256=p.digest(ready_raw),
        registry_sha256=p.digest(p.canonical(selected)),snapshots=[before,after],stages=[])
    put(values,folder/'original.private',original_raw)
    for i,stage in enumerate(contract.STAGES):
        result={'empty-readback':{'unchanged':True},'identity-before':before,'canonical-seed':selected,
            'authority-validation':{'validated':True},'ready-readback':after}[stage]
        body=core.compile_stage(stage,state,expected['original'],selected if stage=='authority-validation' else None,target)
        ref=command(values,folder=folder,stage=stage,body=body,result=result,expected=expected,target=target,
            at=f'2026-10-16T00:00:{i:02d}+00:00')
        value['stages'].append(dict(name=stage,input_sha256=p.digest(body),
            result_sha256=p.digest(p.canonical(result)),command=ref))
    ref=put(values,folder/'confirmed.json',value)
    return value,ref,ready_raw
