"""Pure modeled catalogs only. No command receipt, SQL execution or history proof."""
from copy import deepcopy
from pathlib import Path
import unittest
import witness_protocol as p
import witness_fields as f
import witness_layout as old
import witness_compare as c
import witness_present_layout as present
import witness_test_fixtures as fx

PROGRAM=(Path(__file__).resolve().parents[3]/present.PROGRAM_PATH).read_bytes()


def ref(name,raw):return {'path':'/private/present-pure/'+name+'.json','sha256':p.digest(raw)}


def sysattrs(raw):
    for oid,name,length,byval in [(26,'tid',6,False),(27,'xid',4,True),(28,'cid',4,True),(29,'oid',4,True)]:
        if not any(t['oid']==oid for t in fx.select(raw,'pg_type')):
            fx.add(raw,'pg_type',oid=oid,typname=name,typnamespace=11,typowner=1,typlen=length,typbyval=byval,typtype='b',typisdefined=True,typinput=30,typoutput=30)
    for rel in fx.select(raw,'pg_class'):
        if rel['relkind'] not in {'r','m','S','t'}:continue
        for num,name,typ in [(-1,'ctid',26),(-2,'xmin',27),(-3,'cmin',28),(-4,'xmax',27),(-5,'cmax',28),(-6,'tableoid',29)]:
            if any(a['attrelid']==rel['oid'] and a['attnum']==num for a in fx.select(raw,'pg_attribute')):continue
            a=fx.attribute(raw,rel['oid'],num,name,typ);a.update(attlen=6 if typ==26 else 4,attbyval=typ!=26,attnotnull=True,attislocal=True)


def defaults(raw):
    # Independent fixture constructor: constant false plus its actual pg_depend
    # shape, not an expectation/PASS emitted by the production validator.
    table=old._table(raw,'scope_grants')
    if table is None:return
    for a in table['attributes']:
        if a['attnum'] in (21,22) and a['attisdropped']:
            a.update(attlen=1,attbyval=True,attalign='c',attstorage='p',attislocal=True,attinhcount=0)
    live=[a for a in table['attributes'] if a['attname'] in present.FLAGS and not a['attisdropped']]
    for a in live:
        a.update(attlen=1,attbyval=True,attalign='c',attstorage='p',attndims=0,atttypmod=-1,attcollation=0,
                 attislocal=True,attinhcount=0,atthasmissing=True,attmissingval=[False])
        if any(d['adrelid']==table['oid'] and d['adnum']==a['attnum'] for d in fx.select(raw,'pg_attrdef')):continue
        oid=2000+a['attnum']
        tree={'raw':'{CONST :consttype 21 :consttypmod -1 :constcollid 0 :constlen 1 :constbyval true :constisnull false :location -1 :constvalue 1 [ 0 0 0 0 0 0 0 0 ]}','sql':'false'}
        fx.add(raw,'pg_attrdef',oid=oid,adrelid=table['oid'],adnum=a['attnum'],adbin=tree)
        fx.add(raw,'pg_depend',classid=raw['catalog_fields']['pg_attrdef']['oid'],objid=oid,objsubid=0,
               refclassid=raw['catalog_fields']['pg_class']['oid'],refobjid=table['oid'],refobjsubid=a['attnum'],deptype='a')


def remove_flag_defaults(raw):
    table=old._table(raw,'scope_grants');slots={a['attnum'] for a in table['attributes'] if a['attname'] in present.FLAGS}
    ids={d['oid'] for d in fx.select(raw,'pg_attrdef') if d['adrelid']==table['oid'] and d['adnum'] in slots}
    raw['rows']=[r for r in raw['rows'] if not(r['catalog']=='pg_attrdef' and r['values']['oid'] in ids or
                 r['catalog']=='pg_depend' and r['values']['classid']==raw['catalog_fields']['pg_attrdef']['oid'] and r['values']['objid'] in ids)]


def writers(raw,n,direction,base):
    for i,(name,(feature,renamed)) in enumerate(present.WRITERS.items()):
        enabled=n>=feature if direction=='U' else n>feature
        row=next((r for r in fx.select(raw,'pg_proc') if r['proname'] in (name,renamed) and r['oid']==base+i),None)
        if row is None:row=fx.function(raw,base+i,name)
        row.update(proname=renamed if enabled else name,pronamespace=13 if enabled else 10)
        raw['rows']=[r for r in raw['rows'] if not(r['catalog']=='pg_proc' and r['values']['prosrc']=='WRAPPER' and r['values']['proname']==name)]
        if enabled:fx.function(raw,base+100+i,name,body='WRAPPER')


