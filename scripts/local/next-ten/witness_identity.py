"""PG17 qualified object and typed subobject identities; no runtime IO."""
import json
import witness_protocol as p
import witness_fields as f

SOURCE_FILES = ('scripts/local/next-ten/witness_identity.py',)


def encoded(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'))


class Identities:
    def __init__(self, raw, *, budget=None):
        self.budget=budget
        if budget is not None:budget.bind_input(raw)
        self.owner=None if budget is None else budget.index_scope('identity')
        make=lambda:{} if self.owner is None else self.owner.mapping()
        self.rows=make();self.objects=make();self.cache=make();self.active=set()
        for cat in f.FIELDS:self.rows[cat]=[] if self.owner is None else self.owner.sequence()
        self.catalogs=make()
        for cat in f.POST_CATALOGS:self.catalogs[raw['catalog_fields'][cat]['oid']]=cat
        self.attributes=make();self.toast=make();self.toast_indexes=make()
        for item in raw['rows']:
            cat, row = item['catalog'], item['values']; self.rows[cat].append(row)
            if 'oid' in row:
                address = (cat, row['oid']); p.require(address not in self.objects, 'IDENTITY');                self.objects[address] = row
            if cat == 'pg_attribute':
                key = (row['attrelid'], row['attnum']); p.require(key not in self.attributes, 'IDENTITY');                self.attributes[key] = row
            if cat == 'pg_class' and row['reltoastrelid']:
                p.require(row['reltoastrelid'] not in self.toast, 'IDENTITY'); self.toast[row['reltoastrelid']] = row['oid']
        for row in self.rows['pg_index']:
            if row['indrelid'] in self.toast:
                p.require(row['indexrelid'] not in self.toast_indexes, 'IDENTITY')
                self.toast_indexes[row['indexrelid']] = row['indrelid']
        for key in self.objects: self.ref(*key)
        seen_owner=None if budget is None else budget.index_scope('collision_seen')
        seen = {} if seen_owner is None else seen_owner.mapping()
        for address, key in self.cache.items():
            ident = self.encoded(key); p.require(ident not in seen, 'IDENTITY');seen[ident] = address
        if seen_owner is not None:seen_owner.close()


    def _list(self, values):return list(values) if self.budget is None else self.budget.list(values)

    def encoded(self, value):
        if self.budget is None:return encoded(value)
        from witness_semantic import fragment_bytes
        return fragment_bytes(value,self.budget,key=True)

    def get(self, catalog, oid):
        p.integer(oid, 1, 4294967295); p.require((catalog, oid) in self.objects, 'IDENTITY')
        return self.objects[(catalog, oid)]

    def ref(self, catalog, oid):
        p.integer(oid, 0, 4294967295)
        if self.budget is not None:self.budget.step()
        if oid == 0: return self._list(('public_role',) if catalog == 'pg_authid' else ('none', catalog))
        address = (catalog, oid)
        if address in self.cache:return self.cache[address]
        p.require(address not in self.active, 'IDENTITY')
        if self.budget is not None:self.budget.enter(len(self.active)+1)
        self.active.add(address)
        try:
            key=self._resolve(catalog,oid,self.get(catalog,oid))
            self.cache[address]=key
            return key
        finally:self.active.remove(address)

    def _resolve(self,catalog,oid,row):
        def ref(cat, field): return self.ref(cat, row[field])
        def ns(field): return self.get('pg_namespace', row[field])['nspname']
        if catalog == 'pg_namespace': key = self._list(('namespace', row['nspname'],))
        elif catalog == 'pg_authid': key = self._list(('role', row['rolname'],))
        elif catalog in {'pg_database', 'pg_tablespace', 'pg_language', 'pg_am'}:
            prefix = {'pg_database': 'dat', 'pg_tablespace': 'spc', 'pg_language': 'lan', 'pg_am': 'am'}[catalog]
            key = self._list((catalog[3:], row[prefix + 'name'],))
        elif catalog == 'pg_class':
            if oid in self.toast: key = self._list(('toast', self.ref('pg_class', self.toast[oid]),))
            elif oid in self.toast_indexes: key = self._list(('toast_index', self.ref('pg_class', self.toast_indexes[oid]),))
            else: key = self._list(('relation', ns('relnamespace'), row['relname'], row['relkind'],))
        elif catalog == 'pg_type':
            if row['typrelid'] in self.toast: key = self._list(('toast_type', ref('pg_class', 'typrelid'),))
            else: key = self._list(('type', ns('typnamespace'), row['typname'],))
        elif catalog == 'pg_proc': key = self._list(('function', ns('pronamespace'), row['proname'], self._list(self.ref('pg_type', t) for t in row['proargtypes']),))
        elif catalog == 'pg_constraint':
            owner = ref('pg_class', 'conrelid') if row['conrelid'] else ref('pg_type', 'contypid')
            key = self._list(('constraint', owner, row['conname'],))
        elif catalog == 'pg_trigger':
            if row['tgisinternal']:
                con = self.get('pg_constraint', row['tgconstraint']); p.require(con['contype'] == 'f', 'UNSUPPORTED')
                p.require(not con['conparentid'] and not row['tgparentid'], 'UNSUPPORTED')
                side = 'check' if row['tgrelid'] == con['conrelid'] else 'action'
                function = ref('pg_proc', 'tgfoid')
                # A self-FK uses the RI function to distinguish the side.
                if con['conrelid'] == con['confrelid']:
                    side = 'check' if function[2].startswith('RI_FKey_check_') else 'action'
                key = self._list(('internal_fk', ref('pg_constraint', 'tgconstraint'), ref('pg_class', 'tgrelid'), side, row['tgtype'], function, ['no_parent'],))
            else: key = self._list(('trigger', ref('pg_class', 'tgrelid'), row['tgname'],))
        elif catalog == 'pg_attrdef': key = self._list(('default', self.attribute(row['adrelid'], row['adnum']),))
        elif catalog == 'pg_policy': key = self._list(('policy', ref('pg_class', 'polrelid'), row['polname'],))
        elif catalog == 'pg_operator': key = self._list(('operator', ns('oprnamespace'), row['oprname'], ref('pg_type', 'oprleft'), ref('pg_type', 'oprright'),))
        elif catalog in {'pg_opclass', 'pg_opfamily'}:
            prefix = 'opc' if catalog == 'pg_opclass' else 'opf'
            key = self._list((catalog[3:], ns(prefix + 'namespace'), row[prefix + 'name'], ref('pg_am', prefix + 'method'),))
        elif catalog == 'pg_collation': key = self._list(('collation', ns('collnamespace'), row['collname'], row['collencoding'],))
        elif catalog == 'pg_extension': key = self._list(('extension', row['extname'],))
        elif catalog == 'pg_rewrite': key = self._list(('rewrite', ref('pg_class', 'ev_class'), row['rulename'],))
        elif catalog == 'pg_enum': key = self._list(('enum', ref('pg_type', 'enumtypid'), row['enumlabel'],))
        elif catalog == 'pg_default_acl': key = self._list(('default_acl', ref('pg_authid', 'defaclrole'), ref('pg_namespace', 'defaclnamespace'), row['defaclobjtype'],))
        elif catalog == 'pg_auth_members': key = self._list(('membership', ref('pg_authid', 'roleid'), ref('pg_authid', 'member'), ref('pg_authid', 'grantor'),))
        elif catalog == 'pg_transform': key = self._list(('transform', ref('pg_type', 'trftype'), ref('pg_language', 'trflang'),))
        elif catalog == 'pg_amop': key = self._list(('amop', ref('pg_opfamily', 'amopfamily'), ref('pg_type', 'amoplefttype'), ref('pg_type', 'amoprighttype'), row['amopstrategy'], row['amoppurpose'],))
        elif catalog == 'pg_amproc': key = self._list(('amproc', ref('pg_opfamily', 'amprocfamily'), ref('pg_type', 'amproclefttype'), ref('pg_type', 'amprocrighttype'), row['amprocnum'],))
        else: raise p.ProtocolError('UNSUPPORTED')
        return key

    def attribute(self, relation, number):
        p.integer(relation, 1, 4294967295); p.integer(number, -6, 32767)
        rel = self.ref('pg_class', relation)
        if number == 0: return self._list(('whole_row', rel))
        if number < 0:
            names = {-1: 'ctid', -2: 'xmin', -3: 'cmin', -4: 'xmax', -5: 'cmax', -6: 'tableoid'}
            return self._list(('system_column', rel, names[number]))
        p.require((relation, number) in self.attributes, 'IDENTITY'); row = self.attributes[(relation, number)]
        p.require(not row['attisdropped'], 'IDENTITY')
        return self._list(('column', rel, row['attname']))

    def type_relation(self, typ):
        relation = self.get('pg_type', typ)['typrelid']; p.require(relation != 0, 'UNSUPPORTED'); return relation

    def address(self, classid, oid, subid=0):
        p.require(classid in self.catalogs, 'UNSUPPORTED'); cat = self.catalogs[classid]
        if cat == 'pg_class' and subid: return self.attribute(oid, subid)
        p.require(subid == 0, 'UNSUPPORTED'); return self.ref(cat, oid)

    def row_key(self, cat, row):
        if 'oid' in row: return self.ref(cat, row['oid'])
        if cat == 'pg_attribute': return self.attribute(row['attrelid'], row['attnum'])
        if cat in f.SUBJECT:
            parent, field = f.SUBJECT[cat]; return self._list((cat[3:], self.ref(parent, row[field])))
        if cat in f.ADDRESSES:
            keys = []
            for cf, of, sf in f.ADDRESSES[cat]: keys.append(self.address(row[cf], row[of], row[sf] if sf else 0))
            extra = [row[x] for x in ('deptype', 'provider', 'privtype') if x in row]
            return self._list((cat[3:], *keys, *extra))
        if cat == 'pg_db_role_setting': return self._list(('role_setting', self.ref('pg_database', row['setdatabase']), self.ref('pg_authid', row['setrole'])))
        raise p.ProtocolError('UNSUPPORTED')
