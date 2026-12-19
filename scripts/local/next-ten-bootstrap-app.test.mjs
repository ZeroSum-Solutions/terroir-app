// No listeners, Next import, providers or real HTTP. In-memory Node parser only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { PROFILE, FIXED_ENV, inspectWire, admissible, validateEnvironment } from './next-ten-bootstrap-app.mjs';
import { boot, drain, VALID_WIRE, vmTest } from './next-ten-bootstrap-test-helper.mjs';

const bootTest = vmTest(test, assert, import.meta.url);

const env = () => ({ ...FIXED_ENV, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'synthetic-public',
  SUPABASE_SERVICE_ROLE_KEY: 'synthetic-private', ACTIVE_RESTAURANT_COOKIE_SECRET: 'a'.repeat(64) });
const wire = (target = '/login', method = 'GET', extra = '') => `${method} ${target} HTTP/1.1\r\nHost: 127.0.0.1:3130\r\n${extra}\r\n`;
const req = () => ({ method: 'GET', url: '/login', httpVersion: '1.1', rawTrailers: [],
  rawHeaders: ['Host', '127.0.0.1:3130'],
  socket: { localAddress: '127.0.0.1', localPort: 3130, remoteAddress: '127.0.0.1' } });

test('the binary pin matches observed local bytes and version', () => {
  // changed: PROFILE.node is now the running binary, so identity rests on the version, size and SHA-256 below.
  assert.equal(process.execPath, PROFILE.node);
  assert.equal(process.version, PROFILE.nodeVersion);
  const bytes = readFileSync(PROFILE.node);
  assert.equal(bytes.length, PROFILE.nodeBytes);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), PROFILE.nodeSha256);
});

test('exact private environment refuses extra/missing keys, provider/Node injection and target drift', () => {
  validateEnvironment(env());
  for (const [key, value] of [['NODE_OPTIONS', '--import=evil'], ['TYPESAFE_API_KEY', 'synthetic'],
    ['NEXT_PUBLIC_APP_URL', 'http://0.0.0.0:3130'], ['NEXT_PUBLIC_SUPABASE_URL', 'http://127.0.0.1:58421'],
    ['NODE_ENV', 'development'], ['ACTIVE_RESTAURANT_COOKIE_SECRET', 'bad'],
    ['SUPABASE_SERVICE_ROLE_KEY', 'secret\nvalue'], ['PORT', '9999'], ['BOOTSTRAP_MODE', 'normal']]) {
    assert.throws(() => validateEnvironment({ ...env(), [key]: value }));
  }
  for (const key of Object.keys(env())) {
    const missing = env(); delete missing[key]; assert.throws(() => validateEnvironment(missing));
  }
});

