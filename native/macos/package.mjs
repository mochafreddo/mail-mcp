import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {chmodSync, linkSync, lstatSync, mkdirSync, mkdtempDisposableSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {buildEmployee, fingerprints, SPLIT_VERSION} from '../../scripts/split-build.mjs';

const installLocation = version => '/Library/MailMCP/' + version;

export async function publishVerifiedPackage(archive, manifest, out) {
  const {version, files} = manifest;
  using scratch = mkdtempDisposableSync(path.join(path.dirname(archive), 'verify-'));
  const expanded = path.join(scratch.path, 'expanded');
  execFileSync('/usr/sbin/pkgutil', ['--expand-full', archive, expanded]);
  const metadata = execFileSync('/usr/bin/xmllint', [
    '--nonet', '--xpath', 'concat(/pkg-info/@version, ":", /pkg-info/@install-location)',
    path.join(expanded, 'PackageInfo')
  ], {encoding:'utf8'});
  if (metadata.replace(/\n$/, '') !== version + ':' + installLocation(version)) throw Error('PACKAGE_METADATA_REJECTED');
  const payload = path.join(expanded, 'Payload');
  const roots = new Set(Object.keys(files).map(name => name.split('/')[0]));
  if (!isDeepStrictEqual(new Set(readdirSync(payload)), roots)) throw Error('PACKAGE_PAYLOAD_REJECTED');
  const actual = await fingerprints(payload);
  if (!isDeepStrictEqual(actual, files)) throw Error('PACKAGE_PAYLOAD_REJECTED');
  linkSync(archive, path.join(out, path.basename(archive)));
  writeFileSync(path.join(out, 'manifest.json'), JSON.stringify(manifest) + '\n', {flag:'wx'});
}

function file(name) {
  if (!lstatSync(name).isFile()) throw Error('REGULAR_FILE_REQUIRED');
  return readFileSync(name);
}

export function checkPayload(resources, digest) {
  const node = path.join(resources, 'node');
  function permissions(name) {
    const entry = lstatSync(name);
    if (entry.isDirectory()) {
      chmodSync(name, 0o755);
      for (const child of readdirSync(name)) permissions(path.join(name, child));
    } else {
      if (!entry.isFile() || entry.nlink !== 1 || /^\.env(?:\.|$)|\.(?:key|pem|p12|pfx|node|dylib)$/i.test(path.basename(name)))
        throw Error('PACKAGE_FILE_REJECTED');
      chmodSync(name, name === node ? 0o755 : 0o644);
    }
  }
  permissions(resources);
  if (createHash('sha256').update(file(node)).digest('hex') !== digest) throw Error('NODE_REJECTED');
  file(path.join(resources, 'app/src/employee.js'));
}

export function prepareBundle(out, version, team) {
  if (!/^[A-Z0-9]{10}$/.test(team)) throw Error('PUBLISHER_REQUIRED');
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error('VERSION_REJECTED');
  const contents = path.join(out, 'payload', 'MailMCP.app', 'Contents');
  mkdirSync(out, {mode:0o700});
  mkdirSync(path.join(contents, 'MacOS'), {recursive:true});
  function put(name, data) {
    writeFileSync(name, data, {flag:'wx'});
  }
  const id = 'com.mochafreddo.mail-mcp.employee';
  put(path.join(out, 'Release.swift'), 'let publisherTeam = "' + team + '", releaseVersion = "' + version + '"\n');
  const plist = body => '<plist version="1.0">' + body + '</plist>\n';
  const dict = fields => '<dict>' + Object.entries(fields)
    .map(([key, value]) => '<key>' + key + '</key>' + value).join('') + '</dict>';
  const string = value => '<string>' + value + '</string>';
  put(path.join(contents, 'Info.plist'), plist(dict({
    CFBundleExecutable:string('MailMCP'), CFBundleIdentifier:string(id), CFBundleName:string('MailMCP'),
    CFBundleVersion:string(version), CFBundleShortVersionString:string(version), CFBundlePackageType:string('APPL'),
    LSMinimumSystemVersion:string('14.0'), LSUIElement:'<true/>'
  })));
  const group = string(team + '.' + id);
  put(path.join(out, 'launcher.plist'), plist(dict({
    'com.apple.application-identifier':group, 'com.apple.developer.team-identifier':string(team),
    'keychain-access-groups':'<array>' + group + '</array>'
  })));
  put(path.join(out, 'node.plist'), plist(dict({'com.apple.security.cs.allow-jit':'<true/>'})));
  put(path.join(out, 'components.plist'), plist('<array>' + dict({
    RootRelativeBundlePath:string('MailMCP.app'), BundleIsRelocatable:'<false/>',
    BundleIsVersionChecked:'<true/>', BundleHasStrictIdentifier:'<true/>', BundleOverwriteAction:string('upgrade')
  }) + '</array>'));
  return {version, id, contents};
}

if (import.meta.main) {
  const [destination, digest, team, profile, application, installer, changes] = process.argv.slice(2);
  if (!changes?.trim() || changes.length>2000 || process.platform !== 'darwin' || !destination || !profile || !application || !installer ||
      application === '-' || installer === '-') throw Error('RELEASE_INPUT_REQUIRED');
  const out = path.resolve(destination);
  process.umask(0o022);
  const {version, id, contents} = prepareBundle(out, SPLIT_VERSION, team);
  const resources = path.join(contents, 'Resources');
  await buildEmployee(path.resolve(import.meta.dirname, '../..'), resources);
  checkPayload(resources, digest);
  const app = path.dirname(contents);
  const native = name => path.join(import.meta.dirname, name);
  const sign = (target, identifier, entitlements) => execFileSync('/usr/bin/codesign', [
    '--force', '--timestamp', '--options', 'runtime', '--sign', application, '--identifier', identifier,
    '--entitlements', path.join(out, entitlements), target
  ]);
  writeFileSync(path.join(contents, 'embedded.provisionprofile'), file(profile), {flag:'wx'});
  const arch = process.arch === 'x64' ? 'x86_64' : process.arch;
  execFileSync('/usr/bin/swiftc', ['-O', '-target', arch + '-apple-macosx14.0',
    ...['Enrollment.swift', 'Runtime.swift', 'Trust.swift', 'main.swift'].map(native),
    path.join(out, 'Release.swift'), '-o', path.join(contents, 'MacOS/MailMCP')]);
  sign(path.join(contents, 'Resources/node'), id + '.node', 'node.plist');
  sign(app, id, 'launcher.plist');
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', '-R',
    'anchor apple generic and certificate leaf[subject.OU] = "' + team + '" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists', app]);
  const files=await fingerprints(path.join(out,'payload'));
  const manifest={version,platform:'darwin',arch:process.arch,entry:'MailMCP.app/Contents/MacOS/MailMCP',changes,files};
  using staging = mkdtempDisposableSync(path.join(out, '.package-'));
  const archive = path.join(staging.path, 'MailMCP-' + version + '-' + arch + '.pkg');
  execFileSync('/usr/bin/pkgbuild', ['--root', path.join(out, 'payload'), '--ownership', 'recommended',
    '--component-plist', path.join(out, 'components.plist'), '--identifier', id + '.v' + version,
    '--version', version, '--install-location', installLocation(version),
    '--sign', installer, '--timestamp', archive]);
  await publishVerifiedPackage(archive, manifest, out);
}
