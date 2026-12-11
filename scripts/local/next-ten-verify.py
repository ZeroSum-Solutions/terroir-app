#!/usr/bin/env python3
"""Execute one fixed next-ten verification. Source success never completes a criterion.

No runtime/test/review command is read from the manifest. All-mode invocation is
reserved to the root coordinator after the fixed fixtures and review evidence
exist. Failed and source-only attempts never create proof/<criterion>.txt.
See next-ten/verify_contract.py and verify_results.py for prospective interfaces.
"""
import argparse
import importlib.util
from pathlib import Path
import sys


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


HERE = Path(__file__).resolve().parent
c = load('next_ten_contract', HERE / 'next-ten/verify_contract.py')
launch = load('next_ten_review_launch', HERE / 'next-ten/review_launch.py')
launch.install(c)
c.review_policy = launch
results = load('next_ten_results', HERE / 'next-ten/verify_results.py')
r = load('next_ten_runtime', HERE / 'next-ten-run.py')
engine = load('next_ten_engine', HERE / 'next-ten/verify_engine.py')
results.install(c)
engine.install(c, results, r)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('criterion', choices=c.CRITERIA)
    parser.add_argument('--layer', choices=('source', 'all'), default='all')
    parser.add_argument('--manifest', type=Path, default=c.MANIFEST)
    args = parser.parse_args(argv)
    try:
        c.require(args.manifest == c.MANIFEST, 'wrong fixed manifest path')
        r.p.validate()
        with r.p.lease('verification'):
            proof = engine.Execution(args.criterion, args.layer).run(args.manifest)
        print(f"{args.criterion}: {proof['status']}; complete={str(proof['complete']).lower()}")
        return 0
    except Exception as error:
        print(f'{args.criterion}: NOT PROVEN ({type(error).__name__}); no completion proof published', file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
