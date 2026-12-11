"""Bounded PG17 node reader. Numbers are translated only in audited typed slots."""
import re
from contextlib import nullcontext, contextmanager
import witness_protocol as p
from witness_node_fields import FIELDS, RULES, REJECT_TAGS, emitted_fields
from witness_pg17 import datum

SOURCE_FILES = ('scripts/local/next-ten/witness_nodes.py',
                'scripts/local/next-ten/witness_node_fields.py')


class _Plain:
    def _clear(self):
        if self.value is not None:self.value.clear()
    def _count(self):return 0 if self.value is None else len(self.value)


def _plain(owner,kind):
    owner._workspace(1);item=_Plain();item.value=None
    try:owner._storage.append(item);item.value=kind();return item.value
    except BaseException:owner.ledger.poisoned=True;raise


_PARSED=set()


class ParsedTree:
    def _clear(self):self.tree=None;_PARSED.discard(self)
    def _count(self):return 0 if self.tree is None else 1
    def close(self):
        if self in _PARSED:self.owner.close()


def parse(raw, *, budget=None):
    if budget is None:return _parse(raw)
    owner=budget.index_scope('nodes')
    try:
        tree=_parse(raw,budget=budget,owner=owner);owner._workspace(1)
        result=ParsedTree();result.tree,result.owner=tree,owner
        owner._storage.append(result);_PARSED.add(result);return result
    except BaseException:
        budget.poisoned=True;owner.close();raise


@contextmanager
def parsed(raw,*,budget=None):
    value=parse(raw,budget=budget)
    try:yield value if budget is None else value.tree
    finally:
        if budget is not None:value.close()


def _parse(raw, *, budget=None, owner=None):
    def append(target,value):
        if owner is None:target.append(value)
        else:owner._mutate(lambda:target.append(value))
    def put(target,key,value):
        if owner is None:target[key]=value
        else:owner._mutate(lambda:target.__setitem__(key,value))
    def storage(kind):return kind() if owner is None else _plain(owner,kind)
    p.text(raw); tokens = storage(list); i = 0
    def token(value,quoted=False):
        if budget is not None:
            budget.step()
            if len(tokens)>=100000:budget.abort()
        if quoted:
            if owner is not None:owner._workspace(2)
            value=('s',value)
        append(tokens,value)
    while i < len(raw):
        if budget is not None:budget.step()
        if raw[i].isspace(): i += 1; continue
        if raw[i] in '{}()[]': token(raw[i]); i += 1; continue
        value = ''; quoted = raw[i] == '"'
        if quoted: i += 1
        while i < len(raw):
            if budget is not None:budget.step()
            c = raw[i]
            if c == '\\':
                p.require(i + 1 < len(raw), 'SHAPE'); value += raw[i:i + 2]; i += 2; continue
            if quoted and c == '"': i += 1; break
            if not quoted and (c.isspace() or c in '{}()[]'): break
            value += c; i += 1
        else: p.require(not quoted, 'SHAPE')
        p.require(value or quoted, 'SHAPE'); token(value,quoted)
    p.require(len(tokens) <= 100000, 'LIMIT'); pos = 0

    def value(depth=0):
        nonlocal pos
        if budget is not None:budget.enter(depth)
        p.require(depth <= 64 and pos < len(tokens), 'LIMIT'); token = tokens[pos]; pos += 1
        if token == '{':
            p.require(pos < len(tokens) and type(tokens[pos]) is str, 'SHAPE')
            result=storage(dict);put(result,'tag',tokens[pos]);pos+=1
            while pos < len(tokens) and tokens[pos] != '}':
                field = tokens[pos]; pos += 1
                p.require(type(field) is str and field.startswith(':') and field[1:] not in result, 'SHAPE')
                parts = storage(list)
                while pos < len(tokens) and tokens[pos] != '}' and not (
                        type(tokens[pos]) is str and tokens[pos].startswith(':')):
                    append(parts,value(depth+1))
                p.require(bool(parts), 'SHAPE');put(result,field[1:],parts[0] if len(parts)==1 else parts)
            p.require(pos < len(tokens) and tokens[pos] == '}', 'SHAPE'); pos += 1
            return result
        if token in ('(', '['):
            end = ')' if token == '(' else ']';result=storage(list)
            while pos < len(tokens) and tokens[pos] != end: append(result,value(depth+1))
            p.require(pos < len(tokens), 'SHAPE'); pos += 1
            if token=='[':
                wrapped=storage(dict);put(wrapped,'datum_bytes',result);return wrapped
            return result
        p.require(token not in ('}', ')', ']'), 'SHAPE')
        if isinstance(token,tuple):
            wrapped=storage(dict);put(wrapped,'string',token[1]);return wrapped
        if token == '<>': return None
        if re.fullmatch('-?[0-9]+', token): return int(token)
        if token in ('true', 'false'): return token == 'true'
        if re.fullmatch(r'-?(?:[0-9]+\.[0-9]*(?:[eE][+-]?[0-9]+)?|[0-9]+[eE][+-]?[0-9]+)', token): return float(token)
        return token
    result = value(); p.require(pos == len(tokens), 'SHAPE'); return result


