#!/usr/bin/env node
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const MCP_PATH = path.join(REPO_ROOT, 'mcp', 'zion-mcp-server.mjs');
const FFMPEG = fs.existsSync('/opt/homebrew/bin/ffmpeg') ? '/opt/homebrew/bin/ffmpeg' : 'ffmpeg';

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

function decodeGrayFrames(mp4Path, width, height) {
  const raw = execFileSync(
    FFMPEG,
    [
      '-v',
      'error',
      '-i',
      mp4Path,
      '-vf',
      `scale=${width}:${height}:flags=area,format=gray`,
      '-f',
      'rawvideo',
      'pipe:1',
    ],
    { maxBuffer: 64 * 1024 * 1024 }
  );
  const n = width * height;
  const count = Math.floor(raw.length / n);
  const out = [];
  for (let i = 0; i < count; i++) out.push(raw.subarray(i * n, (i + 1) * n));
  return out;
}

function frameMad(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
  return s / a.length;
}

const tempSupport = fs.mkdtempSync(path.join(os.tmpdir(), 'zion-a02-support-'));
const tempOut = fs.mkdtempSync(path.join(os.tmpdir(), 'zion-a02-out-'));
const testPort = 18560;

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

  const makeSequenceShot = (seedVal) => ({
    shotName: 'S01_STANDING_HOLD',
    guidance: 'full',
    actorUpdates: [
      {
        id: 'hero_hold',
        name: 'Hero Hold',
        position: [0, 0, 0],
        heightMeters: 1.82,
        pose: 'standing',
        ...(seedVal !== undefined ? { life: { seed: seedVal } } : {}),
        performance: { want: 'Wait silently and listen.' },
      },
    ],
    keyframes: [
      {
        label: 'Locked MS',
        position: [0, 1.48, 1.9],
        lookAt: [0, 1.44, 0],
        focalLengthMm: 50,
        staySec: 4.0,
        travelSec: 0,
      },
    ],
  });

  // Run 1: Export 4.0s standing hold with default life layer (full bundle: clay, depth, skeleton, lineart)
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
            stageName: 'a02_life_hold',
            aspectRatio: '9:16',
            lighting: 'golden',
            props: [
              {
                id: 'wall_bg',
                name: 'Back Wall',
                kind: 'wall',
                position: [0, 0, -4.5],
                scale: [10, 5, 0.4],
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
                id: 'hero_hold',
                name: 'Hero Hold',
                position: [0, 0, 0],
                heightMeters: 1.82,
                pose: 'standing',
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
          name: 'zion_choreograph_sequence',
          arguments: {
            sequenceName: 'A02_LIFE_SEQ',
            outputDir: tempOut,
            returnContactSheet: false,
            buildAnimatic: false,
            shots: [makeSequenceShot(101)],
          },
        },
      },
    ],
    env
  );

  const seqRun1 = JSON.parse(res1.get(4).result.content[0].text);
  assert.equal(seqRun1.renderedShotCount, 1);

  const clayPath = path.join(tempOut, 'S01_STANDING_HOLD', 'control_clay.mp4');
  const skelPath = path.join(tempOut, 'S01_STANDING_HOLD', 'control_skeleton.mp4');
  const depthFullPath = path.join(tempOut, 'S01_STANDING_HOLD', 'control_depth.mp4');
  const camJsonPath = path.join(tempOut, 'S01_STANDING_HOLD', 'camera_data.json');

  const clayBytesRun1 = fs.readFileSync(clayPath);
  const skelBytesRun1 = fs.readFileSync(skelPath);

  // 1. Check 4.0s (96 frames @ 24fps = eight 0.5s windows of 12 frames each):
  //    Every 0.5s window in clay pass must have non-zero chest/head motion!
  const W = 180;
  const H = 320;
  const clayFrames = decodeGrayFrames(clayPath, W, H);
  assert.equal(clayFrames.length, 96, 'Expected 96 frames for 4.0s @ 24fps');

  for (let win = 0; win < 8; win++) {
    const fStart = win * 12;
    const fEnd = fStart + 11;
    let windowMotionSum = 0;
    for (let f = fStart + 1; f <= fEnd; f++) {
      windowMotionSum += frameMad(clayFrames[f - 1], clayFrames[f]);
    }
    // Also compare start vs end of the 0.5s window
    const windowSpanDiff = frameMad(clayFrames[fStart], clayFrames[fEnd]);
    assert.ok(
      windowMotionSum > 0.015 || windowSpanDiff > 0.015,
      `Expected non-zero chest/head life motion in 0.5s window #${win + 1} (${(fStart / 24).toFixed(1)}s–${((fEnd + 1) / 24).toFixed(1)}s), got sum=${windowMotionSum}, span=${windowSpanDiff}`
    );
  }

  // 2. Check skeleton pass keypoints move across the 4s hold!
  const camData1 = JSON.parse(fs.readFileSync(camJsonPath, 'utf8'));
  const nosePts = camData1.frames.map(
    (fr) => fr.actorPointTracks2D[0].points.nose
  );
  const noseRangePx =
    Math.max(...nosePts.map((p) => p.px)) - Math.min(...nosePts.map((p) => p.px));
  const noseRangePy =
    Math.max(...nosePts.map((p) => p.py)) - Math.min(...nosePts.map((p) => p.py));
  assert.ok(
    noseRangePx > 0.4 || noseRangePy > 0.4,
    `Expected OpenPose nose keypoint drift > 0.4px, got dx=${noseRangePx}, dy=${noseRangePy}`
  );
  const skelFrames = decodeGrayFrames(skelPath, W, H);
  let skelTotalDiff = 0;
  for (let f = 1; f < skelFrames.length; f++) {
    skelTotalDiff += frameMad(skelFrames[f - 1], skelFrames[f]);
  }
  assert.ok(skelTotalDiff > 0.05, 'Skeleton pass video must show keypoint drift');

  // 3. Check depth pass: full depth shows only subtle sub-pixel breath; capsule depth shows zero noise!
  const depthFullFrames = decodeGrayFrames(depthFullPath, W, H);
  let maxDepthFrameDiff = 0;
  for (let f = 1; f < depthFullFrames.length; f++) {
    maxDepthFrameDiff = Math.max(
      maxDepthFrameDiff,
      frameMad(depthFullFrames[f - 1], depthFullFrames[f])
    );
  }
  assert.ok(
    maxDepthFrameDiff < 0.35,
    `Depth pass breath should remain subtle/sub-pixel, got maxFrameMad=${maxDepthFrameDiff}`
  );

  // 4. Force re-export with the EXACT SAME seed (101) into a second folder -> must be 100% byte-identical!
  const tempOut2 = fs.mkdtempSync(path.join(os.tmpdir(), 'zion-a02-out2-'));
  try {
    await callMcpBatch(
      [
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
        {
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: {
            name: 'zion_choreograph_sequence',
            arguments: {
              sequenceName: 'A02_LIFE_SEQ',
              outputDir: tempOut2,
              forceRerenderAll: true,
              returnContactSheet: false,
              buildAnimatic: false,
              shots: [makeSequenceShot(101)],
            },
          },
        },
      ],
      env
    );

    const clayBytesRun2 = fs.readFileSync(
      path.join(tempOut2, 'S01_STANDING_HOLD', 'control_clay.mp4')
    );
    const skelBytesRun2 = fs.readFileSync(
      path.join(tempOut2, 'S01_STANDING_HOLD', 'control_skeleton.mp4')
    );
    assert.equal(
      Buffer.compare(clayBytesRun1, clayBytesRun2),
      0,
      'Two clay exports with the same life seed must be 100% byte-identical!'
    );
    assert.equal(
      Buffer.compare(skelBytesRun1, skelBytesRun2),
      0,
      'Two skeleton exports with the same life seed must be 100% byte-identical!'
    );
  } finally {
    fs.rmSync(tempOut2, { recursive: true, force: true });
  }

  // 5. Re-run on tempOut WITHOUT changing seed -> shot cache hit (skippedUnchangedShotCount = 1).
  //    Then change seed (101 -> 909) -> shot cache invalidated (renderedShotCount = 1) and motion differs!
  const resSameSeed = await callMcpBatch(
    [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'zion_choreograph_sequence',
          arguments: {
            sequenceName: 'A02_LIFE_SEQ',
            outputDir: tempOut,
            returnContactSheet: false,
            buildAnimatic: false,
            shots: [makeSequenceShot(101)],
          },
        },
      },
    ],
    env
  );
  const seqSame = JSON.parse(resSameSeed.get(2).result.content[0].text);
  assert.equal(seqSame.skippedUnchangedShotCount, 1, 'Same seed must hit shotlist cache');

  const resNewSeed = await callMcpBatch(
    [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'zion_choreograph_sequence',
          arguments: {
            sequenceName: 'A02_LIFE_SEQ',
            outputDir: tempOut,
            returnContactSheet: false,
            buildAnimatic: false,
            shots: [makeSequenceShot(909)],
          },
        },
      },
    ],
    env
  );
  const seqNew = JSON.parse(resNewSeed.get(2).result.content[0].text);
  assert.equal(
    seqNew.renderedShotCount,
    1,
    'Changing life.seed must invalidate shotlist cache and re-render'
  );
  const clayBytesNewSeed = fs.readFileSync(clayPath);
  assert.notEqual(
    Buffer.compare(clayBytesRun1, clayBytesNewSeed),
    0,
    'Changing life.seed must produce different motion bytes'
  );

  console.log('✅ A0.2 Procedural Life Layer (breath, drift, byte-determinism, seed hash) tests PASSED!');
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
