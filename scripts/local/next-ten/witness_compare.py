"""Pure complete selected-metadata normalization and conformance comparison."""
import json
from collections import Counter
import witness_protocol as p
import witness_fields as f
import witness_pg17 as pg17
import witness_nodes as nodes
from witness_identity import Identities, encoded
import witness_ri as ri

SOURCE_FILES = ('scripts/local/next-ten/witness_compare.py',
                'scripts/local/next-ten/witness_identity.py',
                *nodes.SOURCE_FILES, *ri.SOURCE_FILES,
                *tuple('scripts/local/next-ten/'+name+'.py' for name in (
                  'witness_semantic','witness_semantic_budget','witness_semantic_indexes',
                  'witness_semantic_pair','witness_semantic_sort','witness_relation_indexes',
                  'witness_object_groups_v2')))


def _computed_fields(objects):
    """Computed-field coverage is explicit in both semantic consumers."""
    reserved = set().union(*f.COMPUTED_FIELDS.values())
    p.require(all(not reserved.intersection(cols) for cols in f.FIELDS.values()), 'SOURCE')
    for record in objects:
        fields = record['fields']; expected = f.COMPUTED_FIELDS.get(record['catalog'], frozenset())
        p.require(reserved.intersection(fields) == expected, 'SHAPE')
        if 'multiplicity' in expected: p.integer(fields['multiplicity'], 1)


class _ObjectGroups:
    """Preserve raw-tuple injectivity while counting only identical occurrences."""
    def __new__(cls,rows,budget=None):
        if budget is not None:
            from witness_object_groups_v2 import ObjectGroupsV2
            return ObjectGroupsV2(rows,budget)
        return super().__new__(cls)

    def __init__(self, rows, budget=None):
        self.raw={cat:Counter(p.canonical(row) for row in rows[cat]) for cat in f.MULTISET_CATALOGS}
        self.groups={}

    def add(self,record,raw_row):
        cat=record['catalog'];key=encoded([cat,record['key']])
        signature=p.canonical(raw_row);semantic=p.canonical(record['fields'])
        p.require(not set().union(*f.COMPUTED_FIELDS.values()).intersection(record['fields']),'SHAPE')
        if key in self.groups:
            previous,original,normalized=self.groups[key]
            p.require(cat in f.MULTISET_CATALOGS and signature==original and semantic==normalized,'IDENTITY')
            previous['fields']['multiplicity']+=1
        else:
            if cat in f.MULTISET_CATALOGS:record['fields']['multiplicity']=1
            self.groups[key]=(record,signature,semantic)

    def finish(self):
        objects=[item[0] for item in self.groups.values()];_computed_fields(objects)
        for cat,counts in self.raw.items():
            records=[(record,signature) for record,signature,_ in self.groups.values() if record['catalog']==cat]
            total=sum(counts.values());signatures=[signature for _,signature in records]
            p.require(len(records)==len(counts) and len(set(signatures))==len(records),'IDENTITY')
            for record,signature in records:
                count=record['fields']['multiplicity'];p.integer(count,1,total)
                p.require(signature in counts and count==counts[signature],'IDENTITY')
            p.require(sum(record['fields']['multiplicity'] for record,_ in records)==total,'IDENTITY')
        return objects


def semantic_fields(catalog):
    """The per-object diff fingerprints every field, including multiplicity."""
    _computed_fields(catalog['objects'])
    result = {encoded([x['catalog'], x['key']]): x['fields'] for x in catalog['objects']}
    p.require(len(result) == len(catalog['objects']), 'IDENTITY'); return result


def normalize(raw, *, binding, expected_server):
    return _normalize(raw,binding=binding,expected_server=expected_server)


def normalize_v2(raw, *, binding, expected_server, deadline):
    from witness_semantic import normalize_catalog_v2
    return normalize_catalog_v2(raw,binding=binding,expected_server=expected_server,deadline=deadline)


