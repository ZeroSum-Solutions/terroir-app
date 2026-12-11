"""Fixed read-only identity/catalog/preservation captures; no import-time IO."""
from dataclasses import dataclass, field
from pathlib import Path
import witness_protocol as p
import witness_profile as f
import witness_commands as c
import witness_process as process
import witness_receipts as receipts
import witness_pg17 as pg

SOURCE_FILES = ('scripts/local/next-ten/witness_capture.py',)
BOUNDARIES = {'I0':'I0', 'I1':'I1', 'W123':'FOUNDATION123', 'W163':'UP12',
              'W168_U1':'UP5', 'W163_D5':'DOWN5', 'W123_D12':'DOWN12',
              'W168_U2':'REAPPLY5', 'W168_U2_READBACK':'FINAL_READBACK',
              'W_PRESENT_READBACK':'PRESENT_READBACK'}


@dataclass(frozen=True, repr=False)
class Capture:
    reference: dict
    record: dict
    raw: bytes = field(repr=False)
    receipt: dict


@dataclass(frozen=True, repr=False)
class CaptureV2:
    """Ref-only result: actual raw bytes remain exclusively in retained artifacts."""
    reference: dict
    record: dict
    receipt: dict


def phase_for(stage):
    p.enum(stage, p.STAGES)
    phase = BOUNDARIES.get(stage, stage[2:] if stage.startswith('W_') else '')
    p.enum(phase, p.PHASE_IDS); return phase


def reader(root,*,deadline=None):
    return lambda reference:p.read_ref(reference,root=root,limit=p.MAX_BYTES,**({} if deadline is None else dict(deadline=deadline)))


def success(value, reference, *, root, binding, plan, phase, command_id, ledger):
    p.require(p.decode(reader(root)(reference), 'CommandReceipt') == value, 'HASH')
    receipts.successful_command(value, binding=binding, phase_id=phase,
        command_id=command_id, argv=plan.argv, stdin=plan.stdin, reader=reader(root),
        ledger_sha256=ledger, not_before=value['started_at'], not_after=value['completed_at'], seconds=plan.seconds)


def success_v2(value, reference, *, expected_epoch, root, binding, plan, phase, command_id, ledger,deadline=None):
    p.enum(expected_epoch, ('prefixture','ready'))
    p.require(p.decode(reader(root,deadline=deadline)(reference), 'CommandReceiptV2') == value, 'HASH')
    return receipts.successful_command_v2(value, expected_epoch=expected_epoch,
        binding=binding, phase_id=phase, command_id=command_id, argv=plan.argv,
        stdin=plan.stdin, reader=reader(root,deadline=deadline), ledger_sha256=ledger,
        not_before=value['started_at'], not_after=value['completed_at'], seconds=plan.seconds)


def identity(*, installed, root, binding, source_hashes, deadline, ledger, executor=process.execute):
    p.require(type(installed) is bool, 'TYPE')
    mode = 'installed_identity' if installed else 'identity'
    phase = 'INSTALLED_IDENTITY' if installed else 'BOOTSTRAP_IDENTITY'
    request = process.request(binding=binding, root=root, mode=mode, phase_id=phase, source_hashes=source_hashes)
    plan = process.compile_request(request)
    value, ref = executor(request, root=root, prefix='phase:' + phase, attempt_deadline=deadline, ledger_sha256=ledger)
    success(value, ref, root=root, binding=binding, plan=plan, phase=phase, command_id=process.COMMAND_IDS[mode], ledger=ledger)
    return c.identity_result(reader(root)(value['stdout'])), ref


def capture(stage, *, target, resources, root, binding, source_hashes, deadline,
            ledger, expected_server=None, executor=process.execute):
    phase = phase_for(stage); installed = stage in ('I0', 'I1')
    if installed: p.json_value(resources)
    else: p.validate_record('ResourceIds', resources)
    mode = 'installed_catalog' if installed else 'catalog'
    request = process.request(binding=binding, root=root, mode=mode, phase_id=phase,
                              source_hashes=source_hashes, target=target.system_identifier)
    plan = process.compile_request(request)
    value, ref = executor(request, root=root, prefix='capture:' + stage, attempt_deadline=deadline, ledger_sha256=ledger)
    success(value, ref, root=root, binding=binding, plan=plan, phase=phase, command_id=process.COMMAND_IDS[mode], ledger=ledger)
    raw = reader(root)(value['stdout']); decoded = p.decode(raw, 'RawCatalog')
    if expected_server is None:
        p.require(stage == 'I0', 'PROFILE'); expected_server = decoded['server']
    pg.validate_raw(decoded, expected_server=expected_server)
    record = dict(version=1, binding=binding, cluster='installed' if installed else 'witness',
        stage=stage, resources=resources, query_sha256=source_hashes[c.CATALOG],
        field_manifest_sha256=p.digest(p.canonical(list(pg.field_manifest()))),
        raw_catalog=value['stdout'], command_receipt=ref)
    record = p.validate_record('CatalogCapture', record)
    return Capture(p.write_new(root, 'capture:' + stage, p.canonical(record)), record, raw, value)


def preservation(stage, *, spec, target, root, binding, source_hashes, deadline, ledger, executor=process.execute):
    import witness_original as original
    p.enum(stage, ('I0', 'I1')); spec = original.validate_spec(spec)
    request = process.request(binding=binding, root=root, mode='installed_preservation', phase_id=stage,
                              source_hashes=source_hashes, target=target.system_identifier, preservation=spec)
    plan = process.compile_request(request)
    value, ref = executor(request, root=root, prefix='capture:' + stage + ':preservation', attempt_deadline=deadline, ledger_sha256=ledger)
    success(value, ref, root=root, binding=binding, plan=plan, phase=stage,
            command_id=process.COMMAND_IDS['installed_preservation'], ledger=ledger)
    return original.preservation_result(reader(root)(value['stdout']), spec=spec), ref


