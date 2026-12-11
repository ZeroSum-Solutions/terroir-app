"""Source-owned, one-use retained seen metadata; never a model or a ledger."""
import struct
import weakref
import witness_protocol as p

SOURCE_FILES=('scripts/local/next-ten/witness_seen_v2.py',)
LIMIT=1024*1024
CACHE_LIMIT=64*1024*1024
MAX_KEYS=20000
MAX_KEY_BYTES=65536
HEADER=b'NTSEEN1\0'
STORE_BYTES=512
SNAPSHOT_BYTES=512
_MINT=object()


def _width(text,ledger):
    p.require(type(text) is str,'TYPE');size=0
    for offset in range(0,len(text),1024):
        ledger.step()
        for char in text[offset:offset+1024]:
            point=ord(char);p.require(not 0xD800<=point<=0xDFFF,'TYPE')
            size+=1 if point<128 else 2 if point<2048 else 3 if point<65536 else 4
        if size>MAX_KEY_BYTES:ledger.abort()
    return size


def _shape(seen,ledger):
    count=0;size=len(HEADER)+4
    for key,oids in seen.items():
        ledger.step();count+=1
        if count>MAX_KEYS:ledger.abort()
        size+=8+_width(key,ledger)
        for oid in oids:
            ledger.step();p.integer(oid,1,4294967295);size+=4
            if size>LIMIT:ledger.abort()
        if size>LIMIT:ledger.abort()
    return count,size


class SeenSnapshot:
    __slots__=('_store_ref','_payload','_context','_used','_closed','_charge')
    def __init__(self,store,payload,charge,token):
        p.require(token is _MINT,'TYPE')
        self._store_ref,self._payload,self._charge=weakref.ref(store),payload,charge
        self._context=store.source._context_sha;self._used=False;self._closed=False
    @property
    def _store(self):
        value=self._store_ref();p.require(value is not None,'TYPE');return value
    def close(self):self._store.close(self)


class SeenStore:
    """Exactly current+pending wrappers; all retained/transient bytes share cache."""
    def __init__(self,source,token):
        p.require(token is _MINT,'TYPE');self._source_ref=weakref.ref(source)
        self.current=self.pending=None;self.live_bytes=STORE_BYTES
        self._check_size(0)
    @property
    def source(self):
        value=self._source_ref();p.require(value is not None,'TYPE');return value
    def _check_size(self,extra):
        self.source.check()
        if self.source._cache_bytes+self.source._view_pending_bytes+self.live_bytes+extra>CACHE_LIMIT:
            self.source._poisoned=True;raise p.ProtocolError('LIMIT')
    def _reserve(self,count):
        self._check_size(count);self.live_bytes+=count
    def _release(self,count):self.live_bytes-=count
    def _inputs(self,inputs):
        p.require(inputs._seen_store is self and inputs._seen_source is self.source,'BINDING')
        inputs.budget.check();inputs.scratch.check()
    def _validate(self,snapshot):
        p.require(type(snapshot) is SeenSnapshot and snapshot._store is self and
            snapshot in (self.current,self.pending) and not snapshot._closed and
            snapshot._context==self.source._context_sha,'TYPE')
    def snapshot(self,inputs,seen):
        self._inputs(inputs);ledger=inputs.budget
        p.require(self.pending is None and (self.current is None or self.current._used),'TYPE')
        count,size=_shape(seen,ledger);charge=SNAPSHOT_BYTES+size
        # Builder/final bytes coexist; key temporaries fit the second size.
        transient=2*size+SNAPSHOT_BYTES
        self._reserve(transient);builder=payload=keypart=None
        try:
            ledger.fragment(size);builder=bytearray(size);builder[:len(HEADER)]=HEADER
            struct.pack_into('>I',builder,len(HEADER),count);offset=len(HEADER)+4
            for key,oids in seen.items():
                ledger.step();width=_width(key,ledger);ledger.fragment(width)
                keypart=key.encode('utf-8');struct.pack_into('>I',builder,offset,width);offset+=4
                builder[offset:offset+width]=keypart;offset+=width;keypart=None
                struct.pack_into('>I',builder,offset,len(oids));offset+=4
                for oid in oids:
                    ledger.step();struct.pack_into('>I',builder,offset,oid);offset+=4
            p.require(offset==size,'IDENTITY');ledger.fragment(size+SNAPSHOT_BYTES)
            payload=bytes(builder);builder.clear();builder=None
            result=SeenSnapshot(self,payload,charge,_MINT);payload=None
            if self.current is None:self.current=result
            else:self.pending=result
            self._release(transient-charge);return result
        except BaseException:
            if builder is not None:builder.clear()
            builder=payload=keypart=None;self._release(transient);raise
    def restore(self,inputs,snapshot):
        self._validate(snapshot)
        p.require(snapshot is self.current and not snapshot._used,'TYPE')
        snapshot._used=True;ledger=inputs.budget;payload=snapshot._payload
        offset=0;key=keybytes=None
        try:
            self._inputs(inputs)
            p.require(type(payload) is bytes and len(HEADER)+4<=len(payload)<=LIMIT,'SHAPE')
            p.require(payload[:len(HEADER)]==HEADER,'SHAPE');offset=len(HEADER)
            def number():
                nonlocal offset
                ledger.step();p.require(offset+4<=len(payload),'SHAPE')
                value=struct.unpack_from('>I',payload,offset)[0];offset+=4;return value
            count=number();p.integer(count,0,MAX_KEYS);result=inputs.scratch.mapping()
            for _ in range(count):
                width=number();p.integer(width,0,MAX_KEY_BYTES)
                p.require(offset+width<=len(payload),'SHAPE')
                for _part in range(0,width,1024):ledger.step()
                ledger.fragment(2*width);keybytes=payload[offset:offset+width];offset+=width
                try:key=keybytes.decode('utf-8','strict')
                except UnicodeDecodeError:raise p.ProtocolError('TYPE') from None
                keybytes=None;p.require(key not in result,'IDENTITY')
                oids=inputs.scratch.mapping();result[key]=oids
                n=number();p.integer(n,0,LIMIT//4)
                for _oid in range(n):
                    oid=number();p.integer(oid,1,4294967295)
                    p.require(oid not in oids,'IDENTITY');oids[oid]=True
                key=None
            p.require(offset==len(payload),'SHAPE');return result
        except BaseException:self.close(snapshot);raise
        finally:payload=key=keybytes=None
    def close(self,snapshot):
        if type(snapshot) is not SeenSnapshot or snapshot._store is not self:raise p.ProtocolError('TYPE')
        if snapshot._closed:return
        self._validate(snapshot);snapshot._payload=None;snapshot._closed=True
        self._release(snapshot._charge);snapshot._charge=0
        if snapshot is self.current:self.current=self.pending;self.pending=None
        else:self.pending=None
    def close_all(self):
        if self.pending is not None:self.close(self.pending)
        if self.current is not None:self.close(self.current)


def new_store(source):
    from witness_catalog_views import CatalogSourceV2
    p.require(type(source) is CatalogSourceV2,'TYPE');source.check()
    if source._cache_bytes+getattr(source,'_view_pending_bytes',0)+STORE_BYTES>CACHE_LIMIT:
        source._poisoned=True;raise p.ProtocolError('LIMIT')
    return SeenStore(source,_MINT)