def _normalize(raw, *, binding, expected_server, budget=None, owned=None):
    output=lambda values:list(values) if budget is None else budget.list(values)
    mapping=lambda values:dict(values) if budget is None else budget.map(values)
    mutable=lambda:{} if budget is None else budget.mapping()
    def sorted_output(values):
        if budget is None:return output(sorted(values,key=encode))
        from witness_semantic_sort import Output
        owned=Output(budget)
        try:
            for item in values:owned.append(item)
            owned.sort();return owned.emit()
        finally:owned.close()
    def encode(value):
        if budget is None:return encoded(value)
        from witness_semantic import fragment_bytes
        return fragment_bytes(value,budget,key=True)
    p.require(type(raw) is bytes, 'TYPE'); p.validate_record('Binding', binding)
    value = pg17.validate_raw(raw, expected_server=expected_server) if budget is None else pg17.owned_value(owned,raw,budget); ids = Identities(value,budget=budget)
    topology = ri.validate(ids); groups = _ObjectGroups(ids.rows,budget=budget); layouts = mutable()
    relations=None
    if budget is not None:
        from witness_relation_indexes import Relations
        relations=Relations(ids)
    for rel in ids.rows['pg_class']:
        if budget is not None:budget.step()
        p.require(rel['relkind'] in {'r','i','v','m','S','t','c'} and not rel['relispartition'], 'UNSUPPORTED')
        attrs = sorted((a for a in ids.rows['pg_attribute'] if a['attrelid'] == rel['oid']),key=lambda a:a['attnum']) if relations is None else relations.attributes(rel['oid'])
        if relations is None:positive=[a for a in attrs if a['attnum']>0]
        else:
            positive=relations.layouts.sequence()
            for attr in attrs:
                budget.step()
                if attr['attnum']>0:positive.append(attr)
        f.validate_attribute_count(rel['relnatts'],positive,budget=budget)
        if relations is not None:relations.ordinals_for(rel['oid'],attrs)
        layouts[encode(ids.ref('pg_class', rel['oid']))] = mapping({'oid': rel['oid'], 'relnatts': rel['relnatts'], 'attributes': output(attrs)})
    if budget is None:
        enum_order={}
        for row in ids.rows['pg_enum']:enum_order.setdefault(row['enumtypid'],[]).append(row)
        enum_order={row['oid']:i for rows in enum_order.values() for i,row in enumerate(sorted(rows,key=lambda x:x['enumsortorder']))}
    else:
        enum_buckets=budget.index_scope('enum_buckets');buckets=enum_buckets.mapping()
        enum_flat=budget.index_scope('enum_flat');enum_order=enum_flat.mapping()
        for row in ids.rows['pg_enum']:
            if row['enumtypid'] not in buckets:buckets[row['enumtypid']]=enum_buckets.sequence()
            buckets[row['enumtypid']].append(row)
        for rows in buckets.values():
            with budget.index_scope('enum_buckets') as temp:
                ordered=temp.sequence()
                for row in rows:ordered.append(row)
                temp._workspace(2*len(ordered));ordered._data.sort(key=lambda x:x['enumsortorder'])
                for i,row in enumerate(ordered):enum_order[row['oid']]=i
        enum_buckets.close()
    address_fields = {cat: {x for fields in groups for x in fields if x} for cat, groups in f.ADDRESSES.items()}
    for cat, rows in ids.rows.items():
        for row in rows:
            if cat == 'pg_attribute' and row['attisdropped']: continue
            if budget is not None:budget.step()
            key = ids.row_key(cat, row); fields = mutable()
            if cat == 'pg_class':
                for flag, subcat, relfield in [('relhasindex','pg_index','indrelid'),
                                               ('relhasrules','pg_rewrite','ev_class'),
                                               ('relhastriggers','pg_trigger','tgrelid')]:
                    actual = any(x[relfield]==row['oid'] for x in ids.rows[subcat]) if relations is None else relations.has(subcat,row['oid'])
                    p.require(not actual or row[flag], 'IDENTITY')
                    fields['actual_' + flag] = actual
            if cat == 'pg_attribute' and row['attnum'] > 0:
                if relations is None:
                    live=[a for a in layouts[encode(ids.ref('pg_class',row['attrelid']))]['attributes'] if a['attnum']>0 and not a['attisdropped']]
                    fields['live_ordinal']=next(i for i,a in enumerate(live,1) if a['attnum']==row['attnum'])
                else:fields['live_ordinal']=relations.ordinal(row)
            for field,val in ((name,row[name]) for name in f.POST_FIELDS[cat]):
                if budget is not None:budget.step()
                pair = (cat, field)
                if field == 'oid' or field in f.PHYSICAL.get(cat, ()) or field in address_fields.get(cat, ()): continue
                if pair in {('pg_class','relnatts'), ('pg_attribute','attnum')}: continue
                if cat == 'pg_enum' and field == 'enumsortorder': fields[field] = enum_order[row['oid']]; continue
                if cat == 'pg_class' and field == 'relname' and (row['oid'] in ids.toast or row['oid'] in ids.toast_indexes):
                    fields[field] = key; continue
                if cat == 'pg_type' and field == 'typname' and row['typrelid'] in ids.toast:
                    fields[field] = key; continue
                if cat == 'pg_trigger' and field == 'tgname' and row['tgisinternal']:
                    fields[field] = key; continue
                if val is None: fields[field] = None; continue
                if pair in f.ACLS:
                    fields[field] = sorted_output(mapping({'grantor': ids.ref('pg_authid', x['grantor']), 'grantee': ids.ref('pg_authid', x['grantee']), 'privilege': x['privilege_type'], 'grantable': x['is_grantable']}) for x in val['entries'])
                elif pair in f.SETTINGS:
                    fields[field] = sorted_output(mapping((k,x[k]) for k in f.SETTING_FIELDS[x['kind']] if k!='fingerprint') for x in val)
                elif pair in f.TREES:
                    relfield = f.TREES[pair]; relation = row[relfield] if relfield else None
                    fields[field] = mapping({'tree': nodes.normalize(nodes.parse(val['raw'],budget=budget), ids, relation,budget=budget), 'sql': val['sql']})
                elif pair in f.REFS:
                    refcat = f.REFS[pair]
                    fields[field] = output(ids.ref(refcat, x) for x in val) if pair in f.ARRAYS or field in {'proargtypes','indclass','indcollation'} else ids.ref(refcat, val)
                elif cat == 'pg_constraint' and field in {'conkey','confkey','confdelsetcols'}:
                    rel = row['confrelid'] if field == 'confkey' else row['conrelid']
                    fields[field] = output(ids.attribute(rel, x) for x in val)
                elif cat == 'pg_attrdef' and field == 'adnum': fields[field] = ids.attribute(row['adrelid'], val)
                elif cat == 'pg_trigger' and field == 'tgattr': fields[field] = output(ids.attribute(row['tgrelid'], x) for x in val)
                elif cat == 'pg_index' and field == 'indkey':
                    if row['indexprs']:
                        with nodes.parsed(row['indexprs']['raw'],budget=budget) as tree:
                            p.require(sum(x==0 for x in val)==len(nodes._list(tree)),'IDENTITY')
                    else:p.require(0 not in val,'IDENTITY')
                    fields[field] = output(ids.attribute(row['indrelid'], x) if x else output(('expression_column',)) for x in val)
                else: fields[field] = val
            if cat in f.ADDRESSES:
                fields['addresses'] = output(ids.address(row[cf], row[of], row[sf] if sf else 0) for cf, of, sf in f.ADDRESSES[cat])
            if budget is not None:
                if cat in f.MULTISET_CATALOGS:fields['multiplicity']=1
                fields.seal()
            record=mapping({'catalog':cat,'key':key,'fields':fields})
            groups.add(record, row)
    if budget is not None:enum_flat.close()
    objects = groups.finish()
    if budget is None:
        backup=[x for x in ids.rows['pg_class'] if x['relnamespace'] in
          {n['oid'] for n in ids.rows['pg_namespace'] if n['nspname']=='scope_internal'}
          and x['relname']=='pre_0152_public_create_acl']
    else:
        backup_owner=budget.index_scope('projection');namespaces=backup_owner.mapping();backup=backup_owner.sequence()
        for row in ids.rows['pg_namespace']:
            budget.step()
            if row['nspname']=='scope_internal':namespaces[row['oid']]=True
        for row in ids.rows['pg_class']:
            budget.step()
            if row['relnamespace'] in namespaces and row['relname']=='pre_0152_public_create_acl':backup.append(row)
    p.require(not value['installation'] or len(backup) == 1, 'IDENTITY')
    if budget is not None:backup_owner.close()
    for item in value['installation']:
        role = ['public_role'] if item['role_name'] == 'PUBLIC' else next(
            (ids.ref('pg_authid', x['oid']) for x in ids.rows['pg_authid'] if x['rolname'] == item['role_name']), None)
        p.require(role is not None, 'IDENTITY')
        objects.append(mapping({'catalog':'installation','key':output(('pre_0152_public_create_acl',role)),
                        'fields':mapping({'is_grantable':item['is_grantable']})}))
    if budget is None:ordered=output(sorted(objects,key=encode))
    else:objects.sort();ordered=objects.emit()
    result = {'version': 1, 'binding': binding, 'capture_sha256': p.digest(raw),
              'field_manifest_sha256': p.digest(p.canonical(list(pg17.field_manifest()))),
              'objects': ordered,
              'reference_map': mapping((encode(output(address)),key) for address,key in ids.cache.items()),
              'attribute_map': mapping((encode(output(address)),ids.attribute(*address) if not row['attisdropped'] else output(('dropped_column',ids.ref('pg_class',address[0]),address[1]))) for address,row in ids.attributes.items()),
              'raw_layout': layouts if budget is None else layouts.seal(), 'ri_topology': topology}
    if budget is not None:return mapping(result)
    p.validate_record('SemanticCatalog', result); return result