def packet():
    # The old fixture supplies only explicitly modeled column source states;
    # new captures/50 cycles are freshly built, never old execution receipts.
    original,_=fx.path();standard={};events=[];refs=[];current=p.decode(original['W123'],'RawCatalog')
    def capture(stage):
        sysattrs(current);defaults(current);fx.source_defaults(current);raw=fx.encoded(current);standard[stage]=raw
        artifact=ref(stage,raw);refs.append(artifact);return artifact
    capture('W123')
    for cycle in ('U1','D1','U2'):
        numbers=range(152,169) if cycle!='D1' else range(168,151,-1)
        base=500 if cycle in ('U1','D1') else 600
        for n in numbers:
            phase=f'{cycle}_{n:04}';before=refs[-1]; prior=deepcopy(current)
            if n in (152,153,154,157,167):
                source=p.decode(original['W_'+phase],'RawCatalog')
                # Keep real modeled writer/default/system state from this path.
                source['rows']=[r for r in source['rows'] if r['catalog']!='pg_proc']+[deepcopy(r) for r in current['rows'] if r['catalog']=='pg_proc']
                current=source
            if n>=164:writers(current,n,'D' if cycle=='D1' else 'U',base)
            elif n==163 and cycle!='D1':
                for i,name in enumerate(present.WRITERS):fx.function(current,base+i,name)
            if cycle=='D1' and n==152:
                current['rows']=[r for r in current['rows'] if not(r['catalog']=='pg_proc' and r['values']['proname'] in present.WRITERS)]
            after=capture('W_'+phase)
            if n in (152,153,154,157,167):
                name,operation,names=old._rule(phase);oldtable=old._table(prior,name);newtable=old._table(current,name)
                attrs=(newtable if operation in ('CREATE_TABLE','ADD_COLUMNS') else oldtable)
                columns=[] if operation=='DROP_TABLE' else [{'name':name,'attnum':next(a['attnum'] for a in attrs['attributes'] if a['attname']==name)} for name in names]
                events.append({'phase_id':phase,'relation_key':['relation','public',name,'r'],'incarnation':str((newtable or oldtable)['oid']),
                               'operation':operation,'columns':columns,'before_capture':before,'after_capture':after})
            if n==163 and cycle=='U1':capture('W163')
            if n==168 and cycle!='D1':capture('W168_U1' if cycle=='U1' else 'W168_U2')
            if n==164 and cycle=='D1':capture('W163_D5')
            if n==152 and cycle=='D1':capture('W123_D12')
    capture('W168_U2_READBACK')
    evidence={'version':1,'binding':fx.BINDING,'cluster':'witness','source_files':old.MIGRATIONS,'captures':refs,'events':events}
    extra={'W168_U2_READBACK':standard['W168_U2_READBACK']};extra_refs=[{'stage':'W168_U2_READBACK','raw_catalog':refs[-1]}];steps=[]
    current=p.decode(extra['W168_U2_READBACK'],'RawCatalog')
    for phase in p.PRESENT_PHASE_IDS:
        _,direction,num=phase.split('_');n=int(num);before=extra_refs[-1]['raw_catalog']
        if n==167:
            table=old._table(current,'scope_grants')
            if direction=='D':
                remove_flag_defaults(current)
                for a in fx.select(current,'pg_attribute'):
                    if a['attrelid']==table['oid'] and a['attname'] in present.FLAGS:a.update(old._dropped(a))
            else:
                rel=next(r for r in fx.select(current,'pg_class') if r['oid']==table['oid'])
                for name in present.FLAGS:
                    rel['relnatts']+=1;fx.attribute(current,rel['oid'],rel['relnatts'],name,21,True)
                defaults(current)
                fx.source_defaults(current)
        writers(current,n,direction,600)
        stage='W_'+phase;raw=fx.encoded(current);extra[stage]=raw;after=ref(stage,raw)
        extra_refs.append({'stage':stage,'raw_catalog':after})
        path=present.phase_source(phase)
        steps.append({'phase_id':phase,'source_path':path,'source_sha256':present.program(PROGRAM)['sources'][path],
                      'before_capture':before,'after_capture':after,'command':ref('command-'+phase,b'PURE command-ref only')})
    extra['W_PRESENT_READBACK']=fx.encoded(current);extra_refs.append({'stage':'W_PRESENT_READBACK','raw_catalog':ref('W_PRESENT_READBACK',extra['W_PRESENT_READBACK'])})
    pe={'version':1,'binding':fx.BINDING,'route':'PRESENTLAYOUTCONFORMANCE','program':ref('program',PROGRAM),
        'source_files':present.program(PROGRAM)['sources'],'captures':extra_refs,'steps':steps,'readback_command':ref('command-readback',b'PURE command-ref only')}
    installed=fx.change_oids(current,10000)
    return standard,evidence,extra,pe,fx.encoded(installed)


