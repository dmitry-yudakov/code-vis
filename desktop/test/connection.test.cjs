const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const appPackage = require('../package.json');
const { externalAddress, isConnectionPage, isServerPage, readServer, saveServer, serverOrigin } = require('../connection.cjs');

test('Electron uses the Debian launcher name as its Linux desktop identity', () => {
  assert.equal(appPackage.desktopName, `${appPackage.name}.desktop`);
});

test('accepts HTTPS server origins and HTTP loopback origins', () => {
  assert.equal(serverOrigin(' https://codeai.example:3023/ '), 'https://codeai.example:3023');
  assert.equal(serverOrigin('http://localhost:3023'), 'http://localhost:3023');
  assert.equal(serverOrigin('http://127.0.0.1:3023'), 'http://127.0.0.1:3023');
  assert.equal(serverOrigin('http://[::1]:3023'), 'http://[::1]:3023');
});

test('rejects remote HTTP, credentials, paths, queries and fragments', () => {
  for (const address of [
    undefined, '', 'codeai.example', 'http://192.168.1.2:3023', 'http://localhost.example',
    'https://user:password@codeai.example', 'https://codeai.example/arena', 'https://codeai.example/?',
    'https://codeai.example/#', 'file:///etc/passwd', 'javascript:alert(1)',
  ]) {
    assert.equal(serverOrigin(address), null, String(address));
  }
});

test('matches the exact server origin and reserves the local connection form', () => {
  const origin = 'https://codeai.example:3023';
  assert.equal(isServerPage(`${origin}/arena?session=1`, origin), true);
  assert.equal(isServerPage('https://codeai.example/arena', origin), false);
  assert.equal(isServerPage(`blob:${origin}/token`, origin), false);
  assert.equal(isConnectionPage('codeai-desktop://connect/?server=localhost'), true);
  assert.equal(isConnectionPage('https://connect/?server=localhost'), false);
});

test('only allows web and mail links to open in other apps', () => {
  assert.equal(externalAddress('https://example.com/docs'), 'https://example.com/docs');
  assert.equal(externalAddress('mailto:team@example.com'), 'mailto:team@example.com');
  assert.equal(externalAddress('ms-settings:privacy'), null);
  assert.equal(externalAddress('file:///etc/passwd'), null);
});

test('a missing, saved, replaced, or corrupt server setting leaves the rest of the profile in place', (t) => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'codeai-desktop-settings-'));
  t.after(() => fs.rmSync(profile, { force: true, recursive: true }));
  const settings = path.join(profile, 'server.json');
  const draft = path.join(profile, 'draft');
  fs.writeFileSync(draft, 'Keep this draft');
  assert.equal(readServer(settings), null);
  saveServer(settings, 'http://localhost:3023');
  assert.equal(readServer(settings), 'http://localhost:3023');
  saveServer(settings, 'https://codeai.example:3023');
  assert.equal(readServer(settings), 'https://codeai.example:3023');
  fs.writeFileSync(settings, '{"origin":"http://192.168.0.2"}');
  assert.throws(() => readServer(settings), /invalid saved server address/i);
  assert.equal(fs.readFileSync(draft, 'utf8'), 'Keep this draft');
});
