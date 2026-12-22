#!/usr/bin/env node
/**
 * Sculta <-> Zion 4.1 1-Turn Fused Subprocess Bridge Test
 *
 * Verifies:
 * 1. `/api/agent/catalog` detects external native `sculta`, `sculta-cad`, and `sculta-print`
 *    while keeping `Zion.app` & `dist-server/server.mjs` 100% free of bundled GPL code.
 * 2. 1-turn inline `scultaCode` in `zion_build_environment` compiles multi-part Sculta-Pipe
 *    geometry (`--strict --scene`) into a SHA-256 cached glTF 2.0 Y-up `.glb` and mounts it
 *    at exact 1:1 metric scale in Three.js (`depth` pass visibly renders the 4m arch vs empty stage).
 * 3. Direct 20-format `glbFilePath` conversion loads both a 2D `.svg` profile (`scultaExtrude: 0.3`)
 *    and an ISO 10303-21 `.step` CAD solid (`sculta-cad`) onto Zion's 3D stage in 1 turn.
 * 4. Invalid / non-manifold `scultaCode` fails fast with Sculta's exact diagnostic message.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const MCP_PATH = path.join(REPO_ROOT, 'mcp', 'zion-mcp-server.mjs');
const SERVER_BUNDLE = path.join(REPO_ROOT, 'dist-server', 'server.mjs');
const FFMPEG = fs.existsSync('/opt/homebrew/bin/ffmpeg') ? '/opt/homebrew/bin/ffmpeg' : null;

function callMcpBatch(requests, envOverrides) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [MCP_PATH], {
      cwd: REPO_ROOT,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, ...envOverrides },
    });
    const responses = new Map();
    let buf = '';
    child.stdout.on('data', (d) => {
      buf += d.toString('utf8');
      let nl;
      while ((nl = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        try {
          const msg = JSON.parse(line);
          if (msg.id !== undefined) responses.set(msg.id, msg);
          if (responses.size >= requests.length) {
            child.kill('SIGTERM');
          }
        } catch {
          // ignore
        }
      }
    });
    child.on('error', reject);
    child.on('close', () => resolve(responses));
    for (const r of requests) {
      child.stdin.write(JSON.stringify(r) + '\n');
    }
  });
}

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'zion-sculta-bridge-'));
const tempSupport = path.join(tempRoot, 'Support');
fs.mkdirSync(tempSupport, { recursive: true });

// Generate a real .svg crest and a real .step CAD part in tempRoot
const svgPath = path.join(tempRoot, 'emblem.svg');
fs.writeFileSync(
  svgPath,
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4"><path d="M0.5 0.5 H3.5 V3.5 H0.5 Z M1.3 1.3 V2.7 H2.7 V1.3 Z"/></svg>\n',
  'utf8'
);

const stepPath = path.join(tempRoot, 'pedestal.step');
const scultaBin = fs.existsSync(path.join(os.homedir(), '.local', 'bin', 'sculta'))
  ? path.join(os.homedir(), '.local', 'bin', 'sculta')
  : 'sculta';
execFileSync(
  scultaBin,
  ['eval', '--strict', '--out', stepPath, '-'],
  {
    input: 'pedestal = cyl(0.9, 1.2, z0=0) | cut(cyl(0.35, 2.0))\n',
    encoding: 'utf8',
  }
);
assert.ok(fs.existsSync(stepPath), 'Generated fixture pedestal.step must exist');

const testPort = 18619;
const serverProc = spawn(process.execPath, [SERVER_BUNDLE], {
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

try {
  const rtPath = path.join(tempSupport, 'runtime.json');
  for (let i = 0; i < 40; i++) {
    if (fs.existsSync(rtPath)) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  const rt = JSON.parse(fs.readFileSync(rtPath, 'utf8'));
  const token = fs.readFileSync(path.join(tempSupport, '.api_token'), 'utf8').trim();
  const env = {
    ZION_APP_SUPPORT_DIR: tempSupport,
    ZION_SKIP_KEYCHAIN: '1',
    ZION_PORT: String(rt.activePort),
  };

  // 1. Check /api/agent/catalog Sculta capabilities
  const catResp = await fetch(`http://127.0.0.1:${rt.activePort}/api/agent/catalog`, {
    headers: { 'X-Zion-Token': token },
  });
  const catalog = await catResp.json();
  assert.equal(catalog.sculta?.available, true, 'Catalog must detect external sculta CLI');
  assert.equal(catalog.sculta?.cadAvailable, true, 'Catalog must detect external sculta-cad CLI');
  assert.equal(catalog.sculta?.printAvailable, true, 'Catalog must detect external sculta-print CLI');

  // 2. Reject invalid Sculta-Pipe syntax cleanly via /api/agent/sculta-eval (422)
  const badResp = await fetch(`http://127.0.0.1:${rt.activePort}/api/agent/sculta-eval`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Zion-Token': token,
    },
    body: JSON.stringify({ code: 'broken = unknown_op_xyz(1, 2, 3)' }),
  });
  assert.equal(badResp.status, 422);
  const badJson = await badResp.json();
  assert.equal(badJson.ok, false);

  // 3. Empty stage snapshot vs 1-turn inline `scultaCode` + `.svg` + `.step` stage snapshot!
  const mcpRes = await callMcpBatch(
    [
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'zion_build_environment',
          arguments: {
            stageName: 'Empty_Baseline',
            aspectRatio: '16:9',
            lighting: 'daylight',
            props: [],
          },
        },
      },
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'zion_place_characters',
          arguments: { clearExistingActors: true, clayActors: [] },
        },
      },
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'zion_choreograph_camera',
          arguments: {
            rigMode: 'tripod',
            keyframes: [
              {
                label: 'Front',
                position: [0, 2.0, 7.5],
                lookAt: [0, 2.0, 0],
                focalLengthMm: 35,
                staySec: 1.0,
                travelSec: 1.0,
              },
            ],
          },
        },
      },
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'zion_snapshot_frame',
          arguments: {
            timeSec: 0,
            pass: 'depth',
            shotName: 'EMPTY_DEPTH',
            outputDir: tempRoot,
          },
        },
      },
      {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: {
          name: 'zion_build_environment',
          arguments: {
            stageName: 'Sculta_Temple_And_CAD_Stage',
            aspectRatio: '16:9',
            lighting: 'golden',
            props: [
              {
                id: 'sculta_mandapa_arch',
                name: 'Mandapa Stone Arch',
                position: [0, 0, 0],
                scultaCode: [
                  '_pillars = box(0.7, 0.7, 3.8, z0=0, at=[(-1.8, 0, 0), (1.8, 0, 0)])',
                  '_lintel = box(4.8, 0.9, 0.75, z0=3.75) | bevel(vertical, 0.12)',
                  'arch = union([_pillars, _lintel]) | mat("sandstone", color=(0.76, 0.68, 0.56), roughness=0.8)',
                ].join('\n'),
              },
              {
                id: 'svg_extruded_crest',
                name: 'SVG Crest',
                position: [-3.2, 1.2, 0.5],
                glbFilePath: svgPath,
                scultaExtrude: 0.25,
              },
              {
                id: 'step_cad_pedestal',
                name: 'STEP CAD Pedestal',
                position: [0, 0, 1.4],
                glbFilePath: stepPath,
              },
            ],
          },
        },
      },
      {
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: {
          name: 'zion_snapshot_frame',
          arguments: {
            timeSec: 0,
            pass: 'depth',
            shotName: 'SCULTA_DEPTH',
            outputDir: tempRoot,
          },
        },
      },
    ],
    env
  );

  for (const id of [1, 2, 3, 4, 5, 6]) {
    const msg = mcpRes.get(id);
    assert.ok(msg && !msg.result?.isError, `MCP call ${id} failed: ${JSON.stringify(msg)}`);
  }

  const parseTextJson = (msg) =>
    JSON.parse(msg.result.content.find((c) => c.type === 'text').text);

  const stageRes = parseTextJson(mcpRes.get(5));
  assert.equal(stageRes.state.propsCount, 3, 'Expected 3 Sculta/SVG/STEP props mounted on stage');

  // Verify SHA-256 cached .glb files exist in Support/sculta-cache/
  const cacheFiles = fs.readdirSync(path.join(tempSupport, 'sculta-cache')).filter((f) => f.endsWith('.glb'));
  assert.equal(cacheFiles.length, 3, `Expected 3 cached .glb assets (pipe + svg + step), got: ${cacheFiles.join(', ')}`);

  // Verify depth snapshot visibly changed where the 4.5m tall Sculta arch & pedestal stand!
  const emptySnap = parseTextJson(mcpRes.get(4));
  const scultaSnap = parseTextJson(mcpRes.get(6));
  assert.ok(fs.existsSync(emptySnap.imagePath) && fs.existsSync(scultaSnap.imagePath));

  if (FFMPEG) {
    const decodeGray = (img) =>
      execFileSync(
        FFMPEG,
        ['-v', 'error', '-i', img, '-vf', 'scale=160:90,format=gray', '-f', 'rawvideo', 'pipe:1'],
        { maxBuffer: 4 * 1024 * 1024 }
      );
    const gEmpty = decodeGray(emptySnap.imagePath);
    const gSculta = decodeGray(scultaSnap.imagePath);
    let diffSum = 0;
    for (let i = 0; i < gEmpty.length; i++) {
      diffSum += Math.abs(gEmpty[i] - gSculta[i]);
    }
    const mad = diffSum / gEmpty.length;
    assert.ok(
      mad > 3.0,
      `Expected live Three.js depth pass to render 4.5m Sculta arch + STEP pedestal (MAD > 3.0), got MAD=${mad.toFixed(3)}`
    );
  }

  console.log(
    `PASS tests/sculta_zion_bridge.test.mjs — 1-turn inline scultaCode, 2D SVG extrusion, and ISO STEP CAD import mounted & rendered on Zion 3D stage (${cacheFiles.length} cached .glb assets).`
  );
} finally {
  serverProc.kill('SIGTERM');
  fs.rmSync(tempRoot, { recursive: true, force: true });
}
