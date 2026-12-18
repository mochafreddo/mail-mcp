import test from 'node:test';
import assert from 'node:assert/strict';
import fs, {mkdirSync, mkdtempSync, realpathSync, readFileSync, rmSync, writeFileSync, existsSync, symlinkSync} from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {spawnSync} from 'node:child_process';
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

for (const client of cases.slice(0, 2)) {
  test(client[0] + ' replaces only the original receipt, even after the old executable disappears', t => {
    const {options, file, bin} = setup(t, 'darwin', ...client);
    const old = join(options.home, 'old');
    writeFileSync(old, '', {mode: 0o700});
    const original = {...options, verifiedServer: {command: old, args: ['old']}};
    const replace = {...original, action: 'replace', replacement: options.verifiedServer};
    assert.equal(changeRegistration(replace), 'absent');
    assert.equal(existsSync(file), false);
    assert.equal(changeRegistration(original), 'registered');
    const before = readFileSync(file);
    rmSync(old);
    assert.equal(changeRegistration({...replace, confirmed: false}), 'cancelled');
    assert.equal(changeRegistration({...replace, replacement: {command: old}}), 'unavailable');
    assert.equal(changeRegistration({...replace, replacement: undefined}), 'invalid');
    assert.equal(changeRegistration({...replace, registrationId: '11111111-1111-4111-8111-111111111111'}), 'conflict');
    assert.deepEqual(readFileSync(file), before);
    assert.equal(changeRegistration(replace), 'registered');
    assert.equal(previewRemoval(options).status, 'owned');
    assert.equal(previewRemoval(original).status, 'conflict');
    const after = readFileSync(file);
    assert.equal(changeRegistration(replace), 'conflict');
    rmSync(bin);
    assert.equal(changeRegistration({...options, action: 'replace', replacement: {command: process.execPath}}), 'unavailable');
    assert.deepEqual(readFileSync(file), after);
    assert.equal(changeRegistration({...options, action: 'remove'}), 'removed');
    assert.equal(changeRegistration({...options, action: 'replace', replacement: {command: process.execPath}}), 'unavailable');
    writeFileSync(bin, '', {mode: 0o700});
    assert.equal(changeRegistration(replace), 'absent');
    assert.equal(previewRemoval(options).status, 'absent');
  });
}

test('Codex preserves quoted project paths and inline environment tables across retarget and removal', t => {
  const {options, file} = setup(t, 'darwin', ...cases[0]);
  mkdirSync(dirname(file));
  const before = String.raw`[projects."/Users/one/a.b #1"] # work
trust_level = "trusted"
[projects.'C:\Users\two\repo']
trust_level = "untrusted"
[mcp_servers.other]
env = { A = "a,b } #", B = 'two', "THIRD" = "three" } # keep
`;
  writeFileSync(file, before);
  assert.equal(changeRegistration(options), 'registered');
  const replacement = {command: process.execPath, args: ['updated']};
  assert.equal(changeRegistration({...options, action: 'replace', replacement}), 'registered');
  assert.equal(changeRegistration({...options, action: 'remove', verifiedServer: replacement}), 'removed');
  assert.equal(readFileSync(file, 'utf8'), before);
  for (const extra of ['[mcp_servers."mail-mcp"]', '[projects."unterminated]', 'env = { X = "open"', 'env = { X = "a", X = "b" }']) {
    writeFileSync(file, before + extra);
    assert.ok(['conflict', 'invalid'].includes(changeRegistration(options)));
    assert.equal(readFileSync(file, 'utf8'), before + extra);
  }
});

function intercept(method, callback, run) {
  const original = fs[method];
  fs[method] = (...args) => callback(original, ...args);
  syncBuiltinESMExports();
  try {
    return run();
  } finally {
    fs[method] = original;
    syncBuiltinESMExports();
  }
}

