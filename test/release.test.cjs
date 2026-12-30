'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const script = path.resolve(__dirname, '../scripts/release-version.mjs');
function fixture(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'visa-release-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const env = { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'file' };
  const run = (cmd, ...args) => execFileSync(cmd, args, {
    cwd, encoding: 'utf8', stdio: 'pipe',
    env,
  }).trim();
  const git = (...args) => run('git', ...args);
  const file = name => path.join(cwd, name);
  for (const name of ['package.json', 'trek-plugin.json', 'README.md', 'README.zh-CN.md']) {
    const text = fs.readFileSync(path.resolve(__dirname, '..', name), 'utf8');
    const current = require('../package.json').version;
    fs.writeFileSync(file(name), text.replace(current, '1.2.9'));
  }
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Release test');
  git('config', 'user.email', 'test@example.invalid');
  git('add', '.');
  git('commit', '-qm', 'Initial');
  return { file, git, env, run, version: (...args) => run(process.execPath, script, ...args) };
}

test('version PR changes four lines and preserves historical and host versions', t => {
  const { git, version } = fixture(t);
  git('switch', '-c', 'release/v1.2.10');
  assert.equal(version('prepare', 'v1.2.10'), '1.2.10');
  assert.deepEqual(git('diff', '--numstat').split('\n'), [
    '1\t1\tREADME.md', '1\t1\tREADME.zh-CN.md', '1\t1\tpackage.json', '1\t1\ttrek-plugin.json',
  ]);
  const diff = git('diff', '--unified=0');
  assert.doesNotMatch(diff, /After upgrading|升级到插件/);
  assert.match(diff, /5\.3\.1/);
  git('commit', '-qam', 'Bump');
  assert.equal(version('verify', 'release/v1.2.10'), '1.2.10');
  git('switch', 'main');
  git('merge', '--no-ff', '-m', 'Merge', 'release/v1.2.10');
  assert.equal(version('verify', 'release/v1.2.10'), '1.2.10');
  assert.throws(() => version('verify', 'release/v1.2.11'), /Unexpected release changes/);
  assert.throws(() => version('verify', 'other/v1.2.10'), /Expected a stable version/);
});

test('invalid, duplicate, older or tagged versions fail before writing', t => {
  const { git, version } = fixture(t);
  git('tag', 'v2.0.0');
  for (const value of ['', '   ', '1.02.1', '2.0', '1.3.0-rc.1', 'v1.2.9', '1.1.99', '2.0.0', '2.3.4;echo bad']) {
    assert.throws(() => version('prepare', value));
  }
  assert.equal(git('status', '--porcelain'), '');
});

test('a missing version marker fails without partially updating files', t => {
  const { file, git, version } = fixture(t);
  fs.writeFileSync(file('README.zh-CN.md'), '版本信息缺失');
  assert.throws(() => version('prepare', '1.3.0'), /README.zh-CN.md/);
  assert.equal(git('diff', '--name-only'), 'README.zh-CN.md');
});

test('a mixed merge cannot publish even if all version numbers match', t => {
  const { file, git, version } = fixture(t);
  version('prepare', '1.3.0');
  fs.appendFileSync(file('README.md'), 'Unexpected extra line\n');
  git('commit', '-qam', 'Unexpected docs');
  assert.throws(() => version('verify', 'release/v1.3.0'), /Unexpected release changes/);
  fs.writeFileSync(file('extra.js'), '');
  git('add', 'extra.js');
  git('commit', '--amend', '--no-edit');
  assert.throws(() => version('verify', 'release/v1.3.0'), /only update the four/);
});

test('a mismatched manifest or duplicate README marker stops before any writes', t => {
  const { file, git, version } = fixture(t);
  fs.appendFileSync(file('README.md'), '\nVersion **1.2.9** supports TREK\n');
  assert.throws(() => version('prepare', '1.3.0'), /README.md must declare/);
  assert.equal(git('diff', '--name-only'), 'README.md');
  git('restore', 'README.md');
  fs.writeFileSync(file('trek-plugin.json'), '{\n  "version": "1.2.8"\n}\n');
  assert.throws(() => version('prepare', '1.3.0'), /trek-plugin.json must declare/);
  assert.equal(git('diff', '--name-only'), 'trek-plugin.json');
});

