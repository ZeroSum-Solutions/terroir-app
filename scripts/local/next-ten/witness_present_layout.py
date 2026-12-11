"""Separate present-layout replay. Never historical or command execution admission.

Root proof MUST independently replay all standard140 coverage/restoration, each
of50 directly waited worker/client0 receipts, capture query/resources/phase/raw
bindings, reaping, fixed program selection before fresh I0, and preserved original
resources/Auth/journal. Artifact refs and a pure PASS do not establish these facts.
"""
from copy import deepcopy
import json
import witness_protocol as p
import witness_fields as f
import witness_pg17 as pg
import witness_layout as historical
import witness_column_rules as column_rules
from witness_identity import Identities, encoded

PROGRAM_PATH = 'docs/contracts/next-ten-present-layout-program.json'
PROGRAM_SHA256 = 'f0de67dbc60ab3aa51428c3199b42b3333de5520b649d3946bc40fc945ac0cab'
SOURCE_FILES = ('scripts/local/next-ten/witness_present_layout.py', PROGRAM_PATH, *column_rules.SOURCE_FILES)
FLAGS = ('can_manage_places', 'can_place_sealed')
UP = ('0164_private_receiving_cost_recovery','0165_bottle_history_read',
      '0166_pos_effective_mappings','0167_venue_sealed_placement','0168_exact_count_slices')
WRITERS = {'pilot_commit_receipt':(164,'pilot_commit_receipt_before_cost_recovery'),
           'pilot_commit_pos_import':(166,'commit_pos_import_v1'),
           'pilot_begin_count':(168,'pilot_begin_count_before_exact_slices'),
           'pilot_commit_count':(168,'pilot_commit_count_before_exact_slices')}


def program(raw):
    p.require(type(raw) is bytes and p.digest(raw) == PROGRAM_SHA256, 'SOURCE')
    return json.loads(raw)  # exact committed bytes, never caller-selected content


def phase_source(phase):
    p.enum(phase, p.PRESENT_PHASE_IDS); _, direction, number = phase.split('_')
    stem = UP[int(number) - 164]
    return 'supabase/migrations/' + ('down/' + stem + '.down.sql' if direction == 'D' else stem + '.sql')


def _attr(attr, ids, *, owner=None):
    result={} if owner is None else owner.plain_mapping()
    for field,value in (attr.items() if owner is None else ((name,attr[name]) for name in f.POST_FIELDS['pg_attribute'])):
        if owner is not None:owner.ledger.step()
        if field in f.PHYSICAL.get('pg_attribute',()):continue
        pair=('pg_attribute',field)
        if pair in f.REFS:value=ids.ref(f.REFS[pair],value)
        elif pair in f.ACLS and value is not None:
            if owner is None:
                value=sorted([{**x,'grantor':ids.ref('pg_authid',x['grantor']),
                              'grantee':ids.ref('pg_authid',x['grantee'])} for x in value['entries']],key=encoded)
            else:value=_owned_acl(value['entries'],ids,owner)
        if owner is None:result[field]=value
        else:owner._mutate(lambda:result.__setitem__(field,value))
    return result


def _owned_acl(entries,ids,owner):
    from witness_projection_v2 import encoded as encode_owned
    rows=owner.plain_sequence();keys=owner.plain_mapping()
    for entry in entries:
        row=owner.plain_mapping((name,entry[name]) for name in f.ACL_FIELDS)
        row['grantor']=ids.ref('pg_authid',entry['grantor']);row['grantee']=ids.ref('pg_authid',entry['grantee'])
        key=encode_owned(row,owner.ledger,owner,newline=False)
        owner._mutate(lambda:keys.__setitem__(id(row),key))
        owner._mutate(lambda:rows.append(row))
    owner._workspace(2*len(rows))
    try:rows.sort(key=lambda row:keys[id(row)])
    except BaseException:owner.ledger.poisoned=True;raise
    return rows


def present_relation(row):
    p.require(row['relkind'] in {'r','m','S','t','i','v','c'} and not row['relispartition'],'UNSUPPORTED')