def run(parts):
    standard,evidence,extra,pe,installed=parts
    return present.validate_present_layout(standard,evidence,extra,pe,installed,installed,
        binding=fx.BINDING,expected_server=fx.SERVER,program_bytes=PROGRAM)


def rebound(parts,stage,mutate):
    standard,evidence,extra,pe,installed=parts;raw=p.decode(extra[stage],'RawCatalog');mutate(raw)
    oldref=next(r['raw_catalog'] for r in pe['captures'] if r['stage']==stage)
    extra[stage]=fx.encoded(raw);newref={**oldref,'sha256':p.digest(extra[stage])}
    for item in pe['captures']:
        if item['raw_catalog']==oldref:item['raw_catalog']=newref
    for item in pe['steps']:
        for key in ('before_capture','after_capture'):
            if item[key]==oldref:item[key]=newref


class Present(unittest.TestCase):
    @classmethod
    def setUpClass(cls):cls.frozen=packet()
    def parts(self):return deepcopy(self.frozen)

    def test_complete50_different_raw_oids_equal_all_typed_fields(self):
        result=run(self.parts());self.assertEqual(result['status'],'PASS');self.assertEqual(len(result['capture_hashes']),52)
        self.assertFalse(result['execution_admission']);self.assertFalse(result['past_execution_proven'])
        self.assertEqual(result['terminal_layouts']['installed_before'],result['terminal_layouts']['witness'])
        terminal=p.decode(self.frozen[2]['W_PRESENT_READBACK'],'RawCatalog');grants=old._table(terminal,'scope_grants')
        self.assertEqual(grants['relnatts'],32);self.assertEqual([a['attnum'] for a in grants['attributes'] if a['attname'] in present.FLAGS],[31,32])
        self.assertTrue(all(a['attisdropped'] for a in grants['attributes'][20:30]))
        self.assertNotEqual(self.frozen[4],self.frozen[2]['W_PRESENT_READBACK'])

    def test_missing_extra_reordered_unknown_phase_and_capture_ids_refuse(self):
        for kind in ('missing','extra','order','unknown','capture_missing','capture_extra'):
            parts=self.parts();extra,pe=parts[2:4]
            if kind=='missing':pe['steps'].pop()
            elif kind=='extra':pe['steps'].append(deepcopy(pe['steps'][-1]))
            elif kind=='order':pe['steps'][0],pe['steps'][1]=pe['steps'][1],pe['steps'][0]
            elif kind=='unknown':pe['steps'][0]['phase_id']='P6_D_0168'
            elif kind=='capture_missing':extra.pop('W_P1_D_0168')
            else:extra['W_P6_D_0168']=extra['W_P5_U_0168']
            with self.subTest(kind=kind),self.assertRaises(p.ProtocolError):run(parts)

    def test_changed_source_cycle_program_and_initial_capture_refuse(self):
        for kind in ('source','source_set','cycle','program','initial','binding','command_alias'):
            parts=self.parts();pe=parts[3]
            if kind=='source':pe['steps'][0]['source_sha256']='f'*64
            elif kind=='source_set':pe['source_files'].pop(next(iter(pe['source_files'])))
            elif kind=='cycle':pe['steps'][0]['source_path']=pe['steps'][1]['source_path']
            elif kind=='program':pe['program']['sha256']='f'*64
            elif kind=='initial':pe['captures'][0]['raw_catalog']['sha256']='f'*64
            elif kind=='binding':pe['binding']['challenge']='e'*32
            else:pe['steps'][1]['command']=pe['steps'][0]['command']
            with self.subTest(kind=kind),self.assertRaises(p.ProtocolError):run(parts)
        with self.assertRaises(p.ProtocolError):present.program(PROGRAM+b' ')

    def test_changed_retained_cleared_tombstone_system_and_surviving_fields_refuse(self):
        for kind in ('retained','cleared','surviving','system','default','dependency','extra_slot','incarnation'):
            parts=self.parts();stage='W_P1_D_0167'
            def mutate(raw):
                table=old._table(raw,'scope_grants');attrs=fx.select(raw,'pg_attribute')
                if kind=='retained':next(a for a in attrs if a['attrelid']==table['oid'] and a['attnum']==21)['attalign']='d'
                elif kind=='cleared':next(a for a in attrs if a['attrelid']==table['oid'] and a['attnum']==21)['attnotnull']=True
                elif kind=='surviving':next(a for a in attrs if a['attrelid']==table['oid'] and a['attnum']==1)['attstorage']='x'
                elif kind=='system':next(a for a in attrs if a['attrelid']==table['oid'] and a['attnum']==-1)['attacl']={'raw':[],'entries':[]}
                elif kind=='extra_slot':next(r for r in fx.select(raw,'pg_class') if r['oid']==table['oid'])['relnatts']+=1
                elif kind=='incarnation':next(r for r in fx.select(raw,'pg_class') if r['oid']==table['oid'])['oid']=9999
                elif kind=='default':
                    stage_raw=p.decode(parts[2]['W_P1_U_0167'],'RawCatalog');return
                else:fx.add(raw,'pg_depend',classid=raw['catalog_fields']['pg_class']['oid'],objid=table['oid'],objsubid=21,refclassid=raw['catalog_fields']['pg_type']['oid'],refobjid=21,refobjsubid=0,deptype='n')
            if kind=='default':
                rebound(parts,'W_P1_U_0167',lambda raw:next(d for d in fx.select(raw,'pg_attrdef') if d['adrelid']==201 and d['adnum']==23)['adbin'].update(sql='true'))
            else:rebound(parts,stage,mutate)
            with self.subTest(kind=kind),self.assertRaises(p.ProtocolError):run(parts)

    def test_terminal_all_other_relation_layout_and_i0_i1_raw_preservation(self):
        parts=self.parts();installed=p.decode(parts[4],'RawCatalog')
        # A system field on the unrelated installation relation must participate.
        table=next(t for t in fx.select(installed,'pg_class') if t['relname']=='pre_0152_public_create_acl')
        attr=next(a for a in fx.select(installed,'pg_attribute') if a['attrelid']==table['oid'] and a['attnum']==-1);attr['attstorage']='x'
        parts=(*parts[:4],fx.encoded(installed));self.assertEqual(run(parts)['status'],'FAIL')
        parts=self.parts();after=p.decode(parts[4],'RawCatalog');fx.select(after,'pg_class')[0]['relpages']=1
        result=present.validate_present_layout(*parts[:4],parts[4],fx.encoded(after),binding=fx.BINDING,expected_server=fx.SERVER,program_bytes=PROGRAM)
        self.assertEqual(result['status'],'FAIL')
        self.assertFalse(next(x for x in result['checks'] if x['id']=='original_raw_preservation')['equal'])

    def test_no_standard_coverage_substitution_or_partial_projection(self):
        parts=self.parts();parts[0].pop('W123')
        with self.assertRaises(p.ProtocolError):run(parts)
        parts=self.parts();parts[0].pop('W_U2_0166')
        with self.assertRaises(p.ProtocolError):run(parts)
        parts=self.parts();rebound(parts,'W_P1_U_0167',lambda raw:fx.select(raw,'pg_attribute')[0].pop('attacl'))
        with self.assertRaises(p.ProtocolError):run(parts)



    def test_compare_route_is_explicit_and_fullhistory_never_falls_back(self):
        import witness_pg17 as pg
        parts=self.parts();standard,evidence,extra,pe,installed=parts
        historical_report=old.validate_layout(standard,evidence,expected_path='witness',binding=fx.BINDING,expected_server=fx.SERVER)
        present_report=run(parts);root=Path(__file__).resolve().parents[3]
        source_names=set((*c.SOURCE_FILES,*pg.SOURCE_FILES,*old.SOURCE_FILES,*p.SOURCE_FILES,*present.SOURCE_FILES))
        inputs={r['path']:r for r in evidence['captures']}
        inputs.update({r['raw_catalog']['path']:r['raw_catalog'] for r in pe['captures']})
        inputs.update({ref('installed-I0',installed)['path']:ref('installed-I0',installed)})
        args={'binding':fx.BINDING,'expected_server':fx.SERVER,'installed_layout':None,'witness_layout':evidence,
              'validator_sources':{name:p.digest((root/name).read_bytes()) for name in source_names},
              'inputs':list(inputs.values()),'layout_reports':[ref('standard-report',p.canonical(historical_report)),ref('present-report',p.canonical(present_report))],
              'present_layout':{'captures':extra,'evidence':pe,'program_bytes':PROGRAM}}
        result=c.compare(installed,installed,standard,layout_route='PRESENTLAYOUTCONFORMANCE',**args)
        self.assertEqual(result['status'],'PASS');self.assertEqual(result['identity_coverage']['layout_route'],'PRESENTLAYOUTCONFORMANCE')
        with self.assertRaises(p.ProtocolError):c.compare(installed,installed,standard,**args)
        with self.assertRaises(p.ProtocolError):c.compare(installed,installed,standard,layout_route='automatic',**args)
        with self.assertRaises(p.ProtocolError):c.compare(installed,installed,standard,layout_route='PRESENTLAYOUTCONFORMANCE',**{**args,'present_layout':None})
        with self.assertRaises(p.ProtocolError):c.compare(installed,installed,standard,layout_route='PRESENTLAYOUTCONFORMANCE',**{**args,'validator_sources':{k:v for k,v in args['validator_sources'].items() if k!=present.PROGRAM_PATH}})


if __name__=='__main__':unittest.main(verbosity=2)
