#!/usr/bin/env node
/**
 * M0.5 — Unified 4.1.0 Versioning, Hardened Runtime Signing & Dual DMG Pipeline Test
 *
 * Verifies:
 * 1. Version `4.1.0` matches across `package.json`, `macos/Info.plist`, UI badges, CLI (`--version`),
 *    and MCP (`initialize` `serverInfo.version`).
 * 2. `ZION_ENV=both` builds both Production (`Zion-4.1.0-macOS.dmg`, cream icon, `ai.neomyth.zion`)
 *    and Test (`Zion-4.1.0-Test-macOS.dmg`, orange icon, `ai.neomyth.zion.test`) bundles.
 * 3. Inside-out `codesign --verify --deep --strict` passes on both `.app` bundles, with Hardened Runtime
 *    (`flags=0x10000(runtime)`) enabled on `Contents/MacOS/Zion` and `Contents/MacOS/ZionAVEncoder`,
 *    and minimal documented entitlements (`com.apple.security.network.client` only).
 * 4. `ZION_REQUIRE_NOTARISATION=1` fails fast when Developer ID / notary credentials are absent.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

function sha256(p) {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

// 1. Unified version check
const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
assert.equal(pkg.version, '4.1.0');

const plistRaw = fs.readFileSync(path.join(REPO_ROOT, 'macos', 'Info.plist'), 'utf8');
assert.ok(plistRaw.includes('<string>4.1.0</string>'), 'macos/Info.plist must use 4.1.0');
assert.ok(!plistRaw.includes('2.0.0'), 'macos/Info.plist must not contain legacy 2.0.0');

const appTsx = fs.readFileSync(path.join(REPO_ROOT, 'src', 'App.tsx'), 'utf8');
const hubTsx = fs.readFileSync(
  path.join(REPO_ROOT, 'src', 'components', 'ProjectHubScreen.tsx'),
  'utf8'
);
assert.ok(appTsx.includes('<span className="brand-tag">4.1.0</span>'));
assert.ok(hubTsx.includes('<span className="hub-version-tag">4.1.0</span>'));

const cliVer = execFileSync(
  process.execPath,
  [path.join(REPO_ROOT, 'cli', 'zion.mjs'), '--version'],
  { encoding: 'utf8' }
).trim();
assert.equal(cliVer, '4.1.0');

// Check MCP initialize version
const mcpVer = await new Promise((resolve, reject) => {
  const child = spawn(process.execPath, [path.join(REPO_ROOT, 'mcp', 'zion-mcp-server.mjs')], {
    cwd: REPO_ROOT,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d) => {
    const line = d.toString('utf8').trim().split('\n')[0];
    if (line) {
      const msg = JSON.parse(line);
      child.kill('SIGTERM');
      resolve(msg.result.serverInfo.version);
    }
  });
  child.on('error', reject);
  child.stdin.write(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } },
    }) + '\n'
  );
});
assert.equal(mcpVer, '4.1.0');

// 2. Guardrail check: ZION_REQUIRE_NOTARISATION=1 must refuse un-notarised release when credentials missing
const failCheck = spawnSync(
  '/bin/zsh',
  [path.join(REPO_ROOT, 'scripts', 'build-macos-dmg.sh')],
  {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    env: {
      ...process.env,
      ZION_SKIP_WEB_BUILD: '1',
      ZION_DEVELOPER_ID: '-',
      ZION_REQUIRE_NOTARISATION: '1',
    },
  }
);
assert.notEqual(
  failCheck.status,
  0,
  'build-macos-dmg.sh must refuse to pass when ZION_REQUIRE_NOTARISATION=1 has no Developer ID'
);

// 3. Build BOTH Production & Test targets via single pipeline (`ZION_ENV=both`)
const buildOut = execFileSync(
  '/bin/zsh',
  [path.join(REPO_ROOT, 'scripts', 'build-macos-dmg.sh')],
  {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    env: {
      ...process.env,
      ZION_ENV: 'both',
      ZION_SKIP_WEB_BUILD: '1',
    },
  }
);
assert.ok(
  buildOut.includes('Test build intentionally not notarised'),
  'Test target must explicitly skip notarisation'
);

const prodDmg = path.join(REPO_ROOT, 'Zion-4.1.0-macOS.dmg');
const testDmg = path.join(REPO_ROOT, 'Zion-4.1.0-Test-macOS.dmg');
const prodApp = path.join(REPO_ROOT, 'Zion.app');
const testApp = path.join(REPO_ROOT, 'Zion Test.app');

assert.ok(fs.existsSync(prodDmg), 'Production DMG Zion-4.1.0-macOS.dmg must exist');
assert.ok(fs.existsSync(testDmg), 'Test DMG Zion-4.1.0-Test-macOS.dmg must exist');
assert.ok(fs.existsSync(prodApp), 'Zion.app must exist');
assert.ok(fs.existsSync(testApp), 'Zion Test.app must exist');

// Verify distinct Production (cream Z) vs Test (orange Z) icons
assert.equal(
  sha256(path.join(prodApp, 'Contents', 'Resources', 'AppIcon.icns')),
  sha256(path.join(REPO_ROOT, 'macos', 'icons', 'AppIcon-Production.icns')),
  'Production app must bundle cream AppIcon-Production.icns'
);
assert.equal(
  sha256(path.join(testApp, 'Contents', 'Resources', 'AppIcon.icns')),
  sha256(path.join(REPO_ROOT, 'macos', 'icons', 'AppIcon-Test.icns')),
  'Test app must bundle orange AppIcon-Test.icns'
);

// Verify Info.plist versions & bundle IDs
const readPlistKey = (plistPath, key) =>
  execFileSync('/usr/libexec/PlistBuddy', ['-c', `Print :${key}`, plistPath], {
    encoding: 'utf8',
  }).trim();

assert.equal(readPlistKey(path.join(prodApp, 'Contents', 'Info.plist'), 'CFBundleShortVersionString'), '4.1.0');
assert.equal(readPlistKey(path.join(prodApp, 'Contents', 'Info.plist'), 'CFBundleIdentifier'), 'ai.neomyth.zion');
assert.equal(readPlistKey(path.join(testApp, 'Contents', 'Info.plist'), 'CFBundleShortVersionString'), '4.1.0');
assert.equal(readPlistKey(path.join(testApp, 'Contents', 'Info.plist'), 'CFBundleIdentifier'), 'ai.neomyth.zion.test');

// 4. Verify inside-out codesign, Hardened Runtime flag, and minimal entitlements on both executables
for (const appDir of [prodApp, testApp]) {
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', appDir]);

  for (const binRel of ['Contents/MacOS/Zion', 'Contents/MacOS/ZionAVEncoder']) {
    const binAbs = path.join(appDir, binRel);
    assert.ok(fs.existsSync(binAbs), `Missing executable ${binAbs}`);

    const dv = spawnSync('/usr/bin/codesign', ['-dv', '--verbose=2', binAbs], {
      encoding: 'utf8',
    });
    const sigInfo = `${dv.stdout}\n${dv.stderr}`;
    assert.ok(
      sigInfo.includes('runtime'),
      `Expected Hardened Runtime flag on ${binRel}, got:\n${sigInfo}`
    );

    const ent = spawnSync('/usr/bin/codesign', ['-d', '--entitlements', ':-', binAbs], {
      encoding: 'utf8',
    });
    const entXml = `${ent.stdout}\n${ent.stderr}`;
    assert.ok(
      entXml.includes('com.apple.security.network.client'),
      `Expected minimal network.client entitlement on ${binRel}`
    );
    assert.ok(
      !entXml.includes('disable-library-validation') &&
        !entXml.includes('allow-unsigned-executable-memory'),
      `Forbidden broad runtime exception found on ${binRel}:\n${entXml}`
    );
  }
}

console.log(
  'PASS tests/m0_5_packaging.test.mjs — Unified 4.1.0 version, Hardened Runtime + minimal entitlements, and dual Production/Test DMG pipeline verified.'
);
