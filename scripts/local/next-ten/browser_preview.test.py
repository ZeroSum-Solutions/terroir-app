"""Preview leaf tests use modeled external edges, never claim live admission."""
from contextlib import ExitStack
import os
from pathlib import Path
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import Mock,patch
import browser_preview as v

class Preview(unittest.TestCase):
    def test_forged_scope_refuses_before_any_preview_private_or_process_io(self):
        with patch.object(v.b.c,'regular') as read,patch.object(v.b.r,'owned') as owned,patch.object(v.b.r,'command') as command,self.assertRaises(ValueError):
            v.observe({},scope=SimpleNamespace(deadline=time.monotonic()+600))
        read.assert_not_called();owned.assert_not_called();command.assert_not_called()

    def test_modeled_external_edges_keep_low_remaining_bound_and_browser_purpose(self):
        clock=[599.75];source={'synthetic':'source'};ids={'synthetic':'target'};seen=[]
        scope=SimpleNamespace(deadline=600.,source=source,identities=ids,guard_metadata=lambda **kw:seen.append(('guard',kw['deadline'])))
        state={'identities':ids};value=dict(child_pid=42,child_pgid=42,started_at=1.)
        def bound(name,result):
            def call(*args,deadline,**kwargs):seen.append((name,deadline));return result
            return call
        with ExitStack() as stack:
            stack.enter_context(patch.object(time,'monotonic',side_effect=lambda:clock[0]))
            validate=stack.enter_context(patch.object(v.schema,'validate_scope',return_value=scope))
            stack.enter_context(patch.object(v.b.r,'owned',side_effect=bound('owned',state)))
            stack.enter_context(patch.object(v.b,'preview_evidence',side_effect=bound('pointer',(value,{}))))
            stack.enter_context(patch.object(v.b.c,'regular',side_effect=bound('regular',b'fixed')))
            stack.enter_context(patch.object(v.b.p,'materialized',side_effect=bound('materialized',None)))
            commands=stack.enter_context(patch.object(v.b.r,'command',side_effect=lambda *a,deadline,**kw:seen.append(('command',deadline)) or 'p42\nn127.0.0.1:3130\n'))
            stack.enter_context(patch.object(v.b,'process_row'))
            stack.enter_context(patch.object(os,'getpgid',return_value=42))
            result=v.observe(dict(source=source,identities=ids),scope=scope)
        validate.assert_called_once_with(scope,purpose='browser')
        self.assertEqual(result,v.hashlib.sha256(v.b.f.encoded(value)).hexdigest())
        self.assertTrue(seen);self.assertEqual({deadline for _,deadline in seen},{600.})
        self.assertEqual(commands.call_count,2)

    def test_preview_pointer_real_open_crossing_deadline_prevents_body_and_next_launch_read(self):
        with tempfile.TemporaryDirectory(dir=Path(tempfile.gettempdir()).resolve()) as folder:
            root=Path(folder);path=root/'preview-running.json';raw=b'{}';path.write_bytes(raw);path.chmod(0o600)
            clock=[599.9];opens=[];reads=[];actual_open,actual_fdopen=os.open,os.fdopen
            class Watch:
                def __init__(self,handle):self.handle=handle
                def __enter__(self):return self
                def __exit__(self,*args):self.handle.close()
                def fileno(self):return self.handle.fileno()
                def read(self,*args):reads.append(True);return self.handle.read(*args)
            def opened(path,*args,**kw):fd=actual_open(path,*args,**kw);opens.append(Path(path));clock[0]=601.;return fd
            with patch.object(v.b.c,'GOAL',root),patch.object(v.b,'PREVIEW_POINTER',path),patch.object(time,'monotonic',side_effect=lambda:clock[0]),patch.object(os,'open',side_effect=opened),patch.object(os,'fdopen',side_effect=lambda *a,**kw:Watch(actual_fdopen(*a,**kw))),self.assertRaises(ValueError):v.b.preview_evidence({},1.,deadline=600.)
            self.assertEqual(opens,[path]);self.assertEqual(reads,[])

    def test_short_preview_cap_clamps_all_observations(self):
        source={};ids={};scope=SimpleNamespace(deadline=1000.,source=source,identities=ids,guard_metadata=Mock())
        class Stop(ValueError):pass
        with patch.object(time,'monotonic',return_value=10.),patch.object(v.schema,'validate_scope',return_value=scope),patch.object(v.b.r,'owned',side_effect=Stop),self.assertRaises(Stop):v.observe(dict(source=source,identities=ids),scope=scope)
        scope.guard_metadata.assert_called_once_with(deadline=40.)

if __name__=='__main__':unittest.main(verbosity=2)
