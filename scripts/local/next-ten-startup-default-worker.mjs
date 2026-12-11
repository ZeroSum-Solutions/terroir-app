// Test-only child: unresolved VM Next stub, no listener or genuine Next startup.
import { boot } from './next-ten-bootstrap-test-helper.mjs';
const h = await boot({ deferPrepare: true, naturalExitCode: true });
if (process.argv[2] === 'pre-ready-signal') h.process.emit('SIGTERM');