def logical(catalog):
    _computed_fields(catalog['objects'])
    return {'objects': catalog['objects'], 'ri_topology': catalog['ri_topology']}


def other_attribute(attr, ids, *, owner=None):
    """Unmanaged cross-cluster projection; ACL entry order remains significant."""
    projected = {} if owner is None else owner.plain_mapping()
    for name,val in (attr.items() if owner is None else ((name,attr[name]) for name in f.POST_FIELDS['pg_attribute'])):
        if owner is not None:owner.ledger.step()
        if name in f.PHYSICAL.get('pg_attribute', ()): continue
        pair = ('pg_attribute', name)
        if owner is not None:owner._workspace(1)
        if pair in f.REFS: projected[name] = ids.ref(f.REFS[pair], val)
        elif pair in f.ACLS and val is not None:
            if owner is None:
                projected[name] = [{**x,'grantor':ids.ref('pg_authid',x['grantor']),'grantee':ids.ref('pg_authid',x['grantee'])} for x in val['entries']]
            else:
                entries=owner.plain_sequence();projected[name]=entries
                for item in val['entries']:
                    row=owner.plain_mapping((name,item[name]) for name in f.ACL_FIELDS)
                    row['grantor']=ids.ref('pg_authid',item['grantor']);row['grantee']=ids.ref('pg_authid',item['grantee'])
                    owner._mutate(lambda:entries.append(row))
        else: projected[name] = val
    return projected


