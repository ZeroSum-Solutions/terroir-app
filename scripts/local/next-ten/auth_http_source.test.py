#!/usr/bin/env python3
"""Combined pure Auth harness packet, including the actual registry-consumer seam."""
import importlib.util
from pathlib import Path
import sys
import unittest

HERE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location('next_ten_auth_source_contract',HERE/'verify_contract.py')
contract=importlib.util.module_from_spec(spec);spec.loader.exec_module(contract)
FILES=tuple(Path(name).name for name in contract.AUTH_COMPONENT_TESTS)

def suite():
    assert FILES, 'empty required packet'
    result=unittest.TestSuite()
    for index,name in enumerate(FILES):
        spec=importlib.util.spec_from_file_location('next_ten_auth_packet_'+str(index),HERE/name)
        module=importlib.util.module_from_spec(spec);sys.modules[spec.name]=module;spec.loader.exec_module(module)
        tests=unittest.defaultTestLoader.loadTestsFromModule(module)
        assert tests.countTestCases()>0, 'empty required suite'
        result.addTests(tests)
    return result

if __name__=='__main__':
    result=unittest.TextTestRunner(verbosity=2).run(suite())
    print('PURE_SOURCE_ONLY tests='+str(result.testsRun)+' failures='+str(len(result.failures))+' errors='+str(len(result.errors))+' skips='+str(len(result.skipped)))
    sys.exit(0 if result.wasSuccessful() and not result.skipped else 1)
