"""Sequential present cycles; no retained full templates or admission claims."""
import witness_protocol as p
import witness_present_layout as old
import witness_layout as historical
import witness_column_rules as column_rules
from witness_layout_v2 import managed,layout_fingerprint
from witness_catalog_views import plain_view
from witness_report_v2 import validate_check

SOURCE_FILES=('scripts/local/next-ten/witness_present_layout_v2.py',*old.SOURCE_FILES)


def _writers(source,stage,private):
    facts=source.view(stage)['facts']['writers'];result={}
    for public,(_,renamed) in old.WRITERS.items():
        key=('stock_internal.'+renamed) if private[public] else ('public.'+public)
        p.require(key in facts,'IDENTITY');result[public]=plain_view(facts[key])
    return result


def validate_present_layout_v2(source,evidence,*,program_bytes):
    """Parent comparison independently replays all58 historical captures.

    This result covers all52 present observations, shared transitions/defaults,
    full logical templates, writer bindings and independent terminal readback.
    Command/target/wait provenance remains the Source proof layer's obligation.
    """
    plan=old.program(program_bytes);p.validate_record('PresentLayoutEvidence',evidence)
    p.validate_binding(evidence['binding'],source.binding)
    p.require(evidence['program']['sha256']==old.PROGRAM_SHA256 and evidence['source_files']==plan['sources'],'SOURCE')
    refs=evidence['captures'];p.require([row['stage'] for row in refs]==list(p.PRESENT_STAGES),'SOURCE')
    p.require([row['raw_catalog'] for row in refs]==[source.reference(stage) for stage in p.PRESENT_STAGES],'BINDING')
    p.require(len({row['raw_catalog']['path'] for row in refs})==52,'IDENTITY')
    steps=evidence['steps'];p.require([row['phase_id'] for row in steps]==list(p.PRESENT_PHASE_IDS),'SOURCE')
    commands=[row['command']['path'] for row in steps]+[evidence['readback_command']['path']]
    p.require(len(set(commands))==51,'IDENTITY')
    templates={(direction,n):'W_'+('D1' if direction=='D' else 'U2')+f'_{n:04}'
               for direction in ('D','U') for n in range(164,169)}
    template=plain_view(source.view('W_U2_0167')['facts']['flag_template'])
    with source.predicate('W_U2_0167') as inputs:p.require(len(inputs.flags())==2,'SOURCE')
    baseline=p.PRESENT_STAGES[0];tables=managed(source,baseline)
    package,grants=tables['pilot_packages'],tables['scope_grants']
    # Reuse the exact baseline predicate below through the shared Source helper.
    old.present_initial_tables(package,grants)
    try:
        with source.predicate(baseline) as inputs:
            inputs.defaults();relations=inputs.relations();seen=inputs.scratch.mapping()
            for key,value in relations.items():inputs.seen_add(seen,key,value['oid'])
            snapshot=inputs.snapshot(seen)
        initial=_writers(source,baseline,{name:True for name in old.WRITERS});checks=[]
        def check(name,equal,*stages):
            row={'id':name,'input_sha256s':sorted({source.reference(stage)['sha256'] for stage in stages}),'equal':equal}
            validate_check(row);checks.append(row)
        for i,step in enumerate(steps):
            source.check();phase=step['phase_id'];_,direction,number=phase.split('_');n=int(number)
            path=old.phase_source(phase);left,right=p.PRESENT_STAGES[i:i+2]
            p.require(step['source_path']==path and step['source_sha256']==plan['sources'][path] and
                      step['before_capture']==refs[i]['raw_catalog'] and step['after_capture']==refs[i+1]['raw_catalog'],'SOURCE')
            with source.predicate_pair(left,right) as (before,after):
                after.defaults();seen=before.restore_seen(snapshot)
                before_relations=before.relations();after_relations=after.relations()
                # Reserve all translated attribute vectors/maps before shared predicates.
                for table in (before_relations,after_relations):
                    for row in table.values():before.scratch._workspace(2*len(row['attributes'])+3)
                before.reserve_copy(template)
                old._transition_projected(before_relations,after_relations,phase,template,seen,after,inputs=before)
                live=after.flags()
                old.present_flag_lifecycle(phase,after.table('scope_grants'),live)
                updated=before.snapshot(seen);snapshot.close();snapshot=updated
    
            target=templates[(direction,n)]
            check('semantics_'+phase,source.view(right)['logical_sha256']==source.view(target)['logical_sha256'],right,target)
            private={name:(n>=threshold if direction=='U' else n>threshold)
                     for name,(threshold,_) in old.WRITERS.items()}
            check('writer_identity_'+phase,_writers(source,right,private)==initial,right,baseline)
        terminal,readback='W_P5_U_0168','W_PRESENT_READBACK'
        with source.raw_pair(readback,terminal) as (a,b):
            check('independent_terminal_readback',p.canonical(a)==p.canonical(b),readback,terminal)
        with source.raw_pair('I0','I1') as (a,b):
            check('original_raw_preservation',p.canonical(a)==p.canonical(b),'I0','I1')
        terminal_hash=layout_fingerprint(source,readback,mode='present')
        i0=layout_fingerprint(source,'I0',mode='present');i1=layout_fingerprint(source,'I1',mode='present')
        check('terminal_i0_all_fields',terminal_hash==i0,readback,'I0')
        check('terminal_i1_all_fields',terminal_hash==i1,readback,'I1')
        check('terminal_security_logical',source.view(readback)['logical_sha256']==source.view(baseline)['logical_sha256'],readback,baseline)
    finally:
        source._seen_store.close_all()

    return {'version':2,'kind':'next-ten-present-layout-v2','binding':source.binding,'epoch':source.epoch,
      'route':'present-layout-conformance','past_execution_proven':False,'execution_admission':False,
      'program_sha256':old.PROGRAM_SHA256,'source_files':plan['sources'],
      'capture_hashes':[ref['raw_catalog']['sha256'] for ref in refs],'checks':checks,
      'terminal_layouts':{'installed_before':i0,'installed_after':i1,'witness':terminal_hash},
      'status':'PASS' if all(row['equal'] for row in checks) else 'FAIL'}
