"""Compiler/strict-parser checks only: no PostgreSQL execution or SQL proof."""
import ast
import re
from copy import deepcopy
from pathlib import Path
import unittest
import witness_commands as c
import witness_profile as f
import witness_protocol as p
import witness_disposal_metadata as m


def value():
    counts={key:0 for key in m.COUNTS}
    provenance={'source':'configuration file','sourcefile':'/etc/postgresql/postgresql.conf',
      'sourceline':1,'pending_restart':False}
    return {'version':2,'kind':'next-ten-final-history-disposal-metadata',
      'history':{'version':1,'rows':[{'version':Path(name).name.split('_',1)[0],
        'row_sha256':'a'*64} for name in f.FOUNDATION_PATHS]},
      'vault':{'version':1,'key':'vault.getkey_script','system_identifier':'123','database':'postgres',
        'read_all_settings':True,'db_role':deepcopy(counts),'target_db_function':deepcopy(counts),
        'budget_overflow':False,'runtime_overflow':False,
        'databases':[{'oid':str(i+1),'name':key,'connectable':flags[0],'template':flags[1]}
          for i,(key,flags) in enumerate(m.DATABASES.items())],
        'runtime':{**provenance,'provider_matches':True},
        'selectors':{key:{**provenance,'source':'override','sourcefile':None,'sourceline':None,'value':path} for key,path in (
          ('config_file','/etc/postgresql/postgresql.conf'),
          ('data_directory','/var/lib/postgresql/data'),('hba_file','/etc/postgresql/pg_hba.conf'))}}}


