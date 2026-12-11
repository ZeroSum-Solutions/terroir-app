#!/usr/bin/env python3
"""Fixed verifier dispatcher for actual local urllib HTTP/assertion execution."""
import importlib.util
import json
from pathlib import Path
import sys

path = Path(__file__).resolve().parents[2] / 'local/next-ten/auth_http.py'
spec = importlib.util.spec_from_file_location('next_ten_auth_http', path)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
if __name__ == '__main__':
    try:
        print(json.dumps(module.main(), separators=(',', ':')))
    except (Exception, KeyboardInterrupt) as error:
        print('Auth HTTP NOT PROVEN (' + type(error).__name__ + '); private attempt evidence only', file=sys.stderr)
        sys.exit(1)