def _list(value,*,scope=None):
    if value is None:return [] if scope is None else scope.sequence()
    p.require(type(value) is list, 'SHAPE')
    return _tail(value,scope) if value and value[0] in ('i','o','b') else value


def _typed_list(value, marker=None,*,scope=None):
    if value is None:return [] if scope is None else scope.sequence()
    p.require(type(value) is list, 'TYPE')
    if marker:
        p.require(bool(value) and value[0] == marker, 'TYPE'); return _tail(value,scope)
    p.require(not value or value[0] not in ('i','o','b','x'), 'TYPE'); return value



def _tail(value,scope):
    if scope is None:return value[1:]
    result=scope.sequence()
    for i in range(1,len(value)):result.append(value[i])
    return result

def validate_field(rule, value,*,scope=None):
    if rule.startswith('ref:'):
        _, _, minimum = rule.split(':'); p.integer(value, int(minimum), 4294967295)
    elif rule.startswith('vector:'):
        _, marker, _, minimum = rule.split(':')
        for oid in _typed_list(value, marker,scope=scope): p.integer(oid, int(minimum), 4294967295)
    elif rule in ('integer','enum'): p.integer(value, -2147483648, 4294967295)
    elif rule == 'bool': p.require(type(value) is bool, 'TYPE')
    elif rule == 'bool-enum': p.enum(value, ('and','or','not'))
    elif rule in ('text','char'):
        if value is not None:
            if type(value) is dict: p.exact(value, ('string',))
            text = value.get('string') if type(value) is dict else value; p.text(text)
            p.require(rule != 'char' or len(text) == 1, 'TYPE')
    elif rule == 'float':
        import math
        p.require(type(value) in (int,float) and math.isfinite(value), 'TYPE')
    elif rule in ('ints','bitmap'):
        for number in _typed_list(value,'i' if rule=='ints' else 'b',scope=scope): p.integer(number, 0 if rule == 'bitmap' else -2147483648)
    elif rule in ('nodes','texts'):
        for child in _typed_list(value,scope=scope):
            if rule == 'texts': validate_field('text',child,scope=scope)
            else: p.require(type(child) in (dict,list) or child is None, 'TYPE')
    elif rule == 'node': p.require(type(value) is dict or value is None, 'TYPE')
    elif rule == 'datum': pass  # whole Const metadata is checked by datum().
    else: raise p.ProtocolError('UNSUPPORTED')


def normalize(tree,ids,relation=None,*,budget=None):
    if type(tree) is ParsedTree:
        p.require(tree in _PARSED and tree.owner.ledger is budget,'TYPE')
        try:return normalize(tree.tree,ids,relation,budget=budget)
        finally:tree.close()
    if budget is None:return _normalize(tree,ids,relation,budget=None,scope=None)
    with budget.index_scope('nodes') as scope:
        return _normalize(tree,ids,relation,budget=budget,scope=scope)


