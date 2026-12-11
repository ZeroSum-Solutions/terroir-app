"""Fixed pure T0 admission suites and their import-only support.

Both the contract and runner consume this Source catalog. No artifact or caller
can add a path, test, command or execution role.
"""
RUNNER='scripts/local/next-ten/schema_admission_source.test.py'
COMPONENTS=tuple('scripts/local/next-ten/'+name for name in (
    'completion_lifetime.test.py','witness_broker_quarantine.test.py',
    'witness_admission.test.py','schema_admission.test.py','admission_evidence.test.py',
    'producer_record.test.py','verify_browser_v2.test.py','types_evidence.test.py',
    'types_transition.test.py','bootstrap.test.py','browser_preview.test.py',
    'sql_execution_deadline.test.py','verify_runtime_deadline.test.py',
    'runtime_verify_deadline.test.py','postflight_process.test.py','process.test.py',
    'verify_live_metadata.test.py','verify_postflight.test.py'))+(
    'scripts/local/next-ten-types.test.py','scripts/acceptance/next-ten/browser-driver.test.py')
IMPORT_SUPPORT=('scripts/acceptance/next-ten/T0.sql',
    'scripts/local/next-ten-verify.py','scripts/local/next-ten/review_launch.py',
    'scripts/local/next-ten/verify_browser_v2.py',
    'scripts/acceptance/next-ten/browser-driver.py','scripts/acceptance/next-ten/browser_sql.py',
    *('scripts/local/next-ten/'+name for name in ('browser_preview.py',
      'verify_admission_inventory.py','verify_runtime_deadline.py','verify_postflight.py',
      'verify_live_metadata.py','verify_results.py','verify_engine.py')))
