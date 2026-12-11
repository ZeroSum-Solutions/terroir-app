#!/usr/bin/env python3
"""Fixed root-operated completion entry; never initialize, reset or Auth HTTP."""
import importlib.util
import json
from pathlib import Path
import sys

def main(argv):
    if argv == ['complete-v2']:
        sys.path.insert(0, str(Path(__file__).parent / 'next-ten'))
        import fixture_completion_v2_root
        return fixture_completion_v2_root.main(argv)
    # The original entry and all its strict predicates remain unchanged. A v2
    # refusal propagates; no exception can select the v1 path.
    spec = importlib.util.spec_from_file_location('next_ten_fixture_completion', Path(__file__).parent / 'next-ten/fixture_completion.py')
    module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
    return module.main(argv)


if __name__ == '__main__':
    try: print(json.dumps(main(sys.argv[1:])))
    except (Exception, KeyboardInterrupt) as error:
        print('Fixture completion refused (' + type(error).__name__ + '); preserve private marker/journal', file=sys.stderr)
        sys.exit(1)
