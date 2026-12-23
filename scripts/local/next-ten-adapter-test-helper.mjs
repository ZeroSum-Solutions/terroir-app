// Test-only VM loader: actual adapter/NextRequest/NextURL/header modules;
// instrumentation, tracing and async stores are inert stubs, listed in audit.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createContext, runInContext } from 'node:vm';
import { PROFILE } from './next-ten-bootstrap-app.mjs';
const require = createRequire(import.meta.url);
const ts = require('typescript');
const TREE = fileURLToPath(new URL('../../', import.meta.url));
// Keep captures within the Source root in installed and draft-tree layouts.
const OUT = path.join(TREE, '.tmp', 'next-ten-bootstrap-source-tests');
const NEXT = path.dirname(require.resolve('next/package.json'));
const KEY = 'process.env.__NEXT_NO_MIDDLEWARE_URL_NORMALIZE';
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const inertStore = { run: (_store, fn, ...args) => fn(...args) };

export function fixture(which = 'successor') {
  assert.ok(['successor', 'predecessor'].includes(which));
  const audit = { kind: 'actual-adapter-module-unit-not-compiled-proxy-or-runtime', which,
    inputs: {}, executions: [], stubs: [], definition: null, observation: [] };
  audit.premises = { page: '/src/proxy', BUILD_MANIFEST: 'undefined', IncrementalCache: 'not supplied',
    globals: 'native Node Request/Response/Headers/URL; actual Next wrappers',
    application_stub: '@/lib/auth/redirects.getAppOrigin fixed local value; never called by GET /login',
    config_loader_and_schema: 'Source declarations inspected; full configuration loader/schema not executed',
    substitution: 'exact getDefineEnv expression inlined in VM modules; no real bundler or compiled proxy proof' };
  const compilerPath = require.resolve('typescript');
  audit.compiler = { path: compilerPath, sha256: sha(readFileSync(compilerPath)) };
  const capture = (file) => {
    const raw = readFileSync(file);
    const digest = sha(raw);
    const blob = path.join(OUT, 'inputs', digest + '.txt');
    mkdirSync(path.dirname(blob), { recursive: true });
    writeFileSync(blob, raw);
    audit.inputs[file] = { sha256: digest, bytes: raw.length, captured: path.relative(OUT, blob) };
    return raw.toString('utf8');
  };
  const stubs = new Map(Object.entries({
    'dist/server/web/globals.js': { ensureInstrumentationRegistered: async () => {} },
    'dist/server/async-storage/request-store.js': { createRequestStoreForAPI: () => ({}) },
    'dist/server/async-storage/work-store.js': { createWorkStore: (value) => value },
    'dist/server/app-render/work-unit-async-storage.external.js': { workUnitAsyncStorage: inertStore },
    'dist/server/app-render/work-async-storage.external.js': { workAsyncStorage: inertStore },
    'dist/server/lib/trace/tracer.js': { getTracer: () => ({
      withPropagatedContext: (_headers, fn) => fn(), trace: (_name, _opts, fn) => fn(),
      isOpenTelemetryEnabled: () => false, hasActiveSpanContext: () => false, getTraceContextHeaders: () => ({}),
    }) },
    'dist/server/web/web-on-close.js': { CloseController: class { onClose() {} dispatchClose() {} } },
    'dist/server/web/get-edge-preview-props.js': { getEdgePreviewProps: () => ({}) },
    'dist/server/after/builtin-request-context.js': { getBuiltinRequestContext: () => undefined },
    'dist/server/lib/implicit-tags.js': { getImplicitTags: async () => [] },
    'dist/lib/static-env.js': { getNextPublicEnvironmentVariables: () => ({}), getNextConfigEnv: () => ({}) },
  }).map(([rel, value]) => [path.join(NEXT, rel), value]));
  // No ambient env, fetch, filesystem API, network API or configuration loader
  // is available inside these actual-module VMs.
  const context = createContext({ Request, Response, Headers, URL, URLSearchParams, Buffer,
    TextEncoder, TextDecoder, ReadableStream, TransformStream, AbortController, AbortSignal,
    console: { warn() {}, error() {} }, process: { env: { NODE_ENV: 'production', NEXT_RUNTIME: 'nodejs' },
      cwd: () => PROFILE.root, version: process.version, nextTick: queueMicrotask },
    setTimeout: (fn, ms) => { assert.equal(ms, 0); queueMicrotask(fn); },
    fetch: () => { throw new Error('fetch forbidden'); } });
  const cache = new Map();
  const redirects = { getAppOrigin: () => 'http://127.0.0.1:3130' };
  let definition;
  function evaluate(file, source) {
    const evaluatedModule = { exports: {} }; cache.set(file, evaluatedModule);
    const code = (file.endsWith('.ts') || file.endsWith('.ts.txt')) ? ts.transpileModule(source, { fileName: file,
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText : source;
    // Apply the exact expression emitted by the installed getDefineEnv(), not
    // a caller boolean or ambient env. This stands in for bundler substitution.
    const transformed = definition === undefined ? code : code.split(KEY).join(`(${definition})`);
    const executed = path.join(OUT, 'inputs', 'executed-' + sha(transformed) + '.txt');
    writeFileSync(executed, transformed);
    audit.executions.push({ file, executed_sha256: sha(transformed), captured_execution: path.relative(OUT, executed),
      substitutions: definition === undefined ? 0 : code.split(KEY).length - 1 });
    const fn = runInContext(`(function(exports,require,module,__filename,__dirname){${transformed}\n})`, context, { filename: file, timeout: 2000 });
    fn(evaluatedModule.exports, (id) => {
      if (['path', 'node:path'].includes(id)) return path;
      // The not-found document's one application dependency: a constant colour table.
      if (id === '@/lib/theme/theme-colors') return load(path.join(TREE, 'src/lib/theme/theme-colors.ts'));
      // The security header modules are pure constants and string builders.
      if (['./src/lib/security/response-headers', './inline-scripts'].includes(id)) {
        return load(path.join(TREE, 'src/lib/security', path.basename(id) + '.ts'));
      }
      if (id === 'node:crypto' && file.startsWith(path.join(TREE, 'src/lib/security') + path.sep)) return { createHash, randomBytes };
      if (id === '@/lib/auth/redirects' && file === path.join(TREE, 'src/lib/security/content-policy.ts')) return redirects;
      if (id === 'os') return { cpus: () => [{}], availableParallelism: () => 1 };
      const resolved = createRequire(file).resolve(id);
      assert.ok(resolved.startsWith(NEXT + path.sep), `unexpected dependency ${id}: ${resolved}`);
      return load(resolved);
    }, evaluatedModule, file, path.dirname(file));
    return evaluatedModule.exports;
  }
  function load(file) {
    if (stubs.has(file)) {
      capture(file); if (!audit.stubs.includes(file)) audit.stubs.push(file);
      return stubs.get(file);
    }
    if (cache.has(file)) return cache.get(file).exports;
    return evaluate(file, capture(file));
  }
  const configPath = which === 'successor' ? path.join(TREE, 'next.config.ts')
    : fileURLToPath(new URL('./next-ten-bootstrap-fixtures/next.config.before-login.ts.txt', import.meta.url));
  // changed: the installed Next must match the version the root package.json declares.
  assert.equal(JSON.parse(capture(path.join(NEXT, 'package.json'))).version,
    JSON.parse(capture(path.join(TREE, 'package.json'))).dependencies.next);
  const configText = capture(configPath);
  if (which === 'predecessor') {
    assert.equal(audit.inputs[configPath].sha256,
      '7215bdccb1b1d8f776755a63aa0b15a77cf4b3fa9f7890516e8ed74dc2e30b3f', 'changed predecessor config fixture');
    assert.equal(audit.inputs[configPath].bytes, 2311);
  }
  const rawConfig = evaluate(configPath, configText).default;
  const schemaFile = path.join(NEXT, 'dist/server/config-schema.js');
  const schema = capture(schemaFile);
  // Check the actual property's schema declaration without loading the CLI and
  // config loader dependencies of config-schema.js.
  assert.match(schema, /skipProxyUrlNormalize:\s*_zod\.z\.boolean\(\)\.optional\(\)/);
  const configSource = capture(path.join(NEXT, 'dist/server/config.js'));
  assert.match(configSource, /result\.skipMiddlewareUrlNormalize = userConfig\.skipProxyUrlNormalize/);
  assert.match(configSource, /userConfig\.skipProxyUrlNormalize !== undefined && userConfig\.skipMiddlewareUrlNormalize !== undefined/);
  const defaults = load(path.join(NEXT, 'dist/server/config-shared.js')).defaultConfig;
  const config = { ...defaults, ...rawConfig, experimental: { ...defaults.experimental, ...rawConfig.experimental },
    images: { ...defaults.images, ...rawConfig.images } };
  const { getDefineEnv } = load(path.join(NEXT, 'dist/build/define-env.js'));
  const definitions = getDefineEnv({ config, projectPath: PROFILE.root, distDir: '.next', dev: false,
    isNodeServer: true, isEdgeServer: false, isClient: false, isTurbopack: false,
    hasRewrites: false, rewrites: { beforeFiles: [], afterFiles: [], fallback: [] } });
  definition = definitions[KEY] ?? 'undefined';
  audit.definition = { config_source: configPath, raw_value: rawConfig.skipProxyUrlNormalize ?? null,
    key: KEY, actual_getDefineEnv_expression: definition, ambient_normalizer_value: null };
  // Dependencies that can also read this define must be evaluated consistently.
  cache.clear();
  const { adapter } = load(path.join(NEXT, 'dist/server/web/adapter.js'));
  const { NextRequest } = load(path.join(NEXT, 'dist/server/web/spec-extension/request.js'));
  const { NextResponse } = load(path.join(NEXT, 'dist/server/web/spec-extension/response.js'));
  const route = evaluate(path.join(TREE, 'src/lib/pilot/route-policy.ts'), capture(path.join(TREE, 'src/lib/pilot/route-policy.ts')));
  const notFoundDocument = load(path.join(TREE, 'src/lib/pilot/not-found-document.ts'));
  const proxyPath = path.join(TREE, 'src/proxy.ts');
  const proxySource = ts.transpileModule(capture(proxyPath), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const executedProxy = path.join(OUT, 'inputs', 'executed-' + sha(proxySource) + '.txt');
  writeFileSync(executedProxy, proxySource);
  audit.executions.push({ file: proxyPath, executed_sha256: sha(proxySource),
    captured_execution: path.relative(OUT, executedProxy), substitutions: 0 });
  const proxyExports = {};
  runInContext(`(function(exports,require){${proxySource}\n})`, context, { filename: proxyPath })(proxyExports, (id) => {
    if (id === 'next/server') return { NextRequest, NextResponse };
    if (id === '@/lib/pilot/route-policy') return route;
    if (id === '@/lib/pilot/not-found-document') return notFoundDocument;
    if (id === '@/lib/auth/redirects') return redirects;
    if (id === '@/lib/security/content-policy') return load(path.join(TREE, 'src/lib/security/content-policy.ts'));
    if (id === '@/lib/security/response-headers') return load(path.join(TREE, 'src/lib/security/response-headers.ts'));
    throw new Error('unexpected application dependency ' + id);
  });
  return { audit, async request(headers = {}, method = 'GET', pathname = '/login') {
    const input = new NextRequest('http://127.0.0.1:3130' + pathname, { method, headers });
    let seen;
    const result = await adapter({ page: '/src/proxy', request: { url: input.url, method: input.method,
      headers: Object.fromEntries(input.headers), nextConfig: config, signal: input.signal },
      handler(request) { seen = Object.fromEntries(request.headers); return proxyExports.proxy(request); } });
    await result.waitUntil;
    audit.observation.push({ sent: headers, method, pathname, seen, status: result.response.status,
      next: result.response.headers.get('x-middleware-next') });
    return { ...result, seen };
  }, save(label) {
    mkdirSync(path.join(OUT, 'evidence'), { recursive: true });
    writeFileSync(path.join(OUT, 'evidence', 'adapter-' + label + '.json'), JSON.stringify(audit, null, 2) + '\n');
  } };
}