def present_layout_item(rel,attrs,ids,seen,*,owner=None):
    present_relation(rel)
    def selected(predicate):
        if owner is None:return [a for a in attrs if predicate(a)]
        result=owner.plain_sequence()
        for attr in attrs:
            owner.ledger.step()
            if predicate(attr):owner._mutate(lambda:result.append(attr))
        return result
    positive=selected(lambda a:a['attnum']>0);system=selected(lambda a:a['attnum']<0)
    p.require(not any(a['attnum']==0 for a in attrs),'IDENTITY')
    f.validate_attribute_count(rel['relnatts'],positive,budget=None if owner is None else owner.ledger)
    numbers=[a['attnum'] for a in system] if owner is None else owner.plain_sequence(a['attnum'] for a in system)
    p.require(numbers==(list(range(-6,0)) if rel['relkind'] in {'r','m','S','t'} else []),'IDENTITY')
    for attr in system:
        p.require(not attr['attisdropped'] and ids.attribute(rel['oid'],attr['attnum'])[-1]==attr['attname'],'IDENTITY')
    key=encoded(ids.ref('pg_class',rel['oid']));p.require(key not in seen,'IDENTITY');seen.add(key)
    projected=([_attr(a,ids) for a in attrs] if owner is None else
               owner.plain_sequence(_attr(a,ids,owner=owner) for a in attrs))
    names=([a['attname'] for a in positive if not a['attisdropped']] if owner is None else
           owner.plain_sequence(a['attname'] for a in positive if not a['attisdropped']))
    values=(('relnatts',rel['relnatts']),('attributes',projected),('live_order',names))
    return key,dict(values) if owner is None else owner.plain_mapping(values)


def project_layout_items(raw, *, expected_server):
    """All original physical/ACL/order predicates, shared with owned v2 models."""
    value=pg.validate_raw(raw,expected_server=expected_server);ids=Identities(value);seen=set()
    for rel in ids.rows['pg_class']:
        present_relation(rel)
        attrs=sorted((a for a in ids.rows['pg_attribute'] if a['attrelid']==rel['oid']),key=lambda a:a['attnum'])
        yield present_layout_item(rel,attrs,ids,seen)


def project_layout(raw, *, expected_server):
    return dict(project_layout_items(raw,expected_server=expected_server))


def _relations(raw,*,inputs=None):
    if inputs is not None:
        from witness_projection_v2 import validate_inputs
        return validate_inputs(inputs,raw).relations()
    ids = Identities(raw)
    return {encoded(ids.ref('pg_class',r['oid'])):{'oid':r['oid'],'relnatts':r['relnatts'],
            'attributes':sorted((a for a in ids.rows['pg_attribute'] if a['attrelid']==r['oid']),key=lambda a:a['attnum'])}
            for r in ids.rows['pg_class']}


def _flag_defaults(raw,*,inputs=None):
    if inputs is None:ids=Identities(raw);table=historical._table(raw,'scope_grants')
    else:
        from witness_projection_v2 import validate_inputs
        ids=validate_inputs(inputs,raw);table=inputs.table('scope_grants')
    choose=(lambda rows,predicate:[row for row in rows if predicate(row)]) if inputs is None else inputs.select
    p.require(table is not None, 'IDENTITY')
    live=choose(table['attributes'],lambda a:a['attname'] in FLAGS and not a['attisdropped'])
    p.require(len(live) in {0,2}, 'IDENTITY')
    import witness_nodes as nodes
    for attr in live:
        historical._typed(table,attr,('bool',True,True))
        p.require(attr['attlen']==1 and attr['attbyval'] is True and attr['attalign']=='c'
                  and attr['attstorage']=='p' and attr['attndims']==0 and attr['atttypmod']==-1
                  and attr['attcollation']==0 and attr['attidentity']=='' and attr['attgenerated']==''
                  and attr['attislocal'] is True and attr['attinhcount']==0
                  and attr['atthasmissing'] is True and attr['attmissingval']==[False], 'IDENTITY')
        defs=choose(ids.rows['pg_attrdef'],lambda d:d['adrelid']==table['oid'] and d['adnum']==attr['attnum'])
        p.require(len(defs)==1, 'IDENTITY'); definition=defs[0]
        tree=nodes.normalize(nodes.parse(definition['adbin']['raw']),ids,table['oid']) if inputs is None else inputs.tree(definition,table['oid'])
        p.require(tree == {'tag':'CONST','consttype':['type','pg_catalog','bool'],'consttypmod':-1,
                  'constcollid':['none','pg_collation'],'constlen':1,'constbyval':True,
                  'constisnull':False,'location':-1,'constvalue':[1,[0]*8]}
                  and definition['adbin']['sql']=='false', 'SOURCE')
        deps=choose(ids.rows['pg_depend'],lambda d:d['classid']==raw['catalog_fields']['pg_attrdef']['oid']
                and d['objid']==definition['oid'] and d['refclassid']==raw['catalog_fields']['pg_class']['oid']
                and d['refobjid']==table['oid'] and d['refobjsubid']==attr['attnum'])
        p.require(len(deps)==1 and deps[0]['objsubid']==0 and deps[0]['deptype']=='a', 'IDENTITY')
    return live


def _transition(before,after,phase,template,seen):
    ids=Identities(template);table=historical._table(template,'scope_grants')
    attrs=[_attr(attr,ids) for attr in table['attributes'] if attr['attname'] in FLAGS and not attr['attisdropped']]
    return _transition_projected(_relations(before),_relations(after),phase,attrs,seen,Identities(after))


