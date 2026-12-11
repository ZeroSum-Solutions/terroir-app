"""Immutable internal v2 catalogs and bounded streaming hashes, never artifact IO."""
import hashlib
import io
import witness_protocol as p
import witness_semantic_budget as b

SOURCE_FILES=('scripts/local/next-ten/witness_semantic.py',*b.SOURCE_FILES)
DOMAINS=frozenset(('catalog','logical','identity','topology','layout','managed','writer','fragment'))


class DerivedCatalogV2:
    __slots__=('_value','_budget')
    def __new__(cls,*_args,**_kwargs):raise p.ProtocolError('TYPE')
    def __setattr__(self,*_args):raise p.ProtocolError('TYPE')
    def __getitem__(self,key):return self._value[key]


def _stream(value,budget,depth=0):
    cap=getattr(budget,'_pair_cap',None)
    if cap is not None:
        from witness_semantic_pair import validate
        budget=validate(cap)
    budget.enter(depth)
    if type(value) in (b._Map,b._List):
        size=b.summary(value,budget);encoded=getattr(value,'_encoding',None)
        try:
            cached=encoded is not None
            if cached and (type(encoded) is not str or not encoded.isascii() or len(encoded)!=size.size or depth+size.depth>b.MAX_DEPTH):budget.abort()
        finally:encoded=None # A suspended stream must never retain the full fragment.
        if cached:
            # This exact immutable fragment was already encoded and charged by
            # the same live owner. Preserve structural work/depth admission.
            budget.step(size.nodes-1)
            for offset in range(0,size.size,1024):
                budget.step();b.summary(value,budget)
                part=value._encoding[offset:offset+1024]
                yield part
            budget.check();return
    if type(value) is b._Map:
        b.summary(value,budget);yield '{'
        with budget.index_scope('projection') as owner:
            owner._workspace(2*len(value))
            for i,key in enumerate(sorted(value)):
                if i:yield ','
                yield from b.quoted(key,budget);yield ':'
                yield from _stream(value[key],budget,depth+1)
        yield '}'
    elif type(value) is b._List:
        b.summary(value,budget);yield '['
        for i,child in enumerate(value):
            if i:yield ','
            yield from _stream(child,budget,depth+1)
        yield ']'
    else:yield from b.scalar_chunks(value,budget)


def _chunks(value,budget,limit=b.MAX_BYTES,*,newline=True):
    total=0
    for part in _stream(value,budget):
        raw=part.encode('ascii');total+=len(raw)
        if total+(1 if newline else 0)>limit:budget.abort()
        yield raw
    if newline:yield b'\n'


def fragment_bytes(value,budget,*,key=False):
    """Internal-only fragments; reserve retained bytes BEFORE their allocation."""
    expected=b.summary(value,budget).size+(0 if key else 1)
    if key and hasattr(value,'_encoding'):return value._encoding
    if expected>p.MAX_BYTES:budget.abort()
    budget.fragment(expected)
    # BytesIO consumes each bounded chunk immediately; join(generator) would
    # materialize an uncharged reference vector on pinned CPython.
    with io.BytesIO() as buffer:
        for chunk in _chunks(value,budget,p.MAX_BYTES,newline=not key):buffer.write(chunk)
        raw=buffer.getvalue()
    if len(raw)!=expected:budget.abort()
    if key:
        result=raw.decode('ascii');object.__setattr__(value,'_encoding',result);return result
    return raw


def equal_fragments(left,right,budget):
    """Exact canonical equality without allocating two retained byte strings."""
    from itertools import zip_longest
    sentinel=object()
    chars=lambda value:(byte for chunk in _chunks(value,budget) for byte in chunk)
    return all(a==z for a,z in zip_longest(chars(left),chars(right),fillvalue=sentinel))


