import {
  accessSync, constants, linkSync, lstatSync, mkdirSync, readdirSync, readFileSync,
  renameSync, rmdirSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs';
import {createHash} from 'node:crypto';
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

function serverEntry({command, args = []}, registrationId) {
  if (typeof registrationId !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(registrationId) || !isAbsolute(command) ||
      !Array.isArray(args) || [command, ...args].some(value =>
        typeof value !== 'string' || /[\x00-\x1f\x7f]|\$\{/.test(value) || !value.isWellFormed())) {
    throw Error('INVALID_REGISTRATION');
  }
  return {command, args, env: {MAIL_MCP_REGISTRATION: registrationId}};
}

function jsonChange(source, entry, action, replacement) {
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
    if (action === 'register') return 'registered';
    if (action === 'remove') delete servers['mail-mcp'];
    else servers['mail-mcp'] = replacement;
  } else {
    if (action !== 'register') return 'absent';
    servers['mail-mcp'] = entry;
  }
  return {text: JSON.stringify(config, null, 2) + '\n'};
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && !JSON.isRawJSON(value);
}

function codexBlock(entry) {
  return '\n[mcp_servers.mail-mcp]\ncommand = ' + JSON.stringify(entry.command) +
    '\nargs = ' + JSON.stringify(entry.args) +
    '\nenv = { MAIL_MCP_REGISTRATION = "' + entry.env.MAIL_MCP_REGISTRATION + '" }\n';
}

function inlineEnv(text) {
  const table = /^env\s*=\s*\{(.*)\}\s*(?:#.*)?$/.exec(text);
  if (!table) return false;
  const fields = table[1].trim();
  const keys = new Set();
  const pair = /([\w-]+|"(?:[^"\\]|\\.)*"|'[^']*')\s*=\s*("(?:[^"\\]|\\.)*"|'[^']*')\s*(?:,\s*(?=.)|$)/y;
  while (pair.lastIndex < fields.length) {
    const match = pair.exec(fields);
    if (!match) return false;
    const [, key, value] = match;
    const name = key.startsWith('"') ? JSON.parse(key) : key.replace(/^'|'$/g, '');
    if (keys.has(name)) return false;
    keys.add(name);
    if (value.startsWith('"')) JSON.parse(value);
  }
  return true;
}

function codexChange(source = '', entry, action, replacement) {
  const block = codexBlock(entry);
  const owned = source.endsWith(block);
  const rest = owned ? source.slice(0, -block.length) : source;
  for (const line of rest.split(/\r?\n/)) {
    const text = line.trim();
    if (!text || text.startsWith('#')) continue;
    if (/^\[mcp_servers\.mail-mcp[.\]]|^mcp_servers\b/.test(text)) return 'conflict';
    if (/^\[[\w-]+(?:\.[\w-]+)*\]\s*(?:#.*)?$/.test(text)) continue;
    const project = /^\[projects\.("(?:[^"\\]|\\.)*"|'[^']*')\]\s*(?:#.*)?$/.exec(text);
    if (project) {
      if (project[1].startsWith('"')) JSON.parse(project[1]);
      continue;
    }
    if (inlineEnv(text)) continue;
    if (/^args\s*=\s*\[/.test(text)) {
      const args = JSON.parse(text.slice(text.indexOf('=') + 1));
      if (!args.every(arg => typeof arg === 'string')) return 'invalid';
      continue;
    }
    if (!/^[\w-]+\s*=\s*(?:"(?:[^"\\]|\\.)*"|'[^']*'|true|false|-?\d+)\s*(?:#.*)?$/.test(text)) return 'invalid';
  }
  if (!owned) return action === 'register' ? {text: source + block} : 'absent';
  if (action === 'register') return 'registered';
  return {text: action === 'remove' ? rest : rest + codexBlock(replacement)};
}

function checkDirectory(file) {
  for (let dir = dirname(file); dir !== dirname(dir); dir = dirname(dir)) {
    if (lstatSync(dir, {throwIfNoEntry: false})?.isSymbolicLink()) throw Error('INVALID_DIRECTORY');
  }
}

function read(file) {
  checkDirectory(file);
  const stat = lstatSync(file, {throwIfNoEntry: false});
  if (!stat) return;
  if (!stat.isFile() || stat.nlink !== 1) throw Error('INVALID_FILE');
  return new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(readFileSync(file));
}

function digest(text) {
  return createHash('sha256').update(text).digest('hex');
}

function sameFile(a, b) {
  return a && b && a.dev === b.dev && a.ino === b.ino;
}

function recover(file, directory, id, published = false) {
  checkDirectory(file);
  const dir = lstatSync(directory, {throwIfNoEntry: false});
  if (!dir) return true;
  if (!dir.isDirectory() || (process.getuid && (dir.uid !== process.getuid() || dir.mode & 0o077))) return false;
  const names = readdirSync(directory);
  if (names.length === 0) {
    rmdirSync(directory);
    return true;
  }
  const name = names.find(item => item.startsWith(id + '.'));
  const expected = name?.slice(id.length + 1);
  if (!expected || !/^[a-f0-9]{64}$/.test(expected) ||
      names.some(item => item !== name && item !== 'original')) return false;
  const staged = join(directory, name);
  const original = join(directory, 'original');
  const candidate = lstatSync(staged, {bigint: true});
  if (!candidate.isFile()) return false;
  const old = lstatSync(original, {bigint: true, throwIfNoEntry: false});
  if (old) {
    if (!old.isFile()) return false;
    const current = lstatSync(file, {bigint: true, throwIfNoEntry: false});
    if (!sameFile(old, candidate) && !sameFile(old, current)) {
      if (!current && !published) linkSync(original, file);
      else if (digest(read(original)) !== expected) return false;
    }
    unlinkSync(original);
  }
  unlinkSync(staged);
  rmdirSync(directory);
  return true;
}

function publish(file, directory, id, before, text) {
  mkdirSync(dirname(file), {recursive: true, mode: 0o700});
  mkdirSync(directory, {mode: 0o700});
  const staged = join(directory, id + '.' + digest(before ?? ''));
  const original = join(directory, 'original');
  let published = false;
  try {
    writeFileSync(staged, text, {mode: 0o600, flag: 'wx', flush: true});
    if (before !== undefined) {
      linkSync(staged, original);
      if (read(file) !== before) return false;
      renameSync(file, original);
      if (read(original) !== before) return false;
    }
    linkSync(staged, file);
    published = true;
  } catch (error) {
    if (error.code !== 'EEXIST' && error.code !== 'ENOENT') throw error;
    return false;
  } finally {
    if (!recover(file, directory, id, published)) throw Error('UNRESOLVED_SAVE');
  }
  return read(file) === text;
}

export function previewRemoval(options) {
  try {
    const {client} = options;
    const {file} = locations(options)[client];
    checkDirectory(file);
    if (lstatSync(file + '.mail-mcp', {throwIfNoEntry: false})) return {status: 'invalid'};
    const change = client === 'codex' ? codexChange : jsonChange;
    const next = change(read(file), serverEntry(options.verifiedServer, options.registrationId), 'remove');
    return {client, file, status: typeof next === 'string' ? next : 'owned'};
  } catch {
    return {status: 'invalid'};
  }
}

export function changeRegistration(options) {
  const {client, action, confirmed} = options;
  if (confirmed !== true) return 'cancelled';
  if (!['register', 'replace', 'remove'].includes(action)) return 'invalid';
  try {
    const clients = locations(options);
    if (!Object.hasOwn(clients, client)) return 'invalid';
    const {file, binaries} = clients[client];
    const remove = action === 'remove';
    const entry = serverEntry(options.verifiedServer, options.registrationId);
    const replacement = action === 'replace' ? serverEntry(options.replacement, options.registrationId) : entry;
    if (!remove && (!binaries.some(executable) || !executable(replacement.command))) return 'unavailable';
    const directory = file + '.mail-mcp';
    if (!recover(file, directory, options.registrationId)) return 'conflict';
    const before = read(file);
    const change = client === 'codex' ? codexChange : jsonChange;
    const next = change(before, entry, action, replacement);
    if (typeof next === 'string') return next;
    if (!publish(file, directory, options.registrationId, before, next.text)) return 'conflict';
    return remove ? 'removed' : 'registered';
  } catch {
    return 'invalid';
  }
}

export async function probeRegistration(options) {
  if (options.confirmed !== true) return 'cancelled';
  const client = new Client({name: 'mail-setup', version: '1'});
  try {
    const entry = serverEntry(options.verifiedServer, options.registrationId);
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
