"""Synthetic catalog inputs only; never runtime receipts or production sources."""
from copy import deepcopy
import witness_protocol as p
import witness_fields as f
from witness_layout_sources import MIGRATIONS
import witness_layout as layout

SERVER = {'version_num':170006,'version':'17.6','encoding':'UTF8','integer_datetimes':True}
BINDING = {'version':1,'attempt_id':'1'*32,'challenge':'2'*32,
           'source':{'revision':'a'*40,'tree_sha256':'b'*64,'committed':True,'revision_role':'exact-committed-source'},
           **{k:'c'*64 for k in ('profile_sha256','manifest_sha256','installed_identity_sha256','protected_inventory_sha256')}}


def row(cat, **values):
    result = {}
    for field in f.FIELDS[cat]:
        if (cat,field) in f.EXCLUDED: continue
        kind = next(k for k,v in f.SCALARS[cat].items() if field in v)
        result[field] = None if field in f.NULLABLE[cat] else {'bool':False,'int':0,'float':0.0,'text':'','json':[]}[kind]
    result.update(values); return result


def add(raw, cat, **values):
    value = row(cat, **values); raw['rows'].append({'catalog':cat,'values':value})
    if cat in {'pg_trigger','pg_rewrite','pg_index'}:
        relfield,flag={'pg_trigger':('tgrelid','relhastriggers'),'pg_rewrite':('ev_class','relhasrules'),'pg_index':('indrelid','relhasindex')}[cat]
        for parent in select(raw,'pg_class'):
            if parent['oid']==value[relfield]:parent[flag]=True
    return value


def select(raw, cat): return [r['values'] for r in raw['rows'] if r['catalog']==cat]


def function(raw, oid, name, ns=10, body='BEGIN PERFORM pg_advisory_xact_lock(164,1); END'):
    return add(raw,'pg_proc',oid=oid,proname=name,pronamespace=ns,proowner=1,prolang=40,
               procost=1.0,prorows=0.0,prokind='f',provolatile='v',proparallel='u',
               prorettype=20,proargtypes=[],prosrc=body,probin=None,proconfig=None)


def attribute(raw, rel, number, name, typ=20, default=False):
    return add(raw,'pg_attribute',attrelid=rel,attname=name,atttypid=typ,attlen=16,
               attnum=number,attcacheoff=-1,atttypmod=-1,attalign='i',attstorage='p',
               attcompression='',attidentity='',attgenerated='',attnotnull=default,
               atthasdef=default,attacl=None,attoptions=None,attfdwoptions=None,attmissingval=None)


def table(raw, oid, name, columns):
    value = add(raw,'pg_class',oid=oid,relname=name,relnamespace=10,relowner=1,
                relkind='r',relpersistence='p',relreplident='d',relnatts=len(columns),relrowsecurity=True)
    specs = layout.PACKAGE_SPEC if name=='pilot_packages' else layout.GRANT_SPEC if name=='scope_grants' else None
    for i,column in enumerate(columns,1):
        a=attribute(raw,oid,i,column)
        if specs:
            typ,required,default=specs[i-1]
            a.update(atttypid={'uuid':20,'bool':21,'int4':22,'text':23,'timestamptz':25}[typ],attnotnull=required,atthasdef=default)
    return value


def basic():
    raw={'version':1,'server':deepcopy(SERVER),'scope':f.SCOPE.copy(),
         'catalog_fields':{cat:{'oid':1000+i,'columns':fields.copy()} for i,(cat,fields) in enumerate(f.FIELDS.items())},
         'rows':[],'installation':[]}
    for oid,name in [(10,'public'),(11,'pg_catalog'),(12,'scope_internal'),(13,'stock_internal'),(14,'auth'),(15,'storage')]:
        add(raw,'pg_namespace',oid=oid,nspname=name,nspowner=1,nspacl=None)
    for oid,name in [(1,'postgres'),(2,'authenticated'),(3,'scope_authorizer'),(4,'another_grantor')]:
        add(raw,'pg_authid',oid=oid,rolname=name,rolsuper=oid==1,rolinherit=True,rolcanlogin=oid==1,rolconnlimit=-1)
    add(raw,'pg_language',oid=40,lanname='internal',lanowner=1,lanpltrusted=False)
    function(raw,30,'catalog_io',11)
    function(raw,31,'gen_random_uuid',11)
    function(raw,32,'now',11)['prorettype']=25
    add(raw,'pg_collation',oid=81,collname='default',collnamespace=11,collowner=1,collencoding=-1)
    for oid,name,length,byval in [(20,'uuid',16,False),(21,'bool',1,True),(22,'int4',4,True),(23,'text',-1,False),(24,'trigger',4,True),(25,'timestamptz',8,True)]:
        add(raw,'pg_type',oid=oid,typname=name,typnamespace=11,typowner=1,typlen=length,typbyval=byval,
            typtype='b',typcategory='U',typisdefined=True,typdelim=',',typinput=30,typoutput=30,
            typalign='i',typstorage='p')
    table(raw,100,'pilot_packages',layout.PACKAGES)
    source_defaults(raw)
    return raw


