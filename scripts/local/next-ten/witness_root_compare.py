"""Construct conformance evidence from actual retained captures, never PASS flags."""
import json
import witness_protocol as p
import witness_capture as capture
import witness_commands as commands
import witness_pg17 as pg
import witness_layout as layout
import witness_present_layout as present
import witness_compare as compare
import witness_proof_catalogs as catalogs
import witness_proof_phases as phases

SOURCE_FILES=('scripts/local/next-ten/witness_root_compare.py',)


def layout_evidence(captures,*,binding,server):
    stages=phases.standard_stages();p.require(tuple(captures)==stages,'SOURCE')
    raws={stage:pg.validate_raw(item.raw,expected_server=server) for stage,item in captures.items()}
    events=[]
    for before_stage,after_stage in zip(stages,stages[1:]):
        old,new=raws[before_stage],raws[after_stage]
        for name in sorted(layout.MANAGED):
            before,after=layout._table(old,name),layout._table(new,name)
            if before==after:continue
            p.require(after_stage.startswith('W_'),'SOURCE');phase=after_stage[2:]
            table,operation,names=layout._rule(phase);p.require(table==name,'SOURCE')
            current=before if operation in ('DROP_TABLE','DROP_COLUMNS') else after
            p.require(current is not None,'IDENTITY')
            attributes={attr['attname']:attr['attnum'] for attr in current['attributes'] if not attr['attisdropped']}
            p.require(set(names)<=set(attributes),'IDENTITY')
            event={'phase_id':phase,'relation_key':['relation','public',name,'r'],
                'incarnation':str(current['oid']),'operation':operation,
                'columns':[{'name':column,'attnum':attributes[column]} for column in names],
                'before_capture':captures[before_stage].record['raw_catalog'],
                'after_capture':captures[after_stage].record['raw_catalog']}
            p.validate_record('LayoutEvent',event);events.append(event)
    result={'version':1,'binding':binding,'cluster':'witness','source_files':layout.MIGRATIONS,
        'captures':[item.record['raw_catalog'] for item in captures.values()],'events':events}
    p.validate_record('LayoutEvidence',result)
    layout.validate_layout({stage:item.raw for stage,item in captures.items()},result,
        expected_path='witness',binding=binding,expected_server=server)
    return result


def present_evidence(captures,phase_records,*,binding,root,source_reader,reader):
    p.require(tuple(captures)==p.PRESENT_STAGES,'SOURCE')
    plan=present.program(source_reader(present.PROGRAM_PATH));commands_by_phase={};readbacks=set();terminal=[]
    for ref in phase_records:
        value=p.decode(reader(ref),'Phase')
        if value['id'] in p.PRESENT_PHASE_IDS:
            if value['direction']=='READBACK':
                item=captures['W_'+value['id']]
                p.require(value['id'] not in readbacks and value['catalogs']==[item.reference]
                    and value['command']==item.record['command_receipt']
                    and value['migrations']==[] and value['jobs']==[],'SOURCE')
                readbacks.add(value['id']);continue
            p.require(value['id'] not in commands_by_phase,'IDENTITY')
            p.require(value['direction']==('DOWN' if '_D_' in value['id'] else 'UP')
                and value['migrations']==[{'path':commands.MUTATIONS[value['id']],
                    'sha256':plan['sources'][commands.MUTATIONS[value['id']]]}],'SOURCE')
            commands_by_phase[value['id']]=value['command']
        elif value['id']=='PRESENT_READBACK':terminal.append(value)
    p.require(set(commands_by_phase)==set(p.PRESENT_PHASE_IDS)==readbacks,'SOURCE')
    final=captures['W_PRESENT_READBACK'];p.require(len(terminal)==1 and terminal[0]['direction']=='READBACK'
        and terminal[0]['catalogs']==[final.reference] and terminal[0]['command']==final.record['command_receipt']
        and terminal[0]['migrations']==[] and terminal[0]['jobs']==[],'SOURCE')
    steps=[]
    for index,phase in enumerate(p.PRESENT_PHASE_IDS):
        path=commands.MUTATIONS[phase]
        steps.append({'phase_id':phase,'source_path':path,'source_sha256':plan['sources'][path],
            'before_capture':captures[p.PRESENT_STAGES[index]].record['raw_catalog'],
            'after_capture':captures[p.PRESENT_STAGES[index+1]].record['raw_catalog'],
            'command':commands_by_phase[phase]})
    program={'path':str(root/p.ARTIFACT_NAMES['present-program']),'sha256':present.PROGRAM_SHA256}
    p.require(reader(program)==source_reader(present.PROGRAM_PATH),'SOURCE')
    result={'version':1,'binding':binding,'route':'PRESENTLAYOUTCONFORMANCE','program':program,'source_files':plan['sources'],
        'captures':[{'stage':stage,'raw_catalog':item.record['raw_catalog']} for stage,item in captures.items()],
        'steps':steps,'readback_command':captures['W_PRESENT_READBACK'].record['command_receipt']}
    return p.validate_record('PresentLayoutEvidence',result)


