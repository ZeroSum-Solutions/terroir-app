"""PG17.6 per-(tag,field) rules. All allowed fields explicitly classified.
Generated from audited primnodes/parsenodes/outfuncs; no runtime name inference.
"""
RULES = {
    'VAR': {'varno': 'integer', 'varattno': 'integer', 'vartype': 'ref:pg_type:1', 'vartypmod': 'integer', 'varcollid': 'ref:pg_collation:0', 'varnullingrels': 'bitmap', 'varlevelsup': 'integer', 'varnosyn': 'integer', 'varattnosyn': 'integer', 'location': 'integer'},
    'CONST': {'consttype': 'ref:pg_type:1', 'consttypmod': 'integer', 'constcollid': 'ref:pg_collation:0', 'constlen': 'integer', 'constvalue': 'datum', 'constisnull': 'bool', 'constbyval': 'bool', 'location': 'integer'},
    'PARAM': {'paramkind': 'enum', 'paramid': 'integer', 'paramtype': 'ref:pg_type:1', 'paramtypmod': 'integer', 'paramcollid': 'ref:pg_collation:0', 'location': 'integer'},
    'AGGREF': {'aggfnoid': 'ref:pg_proc:1', 'aggtype': 'ref:pg_type:1', 'aggcollid': 'ref:pg_collation:0', 'inputcollid': 'ref:pg_collation:0', 'aggtranstype': 'ref:pg_type:0', 'aggargtypes': 'vector:o:pg_type:1', 'aggdirectargs': 'nodes', 'args': 'nodes', 'aggorder': 'nodes', 'aggdistinct': 'nodes', 'aggfilter': 'node', 'aggstar': 'bool', 'aggvariadic': 'bool', 'aggkind': 'char', 'aggpresorted': 'bool', 'agglevelsup': 'integer', 'aggsplit': 'enum', 'aggno': 'integer', 'aggtransno': 'integer', 'location': 'integer'},
    'GROUPINGFUNC': {'args': 'nodes', 'refs': 'ints', 'cols': 'ints', 'agglevelsup': 'integer', 'location': 'integer'},
    'WINDOWFUNC': {'winfnoid': 'ref:pg_proc:1', 'wintype': 'ref:pg_type:1', 'wincollid': 'ref:pg_collation:0', 'inputcollid': 'ref:pg_collation:0', 'args': 'nodes', 'aggfilter': 'node', 'runCondition': 'nodes', 'winref': 'integer', 'winstar': 'bool', 'winagg': 'bool', 'location': 'integer'},
    'SUBSCRIPTINGREF': {'refcontainertype': 'ref:pg_type:1', 'refelemtype': 'ref:pg_type:1', 'refrestype': 'ref:pg_type:1', 'reftypmod': 'integer', 'refcollid': 'ref:pg_collation:0', 'refupperindexpr': 'nodes', 'reflowerindexpr': 'nodes', 'refexpr': 'node', 'refassgnexpr': 'node'},
    'FUNCEXPR': {'funcid': 'ref:pg_proc:1', 'funcresulttype': 'ref:pg_type:1', 'funcretset': 'bool', 'funcvariadic': 'bool', 'funcformat': 'enum', 'funccollid': 'ref:pg_collation:0', 'inputcollid': 'ref:pg_collation:0', 'args': 'nodes', 'location': 'integer'},
    'NAMEDARGEXPR': {'arg': 'node', 'name': 'text', 'argnumber': 'integer', 'location': 'integer'},
    'OPEXPR': {'opno': 'ref:pg_operator:1', 'opfuncid': 'ref:pg_proc:0', 'opresulttype': 'ref:pg_type:1', 'opretset': 'bool', 'opcollid': 'ref:pg_collation:0', 'inputcollid': 'ref:pg_collation:0', 'args': 'nodes', 'location': 'integer'},
    'SCALARARRAYOPEXPR': {'opno': 'ref:pg_operator:1', 'opfuncid': 'ref:pg_proc:0', 'hashfuncid': 'ref:pg_proc:0', 'negfuncid': 'ref:pg_proc:0', 'useOr': 'bool', 'inputcollid': 'ref:pg_collation:0', 'args': 'nodes', 'location': 'integer'},
    'BOOLEXPR': {'boolop': 'bool-enum', 'args': 'nodes', 'location': 'integer'},
    'SUBLINK': {'subLinkType': 'enum', 'subLinkId': 'integer', 'testexpr': 'node', 'operName': 'texts', 'subselect': 'node', 'location': 'integer'},
    'SUBPLAN': {'subLinkType': 'enum', 'testexpr': 'node', 'paramIds': 'ints', 'plan_id': 'integer', 'plan_name': 'text', 'firstColType': 'ref:pg_type:1', 'firstColTypmod': 'integer', 'firstColCollation': 'ref:pg_collation:0', 'useHashTable': 'bool', 'unknownEqFalse': 'bool', 'parallel_safe': 'bool', 'setParam': 'ints', 'parParam': 'ints', 'args': 'nodes', 'startup_cost': 'float', 'per_call_cost': 'float'},
    'ALTERNATIVESUBPLAN': {'subplans': 'nodes'},
    'FIELDSELECT': {'arg': 'node', 'fieldnum': 'integer', 'resulttype': 'ref:pg_type:1', 'resulttypmod': 'integer', 'resultcollid': 'ref:pg_collation:0'},
    'FIELDSTORE': {'arg': 'node', 'newvals': 'nodes', 'fieldnums': 'ints', 'resulttype': 'ref:pg_type:1'},
    'RELABELTYPE': {'arg': 'node', 'resulttype': 'ref:pg_type:1', 'resulttypmod': 'integer', 'resultcollid': 'ref:pg_collation:0', 'relabelformat': 'enum', 'location': 'integer'},
    'COERCEVIAIO': {'arg': 'node', 'resulttype': 'ref:pg_type:1', 'resultcollid': 'ref:pg_collation:0', 'coerceformat': 'enum', 'location': 'integer'},
    'ARRAYCOERCEEXPR': {'arg': 'node', 'elemexpr': 'node', 'resulttype': 'ref:pg_type:1', 'resulttypmod': 'integer', 'resultcollid': 'ref:pg_collation:0', 'coerceformat': 'enum', 'location': 'integer'},
    'CONVERTROWTYPEEXPR': {'arg': 'node', 'resulttype': 'ref:pg_type:1', 'convertformat': 'enum', 'location': 'integer'},
    'COLLATEEXPR': {'arg': 'node', 'collOid': 'ref:pg_collation:0', 'location': 'integer'},
    'CASEEXPR': {'casetype': 'ref:pg_type:1', 'casecollid': 'ref:pg_collation:0', 'arg': 'node', 'args': 'nodes', 'defresult': 'node', 'location': 'integer'},
    'CASEWHEN': {'expr': 'node', 'result': 'node', 'location': 'integer'},
    'CASETESTEXPR': {'typeId': 'ref:pg_type:1', 'typeMod': 'integer', 'collation': 'ref:pg_collation:0'},
    'ARRAYEXPR': {'array_typeid': 'ref:pg_type:1', 'array_collid': 'ref:pg_collation:0', 'element_typeid': 'ref:pg_type:1', 'elements': 'nodes', 'multidims': 'bool', 'location': 'integer'},
    'ROWEXPR': {'args': 'nodes', 'row_typeid': 'ref:pg_type:1', 'row_format': 'enum', 'colnames': 'texts', 'location': 'integer'},
    'ROWCOMPAREEXPR': {'rctype': 'enum', 'opnos': 'vector:o:pg_operator:1', 'opfamilies': 'vector:o:pg_opfamily:1', 'inputcollids': 'vector:o:pg_collation:0', 'largs': 'nodes', 'rargs': 'nodes'},
    'COALESCEEXPR': {'coalescetype': 'ref:pg_type:1', 'coalescecollid': 'ref:pg_collation:0', 'args': 'nodes', 'location': 'integer'},
    'MINMAXEXPR': {'minmaxtype': 'ref:pg_type:1', 'minmaxcollid': 'ref:pg_collation:0', 'inputcollid': 'ref:pg_collation:0', 'op': 'enum', 'args': 'nodes', 'location': 'integer'},
    'SQLVALUEFUNCTION': {'op': 'enum', 'type': 'ref:pg_type:1', 'typmod': 'integer', 'location': 'integer'},
    'XMLEXPR': {'op': 'enum', 'name': 'text', 'named_args': 'nodes', 'arg_names': 'texts', 'args': 'nodes', 'xmloption': 'enum', 'indent': 'bool', 'type': 'ref:pg_type:1', 'typmod': 'integer', 'location': 'integer'},
    'NULLTEST': {'arg': 'node', 'nulltesttype': 'enum', 'argisrow': 'bool', 'location': 'integer'},
    'BOOLEANTEST': {'arg': 'node', 'booltesttype': 'enum', 'location': 'integer'},
    'COERCETODOMAIN': {'arg': 'node', 'resulttype': 'ref:pg_type:1', 'resulttypmod': 'integer', 'resultcollid': 'ref:pg_collation:0', 'coercionformat': 'enum', 'location': 'integer'},
    'COERCETODOMAINVALUE': {'typeId': 'ref:pg_type:1', 'typeMod': 'integer', 'collation': 'ref:pg_collation:0', 'location': 'integer'},
    'SETTODEFAULT': {'typeId': 'ref:pg_type:1', 'typeMod': 'integer', 'collation': 'ref:pg_collation:0', 'location': 'integer'},
    'CURRENTOFEXPR': {'cvarno': 'integer', 'cursor_name': 'text', 'cursor_param': 'integer'},
    'NEXTVALUEEXPR': {'seqid': 'ref:pg_class:1', 'typeId': 'ref:pg_type:1'},
    'INFERENCEELEM': {'expr': 'node', 'infercollid': 'ref:pg_collation:0', 'inferopclass': 'ref:pg_opclass:0'},
    'TARGETENTRY': {'expr': 'node', 'resno': 'integer', 'resname': 'text', 'ressortgroupref': 'integer', 'resorigtbl': 'ref:pg_class:0', 'resorigcol': 'integer', 'resjunk': 'bool'},
    'RANGETBLREF': {'rtindex': 'integer'},
    'JOINEXPR': {'jointype': 'enum', 'isNatural': 'bool', 'larg': 'node', 'rarg': 'node', 'usingClause': 'texts', 'join_using_alias': 'node', 'quals': 'node', 'alias': 'node', 'rtindex': 'integer'},
    'FROMEXPR': {'fromlist': 'nodes', 'quals': 'node'},
    'ONCONFLICTEXPR': {'action': 'enum', 'arbiterElems': 'nodes', 'arbiterWhere': 'node', 'constraint': 'ref:pg_constraint:1', 'onConflictSet': 'nodes', 'onConflictWhere': 'node', 'exclRelIndex': 'integer', 'exclRelTlist': 'nodes'},
    'ALIAS': {'aliasname': 'text', 'colnames': 'texts'},
    'QUERY': {'commandType': 'enum', 'querySource': 'enum', 'canSetTag': 'bool', 'utilityStmt': 'node', 'resultRelation': 'integer', 'hasAggs': 'bool', 'hasWindowFuncs': 'bool', 'hasTargetSRFs': 'bool', 'hasSubLinks': 'bool', 'hasDistinctOn': 'bool', 'hasRecursive': 'bool', 'hasModifyingCTE': 'bool', 'hasForUpdate': 'bool', 'hasRowSecurity': 'bool', 'isReturn': 'bool', 'cteList': 'nodes', 'rtable': 'nodes', 'rteperminfos': 'nodes', 'jointree': 'node', 'mergeActionList': 'nodes', 'mergeTargetRelation': 'integer', 'mergeJoinCondition': 'node', 'targetList': 'nodes', 'override': 'enum', 'onConflict': 'node', 'returningList': 'nodes', 'groupClause': 'nodes', 'groupDistinct': 'bool', 'groupingSets': 'nodes', 'havingQual': 'node', 'windowClause': 'nodes', 'distinctClause': 'nodes', 'sortClause': 'nodes', 'limitOffset': 'node', 'limitCount': 'node', 'limitOption': 'enum', 'rowMarks': 'nodes', 'setOperations': 'node', 'constraintDeps': 'vector:o:pg_constraint:1', 'withCheckOptions': 'nodes', 'stmt_location': 'integer', 'stmt_len': 'integer'},
    'RANGETBLENTRY': {'alias': 'node', 'eref': 'node', 'rtekind': 'enum', 'relid': 'ref:pg_class:0', 'inh': 'bool', 'relkind': 'char', 'rellockmode': 'integer', 'perminfoindex': 'integer', 'tablesample': 'node', 'subquery': 'node', 'security_barrier': 'bool', 'jointype': 'enum', 'joinmergedcols': 'integer', 'joinaliasvars': 'nodes', 'joinleftcols': 'ints', 'joinrightcols': 'ints', 'join_using_alias': 'node', 'functions': 'nodes', 'funcordinality': 'bool', 'tablefunc': 'node', 'values_lists': 'nodes', 'ctename': 'text', 'ctelevelsup': 'integer', 'self_reference': 'bool', 'coltypes': 'vector:o:pg_type:1', 'coltypmods': 'ints', 'colcollations': 'vector:o:pg_collation:0', 'enrname': 'text', 'enrtuples': 'float', 'lateral': 'bool', 'inFromCl': 'bool', 'securityQuals': 'nodes'},
    'RTEPERMISSIONINFO': {'relid': 'ref:pg_class:0', 'inh': 'bool', 'requiredPerms': 'integer', 'checkAsUser': 'ref:pg_authid:0', 'selectedCols': 'bitmap', 'insertedCols': 'bitmap', 'updatedCols': 'bitmap'},
    'SORTGROUPCLAUSE': {'tleSortGroupRef': 'integer', 'eqop': 'ref:pg_operator:0', 'sortop': 'ref:pg_operator:0', 'nulls_first': 'bool', 'hashable': 'bool'},
    'COMMONTABLEEXPR': {'ctename': 'text', 'aliascolnames': 'texts', 'ctematerialized': 'enum', 'ctequery': 'node', 'search_clause': 'node', 'cycle_clause': 'node', 'location': 'integer', 'cterecursive': 'bool', 'cterefcount': 'integer', 'ctecolnames': 'texts', 'ctecoltypes': 'vector:o:pg_type:1', 'ctecoltypmods': 'ints', 'ctecolcollations': 'vector:o:pg_collation:0'},
    'SETOPERATIONSTMT': {'op': 'enum', 'all': 'bool', 'larg': 'node', 'rarg': 'node', 'colTypes': 'vector:o:pg_type:1', 'colTypmods': 'ints', 'colCollations': 'vector:o:pg_collation:0', 'groupClauses': 'nodes'},
    'WITHCHECKOPTION': {'kind': 'enum', 'relname': 'text', 'polname': 'text', 'qual': 'node', 'cascaded': 'bool'},
    'ROWMARKCLAUSE': {'rti': 'integer', 'strength': 'enum', 'waitPolicy': 'enum', 'pushedDown': 'bool'},
    'WINDOWCLAUSE': {'name': 'text', 'refname': 'text', 'partitionClause': 'nodes', 'orderClause': 'nodes', 'frameOptions': 'integer', 'startOffset': 'node', 'endOffset': 'node', 'startInRangeFunc': 'ref:pg_proc:0', 'endInRangeFunc': 'ref:pg_proc:0', 'inRangeColl': 'ref:pg_collation:0', 'inRangeAsc': 'bool', 'inRangeNullsFirst': 'bool', 'winref': 'integer', 'copiedOrder': 'bool'},
    'RANGETBLFUNCTION': {'funcexpr': 'node', 'funccolcount': 'integer', 'funccolnames': 'texts', 'funccoltypes': 'vector:o:pg_type:1', 'funccoltypmods': 'ints', 'funccolcollations': 'vector:o:pg_collation:0', 'funcparams': 'bitmap'},
    'DISTINCTEXPR': {'opno': 'ref:pg_operator:1', 'opfuncid': 'ref:pg_proc:0', 'opresulttype': 'ref:pg_type:1', 'opretset': 'bool', 'opcollid': 'ref:pg_collation:0', 'inputcollid': 'ref:pg_collation:0', 'args': 'nodes', 'location': 'integer'},
    'NULLIFEXPR': {'opno': 'ref:pg_operator:1', 'opfuncid': 'ref:pg_proc:0', 'opresulttype': 'ref:pg_type:1', 'opretset': 'bool', 'opcollid': 'ref:pg_collation:0', 'inputcollid': 'ref:pg_collation:0', 'args': 'nodes', 'location': 'integer'},
}
FIELDS = {tag:frozenset(fields) for tag,fields in RULES.items()}
REJECT_TAGS = frozenset(['SUBPLAN','ALTERNATIVESUBPLAN','CURRENTOFEXPR','ONCONFLICTEXPR'])
SOURCE_FILES = ('scripts/local/next-ten/witness_node_fields.py',)

# PG17 generated writers emit every declared supported field, including NIL and
# zero fields. Only custom _outRangeTblEntry has subtype-dependent field sets.
RTE_COMMON = frozenset('alias eref rtekind lateral inFromCl securityQuals'.split())
RTE_CASES = {
    0: frozenset('relid inh relkind rellockmode perminfoindex tablesample'.split()),
    1: frozenset('subquery security_barrier relid inh relkind rellockmode perminfoindex'.split()),
    2: frozenset('jointype joinmergedcols joinaliasvars joinleftcols joinrightcols join_using_alias'.split()),
    3: frozenset('functions funcordinality'.split()),
    5: frozenset('values_lists coltypes coltypmods colcollations'.split()),
}


def emitted_fields(tag, node):
    if tag != 'RANGETBLENTRY': return FIELDS[tag]
    kind = node.get('rtekind')
    if type(kind) is not int or kind not in RTE_CASES: return None
    return RTE_COMMON | RTE_CASES[kind]