def encoded(raw): return p.canonical(raw)


def change_oids(raw, delta):
    value=deepcopy(raw)
    for meta in value['catalog_fields'].values(): meta['oid']+=delta
    for item in value['rows']:
        cat,r=item['catalog'],item['values']
        for field,val in list(r.items()):
            if val is None: continue
            if field=='oid' or (cat,field) in f.REFS:
                r[field]=[x+delta if x else 0 for x in val] if isinstance(val,list) else val+delta if val else 0
            elif (cat,field) in f.ACLS:
                for entry in val['entries']:
                    for name in ('grantor','grantee'): entry[name]+=delta if entry[name] else 0
            elif (cat,field) in f.TREES:
                for name in ('vartype','varcollid','consttype','constcollid','funcid','funcresulttype'):
                    import re
                    r[field]['raw']=re.sub(':'+name+r' (\d+)',lambda m: ':'+name+' '+str(int(m[1])+delta if int(m[1]) else 0),r[field]['raw'])
    for item in value['rows']:
        for _,object_field,_ in f.ADDRESSES.get(item['catalog'],()):
            if item['values'][object_field]:item['values'][object_field]+=delta
    return value


def with_fk():
    raw=basic(); table(raw,101,'referenced',['id'])
    add(raw,'pg_class',oid=102,relname='referenced_pkey',relnamespace=10,relowner=1,relkind='i',relpersistence='p',relnatts=1,relreplident='n')
    attribute(raw,102,1,'id')
    add(raw,'pg_constraint',oid=200,conname='packages_parent_fk',connamespace=10,contype='f',
        convalidated=True,conrelid=100,confrelid=101,conindid=102,conislocal=True,
        confupdtype='a',confdeltype='r',confmatchtype='s',conkey=[1],confkey=[1],
        conpfeqop=None,conppeqop=None,conffeqop=None)
    for i,(name,rel,bits,other,side) in enumerate([
        ('RI_FKey_check_ins',100,5,101,'c'),('RI_FKey_check_upd',100,17,101,'c'),
        ('RI_FKey_restrict_del',101,9,100,'a'),('RI_FKey_noaction_upd',101,17,100,'a')]):
        fn=function(raw,300+i,name,11,body=name);fn['prorettype']=24
        add(raw,'pg_trigger',oid=400+i,tgrelid=rel,tgname=f'RI_ConstraintTrigger_{side}_{400+i}',tgfoid=300+i,
            tgtype=bits,tgenabled='O',tgisinternal=True,tgconstrrelid=other,tgconstrindid=102,
            tgconstraint=200,tgattr=[],tgargs='\\x')
    return raw


WRITERS={'pilot_commit_receipt':'pilot_commit_receipt_before_cost_recovery',
         'pilot_commit_pos_import':'commit_pos_import_v1',
         'pilot_begin_count':'pilot_begin_count_before_exact_slices',
         'pilot_commit_count':'pilot_commit_count_before_exact_slices'}