def unmanaged_relation(key):
    return key[:3] not in (['relation','public','pilot_packages'],['relation','public','scope_grants'])


def unmanaged_layout_item(key,attrs,ids,*,owner=None):
    values=(other_attribute(attr,ids,owner=owner) for attr in attrs)
    return encoded(key),list(values) if owner is None else owner.plain_sequence(values)


def other_layout_items(raw, *, expected_server):
    """Ordered complete unmanaged layout items, without retaining a full map."""
    value=pg17.validate_raw(raw,expected_server=expected_server);ids=Identities(value)
    for row in ids.rows['pg_class']:
        key=ids.ref('pg_class',row['oid'])
        if not unmanaged_relation(key):continue
        attrs=sorted((a for a in ids.rows['pg_attribute'] if a['attrelid']==row['oid']),key=lambda a:a['attnum'])
        yield unmanaged_layout_item(key,attrs,ids)


def other_layout(raw, *, expected_server):
    """All unmodelled slots remain exact; managed lifecycle allowances are separate."""
    return dict(other_layout_items(raw,expected_server=expected_server))


def compare(installed_before, installed_after, witness_stages, *, binding, expected_server,
            installed_layout, witness_layout, validator_sources, inputs, layout_reports,
            layout_route='FULLHISTORY', present_layout=None):
    """All source/receipt provenance is independently replayed by the proof layer.

    LayoutEvidence itself is replayed here as well; a caller's PASS report is never
    accepted. Raw byte maps are keyed by fixed stage identifiers.
    """
    import witness_layout as layout
    p.validate_record('Binding', binding)
    stages = {k: normalize(v, binding=binding, expected_server=expected_server) for k, v in witness_stages.items()}
    required = {'W123','W163','W168_U1','W163_D5','W123_D12','W168_U2','W168_U2_READBACK','W_U2_0163'}
    p.require(required <= set(stages), 'SHAPE')
    before = normalize(installed_before, binding=binding, expected_server=expected_server)
    after = normalize(installed_after, binding=binding, expected_server=expected_server)
    witness_report = layout.validate_layout(witness_stages, witness_layout, expected_path='witness', binding=binding, expected_server=expected_server)
    p.enum(layout_route, ('FULLHISTORY','PRESENTLAYOUTCONFORMANCE'))
    present_sources=()
    if layout_route == 'FULLHISTORY':
        p.require(present_layout is None, 'BINDING')
        installed_report = layout.validate_layout(installed_layout['raw_captures'], installed_layout['evidence'], expected_path='installed', binding=binding, expected_server=expected_server)
        p.require(pg17.validate_raw(next(reversed(installed_layout['raw_captures'].values())), expected_server=expected_server)
                  == pg17.validate_raw(installed_before, expected_server=expected_server), 'BINDING')
        extra_raws=list(installed_layout['raw_captures'].values())
    else:
        p.require(installed_layout is None, 'BINDING')
        p.exact(present_layout, ('captures','evidence','program_bytes'))
        import witness_present_layout as present
        installed_report=present.validate_present_layout(witness_stages,witness_layout,
            present_layout['captures'],present_layout['evidence'],installed_before,installed_after,
            binding=binding,expected_server=expected_server,program_bytes=present_layout['program_bytes'])
        present_sources=present.SOURCE_FILES;extra_raws=list(present_layout['captures'].values())
    raw_inputs = [installed_before, installed_after, *witness_stages.values(), *extra_raws]
    all_hashes = sorted({p.digest(raw) for raw in raw_inputs})
    p.require({x['sha256'] for x in inputs} == set(all_hashes) and len({x['path'] for x in inputs}) == len(inputs), 'HASH')
    p.require({x['sha256'] for x in layout_reports} == {p.digest(p.canonical(x)) for x in (witness_report, installed_report)} and len(layout_reports) == 2, 'HASH')
    required_sources = set((*SOURCE_FILES, *pg17.SOURCE_FILES, *layout.SOURCE_FILES, *p.SOURCE_FILES, *present_sources))
    p.require(set(validator_sources) == required_sources, 'SOURCE')
    checks = []
    def check(name, actual, expected):
        checks.append({'id': name, 'input_sha256s': all_hashes,
                       'actual': p.digest(p.canonical(actual)), 'expected': p.digest(p.canonical(expected)), 'equal': actual == expected})
    # Source0152 stores only the affected CREATE entries, then preserves them
    # through extension cycles; paired canonical DOWN removes this metadata.
    def backup_rows(stage):
        return [x for x in stages[stage]['objects'] if x['catalog'] == 'installation']
    def backup_table(stage):
        return any(x['catalog'] == 'pg_class' and x['key'] ==
                   ['relation','scope_internal','pre_0152_public_create_acl','r'] for x in stages[stage]['objects'])
    expected_backup = {}
    public = next(x for x in stages['W123']['objects'] if x['catalog'] == 'pg_namespace' and x['key'] == ['namespace','public'])
    for acl in public['fields']['nspacl'] if public['fields']['nspacl'] is not None else [
            {'grantee':public['fields']['nspowner'],'privilege':'CREATE','grantable':True}]:
        role = acl['grantee']
        if acl['privilege'] == 'CREATE' and (role == ['public_role'] or role in
                [['role',n] for n in ('anon','authenticated','service_role')]):
            key = encoded(role); expected_backup[key] = expected_backup.get(key, False) or acl['grantable']
    expected_backup = sorted([{'catalog':'installation','key':['pre_0152_public_create_acl',json.loads(k)],
                              'fields':{'is_grantable':v}} for k,v in expected_backup.items()], key=encoded)
    for stage in sorted(required):
        absent = stage in {'W123','W123_D12'}
        check('installation_presence_' + stage, backup_table(stage), not absent)
        check('installation_rows_' + stage, backup_rows(stage), [] if absent else expected_backup)
    if layout_route == 'PRESENTLAYOUTCONFORMANCE': check('present_layout_status',installed_report['status'],'PASS')
    check('installed_raw_preservation', pg17.validate_raw(installed_before, expected_server=expected_server), pg17.validate_raw(installed_after, expected_server=expected_server))
    check('extension_down_logical_restore', logical(stages['W163_D5']), logical(stages['W163']))
    check('canonical_down_logical_restore', logical(stages['W123_D12']), logical(stages['W123']))
    check('final_reapply_logical', logical(stages['W168_U2']), logical(stages['W168_U1']))
    check('final_independent_readback', pg17.validate_raw(witness_stages['W168_U2_READBACK'], expected_server=expected_server), pg17.validate_raw(witness_stages['W168_U2'], expected_server=expected_server))
    check('installed_witness_semantics', logical(before), logical(stages['W168_U2']))
    for label, left, right in [('extension_down_layout',witness_stages['W163_D5'],witness_stages['W163']),
                               ('canonical_down_layout',witness_stages['W123_D12'],witness_stages['W123']),
                               ('final_reapply_layout',witness_stages['W168_U2'],witness_stages['W168_U1']),
                               ('installed_witness_layout',installed_before,witness_stages['W168_U2'])]:
        check(label, other_layout(left, expected_server=expected_server), other_layout(right, expected_server=expected_server))
    observed = semantic_fields(before)
    expected = semantic_fields(stages['W168_U2'])
    identities = sorted(set(observed) | set(expected))
    for i, identity in enumerate(identities):
        actual = {k:p.digest(p.canonical(v)) for k,v in observed.get(identity, {}).items()}
        wanted = {k:p.digest(p.canonical(v)) for k,v in expected.get(identity, {}).items()}
        check('semantic_fields_' + str(i), actual if identity in observed else None, wanted if identity in expected else None)
    writers = {'pilot_commit_receipt': 'pilot_commit_receipt_before_cost_recovery',
               'pilot_commit_pos_import': 'commit_pos_import_v1',
               'pilot_begin_count': 'pilot_begin_count_before_exact_slices',
               'pilot_commit_count': 'pilot_commit_count_before_exact_slices'}
    for name, private in writers.items():
        for stage in ('W168_U1','W163_D5','W168_U2'):
            baseline = stages['W_U2_0163'] if stage == 'W168_U2' else stages['W163']
            originals = [x for x in baseline['objects'] if x['catalog'] == 'pg_proc' and x['key'][1:3] == ['public', name]]
            p.require(len(originals) == 1, 'IDENTITY'); obj = originals[0]
            wanted = obj['key'] if stage == 'W163_D5' else ['function','stock_internal',private,obj['key'][3]]
            later = next((x for x in stages[stage]['objects'] if x['key'] == wanted), None)
            p.require(later is not None, 'IDENTITY')
            old_body = {k: obj['fields'][k] for k in ('prosrc','probin')}
            check('writer_body_' + name + '_' + stage, {k: later['fields'][k] for k in old_body}, old_body)
            old_ids = [addr for addr, key in baseline['reference_map'].items() if key == obj['key']]
            new_ids = [addr for addr, key in stages[stage]['reference_map'].items() if key == wanted]
            check('writer_oid_' + name + '_' + stage, new_ids, old_ids)
    result = {'version': 1, 'binding': binding, 'inputs': inputs, 'validator_sources': validator_sources,
              'layout_reports': layout_reports, 'identity_coverage': {'object_keys': identities, 'installed': sorted(observed), 'witness': sorted(expected)},
              'checks': checks, 'status': 'PASS' if all(x['equal'] for x in checks) else 'FAIL'}
    if layout_route == 'PRESENTLAYOUTCONFORMANCE':
        result['identity_coverage'].update(layout_route=layout_route,past_execution_proven=False,execution_admission=False)
    p.validate_record('ComparisonReport', result); return result
