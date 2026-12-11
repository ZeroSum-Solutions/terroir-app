import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, chmodSync, rmSync, writeFileSync, readFileSync, statSync, symlinkSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { sourcePathAllowed, validateTarget, PROTECTED_REFS, inspectSource, archive, main } from './rebuild-preflight.mjs';

const head = 'a'.repeat(40);
const valid = () => ({ version: 1, sourceRepository: 'ZeroSum-Solutions/terroir-app', sourceCommit: head, supabaseProjectRef: 'b'.repeat(20), railwayProjectId: '11111111-1111-4111-8111-111111111111', railwayServiceId: '22222222-2222-4222-8222-222222222222', railwayEnvironmentId: '33333333-3333-4333-8333-333333333333', appOrigin: 'https://new-v2-example.up.railway.app', monthlyCapUsd: 25, syntheticOnly: true });

test('committed source accepts templates but excludes runtime secrets and unsafe paths', () => {
  for (const path of ['src/app/pilot/page.tsx', '.env.example', '.env.local.example', 'docs/design/reference-kit/v3-20261011/README.md']) assert.equal(sourcePathAllowed(path), true, path);
  for (const path of ['.tmp/status.json', 'node_modules/pkg/index.js', '.next/server.js', '.git/config', '.env.local', 'nested/.env', 'credentials.json', 'nested/auth.json', 'status.json', 'backup.dump', '../source.js', '/source.js', 'src//index.ts', 'src\\index.ts', '.npmrc', '.envrc', '.netrc', '.pgpass', 'id_rsa', 'id_ed25519', 'service-account-key.json', 'cert.p12', 'cert.pfx', 'store.jks', 'store.keystore', 'infra.tfstate', 'terraform.tfstate.backup', 'id_dsa', 'id_ecdsa', 'id_ed25519_sk', '.git-credentials', '.pypirc', 'ssh.ppk', 'invalid\uFFFD.js']) assert.equal(sourcePathAllowed(path), false, path);
  assert.equal(sourcePathAllowed('linked-src.ts', '120000'), false);
  assert.equal(sourcePathAllowed('submodule', '160000'), false);
});
test('target metadata binds the exact source and cap while making no runtime claim', () => {
  assert.equal(validateTarget(valid(), head).sourceCommit, head);
  for (const patch of [{ sourceRepository: 'ZeroSum-Solutions/terroir-prototype' }, { sourceCommit: 'c'.repeat(40) }, { monthlyCapUsd: 26 }, { syntheticOnly: false }, { unknown: 'value' }, { railwayEnvironmentId: valid().railwayProjectId }]) assert.throws(() => validateTarget({ ...valid(), ...patch }, head));
  for (const field of ['supabaseProjectRef', 'appOrigin', 'sourceCommit']) assert.throws(() => validateTarget({ ...valid(), [field]: [valid()[field]] }, head));
});
test('every protected resource is refused in every resource slot', () => {
  for (const id of PROTECTED_REFS) for (const field of ['supabaseProjectRef', 'railwayProjectId', 'railwayServiceId', 'railwayEnvironmentId']) assert.throws(() => validateTarget({ ...valid(), [field]: id }, head));
});
test('target origin refuses credentials, local paths and other project staging', () => {
  for (const origin of ['http://new-v2.test', 'https://u:p@new-v2.test', 'https://new-v2.test/path', 'https://new-v2.test?token=x', 'https://new-v2.test#x', 'https://localhost', 'https://127.0.0.1', 'https://[::1]', 'https://new.supabase.co', 'https://terroir-web-staging.up.railway.app', 'https://terroir-web-staging.up.railway.app.', 'https://localhost.', 'https://foo.localhost', 'https://new.supabase.co.', 'https://supabase.co', 'https://example.com.']) assert.throws(() => validateTarget({ ...valid(), appOrigin: origin }, head));
});
test('real subprocess inspection checks a committed tree, dirtiness and repository identity', () => {
  const root = mkdtempSync(join(tmpdir(), 'release-guard-fixture-'));
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: root, encoding: 'utf8', timeout: 10_000 });
    assert.equal(result.status, 0, 'fixture Git command failed'); return result.stdout;
  };
  try {
    git('init', '-q');
    git('remote', 'add', 'origin', 'https://github.com/ZeroSum-Solutions/terroir-app.git');
    writeFileSync(join(root, 'source.js'), '// synthetic fixture\n'); git('add', 'source.js');
    const tree = git('write-tree').trim();
    const result = spawnSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit-tree', tree, '-m', 'test: create synthetic fixture'], { cwd: root, encoding: 'utf8', timeout: 10_000 });
    assert.equal(result.status, 0); git('update-ref', 'HEAD', result.stdout.trim());
    const checked = inspectSource(root);
    assert.equal(checked.fileCount, 1); assert.equal(checked.sourceCommit, result.stdout.trim());
    writeFileSync(join(root, 'uncommitted.js'), '// not the reviewed source');
    assert.throws(() => inspectSource(root), /Commit reviewed source/);
    rmSync(join(root, 'uncommitted.js'));
    git('remote', 'set-url', 'origin', 'https://github.com/ZeroSum-Solutions/terroir-prototype.git');
    assert.throws(() => inspectSource(root), /different source/);
    git('remote', 'set-url', 'origin', 'https://github.com/ZeroSum-Solutions/terroir-app.git');
    writeFileSync(join(root, '.env.local'), 'SYNTHETIC_EXAMPLE=fixture\n'); git('add', '.env.local');
    const unsafeTree = git('write-tree').trim();
    const unsafeCommit = spawnSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit-tree', unsafeTree, '-m', 'test: unsafe fixture'], { cwd: root, encoding: 'utf8', timeout: 10_000 });
    assert.equal(unsafeCommit.status, 0); git('update-ref', 'HEAD', unsafeCommit.stdout.trim());
    assert.throws(() => inspectSource(root), /excluded runtime/);
  } finally { rmSync(root, { recursive: true }); }
});

