"""Whole section hashes on the same fresh model/ledger; no extra Identities."""
from collections.abc import Mapping
import hashlib
import io
import witness_protocol as p
import witness_compare as compare
import witness_present_layout as present
import witness_fields as fields
import witness_semantic_budget as budgets
from witness_semantic_indexes import IndexSequence

SOURCE_FILES=('scripts/local/next-ten/witness_projection_v2.py',)


class ModelReferences:
    def __init__(self,model,ledger=None):
        from witness_semantic import validate_catalog_v2
        validate_catalog_v2(model);self.model=model;self.budget=model._budget if ledger is None else ledger
        if self.budget is not model._budget:
            from witness_semantic_pair import validate
            p.require(model._budget in validate(self.budget).owners,'BINDING')
    def ref(self,catalog,oid):
        self.budget.step();p.integer(oid,0,4294967295)
        if oid==0:return ['public_role'] if catalog=='pg_authid' else ['none',catalog]
        key=compare.encoded([catalog,oid]);p.require(key in self.model['reference_map'],'IDENTITY')
        return self.model['reference_map'][key]
    def attribute(self,relation,number):
        self.budget.step();p.integer(relation,1,4294967295);p.integer(number,-6,32767)
        key=compare.encoded([relation,number]);p.require(key in self.model['attribute_map'],'IDENTITY')
        value=self.model['attribute_map'][key];p.require(value[0]!='dropped_column','IDENTITY');return value


def _json(value,ledger,scope,depth=0):
    ledger.enter(depth)
    if isinstance(value,Mapping):
        if type(value) is budgets._Map:budgets.summary(value,ledger)
        yield b'{'
        for i,key in enumerate(_keys(value,ledger,scope)):
            ledger.step()
            if i:yield b','
            for part in budgets.quoted(str(key),ledger):yield part.encode('ascii')
            yield b':'
            yield from _json(value[key],ledger,scope,depth+1)
        yield b'}'
    elif isinstance(value,list) or type(value) is IndexSequence:
        if type(value) is budgets._List:budgets.summary(value,ledger)
        yield b'['
        for i,item in enumerate(value):
            if i:yield b','
            yield from _json(item,ledger,scope,depth+1)
        yield b']'
    else:
        for part in budgets.scalar_chunks(value,ledger):yield part.encode('ascii')


def _keys(value,ledger,scope):
    keys=scope.plain_sequence(value);scope._workspace(2*len(keys))
    try:keys.sort()
    except BaseException:ledger.poisoned=True;raise
    return keys


def _quoted_size(text,ledger):
    p.require(type(text) is str,'TYPE');ledger.check()
    if len(text)>1048576:ledger.abort()
    size=2
    for offset in range(0,len(text),1024):
        ledger.step()
        for ch in text[offset:offset+1024]:
            code=ord(ch)
            if 0xD800<=code<=0xDFFF:ledger.abort()
            size+=2 if ch in '\"\\\b\f\n\r\t' else 6 if code<32 or 126<code<=65535 else 12 if code>65535 else 1
    return size


def _measure(value,ledger,scope,depth=0):
    ledger.enter(depth)
    if isinstance(value,Mapping):
        scope._workspace(2*len(value));size=2
        for i,key in enumerate(_keys(value,ledger,scope)):
            ledger.step();p.require(type(key) in (int,str),'TYPE')
            size+=_quoted_size(str(key),ledger)+1+(1 if i else 0)+_measure(value[key],ledger,scope,depth+1)
        return size
    if isinstance(value,list) or type(value) is IndexSequence:
        size=2
        for i,item in enumerate(value):size+=(1 if i else 0)+_measure(item,ledger,scope,depth+1)
        return size
    if type(value) is str:return _quoted_size(value,ledger)
    return sum(len(part) for part in budgets.scalar_chunks(value,ledger))


