// Fixed bootstrap lifecycle only. Python owns admission, custody and reaping.
import { createServer } from 'node:http';
import { Server } from 'node:net';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

// The checkout root comes from this module location and the Node binary from the running
// process; the binary is still held to the fixed version, size and SHA-256 below.
const SELF = '/scripts/local/next-ten-bootstrap-app.mjs';
const HERE = fileURLToPath(import.meta.url);

export const PROFILE = Object.freeze({
  root: HERE.slice(0, HERE.length - SELF.length),
  node: process.execPath,
  nodeSha256: 'ee6fb0e015284d83a91e8ec5213f43a157f8a392b58555301682892ba928c04a',
  nodeBytes: 120965360,
  nodeVersion: 'v24.18.0',
  policy: 'b2f1742fdec1bcae352a4009d80ccd6b9c8aad7b86dea7613cc6e8d409ae791f',
  host: '127.0.0.1', port: 3130, nextVersion: '16.2.12',
});
const ENTRY = `${PROFILE.root}${SELF}`;
export const FIXED_ENV = Object.freeze({
  HOME: homedir(),
  PATH: `${homedir()}/.nvm/versions/node/v24.18.0/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin`,
  LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8',
  __CF_USER_TEXT_ENCODING: '0x1F5:0x0:0x0',
  DO_NOT_TRACK: '1', NEXT_TELEMETRY_DISABLED: '1', NODE_ENV: 'production',
  NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:58621',
  NEXT_PUBLIC_SUPABASE_AUTH_COOKIE_NAME: 'sb-terroir-next-ten-20261014-auth-token',
  NEXT_PUBLIC_APP_URL: 'http://127.0.0.1:3130',
});
const PRIVATE_KEYS = Object.freeze([
  'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_SERVICE_ROLE_KEY',
  'ACTIVE_RESTAURANT_COOKIE_SECRET',
]);
const HEADER_LIMIT = 8192;
const SAFE_HEADERS = new Set([
  'host', 'accept', 'accept-encoding', 'accept-language', 'user-agent', 'connection',
]);
function requireThat(ok) { if (!ok) throw new Error('bootstrap refused'); }

export function validateEnvironment(env) {
  const keys = [...Object.keys(FIXED_ENV), ...PRIVATE_KEYS].sort();
  requireThat(JSON.stringify(Object.keys(env).sort()) === JSON.stringify(keys));
  for (const [key, value] of Object.entries(FIXED_ENV)) requireThat(env[key] === value);
  for (const key of PRIVATE_KEYS) {
    requireThat(typeof env[key] === 'string' && /^[\x21-\x7e]{1,8192}$/.test(env[key]));
  }
  requireThat(/^[a-f0-9]{64}$/.test(env.ACTIVE_RESTAURANT_COOKIE_SECRET));
}

function safeHeaders(raw) {
  if (!Array.isArray(raw) || raw.length > 32 || raw.length % 2) return false;
  const seen = new Set();
  let host;
  for (let i = 0; i < raw.length; i += 2) {
    const [name, value] = [raw[i], raw[i + 1]];
    if (typeof name !== 'string' || typeof value !== 'string') return false;
    const key = name.toLowerCase();
    if (!SAFE_HEADERS.has(key) || seen.has(key) || !/^[\x20-\x7e]*$/.test(value)
        || value !== value.trim() || value.length > 2048) return false;
    seen.add(key);
    if (key === 'host') host = value;
    if (key === 'connection' && value.toLowerCase() !== 'close') return false;
    if (key === 'accept' && !['*/*', 'text/html'].includes(value)) return false;
  }
  return host === '127.0.0.1:3130';
}

// Inspect bytes BEFORE Node's HTTP parser can fold headers or normalize a URL.
// "pending" never dispatches. One bodyless HTTP/1.1 request per connection.
export function inspectWire(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length > HEADER_LIMIT) return 'denied';
  if (bytes.some((byte) => byte > 126 || (byte < 32 && byte !== 13 && byte !== 10))) return 'denied';
  const wire = bytes.toString('ascii');
  if (/\r(?!\n|$)|(?<!\r)\n/.test(wire)) return 'denied';
  const end = wire.indexOf('\r\n\r\n');
  if (end < 0) return 'pending';
  if (end + 4 !== wire.length) return 'denied';
  const lines = wire.slice(0, end).split('\r\n');
  if (lines.shift() !== 'GET /login HTTP/1.1') return 'denied';
  const raw = [];
  for (const line of lines) {
    const match = /^([A-Za-z0-9-]+): ?([^\r\n]*)$/.exec(line);
    if (!match) return 'denied';
    raw.push(match[1], match[2]);
  }
  return safeHeaders(raw) ? 'allowed' : 'denied';
}