function fixture(run) {
  const root = mkdtempSync(join(tmpdir(), 'release-archive-fixture-'));
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: root, encoding: 'utf8', timeout: 10_000 });
    assert.equal(result.status, 0, 'fixture Git command failed'); return result.stdout;
  };
  const commit = () => {
    git('add', '.'); const tree = git('write-tree').trim();
    const result = spawnSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit-tree', tree, '-m', 'test: synthetic packaging fixture'], { cwd: root, encoding: 'utf8', timeout: 10_000 });
    assert.equal(result.status, 0); git('update-ref', 'HEAD', result.stdout.trim()); return result.stdout.trim();
  };
  try {
    git('init', '-q'); git('remote', 'add', 'origin', 'https://github.com/ZeroSum-Solutions/terroir-app.git');
    writeFileSync(join(root, 'source.js'), '// synthetic source\n');
    mkdirSync(join(root, 'test-invoices')); writeFileSync(join(root, 'test-invoices/invoice.txt'), 'synthetic fixture');
    run({ root, commit, git });
  } finally { rmSync(root, { recursive: true }); }
}

test('source refuses export omission/substitution attributes and unsafe excluded fixture filenames', () => fixture(({ root, commit }) => {
  for (const attribute of ['export-ignore', 'export-subst', 'ident', 'filter=fixture', 'working-tree-encoding=UTF-8', 'eol=crlf', 'text', 'text=auto']) {
    writeFileSync(join(root, '.gitattributes'), 'source.js ' + attribute + '\n'); commit();
    assert.throws(() => inspectSource(root), /Archive attributes/);
  }
  rmSync(join(root, '.gitattributes')); writeFileSync(join(root, 'test-invoices/.env'), 'SYNTHETIC=true'); commit();
  assert.throws(() => inspectSource(root), /Source fixture contains/);
}));

