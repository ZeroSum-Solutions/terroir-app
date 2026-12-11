#!/usr/bin/env python3
"""Fixed pure admission packet. Source passing never admits an actual target."""
import importlib.util
from pathlib import Path
import sys
import unittest

HERE=Path(__file__).resolve().parent
ROOT=HERE.parents[2]
_spec=importlib.util.spec_from_file_location('admission_runner_inventory',HERE/'verify_admission_inventory.py')
_inventory=importlib.util.module_from_spec(_spec);_spec.loader.exec_module(_inventory)
FILES=_inventory.COMPONENTS


def suite():
    assert FILES,'empty fixed admission packet'
    if str(HERE) not in sys.path:sys.path.insert(0,str(HERE))
    result=unittest.TestSuite()
    for index,name in enumerate(FILES):
        spec=importlib.util.spec_from_file_location('admission_packet_'+str(index),ROOT/name)
        module=importlib.util.module_from_spec(spec);sys.modules[spec.name]=module;spec.loader.exec_module(module)
        tests=unittest.defaultTestLoader.loadTestsFromModule(module)
        assert tests.countTestCases()>0,'empty fixed admission component'
        result.addTests(tests)
    return result


if __name__=='__main__':
    result=unittest.TextTestRunner(verbosity=2).run(suite())
    print('PURE_SOURCE_ONLY tests='+str(result.testsRun)+' failures='+str(len(result.failures))+
        ' errors='+str(len(result.errors))+' skips='+str(len(result.skipped)))
    raise SystemExit(0 if result.wasSuccessful() and not result.skipped else 1)