export function admissible(req) {
  return req.method === 'GET' && req.url === '/login' && req.httpVersion === '1.1'
    && req.socket.localAddress === PROFILE.host && req.socket.localPort === PROFILE.port
    && req.socket.remoteAddress === PROFILE.host && safeHeaders(req.rawHeaders)
    && Array.isArray(req.rawTrailers) && req.rawTrailers.length === 0;
}

function preflight() {
  requireThat(import.meta.url === pathToFileURL(ENTRY).href && process.cwd() === PROFILE.root
    && process.execPath === PROFILE.node && process.version === PROFILE.nodeVersion
    && process.execArgv.length === 0 && process.argv.length === 2 && process.argv[1] === ENTRY);
  validateEnvironment(process.env);
  const info = lstatSync(PROFILE.node);
  requireThat(info.isFile() && !info.isSymbolicLink() && info.size === PROFILE.nodeBytes
    && realpathSync(PROFILE.node) === PROFILE.node);
  requireThat(createHash('sha256').update(readFileSync(PROFILE.node)).digest('hex') === PROFILE.nodeSha256);
  requireThat(!readdirSync(PROFILE.root).some((name) => name.startsWith('.env') && !name.endsWith('.example')));
  // A genuine immutable, Source-bound production build is a PARENT prerequisite.
  // These checks only refuse absent/wrong builds; they do not attest that binding.
  const build = `${PROFILE.root}/.next`;
  requireThat(lstatSync(build).isDirectory() && !lstatSync(build).isSymbolicLink());
  requireThat(/^[A-Za-z0-9_-]{1,128}\s*$/.test(readFileSync(`${build}/BUILD_ID`, 'utf8')));
  const files = JSON.parse(readFileSync(`${build}/required-server-files.json`, 'utf8'));
  requireThat(files.appDir === PROFILE.root && files.config?.distDir === '.next'
    && !files.config?.experimental?.testProxy && !files.config?.experimental?.isExperimentalCompile
    && files.config?.output !== 'export');
  // Next's production prepare() otherwise imports/registers this build hook.
  requireThat(!readdirSync(`${build}/server`).some((name) => name.startsWith('instrumentation')));
}

