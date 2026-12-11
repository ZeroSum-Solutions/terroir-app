"""Source-minted, composition-only side indexes with exact storage lifetimes."""
from collections.abc import Mapping

SOURCE_FILES=('scripts/local/next-ten/witness_semantic_indexes.py',)
POLICY='semantic-index-live-200000-fragment67108864-cpython3.14.6-sort2'
MAX_LIVE=200000
CATEGORIES=frozenset(('identity','collision_seen','relation_index','layout_lists','ri',
    'enum_buckets','enum_flat','groups','raw_counter','raw_memo','conservation',
    'output','sort_workspace','nodes','projection','diff'))
_MINT=object()


def tracked(value):return type(value) in (IndexMap,IndexSequence,Scope)


def scope(ledger,category):
    ledger.check()
    if category not in CATEGORIES:ledger.abort()
    value=Scope(ledger,category,_MINT);ledger._index_scopes.add(value);return value


def _key(value,ledger,depth=0):
    ledger.enter(depth)
    if type(value) in (str,bytes,int):return
    if type(value) is not tuple or len(value)>64:ledger.abort()
    for item in value:_key(item,ledger,depth+1)


class Scope:
    def __init__(self,ledger,category,token):
        if token is not _MINT:ledger.abort()
        self.ledger,self.category=ledger,category
        self._storage=[];self._slots=0;self._closed=False
    def check(self):
        self.ledger.check()
        if self._closed:self.ledger.abort()
    def _reserve(self):
        self.check();owner=self.ledger;owner.step()
        if owner.index_live>=MAX_LIVE:owner.abort()
        owner.index_live+=1;owner.index_peak=max(owner.index_peak,owner.index_live)
        owner.index_cumulative+=1;owner.index_categories[self.category]+=1
        owner.index_category_cumulative[self.category]+=1
        owner.index_category_peak[self.category]=max(owner.index_category_peak[self.category],owner.index_categories[self.category])
    def _mutate(self,operation):
        self._reserve();self._slots+=1
        try:operation()
        except BaseException:self.ledger.poisoned=True;raise
    def _workspace(self,count):
        if type(count) is not int or not 0<=count<=MAX_LIVE:self.ledger.abort()
        for _ in range(count):self._reserve();self._slots+=1
    def mapping(self):
        self._reserve();self._slots+=1
        try:value=IndexMap(self,_MINT);self._storage.append(value)
        except BaseException:self.ledger.poisoned=True;raise
        return value
    def sequence(self):
        self._reserve();self._slots+=1
        try:value=IndexSequence(self,_MINT);self._storage.append(value)
        except BaseException:self.ledger.poisoned=True;raise
        return value
    def plain_mapping(self,items=()):
        value=self._plain(dict)
        for key,item in items:self._mutate(lambda:value.__setitem__(key,item))
        return value
    def plain_sequence(self,items=()):
        value=self._plain(list)
        for item in items:self._mutate(lambda:value.append(item))
        return value
    def _plain(self,kind):
        self._workspace(1);holder=PlainStorage();holder.value=None
        self._storage.append(holder)
        try:holder.value=kind();return holder.value
        except BaseException:self.ledger.poisoned=True;raise
    def close(self):
        if self._closed:return
        # No deadline/check call: cleanup must also run on a poisoned ledger.
        for item in self._storage:item._clear()
        if any(item._count() for item in self._storage):self.ledger.poisoned=True;return
        self.ledger.index_live-=self._slots
        self.ledger.index_categories[self.category]-=self._slots
        self._storage.clear();self._slots=0;self._closed=True
        self.ledger._index_scopes.discard(self)
    def __enter__(self):self.check();return self
    def __exit__(self,*_):self.close()


class IndexMap(Mapping):
    def __init__(self,owner,token):
        if token is not _MINT:owner.ledger.abort()
        self._owner=owner;self._data={}
    def __getitem__(self,key):self._owner.check();self._owner.ledger.step();return self._data[key]
    def __len__(self):self._owner.check();return len(self._data)
    def __iter__(self):
        self._owner.check()
        for key in self._data:self._owner.check();self._owner.ledger.step();yield key
    def __setitem__(self,key,value):
        try:
            self._owner.check();_key(key,self._owner.ledger)
            if key in self._data:self._owner.ledger.step();self._data[key]=value
            else:self._owner._mutate(lambda:self._data.__setitem__(key,value))
        finally:key=value=None
    def add(self,key):self[key]=True
    def setdefault(self,key,default):
        self._owner.check()
        if key not in self._data:self[key]=default
        return self[key]
    def _clear(self):dict.clear(self._data)
    def _count(self):return len(self._data)


class IndexSequence:
    def __init__(self,owner,token):
        if token is not _MINT:owner.ledger.abort()
        self._owner=owner;self._data=[]
    def append(self,value):
        try:self._owner._mutate(lambda:self._data.append(value))
        finally:value=None
    def __len__(self):self._owner.check();return len(self._data)
    def __iter__(self):
        self._owner.check()
        for value in self._data:self._owner.check();self._owner.ledger.step();yield value
    def __getitem__(self,key):
        self._owner.check()
        if type(key) is slice:self._owner.ledger.abort()
        return self._data[key]
    def _clear(self):list.clear(self._data)
    def _count(self):return len(self._data)


class PlainStorage:
    """Only Source-created concrete dict/list storage; never a borrowed graph."""
    def _clear(self):
        if self.value is not None:self.value.clear()
    def _count(self):return 0 if self.value is None else len(self.value)
