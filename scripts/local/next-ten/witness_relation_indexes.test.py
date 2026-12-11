"""Actual old/indexed predicate, raw order, JSON and first-error parity."""
from copy import deepcopy
import time
import unittest
import witness_test_fixtures as fx
import witness_compare as c
import witness_semantic as semantic
import witness_protocol as p


def both(raw):
    wire=fx.encoded(raw)
    old=c.normalize(wire,binding=fx.BINDING,expected_server=fx.SERVER)
    new=c.normalize_v2(wire,binding=fx.BINDING,expected_server=fx.SERVER,deadline=time.monotonic()+180)
    return old,new


class RelationTests(unittest.TestCase):
    def test_interleaved_out_of_order_attrs_and_stale_flags_exact(self):
        raw=fx.basic();attrs=[row for row in raw['rows'] if row['catalog']=='pg_attribute']
        others=[row for row in raw['rows'] if row['catalog']!='pg_attribute']
        raw['rows']=attrs[::-1]+others
        fx.select(raw,'pg_class')[0].update(relhasindex=True,relhasrules=True,relhastriggers=True)
        old,new=both(raw)
        self.assertEqual(b''.join(semantic.iter_canonical_v2(new)),p.canonical(old))
        self.assertEqual(new._budget.index_live,0)
        self.assertGreater(new._budget.diagnostic()['index_cumulative'],0)
        semantic.release_catalog_v2(new)
    def test_enum_and_layout_lifetimes_have_named_peaks_and_close(self):
        raw=fx.basic();typ=deepcopy(fx.select(raw,'pg_type')[0])
        typ.update(oid=500,typname='owned_enum',typnamespace=10,typtype='e')
        raw['rows'].append({'catalog':'pg_type','values':typ})
        for oid,label,order in ((501,'second',2.0),(502,'first',1.0)):
            fx.add(raw,'pg_enum',oid=oid,enumtypid=500,enumlabel=label,enumsortorder=order)
        old,new=both(raw)
        self.assertEqual(b''.join(semantic.iter_canonical_v2(new)),p.canonical(old))
        stats=new._budget.diagnostic()
        for name in ('enum_buckets','enum_flat','layout_lists','relation_index'):
            self.assertGreater(stats['index_category_peak'][name],0)
            self.assertEqual(stats['index_categories'][name],0)
        semantic.release_catalog_v2(new)

    def test_strict_json_and_multifault_first_refusal_parity(self):
        for value in (True,1.0,None,'1',[],{},'missing'):
            raw=fx.basic();row=fx.select(raw,'pg_attribute')[0]
            if value=='missing':row.pop('attrelid')
            else:row['attrelid']=value
            # A later independent failure must not replace the first raw error.
            fx.select(raw,'pg_class')[0]['relkind']='unknown'
            codes=[]
            for version in (1,2):
                try:
                    if version==1:c.normalize(fx.encoded(raw),binding=fx.BINDING,expected_server=fx.SERVER)
                    else:c.normalize_v2(fx.encoded(raw),binding=fx.BINDING,expected_server=fx.SERVER,deadline=time.monotonic()+180)
                except p.ProtocolError as error:codes.append(error.code)
            self.assertEqual(len(codes),2);self.assertEqual(codes[0],codes[1])


if __name__=='__main__':unittest.main()
