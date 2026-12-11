"""Owner Ready refuses incomplete authority before private metadata or SQL."""
import unittest
from unittest.mock import patch
import witness_protocol as p
import witness_owner_ready as ready
import witness_original as original


class OwnerReady(unittest.TestCase):
    def test_record_registered_reader_or_plain_object_cannot_observe_ready(self):
        import witness_parent_authority as authority
        for value in ({'epoch':'ready'},None,object(),object.__new__(authority.RegisteredWitness)):
            with (self.subTest(type=type(value).__name__),
                  patch.object(original,'completion_module',side_effect=AssertionError('NO_PRIVATE_CONTEXT')),
                  patch.object(p,'read_ref',side_effect=AssertionError('NO_PRIVATE_READ')),
                  self.assertRaises(p.ProtocolError)):
                ready.observe(value)

    def test_module_has_no_owner_constructor_sql_fullreplay_or_original_fallback(self):
        import ast
        from pathlib import Path
        tree=ast.parse(Path(ready.__file__).read_text())
        calls=[n.func for n in ast.walk(tree) if isinstance(n,ast.Call)]
        forbidden={'Popen','execute','execute_v2','replay_v2','OriginalObserver','owner_observer','_mint'}
        names={n.attr if isinstance(n,ast.Attribute) else n.id for n in calls if isinstance(n,(ast.Name,ast.Attribute))}
        self.assertFalse(names & forbidden)


if __name__=='__main__':unittest.main()
