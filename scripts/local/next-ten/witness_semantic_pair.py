"""One remaining LEFT ledger for two freshly normalized, sealed catalogs."""
from contextlib import contextmanager
import witness_protocol as p

SOURCE_FILES=('scripts/local/next-ten/witness_semantic_pair.py',)
_MINTED=set()


class PairLedger:
    def __new__(cls,*_args,**_kwargs):raise p.ProtocolError('TYPE')
    def check(self):
        p.require(self in _MINTED and not self.closed,'TYPE')
        for owner in self.owners:owner.check()
    def step(self,amount=1):self.check();self.left.step(amount)
    def enter(self,depth):self.check();self.left.enter(depth)
    def fragment(self,size):self.check();self.left.fragment(size)
    def abort(self):self.left.abort()
    def index_scope(self,category):self.check();return self.left._pair_index_scope(category,self)
    def borrowed_summary(self,value):
        self.check()
        if value._owner not in self.owners or not value._sealed:self.abort()
        return value._summary


def validate(value):
    p.require(type(value) is PairLedger and value in _MINTED,'TYPE');value.check();return value


@contextmanager
def pair(left,right,*,deadline):
    from witness_semantic import validate_catalog_v2
    validate_catalog_v2(left);validate_catalog_v2(right)
    owners=(left._budget,right._budget)
    p.require(left is not right and owners[0] is not owners[1],'IDENTITY')
    for owner in owners:
        p.require(owner.deadline==deadline and owner.binding_sha==owners[0].binding_sha,'BINDING')
        p.require(owner.index_live==0 and not getattr(owner,'_pair_active',False),'TYPE')
    value=object.__new__(PairLedger);value.left=owners[0];value.owners=owners;value.closed=False
    _MINTED.add(value)
    for owner in owners:owner._pair_active=True;owner._pair_cap=value
    try:yield value
    finally:
        value.left.close_indexes()
        for owner in owners:owner._pair_active=False;owner._pair_cap=None
        value.closed=True;_MINTED.discard(value)
