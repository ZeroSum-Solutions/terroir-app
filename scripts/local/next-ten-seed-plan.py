#!/usr/bin/env python3
"""Root-only emit-only plan; no SQL/Auth/app execution and no CLI options.

Read-only owned-resource checks run under existing leases. Output never admits
mutation: actual application requires fresh reviewed admission and Source checkpoint.
"""
import importlib.util
import json
from pathlib import Path
import sys
import time

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE / 'next-ten'))
import seed_plan as seed
import provisional_capture as cap
import retained_preservation as retained

spec = importlib.util.spec_from_file_location('seed_plan_capture_entry', HERE / 'next-ten-provisional-capture.py')
capture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(capture)
p = capture.p


def run():
    deadline = time.monotonic() + 300.
    p.validate(deadline=deadline)
    with p.lease('controller', deadline=deadline), p.lease('preview', deadline=deadline):
        c = retained.original.completion_module()
        read = lambda path: c.types.c.regular(path, p.ROOT / '.tmp', True, deadline=deadline)
        folder = p.ROOT / '.tmp' / seed.CAPTURE
        before = capture.runtime.owned(deadline=deadline)
        protected = capture.runtime.preserved(before, deadline=deadline)
        preservation, binding = retained.preservation_spec(deadline=deadline)
        receipt, target = seed.capture_binding(lambda name: read(folder / name),
            owned=before, preserved=protected, spec=preservation)
        sources = capture.source_hashes(deadline)
        seed.p.require(sources == receipt['started_source_sha256'], 'SOURCE')
        # Include the emit-only implementation and its imported fixed capture
        # entry. All capture dependency bytes are already in sources.
        sources.update({name: cap.digest(p.regular(p.ROOT / name, deadline=deadline))
                        for name in seed.FILES})
        original_raw = c.f.private_bounded(c.f.STATE, deadline=deadline)
        state = c.original_state(original_raw, before, binding['historical_dependencies'], deadline=deadline)
        sql = seed.transaction(preservation, run_id=state['runId'],
            seed=p.regular(c.f.SEED, deadline=deadline), target=target, deadline=deadline)
        journal = seed.planned_journal(original_raw, spec=preservation)
        def recheck():
            p.budget(deadline)
            seed.p.require(capture.runtime.owned(deadline=deadline) == before, 'BINDING')
            seed.p.require(capture.runtime.preserved(before, deadline=deadline) == protected, 'BINDING')
            seed.p.require(c.f.private_bounded(c.f.STATE, deadline=deadline) == original_raw, 'BINDING')
            seed.p.require({name: cap.digest(p.regular(p.ROOT / name, deadline=deadline))
                       for name in sources} == sources, 'SOURCE')
            seed.p.require(cap.digest(read(folder / 'final-receipt.json')) == seed.CAPTURE_SHA, 'HASH')
        recheck()
        path = seed.new_attempt(c.GOAL / 'attempts')
        plan = {'version': 1, 'status': seed.STATUS, 'admission': False,
            'attempt': path.name, 'project': p.PROJECT, 'api': p.API, 'db': p.DB,
            'target': {'system_identifier': target.system_identifier, 'server_version_num': 170006,
                       'server_port': 5432, 'database': 'postgres', 'current_user': 'postgres',
                       'session_user': 'postgres'},
            'identities': before['identities'],
            'owned_state_sha256': cap.digest(cap.canonical(before)),
            'protected_inventory_sha256': cap.digest(cap.canonical(protected)),
            'source_sha256': sources, 'retained_source_binding': binding,
            'recovery_source_checkpoint': '47e1659082bb4f0b0a4919abf9d94c598a52dcd8',
            'emitter_not_in_recovery_checkpoint': True,
            'original_journal_sha256': preservation['journal_sha256'],
            'historical_expected_digests': preservation['expected'],
            'retained_capture': {'attempt': seed.CAPTURE, 'receipt_sha256': seed.CAPTURE_SHA},
            'mutation_requires': ['fresh_root_pre_mutation_admission', 'new_source_checkpoint',
                                  'independent_database_security_review_of_exact_sql'],
            'registry_output': 'TENTATIVE_UNTIL_ACTUAL_COMMIT_AND_INDEPENDENT_READBACK',
            'created_ns': time.time_ns()}
        # No ready plan is published unless fresh postflight still agrees.
        recheck()
        result = seed.publish(path, sql=sql, journal=journal, plan=plan, before_final=recheck)
        recheck()
        print(json.dumps({'status': seed.STATUS, 'admission': False,
                          'attempt': path.name, 'plan_sha256': result}))
        return 0


if __name__ == '__main__':
    try:
        if len(sys.argv) != 1:
            raise ValueError('NO_ARGUMENTS_ALLOWED')
        sys.exit(run())
    except Exception as error:
        print(json.dumps({'status': seed.STATUS, 'admission': False,
                          'category': capture.category(error)}))
        sys.exit(1)