def history(phase, *, target, root, binding, source_hashes, deadline, ledger, executor=process.execute):
    p.enum(phase, ('FOUNDATION_HISTORY', 'FINAL_HISTORY'))
    request=process.request(binding=binding,root=root,mode='history',phase_id=phase,
        source_hashes=source_hashes,target=target.system_identifier)
    plan=process.compile_request(request)
    value,ref=executor(request,root=root,prefix='phase:'+phase,attempt_deadline=deadline,ledger_sha256=ledger)
    success(value,ref,root=root,binding=binding,plan=plan,phase=phase,command_id='witness-history',ledger=ledger)
    return c.history_result(reader(root)(value['stdout'])),ref


def _command_v2(*, mode, phase, prefix, expected_epoch, root, binding, source_hashes,
                deadline, ledger, source_reader, executor, target=None, spec=None):
    """The trusted caller selects epoch/executor; no request field chooses a route."""
    request=process.request_v2(expected_epoch=expected_epoch,binding=binding,root=root,
        mode=mode,phase_id=phase,source_hashes=source_hashes,
        target=None if target is None else target.system_identifier,preservation=spec)
    plan=process.compile_request_v2(request,expected_epoch=expected_epoch,reader=source_reader)
    value,reference=executor(request,root=root,prefix=prefix,
        attempt_deadline=deadline,ledger_sha256=ledger)
    success_v2(value,reference,expected_epoch=expected_epoch,root=root,binding=binding,
        plan=plan,phase=phase,command_id=process.COMMAND_IDS[mode],ledger=ledger,deadline=deadline)
    return value,reference


def identity_v2(*, installed, expected_epoch, root, binding, source_hashes,
                deadline, ledger, source_reader, executor):
    p.require(type(installed) is bool,'TYPE')
    phase='INSTALLED_IDENTITY' if installed else 'BOOTSTRAP_IDENTITY'
    value,reference=_command_v2(mode='installed_identity' if installed else 'identity',
        phase=phase,prefix='phase:'+phase,expected_epoch=expected_epoch,root=root,
        binding=binding,source_hashes=source_hashes,deadline=deadline,ledger=ledger,
        source_reader=source_reader,executor=executor)
    return c.identity_result(reader(root,deadline=deadline)(value['stdout'])),reference


def capture_v2(stage, *, expected_epoch, target, resources, root, binding,
               source_hashes, deadline, ledger, source_reader, executor,
               expected_server=None):
    phase=phase_for(stage);installed=stage in ('I0','I1')
    if installed:p.json_value(resources)
    else:p.validate_record('ResourceIds',resources)
    value,reference=_command_v2(mode='installed_catalog' if installed else 'catalog',
        phase=phase,prefix='capture:'+stage,expected_epoch=expected_epoch,root=root,
        binding=binding,source_hashes=source_hashes,deadline=deadline,ledger=ledger,
        source_reader=source_reader,executor=executor,target=target)
    raw=reader(root,deadline=deadline)(value['stdout']);decoded=p.decode(raw,'RawCatalog')
    if expected_server is None:
        p.require(stage=='I0','PROFILE');expected_server=decoded['server']
    pg.validate_raw(decoded,expected_server=expected_server)
    record=p.validate_record('CatalogCaptureV2',dict(version=2,epoch=expected_epoch,
        binding=binding,cluster='installed' if installed else 'witness',stage=stage,
        resources=resources,query_sha256=source_hashes[c.CATALOG],
        field_manifest_sha256=p.digest(p.canonical(list(pg.field_manifest()))),
        raw_catalog=value['stdout'],command_receipt=reference))
    # Neither the raw bytes nor the decoded graph escape this call or accumulate
    # across the 111 captures. Semantic derivation is the separate bounded layer.
    return CaptureV2(p.write_new(root,'capture:'+stage,p.canonical(record)),record,value)


def preservation_v2(stage, *, spec, expected_epoch, target, root, binding,
                    source_hashes, deadline, ledger, source_reader, executor):
    import witness_epoch as epoch
    p.enum(stage,('I0','I1'));spec=epoch.validate_spec(spec,expected_epoch=expected_epoch)
    value,reference=_command_v2(mode='installed_preservation',phase=stage,
        prefix='capture:'+stage+':preservation',expected_epoch=expected_epoch,root=root,
        binding=binding,source_hashes=source_hashes,deadline=deadline,ledger=ledger,
        source_reader=source_reader,executor=executor,target=target,spec=spec)
    return epoch.preservation_result_for_source(reader(root,deadline=deadline)(value['stdout']),spec=spec,
        expected_epoch=expected_epoch,source_reader=source_reader),reference


def history_v2(phase, *, expected_epoch, target, root, binding, source_hashes,
               deadline, ledger, source_reader, executor):
    p.enum(phase,('FOUNDATION_HISTORY','FINAL_HISTORY'))
    value,reference=_command_v2(mode='history',phase=phase,prefix='phase:'+phase,
        expected_epoch=expected_epoch,root=root,binding=binding,source_hashes=source_hashes,
        deadline=deadline,ledger=ledger,source_reader=source_reader,executor=executor,target=target)
    return c.history_result_v2(reader(root,deadline=deadline)(value['stdout']),phase=phase,target=target),reference
