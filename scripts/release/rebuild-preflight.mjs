#!/usr/bin/env node
/** Source packaging and target-metadata validation only; never deploys or reads credentials. */
import { createHash } from 'node:crypto';
import { closeSync, existsSync, lstatSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const REPOSITORY = 'ZeroSum-Solutions/terroir-app';
export const PROTECTED_REFS = new Set(['qcfmwphlaekfkqwkfyth', '08a268c0-993f-4ae9-b787-75021342b7b8', '15194296-9cfb-4bc4-a1f6-d333fadb8a3a', '134e2444-4c0a-4f5f-9636-6571e0b27fe3', 'cc3e7aff-417e-4d8d-9d25-690617aba8ab', 'a396a2a1-73e6-4be3-8d9e-525b6961c93c']);
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

export function sourcePathAllowed(path, mode = '100644', allowFixture = false) {
  if (!['100644', '100755'].includes(mode) || !path || path.startsWith('/') || path.includes('\\') || path.includes('\uFFFD')) return false;
  const parts = path.split('/');
  if (parts.some(p => !p || p === '.' || p === '..' || ['.git', '.tmp', '.next', '.temp', '.vercel', 'node_modules', '.gstack', 'coverage', 'playwright-report', 'test-results'].includes(p))) return false;
  if (parts.includes('test-invoices') && (!allowFixture || parts[0] !== 'test-invoices' || parts.slice(1).includes('test-invoices'))) return false;
  const name = parts.at(-1).toLowerCase();
  if ((name === '.env' || name.startsWith('.env.')) && !name.endsWith('.example')) return false;
  if (['credentials.json', 'auth.json', 'status.json', '.npmrc', '.envrc', '.netrc', '.pgpass', '.git-credentials', '.pypirc'].includes(name) || /^id_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?$/.test(name) || /\.tfstate\.backup$/.test(name) || /^service[-_]account.*\.json$/.test(name) || /\.(?:pem|key|ppk|age|dump|bak|sqlite|sqlite3|p12|pfx|jks|keystore|tfstate)$/.test(name)) return false;
  return true;
}

export function validateTarget(value, sourceCommit) {
  const keys = ['version', 'sourceRepository', 'sourceCommit', 'supabaseProjectRef', 'railwayProjectId', 'railwayServiceId', 'railwayEnvironmentId', 'appOrigin', 'monthlyCapUsd', 'syntheticOnly'];
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== keys.length || keys.some(k => !Object.hasOwn(value, k))) throw new Error('Invalid target manifest shape');
  if (value.version !== 1 || value.sourceRepository !== REPOSITORY || !/^[a-f0-9]{40}$/.test(sourceCommit) || value.sourceCommit !== sourceCommit || value.syntheticOnly !== true || value.monthlyCapUsd !== 25) throw new Error('Target source, synthetic boundary or approved cap mismatch');
  if (typeof value.supabaseProjectRef !== 'string' || !/^[a-z]{20}$/.test(value.supabaseProjectRef) || PROTECTED_REFS.has(value.supabaseProjectRef)) throw new Error('Target database is invalid or protected');
  const ids = [value.railwayProjectId, value.railwayServiceId, value.railwayEnvironmentId];
  if (ids.some(id => typeof id !== 'string' || !UUID.test(id) || PROTECTED_REFS.has(id)) || new Set(ids).size !== 3) throw new Error('Target hosting identities are invalid or protected');
  let origin;
  if (typeof value.appOrigin !== 'string') throw new Error('Invalid target origin');
  try { origin = new URL(value.appOrigin); } catch { throw new Error('Invalid target origin'); }
  if (origin.protocol !== 'https:' || origin.username || origin.password || origin.port || origin.search || origin.hash || !['', '/'].includes(origin.pathname) || origin.hostname.endsWith('.') || origin.hostname === 'supabase.co' || origin.hostname.endsWith('.supabase.co') || origin.hostname === 'localhost' || origin.hostname.endsWith('.localhost') || /^\d+(?:\.\d+){3}$/.test(origin.hostname) || origin.hostname.includes(':') || origin.hostname === 'terroir-web-staging.up.railway.app') throw new Error('Target origin is not an isolated HTTPS application');
  return { ...value, appOrigin: origin.origin };
}

function git(args, root, input) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8', input, timeout: 30_000, maxBuffer: 4_000_000 });
  if (result.error || result.status !== 0) throw new Error('Bounded Git preflight command failed');
  return result.stdout;
}

