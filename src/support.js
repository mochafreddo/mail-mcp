import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { lstatSync, mkdirSync, realpathSync, writeFileSync, unlinkSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import metadata from '../package.json' with { type: 'json' };

const steps = new Map([
  ['install', 'Run the installer.'],
  ['register', 'Register Mail MCP with the selected client.'],
  ['connect', 'Run the connection check.'],
  ['start', 'Start Mail MCP in the selected client.'],
  ['search', 'Request an INBOX search.'],
  ['read', 'Request message text.'],
  ['monitor', 'Run the configured monitor.'],
]);

export function prepare(input) {
  if (input?.kind === 'security') return { status: 'private-security' };
  const invalid = { status: 'internal-support' };
  if (input?.kind !== 'ordinary' || Object.keys(input).length !== 6) return invalid;
  const { os, arch, agent, stage, code } = input;
  if (!['windows', 'macos'].includes(os) ||
      !['x64', 'arm64'].includes(arch) ||
      !['codex', 'claude-code', 'claude-desktop', 'cursor', 'other'].includes(agent) ||
      !steps.has(stage) ||
      !['EACCES', 'EPERM', 'ENOENT', 'ETIMEDOUT', 'AUTH_FAILED', 'IMAP_UNAVAILABLE',
        'KEYCHAIN_UNAVAILABLE', 'DISCOVERY_FAILED', 'CREDENTIAL_REJECTED', 'UNTRUSTED_MANIFEST',
        'PLATFORM_UNVERIFIED', 'INVALID_LAUNCHER', 'CLIENT_UNAVAILABLE', 'INTEGRITY_REJECTED',
        'RELEASE_REJECTED', 'CHECK_FAILED', 'LAUNCHER_FAILED', 'RECOVERY_REQUIRED', 'REGISTRATION_CONFLICT',
        'CONFIRMATION_STALE', 'INSTALLATION_CONFLICT', 'WRONG_RELEASE', 'SETUP_REJECTED',
        'SESSION_CLOSED', 'REQUEST_OR_OUTPUT_REJECTED', 'UNKNOWN'].includes(code)) return invalid;

  const title = `Mail MCP ${stage} failure on ${os} (${code})`;
  const body = [
    `OS: ${os}`, `Architecture: ${arch}`, `App version: ${metadata.version}`, `Agent: ${agent}`,
    `Stage: ${stage}`, `Code: ${code}`, `Reproduction: ${steps.get(stage)}`,
  ].join('\n');
  return { status: 'draft', title, body };
}

const repo = 'mochafreddo/mail-mcp';
const destination = `https://github.com/${repo}/issues`;
const endpoint = `repos/${repo}/issues`;

function github(path, payload) {
  const args = ['api', '--hostname', 'github.com', path];
  if (payload) args.push('--method', 'POST', '--input', '-', '--include');
  const result = spawnSync('gh', args, {
    input: JSON.stringify(payload), encoding: 'utf8', timeout: 20000,
    env: { ...process.env, GH_PROMPT_DISABLED: '1' },
  });
  if (payload && /^HTTP\/\S+ (401|403|404|422)\b/.test(result.stdout)) return { rejected: true };
  if (result.status !== 0) throw new Error('GitHub unavailable');
  if (!payload) return JSON.parse(result.stdout);
  const response = result.stdout.split(/\r?\n\r?\n/);
  if (!/^HTTP\/\S+ 201\b/.test(response[0])) throw new Error('Unexpected response');
  return JSON.parse(response[1]);
}

function issueURL(issue) {
  if (!Number.isSafeInteger(issue.number) || issue.number < 1 || issue.pull_request ||
      issue.html_url !== `${destination}/${issue.number}`) throw new Error('Invalid issue');
  return issue.html_url;
}

export async function report(input, approve, request = github, home = request === github ? homedir() : undefined) {
  const draft = prepare(input);
  if (draft.status !== 'draft') return draft;
  const { title, body } = draft;
  const uncertain = { status: 'unknown', destination };
  const directory = home && join(home, '.mail-mcp');
  const key = createHash('sha256').update(JSON.stringify({ title, body })).digest('hex');
  const marker = directory && join(directory, 'report-' + key);
  const reserved = () => marker && lstatSync(marker, { throwIfNoEntry: false });
  const query = `repo:${repo} is:issue in:title "${title}"`;
  try {
    const result = request(`search/issues?q=${encodeURIComponent(query)}`);
    if (result.incomplete_results !== false || result.total_count !== result.items.length) return reserved() ? uncertain : draft;
    if (result.items.length) return { status: 'duplicates', urls: result.items.map(issueURL) };
  } catch {
    return reserved() ? uncertain : draft;
  }
  if (reserved()) return uncertain;

  const challenge = randomUUID();
  const preview = { destination, title, body, challenge };
  const answer = await approve(preview);
  if (answer !== `POST ${challenge}` || preview.destination !== destination ||
      preview.title !== title || preview.body !== body) return { status: 'cancelled' };

  if (marker) {
    try {
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      if (realpathSync(directory) !== directory) return draft;
      writeFileSync(marker, '', { flag: 'wx', mode: 0o600, flush: true });
    } catch (error) {
      return error.code === 'EEXIST' ? uncertain : draft;
    }
  }
  try {
    const created = request(endpoint, { title, body });
    if (created.rejected === true) {
      if (marker) unlinkSync(marker);
      return draft;
    }
    const url = issueURL(created);
    const saved = request(`${endpoint}/${created.number}`);
    if (issueURL(saved) !== url || saved.title !== title || saved.body !== body) return uncertain;
    return { status: 'posted', url };
  } catch {
    return uncertain;
  }
}

if (import.meta.main) {
  const reader = createInterface({ input: process.stdin, terminal: false });
  const lines = reader[Symbol.asyncIterator]();
  try {
    const input = JSON.parse((await lines.next()).value);
    if (process.argv.length === 3 && process.argv[2] === '--report') {
      const result = await report(input, async preview => {
        console.log(JSON.stringify(preview));
        return (await lines.next()).value;
      });
      console.log(JSON.stringify(result));
    } else {
      console.log(JSON.stringify(prepare(input)));
    }
  } catch {
    console.log(JSON.stringify({ status: 'internal-support' }));
  } finally {
    reader.close();
  }
}
