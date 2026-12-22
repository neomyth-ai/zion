#!/usr/bin/env node
/**
 * A0.5 — EdDSA-Signed Appcast Auto-Updater (`stable` / `beta` + Mid-Export Block) Test
 *
 * Verifies:
 * 1. `4.1.0` app discovers `4.1.1` from an EdDSA (Ed25519) signed Sparkle-2 `beta` appcast feed
 *    (with release notes), while `stable` channel ignores `beta` items.
 * 2. Tampered `.zip` archives fail Ed25519 signature verification before touching the live `.app`.
 * 3. Active export (`exportInProgress == true` on `/api/agent/state`) blocks `.app` swap & relaunch
 *    until the export finishes (or the user cancels).
 * 4. Once the export finishes, `4.1.0` atomically upgrades itself to `4.1.1` in user space without
 *    admin rights, preserving a valid macOS code signature.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const SIGN_SCRIPT = path.join(REPO_ROOT, 'scripts', 'sign-appcast.swift');
const SERVER_BUNDLE = path.join(REPO_ROOT, 'dist-server', 'server.mjs');
const ENTITLEMENTS = path.join(REPO_ROOT, 'macos', 'Zion.entitlements');

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'zion-a05-'));
const tempSupport = path.join(tempRoot, 'AppSupport');
const userAppsDir = path.join(tempRoot, 'UserApplications');
const releaseBuildDir = path.join(tempRoot, 'Release411');
const feedDir = path.join(tempRoot, 'Feed');
fs.mkdirSync(tempSupport, { recursive: true });
fs.mkdirSync(userAppsDir, { recursive: true });
fs.mkdirSync(releaseBuildDir, { recursive: true });
fs.mkdirSync(feedDir, { recursive: true });

let cachedCompiledZionBin = null;

function runUpdaterCli(exe, args, envOverrides) {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ...envOverrides },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => {
      stdout += d.toString('utf8');
    });
    child.stderr.on('data', (d) => {
      stderr += d.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

function buildMinimalSignedZionApp(destAppPath, versionStr) {
  const macosDir = path.join(destAppPath, 'Contents', 'MacOS');
  const resDir = path.join(destAppPath, 'Contents', 'Resources');
  fs.mkdirSync(macosDir, { recursive: true });
  fs.mkdirSync(resDir, { recursive: true });

  fs.copyFileSync(
    path.join(REPO_ROOT, 'macos', 'Info.plist'),
    path.join(destAppPath, 'Contents', 'Info.plist')
  );
  execFileSync('/usr/libexec/PlistBuddy', [
    '-c',
    `Set :CFBundleShortVersionString '${versionStr}'`,
    path.join(destAppPath, 'Contents', 'Info.plist'),
  ]);
  execFileSync('/usr/libexec/PlistBuddy', [
    '-c',
    `Set :CFBundleVersion '${versionStr}'`,
    path.join(destAppPath, 'Contents', 'Info.plist'),
  ]);

  const zionBin = path.join(macosDir, 'Zion');
  if (!cachedCompiledZionBin) {
    cachedCompiledZionBin = path.join(tempRoot, 'ZionCompiledBase');
    execFileSync(
      '/usr/bin/swiftc',
      [
        '-O',
        '-target',
        'arm64-apple-macos13.0',
        path.join(REPO_ROOT, 'macos', 'ZionUpdater.swift'),
        path.join(REPO_ROOT, 'macos', 'ZionApp.swift'),
        '-framework',
        'Cocoa',
        '-framework',
        'WebKit',
        '-o',
        cachedCompiledZionBin,
      ],
      { stdio: 'pipe' }
    );
  }
  fs.copyFileSync(cachedCompiledZionBin, zionBin);
  fs.chmodSync(zionBin, 0o755);

  execFileSync('/usr/bin/xattr', ['-cr', destAppPath]);
  execFileSync('/usr/bin/codesign', [
    '--force',
    '--options',
    'runtime',
    '--entitlements',
    ENTITLEMENTS,
    '--sign',
    '-',
    zionBin,
  ]);
  execFileSync('/usr/bin/codesign', [
    '--force',
    '--options',
    'runtime',
    '--entitlements',
    ENTITLEMENTS,
    '--sign',
    '-',
    destAppPath,
  ]);
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', destAppPath]);
}

function readBundleVersion(appPath) {
  return execFileSync(
    '/usr/libexec/PlistBuddy',
    ['-c', 'Print :CFBundleShortVersionString', path.join(appPath, 'Contents', 'Info.plist')],
    { encoding: 'utf8' }
  ).trim();
}

let feedHttpServer = null;
let serverProc = null;

try {
  // 1. Build 4.1.0 installed app in non-admin user directory + 4.1.1 update package
  const installedApp = path.join(userAppsDir, 'Zion.app');
  buildMinimalSignedZionApp(installedApp, '4.1.0');
  assert.equal(readBundleVersion(installedApp), '4.1.0');

  const release411App = path.join(releaseBuildDir, 'Zion.app');
  buildMinimalSignedZionApp(release411App, '4.1.1');
  assert.equal(readBundleVersion(release411App), '4.1.1');

  const zip411Path = path.join(feedDir, 'Zion-4.1.1-macOS.zip');
  execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', release411App, zip411Path]);

  // Also create a 1-byte tampered zip to test EdDSA rejection
  const tamperedZipPath = path.join(feedDir, 'Zion-4.1.1-tampered.zip');
  const tamperedBuf = Buffer.from(fs.readFileSync(zip411Path));
  tamperedBuf[Math.floor(tamperedBuf.length / 2)] ^= 0xff;
  fs.writeFileSync(tamperedZipPath, tamperedBuf);

  // 2. Generate Ed25519 keypair & start local static appcast HTTP server
  const keypair = JSON.parse(
    execFileSync('/usr/bin/swift', [SIGN_SCRIPT, 'keygen'], { encoding: 'utf8' })
  );

  feedHttpServer = http.createServer((req, res) => {
    const cleanUrl = (req.url || '/').split('?')[0];
    const filePath = path.join(feedDir, path.basename(cleanUrl));
    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      res.statusCode = 404;
      res.end('Not Found');
      return;
    }
    res.statusCode = 200;
    res.end(fs.readFileSync(filePath));
  });
  await new Promise((resolve) => feedHttpServer.listen(0, '127.0.0.1', resolve));
  const feedPort = feedHttpServer.address().port;

  const expectedNotes =
    'Beta 4.1.1: Camera-space depth proxy refinement, ProRes 422 animatics, and crowd variance.';
  const appcastXmlPath = path.join(feedDir, 'appcast.xml');
  execFileSync('/usr/bin/swift', [
    SIGN_SCRIPT,
    'appcast',
    '--version',
    '4.1.1',
    '--channel',
    'beta',
    '--url',
    `http://127.0.0.1:${feedPort}/Zion-4.1.1-macOS.zip`,
    '--zip',
    zip411Path,
    '--private-key',
    keypair.privateKeyBase64,
    '--notes',
    expectedNotes,
    '--output',
    appcastXmlPath,
  ]);

  // Write a tampered-url appcast reusing the valid signature over the tampered zip
  const validAppcastXml = fs.readFileSync(appcastXmlPath, 'utf8');
  const tamperedAppcastPath = path.join(feedDir, 'appcast-tampered.xml');
  fs.writeFileSync(
    tamperedAppcastPath,
    validAppcastXml.replace('Zion-4.1.1-macOS.zip', 'Zion-4.1.1-tampered.zip'),
    'utf8'
  );

  const zionExecutable = path.join(installedApp, 'Contents', 'MacOS', 'Zion');
  const feedUrl = `http://127.0.0.1:${feedPort}/appcast.xml`;
  const tamperedFeedUrl = `http://127.0.0.1:${feedPort}/appcast-tampered.xml`;

  // 3. Stable channel must ignore beta item; Beta channel must discover 4.1.1 + release notes!
  const stableRun = await runUpdaterCli(
    zionExecutable,
    [
      '--updater-cli',
      'check',
      '--feed',
      feedUrl,
      '--channel',
      'stable',
      '--public-key',
      keypair.publicKeyBase64,
      '--target-app',
      installedApp,
    ],
    { ZION_APP_SUPPORT_DIR: tempSupport }
  );
  assert.equal(stableRun.status, 0, stableRun.stdout || stableRun.stderr);
  const stableCheck = JSON.parse(stableRun.stdout);
  assert.equal(stableCheck.ok, true);
  assert.equal(stableCheck.updateAvailable, false, 'Stable channel must not pick up beta update');

  const betaRun = await runUpdaterCli(
    zionExecutable,
    [
      '--updater-cli',
      'check',
      '--feed',
      feedUrl,
      '--channel',
      'beta',
      '--public-key',
      keypair.publicKeyBase64,
      '--target-app',
      installedApp,
    ],
    { ZION_APP_SUPPORT_DIR: tempSupport }
  );
  assert.equal(betaRun.status, 0, betaRun.stdout || betaRun.stderr);
  const betaCheck = JSON.parse(betaRun.stdout);
  assert.equal(betaCheck.ok, true);
  assert.equal(betaCheck.updateAvailable, true);
  assert.equal(betaCheck.latestVersion, '4.1.1');
  assert.equal(betaCheck.releaseNotes, expectedNotes);

  // 4. Tampered archive must be rejected by Ed25519 verification before touching 4.1.0
  const tamperRun = await runUpdaterCli(
    zionExecutable,
    [
      '--updater-cli',
      'install',
      '--feed',
      tamperedFeedUrl,
      '--channel',
      'beta',
      '--public-key',
      keypair.publicKeyBase64,
      '--target-app',
      installedApp,
    ],
    { ZION_APP_SUPPORT_DIR: tempSupport }
  );
  assert.notEqual(tamperRun.status, 0, 'Tampered archive must fail with non-zero status');
  const tamperJson = JSON.parse(tamperRun.stdout);
  assert.equal(tamperJson.ok, false);
  assert.ok(/signature|length/i.test(tamperJson.error), `Expected EdDSA error, got: ${tamperJson.error}`);
  assert.equal(readBundleVersion(installedApp), '4.1.0', '4.1.0 app must remain untouched after tamper check');

  // 5. Boot Zion Studio Server and verify active export blocks relaunch/swap!
  const testPort = 18605;
  serverProc = spawn(process.execPath, [SERVER_BUNDLE], {
    cwd: REPO_ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      ZION_APP_SUPPORT_DIR: tempSupport,
      ZION_PROJECTS_DIR: path.join(tempSupport, 'Projects'),
      ZION_SKIP_KEYCHAIN: '1',
      ZION_PORT: String(testPort),
    },
  });

  const rtPath = path.join(tempSupport, 'runtime.json');
  for (let i = 0; i < 40; i++) {
    if (fs.existsSync(rtPath)) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  const rt = JSON.parse(fs.readFileSync(rtPath, 'utf8'));
  const token = fs.readFileSync(path.join(tempSupport, '.api_token'), 'utf8').trim();
  const stateUrl = `http://127.0.0.1:${rt.activePort}/api/agent/state`;
  const lockUrl = `http://127.0.0.1:${rt.activePort}/api/agent/export-lock`;

  const setExportLock = async (active) => {
    const r = await fetch(lockUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Zion-Token': token,
      },
      body: JSON.stringify({ active }),
    });
    assert.equal(r.status, 200);
  };

  await setExportLock(true);

  // 5A. Non-waiting check verifies export blocks immediate swap
  const blockedRun = await runUpdaterCli(
    zionExecutable,
    [
      '--updater-cli',
      'install',
      '--feed',
      feedUrl,
      '--channel',
      'beta',
      '--public-key',
      keypair.publicKeyBase64,
      '--target-app',
      installedApp,
      '--state-url',
      stateUrl,
      '--api-token',
      token,
    ],
    { ZION_APP_SUPPORT_DIR: tempSupport }
  );
  assert.equal(blockedRun.status, 0, blockedRun.stdout || blockedRun.stderr);
  const blockedRes = JSON.parse(blockedRun.stdout);
  assert.equal(blockedRes.installed, false);
  assert.equal(blockedRes.blockedByExport, true);
  assert.equal(readBundleVersion(installedApp), '4.1.0');

  // 5B. User cancellation while waiting for export aborts cleanly without touching 4.1.0
  const cancelFile = path.join(tempRoot, 'cancel-update.flag');
  const cancelProc = spawn(
    zionExecutable,
    [
      '--updater-cli',
      'install',
      '--wait-for-export',
      '--cancel-file',
      cancelFile,
      '--feed',
      feedUrl,
      '--channel',
      'beta',
      '--public-key',
      keypair.publicKeyBase64,
      '--target-app',
      installedApp,
      '--state-url',
      stateUrl,
      '--api-token',
      token,
    ],
    {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ZION_APP_SUPPORT_DIR: tempSupport },
    }
  );
  let cancelStdout = '';
  cancelProc.stdout.on('data', (d) => {
    cancelStdout += d.toString('utf8');
  });
  await new Promise((r) => setTimeout(r, 450));
  assert.equal(readBundleVersion(installedApp), '4.1.0', 'Still 4.1.0 while blocked on export');
  fs.writeFileSync(cancelFile, 'cancel', 'utf8');
  const cancelExit = await new Promise((resolve) => cancelProc.on('close', resolve));
  assert.equal(cancelExit, 2);
  const cancelJson = JSON.parse(cancelStdout.trim());
  assert.equal(cancelJson.cancelledDuringExport, true);
  assert.equal(cancelJson.installed, false);
  assert.equal(readBundleVersion(installedApp), '4.1.0');
  fs.rmSync(cancelFile, { force: true });

  // 5C. Waiting install stays blocked while export runs, then automatically installs 4.1.1 when export finishes!
  const waitProc = spawn(
    zionExecutable,
    [
      '--updater-cli',
      'install',
      '--wait-for-export',
      '--feed',
      feedUrl,
      '--channel',
      'beta',
      '--public-key',
      keypair.publicKeyBase64,
      '--target-app',
      installedApp,
      '--state-url',
      stateUrl,
      '--api-token',
      token,
    ],
    {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ZION_APP_SUPPORT_DIR: tempSupport },
    }
  );
  let waitStdout = '';
  waitProc.stdout.on('data', (d) => {
    waitStdout += d.toString('utf8');
  });

  await new Promise((r) => setTimeout(r, 600));
  assert.equal(
    readBundleVersion(installedApp),
    '4.1.0',
    'Updater must block swap while exportInProgress is true'
  );

  // Finish the export -> updater must unblock and complete atomic swap to 4.1.1!
  await setExportLock(false);
  const waitExit = await new Promise((resolve) => waitProc.on('close', resolve));
  assert.equal(waitExit, 0, `Expected exit 0 after export finished, got ${waitExit}: ${waitStdout}`);
  const installedJson = JSON.parse(waitStdout.trim());
  assert.equal(installedJson.ok, true);
  assert.equal(installedJson.installed, true);
  assert.equal(installedJson.waitedForExport, true);
  assert.equal(installedJson.installedVersion, '4.1.1');

  // Verify upgraded bundle on disk is 4.1.1 and passes strict codesign verification!
  assert.equal(readBundleVersion(installedApp), '4.1.1');
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', installedApp]);

  console.log(
    'PASS tests/a0_5_auto_update.test.mjs — 4.1.0 -> 4.1.1 EdDSA-signed beta appcast upgrade, tamper rejection, user-space zero-admin swap, and mid-export relaunch blocking verified.'
  );
} finally {
  if (serverProc) serverProc.kill('SIGTERM');
  if (feedHttpServer) feedHttpServer.close();
  fs.rmSync(tempRoot, { recursive: true, force: true });
}