for (const action of ['register', 'replace', 'remove']) {
  test(action + ' preserves a concurrent save at the final rename', t => {
    const {options, file} = setup(t, 'darwin', ...cases[1]);
    writeFileSync(file, '{}');
    if (action !== 'register') assert.equal(changeRegistration(options), 'registered');
    const saved = '{"newSetting":true}';
    let injected = false;
    const result = intercept('renameSync', (rename, from, to) => {
      if (!injected && (from === file || to === file)) {
        injected = true;
        writeFileSync(file, saved);
      }
      return rename(from, to);
    }, () => changeRegistration({...options, action, replacement: {command: process.execPath}}));
    assert.equal(injected, true);
    assert.equal(readFileSync(file, 'utf8'), saved);
    assert.equal(result, 'conflict');
    assert.equal(previewRemoval(options).status, 'absent');
  });
}

for (const exists of [false, true]) {
  test('an intervening file creation wins publication with existing settings = ' + exists, t => {
    const {options, file} = setup(t, 'darwin', ...cases[1]);
    if (exists) writeFileSync(file, '{"old":1}');
    const result = intercept('linkSync', (link, from, to) => {
      if (to === file) writeFileSync(file, '{"saved":true}', {flag: 'wx'});
      return link(from, to);
    }, () => changeRegistration(options));
    assert.equal(result, 'conflict');
    assert.deepEqual(JSON.parse(readFileSync(file)), {saved: true});
    if (exists) {
      assert.equal(changeRegistration(options), 'conflict');
      const original = file + '.mail-mcp/original';
      assert.deepEqual(JSON.parse(readFileSync(original)), {old: 1});
      writeFileSync(file, '{"old":1,"saved":true}');
      rmSync(original);
    }
    assert.equal(changeRegistration(options), 'registered');
    if (exists) assert.equal(JSON.parse(readFileSync(file)).old, 1);
    assert.equal(JSON.parse(readFileSync(file)).saved, true);
  });
}

for (const phase of ['claim', 'publish']) {
  test('retry after process exit at ' + phase + ' preserves unrelated settings and one registration', t => {
    const {options, file} = setup(t, 'darwin', ...cases[1]);
    writeFileSync(file, '{"other":{"keep":true}}');
    assert.equal(changeRegistration(options), 'registered');
    const replacement = {command: process.execPath, args: ['updated']};
    const request = {...options, action: 'replace', replacement};
    const worker = `
      import fs from 'node:fs';
      import {syncBuiltinESMExports} from 'node:module';
      import {changeRegistration} from './src/client-registration.js';
      const [phase, file, input] = process.argv.slice(1);
      const method = phase === 'claim' ? 'renameSync' : 'linkSync';
      const original = fs[method];
      fs[method] = (from, to) => {
        original(from, to);
        if ((phase === 'claim' ? from : to) === file) process.exit(23);
      };
      syncBuiltinESMExports();
      changeRegistration(JSON.parse(input));
    `;
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', worker, phase, file, JSON.stringify(request)],
      {cwd: new URL('../', import.meta.url), timeout: 10000});
    assert.equal(child.status, 23);
    assert.equal(previewRemoval(options).status, 'invalid');
    assert.equal(changeRegistration({...request, confirmed: false}), 'cancelled');
    assert.equal(changeRegistration({...request, registrationId: '11111111-1111-4111-8111-111111111111'}), 'conflict');
    assert.equal(changeRegistration(request), phase === 'claim' ? 'registered' : 'conflict');
    assert.equal(previewRemoval({...options, verifiedServer: replacement}).status, 'owned');
    const config = JSON.parse(readFileSync(file));
    assert.deepEqual(config.other, {keep: true});
    assert.deepEqual(Object.keys(config.mcpServers), ['mail-mcp']);
    assert.deepEqual(fs.readdirSync(options.home).sort(), ['.claude.json', 'claude']);
    if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  });
}

test('an unsupported hard link leaves the original in place', t => {
  const {options, file} = setup(t, 'darwin', ...cases[1]);
  const before = '{"other":true}';
  writeFileSync(file, before);
  const result = intercept('linkSync', () => { throw Object.assign(Error(), {code: 'ENOTSUP'}); },
    () => changeRegistration(options));
  assert.equal(result, 'invalid');
  assert.equal(readFileSync(file, 'utf8'), before);
  assert.deepEqual(fs.readdirSync(options.home).sort(), ['.claude.json', 'claude']);
});

