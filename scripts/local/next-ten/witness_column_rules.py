"""Source-required defaults and default dependencies at every layout capture.

Pins are supplied by the historical/present source program. No execution proof,
SQL, deparsed-only acceptance or reconstruction of unavailable captures here.
"""
import witness_protocol as p
import witness_nodes as nodes
from witness_identity import Identities

SOURCE_FILES = ('scripts/local/next-ten/witness_column_rules.py',)
PACKAGE_DEFAULTS = {'id':'uuid','package_kind':'bottle','created_at':'now'}
GRANT_DEFAULTS = {'id':'uuid','granted_at':'now',**{name:'false' for name in (
    'can_view_catalog','view_cost','can_receive','can_correct','enter_cost','can_service',
    'can_count','can_manage_collection','can_reconcile_pos','can_manage_places','can_place_sealed')}}


def expected_tree(kind):
    if kind in {'uuid','now'}:
        name,typ=('gen_random_uuid','uuid') if kind=='uuid' else ('now','timestamptz')
        return {'tag':'FUNCEXPR','funcid':['function','pg_catalog',name,[]],
                'funcresulttype':['type','pg_catalog',typ],'funcretset':False,'funcvariadic':False,
                'funcformat':0,'funccollid':['none','pg_collation'],'inputcollid':['none','pg_collation'],
                'args':None,'location':-1}
    typ,length,byval,value=('bool',1,True,[1,[0]*8]) if kind=='false' else ('text',-1,False,[10,[40,0,0,0,98,111,116,116,108,101]])
    p.require(kind in {'false','bottle'}, 'SOURCE')
    return {'tag':'CONST','consttype':['type','pg_catalog',typ],'consttypmod':-1,
            'constcollid':['none','pg_collation'] if kind=='false' else ['collation','pg_catalog','default',-1],
            'constlen':length,'constbyval':byval,'constisnull':False,'location':-1,'constvalue':value}


def validate_defaults(raw,*,inputs=None):
    if inputs is None:ids=Identities(raw)
    else:
        from witness_projection_v2 import validate_inputs
        ids=validate_inputs(inputs,raw)
    choose=(lambda rows,predicate:[row for row in rows if predicate(row)]) if inputs is None else inputs.select
    catalogs=raw['catalog_fields']
    for rel in ids.rows['pg_class']:
        if ids.ref('pg_namespace',rel['relnamespace'])!=['namespace','public']:continue
        spec=PACKAGE_DEFAULTS if rel['relname']=='pilot_packages' else GRANT_DEFAULTS if rel['relname']=='scope_grants' else None
        if spec is None:continue
        attrs=choose(ids.rows['pg_attribute'],lambda a:a['attrelid']==rel['oid'] and a['attnum']>0)
        numbers={a['attnum'] for a in attrs} if inputs is None else inputs.numbers(attrs)
        definitions=choose(ids.rows['pg_attrdef'],lambda d:d['adrelid']==rel['oid'])
        p.require(all(d['adnum'] in numbers for d in definitions), 'IDENTITY')
        for attr in attrs:
            kind=spec.get(attr['attname']) if not attr['attisdropped'] else None
            defs=choose(definitions,lambda d:d['adnum']==attr['attnum'])
            p.require(attr['atthasdef'] is (kind is not None) and len(defs)==int(kind is not None), 'SOURCE')
            if kind is None:
                if attr['attisdropped']:
                    for dep in ids.rows['pg_depend']:
                        p.require(not(dep['refclassid']==catalogs['pg_class']['oid'] and dep['refobjid']==rel['oid']
                                      and dep['refobjsubid']==attr['attnum']), 'IDENTITY')
                continue
            definition=defs[0]
            actual=nodes.normalize(nodes.parse(definition['adbin']['raw']),ids,rel['oid']) if inputs is None else inputs.tree(definition,rel['oid'])
            p.require(actual==expected_tree(kind), 'SOURCE')
            expected_sql={'uuid':'gen_random_uuid()','now':'now()','bottle':"'bottle'::text",'false':'false'}[kind]
            p.require(definition['adbin']['sql']==expected_sql, 'SOURCE')
            outgoing=choose(ids.rows['pg_depend'],lambda d:d['classid']==catalogs['pg_attrdef']['oid'] and d['objid']==definition['oid'])
            p.require(len(outgoing)==1, 'IDENTITY');dep=outgoing[0]
            p.require(dep['objsubid']==0 and dep['refclassid']==catalogs['pg_class']['oid'] and dep['refobjid']==rel['oid']
                      and dep['refobjsubid']==attr['attnum'] and dep['deptype']=='a', 'IDENTITY')