def path():
    current=basic(); captures={}; events=[]; refs=[]; grant_oid=None
    public=next(x for x in select(current,'pg_namespace') if x['nspname']=='public')
    public['nspacl']={'raw':['=UC/postgres'],'entries':[{'grantor':1,'grantee':0,'privilege_type':v,'is_grantable':False} for v in ('USAGE','CREATE')]}
    def capture(stage):
        source_defaults(current)
        captures[stage]=encoded(current)
        ref={'path':'/private/pure-fixtures/'+stage+'.json','sha256':p.digest(captures[stage])}
        refs.append(ref); return ref
    capture('W123')
    for cycle in ('U1','D1','U2'):
        nums=(152,153,154,157,167) if cycle!='D1' else (167,157,154,153,152)
        for num in nums:
            before=refs[-1]; phase=f'{cycle}_{num:04}'; name,op,names=layout._rule(phase)
            columns=[]
            if op=='CREATE_TABLE':
                grant_oid=200 if cycle=='U1' else 201
                backup=table(current,210 if cycle=='U1' else 211,'pre_0152_public_create_acl',['role_name','is_grantable']);backup['relnamespace']=12
                for a in select(current,'pg_attribute'):
                    if a['attrelid']==backup['oid']:a['atttypid']=23 if a['attnum']==1 else 21
                current['installation']=[{'role_name':'PUBLIC','is_grantable':False}]
                public['nspacl']['entries']=[x for x in public['nspacl']['entries'] if x['privilege_type']!='CREATE']
                public['nspacl']['raw']=['=U/postgres']
                table(current,grant_oid,'scope_grants',names)
                columns=[{'name':n,'attnum':i} for i,n in enumerate(names,1)]
            elif op=='DROP_TABLE':
                current['installation']=[]
                current['rows']=[x for x in current['rows'] if not(x['catalog']=='pg_class' and x['values']['oid'] in (210,211) or x['catalog']=='pg_attribute' and x['values']['attrelid'] in (210,211))]
                public['nspacl']['entries'].append({'grantor':1,'grantee':0,'privilege_type':'CREATE','is_grantable':False})
                public['nspacl']['raw']=['=UC/postgres']
                current['rows']=[x for x in current['rows'] if not (x['catalog']=='pg_class' and x['values']['oid']==grant_oid or x['catalog']=='pg_attribute' and x['values']['attrelid']==grant_oid)]
            else:
                rel=100 if name=='pilot_packages' else grant_oid
                cl=next(x for x in select(current,'pg_class') if x['oid']==rel)
                if op=='ADD_COLUMNS':
                    for n in names:
                        cl['relnatts']+=1; attribute(current,rel,cl['relnatts'],n,20 if name=='pilot_packages' else 21,name=='scope_grants')
                        columns.append({'name':n,'attnum':cl['relnatts']})
                else:
                    attrs=select(current,'pg_attribute')
                    for n in names:
                        att=next(a for a in attrs if a['attrelid']==rel and a['attname']==n)
                        columns.append({'name':n,'attnum':att['attnum']}); att.update(layout._dropped(att))
            after=capture('W_'+phase)
            events.append({'phase_id':phase,'relation_key':['relation','public',name,'r'],
                           'incarnation':str(100 if name=='pilot_packages' else grant_oid),
                           'operation':op,'columns':columns,'before_capture':before,'after_capture':after})
            if num==157 and cycle!='D1':
                for i,n in enumerate(WRITERS): function(current,(500 if cycle=='U1' else 600)+i,n)
                capture('W163' if cycle=='U1' else 'W_U2_0163')
            if num==167 and cycle!='D1':
                for r in select(current,'pg_proc'):
                    if r['proname'] in WRITERS: r['proname']=WRITERS[r['proname']]; r['pronamespace']=13
                for i,n in enumerate(WRITERS): function(current,(700 if cycle=='U1' else 800)+i,n,body='WRAPPER')
                capture('W168_U1' if cycle=='U1' else 'W168_U2')
            if num==167 and cycle=='D1':
                current['rows']=[x for x in current['rows'] if not(x['catalog']=='pg_proc' and x['values']['prosrc']=='WRAPPER')]
                for r in select(current,'pg_proc'):
                    if r['proname'] in WRITERS.values():
                        r['proname']=next(n for n,v in WRITERS.items() if v==r['proname']);r['pronamespace']=10
                capture('W163_D5')
            if num==152 and cycle=='D1':
                current['rows']=[x for x in current['rows'] if not(x['catalog']=='pg_proc' and x['values']['proname'] in WRITERS)]
                capture('W123_D12')
    capture('W168_U2_READBACK')
    evidence={'version':1,'binding':BINDING,'cluster':'witness','source_files':MIGRATIONS,
              'captures':refs,'events':events}
    return captures,evidence


def int_default(raw, value=750):
    table(raw,190,'default_sample',['amount'])
    attr=next(a for a in select(raw,'pg_attribute') if a['attrelid']==190)
    attr.update(atttypid=22,attlen=4,attbyval=True,atthasdef=True)
    definition=add(raw,'pg_attrdef',oid=191,adrelid=190,adnum=1,adbin=int_default_tree(value))
    add(raw,'pg_depend',classid=raw['catalog_fields']['pg_attrdef']['oid'],objid=191,objsubid=0,
        refclassid=raw['catalog_fields']['pg_class']['oid'],refobjid=190,refobjsubid=1,deptype='a')
    return definition