def seal_catalog_v2(value,budget):
    """Called only by the shared normalization entry after all predicates pass."""
    budget.finish(value)
    p.require(set(value)=={'version','binding','capture_sha256','field_manifest_sha256','objects',
                         'reference_map','attribute_map','raw_layout','ri_topology'},'SHAPE')
    p.require(value['capture_sha256']==budget.raw_sha,'BINDING')
    # Construction summaries include every repeated occurrence; no retraversal
    # to discover a huge reused subtree is needed to enforce size or node caps.
    size=b.summary(value,budget)
    if size.nodes>b.MAX_NODES or size.size+1>b.MAX_BYTES:budget.abort()
    result=object.__new__(DerivedCatalogV2)
    object.__setattr__(result,'_value',value);object.__setattr__(result,'_budget',budget)
    return result


def validate_catalog_v2(model,*,binding=None):
    p.require(type(model) is DerivedCatalogV2,'TYPE')
    budget=model._budget;budget.check()
    p.require(budget._root is model._value,'TYPE')
    b.summary(model._value,budget)
    if binding is not None:
        p.require(budget.binding_sha==p.digest(p.canonical(binding)),'BINDING')
    return model


def release_catalog_v2(model):
    """Clear real owned storage before its model slot can be reused."""
    p.require(type(model) is DerivedCatalogV2,'TYPE')
    budget=model._budget
    if model._value is None:return
    p.require(budget._root is model._value,'TYPE')
    budget.clear_owned()
    object.__setattr__(model,'_value',None)


def iter_canonical_v2(model):
    try:
        model=validate_catalog_v2(model)
        yield from _chunks(model._value,model._budget)
    except b.BudgetAbort:raise p.ProtocolError('LIMIT') from None


def fingerprint_v2(model,*,domain='catalog'):
    p.enum(domain,DOMAINS)
    digest=hashlib.sha256(b'next-ten-derived-v2\0'+domain.encode('ascii')+b'\0')
    for chunk in iter_canonical_v2(model):digest.update(chunk)
    return digest.hexdigest()


def logical_fingerprint_v2(model):
    """Same ordered objects+RI projection as v1 logical; no retained copy."""
    try:
        model=validate_catalog_v2(model);budget=model._budget
        digest=hashlib.sha256(b'next-ten-derived-v2\0logical\0')
        total=0
        for label in ('objects','ri_topology'):
            digest.update(label.encode('ascii')+b'\n')
            for raw in _chunks(model[label],budget):
                total+=len(raw)
                if total>b.MAX_BYTES:budget.abort()
                digest.update(raw)
        return digest.hexdigest()
    except b.BudgetAbort:raise p.ProtocolError('LIMIT') from None


def summary_v2(model):
    try:
        model=validate_catalog_v2(model);size=b.summary(model._value,model._budget)
        return {'version':2,'nodes':size.nodes,'canonical_bytes':size.size+1,'depth':size.depth,
                'objects':len(model['objects']),'reference_map':len(model['reference_map']),
                'attribute_map':len(model['attribute_map']),'raw_layout':len(model['raw_layout']),
                'construction':model._budget.stats()}
    except b.BudgetAbort:raise p.ProtocolError('LIMIT') from None


def normalize_catalog_v2(raw, *, binding, expected_server, deadline):
    import witness_semantic_budget as budgets
    from witness_compare import _normalize
    import witness_pg17 as pg17
    p.require(type(raw) is bytes,'TYPE');p.validate_record('Binding',binding)
    succeeded=False;code=None;result=model=None
    try:
        ledger=budgets.new_budget_v2(p.digest(raw),p.digest(p.canonical(binding)),deadline)
        with pg17.owned_raw(raw,expected_server=expected_server,ledger=ledger) as owned:
            result=_normalize(raw,binding=binding,expected_server=expected_server,budget=ledger,owned=owned)
        model=seal_catalog_v2(result,ledger)
        ledger.close_indexes();succeeded=True
    except budgets.BudgetAbort:code='LIMIT'
    except p.ProtocolError as error:code=error.code
    finally:
        if 'ledger' in locals():
            ledger.close_indexes(abandon=True)
            if not succeeded:ledger.clear_owned()
    if code is not None:
        result=model=None;raise p.ProtocolError(code)
    return model
