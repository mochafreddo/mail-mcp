import {accessSync, closeSync, constants, fsyncSync, openSync, lstatSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {dirname, isAbsolute, join} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';

function locations({platform, home, binDirs = [], appDirs = [], appData, localAppData}) {
  if (!['darwin', 'win32'].includes(platform) || !isAbsolute(home)) throw Error('INVALID_LOCATION');
  const windows = platform === 'win32';
  function cli(name) {
    const names = windows ? [name + '.exe', name + '.cmd'] : [name];
    return binDirs.filter(isAbsolute).flatMap(dir => names.map(file => join(dir, file)));
  }
  const roaming = appData ?? join(home, 'AppData/Roaming');
  const local = localAppData ?? join(home, 'AppData/Local');
  if (![local, roaming, ...appDirs].every(isAbsolute)) throw Error('INVALID_LOCATION');
  const apps = [...appDirs, join(home, 'Applications')];
  return {
    codex: {file: join(home, '.codex/config.toml'), binaries: cli('codex')},
    'claude-code': {file: join(home, '.claude.json'), binaries: cli('claude')},
    cursor: {
      file: join(home, '.cursor/mcp.json'),
      binaries: windows ? [join(local, 'Programs/cursor/Cursor.exe')]
        : apps.map(dir => join(dir, 'Cursor.app/Contents/MacOS/Cursor')),
    },
    'claude-desktop': {
      file: join(windows ? roaming : join(home, 'Library/Application Support'), 'Claude/claude_desktop_config.json'),
      binaries: windows ? [join(local, 'AnthropicClaude/Claude.exe')]
        : apps.map(dir => join(dir, 'Claude.app/Contents/MacOS/Claude')),
    },
  };
}

function executable(file) {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

export function detectClients(options) {
  return Object.entries(locations(options)).map(([client, {file, binaries}]) => {
    const detected = binaries.some(executable);
    return {client, file, detected, suggested: detected && client === options.current};
  });
}

function serverEntry({verifiedServer: {command, args = []}, registrationId}) {
  if (typeof registrationId !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(registrationId) || !isAbsolute(command) ||
      !Array.isArray(args) || [command, ...args].some(value =>
        typeof value !== 'string' || /[\x00-\x1f\x7f]|\$\{/.test(value) || !value.isWellFormed())) {
    throw Error('INVALID_REGISTRATION');
  }
  return {command, args, env: {MAIL_MCP_REGISTRATION: registrationId}};
}

function jsonChange(source, entry, remove) {
  let members = 0;
  const config = JSON.parse(source ?? '{}', (_, value, context) => {
    if (typeof value === 'number') return JSON.rawJSON(context.source);
    if (value && typeof value === 'object' && !Array.isArray(value)) members += Object.keys(value).length;
    return value;
  });
  let keys = 0;
  for (const token of (source ?? '').matchAll(/"(?:[^"\\]|\\.)*"|:/g)) {
    if (token[0] === ':') keys++;
  }
  if (members !== keys || !isObject(config)) return 'invalid';
  if (Object.hasOwn(config, 'mcpServers') && !isObject(config.mcpServers)) return 'invalid';
  const servers = config.mcpServers ??= {};
  if (Object.hasOwn(servers, 'mail-mcp')) {
    if (!isDeepStrictEqual(servers['mail-mcp'], entry)) return 'conflict';
    if (!remove) return 'registered';
    delete servers['mail-mcp'];
  } else {
    if (remove) return 'absent';
    servers['mail-mcp'] = entry;
  }
  return {text: JSON.stringify(config, null, 2) + '\n'};
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && !JSON.isRawJSON(value);
}

function codexChange(source = '', entry, remove) {
  const block = '\n[mcp_servers.mail-mcp]\ncommand = ' + JSON.stringify(entry.command) +
    '\nargs = ' + JSON.stringify(entry.args) +
    '\nenv = { MAIL_MCP_REGISTRATION = "' + entry.env.MAIL_MCP_REGISTRATION + '" }\n';
  const owned = source.endsWith(block);
  const rest = owned ? source.slice(0, -block.length) : source;
  for (const line of rest.split(/\r?\n/)) {
    const text = line.trim();
    if (!text || text.startsWith('#')) continue;
    if (/^\[mcp_servers\.mail-mcp[.\]]|^mcp_servers\b/.test(text)) return 'conflict';
    if (/^\[[\w-]+(?:\.[\w-]+)*\]\s*(?:#.*)?$/.test(text)) continue;
    if (/^args\s*=\s*\[/.test(text)) {
      const args = JSON.parse(text.slice(text.indexOf('=') + 1));
      if (!args.every(arg => typeof arg === 'string')) return 'invalid';
      continue;
    }
    if (!/^[\w-]+\s*=\s*(?:"(?:[^"\\]|\\.)*"|'[^']*'|true|false|-?\d+)\s*(?:#.*)?$/.test(text)) return 'invalid';
  }
  if (owned) return remove ? {text: rest} : 'registered';
  return remove ? 'absent' : {text: source + block};
}

function read(file) {
  for (let dir = dirname(file); dir !== dirname(dir); dir = dirname(dir)) {
    if (lstatSync(dir, {throwIfNoEntry: false})?.isSymbolicLink()) throw Error('INVALID_DIRECTORY');
  }
  const stat = lstatSync(file, {throwIfNoEntry: false});
  if (!stat) return;
  if (!stat.isFile() || stat.nlink !== 1) throw Error('INVALID_FILE');
  return new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(readFileSync(file));
}

export function previewRemoval(options) {
  try {
    const {client} = options;
    const {file} = locations(options)[client];
    const change = client === 'codex' ? codexChange : jsonChange;
    const next = change(read(file), serverEntry(options), true);
    return {client, file, status: typeof next === 'string' ? next : 'owned'};
  } catch {
    return {status: 'invalid'};
  }
}

export function changeRegistration(options) {
  const {client, action, confirmed} = options;
  if (confirmed !== true) return 'cancelled';
  if (!['register', 'remove'].includes(action)) return 'invalid';
  try {
    const clients = locations(options);
    if (!Object.hasOwn(clients, client)) return 'invalid';
    const {file, binaries} = clients[client];
    const remove = action === 'remove';
    const entry = serverEntry(options);
    if (!remove && (!binaries.some(executable) || !executable(entry.command))) return 'unavailable';
    const directory = dirname(file);
    const before = read(file);
    const change = client === 'codex' ? codexChange : jsonChange;
    const next = change(before, entry, remove);
    if (typeof next === 'string') return next;
    mkdirSync(directory, {recursive: true, mode: 0o700});
    const temp = file + '.' + randomUUID();
    const fd = openSync(temp, 'wx', 0o600);
    let published = false;
    try {
      try {
        writeFileSync(fd, next.text);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      if (read(file) !== before) return 'conflict';
      renameSync(temp, file);
      published = true;
      return remove ? 'removed' : 'registered';
    } finally {
      if (!published) unlinkSync(temp);
    }
  } catch {
    return 'invalid';
  }
}

export async function probeRegistration(options) {
  if (options.confirmed !== true) return 'cancelled';
  const client = new Client({name: 'mail-setup', version: '1'});
  try {
    const entry = serverEntry(options);
    if (previewRemoval(options).status !== 'owned') return 'conflict';
    const transport = new StdioClientTransport({...entry, stderr: 'ignore'});
    await client.connect(transport, {timeout: 5000});
    const {tools} = await client.listTools({}, {timeout: 5000});
    if (!tools.some(tool => tool.name === 'mail_status')) return 'missing';
    const result = await client.callTool({name: 'mail_status', arguments: {}}, undefined, {timeout: 5000});
    return result.isError ? 'failed' : 'responded';
  } catch {
    return 'failed';
  } finally {
    await client.close();
  }
}