export function inspectSource(root = ROOT) {
  const remote = git(['remote', 'get-url', 'origin'], root).trim();
  if (!['git@github.com:ZeroSum-Solutions/terroir-app.git', 'https://github.com/ZeroSum-Solutions/terroir-app.git', 'https://github.com/ZeroSum-Solutions/terroir-app'].includes(remote)) throw new Error('Refusing a different source repository');
  if (git(['status', '--porcelain', '--untracked-files=all'], root).trim()) throw new Error('Commit reviewed source before packaging');
  const commit = git(['rev-parse', 'HEAD'], root).trim();
  const rows = git(['ls-tree', '-r', '-z', commit], root).split('\0').filter(Boolean);
  let excludedFixtureFiles = 0;
  const inventory = rows.flatMap(row => {
    const match = /^(\d+) blob ([a-f0-9]{40})\t([\s\S]+)$/.exec(row);
    if (match && match[3].startsWith('test-invoices/')) {
      if (!sourcePathAllowed(match[3], match[1], true)) throw new Error('Source fixture contains an excluded runtime, credential or linked artifact');
      excludedFixtureFiles++; return [];
    }
    if (!match || !sourcePathAllowed(match[3], match[1])) throw new Error('Source tree contains an excluded runtime, credential or linked artifact');
    return [{ path: match[3], gitBlob: match[2], mode: match[1] }];
  });
  const attrs = git(['check-attr', '--cached', '-z', '--stdin', 'export-ignore', 'export-subst', 'ident', 'filter', 'working-tree-encoding', 'eol', 'text'], root, inventory.map(row => row.path).join('\0') + '\0').split('\0');
  for (let i = 0; i + 2 < attrs.length; i += 3) if (!['unspecified', 'unset'].includes(attrs[i + 2]) && !(attrs[i + 1] === 'eol' && attrs[i + 2] === 'lf')) throw new Error('Archive attributes would omit or transform reviewed source');
  return { version: 1, sourceRepository: REPOSITORY, sourceCommit: commit, fileCount: inventory.length, excludedFixtureFiles, inventorySha256: createHash('sha256').update(JSON.stringify(inventory)).digest('hex'), claim: 'Committed source excluding test-invoices fixtures; not hosted verification or database backup' };
}

export function archive(commit, destination, { root = ROOT, backupRoot = resolve(homedir(), 'Backups/terroir-release') } = {}) {
  if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error('Archive requires an exact source commit');
  if (!isAbsolute(destination) || !existsSync(backupRoot)) throw new Error('Archive requires an existing Terroir backup directory');
  const parent = realpathSync(dirname(destination));
  const rel = relative(realpathSync(backupRoot), parent);
  if (rel.startsWith(`..${sep}`) || rel === '..' || isAbsolute(rel) || lstatSync(dirname(destination)).isSymbolicLink()) throw new Error('Archive path leaves the backup directory');
  let fd;
  try {
    fd = openSync(destination, 'wx', 0o600);
    const result = spawnSync('git', ['-c', 'core.autocrlf=false', '-c', 'core.eol=lf', '-c', 'tar.umask=0022', 'archive', '--format=tar', commit, '--', '.', ':(exclude)test-invoices'], { cwd: root, timeout: 60_000, stdio: ['ignore', fd, 'pipe'], maxBuffer: 64_000 });
    if (result.error || result.status !== 0) throw new Error('Archive failed; preserve partial file and use a new destination');
  } finally { if (fd !== undefined) closeSync(fd); }
  return { path: destination, sha256: createHash('sha256').update(readFileSync(destination)).digest('hex'), bytes: lstatSync(destination).size };
}

export function main(args, options = {}) {
  if (args.length > 4 || args.length % 2 || args.some((v, i) => i % 2 === 0 && !['--target', '--archive'].includes(v)) || new Set(args.filter((_, i) => i % 2 === 0)).size !== args.length / 2) throw new Error('Use [--target manifest.json] [--archive absolute-backup.tar]');
  const report = inspectSource(options.root);
  for (let i = 0; i < args.length; i += 2) {
    if (args[i] === '--target') {
      let value;
      try { value = JSON.parse(readFileSync(args[i + 1], 'utf8')); } catch { throw new Error('Target manifest is unreadable or invalid JSON'); }
      report.target = validateTarget(value, report.sourceCommit);
    }
  }
  report.targetValidation = report.target ? 'Metadata shape/source checked; live provider identity, cost enforcement and rehearsal remain required' : 'UNBOUND; no deployment permitted';
  for (let i = 0; i < args.length; i += 2) if (args[i] === '--archive') report.archive = archive(report.sourceCommit, args[i + 1], options);
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { console.log(JSON.stringify(main(process.argv.slice(2)), null, 2)); }
  catch (error) { console.error(error instanceof Error ? error.message : 'Release preflight failed'); process.exitCode = 1; }
}
