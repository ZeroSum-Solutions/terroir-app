"""Bounded, process-local catalog views. Pure replay cannot admit execution."""
from contextlib import contextmanager
from copy import deepcopy
import math
import hashlib
import json
import time
import sys
import stat
from pathlib import Path
import witness_relation_indexes
import witness_object_groups_v2
import witness_semantic_pair
import witness_seen_v2
import witness_view_output_v2 as view_output
from types import MappingProxyType
from collections.abc import Mapping
from witness_semantic_indexes import IndexSequence
import witness_protocol as p
import witness_pg17 as pg
import witness_compare as compare
import witness_semantic as semantic
import witness_semantic_budget as budgets
import witness_engine as engine
import witness_present_layout as present
import witness_layout as historical

SOURCE_FILES=('scripts/local/next-ten/witness_catalog_views.py',)
VIEW_LIMIT=1024*1024
CACHE_LIMIT=64*1024*1024
_NEW=tuple('scripts/local/next-ten/'+name+'.py' for name in (
    'witness_catalog_views','witness_report_v2','witness_compare_v2',
    'witness_layout_v2','witness_present_layout_v2','witness_semantic_indexes',
    'witness_relation_indexes','witness_semantic_sort','witness_semantic_pair',
    'witness_object_groups_v2','witness_projection_v2','witness_seen_v2','witness_view_output_v2'))



_CORE=tuple(sorted({Path(name).stem for name in (*compare.SOURCE_FILES,*pg.SOURCE_FILES,
    *historical.SOURCE_FILES,*present.SOURCE_FILES,*_NEW) if name.endswith('.py')
    and Path(name).stem not in {'witness_report_v2','witness_compare_v2','witness_layout_v2',
                               'witness_present_layout_v2'}}))


def _actual_modules(expected):
    root=Path(__file__).absolute().parents[3];seen=set()
    names=set(_CORE)|{name for name in sys.modules if 'scripts/local/next-ten/'+name+'.py' in expected}
    for name in names:
        rel='scripts/local/next-ten/'+name+'.py';module=sys.modules.get(name)
        p.require(module is not None and rel in expected,'SOURCE')
        path=root/rel;spec=getattr(module,'__spec__',None)
        p.require(getattr(module,'__file__',None)==str(path) and spec is not None and spec.origin==str(path),'SOURCE')
        try:
            meta=path.lstat();resolved=path.resolve(strict=True)
            p.require(stat.S_ISREG(meta.st_mode) and path==resolved and resolved not in seen
                      and meta.st_size<=p.MAX_BYTES,'SOURCE')
            p.require(p.digest(path.read_bytes())==expected[rel],'SOURCE')
        except (OSError,RuntimeError):raise p.ProtocolError('SOURCE') from None
        seen.add(resolved)


def model_hash(model,domain,values):
    """Source-fixed labeled canonical fragments, with no retained body copies."""
    ledger=model._budget;digest=hashlib.sha256(b'next-ten-view-v2\0'+domain.encode()+b'\0')
    raw=label=value=None
    try:
        for label,value in values:
            ledger.step();digest.update(label.encode('ascii')+b'\0')
            for raw in semantic._chunks(value,ledger):digest.update(raw)
        return digest.hexdigest()
    finally:raw=label=value=values=model=None



from witness_projection_v2 import ModelReferences as _ModelReferences


def _plain_fragment(value,model,output):
    """Bound before accumulation; reuse the exact core scalar encoder/deadline."""
    model._budget.check();return output.copy(value)


def _managed(model,output):
    with model._budget.index_scope('projection') as owner:return _managed_owned(model,owner,output)


def _managed_owned(model,owner,output):
    result=output.mapping();projected=owner.plain_sequence();ids=_ModelReferences(model)
    for name in sorted(historical.MANAGED):
        matches=owner.sequence()
        for key,row in model['raw_layout'].items():
            model._budget.step()
            if json.loads(key)[:3]==['relation','public',name]:matches.append(row)
        p.require(len(matches)<=1,'IDENTITY')
        if not matches:output.put(result,name,None);continue
        row=matches[0];attrs=owner.sequence()
        for attr in row['attributes']:
            model._budget.step()
            if attr['attnum']>0:attrs.append(attr)
        attrs=owner.plain_sequence(attrs)
        table=historical.table_projection(row,attrs,lambda oid:ids.ref('pg_type',oid),owner=owner)
        output.put(result,name,_plain_fragment(table,model,output))
        if name=='scope_grants':
            projected=owner.plain_sequence(present._attr(attr,ids,owner=owner) for attr in attrs if
                       attr['attname'] in present.FLAGS and not attr['attisdropped'])
    return result,_plain_fragment(projected,model,output)


