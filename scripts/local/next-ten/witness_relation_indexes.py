"""Exact secondary lookups; primary catalog rows keep original raw order."""
import witness_protocol as p

SOURCE_FILES=('scripts/local/next-ten/witness_relation_indexes.py',)
PRESENCE=(('pg_index','indrelid'),('pg_rewrite','ev_class'),('pg_trigger','tgrelid'))


class Relations:
    def __init__(self,ids):
        self.ids=ids;self.ledger=ids.budget
        self.owner=self.ledger.index_scope('relation_index');self.layouts=self.ledger.index_scope('layout_lists')
        self.attrs=self.owner.mapping();self.presence=self.owner.mapping()
        self.sorted=self.owner.mapping();self.ordinals=self.owner.mapping()
        for row in ids.rows['pg_attribute']:
            self.ledger.step();rel=row['attrelid']
            if rel not in self.attrs:self.attrs[rel]=self.owner.sequence()
            self.attrs[rel].append(row)
        for cat,field in PRESENCE:
            found=self.owner.mapping();self.presence[cat]=found
            for row in ids.rows[cat]:self.ledger.step();found[row[field]]=True
    def attributes(self,relation):
        self.ledger.step()
        if relation in self.sorted:return self.sorted[relation]
        value=self.layouts.sequence()
        for row in self.attrs.get(relation,()):self.ledger.step();value.append(row)
        with self.ledger.index_scope('layout_lists') as workspace:
            workspace._workspace(2*len(value))
            value._data.sort(key=lambda row:row['attnum'])
        self.sorted[relation]=value;return value
    def ordinals_for(self,relation,attrs):
        # Called at the old class-layout point AFTER its count predicate.
        number=0
        for row in attrs:
            self.ledger.step()
            if row['attnum']>0 and not row['attisdropped']:
                number+=1;self.ordinals[(relation,row['attnum'])]=number
    def ordinal(self,row):
        self.ledger.step();key=(row['attrelid'],row['attnum'])
        p.require(key in self.ordinals,'IDENTITY');return self.ordinals[key]
    def has(self,cat,relation):self.ledger.step();return relation in self.presence[cat]