async function main() {
  process.exitCode = 70; // A handle-less startup await must never exit successfully.
  let server, runtime, ready = false, stopping = false, failed = false, closing, reported = false;
  const sockets = new Set();
  const states = new WeakMap();
  const active = new Set();
  const finalOutput = (timer) => {
    let returned = false, flushed = false, drainSeen = false, backpressure = false, queued = false;
    const finish = () => {
      if (!returned || !flushed || (backpressure && !drainSeen && !failed) || queued) return;
      queued = true;
      // Node may emit a write's error after its callback. Observe that turn too.
      setImmediate(() => {
        if (process.stdout.destroyed || process.stdout.errored) failed = true;
        process.stdout.removeListener('drain', onDrain);
        clearTimeout(timer);
        process.exit(failed ? 70 : 0);
      });
    };
    const onDrain = () => { drainSeen = true; finish(); };
    process.stdout.on('drain', onDrain);
    try {
      backpressure = process.stdout.write('NEXT_TEN_BOOTSTRAP_CLOSED_V1\n', (error) => {
        if (error) failed = true;
        flushed = true;
        finish();
      }) === false;
      returned = true;
      finish();
    } catch {
      failed = true;
      process.stdout.removeListener('drain', onDrain);
      clearTimeout(timer);
      process.exit(70);
    }
  };
  const stop = (code) => {
    failed ||= code !== 0;
    stopping = true;
    if (closing) return closing;
    closing = (async () => {
      const timer = setTimeout(() => { failed = true; process.exit(70); }, 8000);
      try {
        if (server?.listening) {
          const closed = new Promise((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
          for (const socket of sockets) if (!states.get(socket)?.active) socket.destroy();
          // stopping blocks new dispatches; the active snapshot cannot grow.
          await Promise.all([...active, closed]);
        }
        else await Promise.all(active);
        if (runtime) await runtime.server.close();
      } catch { failed = true; }
      finalOutput(timer);
    })();
    return closing;
  };
  const fatal = () => {
    failed = true;
    if (!reported) {
      reported = true;
      try { process.stderr.write('NEXT_TEN_BOOTSTRAP_ERROR_V1\n', (error) => { if (error) failed = true; }); }
      catch { /* Already failed. Never recursively report a broken output stream. */ }
    }
    void stop(70);
  };
  const streamError = () => { failed = true; void stop(70); };
  process.stdout.on('error', streamError);
  process.stderr.on('error', streamError);
  process.stdout.on('close', streamError);
  process.stderr.on('close', streamError);
  // Signals only request shutdown; no file, permit or JSON selects a lifecycle.
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
    process.on(signal, () => { stopping = true; if (ready) void stop(0); });
  }
  process.on('uncaughtException', fatal);
  process.on('unhandledRejection', fatal);
  try {
    preflight();
    server = createServer({ maxHeaderSize: HEADER_LIMIT, insecureHTTPParser: false, joinDuplicateHeaders: false }, (req, res) => {
      const state = states.get(req.socket);
      const reject = () => { if (state) state.denied = true; req.socket.destroy(); };
      if (stopping || !state || state.wire !== 'allowed' || state.used || !admissible(req)) return reject();
      state.used = true;
      req.on('error', reject);
      req.on('aborted', reject);
      req.on('data', reject);
      req.on('end', () => {
        // Let Node finish parsing this input chunk before any Next dispatch.
        setImmediate(() => {
          if (stopping || state.denied || req.aborted || req.socket.destroyed || !req.complete || req.rawTrailers.length) return reject();
          res.shouldKeepAlive = false;
          res.setHeader('Connection', 'close');
          res.setHeader('Cache-Control', 'no-store');
          state.active = true;
          let responseSettled = false, finishResponse;
          const response = new Promise((resolve) => { finishResponse = resolve; });
          const responseDone = (ok) => {
            if (responseSettled) return;
            responseSettled = true;
            finishResponse(ok);
            if (!ok) fatal();
          };
          res.once('finish', () => responseDone(res.writableFinished));
          res.once('close', () => responseDone(res.writableFinished));
          res.on('error', () => { responseDone(false); fatal(); });
          const handler = Promise.resolve().then(() => runtime.requestHandler(req, res)).then(
            () => true,
            () => { res.destroy(); fatal(); return false; },
          );
          const work = Promise.all([handler, response]).then(([handled, finished]) => {
            if (!handled || !finished) failed = true;
            state.active = false;
            active.delete(work);
          });
          active.add(work);
        });
      });
    });
    server.maxRequestsPerSocket = 1;
    server.headersTimeout = 5000;
    server.requestTimeout = 5000;
    server.timeout = 5000;
    server.on('timeout', (socket) => socket.destroy());
    server.on('connection', (socket) => {
      const state = { bytes: Buffer.alloc(0), wire: 'pending', denied: false, used: false };
      states.set(socket, state);
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
      if (stopping || socket.remoteAddress !== PROFILE.host || socket.localAddress !== PROFILE.host
          || socket.localPort !== PROFILE.port) { socket.destroy(); return; }
      socket.prependListener('data', (chunk) => {
        if (state.wire !== 'pending' || chunk.length + state.bytes.length > HEADER_LIMIT) {
          state.denied = true; socket.destroy(); return;
        }
        state.bytes = Buffer.concat([state.bytes, chunk]);
        state.wire = inspectWire(state.bytes);
        if (state.wire === 'denied') { state.denied = true; socket.destroy(); }
      });
    });
    for (const event of ['upgrade', 'connect']) server.on(event, (_req, socket) => socket.destroy());
    for (const event of ['checkContinue', 'checkExpectation']) server.on(event, (req) => req.socket.destroy());
    server.on('clientError', (_err, socket) => socket.destroy());
    server.on('error', fatal);
    // No second TCP listener can be opened by this cooperating in-process Next.
    // This is a fixed listen gate, not a sandbox against hostile same-UID code.
    const nativeListen = Server.prototype.listen;
    let listened = false;
    Object.defineProperty(Server.prototype, 'listen', { configurable: false, writable: false,
      value: function (...args) {
        requireThat(this === server && !listened && args.length === 1
          && JSON.stringify(args[0]) === JSON.stringify({ host: PROFILE.host, port: PROFILE.port, exclusive: true }));
        listened = true;
        return Reflect.apply(nativeListen, this, args);
      },
    });
    const require = createRequire(import.meta.url);
    requireThat(require('next/package.json').version === PROFILE.nextVersion);
    // Installed 16.2.12: customServer:false returns the in-process NextServer,
    // avoiding the public wrapper's lazy upgrade handler and router-server's
    // default eager import of EVERY page. This literal config is bootstrap-only.
    const app = require('next')({ dir: PROFILE.root, port: PROFILE.port,
      hostname: PROFILE.host, dev: false, customServer: false, quiet: true,
      conf: { distDir: '.next', skipTrailingSlashRedirect: true,
        experimental: { preloadEntriesOnStart: false } } });
    runtime = { server: app, requestHandler: app.getRequestHandler() };
    // The wrapper's prepare() skips awaiting Node-server preparation in prod.
    const nodeServer = await app.getServer();
    await nodeServer.prepare();
    requireThat(typeof runtime.requestHandler === 'function' && typeof app.close === 'function');
    if (stopping) return await stop(70);
    await new Promise((resolve, reject) => {
      server.once('listening', resolve);
      server.once('error', reject);
      server.listen({ host: PROFILE.host, port: PROFILE.port, exclusive: true });
    });
    if (stopping) return await stop(70);
    ready = true;
    process.stdout.write('NEXT_TEN_BOOTSTRAP_READY_V1\n', (error) => { if (error) streamError(); });
  } catch { fatal(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void main();
