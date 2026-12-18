import {createHash} from 'node:crypto';
import {lstat, mkdir, readFile, readdir, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const sha = data => createHash('sha256').update(data).digest('hex');
const pin = /^[a-f0-9]{64}$/i;

async function regular(file) {
  if (!(await lstat(file)).isFile()) throw Error('PACKAGE_FILE_REJECTED');
  return readFile(file);
}

async function directory(dir) {
  if (!(await lstat(dir)).isDirectory()) throw Error('PACKAGE_DIRECTORY_REJECTED');
}

export async function stage(project, out, node, nodeHash, publisher) {
  if (!pin.test(publisher) || !pin.test(nodeHash)) throw Error('PIN_REQUIRED');
  const runtime = await regular(node);
  if (sha(runtime) !== nodeHash.toLowerCase()) throw Error('NODE_REJECTED');
  const {version, dependencies} = JSON.parse(await regular(path.join(project, 'package.json')));
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error('VERSION_REJECTED');
  const root = path.join(out, version);
  await mkdir(out);
  await mkdir(root);
  const files = new Map();
  async function put(name, bytes) {
    if (!/^[a-zA-Z0-9_@+.,/()$!~%&= -]+$/.test(name) ||
        name.split('/').some(part => !part || /[. ]$/.test(part) || /^(?:\.env(?:\..*)?|.*\.(pem|p12|pfx|key|node|dll|exe))$/i.test(part) && name !== 'node.exe'))
      throw Error('PACKAGE_PATH_REJECTED');
    const dest = path.join(root, name);
    await mkdir(path.dirname(dest), {recursive:true});
    await writeFile(dest, bytes, {flag:'wx'});
    files.set(name, sha(bytes));
  }
  await put('node.exe', runtime);
  await put('app/package.json', JSON.stringify({type:'module', version, dependencies}));
  async function source(name) {
    if (files.has('app/' + name)) return;
    if (!/^src\/(?:[\w-]+\/)*[\w.-]+\.(js|ts|mjs|json)$/.test(name)) throw Error('SOURCE_REJECTED');
    let dir = project;
    for (const part of name.split('/').slice(0,-1)) {
      dir = path.join(dir, part);
      await directory(dir);
    }
    const data = await regular(path.join(project,name));
    await put('app/' + name, data);
    for (const [,specifier] of data.toString().matchAll(/(?:from\s*|import\s*(?:\(\s*)?)['"](\.[^'"]+)['"]/g))
      await source(path.posix.join(path.posix.dirname(name),specifier));
  }
  await source('src/employee.js');

  async function modules(name) {
    const dir = path.join(project,name);
    await directory(dir);
    for (const entry of await readdir(dir)) {
      if (entry === '.bin' || (name === 'node_modules' && entry.startsWith('.'))) continue;
      const child = name + '/' + entry;
      const file = path.join(project,child);
      if ((await lstat(file)).isDirectory()) await modules(child);
      else await put('app/' + child, await regular(file));
    }
  }
  await modules('node_modules');
  for (const pkg of Object.keys(dependencies)) {
    if (!files.has('app/node_modules/' + pkg + '/package.json')) throw Error('DEPENDENCY_MISSING');
  }
  const entries = Array.from(files, ([file, hash]) => '    {L"' + file + '", "' + hash + '"},');
  const header = [
    'constexpr wchar_t version[] = L"' + version + '";',
    'constexpr char publisher[] = "' + publisher.toLowerCase() + '";',
    'constexpr struct { const wchar_t* path; const char* hash; } payload[] = {',
    ...entries, '};', ''
  ];
  await writeFile(path.join(out,'release.h'),header.join('\n'),{flag:'wx'});
  return root;
}

if (import.meta.main) {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('WINDOWS_X64_REQUIRED');
  const project = fileURLToPath(new URL('../../',import.meta.url));
  const [out, nodeHash, publisher] = process.argv.slice(2);
  console.log(await stage(project, path.resolve(out), process.execPath, nodeHash, publisher));
}