def encoded(value,ledger,scope,*,limit=p.MAX_BYTES,newline=True):
    # The sizing pass charges work without constructing encoded fragments.
    result=chunk=buffer=None
    try:
        ledger.fragment(1)
        size=_measure(value,ledger,scope)+(1 if newline else 0)
        if size>limit:ledger.abort()
        ledger.fragment(size-1)
        with io.BytesIO() as buffer:
            for chunk in _json(value,ledger,scope):buffer.write(chunk)
            if newline:buffer.write(b'\n')
            result=buffer.getvalue()
        p.require(len(result)==size,'IDENTITY');return result
    finally:value=result=chunk=buffer=None


def _encoded(value,ledger,scope):return encoded(value,ledger,scope)


def _workspace_for_attrs(scope,attrs,ledger):
    # Reserve output vectors/dict keys BEFORE calling the shared constructors.
    # Reference keys are borrowed sealed model values, not copied models.
    for attr in attrs:
        ledger.step();scope._workspace(len(attr)+5)
        acl=attr.get('attacl')
        if acl is not None:
            scope._workspace(3*len(acl['entries'])) # list + keyed-sort workspace
            for entry in acl['entries']:ledger.step();scope._workspace(len(entry)+2)
    scope._workspace(4*len(attrs)+16) # positive/system/order + projection vectors


def _section(model,mode):
    ledger=model._budget;ids=ModelReferences(model)
    encoded=rawkey=key=expected=value=attrs=row=rel=fields=record=None
    ordered=seen=relations=owner=scratch=None
    try:
        with ledger.index_scope('projection') as owner:
            ordered=owner.sequence();seen=owner.mapping();relations=owner.mapping()
            for record in model['objects']:
                ledger.step()
                if record['catalog']=='pg_class':relations[compare.encoded(record['key'])]=record['fields']
            for encoded,row in model['raw_layout'].items():
                ledger.step();key=ids.ref('pg_class',row['oid'])
                if mode=='unmanaged' and not compare.unmanaged_relation(key):continue
                ordered.append((compare.encoded(key),key,row))
            owner._workspace(2*len(ordered));ordered._data.sort(key=lambda item:item[0])
            digest=hashlib.sha256(b'next-ten-layout-v2\0'+mode.encode('ascii')+b'\0');total=0
            for expected,key,row in ordered:
                with ledger.index_scope('projection') as scratch:
                    attrs=row['attributes'];_workspace_for_attrs(scratch,attrs,ledger)
                    if mode=='unmanaged':actual,value=compare.unmanaged_layout_item(key,attrs,ids,owner=scratch)
                    else:
                        p.require(expected in relations,'IDENTITY');fields=relations[expected]
                        rel=scratch.plain_mapping((('oid',row['oid']),('relnatts',row['relnatts']),
                             ('relkind',fields['relkind']),('relispartition',fields['relispartition'])))
                        actual,value=present.present_layout_item(rel,attrs,ids,seen,owner=scratch)
                    p.require(actual==expected,'IDENTITY');encoded=_encoded(value,ledger,scratch)
                    rawkey=actual.encode('utf-8');total+=len(rawkey)+len(encoded)
                    if total>budgets.MAX_BYTES:ledger.abort()
                    digest.update(len(rawkey).to_bytes(8,'big'));digest.update(rawkey)
                    digest.update(len(encoded).to_bytes(8,'big'));digest.update(encoded)
                    encoded=rawkey=None
            return digest.hexdigest()
    finally:
        encoded=rawkey=key=expected=value=attrs=row=rel=fields=record=actual=None
        ordered=seen=relations=owner=scratch=ids=model=None


def sections(model):
    return {mode:_section(model,mode) for mode in ('unmanaged','present')}


_INPUTS=object()


