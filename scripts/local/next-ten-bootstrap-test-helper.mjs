// Test-only VM dependency fixture. It does NOT initialize Next or bind sockets.
import { createServer } from 'node:http';
import { Server, Socket } from 'node:net';
import dgram from 'node:dgram';
import { EventEmitter } from 'node:events';
import { Duplex } from 'node:stream';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PROFILE, FIXED_ENV } from './next-ten-bootstrap-app.mjs';

// A bug in this fixture must never turn a unit run into a real listener/client.
Server.prototype.listen = () => { throw new Error('real listen forbidden in unit run'); };
Socket.prototype.connect = () => { throw new Error('real connect forbidden in unit run'); };
dgram.Socket.prototype.bind = () => { throw new Error('real UDP bind forbidden in unit run'); };
// vm.SourceTextModule exists only under --experimental-vm-modules. A plain `node --test`
// run reruns the calling file once with that flag instead of failing on the missing API.
export function vmTest(test, assert, fileUrl) {
  if (typeof vm.SourceTextModule === 'function') return test;
  test('reruns this file with --experimental-vm-modules', () => {
    const file = fileURLToPath(fileUrl);
    // A nested runner that inherits the parent's test context runs nothing and exits 0.
    const { NODE_TEST_CONTEXT: _parent, ...env } = process.env;
    const result = spawnSync(process.execPath, ['--experimental-vm-modules', '--test', '--test-reporter=tap', file],
      { encoding: 'utf8', timeout: 60000, env, stdio: ['ignore', 'pipe', 'pipe'] });
    const count = (name) => Number((new RegExp(`^# ${name} (\\d+)$`, 'm').exec(result.stdout) ?? [])[1]);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.ok(count('pass') > 0 && count('fail') === 0, result.stdout + result.stderr);
  });
  return () => {};
}
export const VALID_WIRE = 'GET /login HTTP/1.1\r\nHost: 127.0.0.1:3130\r\n\r\n';
export const drain = async () => { for (let i = 0; i < 5; i++) await new Promise(setImmediate); };

class MemorySocket extends Duplex {
  localAddress = '127.0.0.1'; localPort = 3130; remoteAddress = '127.0.0.1';
  output = '';
  _read() {}
  _write(chunk, _encoding, callback) { this.output += chunk.toString(); callback(); }
  setTimeout() { return this; }
  setNoDelay() { return this; }
  setKeepAlive() { return this; }
  destroySoon() { this.end(); }
}