// Run the actual release script against a bare Git remote and a local stand-in for gh.
function prFixture(t) {
  const { file, git, env, run, version } = fixture(t);
  fs.mkdirSync(file('scripts'));
  fs.copyFileSync(script, file('scripts/release-version.mjs'));
  git('init', '--bare', '-q', 'remote.git');
  git('remote', 'add', 'origin', file('remote.git'));
  git('push', 'origin', 'main');
  const url = 'https://example.invalid/visa/pull/1';
  fs.writeFileSync(file('gh'), `#!/usr/bin/env bash
set -eu
case "$1 $2" in
  "api --paginate") if [[ -f open ]]; then cat open; fi ;;
  "pr create")
    [[ "$*" == *"--base main --head release/v1.3.0 "* ]]
    [[ ! -f fail-create && ! -f open ]] || exit 2
    printf 'release/v1.3.0\\t%s\\n' '${url}' > open
    echo '${url}' ;;
  *) exit 3 ;;
esac
`, { mode: 0o755 });
  Object.assign(env, {
    PATH: file('') + path.delimiter + env.PATH, VERSION: '1.3.0',
    GH_TOKEN: 'offline', HAS_SIGNING_KEY: 'true', GITHUB_REPOSITORY: 'example/visa',
    GITHUB_STEP_SUMMARY: file('summary'),
  });
  const pr = () => run('bash', path.resolve(__dirname, '../scripts/release-pr.sh'));
  const branch = 'refs/heads/release/v1.3.0';
  return { file, git, env, pr, url, branch, prepare: () => version('prepare', env.VERSION) };
}

test('no remote writes with missing credentials, another release PR or a new remote tag', t => {
  const { env, file, git, pr, branch, prepare } = prFixture(t);
  prepare();
  env.GH_TOKEN = '';
  assert.throws(pr, /TREK_RELEASE_TOKEN/);
  env.GH_TOKEN = 'offline';
  env.HAS_SIGNING_KEY = 'false';
  assert.throws(pr, /TREK_SIGNING_KEY/);
  env.HAS_SIGNING_KEY = 'true';
  fs.writeFileSync(file('open'), 'release/v1.4.0\thttps://example.invalid/visa/pull/2\n');
  assert.throws(pr, /already open/);
  fs.unlinkSync(file('open'));
  git('push', 'origin', 'HEAD:refs/tags/v1.3.0');
  assert.throws(pr, /v1.3.0 already exists/);
  assert.equal(git('ls-remote', 'origin', branch), '');
  assert.equal(git('rev-parse', 'HEAD'), git('rev-parse', 'main'));
});

test('recover after pushing a branch and reuse its open PR without pushing again', t => {
  const { file, git, prepare, pr, url, branch } = prFixture(t);
  git('switch', '--detach', 'main');
  prepare();
  fs.writeFileSync(file('fail-create'), '');
  assert.throws(pr, /Command failed/);
  const pushed = git('ls-remote', 'origin', branch);
  assert.equal(pushed, git('rev-parse', 'HEAD') + '\t' + branch);
  fs.unlinkSync(file('fail-create'));
  for (let run = 0; run < 2; run++) {
    git('switch', '--detach', 'main');
    prepare();
    assert.ok(pr().includes(url));
    assert.equal(git('ls-remote', 'origin', branch), pushed);
  }
  assert.equal(git('config', 'user.name'), 'Release test');
  assert.equal(fs.readFileSync(file('summary'), 'utf8'), ('Version PR: ' + url + '\n').repeat(2));
});

test('a conflicting release branch is never replaced', t => {
  const { git, branch, prepare, pr } = prFixture(t);
  git('push', 'origin', 'HEAD:' + branch);
  const existing = git('ls-remote', 'origin', branch);
  prepare();
  assert.throws(pr, /already exists with different files/);
  assert.equal(git('ls-remote', 'origin', branch), existing);
});

test('a changed remote main stops a stale dispatch', t => {
  const { git, branch, prepare, pr } = prFixture(t);
  git('switch', '--detach', 'main');
  git('commit', '--allow-empty', '-qm', 'Advance main');
  git('push', 'origin', 'HEAD:main');
  git('switch', '--detach', 'main');
  prepare();
  assert.throws(pr, /latest main/);
  assert.equal(git('ls-remote', 'origin', branch), '');
});
