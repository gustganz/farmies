// Runs hook/install-extension.sh (sh) against a fake editor server in a temporary HOME.
const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SCRIPT = path.join(__dirname, '..', 'hook', 'install-extension.sh');
const ID = 'gustganz.farmies-terminal';

// Like the real server: refuses to reinstall while it still lists a copy of the extension.
const FAKE_SERVER = `#!/bin/sh
ext="$HOME/.cursor-server/extensions"
if grep -q farmies "$ext/extensions.json" "$ext/.obsolete" 2>/dev/null; then
  echo "Error: Please restart Cursor before reinstalling Farmies Terminal." >&2
  exit 1
fi
mkdir -p "$ext/${ID}-0.3.1"
echo '[{"identifier":{"id":"${ID}"},"version":"0.3.1"}]' > "$ext/extensions.json"
`;

function setup(extensions, obsolete) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'farmies-ext-'));
  const bin = path.join(home, '.cursor-server', 'bin', 'abc', 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'cursor-server'), FAKE_SERVER, { mode: 0o755 });
  const ext = path.join(home, '.cursor-server', 'extensions');
  fs.mkdirSync(ext, { recursive: true });
  fs.writeFileSync(path.join(ext, 'extensions.json'), JSON.stringify(extensions));
  if (obsolete) fs.writeFileSync(path.join(ext, '.obsolete'), JSON.stringify(obsolete));
  const run = () => spawnSync('sh', [SCRIPT, '.cursor-server'], { env: { PATH: process.env.PATH, HOME: home }, encoding: 'utf8' });
  return { ext, run };
}

test('install-extension: a stale copy the server cannot replace is cleaned up and installed again', () => {
  const other = { identifier: { id: 'someone.other' }, version: '1.0.0' };
  const { ext, run } = setup([other, { identifier: { id: ID }, version: '0.3.1' }], { [`${ID}-0.3.0`]: true, 'someone.old-1.0.0': true });
  fs.mkdirSync(path.join(ext, `${ID}-0.3.0`));
  const result = run();
  assert.strictEqual(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /cleaning up/);
  assert.ok(fs.existsSync(path.join(ext, `${ID}-0.3.1`)));
  assert.ok(!fs.existsSync(path.join(ext, `${ID}-0.3.0`)));
});

test('install-extension: the cleanup keeps other extensions in the lists', () => {
  const other = { identifier: { id: 'someone.other' }, version: '1.0.0' };
  const { ext, run } = setup([other, { identifier: { id: ID }, version: '0.3.1' }], { [`${ID}-0.3.0`]: true, 'someone.old-1.0.0': true });
  // a server that installs nothing, so the cleaned lists stay as they are
  fs.writeFileSync(path.join(ext, '..', 'bin', 'abc', 'bin', 'cursor-server'), '#!/bin/sh\nexit 1\n');
  const result = run();
  assert.strictEqual(result.status, 1);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(ext, 'extensions.json'), 'utf8')), [other]);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(ext, '.obsolete'), 'utf8')), { 'someone.old-1.0.0': true });
  assert.match(result.stdout, /--- .*extensions/);
});

test('install-extension: no cleanup when the first install works', () => {
  const { ext, run } = setup([]);
  const result = run();
  assert.strictEqual(result.status, 0);
  assert.doesNotMatch(result.stdout, /cleaning up/);
  assert.ok(fs.existsSync(path.join(ext, `${ID}-0.3.1`)));
});