def _normalize(tree, ids, relation=None, *, budget=None,scope=None):
    """ids supplies exact ref/attribute/type methods; no source text substitutions."""
    def index_map():return {} if scope is None else scope.mapping()
    def index_list(values=()):
        if scope is None:return list(values)
        result=scope.sequence()
        for value in values:result.append(value)
        return result
    def parent_list(first,parents):
        if budget is not None:
            budget.enter(len(parents)+1);budget.step(len(parents)+1)
        if scope is None:return [first,*parents]
        result=scope.sequence();result.append(first)
        for parent in parents:result.append(parent)
        return result
    def raw_list(value):return _list(value,scope=scope)
    def typed(value,marker=None):return _typed_list(value,marker,scope=scope)
    def index_pair(first,second):
        if scope is not None:scope._workspace(3)
        return (first,second)
    initial=index_map()
    if relation:initial[1]=index_pair('relation',relation);initial[2]=index_pair('relation',relation)
    def output(values):return list(values) if budget is None else budget.list(values)
    def mapping(values):return dict(values) if budget is None else budget.mapping_with(values)
    def sealed(value):return value if budget is None else value.seal()

    def column(rte,number,contexts,depth,branch='semantic',rte_source=None):
        kind,item=rte;source=id(item[0]) if kind=='subquery' else item if kind=='relation' else id(item)
        if budget is None:
            context=tuple(c.get('_source',('relation',relation)) for c in contexts)
            return resolve_column(rte,number,contexts,depth)
        owner=budget.index_scope('nodes');context=key=fallback=None
        try:
            budget.enter(depth);budget.enter(len(contexts));budget.enter(len(budget.active)+1)
            owner._workspace(3);fallback=('relation',relation)
            owner._workspace(1+len(contexts))
            context=tuple(c['_source'] if '_source' in c else fallback for c in contexts)
            owner._workspace(8) # six key refs+tuple object+active-set ref
            key=(source,rte_source,kind,number,branch,context)
            with budget.resolution(key):return resolve_column(rte,number,contexts,depth)
        finally:
            context=key=fallback=rte_source=source=kind=item=rte=None
            owner.close()


    def resolve_column(rte, number, contexts, depth):
        try:
            p.integer(number, -6, 32767)
            kind, item = rte
            if kind == 'relation': return ids.attribute(item, number)
            p.require(number > 0, 'UNSUPPORTED')
            if kind == 'subquery':
                query, parents = item
                entries = raw_list(query.get('targetList')); entries = index_list(e for e in entries if e.get('resjunk') is False)
                p.require(number <= len(entries), 'IDENTITY')
                return output(('query_column', number, walk(entries[number - 1], parent_list(query_context(query,parents),parents), depth + 1)))
            if kind == 'join':
                entries = raw_list(item.get('joinaliasvars')); p.require(number <= len(entries), 'IDENTITY')
                p.require(entries[number - 1] is not None, 'IDENTITY')
                return output(('join_column', walk(entries[number - 1], contexts, depth + 1)))
            if kind == 'projected':
                # Ordinal is retained, together with the full typed projection. A
                # record/composite-returning function must resolve its real columns.
                if item.get('rtekind') == 3:
                    functions = raw_list(item.get('functions'))
                    p.require(len(functions) == 1, 'UNSUPPORTED')
                    fn = functions[0]; expr = fn.get('funcexpr')
                    if isinstance(expr, dict) and 'funcresulttype' in expr:
                        typ = ids.get('pg_type', expr['funcresulttype'])
                        if typ['typrelid']: return ids.attribute(typ['typrelid'], number)
                    p.require(number <= fn.get('funccolcount', 0), 'IDENTITY')
                else:
                    values = raw_list(item.get('values_lists'))
                    p.require(values and number <= len(raw_list(values[0])), 'IDENTITY')
                return output(('projection_column', number, walk(item, contexts, depth + 1)))
            raise p.ProtocolError('UNSUPPORTED')
        finally:rte=kind=item=None

    def var_column(node,number,contexts,depth,syntactic=False):
        level=node.get('varlevelsup');p.integer(level,0,len(contexts)-1)
        varno=node.get('varnosyn') if syntactic else node.get('varno')
        p.integer(varno,1);p.require(varno in contexts[level],'UNSUPPORTED')
        if budget is None:
            source=(contexts[level].get('_source'),varno,contexts[level].get('_rtes',{}).get(varno))
            return column(contexts[level][varno],number,index_list(contexts[i] for i in range(level,len(contexts))),depth,'syntactic' if syntactic else 'semantic',source)
        owner=budget.index_scope('nodes');source=rtes=None
        try:
            owner._workspace(4);rtes=contexts[level].get('_rtes')
            source=(contexts[level].get('_source'),varno,None if rtes is None else rtes.get(varno))
            return column(contexts[level][varno],number,index_list(contexts[i] for i in range(level,len(contexts))),depth,'syntactic' if syntactic else 'semantic',source)
        finally:source=rtes=None;owner.close()

    def query_context(node, parents):
        context=index_map()
        if budget is not None:context['_source']=id(node);context['_rtes']=index_map()
        for i, rte in enumerate(raw_list(node.get('rtable')), 1):
            if budget is not None:context['_rtes'][i]=id(rte)
            p.require(type(rte) is dict and rte.get('tag') == 'RANGETBLENTRY', 'SHAPE')
            kind = rte.get('rtekind')
            if kind == 0: context[i] = index_pair('relation',p.integer(rte.get('relid'),1))
            elif kind == 1:
                query = rte.get('subquery')
                p.require(type(query) is dict and query.get('tag') == 'QUERY' and query.get('commandType') == 1, 'UNSUPPORTED')
                context[i] = index_pair('subquery',index_pair(query,parent_list(context,parents)))
            elif kind == 2: context[i] = index_pair('join',rte)
            elif kind in {3, 5}: context[i] = index_pair('projected',rte)
            else: raise p.ProtocolError('UNSUPPORTED')
        joins=index_map()
        def join_map(item,level=0):
            if budget is not None:budget.enter(level)
            if not isinstance(item, dict): return
            if item.get('tag') == 'JOINEXPR':
                left, right = item.get('larg'), item.get('rarg')
                p.require(isinstance(left, dict) and isinstance(right, dict), 'UNSUPPORTED')
                joins[item['rtindex']] = index_pair(left.get('rtindex'),right.get('rtindex'))
                join_map(left,level+1); join_map(right,level+1)
            elif item.get('tag') == 'FROMEXPR':
                for part in raw_list(item.get('fromlist')): join_map(part,level+1)
        join_map(node.get('jointree')); context['_joins'] = joins
        return context

    def walk(node, contexts, depth=0, rte_index=None):
        if budget is not None:budget.enter(depth)
        p.require(depth <= 64, 'LIMIT')
        if type(node) is list:
            validate_field('nodes',node,scope=scope)
            return output(walk(x, contexts, depth + 1) for x in node)
        if type(node) is not dict: return node
        if set(node) == {'string'}:
            p.text(node['string']);return node if budget is None else sealed(mapping({'string':node['string']}))
        tag = node.get('tag'); p.require(tag in FIELDS and tag not in REJECT_TAGS, 'UNSUPPORTED')
        required = emitted_fields(tag,node)
        p.require(required is not None and set(node) - {'tag'} == required, 'SHAPE')
        for field, val in node.items():
            if field != 'tag': validate_field(RULES[tag][field],val,scope=scope)
        if tag == 'QUERY':
            p.require(node.get('commandType') == 1, 'UNSUPPORTED')
            contexts=parent_list(query_context(node,contexts),contexts)
        if tag == 'CONST': p.require({'consttype','consttypmod','constcollid','constlen','constbyval','constisnull','location','constvalue'} <= set(node), 'SHAPE')
        result = mapping({'tag': tag})
        for field, val in node.items():
            if field == 'tag': continue
            if tag == 'QUERY' and field == 'rtable':
                result[field] = output(walk(x, contexts, depth + 1, i) for i, x in enumerate(raw_list(val), 1))
                continue
            if tag == 'RANGETBLENTRY' and field == 'eref' and node.get('relid'):
                p.require(isinstance(val, dict) and val.get('tag') == 'ALIAS', 'SHAPE')
                p.require(set(val) - {'tag'} == emitted_fields('ALIAS', val), 'SHAPE')
                alias = dict(val) if scope is None else scope.plain_mapping(val.items())
                names = raw_list(alias.get('colnames'));kept=index_list()
                for i, name in enumerate(names, 1):
                    if budget is not None:budget.step()
                    attr = ids.attributes.get((node['relid'], i)); p.require(attr is not None, 'IDENTITY')
                    if attr['attisdropped']:
                        p.require(name is None or name == {'string': ''} or name == '', 'IDENTITY')
                    else: kept.append(name)
                
                alias['colnames']=list(kept) if scope is None else scope.plain_sequence(kept)
                result[field] = walk(alias, contexts, depth + 1)
                continue
            rule = RULES[tag][field]
            if rule.startswith('ref:'):
                result[field] = ids.ref(rule.split(':')[1], val); continue
            if rule.startswith('vector:'):
                _, marker, cat, _ = rule.split(':')
                result[field] = output(ids.ref(cat, x) for x in typed(val, marker)); continue
            if tag == 'VAR' and field in {'varattno', 'varattnosyn'}:
                if field == 'varattnosyn' and not node.get('varnosyn'):
                    p.require(val == 0, 'UNSUPPORTED'); result[field] = output(('no_syntactic_column',))
                else: result[field] = var_column(node, val, contexts, depth, field == 'varattnosyn')
                continue
            if tag == 'TARGETENTRY' and field == 'resorigcol':
                result[field] = ids.attribute(node['resorigtbl'], val) if node.get('resorigtbl') else output(('no_origin_column', val))
                continue
            if tag == 'RTEPERMISSIONINFO' and field in {'selectedCols', 'insertedCols', 'updatedCols'}:
                result[field] = output(ids.attribute(node['relid'], x - 7) for x in raw_list(val))
                continue
            if tag in {'FIELDSELECT', 'FIELDSTORE'} and field in {'fieldnum', 'fieldnums'}:
                argument = node.get('arg'); p.require(type(argument) is dict, 'UNSUPPORTED')
                typ = next((argument[x] for x in ('vartype', 'funcresulttype', 'resulttype', 'row_typeid') if x in argument), None)
                p.require(typ is not None, 'UNSUPPORTED'); rel = ids.type_relation(typ)
                result[field] = output(ids.attribute(rel, x) for x in raw_list(val)) if field == 'fieldnums' else ids.attribute(rel, val)
                continue
            if tag == 'RANGETBLENTRY' and field in {'joinleftcols', 'joinrightcols'} and val:
                p.require(rte_index in contexts[0].get('_joins', {}), 'UNSUPPORTED')
                source = contexts[0]['_joins'][rte_index][field == 'joinrightcols']
                p.require(source in contexts[0], 'UNSUPPORTED')
                result[field] = output(column(contexts[0][source], x, contexts, depth,'join') for x in raw_list(val))
                continue
            if tag == 'CONST' and field == 'constvalue':
                result[field] = datum(node, ids,budget=budget); continue
            if rule in ('ints','bitmap'):
                data=typed(val,'i' if rule=='ints' else 'b')
                result[field]=data if budget is None else output(data);continue
            if rule == 'texts':
                result[field] = output(walk(x, contexts, depth + 1) for x in typed(val)); continue
            result[field] = walk(val, contexts, depth + 1)
        if tag == 'VAR': p.require({'varno', 'varattno', 'vartype', 'varlevelsup'} <= set(node), 'SHAPE')
        return sealed(result)
    return walk(tree,index_list((initial,)))
