"""Pinned PG17 storage vectors; synthetic metadata, no runtime/SQL IO."""
from copy import deepcopy
import struct
import time
import unittest

import witness_protocol as p
import witness_pg17 as pg
import witness_test_fixtures as fx
from witness_identity import Identities


def catalog():
    raw = fx.basic()
    def typ(oid, name, length, byval, category, alignment='i', storage='p', **extra):
        return fx.add(raw, 'pg_type', oid=oid, typname=name, typnamespace=11,
                      typowner=1, typlen=length, typbyval=byval, typtype='b',
                      typcategory=category, typisdefined=True, typdelim=',',
                      typtypmod=-1, typalign=alignment, typstorage=storage, **extra)
    for oid, name in ((120,'cstring'),(121,'internal'),(122,'oid'),(123,'bytea'),(124,'anyarray')):
        typ(oid,name,-1,False,'P')
    char = typ(1000,'char',1,True,'Z','c')
    name = typ(1001,'name',64,False,'S','c',typelem=1000,typcollation=82)
    array_int = typ(1002,'_int4',-1,False,'A',storage='x',typelem=22)
    array_text = typ(1003,'_text',-1,False,'A',storage='x',typelem=23,typcollation=81)
    alias = typ(1101,'regclass',4,True,'N')
    fx.add(raw,'pg_collation',oid=82,collname='C',collnamespace=11,collowner=1,collencoding=-1)
    int4 = next(x for x in fx.select(raw,'pg_type') if x['oid']==22)
    text = next(x for x in fx.select(raw,'pg_type') if x['oid']==23)
    int4.update(typtypmod=-1,typcategory='N',typarray=1002)
    text.update(typtypmod=-1,typcategory='S',typarray=1003,typstorage='x',typcollation=81)
    types = {r['typname']:r['oid'] for r in fx.select(raw,'pg_type')}
    next_function = 2000
    def function(name, args, result):
        nonlocal next_function
        oid=next_function;next_function+=1
        row=fx.function(raw,oid,name,11)
        row.update(proargtypes=[types[x] for x in args],prorettype=types[result])
        return oid
    for row, prefix in ((name,'name'),(int4,'int4'),(text,'text')):
        for field,suffix,args,result in (
                ('typinput','in',('cstring',),prefix),
                ('typoutput','out',(prefix,),'cstring'),
                ('typreceive','recv',('internal',),prefix),
                ('typsend','send',(prefix,),'bytea')):
            row[field]=function(prefix+suffix,args,result)
    name['typsubscript']=function('raw_array_subscript_handler',('internal',),'internal')
    for row in (array_int,array_text):
        for field,fname,args,result in (
                ('typinput','array_in',('cstring','oid','int4'),'anyarray'),
                ('typoutput','array_out',('anyarray',),'cstring'),
                ('typreceive','array_recv',('internal','oid','int4'),'anyarray'),
                ('typsend','array_send',('anyarray',),'bytea'),
                ('typsubscript','array_subscript_handler',('internal',),'internal')):
            # Same qualified builtin identity is shared by both arrays.
            existing=next((r for r in fx.select(raw,'pg_proc') if r['proname']==fname),None)
            row[field]=existing['oid'] if existing else function(fname,args,result)
    return raw


def node(oid, data, *, length=-1):
    return {'tag':'CONST','consttype':oid,'constlen':length,'constbyval':False,
            'constisnull':data is None,
            'constvalue':None if data is None else [len(data),{'datum_bytes':list(data)}]}


