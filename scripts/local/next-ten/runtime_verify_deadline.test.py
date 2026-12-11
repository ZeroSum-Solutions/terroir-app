"""Concrete runtime entry propagation; external profile/daemon IO is modeled."""
from contextlib import ExitStack, nullcontext
import importlib.util
import io
import json
from pathlib import Path
import unittest
from unittest.mock import Mock, patch

spec = importlib.util.spec_from_file_location('verify_deadline_runtime', Path(__file__).parents[1]/'next-ten-run.py')
r = importlib.util.module_from_spec(spec)
spec.loader.exec_module(r)
PROJECTION = {'nonce':'a'*32, 'sha256':'b'*64}
OWNED = {'identities':{'containers':{'db':'modeled-owned-db'}}}


class VerifyDeadline(unittest.TestCase):
    def environment(self, clock):
        stack = ExitStack()
        stack.enter_context(patch.object(r.time, 'monotonic', side_effect=lambda:clock[0]))
        self.validate = stack.enter_context(patch.object(r.p, 'validate'))
        self.owned = stack.enter_context(patch.object(r, 'owned', return_value=OWNED))
        self.output = stack.enter_context(patch('sys.stdout', io.StringIO()))
        return stack

    def test_actual_main_forwards_same_deadline_to_profile_and_owned(self):
        with self.environment([599.5]):
            r.main('verify', deadline=600.0, transport_input=PROJECTION)
            self.validate.assert_called_once_with(deadline=600.0)
            self.owned.assert_called_once_with(deadline=600.0)
            self.assertEqual(json.loads(self.output.getvalue()),dict(status='PASS',project=r.p.PROJECT,
                identities=OWNED['identities'],postflight_input=PROJECTION))

    def test_legacy_output_and_call_signatures_stay_unchanged(self):
        with self.environment([599.5]):
            r.main('verify')
            self.validate.assert_called_once_with()
            self.owned.assert_called_once_with()
            self.assertEqual(set(json.loads(self.output.getvalue())),{'status','project','identities'})

    def test_profile_crossing_prevents_owned_and_output(self):
        clock=[599.5]
        with self.environment(clock):
            self.validate.side_effect=lambda **kw:clock.__setitem__(0,600.1)
            with self.assertRaises(ValueError):r.main('verify',deadline=600.0)
            self.owned.assert_not_called()
            self.assertEqual(self.output.getvalue(),'')

    def test_owned_crossing_prevents_output(self):
        clock=[599.5]
        with self.environment(clock):
            def crossing(**kw):clock[0]=600.1;return OWNED
            self.owned.side_effect=crossing
            with self.assertRaises(ValueError):r.main('verify',deadline=600.0)
            self.assertEqual(self.output.getvalue(),'')

    def test_invalid_projection_refuses_before_profile(self):
        for projection in ({}, {'nonce':'a'*32,'sha256':'b'*64,'deadline':600.0},
                           {'nonce':True,'sha256':'b'*64}, {'nonce':'a'*32,'sha256':'x'*64}):
            with self.subTest(projection=projection),self.environment([599.5]):
                with self.assertRaises(ValueError):r.main('verify',deadline=600.0,transport_input=projection)
                self.validate.assert_not_called()
                self.owned.assert_not_called()

    def test_projection_restricted_to_active_verify(self):
        for mode,deadline in (('sql',600.0),('verify',None),('stop',600.0),('start',600.0)):
            with self.subTest(mode=mode,deadline=deadline),self.environment([599.5]):
                with self.assertRaises(ValueError):r.main(mode,deadline=deadline,transport_input=PROJECTION)
                self.validate.assert_not_called()

    def test_dispatch_consumes_transport_before_controller_and_preserves_bound(self):
        events=[];transport=Mock()
        transport.receive.side_effect=lambda mode:(events.append('receive') or ({'deadline':600.0},PROJECTION))
        with patch.object(r.process,'_transport',return_value=transport),patch.object(r.p,'lease',
                side_effect=lambda *a,**kw:(events.append(('lease',a,kw)) or nullcontext())),\
                patch.object(r,'main',side_effect=lambda *a,**kw:events.append(('main',a,kw))):
            r.dispatch(['verify'])
        self.assertEqual(events,['receive',('lease',('controller',),{'deadline':600.0}),
            ('main',('verify',),{'deadline':600.0,'transport_input':PROJECTION})])

    def test_transport_refusal_never_touches_controller_or_profile(self):
        transport=Mock();transport.receive.side_effect=ValueError('synthetic transport refusal')
        with patch.object(r.process,'_transport',return_value=transport),patch.object(r.p,'lease')as lease,\
                patch.object(r,'main')as main:
            with self.assertRaises(ValueError):r.dispatch(['verify'])
        lease.assert_not_called();main.assert_not_called()

    def test_invalid_argv_never_inspects_transport(self):
        with patch.object(r.process,'_transport')as load:
            for args in ([],['verify','extra']):
                with self.assertRaises(ValueError):r.dispatch(args)
        load.assert_not_called()

    def test_fixed_lazy_helper_has_no_verifier_import_or_timer_selector(self):
        helper=r.process._transport()
        self.assertIs(helper,r.process._transport())
        self.assertEqual(Path(helper.__file__).name,'verify_runtime_deadline.py')
        self.assertFalse(hasattr(helper,'Execution'))


if __name__=='__main__':unittest.main(verbosity=2)