class Metadata(unittest.TestCase):
    def parse(self,v):return m.parse(p.canonical(v),expected_target=c.Target('123'))
    def test_full_123_history_and_metadata_positive_preserves_old_history(self):
        v=value();out=self.parse(v)
        self.assertEqual(out,v);self.assertIsNot(out,v)
        self.assertEqual(c.history_result(p.canonical(out['history'])),v['history'])
    def test_source_pinned_override_selectors_have_no_hidden_file_provenance(self):
        v=value()
        for key,row in v['vault']['selectors'].items():
            row.update(source='override',sourcefile=None,sourceline=None)
            self.assertEqual(row['value'],m.SELECTOR_PATHS[key])
        self.assertEqual(self.parse(v),v)
    def test_foreign_override_path_selector_commandline_and_vault_override_refuse(self):
        for target,updates in (('config_file',{'value':'/foreign/postgresql.conf'}),
          ('data_directory',{'value':'/foreign/data'}),('hba_file',{'value':'/foreign/pg_hba.conf'}),
          ('hba_file',{'source':'command line'}),('hba_file',{'sourcefile':'/hidden','sourceline':1})):
            v=value()
            for row in v['vault']['selectors'].values():row.update(source='override',sourcefile=None,sourceline=None)
            v['vault']['selectors'][target].update(updates)
            with self.subTest(target=target,updates=updates),self.assertRaises(p.ProtocolError):self.parse(v)
        v=value();v['vault']['runtime'].update(source='override',sourcefile=None,sourceline=None)
        with self.assertRaises(p.ProtocolError):self.parse(v)
    def test_fixed_compiler_embeds_verbatim_old_select_exactly_once(self):
        target=c.Target('123');body=m.history_select(target)
        sql=Path(m.__file__).with_suffix('.sql').read_bytes()
        requested=[]
        def reader(path):requested.append(path);return sql
        result=m.query(target=target,history_select_exact=body,source_reader=reader)
        self.assertEqual(requested,[m.SQL_PATH]);self.assertEqual(result.count(body),1)
        self.assertTrue(result.startswith(b'BEGIN READ ONLY;\n'+c.target_guard(target)))
        self.assertTrue(result.endswith(b'ROLLBACK;\n'))
        for bad in (body+b' ',b'SELECT true'):
            with self.assertRaises(p.ProtocolError):m.query(target=target,history_select_exact=bad,source_reader=reader)
        with self.assertRaises(p.ProtocolError):m.query(target=target,history_select_exact=body,source_reader=lambda _:sql+sql)
    def test_sql_guards_are_row_dependent_before_array_expansion_not_output_cap(self):
        sql=Path(m.__file__).with_suffix('.sql').read_text()
        self.assertIn('pg_catalog.pg_column_compression(a) IS NOT NULL THEN -1',sql)
        self.assertLess(sql.index('pg_catalog.pg_column_size(a)>16384'),sql.index('pg_catalog.cardinality(a)'))
        self.assertIn('CASE WHEN b.bytes>=0 AND b.entries>=0 AND budget.bytes<=2097152',sql)
        self.assertEqual(sql.count('LIMIT 129'),1);self.assertEqual(sql.count('LIMIT 257'),1)
        self.assertIn('LIMIT 17',sql)
        self.assertNotIn('array_agg',sql);self.assertNotIn('string_agg',sql)
        self.assertNotIn('value_sha256',sql)
        function_body=re.search(r'function_rows AS MATERIALIZED \((.*?)\), sized',sql,re.S)[1]
        self.assertEqual(' '.join(function_body.split()),
          "SELECT 'target_db_function'::text AS kind,proconfig AS a FROM pg_catalog.pg_proc WHERE proconfig IS NOT NULL LIMIT 257")
    def test_float_bool_negative_unknown_fields_duplicate_and_nonfinite_refuse(self):
        for replacement in (True,1.0,-1,129):
            v=value();v['vault']['db_role']['rows']=replacement
            with self.subTest(replacement=replacement),self.assertRaises(p.ProtocolError):self.parse(v)
        for raw in (b'{"version":2,"version":2}',b'{"version":NaN}',b'{}'*40000):
            with self.assertRaises(p.ProtocolError):m.parse(raw,expected_target=c.Target('123'))
        with self.assertRaises(p.ProtocolError):m.parse(b'['*2000+b'0'+b']'*2000,expected_target=c.Target('123'))
        v=value();v['vault']['raw_setting']='private'
        with self.assertRaises(p.ProtocolError):self.parse(v)
    def test_any_overflow_or_override_unsupported_and_missing_runtime_key_refuses(self):
        for field in ('unsupported_arrays','malformed','exact_key','prefix_keys'):
            v=value();row=v['vault']['target_db_function'];row.update(rows=1,entries=1)
            row[field]=1
            with self.subTest(field=field),self.assertRaises(p.ProtocolError):self.parse(v)
        for field in ('budget_overflow','runtime_overflow'):
            v=value();v['vault'][field]=True
            with self.assertRaises(p.ProtocolError):self.parse(v)
        v=value();v['vault']['runtime']=None
        with self.assertRaisesRegex(p.ProtocolError,'UNSUPPORTED'):self.parse(v)
    def test_counts_relationship_and_cumulative_bytes_are_not_independent_pass_flags(self):
        for updates in ({'rows':0,'entries':1},{'rows':1,'null_arrays':2},
          {'rows':1,'entries':65},{'rows':1,'array_bytes':m.MAX_ARRAY_BYTES+5},
          {'rows':1,'entries':1,'exact_key':1,'prefix_keys':0}):
            v=value();v['vault']['db_role'].update(updates)
            with self.subTest(updates=updates),self.assertRaises(p.ProtocolError):self.parse(v)
        v=value()
        for key in ('db_role','target_db_function'):v['vault'][key].update(rows=128,array_bytes=2097152)
        with self.assertRaises(p.ProtocolError):self.parse(v)
    def test_database_inventory_identity_visibility_and_runtime_provenance_refuse(self):
        mutations=(lambda v:v['vault']['databases'].append({'oid':'99','name':'foreign','connectable':True,'template':False}),
          lambda v:v['vault']['databases'][0].update(oid='2'),
          lambda v:v['vault']['databases'][0].update(connectable=1),
          lambda v:v['vault'].update(read_all_settings=False),
          lambda v:v['vault'].update(system_identifier='124'),
          lambda v:v['vault']['runtime'].update(pending_restart=True),
          lambda v:v['vault']['runtime'].update(provider_matches=False),
          lambda v:v['vault']['runtime'].update(sourcefile=None),
          lambda v:v['vault']['runtime'].update(source='session'),
          lambda v:v['vault']['selectors']['config_file'].update(value='//escape/x'),
          lambda v:v['vault']['selectors']['config_file'].update(value='/bad\ud800'))
        for mutate in mutations:
            v=value();mutate(v)
            with self.subTest(mutate=mutate),self.assertRaises(p.ProtocolError):self.parse(v)
    def test_per_kind_row_boundaries_and_combined_refusal(self):
        for kind,cases in (('db_role',((127,True),(128,True),(129,False))),
          ('target_db_function',((255,True),(256,True),(257,False)))):
            for rows,accepted in cases:
                v=value();v['vault'][kind].update(rows=rows,array_bytes=rows*20)
                with self.subTest(kind=kind,rows=rows):
                    if accepted:self.parse(v)
                    else:
                        with self.assertRaises(p.ProtocolError):self.parse(v)
        for shared,function,accepted in ((128,256,True),(129,0,False),(129,256,False),
          (0,257,False),(128,257,False),(129,257,False)):
            v=value();v['vault']['db_role'].update(rows=shared,array_bytes=shared*20)
            v['vault']['target_db_function'].update(rows=function,array_bytes=function*20)
            with self.subTest(shared=shared,function=function):
                if accepted:self.parse(v)
                else:
                    with self.assertRaises(p.ProtocolError):self.parse(v)
    def test_unknown_missing_or_swapped_kind_cannot_borrow_function_allowance(self):
        with self.assertRaises(p.ProtocolError):m._counts(value()['vault']['db_role'],kind='foreign')
        for change in ('unknown','missing','swapped','label'):
            v=value()
            if change=='unknown':v['vault']['foreign_kind']=v['vault'].pop('db_role')
            elif change=='missing':del v['vault']['target_db_function']
            elif change=='swapped':v['vault']['db_role']['rows']=256
            else:v['vault']['db_role']['kind']='target_db_function'
            with self.subTest(change=change),self.assertRaises(p.ProtocolError):self.parse(v)
        for kind in m.MAX_ROWS:
            for rows in (True,128.0,-1):
                v=value();v['vault'][kind]['rows']=rows
                with self.subTest(kind=kind,rows=rows),self.assertRaises(p.ProtocolError):self.parse(v)
    def test_actual_sql_global_guard_suppresses_both_kinds_on_any_sentinel(self):
        # Pure evaluation of the ACTUAL fixed CASE predicate's arithmetic only;
        # no claim this executes or proves PostgreSQL planner/runtime behavior.
        sql=Path(m.__file__).with_suffix('.sql').read_text()
        match=re.search(r'pg_catalog.unnest\(\s*CASE WHEN (.*?) THEN b.a ELSE ARRAY\[\]::text\[\] END\)',sql,re.S)
        self.assertIsNotNone(match)
        expression=match[1].replace('b.bytes','row_bytes').replace('b.entries','entries').replace('budget.bytes','total_bytes').replace('AND','and')
        tree=ast.parse(' '.join(expression.split()),mode='eval')
        allowed=(ast.Expression,ast.BoolOp,ast.And,ast.Compare,ast.Name,ast.Load,ast.Constant,ast.GtE,ast.LtE)
        variables={'row_bytes','entries','total_bytes','role_count','function_count'}
        self.assertTrue(all(isinstance(node,allowed) for node in ast.walk(tree)))
        self.assertEqual({node.id for node in ast.walk(tree) if isinstance(node,ast.Name)},variables)
        code=compile(tree,'<Source SQL unnest guard>','eval')
        for shared,function,admitted in ((128,256,True),(129,0,False),(129,256,False),
          (0,257,False),(128,257,False),(129,257,False)):
            environment={'row_bytes':20,'entries':1,'total_bytes':1024,'role_count':shared,'function_count':function}
            # Same global predicate gates EVERY row, regardless of its kind.
            self.assertIs(eval(code,{'__builtins__':{}},environment),admitted)
        environment.update(role_count=128,function_count=256,total_bytes=2097153)
        self.assertIs(eval(code,{'__builtins__':{}},environment),False)
        environment['total_bytes']=2097152
        self.assertIs(eval(code,{'__builtins__':{}},environment),True)
    def test_pre_expansion_bounds_are_separate_from_global_unnest_budget(self):
        self.assertEqual(sum(limit+1 for limit in m.MAX_ROWS.values()),386)
        self.assertEqual(sum(m.MAX_ROWS.values()),384)
        self.assertEqual(386*(m.MAX_ARRAY_BYTES+4),6325768)
        self.assertEqual(m.MAX_TOTAL_BYTES,2097152)
        v=value();v['vault']['db_role'].update(rows=128,array_bytes=1048576)
        v['vault']['target_db_function'].update(rows=256,array_bytes=1048576)
        self.parse(v)
        v['vault']['target_db_function']['array_bytes']+=1
        with self.assertRaises(p.ProtocolError):self.parse(v)
    def test_max_accepted_count_envelope_and_path_fields_fit_65536(self):
        v=value()
        for key in ('db_role','target_db_function'):
            v['vault'][key].update(rows=m.MAX_ROWS[key],array_bytes=1048576,entries=m.MAX_ROWS[key]*64)
        for row in (v['vault']['runtime'],*v['vault']['selectors'].values()):
            row['source']='configuration file';row['sourcefile']='/'+('x'*4095);row['sourceline']=2**31-1
        raw=p.canonical(v);self.assertLessEqual(len(raw),65536);self.parse(v)


if __name__=='__main__':unittest.main()
