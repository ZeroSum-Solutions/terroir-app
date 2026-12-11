"""Tracked v2 multiset groups; shared semantic predicates, original row order."""
import witness_protocol as p
import witness_fields as f
from witness_semantic import fragment_bytes,equal_fragments
from witness_semantic_sort import Output

SOURCE_FILES=('scripts/local/next-ten/witness_object_groups_v2.py',)


class ObjectGroupsV2:
    def __init__(self,rows,budget):
        self.budget=budget
        self.counter_owner=budget.index_scope('raw_counter');self.raw=self.counter_owner.mapping()
        self.memo_owner=budget.index_scope('raw_memo');self.signatures=self.memo_owner.mapping()
        self.owner=budget.index_scope('groups');self.groups=self.owner.mapping()
        self.conservation=budget.index_scope('conservation');self.catalogs=self.conservation.mapping()
        for cat in f.MULTISET_CATALOGS:
            counts=self.counter_owner.mapping();self.raw[cat]=counts
            self.catalogs[cat]=self.conservation.sequence()
            for row in rows[cat]:
                budget.step();signature=fragment_bytes(budget.map(row),budget)
                self.signatures[id(row)]=signature;counts[signature]=counts.get(signature,0)+1
    def add(self,record,raw_row):
        cat=record['catalog'];key=(cat,fragment_bytes(record['key'],self.budget,key=True))
        signature=self.signatures[id(raw_row)] if cat in f.MULTISET_CATALOGS else None
        if key in self.groups:
            previous,original,count=self.groups[key]
            p.require(cat in f.MULTISET_CATALOGS and signature==original and
                equal_fragments(record['fields'],previous['fields'],self.budget),'IDENTITY')
            self.groups[key]=(previous,original,count+1)
        else:
            self.groups[key]=(record,signature,1)
            if cat in f.MULTISET_CATALOGS:self.catalogs[cat].append(key)
    def finish(self):
        budget=self.budget
        for key in self.groups:
            record,signature,count=self.groups[key]
            if record['catalog'] in f.MULTISET_CATALOGS:
                p.require(count==self.raw[record['catalog']][signature],'IDENTITY')
                if count!=1:
                    fields=budget.map((k,count if k=='multiplicity' else v) for k,v in record['fields'].items())
                    record=budget.map((k,fields if k=='fields' else v) for k,v in record.items())
                    self.groups[key]=(record,signature,count)
        for cat,counts in self.raw.items():
            total=0
            with budget.index_scope('conservation') as scratch:
                seen=scratch.mapping()
                for key in self.catalogs[cat]:
                    record,signature,count=self.groups[key]
                    p.require(signature not in seen,'IDENTITY');seen[signature]=True;total+=count
                p.require(len(self.catalogs[cat])==len(counts) and total==sum(counts.values()),'IDENTITY')
        self.conservation.close()
        output=Output(budget)
        for record,_,_ in self.groups.values():output.append(record)
        from witness_compare import _computed_fields
        _computed_fields(output)
        self.counter_owner.close();self.memo_owner.close();self.owner.close()
        return output
