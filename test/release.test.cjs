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
  const run = (cmd, ...args) => execFileSync(cmd, args, {
    cwd, encoding: 'utf8', stdio: 'pipe',
    env: { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' },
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
  return { file, git, version: (...args) => run(process.execPath, script, ...args) };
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
  for (const value of ['', '1.02.1', '2.0', '1.3.0-rc.1', 'v1.2.9', '1.1.99', '2.0.0', '2.3.4;echo bad']) {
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
