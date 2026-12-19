// Pure VM + real Node HTTP parser on memory sockets. No Next or OS listeners.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot, drain, VALID_WIRE, vmTest } from './next-ten-bootstrap-test-helper.mjs';

const bootTest = vmTest(test, assert, import.meta.url);

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const source = process.env.BOOTSTRAP_TEST_PREDECESSOR
  ? new URL('../../../../root-bootstrap-app01/tree/scripts/local/next-ten-bootstrap-app.mjs', import.meta.url)
  : undefined;
const start = (options = {}) => boot({ virtualClock: true, source, ...options });
function pending(h) {
  assert.equal(h.exitCode, undefined, 'must not exit before work/output completion');
  assert.doesNotMatch(h.stdout, /CLOSED/, 'must not announce closure with unfinished admitted work');
  assert.equal(h.watchdogs.length, 1, 'shutdown deadline is not renewed');
  assert.equal(h.watchdogs[0].ms, 8000);
  assert.equal(h.watchdogs[0].cleared, false);
}

bootTest('pending handler AND response drain before normal shutdown', async () => {
  const work = deferred();
  const h = await start({ handler: (_req, res) => work.promise.then(() => res.end('done')) });
  const socket = await h.send(VALID_WIRE, { keepOpen: true });
  assert.equal(h.dispatches.length, 1);
  await h.signal('SIGTERM'); pending(h);
  assert.equal(socket.destroyed, false, 'graceful shutdown must preserve active response');
  work.resolve(); await drain();
  assert.deepEqual(h.exitCalls, [0]);
  assert.equal(h.runtimeClosed, true);
  assert.equal(h.responses[0].writableFinished, true);
});

bootTest('completed response still waits for actual handler settlement', async () => {
  const work = deferred();
  const h = await start({ handler: (_req, res) => { res.end('done'); return work.promise; } });
  await h.send(VALID_WIRE, { keepOpen: true });
  assert.equal(h.responses[0].writableFinished, true);
  await h.signal('SIGTERM'); pending(h);
  work.resolve(); await drain(); assert.deepEqual(h.exitCalls, [0]);
});

bootTest('completed handler still waits for actual response finish', async () => {
  const h = await start({ handler: () => Promise.resolve() });
  await h.send(VALID_WIRE, { keepOpen: true });
  await h.signal('SIGTERM'); pending(h);
  h.responses[0].end('done'); await drain();
  assert.equal(h.responses[0].writableFinished, true);
  assert.deepEqual(h.exitCalls, [0]);
});

bootTest('handler rejection during shutdown stays failure after a completed response', async () => {
  const work = deferred();
  const h = await start({ handler: (_req, res) => { res.end('done'); return work.promise; } });
  await h.send(VALID_WIRE, { keepOpen: true });
  await h.signal('SIGTERM'); pending(h);
  work.reject(new Error('synthetic handler failure')); await drain();
  assert.deepEqual(h.exitCalls, [70]);
  assert.equal(h.runtimeClosed, true);
});

bootTest('handler rejection with unfinished response never succeeds', async () => {
  const work = deferred();
  const h = await start({ handler: () => work.promise });
  await h.send(VALID_WIRE, { keepOpen: true });
  await h.signal('SIGTERM'); pending(h);
  work.reject(new Error('synthetic rejected render')); await drain();
  assert.deepEqual(h.exitCalls, [70]);
});

bootTest('unfinished work expires the single original 8s watchdog as failure', async () => {
  const work = deferred();
  const h = await start({ handler: () => work.promise });
  await h.send(VALID_WIRE, { keepOpen: true });
  await h.signal('SIGTERM'); await h.signal('SIGINT'); await h.signal('SIGHUP'); pending(h);
  h.expireWatchdog(); assert.deepEqual(h.exitCalls, [70]);
});

bootTest('completed handler with a never-finishing response also expires as failure', async () => {
  const h = await start({ handler: () => undefined });
  await h.send(VALID_WIRE, { keepOpen: true });
  await h.signal('SIGTERM'); pending(h);
  h.expireWatchdog(); assert.deepEqual(h.exitCalls, [70]);
});

bootTest('premature response close or response error is sticky failure', async () => {
  for (const event of ['close', 'error']) {
    const h = await start({ handler: () => undefined });
    await h.send(VALID_WIRE, { keepOpen: true });
    if (event === 'close') h.responses[0].destroy();
    else h.responses[0].emit('error', new Error('synthetic response failure'));
    await drain(); assert.deepEqual(h.exitCalls, [70]);
  }
});

bootTest('final EPIPE callback cannot exit zero before the stream error event', async () => {
  const h = await start({ controlOutput: true });
  await h.send(VALID_WIRE); await h.signal('SIGTERM');
  assert.equal(h.exitCode, undefined);
  const watchdogHeld = !h.watchdogs[0].cleared;
  h.finishOutput(Object.assign(new Error('synthetic EPIPE'), { code: 'EPIPE' }));
  await drain(); assert.deepEqual(h.exitCalls, [70]);
  assert.equal(watchdogHeld, true);
});