def array(element, values, *, dims=None, lower=None, bitmap=False, text=False):
    dims=([len(values)] if values else []) if dims is None else dims
    lower=[1]*len(dims) if lower is None else lower
    meta=struct.pack('<'+'i'*(len(dims)*2),*dims,*lower)
    bits=bytearray((len(values)+7)//8) if bitmap else bytearray()
    for i,value in enumerate(values):
        if bitmap and value is not None:bits[i//8]|=1<<(i%8)
    cursor=(16+len(meta)+len(bits)+7)//8*8
    data=bytearray(meta+bits)+bytearray(cursor-16-len(meta)-len(bits))
    for value in values:
        if value is None:continue
        if text:
            raw=value.encode('utf8');data.extend(struct.pack('<I',(len(raw)+4)<<2)+raw)
            data.extend(bytes((-len(data))%4))
        else:data.extend(struct.pack('<i',value))
    return struct.pack('<IiiI',(16+len(data))<<2,len(dims),cursor if bitmap else 0,element)+data


class DatumTests(unittest.TestCase):
    def setUp(self):
        self.raw=catalog();self.ids=Identities(self.raw)

    def decode(self, oid, data, *, length=-1):
        return pg.datum(node(oid,data,length=length),self.ids)

    def refuses(self, oid, data, *, length=-1):
        with self.assertRaises(p.ProtocolError):self.decode(oid,data,length=length)

    def test_golden_single_int4_has_zero_stored_offset_and_derived_payload_at24(self):
        raw=bytes.fromhex('700000000100000000000000160000000100000001000000ffffffff')
        self.assertEqual(raw,array(22,[-1]))
        result=self.decode(1002,raw)
        self.assertEqual(result,['pg17-flat-array-v1',{'element':['type','pg_catalog','int4'],
                         'prefix':list(raw[:12]),'suffix':list(raw[16:])}])
        changed=bytearray(raw);changed[8:12]=struct.pack('<i',24)
        self.refuses(1002,changed)  # 24 with bitmap requires a different offset.

    def test_empty_null_and_allnull_are_distinct(self):
        empty=bytes.fromhex('40000000000000000000000016000000')
        self.assertEqual(array(22,[]),empty)
        self.assertIsNone(self.decode(1002,None))
        self.assertNotEqual(self.decode(1002,empty),self.decode(1002,array(22,[None,None],bitmap=True)))

    def test_one_through_six_dimensions_and_signed_lower_bounds(self):
        for ndim in range(1,7):
            raw=array(22,[2147483647,-2147483648],dims=[1]*(ndim-1)+[2],lower=[-9]*ndim)
            self.assertEqual(self.decode(1002,raw)[1]['suffix'],list(raw[16:]))
        self.refuses(1002,array(22,[1],dims=[1]*7))

    def test_null_bitmap_and_all_ones_retained_bitmap(self):
        for values in ([1,None,-2],[1,2,3],[None]*9):
            result=self.decode(1002,array(22,values,bitmap=True))
            self.assertEqual(result[0],'pg17-flat-array-v1')
        raw=bytearray(array(22,[1,None],bitmap=True));raw[24]|=128
        self.refuses(1002,raw)
        raw=bytearray(array(22,[1,None],bitmap=True));raw[25]=1
        self.refuses(1002,raw)

    def test_text_elements_empty_unicode_and_last_padding(self):
        for values in ([''],['a','é','🍷'],[None,'tail',None]):
            raw=array(23,values,bitmap=None in values,text=True)
            self.assertEqual(self.decode(1003,raw)[1]['suffix'],list(raw[16:]))
        raw=bytearray(array(23,['a'],text=True));raw[-1]=1
        self.refuses(1003,raw)
        raw=bytearray(array(23,['a'],text=True));raw.pop();raw[:4]=struct.pack('<I',len(raw)<<2)
        self.refuses(1003,raw)

    def test_text_corruption_and_unsupported_short_compressed_external(self):
        original=array(23,['abc'],text=True)
        for header in (1,2,3,8,4096):
            raw=bytearray(original);raw[24:28]=struct.pack('<I',header)
            self.refuses(1003,raw)
        for bad in (0,255):
            raw=bytearray(original);raw[28]=bad
            self.refuses(1003,raw)

    def test_array_header_dimensions_offsets_and_trailing_data_refuse(self):
        original=array(22,[1])
        for position,value in ((0,1),(4,-1),(4,7),(8,-1),(8,25),(12,23),(16,0),(16,-1),(16,2147483647),(20,2147483647)):
            raw=bytearray(original)
            raw[position:position+4]=int(value).to_bytes(4,'little',signed=value<0)
            self.refuses(1002,raw)
        self.refuses(1002,original+b'\0\0\0\0')
        raw=bytearray(original+b'\0\0\0\0');raw[:4]=struct.pack('<I',len(raw)<<2)
        self.refuses(1002,raw)
        self.refuses(1002,original[:15])
        self.refuses(1002,array(22,[1],dims=[65536,65536]))
        self.refuses(1002,array(22,[1],dims=[134217728]))

    def test_cross_cluster_header_oid_is_typed_but_literal_int_is_not(self):
        original=array(22,[22])
        expected=self.decode(1002,original)
        self.ids=Identities(fx.change_oids(self.raw,10000))
        self.assertEqual(pg.datum(node(11002,array(10022,[22])),self.ids),expected)
        self.assertNotEqual(pg.datum(node(11002,array(10022,[10022])),self.ids),expected)

    def test_name_prefix_and_tail_are_exact_literal_bytes(self):
        for text in ('','a'*63,'é'*31):
            raw=text.encode()+bytes(64-len(text.encode()))
            self.assertEqual(self.decode(1001,raw,length=64),['pg17-name-v1',list(raw)])
        raw=bytearray(64);raw[-1]=99
        self.assertNotEqual(self.decode(1001,raw,length=64),self.decode(1001,bytes(64),length=64))
        self.assertIsNone(self.decode(1001,None,length=64))
        self.refuses(1001,b'a'*64,length=64)
        self.refuses(1001,b'\xff\0'+bytes(62),length=64)

    def test_existing_signed_unsigned_octet_grammar_and_bounds(self):
        raw=node(1001,b'\0'+bytes(62)+b'\xff',length=64)
        raw['constvalue'][1]['datum_bytes'][-1]=-1
        self.assertEqual(pg.datum(raw,self.ids)[1][-1],-1)
        for bad in (-129,256,True,0.5):
            changed=deepcopy(raw);changed['constvalue'][1]['datum_bytes'][-1]=bad
            with self.assertRaises(p.ProtocolError):pg.datum(changed,self.ids)

    def test_malformed_null_advertisement_bool_and_wrong_abi_refuse(self):
        raw=node(1002,array(22,[1]))
        for field,value in (('constlen',True),('constbyval',0),('constisnull',1)):
            changed=deepcopy(raw);changed[field]=value
            with self.assertRaises(p.ProtocolError):pg.datum(changed,self.ids)
        changed=deepcopy(raw);changed['constvalue'][0]=True
        with self.assertRaises(p.ProtocolError):pg.datum(changed,self.ids)
        changed=deepcopy(raw);changed['constvalue'][0]=1048577
        with self.assertRaises(p.ProtocolError):pg.datum(changed,self.ids)
        changed=deepcopy(raw);changed['constisnull']=True
        with self.assertRaises(p.ProtocolError):pg.datum(changed,self.ids)
        with self.assertRaises(p.ProtocolError):pg.datum(raw,self.ids,abi={**pg.DATUM_ABI,'byteorder':'big'})

    def test_builtin_descriptor_spoof_and_missing_metadata_refuse(self):
        for oid,field,value in ((1001,'typelem',22),(1001,'typlen',63),(1001,'typalign','i'),
                (1002,'typcategory','U'),(1002,'typinput',30),(1002,'typsubscript',30),
                (22,'typarray',1003),(23,'typstorage','p'),(1003,'typcollation',82)):
            raw=catalog();row=next(r for r in fx.select(raw,'pg_type') if r['oid']==oid);row[field]=value
            ids=Identities(raw)
            const=node(1001,bytes(64),length=64) if oid==1001 else node(1003,array(23,['x'],text=True)) if oid in (23,1003) else node(1002,array(22,[1]))
            with self.subTest(oid=oid,field=field),self.assertRaises(p.ProtocolError):pg.datum(const,ids)
        raw=catalog();next(r for r in fx.select(raw,'pg_type') if r['oid']==1002)['typnamespace']=10
        with self.assertRaises(p.ProtocolError):pg.datum(node(1002,array(22,[1])),Identities(raw))

    def test_missing_regclass_type_is_not_a_missing_target_waiver(self):
        const={'consttype':1101,'constlen':4,'constbyval':True,'constisnull':False,
               'constvalue':[4,{'datum_bytes':list(struct.pack('<I',100)+bytes(4))}]}
        self.assertEqual(pg.datum(const,self.ids),['relation','public','pilot_packages','r'])
        for catalog_name,oid in (('pg_type',1101),('pg_class',100)):
            ids=Identities(catalog());ids.objects.pop((catalog_name,oid));ids.cache.pop((catalog_name,oid))
            with self.assertRaises(p.ProtocolError) as caught:pg.datum(const,ids)
            self.assertEqual(caught.exception.code,'IDENTITY')

    def test_static_errors_do_not_disclose_literal_sentinel(self):
        raw=bytearray(array(23,['SECRET_SENTINEL'],text=True));raw[24]=1
        with self.assertRaises(p.ProtocolError) as caught:self.decode(1003,raw)
        self.assertNotIn('SECRET_SENTINEL',str(caught.exception))

    def test_v2_budget_preserves_strict_name_array_and_literal_storage(self):
        import witness_semantic_budget as b
        import witness_semantic as semantic
        for oid,payload,length in ((1001,b'name'+bytes(60),64),
          (1002,array(22,[1,-1]),-1),(1003,array(23,['é','text'],text=True),-1)):
            ledger=b.new_budget_v2('a'*64,'b'*64,time.monotonic()+180)
            ids=Identities(self.raw,budget=ledger);const=node(oid,payload,length=length)
            actual=pg.datum(const,ids,budget=ledger)
            self.assertEqual(b''.join(semantic._chunks(actual,ledger)),p.canonical(pg.datum(const,self.ids)))

    def test_v2_budget_aborts_before_literal_byte_payload_copy(self):
        import witness_semantic_budget as b
        ledger=b.new_budget_v2('a'*64,'b'*64,time.monotonic()+180)
        ids=Identities(self.raw,budget=ledger);ledger.size=b.MAX_BYTES
        with self.assertRaises(b.BudgetAbort):pg.datum(node(1002,array(22,[1])),ids,budget=ledger)
        self.assertTrue(ledger.poisoned)


if __name__=='__main__':unittest.main()
