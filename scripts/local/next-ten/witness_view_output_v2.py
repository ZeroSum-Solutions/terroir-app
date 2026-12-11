"""One pending view, bounded and owned by its original live semantic ledger."""
from collections.abc import Mapping,Sequence
import witness_protocol as p
import witness_semantic as semantic
import witness_semantic_budget as budgets
from witness_semantic_indexes import IndexSequence

SOURCE_FILES=('scripts/local/next-ten/witness_view_output_v2.py',)
VIEW_LIMIT=1024*1024
CACHE_LIMIT=64*1024*1024
# Conservative pinned-CPython object/backing/holder/reference metadata bounds.
HEADER=512
OWNER_BYTES=2048
CONTAINER=512
SLOT=64
SCALAR=128


class _PendingMap(dict):pass
class _PendingList(list):pass


class FrozenMap(Mapping):
    __slots__=('_data','_next','__weakref__')
    def __getitem__(self,key):return self._data[key]
    def __iter__(self):return iter(self._data)
    def __len__(self):return len(self._data)


class FrozenList(Sequence):
    __slots__=('_data','_next','__weakref__')
    def __getitem__(self,key):return self._data[key]
    def __len__(self):return len(self._data)
    def __eq__(self,other):return isinstance(other,Sequence) and len(self)==len(other) and all(a==b for a,b in zip(self,other))


def _clear(head,*,frozen):
    value=following=None
    try:
        while head is not None:
            value=head;following=value._next
            if frozen:
                if value._data is not None:value._data.clear()
            elif type(value) is _PendingMap:dict.clear(value)
            else:list.clear(value)
            value._next=None
            if not frozen:value._owner=None
            head=following
    finally:value=following=None


def _clear_tree(value):
    if type(value) is FrozenMap:
        for child in value._data.values():_clear_tree(child)
        value._data.clear()
    elif type(value) is FrozenList:
        for child in value._data:_clear_tree(child)
        value._data.clear()


def _unlink(head):
    value=following=None
    try:
        while head is not None:
            value=head;following=value._next;value._next=None;head=following
    finally:value=following=None