export async function boot(options = {}) {
  const h = { stdout: '', stderr: '', dispatches: [], responses: [], listenCalls: [], runtimeClosed: false,
    exitCalls: [], finalCallbacks: [], watchdogs: [] };
  const stdout = Object.assign(new EventEmitter(), { destroyed: false, errored: null,
    write(value, done) {
      h.stdout += value;
      if (value === 'NEXT_TEN_BOOTSTRAP_CLOSED_V1\n' && options.finalThrow) throw new Error('synthetic final write throw');
      if (value === 'NEXT_TEN_BOOTSTRAP_CLOSED_V1\n' && options.controlOutput) {
        h.finalCallbacks.push(done);
        return !options.backpressure;
      }
      if (done) queueMicrotask(() => done(options.readyWriteError ? new Error('synthetic ready EPIPE') : undefined));
      return true;
    } });
  const stderr = Object.assign(new EventEmitter(), { write(value, done) {
    h.stderr += value;
    if (options.stderrThrow) throw new Error('synthetic stderr failure');
    if (done) queueMicrotask(() => done(options.stderrError ? new Error('synthetic EPIPE') : undefined));
    return true;
  } });
  h.stdoutStream = stdout; h.stderrStream = stderr;
  h.finishOutput = (error) => { const cb = h.finalCallbacks.shift(); if (!cb) throw new Error('no final write'); cb(error); };
  const proc = Object.assign(new EventEmitter(), {
    cwd: () => PROFILE.root, execPath: PROFILE.node, version: PROFILE.nodeVersion, execArgv: [],
    argv: [PROFILE.node, `${PROFILE.root}/scripts/local/next-ten-bootstrap-app.mjs`],
    env: { ...FIXED_ENV, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'synthetic-public',
      SUPABASE_SERVICE_ROLE_KEY: 'synthetic-private', ACTIVE_RESTAURANT_COOKIE_SECRET: 'a'.repeat(64) },
    stdout, stderr,
    exit(code) { h.exitCalls.push(code); h.exitCode ??= code; },
  });
  if (options.ambientKey) proc.env.NODE_OPTIONS = '--import=bad';
  if (options.naturalExitCode) Object.defineProperty(proc, 'exitCode', {
    get: () => process.exitCode, set: (value) => { process.exitCode = value; },
  });
  h.process = proc;
  class NetServer {
    listen(value) {
      h.listenCalls.push(JSON.parse(JSON.stringify(value)));
      this.listening = true;
      queueMicrotask(() => this.emit('listening'));
      return this;
    }
  }
  h.NetServer = NetServer;
  const fs = {
    lstatSync(path) {
      if (options.missingBuild && path.endsWith('/.next')) throw new Error('no build');
      return { isFile: () => path === PROFILE.node, isDirectory: () => path.endsWith('/.next'),
        isSymbolicLink: () => false, size: PROFILE.nodeBytes };
    },
    realpathSync: (path) => path,
    readdirSync: (path) => path.endsWith('/server') ? (options.instrumentation ? ['instrumentation.js'] : [])
      : options.dotenv ? ['.env.local'] : ['.env.local.example'],
    readFileSync(path) {
      if (path === PROFILE.node) return Buffer.from('unit fixture; real pin is checked separately');
      if (path.endsWith('/BUILD_ID')) return 'synthetic-build\n';
      if (path.endsWith('/required-server-files.json')) return JSON.stringify({ appDir: PROFILE.root, config: { distDir: '.next' } });
      throw new Error('unexpected filesystem read');
    },
  };
  let prepare;
  const prepared = new Promise((resolve) => { prepare = resolve; });
  h.prepared = prepare;
  const modules = {
    'node:http': { createServer(settings, dispatch) {
      // This is the actual Node HTTP parser on a memory Duplex, never a network.
      const server = createServer(settings, dispatch);
      Object.defineProperty(server, 'listening', { value: false, writable: true });
      server.listen = (...args) => NetServer.prototype.listen.apply(server, args);
      server.close = (callback) => { server.listening = false; queueMicrotask(callback); return server; };
      h.server = server;
      return server;
    } },
    'node:net': { Server: NetServer },
    'node:crypto': { createHash: () => ({ update() { return this; }, digest: () => options.wrongHash ? '0'.repeat(64) : PROFILE.nodeSha256 }) },
    'node:fs': fs, 'node:url': { fileURLToPath, pathToFileURL }, 'node:os': { homedir },
    'node:module': { createRequire: () => (name) => {
      if (name === 'next/package.json') return { version: '16.2.12' };
      if (name !== 'next') throw new Error('unexpected dependency');
      return (opts) => {
        h.nextOptions = opts;
        if (options.nextFailure) throw new Error('synthetic startup failure');
        return {
          getRequestHandler() { return (req, res) => {
            h.dispatches.push(req); h.responses.push(res);
            if (options.handler) return options.handler(req, res, h);
            res.end('<html>synthetic render</html>');
          }; },
          async getServer() { return { async prepare() {
            if (options.deferPrepare) await prepared;
            if (options.prepareFailure) throw new Error('synthetic prepare failure');
          } }; },
          async close() { h.runtimeClosed = true; if (options.closeFailure) throw new Error('synthetic close failure'); },
        };
      };
    } },
  };
  const timers = options.virtualClock ? {
    setTimeout(callback, ms) { const timer = { callback, ms, cleared: false }; h.watchdogs.push(timer); return timer; },
    clearTimeout(timer) { timer.cleared = true; },
  } : { setTimeout, clearTimeout };
  h.expireWatchdog = () => {
    const live = h.watchdogs.filter((timer) => !timer.cleared);
    if (live.length !== 1 || live[0].ms !== 8000) throw new Error('missing/renewed shutdown watchdog');
    live[0].callback();
  };
  const context = vm.createContext({ process: proc, Buffer, ...timers, setImmediate });
  const source = readFileSync(options.source ?? new URL('./next-ten-bootstrap-app.mjs', import.meta.url), 'utf8');
  const evaluatedModule = new vm.SourceTextModule(source, { context, initializeImportMeta(meta) { meta.url = pathToFileURL(proc.argv[1]).href; } });
  await evaluatedModule.link((name) => {
    const exports = modules[name];
    if (!exports) throw new Error(`unexpected import ${name}`);
    return new vm.SyntheticModule(Object.keys(exports), function () {
      for (const [key, value] of Object.entries(exports)) this.setExport(key, value);
    }, { context });
  });
  await evaluatedModule.evaluate();
  await drain();
  h.send = async (input, { between = true, keepOpen = false } = {}) => {
    const socket = new MemorySocket();
    socket.on('error', () => {});
    h.server.emit('connection', socket);
    for (const chunk of Array.isArray(input) ? input : [input]) {
      socket.push(Buffer.from(chunk));
      if (between) await drain();
    }
    await drain();
    // Memory transport cleanup only; it never signals an OS process.
    if (!keepOpen) socket.destroy();
    await drain();
    return socket;
  };
  h.signal = async (name) => { proc.emit(name); await drain(); };
  return h;
}