def authenticate(captures,*,binding,root,reader,source_reader):
    expected={'I0','I1',*phases.standard_stages(),*p.PRESENT_STAGES}
    p.require(type(captures) is dict and set(captures)==expected,'SOURCE')
    server=None;refs={}
    for stage,item in captures.items():
        p.require(type(item) is capture.Capture,'TYPE')
        record=p.decode(reader(item.reference),'CatalogCapture');p.validate_binding(record['binding'],binding)
        p.require(record==item.record and record['stage']==stage
            and record['cluster']==('installed' if stage in ('I0','I1') else 'witness')
            and item.reference['path']==str(root/p.ARTIFACT_NAMES['capture:'+stage]),'BINDING')
        p.require(record['query_sha256']==p.digest(source_reader(commands.CATALOG))
            and record['field_manifest_sha256']==p.digest(p.canonical(list(pg.field_manifest()))),'SOURCE')
        raw=reader(record['raw_catalog']);p.require(raw==item.raw,'HASH')
        receipt=p.decode(reader(record['command_receipt']),'CommandReceipt')
        p.require(receipt==item.receipt and receipt['stdout']==record['raw_catalog'],'HASH')
        if stage=='I0':server=p.decode(raw,'RawCatalog')['server']
        refs[stage]=record['raw_catalog']
    p.require(server is not None,'PROFILE')
    for item in captures.values():pg.validate_raw(item.raw,expected_server=server)
    return server,refs


def recompute(captures,phase_records,binding,root,*,source_reader):
    """Called by source-built controller; independent root replay repeats it."""
    reader=capture.reader(root);server,raw_refs=authenticate(captures,binding=binding,root=root,reader=reader,source_reader=source_reader)
    standard={stage:captures[stage] for stage in phases.standard_stages()}
    extra={stage:captures[stage] for stage in p.PRESENT_STAGES}
    le=layout_evidence(standard,binding=binding,server=server)
    pe=present_evidence(extra,phase_records,binding=binding,root=root,source_reader=source_reader,reader=reader)
    standard_raw={stage:item.raw for stage,item in standard.items()};extra_raw={stage:item.raw for stage,item in extra.items()}
    wr=layout.validate_layout(standard_raw,le,expected_path='witness',binding=binding,expected_server=server)
    pr=present.validate_present_layout(standard_raw,le,extra_raw,pe,captures['I0'].raw,captures['I1'].raw,
        binding=binding,expected_server=server,program_bytes=source_reader(present.PROGRAM_PATH))
    le_ref=p.write_new(root,'layout-witness-evidence',p.canonical(le))
    pe_ref=p.write_new(root,'present-evidence',p.canonical(pe))
    reports=[p.write_new(root,'layout-witness-report',p.canonical(wr)),p.write_new(root,'layout-present',p.canonical(pr))]
    sources={name:p.digest(source_reader(name)) for name in catalogs.validator_names()}
    result=compare.compare(captures['I0'].raw,captures['I1'].raw,standard_raw,binding=binding,expected_server=server,
        installed_layout=None,witness_layout=le,validator_sources=sources,
        inputs=sorted(raw_refs.values(),key=lambda ref:ref['path']),layout_reports=reports,
        layout_route='PRESENTLAYOUTCONFORMANCE',present_layout={'captures':extra_raw,'evidence':pe,'program_bytes':source_reader(present.PROGRAM_PATH)})
    p.require(result['status']=='PASS' and bool(result['checks']) and all(check['equal'] is True for check in result['checks']),'VALUE')
    wrapper={'version':1,'binding':binding,'route':'PRESENTLAYOUTCONFORMANCE',
        'standard':[item.reference for item in standard.values()],'standard_layout':le_ref,
        'extra':[extra[stage].reference for stage in p.PRESENT_STAGES[1:]],
        'present_layout':pe_ref,'layout_reports':reports,'validator_sources':sources}
    p.write_new(root,'rehearsal-catalog',p.canonical(wrapper))
    return p.write_new(root,'comparison',p.canonical(result))
