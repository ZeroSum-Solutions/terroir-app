"""Source-fixed construction ledger. No runtime, artifact IO or caller limits."""
from contextlib import contextmanager
from dataclasses import dataclass
import json
import math
import re
import time
import witness_protocol as p

SOURCE_FILES = tuple('scripts/local/next-ten/'+name+'.py' for name in (
    'witness_semantic_budget','witness_semantic_indexes','witness_semantic_pair'))
RSS_LIMIT_BYTES=1536*1024*1024
RSS_METHOD='wait4.exact-child.ru_maxrss.darwin-bytes'
MAX_BYTES, MAX_NODES, MAX_DICT, MAX_LIST, MAX_DEPTH = 32*1024*1024, 4000000, 20000, 100000, 64
MAX_FRAGMENTS, MAX_WORK = 64*1024*1024, 16000000
_MINT = object()


class BudgetAbort(BaseException):
    def __init__(self): super().__init__('LIMIT')


@dataclass(frozen=True, slots=True)
class Summary:
    nodes: int
    size: int
    depth: int
    _token: object
    def __post_init__(self):
        if self._token is not _MINT:raise BudgetAbort()


_SURROGATE = re.compile(r'[\ud800-\udfff]')


def quoted(text, budget):
    """Exact ensure_ascii fragments, checking each bounded C-encoder slice."""
    budget.check();p.require(type(text) is str,'TYPE')
    if len(text)>1048576:budget.abort()
    yield '"'
    for offset in range(0,len(text),1024):
        budget.step();budget.check()
        part=text[offset:offset+1024]
        if _SURROGATE.search(part):budget.abort()
        yield json.dumps(part,ensure_ascii=True)[1:-1]
    yield '"'


def scalar_chunks(value, budget):
    budget.check()
    if type(value) is str:yield from quoted(value,budget)
    elif value is None:yield 'null'
    elif type(value) is bool:yield 'true' if value else 'false'
    elif type(value) is int:
        p.integer(value,-9223372036854775808);yield str(value)
    elif type(value) is float:
        p.require(math.isfinite(value),'JSON_NONFINITE');yield json.dumps(value,allow_nan=False)
    else:raise p.ProtocolError('TYPE')


class _Map(dict):
    def __setattr__(self,name,value):
        if getattr(self,'_sealed',False):self._owner.abort()
        object.__setattr__(self,name,value)
    def __init__(self,budget,token):
        if token is not _MINT:raise BudgetAbort()
        self._owner=budget;self._sealed=False;self._used=False;self._summary=Summary(1,2,0,_MINT)
        budget.reserve(1,2);dict.__init__(self);budget.own(self)
    def __setitem__(self,key,value):
        owner=self._owner;owner.check()
        if self._sealed or key in self or len(self)>=MAX_DICT:owner.abort()
        p.require(type(key) is str and len(key)<=4096,'TYPE')
        size=sum(len(x) for x in quoted(key,owner));child,summary=owner.attach(value)
        owner.reserve(0,size+1+(1 if self else 0))
        candidate=Summary(self._summary.nodes+summary.nodes,self._summary.size+size+1+summary.size+(1 if self else 0),max(self._summary.depth,summary.depth+1),_MINT)
        if candidate.depth>MAX_DEPTH:owner.abort()
        owner.step() # Prepay destruction of this stored edge before population.
        dict.__setitem__(self,key,child);self._summary=candidate
    def seal(self):self._owner.check();self._sealed=True;return self
    def _deny(self,*_args,**_kwargs):self._owner.abort()
    __delitem__=clear=pop=popitem=setdefault=update=__ior__=_deny


class _List(list):
    __setattr__=_Map.__setattr__
    def __init__(self,budget,token):
        if token is not _MINT:raise BudgetAbort()
        self._owner=budget;self._sealed=False;self._used=False;self._summary=Summary(1,2,0,_MINT)
        budget.reserve(1,2);list.__init__(self);budget.own(self)
    def append(self,value):
        owner=self._owner;owner.check()
        if self._sealed or len(self)>=MAX_LIST:owner.abort()
        child,summary=owner.attach(value);owner.reserve(0,1 if self else 0)
        candidate=Summary(self._summary.nodes+summary.nodes,self._summary.size+summary.size+(1 if self else 0),max(self._summary.depth,summary.depth+1),_MINT)
        if candidate.depth>MAX_DEPTH:owner.abort()
        owner.step() # Prepay destruction of this stored edge before population.
        list.append(self,child);self._summary=candidate
    def seal(self):self._owner.check();self._sealed=True;return self
    def _deny(self,*_args,**_kwargs):self._owner.abort()
    __setitem__=__delitem__=clear=pop=remove=extend=insert=sort=reverse=__iadd__=__imul__=_deny


