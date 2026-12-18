import test from 'node:test';
import assert from 'node:assert/strict';
import {copyFileSync,existsSync,mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';

test('local verification stops before running tools when dependencies are missing',t=>{
  const root=mkdtempSync(join(tmpdir(),'verify-local-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(join(root,'scripts'));
  for (const file of ['package.json','scripts/verify-local.mjs']) {
    copyFileSync(new URL('../'+file,import.meta.url),join(root,file));
  }
  const bin=join(root,'node_modules/typescript/bin');
  mkdirSync(bin,{recursive:true});
  writeFileSync(join(bin,'tsc'),"require('node:fs').writeFileSync('compiler-called','');process.exit(1);");
  writeFileSync(join(root,'pnpm'),'#!/bin/sh\n: > pnpm-called\nexit 1\n',{mode:0o700});
  const result=spawnSync(process.execPath,['scripts/verify-local.mjs'],{cwd:root,encoding:'utf8',env:{PATH:root}});
  assert.equal(result.status,1);
  assert.match(result.stderr,/DEPENDENCY_MISSING/);
  assert.equal(existsSync(join(root,'compiler-called')),false);
  assert.equal(existsSync(join(root,'pnpm-called')),false);
});