class PendingView:
    """No graph escapes on failure; successful freeze transfers to cache only."""
    def __init__(self,source,model):
        semantic.validate_catalog_v2(model);source.check()
        self.source,self.ledger=source,model._budget
        self.shape=0;self.maps=0;self.keys=0;self.charge=0;self.retained=0;self._head=self._frozen=None
        self.root=self.encoded=self.result=None;self.committed=False;self.closed=False
        self.scratch=self.ledger.index_scope('projection')
        try:self._reserve(OWNER_BYTES)
        except BaseException:self.close();raise
    def _reserve(self,count):
        self.source.check();self.ledger.check()
        if self.source._cache_bytes+self.source._seen_store.live_bytes+self.source._view_pending_bytes+count>CACHE_LIMIT:
            self.ledger.abort()
        self.source._view_pending_bytes+=count;self.charge+=count
    def _shape(self,count):
        self.ledger.step()
        if self.shape+count+1>VIEW_LIMIT:self.ledger.abort()
        self.shape+=count
    def _scalar_charge(self,value):
        return SCALAR+(4*len(value) if type(value) is str else 0)
    def _compound(self,kind):
        self._shape(2);self._reserve(CONTAINER);self.scratch._workspace(1)
        self.ledger.step() # Prepay cleanup before this real storage exists.
        value=kind();value._owner=self;value._used=False;value._next=self._head;self._head=value
        if kind is _PendingMap:self.maps+=1
        return value
    def mapping(self):return self._compound(_PendingMap)
    def sequence(self):return self._compound(_PendingList)
    def _owned(self,value):
        return type(value) in (_PendingMap,_PendingList) and value._owner is self
    def put(self,value,key,child,*,depth=0):
        from witness_projection_v2 import _quoted_size
        self.ledger.check();p.require(type(value) is _PendingMap and value._owner is self,'TYPE')
        if type(key) is int:
            p.integer(key,-9223372036854775808);self.ledger.fragment(20);key=str(key)
        p.require(type(key) is str and key not in value,'TYPE')
        self._shape(_quoted_size(key,self.ledger)+1+(1 if value else 0));self.keys+=1
        self._reserve(SLOT+self._scalar_charge(key));self.scratch._workspace(1)
        child=self._attach(child,depth)
        self.ledger.step();dict.__setitem__(value,key,child)
    def append(self,value,child,*,depth=0):
        self.ledger.check();p.require(type(value) is _PendingList and value._owner is self,'TYPE')
        self._shape(1 if value else 0);self._reserve(SLOT);self.scratch._workspace(1)
        child=self._attach(child,depth)
        self.ledger.step();list.append(value,child)
    def _attach(self,value,depth):
        result=value if self._owned(value) else self.copy(value,depth)
        if self._owned(result):
            p.require(not result._used,'TYPE');result._used=True
        return result
    def copy(self,value,depth=0):
        from witness_projection_v2 import _quoted_size
        self.ledger.enter(depth)
        if isinstance(value,Mapping):
            result=self.mapping()
            for key,child in value.items():self.put(result,key,child,depth=depth+1)
            return result
        if isinstance(value,list) or type(value) is IndexSequence:
            result=self.sequence()
            for child in value:self.append(result,child,depth=depth+1)
            return result
        size=_quoted_size(value,self.ledger) if type(value) is str else sum(len(x) for x in budgets.scalar_chunks(value,self.ledger))
        self._shape(size);self._reserve(self._scalar_charge(value));self.ledger.fragment(size)
        return value
    def _freeze(self,value,depth=0):
        self.ledger.enter(depth)
        if type(value) in (_PendingMap,_PendingList):
            p.require(value._owner is self,'TYPE')
            count=len(value);cost=CONTAINER+SLOT*count
            self._reserve(cost);self.retained+=cost;self.scratch._workspace(1+count)
            self.ledger.step(2+count) # Prepay unlink and all frozen cleanup edges.
            result=object.__new__(FrozenMap if type(value) is _PendingMap else FrozenList)
            result._data=None;result._next=self._frozen;self._frozen=result
            result._data={} if type(value) is _PendingMap else []
            if type(value) is _PendingMap:
                for key,child in value.items():
                    keycost=self._scalar_charge(key);self._reserve(keycost);self.retained+=keycost
                    result._data[key]=self._freeze(child,depth+1)
            else:
                for child in value:result._data.append(self._freeze(child,depth+1))
            return result
        self.ledger.step();cost=self._scalar_charge(value);self._reserve(cost);self.retained+=cost
        return value
    def publish(self,key,root):
        from witness_projection_v2 import encoded
        self.root=root;p.require(self._owned(root) and not root._used,'TYPE');root._used=True
        # Encoder sizing+write retain keyed scratch and buffer/result overlap.
        self._reserve(2*(self.shape+1)+SCALAR+24576+SLOT*8*self.keys+CONTAINER*2*self.maps)
        self.encoded=encoded(root,self.ledger,self.scratch,limit=VIEW_LIMIT)
        p.require(len(self.encoded)==self.shape+1,'IDENTITY')
        self.result=self._freeze(root);self._reserve(HEADER);self.retained+=HEADER
        # Break the cleanup chain before publication: parent->child plus a
        # child's cleanup backedge must not make committed views GC cycles.
        _unlink(self._frozen);self._frozen=None
        new_size=self.source._cache_bytes+self.retained
        self.source.check();self.ledger.check()
        p.require(len(self.source._cache)<111 and key not in self.source._cache,'LIMIT')
        try:
            self.source._cache[key]=self.result;self.source._cache_bytes=new_size
            self.committed=True
        except BaseException:
            if self.source._cache.get(key) is self.result:self.source._cache.pop(key)
            raise
        return self.result
    def close(self):
        if self.closed:return
        # No check/deadline here; actual storage clears before charge release.
        _clear(self._head,frozen=False);self._head=None
        if not self.committed:
            if self.result is not None:_clear_tree(self.result)
            _clear(self._frozen,frozen=True)
        self._frozen=None;self.root=self.encoded=self.result=None
        self.scratch.close()
        self.source._view_pending_bytes-=self.charge;self.charge=0;self.closed=True
    def __enter__(self):return self
    def __exit__(self,*_):self.close()
