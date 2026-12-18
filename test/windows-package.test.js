import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {stage} from '../native/windows/package.mjs';

const digest = data => createHash('sha256').update(data).digest('hex');
async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'windows-package-'));
  t.after(() => rm(root, {recursive:true, force:true}));
  const put = async (name, data) => {
    const file = path.join(root,name);
    await mkdir(path.dirname(file), {recursive:true});
    await writeFile(file, data);
  };
  await put('package.json',JSON.stringify({version:'1.2.3', dependencies:{example:'1.0.0'}}));
  await put('node_modules/example/package.json','{}');
  await put('src/employee.js',"import {start} from './typed/connection.ts';");
  await put('src/typed/connection.ts','export const start = 1;');
  await put('src/unused.js','unrelated');
  await put('config/local.json','private');
  await put('node.exe','synthetic runtime');
  const out = path.join(root,'out');
  const build = (hash = digest('synthetic runtime'), pin = digest('synthetic publisher')) =>
    stage(root, out, path.join(root,'node.exe'), hash, pin);
  return {root, out, put, build};
}

test('Windows staging binds runtime and selected files, excluding workstation settings', async t => {
  const {out, build} = await fixture(t);
  const dir = await build();
  assert.equal(path.basename(dir), '1.2.3');
  const files = (await readdir(dir,{recursive:true,withFileTypes:true}))
    .filter(f => f.isFile()).map(f => path.relative(dir,path.join(f.parentPath,f.name)).split(path.sep).join('/')).sort();
  assert.deepEqual(files,['app/node_modules/example/package.json','app/package.json',
    'app/src/employee.js','app/src/typed/connection.ts','node.exe']);
  const header = await readFile(path.join(out,'release.h'),'utf8');
  for (const file of files) {
    const hash = digest(await readFile(path.join(dir,file)));
    assert.ok(header.includes('{L"' + file + '", "' + hash + '"}'));
  }
  assert.ok(header.includes(digest('synthetic publisher')));
  await assert.rejects(build(),{code:'EEXIST'});
});

test('Windows staging rejects missing trust and a different runtime', async t => {
  const {build} = await fixture(t);
  await assert.rejects(build(undefined,''), /PIN_REQUIRED/);
  await assert.rejects(build(digest('other')), /NODE_REJECTED/);
});

test('Windows staging rejects credentials in dependency trees', async t => {
  const {put, build} = await fixture(t);
  await put('node_modules/example/.env','synthetic');
  await assert.rejects(build(), /PACKAGE_PATH_REJECTED/);
});

test('Windows staging refuses directory links in the source tree', async t => {
  const {root, put, build} = await fixture(t);
  await symlink(path.join(root,'config'),path.join(root,'src','link'),'junction');
  await put('src/employee.js',"import './link/local.json';");
  await assert.rejects(build(), /PACKAGE_DIRECTORY_REJECTED/);
});