def int_default_tree(value):
    data=list(value.to_bytes(4,'little',signed=True))+[0]*4
    data=[n if n<128 else n-256 for n in data]
    return {'raw':'{CONST :consttype 22 :consttypmod -1 :constcollid 0 :constlen 4 :constbyval true :constisnull false :location -1 :constvalue 4 [ '+' '.join(map(str,data))+' ]}', 'sql':str(value)}


def complete_node(node):
    """Complete synthetic writer-shaped fixtures, never production acceptance."""
    from witness_node_fields import RULES, emitted_fields
    if type(node) is list:return [complete_node(x) for x in node]
    if type(node) is not dict or 'tag' not in node:return node
    node={key:complete_node(value) for key,value in node.items()};tag=node['tag']
    if tag not in RULES:return node
    fields=emitted_fields(tag,node)
    if fields is None:return node
    for name in fields:
        if name in node:continue
        rule=RULES[tag][name]
        if rule.startswith('ref:'):value=0 if rule.endswith(':0') else 20
        elif rule in ('integer','enum'):value=-1 if name in ('location','stmt_location','stmt_len') or 'typmod' in name.lower() else 0
        elif rule=='bool':value=False
        elif rule=='float':value=0.0
        elif rule=='bool-enum':value='and'
        else:value=None
        node[name]=value
    if tag=='TARGETENTRY' and node['resno']==0:node['resno']=1
    if tag=='RANGETBLENTRY' and node['eref'] is None:
        names=layout.PACKAGES if node.get('relid')==100 else ['other_id']
        node['eref']={'tag':'ALIAS','aliasname':'fixture_relation','colnames':[{'string':name} for name in names]}
    if tag=='RANGETBLENTRY' and node['rtekind']==0:
        node.update(relkind='r',inh=True,rellockmode=1)
    if tag=='VAR':node.update(varnosyn=node['varno'],varattnosyn=node['varattno'])
    if tag=='QUERY':node.update(commandType=1,canSetTag=True)
    return node


def source_defaults(raw):
    """Build coherent source-shaped mock defaults/dependencies before capture."""
    import witness_column_rules as columns
    managed={100,200,201}
    previous={d['oid'] for d in select(raw,'pg_attrdef') if d['adrelid'] in managed}
    raw['rows']=[r for r in raw['rows'] if not(r['catalog']=='pg_attrdef' and r['values']['adrelid'] in managed or
                 r['catalog']=='pg_depend' and r['values']['classid']==raw['catalog_fields']['pg_attrdef']['oid'] and r['values']['objid'] in previous)]
    for rel in select(raw,'pg_class'):
        spec=columns.PACKAGE_DEFAULTS if rel['relname']=='pilot_packages' else columns.GRANT_DEFAULTS if rel['relname']=='scope_grants' else None
        if spec is None:continue
        for attr in select(raw,'pg_attribute'):
            if attr['attrelid']!=rel['oid'] or attr['attisdropped']:continue
            kind=spec.get(attr['attname'])
            if kind is None:continue
            oid=50000+rel['oid']*100+attr['attnum']
            if kind in {'uuid','now'}:
                func,typ=(31,20) if kind=='uuid' else (32,25)
                tree={'raw':f'{{FUNCEXPR :funcid {func} :funcresulttype {typ} :funcretset false :funcvariadic false :funcformat 0 :funccollid 0 :inputcollid 0 :args <> :location -1}}','sql':'gen_random_uuid()' if kind=='uuid' else 'now()'}
            elif kind=='false':tree={'raw':'{CONST :consttype 21 :consttypmod -1 :constcollid 0 :constlen 1 :constbyval true :constisnull false :location -1 :constvalue 1 [ 0 0 0 0 0 0 0 0 ]}','sql':'false'}
            else:tree={'raw':'{CONST :consttype 23 :consttypmod -1 :constcollid 81 :constlen -1 :constbyval false :constisnull false :location -1 :constvalue 10 [ 40 0 0 0 98 111 116 116 108 101 ]}', 'sql':"'bottle'::text"}
            add(raw,'pg_attrdef',oid=oid,adrelid=rel['oid'],adnum=attr['attnum'],adbin=tree)
            add(raw,'pg_depend',classid=raw['catalog_fields']['pg_attrdef']['oid'],objid=oid,objsubid=0,
                refclassid=raw['catalog_fields']['pg_class']['oid'],refobjid=rel['oid'],refobjsubid=attr['attnum'],deptype='a')