def _transition_projected(old,new,phase,template_attrs,seen,after_ids,*,inputs=None):
    _, direction, number=phase.split('_')
    changed_key=encoded(['relation','public','scope_grants','r']) if number=='0167' else None
    for key in (set(old)&set(new) if inputs is None else inputs.common(old,new)):
        a,b=old[key],new[key];p.require(a['oid']==b['oid'], 'IDENTITY')
        if key != changed_key: p.require(a==b, 'IDENTITY');continue
        if direction=='D':
            p.require(a['relnatts']==b['relnatts'], 'IDENTITY')
            dropped=([historical._dropped(x) if x['attname'] in FLAGS else x for x in a['attributes']] if inputs is None else inputs.attributes(a['attributes'],drop=True))
            p.require(b['attributes']==dropped,'IDENTITY')
        else:
            prefix=b['attributes'][:-2] if inputs is None else inputs.attributes(b['attributes'],stop=max(0,len(b['attributes'])-2))
            p.require(b['relnatts']==a['relnatts']+2 and prefix==a['attributes'],'IDENTITY')
            added=b['attributes'][-2:];expected=template_attrs
            p.require([x['attname'] for x in added]==list(FLAGS)
                      and [x['attnum'] for x in added]==[a['relnatts']+1,a['relnatts']+2], 'IDENTITY')
            for x,y in zip(added,expected):
                translated=dict(y) if inputs is None else inputs.plain(y);translated['attnum']=x['attnum']
                p.require(_attr(x,after_ids,owner=None if inputs is None else inputs.scratch)==translated,'IDENTITY')
    p.require(changed_key is None or changed_key in old and changed_key in new, 'IDENTITY')
    for key in (set(new)-set(old) if inputs is None else inputs.added(old,new)):
        p.require(new[key]['oid'] not in seen.get(key,set()), 'IDENTITY')
        if inputs is None:seen.setdefault(key,set()).add(new[key]['oid'])
        else:inputs.seen_add(seen,key,new[key]['oid'])


def _writer_ids(raw, *, private):
    ids=Identities(raw);result={}
    for public,(_,renamed) in WRITERS.items():
        schema,name=('stock_internal',renamed) if private[public] else ('public',public)
        rows=[r for r in ids.rows['pg_proc'] if r['proname']==name and ids.ref('pg_namespace',r['pronamespace'])==['namespace',schema]]
        p.require(len(rows)==1, 'IDENTITY');r=rows[0]
        result[public]={'oid':r['oid'],'prosrc':r['prosrc'],'probin':r['probin']}
    return result


def present_initial_tables(package,grants):
    p.require(package['relnatts']==10 and package['attributes'][8]['attisdropped']
              and package['attributes'][9]['attname']=='private_owner_tenant_id'
              and grants['relnatts']==22 and [a['attname'] for a in grants['attributes'][20:]]==list(FLAGS),'SOURCE')


def present_flag_lifecycle(phase,table,live):
    _,direction,number=phase.split('_');n=int(number)
    p.require(len(live)==(2 if (n>=167 if direction=='U' else n>167) else 0),'IDENTITY')
    if direction=='U' and n==168:
        cycle=int(phase[1])
        p.require(table['relnatts']==22+2*cycle and [a['attnum'] for a in live]==[21+2*cycle,22+2*cycle]
                  and all(a['attisdropped'] for a in table['attributes'][20:20+2*cycle]),'IDENTITY')