def _facts(model,output):
    with model._budget.index_scope('projection') as owner:return _facts_owned(model,owner,output)


def _facts_owned(model,owner,output):
    selected=owner.sequence();backup=False;public=None;writers=owner.mapping();names=set(present.WRITERS)
    renamed={name for _,name in present.WRITERS.values()}
    for record in model['objects']:
        model._budget.step();cat,key=record['catalog'],record['key']
        if cat=='installation':selected.append(record)
        elif cat=='pg_class' and key==['relation','scope_internal','pre_0152_public_create_acl','r']:backup=True
        elif cat=='pg_namespace' and key==['namespace','public']:public=record
        elif cat=='pg_proc' and key[1] in ('public','stock_internal') and key[2] in names|renamed:
            ident=(key[1],key[2]);p.require(ident not in writers,'IDENTITY')
            addresses=owner.sequence()
            for address,value in model['reference_map'].items():
                model._budget.step()
                if value==key:
                    p.require(not addresses,'IDENTITY');addresses.append(address)
            p.require(len(addresses)==1,'IDENTITY')
            info=output.mapping();writers[ident]=info
            for label,item in (('signature',model_hash(model,'writer-signature',[('arguments',key[3])])),
                    ('body',model_hash(model,'writer-body',[(name,record['fields'][name]) for name in ('prosrc','probin')])),
                    ('addresses',_plain_fragment(addresses,model,output))):output.put(info,label,item)
    p.require(public is not None,'IDENTITY');expected={}
    acls=public['fields']['nspacl']
    if acls is None:acls=[{'grantee':public['fields']['nspowner'],'privilege':'CREATE','grantable':True}]
    for acl in acls:
        model._budget.step()
        role=acl['grantee']
        if acl['privilege']=='CREATE' and (role==['public_role'] or role in
                [['role',n] for n in ('anon','authenticated','service_role')]):
            role=json.loads(semantic.fragment_bytes(role,model._budget))
            text=p.canonical(role).decode();expected[text]=expected.get(text,False) or acl['grantable']
    rows=sorted([{'catalog':'installation','key':['pre_0152_public_create_acl',json.loads(key)],
                  'fields':{'is_grantable':value}} for key,value in expected.items()],key=compare.encoded)
    # Actual records already have the same complete Source-normalized order.
    installation=model_hash(model,'installation',[(str(i),record) for i,record in enumerate(selected)])
    empty=model_hash(model,'installation',[])
    wanted=hashlib.sha256(b'next-ten-view-v2\0installation\0')
    for i,row in enumerate(rows):wanted.update(str(i).encode()+b'\0'+p.canonical(row))
    managed,template=_managed(model,output)
    result=output.mapping();writer_facts=output.mapping()
    for (schema,name),info in writers.items():output.put(writer_facts,schema+'.'+name,info)
    for key,value in (('backup_present',backup),('installation_sha256',installation),
            ('empty_installation_sha256',empty),('expected_installation_sha256',wanted.hexdigest()),
            ('writers',writer_facts),('managed',managed),('flag_template',template)):
        output.put(result,key,value)
    return result


def plain_view(value):
    """Copy only an already size-bounded, immutable view, never a full model."""
    if isinstance(value,(MappingProxyType,view_output.FrozenMap)):return {key:plain_view(child) for key,child in value.items()}
    if type(value) in (tuple,view_output.FrozenList):return [plain_view(child) for child in value]
    return value


