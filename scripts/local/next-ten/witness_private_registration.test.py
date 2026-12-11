"""Strict new-custody refusal; actual three-role Ready positive remains pending."""
import time
import unittest
from unittest.mock import patch
import witness_protocol as p
import witness_private_registration as registration
import witness_origin_private as origin


class PrivateRegistration(unittest.TestCase):
    def test_json_equal_object_and_constructor_cannot_create_registration_custody(self):
        with self.assertRaises(p.ProtocolError):registration.RegistrationCustody()
        for value in ({},True,None,object.__new__(registration.RegistrationCustody)):
            with self.subTest(type=type(value).__name__),self.assertRaises(p.ProtocolError):registration.validate(value)
            with patch.object(p,'read_ref',side_effect=AssertionError('NO_PRIVATE_IO')),self.assertRaises(p.ProtocolError):
                registration.verify_registration(value,{'cap':{},'target':{}})

    def test_role_and_private_authority_are_checked_before_any_registered_graph(self):
        for role in ('not-a-role',{},True):
            with patch.object(origin,'guard',side_effect=AssertionError('NO_PRIVATE_GUARD')),self.assertRaises(p.ProtocolError):
                with registration.registration_custody({},binding={},role=role,deadline=time.monotonic()+10):pass
        with patch.object(p,'read_ref',side_effect=AssertionError('NO_PRIVATE_READ')),self.assertRaises(p.ProtocolError):
            with registration.registration_custody({},binding={},role='w0',deadline=time.monotonic()+10):pass

    def test_sealed_and_initial_rows_cannot_be_installed_from_json_or_unregistered_private(self):
        for private in ({},None,object.__new__(origin.PriorOriginRead)):
            for method,args in ((registration.begin,dict(opened=1.0,deadline=601.0,completion={})),
                                (registration.adopt_sealed,dict(completion={}))):
                with self.subTest(method=method.__name__),patch.object(p,'read_ref',side_effect=AssertionError('NO_PRIVATE_IO')),self.assertRaises(p.ProtocolError):
                    method(private,**args)

    def test_public_aliases_are_the_same_fixed_registry_and_collector(self):
        self.assertIs(origin.RegistrationCustody,registration.RegistrationCustody)
        self.assertIs(origin.validate_registration,registration.validate)
        self.assertIs(origin.registration_custody,registration.registration_custody)
        self.assertIs(origin.finish_initial,registration.finish_initial)


if __name__=='__main__':unittest.main()