def validate_present_layout(standard_captures, standard_layout_evidence, extra_captures,
                            evidence, installed_before, installed_after, *, binding,
                            expected_server, program_bytes):
    """Pure replay of full catalogs. Never executes commands or authenticates refs.

    `extra_captures` is ordered baseline+50 phase captures+independent readback.
    Root proof must authenticate every command/capture ref as described above;
    this function deliberately has no execution-admission boolean supplied by a
    caller and emits execution_admission=False even when all field checks pass.
    """
    plan=program(program_bytes);p.validate_record('PresentLayoutEvidence',evidence)
    p.validate_binding(evidence['binding'],binding)
    p.require(evidence['program']['sha256']==PROGRAM_SHA256 and evidence['source_files']==plan['sources'], 'SOURCE')
    p.require(type(extra_captures) is dict and list(extra_captures)==list(p.PRESENT_STAGES), 'SOURCE')
    refs=evidence['captures'];p.require([r['stage'] for r in refs]==list(p.PRESENT_STAGES), 'SOURCE')
    p.require(len({r['raw_catalog']['path'] for r in refs})==52, 'IDENTITY')
    for ref,raw in zip(refs,extra_captures.values()):
        p.require(type(raw) is bytes and ref['raw_catalog']['sha256']==p.digest(raw), 'HASH')
    p.require(extra_captures['W168_U2_READBACK']==standard_captures.get('W168_U2_READBACK'), 'BINDING')
    standard=historical.validate_layout(standard_captures,standard_layout_evidence,
              expected_path='witness',binding=binding,expected_server=expected_server)
    p.require(evidence['captures'][0]['raw_catalog']==standard_layout_evidence['captures'][-1], 'BINDING')
    templates={}
    for direction,numbers in (('D',(168,167,166,165,164)),('U',(164,165,166,167,168))):
        for n in numbers:
            stage=f'W_{"D1" if direction=="D" else "U2"}_{n:04}'
            p.require(stage in standard_captures, 'SOURCE');templates[(direction,n)]=standard_captures[stage]
    steps=evidence['steps'];p.require([s['phase_id'] for s in steps]==list(p.PRESENT_PHASE_IDS), 'SOURCE')
    commands=[s['command']['path'] for s in steps]+[evidence['readback_command']['path']]
    p.require(len(set(commands))==51, 'IDENTITY')
    raws={stage:pg.validate_raw(raw,expected_server=expected_server) for stage,raw in extra_captures.items()}
    for raw in raws.values(): column_rules.validate_defaults(raw)
    layouts={stage:project_layout(raw,expected_server=expected_server) for stage,raw in extra_captures.items()}
    import witness_compare as compare
    logical=lambda raw:compare.logical(compare.normalize(raw,binding=binding,expected_server=expected_server))
    standard_logical={key:logical(raw) for key,raw in templates.items()}
    template_raw=pg.validate_raw(templates[('U',167)],expected_server=expected_server)
    p.require(len(_flag_defaults(template_raw))==2, 'SOURCE')
    baseline=raws['W168_U2_READBACK'];package=historical._table(baseline,'pilot_packages');grants=historical._table(baseline,'scope_grants')
    present_initial_tables(package,grants)
    seen={k:{v['oid']} for k,v in _relations(baseline).items()};initial_writers=_writer_ids(baseline,private={k:True for k in WRITERS})
    hashes=[r['raw_catalog']['sha256'] for r in refs];checks=[]
    def check(name,actual,expected):
        checks.append({'id':name,'input_sha256s':hashes,'actual':p.digest(p.canonical(actual)),
                       'expected':p.digest(p.canonical(expected)),'equal':p.canonical(actual)==p.canonical(expected)})
    for i,step in enumerate(steps):
        phase=step['phase_id'];_,direction,number=phase.split('_');n=int(number)
        path=phase_source(phase)
        p.require(step['source_path']==path and step['source_sha256']==plan['sources'][path]
                  and step['before_capture']==refs[i]['raw_catalog'] and step['after_capture']==refs[i+1]['raw_catalog'], 'SOURCE')
        old,new=raws[p.PRESENT_STAGES[i]],raws[p.PRESENT_STAGES[i+1]]
        _transition(old,new,phase,template_raw,seen);live=_flag_defaults(new)
        present_flag_lifecycle(phase,historical._table(new,'scope_grants'),live)
        check('semantics_'+phase,logical(extra_captures[p.PRESENT_STAGES[i+1]]),standard_logical[(direction,n)])
        check('writer_identity_'+phase,_writer_ids(new,private={k:(n>=v[0] if direction=='U' else n>v[0]) for k,v in WRITERS.items()}),initial_writers)
    terminal='W_P5_U_0168';readback='W_PRESENT_READBACK'
    check('independent_terminal_readback',raws[readback],raws[terminal])
    i0=project_layout(installed_before,expected_server=expected_server);i1=project_layout(installed_after,expected_server=expected_server)
    check('original_raw_preservation',pg.validate_raw(installed_before,expected_server=expected_server),pg.validate_raw(installed_after,expected_server=expected_server))
    check('terminal_i0_all_fields',layouts[readback],i0);check('terminal_i1_all_fields',layouts[readback],i1)
    check('terminal_security_logical',logical(extra_captures[readback]),logical(standard_captures['W168_U2_READBACK']))
    result={'version':1,'binding':binding,'route':'present-layout-conformance','past_execution_proven':False,
            'execution_admission':False,'program_sha256':PROGRAM_SHA256,'source_files':plan['sources'],
            'standard_layout_sha256':p.digest(p.canonical(standard)),'capture_hashes':hashes,'checks':checks,
            'terminal_layouts':{'installed_before':i0,'installed_after':i1,'witness':layouts[readback]},
            'status':'PASS' if all(c['equal'] for c in checks) else 'FAIL'}
    return p.validate_record('PresentLayoutReport',result)
