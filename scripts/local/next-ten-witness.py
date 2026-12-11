#!/usr/bin/env python3
"""Explicit root integration entry. No runtime capability is discovered/loaded."""
from pathlib import Path
import sys
sys.path.insert(0,str(Path(__file__).parent/'next-ten'))
import witness_protocol as p
import witness_runtime as runtime_module


def main(argv=None, *, runtime=None):
    with runtime_module.Cancellation():return admitted_main(argv,runtime=runtime)


def admitted_main(argv=None, *, runtime=None):
    args=sys.argv[1:] if argv is None else argv
    if args==['plan']:
        print(p.canonical(dict(status='SOURCE PLAN ONLY',complete=False,manual_phases=list(runtime_module.STANDARD)+list(p.PRESENT_PHASE_IDS))).decode(),end='');return 0
    if args and args[0]=='--owner-v2':
        p.require(runtime is None,'UNSUPPORTED')
        from witness_owner_runtime import run
        run(args);return 0
    if args and args[0]=='--run-v2':
        p.require(runtime is None and len(args)==8 and args[2]=='--epoch'
            and args[4]=='--broker-request-fd' and args[6]=='--broker-response-fd'
            and args[5].isascii() and args[5].isdigit()
            and args[7].isascii() and args[7].isdigit(),'UNSUPPORTED')
        from witness_launch import admit_child_v2
        from witness_root_runtime import build_runtime_v2
        from witness_runtime_v2 import ControllerV2
        admission=admit_child_v2(Path(args[1]),expected_epoch=args[3],stream=sys.stdin.buffer,timeout=5)
        try:
            result=ControllerV2(build_runtime_v2(admission),admission=admission).run()
            print(p.canonical(dict(status=result['status'],complete=False,failure=result['failure'])).decode(),end='')
            return 0 if result['status']=='CAPTURED' else 2
        finally:admission.broker.close()
    p.require(len(args)==6 and args[0]=='--run' and args[2]=='--broker-request-fd' and args[4]=='--broker-response-fd' and args[3].isdigit() and args[5].isdigit(),'UNSUPPORTED')
    from witness_launch import admit_child
    admission=admit_child(Path(args[1]),stream=sys.stdin.buffer,timeout=5)
    try:
        if runtime is None:
            # One fixed reviewed source integration. No artifact/argv module name.
            try:from witness_root_runtime import build_runtime
            except ImportError:raise p.ProtocolError('UNSUPPORTED') from None
            runtime=build_runtime(admission)
        p.require(type(runtime) is runtime_module.RootRuntime,'UNSUPPORTED')
        result=runtime_module.Controller(runtime,admission=admission).run()
        print(p.canonical(dict(status=result['status'],complete=False,failure=result['failure'])).decode(),end='')
        return 0 if result['status']=='CAPTURED' else 2
    finally:admission.broker.close()


if __name__=='__main__':
    try:code=main()
    except BaseException:code=2
    sys.exit(code)