test('replace does not restore the old registration over a deletion after publication', t => {
  const {options, file} = setup(t, 'darwin', ...cases[1]);
  assert.equal(changeRegistration(options), 'registered');
  const request = {...options, action: 'replace', replacement: {command: process.execPath}};
  let deleted = false;
  const status = intercept('linkSync', (link, from, to) => {
    link(from, to);
    if (!deleted && to === file) {
      rmSync(file);
      deleted = true;
    }
  }, () => changeRegistration(request));
  assert.equal(deleted, true);
  assert.equal(status, 'conflict');
  assert.equal(changeRegistration(request), 'absent');
  assert.equal(existsSync(file), false);
});

for (const item of cases) {
  test(item[0] + ' blocks every operation when an alias shares the receipt', async t => {
    const {options, file, log} = setup(t, 'darwin', ...item);
    assert.equal(changeRegistration(options), 'registered');
    const original = readFileSync(file, 'utf8');
    const codex = options.client === 'codex';
    const config = codex ? null : JSON.parse(original);
    if (config) config.mcpServers.alias = config.mcpServers['mail-mcp'];
    const both = codex ? original + original.replace('servers.mail-mcp', 'servers.alias') : JSON.stringify(config);
    const alias = codex ? original.replace('servers.mail-mcp', 'servers.alias') : original.replace('"mail-mcp"', '"alias"');
    for (const source of [both, alias]) {
      const id = options.registrationId;
      const ids = [id, id.toUpperCase(), '\\u0063' + id.slice(1)];
      if (codex) ids.push('\\U00000063' + id.slice(1), '\\x63' + id.slice(1));
      for (const variant of ids) {
        const text = source.replaceAll(id, variant);
        writeFileSync(file, text);
        const preview = previewRemoval(options);
        assert.equal(preview.status, 'conflict');
        assert.equal(preview.unresolved, true);
        assert.equal(await probeRegistration(options), 'conflict');
        for (const action of ['register', 'remove', 'replace']) {
          const replacement = {command: process.execPath, args: ['new']};
          assert.equal(changeRegistration({...options, action, replacement}), 'conflict');
          assert.equal(readFileSync(file, 'utf8'), text);
        }
        assert.equal(existsSync(log), false);
      }
    }
  });
}

test('a second Codex table with the same name prevents removal of the owned block', t => {
  const {options, file} = setup(t, 'darwin', ...cases[0]);
  assert.equal(changeRegistration(options), 'registered');
  const text = readFileSync(file, 'utf8') + '[mcp_servers.mail-mcp]\ncommand = "other"\n';
  writeFileSync(file, text);
  assert.equal(previewRemoval(options).unresolved, true);
  assert.equal(changeRegistration({...options, action: 'remove'}), 'conflict');
  assert.equal(readFileSync(file, 'utf8'), text);
});

test('Codex ignores non-Unicode escapes in literal text and comments', t => {
  const {options, file} = setup(t, 'darwin', ...cases[0]);
  mkdirSync(dirname(file));
  const text = "note = '\\UFFFFFFFF' # \\UFFFFFFFF\n";
  writeFileSync(file, text);
  assert.equal(changeRegistration(options), 'registered');
  assert.equal(changeRegistration({...options, action: 'remove'}), 'removed');
  assert.equal(readFileSync(file, 'utf8'), text);
});

test('JSON replacement keeps the original server order', t => {
  const {options, file} = setup(t, 'darwin', ...cases[1]);
  assert.equal(changeRegistration(options), 'registered');
  const config = JSON.parse(readFileSync(file, 'utf8'));
  config.mcpServers.other = {command: 'other'};
  writeFileSync(file, JSON.stringify(config));
  const replacement = {command: process.execPath, args: ['new']};
  assert.equal(changeRegistration({...options, action: 'replace', replacement}), 'registered');
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(file)).mcpServers), ['mail-mcp', 'other']);
});