bootTest('late stdout failure after final write callback overrides success', async () => {
  const h = await start({ controlOutput: true });
  await h.send(VALID_WIRE); await h.signal('SIGTERM');
  h.finishOutput();
  h.stdoutStream.emit('error', new Error('synthetic late stream failure'));
  await drain(); assert.deepEqual(h.exitCalls, [70]);
});

bootTest('backpressure requires both final write callback and drain, in either order', async () => {
  for (const callbackFirst of [true, false]) {
    const h = await start({ controlOutput: true, backpressure: true });
    await h.send(VALID_WIRE); await h.signal('SIGTERM');
    if (callbackFirst) h.finishOutput(); else h.stdoutStream.emit('drain');
    await drain(); assert.equal(h.exitCode, undefined);
    assert.equal(h.watchdogs[0].cleared, false);
    if (callbackFirst) h.stdoutStream.emit('drain'); else h.finishOutput();
    await drain(); assert.deepEqual(h.exitCalls, [0]);
    assert.equal(h.watchdogs[0].cleared, true);
  }
});

bootTest('late stream failure during backpressure and missing output completion never return zero', async () => {
  const h = await start({ controlOutput: true, backpressure: true });
  await h.send(VALID_WIRE); await h.signal('SIGTERM');
  h.finishOutput(); h.stdoutStream.emit('error', new Error('synthetic EPIPE'));
  await drain(); assert.ok(h.exitCode === undefined || h.exitCode === 70);
  if (h.exitCode === undefined) h.expireWatchdog();
  assert.deepEqual(h.exitCalls, [70]);
  const unknown = await start({ controlOutput: true });
  await unknown.send(VALID_WIRE); await unknown.signal('SIGTERM');
  assert.equal(unknown.watchdogs[0].cleared, false);
  unknown.expireWatchdog(); assert.deepEqual(unknown.exitCalls, [70]);
});

bootTest('stderr failure is nonrecursive and failure remains sticky through final output', async () => {
  for (const options of [{ stderrThrow: true }, { stderrError: true }]) {
    const h = await start({ ...options, nextFailure: true, controlOutput: true });
    h.stderrStream.emit('error', new Error('synthetic stderr failure'));
    h.finishOutput(); await drain(); assert.deepEqual(h.exitCalls, [70]);
    assert.equal(h.stderr, 'NEXT_TEN_BOOTSTRAP_ERROR_V1\n');
  }
});

bootTest('completed GET and completed status output permit simulated signal exit zero', async () => {
  const h = await start({ controlOutput: true });
  await h.send(VALID_WIRE); await h.signal('SIGTERM');
  assert.equal(h.runtimeClosed, true); assert.equal(h.exitCode, undefined);
  assert.equal(h.watchdogs[0].cleared, false);
  h.finishOutput(); await drain(); assert.deepEqual(h.exitCalls, [0]);
  assert.equal(h.watchdogs[0].cleared, true);
});

bootTest('all concurrently admitted requests drain, without dropping a pending member', async () => {
  const requests = [deferred(), deferred()]; let index = 0;
  const h = await start({ handler: (_req, res) => requests[index++].promise.then(() => res.end('done')) });
  await h.send(VALID_WIRE, { keepOpen: true }); await h.send(VALID_WIRE, { keepOpen: true });
  assert.equal(h.dispatches.length, 2);
  await h.signal('SIGTERM'); pending(h);
  requests[0].resolve(); await drain(); pending(h);
  assert.equal(h.runtimeClosed, false);
  requests[1].resolve(); await drain(); assert.deepEqual(h.exitCalls, [0]);
});

bootTest('synchronous final output failure, ready write failure and cleanup rejection cannot succeed', async () => {
  for (const options of [{ finalThrow: true }, { readyWriteError: true }, { closeFailure: true }]) {
    const h = await start(options);
    if (!options.readyWriteError) { await h.send(VALID_WIRE); await h.signal('SIGTERM'); }
    await drain(); assert.deepEqual(h.exitCalls, [70]);
  }
});

bootTest('callback success without required drain remains unknown until the original deadline', async () => {
  const h = await start({ controlOutput: true, backpressure: true });
  await h.send(VALID_WIRE); await h.signal('SIGTERM');
  h.finishOutput(); await drain();
  assert.equal(h.exitCode, undefined); assert.equal(h.watchdogs[0].cleared, false);
  h.expireWatchdog(); assert.deepEqual(h.exitCalls, [70]);
});

bootTest('shutdown blocks a newly queued GET before any new dispatch', async () => {
  const h = await start();
  const sending = h.send(VALID_WIRE, { keepOpen: true });
  await h.signal('SIGTERM'); await sending;
  assert.equal(h.dispatches.length, 0);
  assert.deepEqual(h.exitCalls, [0]);
});

bootTest('unexpected status stream closure before deferred exit is sticky failure', async () => {
  for (const name of ['stdoutStream', 'stderrStream']) {
    const h = await start({ controlOutput: true });
    await h.send(VALID_WIRE); await h.signal('SIGTERM');
    h.finishOutput(); h[name].emit('close');
    await drain(); assert.deepEqual(h.exitCalls, [70]);
  }
});