class CatalogSourceV2:
    """Root supplies fixed readers and already authenticated command provenance.

    No callbacks/paths originate in an evidence record. Every access authenticates
    the same raw buffer that is parsed, including cache hits. The cache retains
    only small summaries; readers keep evidence on disk independently.
    """
    def __init__(self,captures,*,binding,expected_epoch,server,engine_sources,
                 reader,source_reader,deadline):
        p.require(type(deadline) in (int,float) and math.isfinite(deadline),'TYPE')
        p.validate_record('Binding',binding);p.enum(expected_epoch,('prefixture','ready'))
        p.require(type(captures) is dict and set(captures)==set(p.STAGES),'SOURCE')
        p.require(type(engine_sources) is dict and
                  set(engine_sources)==set(engine.ENGINE_FILES)|set(_NEW),'SOURCE')
        self._binding=deepcopy(binding);self._epoch=expected_epoch;self._server=deepcopy(server)
        self._engine_sources=deepcopy(engine_sources);self._deadline=deadline
        self._reader,self._source_reader=reader,source_reader
        self._captures={};paths=set()
        for stage in p.STAGES:
            pair=captures[stage]
            p.exact(pair,('reference','record'));p.validate_record('ArtifactRef',pair['reference'])
            record=p.validate_record('CatalogCaptureV2',pair['record'])
            p.validate_binding(record['binding'],binding)
            p.require(record['stage']==stage and record['epoch']==expected_epoch,'BINDING')
            p.require(pair['reference']['path'] not in paths,'IDENTITY');paths.add(pair['reference']['path'])
            self._captures[stage]=deepcopy(pair)
        p.require(len({v['record']['raw_catalog']['path'] for v in self._captures.values()})==111,'IDENTITY')
        self._cache={};self._cache_bytes=0;self._view_pending_bytes=0;self._models=0;self._decoded=0
        self._seen=set();self._poisoned=False;self._pair=None
        self._normalizations=0;self._view_hits=0;self._view_misses=0
        self._raw_reads=0;self._record_reads=0;self._source_reads=0;self._raw_decodes=0
        self._context_sha=p.digest(p.canonical({'version':2,'epoch':self.epoch,
            'binding':self._binding,'server':self._server,'engine':self._engine_sources}))
        self._seen_store=witness_seen_v2.new_store(self)

    @property
    def binding(self):return deepcopy(self._binding)
    @property
    def epoch(self):return self._epoch
    @property
    def deadline(self):return self._deadline
    @property
    def server(self):return deepcopy(self._server)
    @property
    def engine_sources(self):return deepcopy(self._engine_sources)

    def check(self):
        if self._poisoned or time.monotonic()>=self.deadline:
            self._poisoned=True;raise p.ProtocolError('LIMIT')

    def _bytes(self,ref):
        p.validate_record('ArtifactRef',ref);self.check()
        raw=self._reader(deepcopy(ref))
        p.require(type(raw) is bytes and len(raw)<=p.MAX_BYTES,'LIMIT')
        p.require(p.digest(raw)==ref['sha256'],'HASH');self.check();return raw

    def _read(self,stage):
        self.check();p.enum(stage,p.STAGES);_actual_modules(self._engine_sources)
        # No cache entry permits stale engine bytes or a replaced record/raw ref.
        for name,wanted in self._engine_sources.items():
            engine.public_path(name);p.hex_value(wanted)
            self._source_reads+=1
            raw=self._source_reader(name)
            p.require(type(raw) is bytes and len(raw)<=p.MAX_BYTES and p.digest(raw)==wanted,'SOURCE')
            self.check()
        pair=self._captures[stage];record=pair['record']
        self._record_reads+=1
        actual=p.decode(self._bytes(pair['reference']),'CatalogCaptureV2')
        p.require(p.validate_record('CatalogCaptureV2',actual)==record,'BINDING')
        p.require(record['query_sha256']==self._engine_sources['scripts/local/next-ten/witness_catalog.sql'],'SOURCE')
        p.require(record['field_manifest_sha256']==p.digest(p.canonical(list(pg.field_manifest()))),'SOURCE')
        self._raw_reads+=1
        raw=self._bytes(record['raw_catalog'])
        self._seen.add(stage);return raw

    def reference(self,stage):
        p.enum(stage,p.STAGES);return deepcopy(self._captures[stage]['record']['raw_catalog'])

    @property
    def inputs(self):return [self.reference(stage) for stage in p.STAGES]

    @property
    def visited(self):return frozenset(self._seen)

    def view(self,stage):
        code=None
        try:return self._view(stage)
        except p.ProtocolError as error:code=error.code
        # Expected errors expose only their code after real pending/model cleanup.
        raise p.ProtocolError(code)

    def _view(self,stage):
        raw=self._read(stage)
        key=(p.digest(raw),self._context_sha)
        if key in self._cache:self._view_hits+=1;return self._cache[key]
        if self._view_pending_bytes or self._cache_bytes+self._seen_store.live_bytes+view_output.OWNER_BYTES>CACHE_LIMIT:
            self._poisoned=True;raise p.ProtocolError('LIMIT')
        self._view_misses+=1
        with self._model(raw) as model:
            with view_output.PendingView(self,model) as output:
                facts=output.copy(semantic.summary_v2(model))
                for label,value in (('raw_sha256',p.digest(raw)),
                        ('logical_sha256',semantic.logical_fingerprint_v2(model)),
                        ('catalog_sha256',semantic.fingerprint_v2(model))):output.put(facts,label,value)
                output.put(facts,'facts',_facts(model,output))
                from witness_projection_v2 import sections
                output.put(facts,'sections',sections(model))
                return output.publish(key,facts)

    @contextmanager
    def _model(self,raw):
        self.check();p.require(self._decoded==0 and self._models<2,'LIMIT');self._models+=1;model=None
        try:
            self._normalizations+=1
            model=compare.normalize_v2(raw,binding=self.binding,expected_server=self.server,deadline=self.deadline)
            yield model
        except budgets.BudgetAbort:
            self._poisoned=True;raise p.ProtocolError('LIMIT') from None
        except p.ProtocolError as error:
            if error.code=='LIMIT':self._poisoned=True
            raise
        finally:
            if model is not None:
                if model._budget.poisoned:self._poisoned=True
                semantic.release_catalog_v2(model)
            raw=None;self._models-=1

    @contextmanager
    def models(self,left,right):
        self.check();p.require(self._decoded==0,'LIMIT')
        with self._model(self._read(left)) as first:
            with self._model(self._read(right)) as second:
                from witness_semantic_pair import pair
                p.require(self._pair is None,'TYPE')
                with pair(first,second,deadline=self.deadline) as owner:
                    self._pair=owner
                    try:yield first,second
                    finally:self._pair=None

    def pair_ledger(self):
        from witness_semantic_pair import validate
        return validate(self._pair)

    def computation_counts(self):
        return {'normalizations':self._normalizations,'view_hits':self._view_hits,'view_misses':self._view_misses,
                'raw_reads':self._raw_reads,'record_reads':self._record_reads,
                'source_reads':self._source_reads,'raw_decodes':self._raw_decodes}

    @contextmanager
    def _graphs(self,stages,ledger):
        p.require(self._decoded==0 and 1<=len(stages)<=2,'LIMIT')
        values=[]
        try:
            for stage in stages:
                self._decoded+=1;self._raw_decodes+=1
                value=pg.validate_owned_raw(self._read(stage),expected_server=self.server)
                values.append(value);_cleanup_charge(value,ledger)
            yield values
        finally:
            for value in values:_clear_graph(value)
            values.clear();self._decoded=0

    @contextmanager
    def raw_pair(self,left,right):
        with self.models(left,right):
            with self._graphs((left,right),self.pair_ledger()) as values:yield values[0],values[1]

    @contextmanager
    def raw(self,stage):
        p.require(self._decoded==0,'LIMIT')
        with self._model(self._read(stage)) as model:
            with self._graphs((stage,),model._budget) as values:yield values[0]

    @contextmanager
    def predicate_pair(self,left,right):
        from witness_projection_v2 import predicate_inputs
        with self.models(left,right) as models:
            ledger=self.pair_ledger()
            with self._graphs((left,right),ledger) as raws:
                with ledger.index_scope('projection') as scratch:
                    yield tuple(predicate_inputs(model,raw,ledger,scratch,self) for model,raw in zip(models,raws))

    @contextmanager
    def predicate(self,stage):
        p.require(self._decoded==0,'LIMIT')
        from witness_projection_v2 import predicate_inputs
        with self._model(self._read(stage)) as model:
            with self._graphs((stage,),model._budget) as raws:
                with model._budget.index_scope('projection') as scratch:
                    yield predicate_inputs(model,raws[0],model._budget,scratch,self)


def _cleanup_charge(value,ledger,depth=0):
    ledger.enter(depth)
    if type(value) is dict:
        for key,child in value.items():ledger.step();_cleanup_charge(child,ledger,depth+1)
    elif type(value) is list:
        for child in value:_cleanup_charge(child,ledger,depth+1)


def _clear_graph(value):
    # Source-owned decoded JSON only. Cleanup must finish after terminal abort.
    if type(value) is dict:
        while value:_key,child=value.popitem();_clear_graph(child)
    elif type(value) is list:
        while value:_clear_graph(value.pop())
