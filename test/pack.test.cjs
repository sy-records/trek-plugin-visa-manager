'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function fixture(t) {
  const root = path.resolve(__dirname, '..');
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'visa-package-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const file = name => path.join(cwd, name);
  for (const entry of ['trek-plugin.json', 'package.json', 'LICENSE', 'README.md', 'server', 'client', 'docs/screenshot.png']) {
    fs.cpSync(path.join(root, entry), file(entry), { recursive: true });
  }
  // The tests run before the UI build and should never pick up a stale local bundle.
  fs.writeFileSync(file('client/ui.js'), 'window.testBundle = true;');
  const env = { ...process.env, NO_UPDATE_NOTIFIER: '1', HOME: cwd,
    PATH: path.join(root, 'node_modules/.bin') + path.delimiter + process.env.PATH };
  const run = (command, ...args) => execFileSync(command, args, { cwd, env, stdio: 'pipe' });
  const pack = (...args) => run(process.execPath, path.join(root, 'scripts/pack.mjs'), ...args);
  return { file, run, pack };
}

test('local and release packages have identical bytes and inline WebKit assets', t => {
  const { file, run, pack } = fixture(t);
  const dir = '.trek-dev/release/visa-manager';
  const original = fs.readFileSync(file('client/index.html'), 'utf8');
  pack('--stage', dir);
  const staged = fs.readFileSync(file(dir + '/client/index.html'), 'utf8');
  assert.match(staged, /<!-- trek:ui -->/);
  assert.match(staged, /window\.testBundle = true/);
  assert.match(staged, /<style>/);
  assert.doesNotMatch(staged, /<script src=|<link rel="stylesheet"/);
  assert.equal(fs.readFileSync(file('client/index.html'), 'utf8'), original);
  assert.ok(fs.existsSync(file(dir + '/docs/screenshot.png')));
  assert.equal(fs.existsSync(file('visa-manager.zip')), false);
  pack();
  run('trek-plugin', 'pack', dir, '--out', dir + '/plugin.zip');
  assert.deepEqual(fs.readFileSync(file('visa-manager.zip')), fs.readFileSync(file(dir + '/plugin.zip')));
});

test('bad stage arguments and existing destinations never overwrite files', t => {
  const { file, pack } = fixture(t);
  assert.throws(() => pack('--stage'), /Usage/);
  assert.throws(() => pack('--stage', ''), /Usage/);
  assert.throws(() => pack('--unknown'), /Usage/);
  assert.equal(fs.existsSync(file('visa-manager.zip')), false);
  fs.mkdirSync(file('existing'));
  fs.writeFileSync(file('existing/keep'), 'original');
  assert.throws(() => pack('--stage', 'existing'), /EEXIST/);
  assert.equal(fs.readFileSync(file('existing/keep'), 'utf8'), 'original');
});

test('an incomplete build stops without leaving a partial release directory', t => {
  const { file, pack } = fixture(t);
  fs.unlinkSync(file('docs/screenshot.png'));
  assert.throws(() => pack('--stage', 'stage'), /screenshot.png/);
  assert.equal(fs.existsSync(file('stage')), false);
  fs.appendFileSync(file('client/index.html'), '<script defer src="./missing.js"></script>');
  assert.throws(() => pack('--stage', 'stage'), /Unresolved script/);
  fs.writeFileSync(file('client/ui.js'), 'const tag = "</script>";');
  assert.throws(() => pack('--stage', 'stage'), /Cannot inline ui.js/);
  assert.equal(fs.existsSync(file('stage')), false);
});
