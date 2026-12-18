import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, realpathSync, readFileSync, rmSync, writeFileSync, existsSync, symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {changeRegistration, detectClients, previewRemoval, probeRegistration} from '../src/client-registration.js';

const fixture = fileURLToPath(new URL('./client-registration-server.mjs', import.meta.url));
const cases = [
  ['codex', 'codex', '.codex/config.toml'],
  ['claude-code', 'claude', '.claude.json'],
  ['cursor', 'Cursor.app/Contents/MacOS/Cursor', '.cursor/mcp.json', 'AppData/Local/Programs/cursor/Cursor.exe'],
  ['claude-desktop', 'Claude.app/Contents/MacOS/Claude', 'Library/Application Support/Claude/claude_desktop_config.json',
    'AppData/Local/AnthropicClaude/Claude.exe', 'AppData/Roaming/Claude/claude_desktop_config.json'],
];

function setup(t, platform, client, binary, config, mode = 'ok') {
  const home = mkdtempSync(join(realpathSync(tmpdir()), 'mail setup '));
  t.after(() => rmSync(home, {recursive: true, force: true}));
  const log = join(home, 'calls');
  const file = join(home, config);
  const bin = join(home, binary + (platform === 'win32' ? '.exe' : ''));
  mkdirSync(dirname(bin), {recursive: true});
  writeFileSync(bin, '', {mode: 0o700});
  const options = {
    platform, home, binDirs: [home], appDirs: [home], client, current: client,
    verifiedServer: {command: process.execPath, args: [fixture, log, mode]},
    registrationId: 'c7a58fc3-c74b-4115-82d4-89141d591068', action: 'register', confirmed: true,
  };
  return {options, file, bin, log};
}

for (const platform of ['darwin', 'win32']) {
  for (const [client, binary, config, winBinary, winConfig] of cases) {
    test(`simulated ${platform} ${client} confirmation, stdio discovery and owned removal`, async t => {
      const win = platform === 'win32';
      const {options, file, bin, log} = setup(t, platform, client,
        win && winBinary ? winBinary.slice(0, -4) : binary, win && winConfig ? winConfig : config);
      const clients = detectClients(options);
      assert.deepEqual(clients.filter(c => c.suggested), [{client, file, detected: true, suggested: true}]);
      assert.equal(changeRegistration({...options, confirmed: false}), 'cancelled');
      assert.equal(existsSync(file), false);
      const codex = client === 'codex';
      const before = codex ? '# keep\nmodel = "example"\n[mcp_servers.other]\ncommand = "other"\n'
        : '{"count":9007199254740993,"mcpServers":{"other":{"command":"other"}}}';
      mkdirSync(dirname(file), {recursive: true});
      writeFileSync(file, before);
      assert.equal(changeRegistration(options), 'registered');
      const registered = readFileSync(file, 'utf8');
      if (codex) {
        assert.ok(registered.startsWith(before));
        assert.ok(registered.includes('[mcp_servers.mail-mcp]\ncommand = ' + JSON.stringify(process.execPath)));
      } else {
        const servers = JSON.parse(registered).mcpServers;
        assert.equal(servers.other.command, 'other');
        assert.deepEqual(servers['mail-mcp'].args, options.verifiedServer.args);
        assert.match(registered, /9007199254740993/);
      }
      assert.equal(changeRegistration(options), 'registered');
      assert.equal(readFileSync(file, 'utf8'), registered);
      assert.equal(await probeRegistration(options), 'responded');
      assert.equal(readFileSync(log, 'utf8'), 'mail_status\n');
      assert.deepEqual(previewRemoval(options), {client, file, status: 'owned'});
      const removal = {...options, action: 'remove'};
      assert.equal(changeRegistration({...removal, confirmed: undefined}), 'cancelled');
      for (const request of [options, removal]) {
        assert.equal(changeRegistration({...request, registrationId: '11111111-1111-4111-8111-111111111111'}), 'conflict');
      }
      assert.equal(readFileSync(file, 'utf8'), registered);
      rmSync(bin);
      assert.equal(changeRegistration(options), 'unavailable');
      assert.equal(changeRegistration(removal), 'removed');
      assert.equal(changeRegistration(removal), 'absent');
      assert.equal(previewRemoval(options).status, 'absent');
      const after = readFileSync(file, 'utf8');
      if (codex) assert.equal(after, before);
      else assert.deepEqual(JSON.parse(after), JSON.parse(before));
    });
  }
}

for (const [mode, expected] of [['missing', 'missing'], ['failure', 'failed']]) {
  test('probe handles ' + mode, async t => {
    const {options, log} = setup(t, 'darwin', ...cases[1], mode);
    assert.equal(changeRegistration(options), 'registered');
    assert.equal(await probeRegistration({...options, confirmed: false}), 'cancelled');
    assert.equal(await probeRegistration(options), expected);
    if (mode === 'missing') assert.equal(existsSync(log), false);
    else assert.equal(readFileSync(log, 'utf8'), 'mail_status\n');
  });
}

test('rejects corrupted, ambiguous, linked and manually edited settings', async t => {
  const {options, file, log} = setup(t, 'darwin', ...cases[1]);
  for (const data of ['{', '[]', '{"mcpServers":null}', '{"x":1,"x":2}', '{"mcpServers":{"mail-mcp":{}}}']) {
    writeFileSync(file, data);
    assert.equal(changeRegistration(options), data.includes('mail-mcp') ? 'conflict' : 'invalid');
    assert.equal(readFileSync(file, 'utf8'), data);
  }
  writeFileSync(file, '{}');
  assert.equal(changeRegistration(options), 'registered');
  const config = JSON.parse(readFileSync(file));
  config.mcpServers['mail-mcp'].args.push('foreign');
  writeFileSync(file, JSON.stringify(config));
  assert.equal(await probeRegistration(options), 'conflict');
  assert.equal(existsSync(log), false);
  assert.equal(changeRegistration({...options, action: 'remove'}), 'conflict');
  assert.deepEqual(JSON.parse(readFileSync(file)), config);
  rmSync(file);
  symlinkSync(log, file);
  assert.equal(changeRegistration(options), 'invalid');
  assert.equal(existsSync(log), false);
});

test('Codex refuses ambiguous tables and keeps a modified block', t => {
  const {options, file} = setup(t, 'darwin', ...cases[0]);
  assert.equal(changeRegistration({...options, confirmed: 'yes'}), 'cancelled');
  assert.equal(changeRegistration({...options, verifiedServer: {command: 'relative'}}), 'invalid');
  assert.equal(changeRegistration({...options, registrationId: undefined}), 'invalid');
  assert.equal(changeRegistration(options), 'registered');
  const original = readFileSync(file, 'utf8');
  for (const source of [original + 'enabled = false\n', '[mcp_servers."mail-mcp"]\n', 'mcp_servers = {}\n']) {
    writeFileSync(file, source);
    for (const action of ['register', 'remove']) {
      assert.ok(['invalid', 'conflict'].includes(changeRegistration({...options, action})));
    }
    assert.equal(readFileSync(file, 'utf8'), source);
  }
});
