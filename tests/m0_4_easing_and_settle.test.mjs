#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const MCP_PATH = path.join(REPO_ROOT, 'mcp', 'zion-mcp-server.mjs');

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

const tempSupport = fs.mkdtempSync(path.join(os.tmpdir(), 'zion-m04-support-'));
const tempOut = fs.mkdtempSync(path.join(os.tmpdir(), 'zion-m04-out-'));
const testPort = 18550;

const serverProc = spawn(process.execPath, [path.join(REPO_ROOT, 'dist-server/server.mjs')], {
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
  const env = {
    ZION_APP_SUPPORT_DIR: tempSupport,
    ZION_SKIP_KEYCHAIN: '1',
    ZION_PORT: String(rt.activePort),
  };

  // 1. Walk fixture with NO `ease` field + prop with `ease: "settle"`
  //    Export camera_data.json (24fps, 1.0s = 24 frames) to verify 2D trajectory velocity at both ends is ~0!
  const res1 = await callMcpBatch(
    [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'zion_build_environment',
          arguments: {
            stageName: 'm04_walk_ease_test',
            aspectRatio: '16:9',
            lighting: 'studio',
            props: [
              {
                id: 'back_wall',
                name: 'Back Wall',
                kind: 'wall',
                position: [0, 0, -6],
                scale: [12, 5, 0.4],
              },
            ],
          },
        },
      },
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'zion_place_characters',
          arguments: {
            clearExistingActors: true,
            clayActors: [
              {
                id: 'walker_default',
                name: 'Walker Default',
                position: [-2.0, 0, -2.5],
                heightMeters: 1.8,
                performance: { want: 'Cross the room quietly.' },
                // Notice: NO `ease` specified -> must default to `easeInOut`!
                motionPath: {
                  waypoints: [
                    {
                      label: 'End Mark',
                      position: [2.0, 0, -2.5],
                      travelSec: 1.0,
                      staySec: 0,
                    },
                  ],
                },
              },
              {
                id: 'walker_settle',
                name: 'Walker Settle',
                position: [-2.0, 0, -3.5],
                heightMeters: 1.8,
                performance: { want: 'Plant feet with heavy momentum.' },
                motionPath: {
                  ease: 'settle',
                  waypoints: [
                    {
                      label: 'Settle Mark',
                      position: [2.0, 0, -3.5],
                      travelSec: 1.0,
                      staySec: 0,
                    },
                  ],
                },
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
          name: 'zion_choreograph_camera',
          arguments: {
            keyframes: [
              {
                label: 'Locked Wide',
                position: [0, 1.5, 2.8],
                lookAt: [0, 1.1, -3.0],
                focalLengthMm: 28,
                staySec: 1.0,
                travelSec: 0,
              },
            ],
          },
        },
      },
      {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: {
          name: 'zion_verify_shot_telemetry',
          arguments: { sampleCount: 9 },
        },
      },
      {
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: {
          name: 'zion_export_video',
          arguments: {
            shotName: 'M04_WALK_CHECK',
            controlPack: 'camera_space',
            outputDir: tempOut,
            fps: 24,
            resolution: '720p',
          },
        },
      },
    ],
    env
  );

  const verifyDefault = JSON.parse(res1.get(5).result.content[0].text).report;
  assert.ok(
    !verifyDefault.warningCodes.includes('MECHANICAL_TIMING'),
    `Default easeInOut + settle must NOT trigger MECHANICAL_TIMING, got: ${JSON.stringify(verifyDefault.warnings)}`
  );

  const camJson = JSON.parse(
    fs.readFileSync(path.join(tempOut, 'M04_WALK_CHECK', 'camera_data.json'), 'utf8')
  );
  const frames = camJson.frames;
  assert.ok(frames.length >= 24);

  const getCenterU = (frameIdx, actorId) =>
    frames[frameIdx].actorPointTracks2D.find((t) => t.actorId === actorId).points.center.u;

  // Check zero velocity at start and end vs mid-walk peak velocity on `walker_default` (easeInOut)
  const startStepU = Math.abs(getCenterU(1, 'walker_default') - getCenterU(0, 'walker_default'));
  const midIdx = Math.floor(frames.length / 2);
  const midStepU = Math.abs(
    getCenterU(midIdx, 'walker_default') - getCenterU(midIdx - 1, 'walker_default')
  );
  const endStepU = Math.abs(
    getCenterU(frames.length - 1, 'walker_default') -
      getCenterU(frames.length - 2, 'walker_default')
  );

  assert.ok(
    startStepU < midStepU * 0.15 && endStepU < midStepU * 0.15,
    `Expected near-zero velocity at walk start (${startStepU.toFixed(5)}) & end (${endStepU.toFixed(5)}) vs mid (${midStepU.toFixed(5)})`
  );

  // Check `walker_settle` slight overshoot (<= 5% of total move) before settling to final endU!
  const settleU0 = getCenterU(0, 'walker_settle');
  const settleUEnd = getCenterU(frames.length - 1, 'walker_settle');
  const totalSpanU = settleUEnd - settleU0;
  let maxSettleU = -Infinity;
  for (let f = 0; f < frames.length; f++) {
    maxSettleU = Math.max(maxSettleU, getCenterU(f, 'walker_settle'));
  }
  const overshootPct = ((maxSettleU - settleUEnd) / Math.abs(totalSpanU)) * 100;
  assert.ok(
    overshootPct > 1.0 && overshootPct <= 5.0,
    `Expected settle overshoot in (1%..5%], got ${overshootPct.toFixed(2)}%`
  );

  // 2. Verify constant-velocity 720° turntable spin + linear guard paths triggers MECHANICAL_TIMING!
  const p03S06Path = process.env.ZION_GOLDEN_S06_JSON || '';
  const p03S06 = p03S06Path && fs.existsSync(p03S06Path)
    ? JSON.parse(fs.readFileSync(p03S06Path, 'utf8'))
    : {
        actors: [
          {
            id: 'hero_spinner',
            name: 'Hero Spinner',
            position: [0, 0, 0],
            rotationY: 0,
            actionTrack: [
              { timeSec: 0.35, facingYawDeg: 0 },
              { timeSec: 0.5, facingYawDeg: 120 },
              { timeSec: 0.65, facingYawDeg: 240 },
              { timeSec: 0.8, facingYawDeg: 360 },
              { timeSec: 0.95, facingYawDeg: 480 },
              { timeSec: 1.1, facingYawDeg: 600 },
              { timeSec: 1.25, facingYawDeg: 720 },
            ],
          },
          {
            id: 'linear_guard',
            name: 'Linear Guard',
            position: [4, 0, -3],
            motionPath: {
              ease: 'linear',
              waypoints: [{ position: [6, 0, -5], travelSec: 2.0, staySec: 0 }],
            },
          },
        ],
        keyframes: [
          {
            label: 'S6 Start',
            position: [-2.8, 0.65, 4.7],
            lookAt: [0, 1.2, 0],
            focalLengthMm: 28,
            staySec: 0,
            travelSec: 1.5,
          },
        ],
      };

  const res2 = await callMcpBatch(
    [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'zion_place_characters',
          arguments: {
            clearExistingActors: true,
            clayActors: p03S06.actors,
          },
        },
      },
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'zion_choreograph_camera',
          arguments: {
            keyframes: p03S06.keyframes,
          },
        },
      },
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'zion_verify_shot_telemetry',
          arguments: { sampleCount: 7 },
        },
      },
    ],
    env
  );

  const verifyS06 = JSON.parse(res2.get(4).result.content[0].text).report;
  assert.ok(
    verifyS06.warningCodes.includes('MECHANICAL_TIMING'),
    'P03 Shot 6 setup must trigger MECHANICAL_TIMING warningCode'
  );
  assert.ok(
    verifyS06.warnings.some((w) => w.includes('turntable spin') || w.includes('>360°')),
    `Expected >360° turntable spin MECHANICAL_TIMING warning on P03 Shot 6, got: ${JSON.stringify(verifyS06.warnings)}`
  );
  assert.ok(
    verifyS06.warnings.some((w) => w.includes('motionPath uses linear easing')),
    'Expected linear motionPath MECHANICAL_TIMING warning on P03 Shot 6 soldiers'
  );

  console.log(
    `✅ M0.4 Default EaseInOut, Settle (${overshootPct.toFixed(2)}% overshoot), & P03 Shot 6 MECHANICAL_TIMING tests PASSED!`
  );
} finally {
  serverProc.kill('SIGTERM');
  if (serverProc.exitCode === null) {
    await new Promise((r) => {
      serverProc.once('exit', r);
      setTimeout(r, 1500);
    });
  }
  fs.rmSync(tempSupport, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 });
  fs.rmSync(tempOut, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 });
}