class PredicateInputs(ModelReferences):
    """Source-created rows plus the matching fresh model's reference authority."""
    def __init__(self,model,raw,ledger,scratch,source,token):
        p.require(token is _INPUTS,'TYPE');super().__init__(model,ledger)
        p.require(scratch.ledger is getattr(ledger,'left',ledger),'BINDING')
        self.raw,self.scratch=raw,scratch;self._seen_source=source;self._seen_store=source._seen_store
        self.rows=scratch.mapping();self._trees=scratch.mapping()
        for cat in fields.FIELDS:self.rows[cat]=scratch.sequence()
        for item in raw['rows']:self.rows[item['catalog']].append(item['values'])
        for record in model['objects']:
            ledger.step()
            if record['catalog']=='pg_attrdef':self._trees[self.key(record['key'])]=record['fields']['adbin']['tree']
    def key(self,value):
        from witness_semantic import fragment_bytes
        return fragment_bytes(value,self.budget,key=True)
    def select(self,values,predicate):
        result=self.scratch.sequence()
        for item in values:
            self.budget.step()
            if predicate(item):result.append(item)
        return result
    def numbers(self,attrs):
        result=self.scratch.mapping()
        for attr in attrs:result[attr['attnum']]=True
        return result
    def tree(self,definition,relation):
        key=self.key(self.ref('pg_attrdef',definition['oid']))
        p.require(key in self._trees,'IDENTITY');return self._trees[key]
    def table(self,name):
        matches=self.select(self.rows['pg_class'],lambda row:row['relname']==name and
            self.ref('pg_namespace',row['relnamespace'])==['namespace','public'])
        p.require(len(matches)<=1,'IDENTITY')
        if not matches:return None
        row=matches[0];key=self.key(self.ref('pg_class',row['oid']))
        p.require(key in self.model['raw_layout'],'IDENTITY')
        attrs=self.select(self.model['raw_layout'][key]['attributes'],lambda attr:attr['attnum']>0)
        self.scratch._workspace(len(attrs)+len(attrs)+3)
        return __import__('witness_layout').table_projection(row,self.scratch.plain_sequence(attrs),lambda oid:self.ref('pg_type',oid),owner=self.scratch)
    def relations(self):
        result=self.scratch.mapping()
        for key,row in self.model['raw_layout'].items():
            self.budget.step();self.scratch._workspace(3)
            result[key]=self.scratch.plain_mapping((('oid',row['oid']),('relnatts',row['relnatts']),('attributes',row['attributes'])))
        return result
    def defaults(self):
        import witness_column_rules as rules
        return rules.validate_defaults(self.raw,inputs=self)
    def flags(self):return present._flag_defaults(self.raw,inputs=self)
    def common(self,left,right):return self.select(left,lambda key:key in right)
    def added(self,left,right):return self.select(right,lambda key:key not in left)
    def seen_add(self,seen,key,oid):
        if key not in seen:seen[key]=self.scratch.mapping()
        seen[key][oid]=True
    def attributes(self,values,*,stop=None,drop=False):
        result=self.scratch.plain_sequence()
        for i,value in enumerate(values):
            self.budget.step()
            if stop is not None and i>=stop:break
            item=self.dropped(value) if drop and value['attname'] in present.FLAGS else value
            self.scratch._mutate(lambda:result.append(item))
        return result
    def reserve_copy(self,value,depth=0):
        self.budget.enter(depth)
        if isinstance(value,Mapping):
            self.scratch._workspace(len(value)+1)
            for child in value.values():self.reserve_copy(child,depth+1)
        elif isinstance(value,list):
            self.scratch._workspace(len(value)+1)
            for child in value:self.reserve_copy(child,depth+1)
    def plain(self,value,depth=0):
        self.budget.enter(depth)
        if isinstance(value,Mapping):
            self.scratch._workspace(len(value)+1)
            return self.scratch.plain_mapping((key,self.plain(child,depth+1)) for key,child in value.items())
        if isinstance(value,list):
            self.scratch._workspace(len(value)+1)
            return self.scratch.plain_sequence(self.plain(child,depth+1) for child in value)
        return value
    def dropped(self,attr):
        self.reserve_copy(attr)
        return __import__('witness_layout').dropped_fields(attr,self.plain(attr))
    def restore_seen(self,snapshot):return self._seen_store.restore(self,snapshot)
    def snapshot(self,seen):return self._seen_store.snapshot(self,seen)


def predicate_inputs(model,raw,ledger,scratch,source):
    return PredicateInputs(model,raw,ledger,scratch,source,_INPUTS)


def validate_inputs(value,raw):
    p.require(type(value) is PredicateInputs and value.raw is raw,'BINDING')
    value.budget.check();value.scratch.check();return value
