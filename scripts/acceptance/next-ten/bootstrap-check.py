#!/usr/bin/env python3
"""T0 actual urllib HTTP/assertion driver; not a pre-existing PASS-file reader."""
import importlib.util
from pathlib import Path
import sys

spec=importlib.util.spec_from_file_location('next_ten_bootstrap',Path(__file__).parents[2]/'local/next-ten/bootstrap.py')
module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
if __name__=='__main__':
    try:module.main()
    except (Exception,KeyboardInterrupt) as error:
        # Never print HTTP bodies, private JSON, credential values or command text.
        print('Bootstrap refused: '+type(error).__name__+'; private evidence requires review',file=sys.stderr)
        raise SystemExit(1) from None
