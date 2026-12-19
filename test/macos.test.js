import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {prepareBundle, checkPayload, publishVerifiedPackage} from '../native/macos/package.mjs';
import {fingerprints} from '../scripts/split-build.mjs';

function fixture(t) {
  const root = mkdtempSync(path.join(realpathSync(tmpdir()), 'macos check-'));
  t.after(()=>rmSync(root,{recursive:true}));
  const out=path.join(root,'out');
  const {contents}=prepareBundle(out,'1.2.3','TEST000000');
  const resources=path.join(contents,'Resources');
  mkdirSync(path.join(resources,'app/src'),{recursive:true});
  writeFileSync(path.join(resources, 'app/src/employee.js'), String.raw`
    import {fstatSync,writeFileSync,readFileSync} from 'node:fs';
    import {Socket} from 'node:net';
    if (!fstatSync(3).isFIFO()) process.exit(1);
    const parts=[];
    for await (const chunk of new Socket({fd:3,readable:true,writable:false})) parts.push(chunk);
    const line=Buffer.concat(parts).toString();
    if(!line.endsWith('\n') || line.split('\n').length!==2) process.exit(2);
    const {username,password,profile}=JSON.parse(line);
    if (username!=='test@example.invalid') process.exit(3);
    if (password!==(profile?'replacement':'synthetic')) process.exitCode=4;
    if (process.env.SYNTHETIC || process.env.NODE_OPTIONS || process.argv.join(' ').includes(password)) process.exit(5);
    const boundary={date:null,timeZone:'UTC',utc:null};
    if (process.argv[2]==='--setup') {
      if(profile!==null || JSON.parse(Buffer.from(process.argv[3],'base64url')).date!==null) process.exit(6);
    } else {
      if(profile?.uidValidity!=='123'||profile.startBoundary.utc!==null||profile.startBoundary.date!==null) process.exit(7);
    }
    if (process.argv.length===2) {
      writeFileSync(1,readFileSync(0));
    } else {
      writeFileSync(4, JSON.stringify({username,uidValidity:'123',startBoundary:boundary})+'\n');
    }`);
  return {root, out, contents, resources};
}

test('macOS packaging refuses a wrong runtime pin, links and accidental settings', t=>{
  const {resources,out}=fixture(t);
  const runtime=path.join(resources,'node');
  writeFileSync(runtime,'abc');
  const digest='ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
  assert.throws(()=>checkPayload(resources,'0'.repeat(64)),/NODE_REJECTED/);
  checkPayload(resources,digest);
  assert.throws(()=>prepareBundle(out,'1.2.3','TEST000000'),/EEXIST/);
  symlinkSync(runtime,path.join(resources,'link.js'));
  assert.throws(()=>checkPayload(resources,digest),/PACKAGE_FILE_REJECTED/);
  rmSync(path.join(resources,'link.js'));
  writeFileSync(path.join(resources,'app/.env'),'');
  assert.throws(()=>checkPayload(resources,digest),/PACKAGE_FILE_REJECTED/);
});

test('macOS checks the built archive against the release manifest', {skip:process.platform!=='darwin'}, async t=>{
  const {out, contents} = fixture(t);
  const payload = path.join(out, 'payload');
  const launcher = path.join(contents, 'MacOS/MailMCP');
  writeFileSync(launcher, 'original', {mode:0o755});
  const manifest = {version:'1.2.3', files:await fingerprints(payload)};
  const staging = mkdtempSync(path.join(out, '.package-'));
  function build(name, location='/Library/MailMCP/1.2.3', version='1.2.3') {
    const archive = path.join(staging, name + '.pkg');
    execFileSync('/usr/bin/pkgbuild', ['--root', payload, '--component-plist', path.join(out, 'components.plist'),
      '--identifier', 'com.example.test', '--version', version, '--install-location', location, archive]);
    return archive;
  }
  const published = path.join(out, 'manifest.json');
  const valid = build('valid');
  const original = readFileSync(valid);
  async function rejectsArchive(archive, reason) {
    await assert.rejects(publishVerifiedPackage(archive, manifest, out), reason);
    assert.equal(existsSync(published), false);
    assert.equal(existsSync(path.join(out, path.basename(archive))), false);
  }
  await rejectsArchive(build('misplaced', '/Applications'), /PACKAGE_METADATA_REJECTED/);
  await rejectsArchive(build('wrong-version', '/Library/MailMCP/1.2.3', '1.2.4'), /PACKAGE_METADATA_REJECTED/);

  const extra = path.join(contents, 'extra');
  writeFileSync(extra, 'unexpected');
  const added = build('added');
  rmSync(extra);
  const rootFile = path.join(payload, '__proto__');
  writeFileSync(rootFile, 'unexpected');
  const unexpectedRoot = build('unexpected-root');
  rmSync(rootFile);
  writeFileSync(launcher, 'modified');
  const altered = build('altered');
  rmSync(launcher);
  const missing = build('missing');
  writeFileSync(launcher, 'original', {mode:0o755});
  for (const archive of [added, altered, missing, unexpectedRoot]) {
    await rejectsArchive(archive, /PACKAGE_PAYLOAD_REJECTED/);
  }
  await publishVerifiedPackage(valid, manifest, out);
  assert.deepEqual(readFileSync(path.join(out, 'valid.pkg')), original);
  assert.deepEqual(JSON.parse(readFileSync(published, 'utf8')), manifest);
});

test('macOS launcher preserves MCP stdio and commits only confirmed matching profiles', {
  skip:process.platform!=='darwin', timeout:120000
}, t=>{
  const {root,out,contents,resources}=fixture(t);
  const pin=createHash('sha256').update(readFileSync(process.execPath)).digest('hex');
  copyFileSync(process.execPath,path.join(resources,'node'));
  checkPayload(resources,pin);
  for (const name of ['launcher.plist','node.plist','components.plist',path.join(contents,'Info.plist')]) {
    execFileSync('/usr/bin/plutil',['-lint',path.resolve(out,name)]);
  }
  const swift=['-target',(process.arch==='x64'?'x86_64':process.arch)+'-apple-macosx14.0',
    'native/macos/Enrollment.swift','native/macos/Runtime.swift','native/macos/Trust.swift'];
  execFileSync('/usr/bin/swiftc',[...swift,'native/macos/main.swift',path.join(out,'Release.swift'),'-o',path.join(root,'launcher')]);
  const test=path.join(root,'test');
  execFileSync('/usr/bin/swiftc',[...swift,'-parse-as-library','test/macos.swift','-o',test]);
  const result=spawnSync(test,[path.join(contents,'Resources')],{
    input:'MCP_STDIN',encoding:'utf8',timeout:30000,env:{SYNTHETIC:'test',NODE_OPTIONS:'--invalid'}
  });
  assert.equal(result.status,0,result.stderr);
  assert.equal(result.stderr,'');
  assert.equal(result.stdout,'MCP_STDIN');
});
