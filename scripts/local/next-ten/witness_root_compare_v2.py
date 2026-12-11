"""Fixed ref-only producer bridge to the same full v2 replay comparators."""
import time
import witness_protocol as p
import witness_capture as capture
import witness_commands as commands
import witness_process as process
import witness_receipts as receipts
import witness_engine as engine
import witness_profile as profile
import witness_pg17 as pg
import witness_layout as layout
import witness_present_layout as present
import witness_root_compare as shared
import witness_proof_phases as phases
import witness_proof_catalogs_v2 as catalogs

SOURCE_FILES=('scripts/local/next-ten/witness_root_compare_v2.py',*shared.SOURCE_FILES,
              *catalogs.SOURCE_FILES)


def _check(deadline):p.require(time.monotonic()<deadline,'LIMIT')


def authenticate(captures,*,binding,root,reader,source_reader,expected_epoch,deadline,
                 resources,installed_target,witness_target,ledger):
    """No capture object contains raw bytes; read/hash/validate one at a time."""
    engine.validate_reader(source_reader,expected_source=binding['source'])
    p.enum(expected_epoch,('prefixture','ready'));p.validate_binding(
         source_reader.parent_before['binding'],binding)
    p.require(source_reader.parent_before['epoch']==expected_epoch,'BINDING')
    p.require(type(captures) is dict and set(captures)==set(p.STAGES),'SOURCE')
    p.validate_record('ResourceIds',resources);p.hex_value(ledger)
    p.require(type(installed_target) is commands.Target and type(witness_target) is commands.Target
              and installed_target!=witness_target,'IDENTITY')
    before=source_reader.parent_before
    hashes=source_reader.execution_inventory['execution_files']
    installed=before['expected_installed']['identities']
    server=None;refs={};capture_type=getattr(capture,'CaptureV2',None)
    p.require(capture_type is not None,'UNSUPPORTED')
    for stage in p.STAGES:
        _check(deadline);item=captures[stage];p.require(type(item) is capture_type,'TYPE')
        record=p.decode(reader(item.reference),'CatalogCaptureV2')
        p.validate_binding(record['binding'],binding)
        p.require(record==item.record and record['epoch']==expected_epoch and record['stage']==stage
          and record['cluster']==('installed' if stage in ('I0','I1') else 'witness')
          and item.reference['path']==str(root/p.ARTIFACT_NAMES['capture:'+stage]),'BINDING')
        p.require(record['query_sha256']==p.digest(source_reader(commands.CATALOG))
          and record['field_manifest_sha256']==p.digest(p.canonical(list(pg.field_manifest()))),'SOURCE')
        is_installed=stage in ('I0','I1')
        p.require(record['resources']==(installed if is_installed else resources),'IDENTITY')
        receipt=p.decode(reader(record['command_receipt']),'CommandReceiptV2')
        p.validate_binding(receipt['binding'],binding)
        p.require(receipt==item.receipt and receipt['epoch']==expected_epoch
          and receipt['stdout']==record['raw_catalog'],'HASH')
        request=process.request_v2(expected_epoch=expected_epoch,binding=binding,root=root,
          mode='installed_catalog' if is_installed else 'catalog',phase_id=phases.capture_phase(stage),
          source_hashes=hashes,target=(installed_target if is_installed else witness_target).system_identifier)
        plan=process.compile_request_v2(request,expected_epoch=expected_epoch,reader=source_reader)
        receipts.successful_command_v2(receipt,expected_epoch=expected_epoch,binding=binding,
          phase_id=phases.capture_phase(stage),command_id='installed-catalog' if is_installed else 'witness-catalog',
          argv=plan.argv,stdin=plan.stdin,reader=reader,ledger_sha256=p.digest(b'') if stage=='I0' else ledger,
          not_before=before['prepared_at'],not_after=before['deadline_at'],seconds=profile.READBACK_SECONDS)
        raw=reader(record['raw_catalog'])
        if stage=='I0':server=p.decode(raw,'RawCatalog')['server']
        p.require(server is not None,'PROFILE');pg.validate_raw(raw,expected_server=server)
        refs[stage]=record['raw_catalog'];_check(deadline)
    p.require(len({ref['path'] for ref in refs.values()})==111,'PATH')
    return server,refs


