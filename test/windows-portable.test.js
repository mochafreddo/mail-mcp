import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';

for (const name of ['windows-session', 'windows-broker']) {
  test(name + ' portable C++ checks', {skip: process.platform !== 'darwin'}, t => {
    const dir = mkdtempSync(join(tmpdir(), 'mail-mcp-native-'));
    t.after(() => rmSync(dir, {recursive: true, force: true}));
    const binary = join(dir, name);
    const build = spawnSync('/usr/bin/clang++', ['-std=c++20', '-UNDEBUG', 'test/' + name + '.cpp', '-o', binary],
      {encoding: 'utf8', timeout: 60000});
    assert.equal(build.status, 0, build.error?.message ?? build.stderr);
    const result = spawnSync(binary, [], {encoding: 'utf8', timeout: 10000});
    assert.equal(result.status, 0, result.error?.message ?? result.stderr);
  });
}
