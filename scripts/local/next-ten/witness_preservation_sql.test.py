"""Historical builders use only explicit in-memory Source; never SQL/children."""
import ast
from contextlib import ExitStack
from copy import deepcopy
from pathlib import Path
import unittest
from unittest.mock import patch
import witness_commands as commands
import witness_epoch as epoch
import witness_original as original
import witness_preservation_sql as pure
import witness_protocol as p
import witness_ready as ready
import witness_ready_sql as sql
import witness_ready_test_data as data

ROOT=Path(__file__).resolve().parents[3]


class HistoricalBuilders(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.files={name:(ROOT/name).read_bytes() for name in pure.MIGRATIONS}
        cls.spec=data.example()['expected']['original']
        cls.ready=data.spec();cls.snapshot=data.snapshot()
        cls.target=commands.Target('1111111111111111111')
        cls.old=original.preservation_input(cls.spec,target=cls.target)
        cls.old_ready=ready.preservation_input(cls.ready,target=cls.target)

    def test_prefixture_and_ready_sql_are_byte_identical_to_existing_source(self):
        tagged={'version':2,'epoch':'prefixture','original':self.spec}
        self.assertEqual(epoch.preservation_input_for_source(tagged,target=self.target,
            expected_epoch='prefixture',source_reader=self.files.__getitem__),self.old)
        self.assertEqual(epoch.preservation_input_for_source(self.ready,target=self.target,
            expected_epoch='ready',source_reader=self.files.__getitem__),self.old_ready)

    def test_input_and_result_paths_have_no_current_filesystem_or_controller_dependency(self):
        tagged={'version':2,'epoch':'prefixture','original':self.spec}
        with ExitStack() as stack:
            for name in ('read_bytes','read_text','glob','open'):
                stack.enter_context(patch.object(Path,name,side_effect=AssertionError('current filesystem forbidden')))
            stack.enter_context(patch.object(original,'completion_module',side_effect=AssertionError('controller forbidden')))
            stack.enter_context(patch('builtins.open',side_effect=AssertionError('current filesystem forbidden')))
            self.assertEqual(epoch.preservation_input_for_source(tagged,target=self.target,
                expected_epoch='prefixture',source_reader=self.files.__getitem__),self.old)
            self.assertEqual(epoch.preservation_input_for_source(self.ready,target=self.target,
                expected_epoch='ready',source_reader=self.files.__getitem__),self.old_ready)
            self.assertEqual(epoch.preservation_result_for_source(p.canonical(self.snapshot),spec=self.ready,
                expected_epoch='ready',source_reader=self.files.__getitem__),self.snapshot)
            before={'auth_sha256':self.spec['expected']['auth_sha256'],'history_sha256':'f'*64}
            self.assertEqual(epoch.preservation_result_for_source(p.canonical(before),spec=tagged,
                expected_epoch='prefixture',source_reader=self.files.__getitem__),before)

    def test_current_migration_and_controller_replacements_cannot_replace_retained_inputs(self):
        changed={name:b'CREATE TABLE public.changed_current_table(id int);' for name in self.files}
        # This stands for a different current Source. The historical reader is
        # independent and never delegates to the current reader/controller.
        with patch.object(sql,'tables',wraps=sql.tables) as tables,patch.object(original,'completion_module',side_effect=AssertionError('changed controller')):
            actual=epoch.preservation_input_for_source(self.ready,target=self.target,
                expected_epoch='ready',source_reader=self.files.__getitem__)
            self.assertEqual(actual,self.old_ready)
            self.assertIs(tables.call_args.args[0].__self__,self.files)
            with self.assertRaises(p.ProtocolError):
                epoch.preservation_input_for_source(self.ready,target=self.target,
                    expected_epoch='ready',source_reader=changed.__getitem__)

    def test_missing_reader_wrong_epoch_or_missing_table_refuses(self):
        for reader in (None,lambda name:b'--no schema'):
            with self.assertRaises(p.ProtocolError):epoch.preservation_input_for_source(self.ready,
                target=self.target,expected_epoch='ready',source_reader=reader)
        with self.assertRaises(p.ProtocolError):epoch.preservation_input_for_source(self.ready,
            target=self.target,expected_epoch='prefixture',source_reader=self.files.__getitem__)
        after=deepcopy(self.snapshot);after['history_sha256']='0'*64
        with self.assertRaises(p.ProtocolError):epoch.preservation_result_for_source(p.canonical(after),
            spec=self.ready,expected_epoch='ready',source_reader=self.files.__getitem__)

    def test_static_v2_builder_call_paths_have_no_legacy_import_or_default_reader(self):
        files=('witness_preservation_sql.py','witness_epoch.py','witness_ready.py','witness_ready_sql.py')
        selected={'witness_preservation_sql.py':None,'witness_epoch.py':{'preservation_input_for_source','preservation_result_for_source','compare_results_for_source'},
            'witness_ready.py':{'preservation_input_for_source','preservation_result_for_source'},
            'witness_ready_sql.py':{'snapshot_input_for_source','_snapshot_input','snapshot_result'}}
        for name in files:
            tree=ast.parse((ROOT/'scripts/local/next-ten'/name).read_bytes())
            nodes=tree.body if selected[name] is None else [n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name in selected[name]]
            for node in nodes:
                for part in ast.walk(node):
                    if isinstance(part,(ast.Import,ast.ImportFrom)):
                        text=ast.unparse(part)
                        self.assertNotIn('fixture_completion',text);self.assertNotIn('next-ten-types',text)
                    if isinstance(part,ast.Call):
                        self.assertFalse(isinstance(part.func,ast.Attribute) and part.func.attr=='completion_module')
                        if isinstance(part.func,ast.Name) and part.func.id=='tables':
                            self.assertTrue(part.args or part.keywords)
                            self.assertFalse(any(isinstance(arg,ast.Constant) and arg.value is None for arg in part.args))


if __name__=='__main__':unittest.main(verbosity=2)
