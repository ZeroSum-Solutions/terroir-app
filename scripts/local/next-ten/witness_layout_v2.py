"""Streaming historical layout replay; shared v1 predicates, explicit v2 output."""
import witness_protocol as p
import witness_layout as old
import witness_column_rules as column_rules
import hashlib

SOURCE_FILES=('scripts/local/next-ten/witness_layout_v2.py',*old.SOURCE_FILES)


def standard_order():
    from witness_proof_phases import standard_stages
    return standard_stages()


def managed(source,stage):
    # The view contains only the two Source-managed relations. All other fields
    # remain present in authenticated raw evidence and complete semantic hashes.
    from witness_catalog_views import plain_view
    result=plain_view(source.view(stage)['facts']['managed'])
    for table in result.values():
        if table is not None:table['column_types']={int(key):value for key,value in table['column_types'].items()}
    return result


def layout_fingerprint(source,stage,*,mode):
    p.enum(mode,('unmanaged','present'))
    return source.view(stage)['sections'][mode]


def validate_layout_v2(source,evidence):
    p.validate_record('LayoutEvidence',evidence);p.validate_binding(evidence['binding'],source.binding)
    p.require(evidence['cluster']=='witness' and evidence['source_files']==old.MIGRATIONS,'SOURCE')
    stages=standard_order();refs=[source.reference(stage) for stage in stages]
    p.require(evidence['captures']==refs,'BINDING')
    p.require(len({ref['path'] for ref in refs})==58,'IDENTITY')
    first=managed(source,stages[0]);old.initial_tables(first['pilot_packages'],first['scope_grants'])
    used=set();seen={'scope_grants':set(),'pilot_packages':{first['pilot_packages']['oid']}}
    prior=first
    for i,stage in enumerate(stages):
        source.check()
        with source.predicate(stage) as inputs:inputs.defaults()
        current=managed(source,stage)
        if i:
            for name in sorted(old.MANAGED):
                before,after=prior[name],current[name]
                matches=[(n,event) for n,event in enumerate(evidence['events']) if
                    event['before_capture']==refs[i-1] and event['after_capture']==refs[i]
                    and event['relation_key']==['relation','public',name,'r']]
                if before==after:p.require(not matches,'SOURCE');continue
                p.require(len(matches)==1,'SOURCE');n,event=matches[0]
                old._transition(before,after,event);used.add(n)
                if before is None:
                    p.require(after['oid'] not in seen[name],'IDENTITY');seen[name].add(after['oid'])
        old.historical_boundary(stage,current['pilot_packages'],current['scope_grants'])
        prior=current
    p.require(used==set(range(len(evidence['events']))),'SOURCE')
    old.historical_end(stages,evidence['events'],prior['pilot_packages'])
    return {'version':2,'kind':'next-ten-historical-layout-v2','binding':source.binding,
      'epoch':source.epoch,'cluster':'witness','capture_hashes':[ref['sha256'] for ref in refs],
      'events_validated':len(used),'execution_admission':False,'source_files':old.MIGRATIONS,'status':'PASS'}
