"""Pure metadata/map edges; no actual private data or current daemon reads."""
from types import SimpleNamespace
import time
import unittest
from unittest.mock import Mock,patch
import witness_protocol as p
import witness_entry_environment as environment
import schema_admission as schema


class CurrentSource(unittest.TestCase):
    def test_private_uses_entire_actual_actor_launch_map_not_old_role_source(self):
        bodies={'scripts/local/next-ten/witness_protocol.py':b'current public source',
            'scripts/local/next-ten/witness_entry_policy.py':b'current policy source'}
        token=SimpleNamespace(current_source_files={name:p.digest(body) for name,body in bodies.items()})
        read=Mock(side_effect=lambda name,*,deadline:bodies[name]);deadline=time.monotonic()+10
        c=SimpleNamespace(types=SimpleNamespace(c=SimpleNamespace(source_file=read)))
        with patch.object(schema,'admission_sources',side_effect=AssertionError('not private actor map')):
            result=environment._source_files(c,deadline,token)
        self.assertEqual(result,token.current_source_files)
        self.assertEqual([call.args[0] for call in read.call_args_list],sorted(bodies))
        self.assertTrue(all(call.kwargs['deadline']==deadline for call in read.call_args_list))
    def test_changed_current_byte_or_missing_map_member_refuses(self):
        name='scripts/local/next-ten/witness_protocol.py'
        token=SimpleNamespace(current_source_files={name:p.digest(b'expected actor bytes')})
        c=SimpleNamespace(types=SimpleNamespace(c=SimpleNamespace(source_file=Mock(return_value=b'changed current bytes'))))
        with self.assertRaisesRegex(p.ProtocolError,'SOURCE'):environment._source_files(c,time.monotonic()+10,token)
        token.current_source_files={}
        with self.assertRaises(p.ProtocolError):environment._source_files(c,time.monotonic()+10,token)
    def test_unsafe_map_path_and_expiry_have_no_source_body_read(self):
        read=Mock(side_effect=AssertionError('no body IO'));c=SimpleNamespace(types=SimpleNamespace(c=SimpleNamespace(source_file=read)))
        token=SimpleNamespace(current_source_files={'../private':'a'*64})
        with self.assertRaisesRegex(p.ProtocolError,'PATH'):environment._source_files(c,time.monotonic()+10,token)
        token.current_source_files={'scripts/local/next-ten/witness_protocol.py':'a'*64}
        with self.assertRaisesRegex(p.ProtocolError,'LIMIT'):environment._source_files(c,1.0,token)
        read.assert_not_called()
    def test_fake_metadata_cannot_mint_any_actor(self):
        for value in ({},SimpleNamespace(deadline=time.monotonic()+600,current_source_files={}),object()):
            with self.subTest(value=type(value).__name__),self.assertRaises(p.ProtocolError):environment.actor(value)
    def test_foreign_actor_refuses_before_confirmed_source_or_owned_reads(self):
        read=Mock(side_effect=AssertionError('no metadata IO'))
        with patch.object(environment,'seed',read),patch.object(environment.platform,'source',read):
            with self.assertRaises(p.ProtocolError):environment.observe({},object(),role='current_binding',
                installed_target=environment.commands.Target('123'),deadline=time.monotonic()+10)
        read.assert_not_called()


if __name__=='__main__':unittest.main()