const badWires = [
  ...['/', '/pilot', '/api/health', '/_next/static/a.js', '/auth/callback', '/login/', '/Login',
    '/login?', '/login?x=1', '/login#x', '/%6cogin', '/log%69n', '//login', '/./login',
    '/x/../login', '/login%2f', '/login%00', '/login\\', 'http://127.0.0.1:3130/login'].map((url) => wire(url)),
  ...['HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'TRACE', 'CONNECT', 'get'].map((method) => wire('/login', method)),
  ...['Cookie: x=y', 'Authorization: x', 'Next-Action: x', 'RSC: 1', 'Upgrade: websocket',
    'Transfer-Encoding: chunked', 'Content-Length: 1', 'Content-Length: 0', 'Expect: 100-continue',
    'Next-Router-State-Tree: x', 'Next-Url: /pilot', 'X-Forwarded-Host: example.invalid',
    'X-Middleware-Subrequest: proxy', 'Accept: text/x-component', 'Connection: upgrade',
    'Host: 127.0.0.1:3130', 'hOsT: localhost:3130', 'User-Agent: a\r\nuser-agent: b',
    'Content-Length: 0\r\ncontent-length: 0', 'Transfer-Encoding: chunked\r\nContent-Length: 1',
    'User-Agent : x', 'User-Agent:\tx', 'User-Agent: a\r\n b', 'User-Agent: a\r\n\tb',
    'Accept: */*\r\nAccept: text/html', 'RSC:', 'Next-Action:'].map((line) => wire('/login', 'GET', line + '\r\n')),
  VALID_WIRE + 'x', VALID_WIRE + VALID_WIRE, wire().replaceAll('\r\n', '\n'),
  wire().replace('HTTP/1.1', 'HTTP/1.0'), wire().replace('HTTP/1.1', 'HTTP/2.0'),
  wire().replace('Host: 127.0.0.1:3130\r\n', ''),
  wire().replace('127.0.0.1:3130', 'localhost:3130'), wire().replace('127.0.0.1:3130', '[::1]:3130'),
  wire('/login', 'GET', 'User-Agent: ' + 'a'.repeat(8192) + '\r\n'),
];
test('raw admission accepts one exact bodyless document and refuses hostile wire matrix', () => {
  assert.equal(inspectWire(Buffer.from(VALID_WIRE)), 'allowed');
  assert.equal(inspectWire(Buffer.from(wire('/login', 'GET', 'Accept: text/html\r\nConnection: close\r\n'))), 'allowed');
  for (const input of badWires) assert.equal(inspectWire(Buffer.from(input)), 'denied', JSON.stringify(input.slice(0, 150)));
  for (let cut = 0; cut < VALID_WIRE.length; cut++) assert.equal(inspectWire(Buffer.from(VALID_WIRE.slice(0, cut))), 'pending');
  assert.equal(inspectWire(Buffer.from(wire('/login', 'GET', 'User-Agent: café\r\n'))), 'denied');
});

test('parsed-request gate independently refuses normalized headers, methods and socket aliases', () => {
  assert.equal(admissible(req()), true);
  for (const change of [{ method: 'HEAD' }, { url: '/login?' }, { httpVersion: '1.0' },
    { rawHeaders: ['Host', '127.0.0.1:3130', 'RSC', '1'] }, { rawTrailers: ['x', 'y'] }]) {
    assert.equal(admissible({ ...req(), ...change }), false);
  }
  for (const change of [{ localPort: 3131 }, { localAddress: '0.0.0.0' }, { remoteAddress: '::ffff:127.0.0.1' }]) {
    const value = req(); Object.assign(value.socket, change); assert.equal(admissible(value), false);
  }
});

bootTest('real in-memory HTTP parser: only admitted GET reaches simulated Next, with close semantics', async () => {
  const h = await boot();
  assert.equal(h.listenCalls.length, 1);
  assert.deepEqual(h.listenCalls[0], { host: '127.0.0.1', port: 3130, exclusive: true });
  assert.equal(h.nextOptions.dev, false);
  assert.equal(h.nextOptions.customServer, false);
  assert.equal(h.nextOptions.conf.experimental.preloadEntriesOnStart, false);
  assert.match(h.stdout, /^NEXT_TEN_BOOTSTRAP_READY_V1\n$/);
  const socket = await h.send(VALID_WIRE);
  assert.equal(h.dispatches.length, 1);
  assert.equal(h.dispatches[0].url, '/login');
  assert.match(socket.output, /connection: close/i);
  assert.match(socket.output, /cache-control: no-store/i);
  await h.signal('SIGTERM');
  assert.equal(h.runtimeClosed, true);
  assert.equal(h.exitCode, 0);
  assert.match(h.stdout, /NEXT_TEN_BOOTSTRAP_CLOSED_V1\n$/);
});

bootTest('real in-memory HTTP parser rejects every hostile request before simulated Next', async () => {
  const h = await boot();
  for (const input of badWires) {
    await h.send(input);
    assert.equal(h.dispatches.length, 0, JSON.stringify(input.slice(0, 150)));
  }
  await h.signal('SIGTERM');
  assert.equal(h.exitCode, 0);
});

bootTest('split headers work; trailing data, body, pipelining and interrupted headers never dispatch', async () => {
  const h = await boot();
  await h.send([VALID_WIRE.slice(0, 10), VALID_WIRE.slice(10)], { between: false });
  assert.equal(h.dispatches.length, 1);
  h.dispatches.length = 0;
  await h.send([VALID_WIRE, 'body'], { between: false });
  await h.send(wire('/login', 'GET', 'Content-Length: 4\r\n') + 'body');
  await h.send([VALID_WIRE, VALID_WIRE], { between: false });
  await h.send(VALID_WIRE.slice(0, -1));
  assert.equal(h.dispatches.length, 0);
  await h.signal('SIGHUP');
});

bootTest('startup failure, hooks and missing build never listen; signals close the lifecycle fixture', async () => {
  for (const options of [{ missingBuild: true }, { nextFailure: true }, { wrongHash: true },
    { ambientKey: true }, { dotenv: true }, { instrumentation: true }, { prepareFailure: true }]) {
    const h = await boot(options);
    assert.equal(h.listenCalls.length, 0);
    assert.equal(h.exitCode, 70);
    assert.equal(h.dispatches.length, 0);
    assert.doesNotMatch(h.stdout, /READY/);
    assert.equal(h.stderr, 'NEXT_TEN_BOOTSTRAP_ERROR_V1\n');
  }
  const h = await boot({ deferPrepare: true });
  assert.equal(h.listenCalls.length, 0, 'underlying preparation must finish before listen');
  h.process.emit('SIGINT');
  h.prepared(); await drain();
  assert.equal(h.listenCalls.length, 0);
  assert.equal(h.exitCode, 70);
  assert.equal(h.runtimeClosed, true);
});

bootTest('side-listener and alternate listen tuple are refused without binding', async () => {
  const h = await boot();
  assert.throws(() => h.server.listen({ host: '127.0.0.1', port: 3130, exclusive: true }));
  assert.throws(() => new h.NetServer().listen({ host: '127.0.0.1', port: 9999 }));
  assert.equal(h.listenCalls.length, 1);
  await h.signal('SIGINT');
});