test('real archive includes exact source and rejects relative, escaped, linked and existing destinations', () => fixture(({ root, commit }) => {
  writeFileSync(join(root, 'tool.sh'), '#!/bin/sh\nexit 0\n'); chmodSync(join(root, 'tool.sh'), 0o755);
  const sha = commit(); const backupRoot = join(root, 'backups'); mkdirSync(backupRoot);
  writeFileSync(join(root, '.git/info/exclude'), '/backups/\n/backups-other/\n/linked-backups\n');
  const options = { root, backupRoot }; const dest = join(backupRoot, 'source.tar');
  const report = inspectSource(root); assert.equal(report.fileCount, 2); assert.equal(report.excludedFixtureFiles, 1);
  gitConfig(root, 'core.autocrlf', 'true');
  gitConfig(root, 'core.eol', 'crlf');
  gitConfig(root, 'tar.umask', '0777');
  const packed = archive(sha, dest, options);
  assert.throws(() => archive('HEAD', join(backupRoot, 'invalid.tar'), options), /exact source commit/);
  assert.equal(existsSync(join(backupRoot, 'invalid.tar')), false);
  assert.equal(statSync(dest).mode & 0o777, 0o600); assert.equal(packed.bytes, readFileSync(dest).length);
  const listing = spawnSync('tar', ['-tf', dest], { encoding: 'utf8', timeout: 10_000 });
  assert.equal(listing.status, 0); assert.deepEqual(listing.stdout.trim().split('\n'), ['source.js', 'tool.sh']);
  const modes = spawnSync('tar', ['-tvf', dest], { encoding: 'utf8', timeout: 10_000 });
  assert.equal(modes.status, 0); assert.match(modes.stdout, /^-rw-r--r-- .*source\.js$/m); assert.match(modes.stdout, /^-rwxr-xr-x .*tool\.sh$/m);
  const content = spawnSync('tar', ['-xOf', dest, 'source.js'], { encoding: 'utf8', timeout: 10_000 });
  assert.equal(content.status, 0); assert.equal(content.stdout, readFileSync(join(root, 'source.js'), 'utf8'));
  assert.throws(() => archive(sha, dest, options), /EEXIST/);
  assert.throws(() => archive(sha, 'relative.tar', options), /existing Terroir backup/);
  assert.throws(() => archive(sha, join(root, 'escape.tar'), options), /leaves the backup/);
  const sibling = join(root, 'backups-other'); mkdirSync(sibling);
  assert.throws(() => archive(sha, join(sibling, 'escape.tar'), options), /leaves the backup/);
  const link = join(root, 'linked-backups'); symlinkSync(backupRoot, link);
  assert.throws(() => archive(sha, join(link, 'escape.tar'), options), /leaves the backup/);
  const sentinel = readFileSync(dest);
  assert.throws(() => main(['--archive', join(backupRoot, 'target-failed.tar'), '--target', join(root, 'absent.json')], options), /Target manifest is unreadable/);
  assert.equal(existsSync(join(backupRoot, 'target-failed.tar')), false);
  assert.deepEqual(readFileSync(dest), sentinel);
}));

function gitConfig(root, key, value) {
  const r = spawnSync('git', ['config', key, value], { cwd: root, encoding: 'utf8', timeout: 10_000 });
  assert.equal(r.status, 0);
}
test('local attributes cannot transform an otherwise clean committed archive', () => fixture(({ root, commit }) => {
  writeFileSync(join(root, 'source.js'), '// $Id$ synthetic source\n'); commit();
  writeFileSync(join(root, '.git/info/attributes'), 'source.js ident\n');
  assert.throws(() => inspectSource(root), /Archive attributes/);
  writeFileSync(join(root, '.git/info/attributes'), 'source.js eol=crlf\n');
  assert.throws(() => inspectSource(root), /Archive attributes/);
  writeFileSync(join(root, '.git/info/attributes'), 'source.js eol=lf\n');
  assert.equal(inspectSource(root).fileCount, 1);
}));