def layout_evidence(source,*,binding):
    """Same Source rules and exact LayoutEvidence, at most two decoded raws."""
    stages=phases.standard_stages();events=[]
    for before_stage,after_stage in zip(stages,stages[1:]):
        with source.predicate_pair(before_stage,after_stage) as (old,new):
            before=after=current=attributes=None
            try:
                for name in sorted(layout.MANAGED):
                    before,after=old.table(name),new.table(name)
                    if before==after:continue
                    p.require(after_stage.startswith('W_'),'SOURCE');phase=after_stage[2:]
                    table,operation,names=layout._rule(phase);p.require(table==name,'SOURCE')
                    current=before if operation in ('DROP_TABLE','DROP_COLUMNS') else after
                    p.require(current is not None,'IDENTITY')
                    ledger=source.pair_ledger()
                    with ledger.index_scope('layout_lists') as owner:
                        attributes=owner.mapping()
                        for attr in current['attributes']:
                            ledger.step()
                            if not attr['attisdropped']:attributes[attr['attname']]=attr['attnum']
                        for column in names:
                            p.require(column in attributes,'IDENTITY')
                        columns=[{'name':column,'attnum':attributes[column]} for column in names]
                    event={'phase_id':phase,'relation_key':['relation','public',name,'r'],
                      'incarnation':str(current['oid']),'operation':operation,
                      'columns':columns,
                      'before_capture':source.reference(before_stage),'after_capture':source.reference(after_stage)}
                    p.validate_record('LayoutEvent',event)
                    # Detached output contains only Source-fixed names, typed OID/attnum
                    # scalars and ArtifactRefs, with a fixed chronological upper bound.
                    p.require(len(events)<(len(stages)-1)*len(layout.MANAGED),'LIMIT');events.append(event)
            finally:
                before=after=current=attributes=None
    return p.validate_record('LayoutEvidence',{'version':1,'binding':binding,'cluster':'witness',
       'source_files':layout.MIGRATIONS,'captures':[source.reference(s) for s in stages],'events':events})


def recompute_v2(captures,phase_records,binding,root,*,source_reader,expected_epoch,deadline,
                 resources,installed_target,witness_target,ledger):
    """Actual producer and fresh Root replay use independent memo instances,
    under their SAME original deadline; this never publishes/adopts authority.
    """
    from witness_catalog_views import CatalogSourceV2
    from witness_layout_v2 import validate_layout_v2
    from witness_present_layout_v2 import validate_present_layout_v2
    from witness_compare_v2 import compare_v2
    _check(deadline);reader=capture.reader(root)
    server,raw_refs=authenticate(captures,binding=binding,root=root,reader=reader,
         source_reader=source_reader,expected_epoch=expected_epoch,deadline=deadline,
         resources=resources,installed_target=installed_target,witness_target=witness_target,ledger=ledger)
    hashes={name:p.digest(source_reader(name)) for name in catalogs.validator_names()}
    source=CatalogSourceV2({stage:{'reference':captures[stage].reference,
          'record':captures[stage].record} for stage in p.STAGES},binding=binding,
       expected_epoch=expected_epoch,server=server,engine_sources=hashes,
       reader=reader,source_reader=source_reader,deadline=deadline)
    le=layout_evidence(source,binding=binding)
    extra={stage:captures[stage] for stage in p.PRESENT_STAGES}
    pe=shared.present_evidence(extra,phase_records,binding=binding,root=root,
                              source_reader=source_reader,reader=reader)
    program=source_reader(present.PROGRAM_PATH)
    historical=validate_layout_v2(source,le)
    current=validate_present_layout_v2(source,pe,program_bytes=program)
    reports=[p.write_new(root,name,p.canonical(value)) for name,value in
             (('layout-witness-report',historical),('layout-present',current))]
    result=compare_v2(source,standard_evidence=le,present_evidence=pe,
                     program_bytes=program,layout_reports=reports)
    p.require(result['status']=='PASS' and all(c['equal'] is True for c in result['checks']),'VALUE')
    wrapper={'version':2,'epoch':expected_epoch,'binding':binding,'route':'PRESENTLAYOUTCONFORMANCE',
      'standard':[captures[s].reference for s in phases.standard_stages()],
      'standard_layout':p.write_new(root,'layout-witness-evidence',p.canonical(le)),
      'extra':[captures[s].reference for s in p.PRESENT_STAGES[1:]],
      'present_layout':p.write_new(root,'present-evidence',p.canonical(pe)),
      'layout_reports':reports,'validator_sources':hashes}
    comparison_ref=p.write_new(root,'comparison',p.canonical(result))
    wrapper_ref=p.write_new(root,'rehearsal-catalog',p.canonical(wrapper));_check(deadline)
    return comparison_ref,wrapper_ref