class ConstructionBudgetV2:
    """Minted once by normalize_v2; no limits or clock supplied by an artifact."""
    def __init__(self,raw_sha,binding_sha,deadline,token):
        p.require(token is _MINT,'TYPE');p.hex_value(raw_sha);p.hex_value(binding_sha)
        p.require(type(deadline) in (int,float) and math.isfinite(deadline),'TYPE')
        self.raw_sha,self.binding_sha,self.deadline=raw_sha,binding_sha,deadline
        self.nodes=self.size=self.fragments=self.work=0
        self.index_live=self.index_peak=self.index_cumulative=0
        from witness_semantic_indexes import CATEGORIES
        self.index_categories={name:0 for name in sorted(CATEGORIES)}
        self.index_category_peak=dict(self.index_categories);self.index_category_cumulative=dict(self.index_categories)
        self._index_scopes=set();self._pair_cap=None
        self.poisoned=False;self.active=set();self._copy_active=set();self._root=None;self._owned_head=None
        self.check()
    def own(self,value):
        # An intrusive edge on an already node-bounded compound, not a new index.
        # Link BEFORE the fallible prepaid cleanup step, even on partial failure.
        object.__setattr__(value,'_owned_next',self._owned_head);self._owned_head=value
        self.step()
    def clear_owned(self):
        # Complete after poison. Every compound/edge destruction was prepaid.
        self.poisoned=True;value=following=None
        try:
            while self._owned_head is not None:
                value=self._owned_head;following=value._owned_next
                if type(value) is _Map:dict.clear(value)
                elif type(value) is _List:list.clear(value)
                object.__setattr__(value,'_encoding',None)
                object.__setattr__(value,'_owned_next',None)
                self._owned_head=following
            self._root=None
        finally:value=following=None
    def abort(self):self.poisoned=True;raise BudgetAbort()
    def check(self):
        if self.poisoned or time.monotonic()>=self.deadline:self.abort()
    def step(self,amount=1):
        self.check();self.work+=amount
        if self.work>MAX_WORK:self.abort()
    def reserve(self,nodes,size):
        self.step();self.nodes+=nodes;self.size+=size
        if self.nodes>MAX_NODES or self.size>MAX_BYTES:self.abort()
    def index_scope(self,category):
        if self._pair_cap is not None:self.abort()
        from witness_semantic_indexes import scope
        return scope(self,category)
    def _pair_index_scope(self,category,cap):
        from witness_semantic_pair import validate
        from witness_semantic_indexes import scope
        owner=validate(cap)
        if self._pair_cap is not owner or owner.left is not self:self.abort()
        return scope(self,category)
    def close_indexes(self,*,abandon=False):
        if self._root is None:
            if not abandon:self.abort()
            self.poisoned=True
        for item in tuple(self._index_scopes):item.close()
    def diagnostic(self):
        from witness_semantic_indexes import POLICY
        return {'policy':POLICY,**{name:getattr(self,name) for name in ('nodes','size','fragments','work','index_live','index_peak','index_cumulative')},'index_categories':dict(self.index_categories),'index_category_peak':dict(self.index_category_peak),
            'index_category_cumulative':dict(self.index_category_cumulative),'poisoned':self.poisoned}
    def bind_input(self,value):
        self.check()
        if hasattr(self,'_input_id') and self._input_id!=id(value):self.abort()
        self._input_id=id(value)
    def fragment(self,size):
        self.step();self.fragments+=size
        if self.fragments>MAX_FRAGMENTS:self.abort()
    def enter(self,depth):
        self.step()
        if depth>MAX_DEPTH:self.abort()
    @contextmanager
    def resolution(self,key):
        inserted=False
        try:
            self.step()
            if key in self.active:self.abort()
            self.active.add(key);inserted=True
            yield
        finally:
            if inserted:self.active.remove(key)
            key=None
    def map(self,items=()):
        result=_Map(self,_MINT)
        source=items.items() if isinstance(items,dict) else items
        for key,value in source:result[key]=value
        return result.seal()
    def mapping(self):return _Map(self,_MINT)
    def mapping_with(self,items):
        result=self.mapping()
        for key,value in items.items():result[key]=value
        return result
    def sequence(self):return _List(self,_MINT)
    def list(self,values=()):
        result=self.sequence()
        for value in values:result.append(value)
        return result.seal()
    def plain_list(self,value):
        summary_value=summary(value,self)
        if type(value) is not _List:self.abort()
        self.reserve(summary_value.nodes,summary_value.size)
        return list(value)
    def attach(self,value):
        self.step()
        from witness_semantic_indexes import tracked
        if tracked(value):self.abort()
        if type(value) in (_Map,_List):
            if value._owner is not self or not value._sealed:self.abort()
            summary=value._summary
            if value._used:self.reserve(summary.nodes,summary.size)
            else:object.__setattr__(value,'_used',True)
            return value,summary
        if type(value) in (dict,list):
            marker=id(value)
            if marker in self._copy_active:self.abort()
            self._copy_active.add(marker)
            try:owned=self.map(value) if type(value) is dict else self.list(value)
            finally:self._copy_active.remove(marker)
            object.__setattr__(owned,'_used',True);return owned,owned._summary
        size=sum(len(part) for part in scalar_chunks(value,self));self.reserve(1,size)
        return value,Summary(1,size,0,_MINT)
    def finish(self,value):
        self.check()
        if self._root is not None or type(value) is not _Map or value._owner is not self or not value._sealed:self.abort()
        self._root=value;return value
    def stats(self):
        self.check();return self.diagnostic()


def new_budget_v2(raw_sha,binding_sha,deadline):
    """Internal normalization entry seam; helpers must use its existing ledger."""
    return ConstructionBudgetV2(raw_sha,binding_sha,deadline,_MINT)


def summary(value,budget):
    budget.check()
    if type(value) not in (_Map,_List):budget.abort()
    if value._owner is not budget:
        from witness_semantic_pair import PairLedger,validate
        if type(budget) is not PairLedger:budget.abort()
        return validate(budget).borrowed_summary(value)
    if not value._sealed:budget.abort()
    return value._summary
