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
const CLI_PATH = path.join(REPO_ROOT, 'cli', 'zion.mjs');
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

function decodeFirstGrayFrame(mp4Path, width, height) {
  const raw = execFileSync(
    FFMPEG,
    [
      '-v',
      'error',
      '-i',
      mp4Path,
      '-vf',
      `scale=${width}:${height}:flags=area,format=gray`,
      '-frames:v',
      '1',
      '-f',
      'rawvideo',
      'pipe:1',
    ],
    { maxBuffer: 32 * 1024 * 1024 }
  );
  return raw.subarray(0, width * height);
}

const tempSupport = fs.mkdtempSync(path.join(os.tmpdir(), 'zion-a01-support-'));
const tempOut = fs.mkdtempSync(path.join(os.tmpdir(), 'zion-a01-out-'));
const testPort = 18510;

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
  // Wait for runtime.json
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

  // Create a dummy user keyframe still for testing firstFrameStillPath
  const userStillPath = path.join(tempOut, 'user_hero_still.png');
  execFileSync(FFMPEG, [
    '-y',
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=c=navy:s=64x64:d=0.1',
    '-frames:v',
    '1',
    userStillPath,
  ]);

  const rpcCalls = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
    {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'zion_build_environment',
        arguments: {
          stageName: 'a01_capsule_fixture',
          aspectRatio: '16:9',
          lighting: 'studio',
          props: [
            {
              id: 'back_wall',
              name: 'Back Wall',
              kind: 'wall',
              position: [0, 0, -9.0],
              scale: [16, 6, 0.4],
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
              id: 'actor_left',
              name: 'Actor Left',
              position: [-1.1, 0, -2.8],
              heightMeters: 1.8,
              pose: 'action',
              prop: 'staff',
            },
            {
              id: 'actor_right',
              name: 'Actor Right',
              position: [1.1, 0, -2.8],
              heightMeters: 1.75,
              pose: 'strike_lunge',
              prop: 'sword',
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
              label: 'Start',
              position: [0, 1.35, 1.4],
              lookAt: [0, 1.0, -2.8],
              focalLengthMm: 35,
              staySec: 0,
              travelSec: 1.0,
            },
            {
              label: 'End',
              position: [0, 1.35, 1.0],
              lookAt: [0, 1.0, -2.8],
              focalLengthMm: 35,
              staySec: 0,
              travelSec: 0.2,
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
        name: 'zion_export_video',
        arguments: {
          shotName: 'A01_CAPSULE_SHOT',
          controlPack: 'camera_space',
          outputDir: tempOut,
          fps: 24,
          resolution: '720p',
          generationPrompt: 'Two leads face off in an empty hall.',
        },
      },
    },
    {
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: {
        name: 'zion_export_video',
        arguments: {
          shotName: 'A01_WITH_STILL',
          controlPack: 'camera_space',
          actorProxy: 'capsule',
          firstFrameStillPath: userStillPath,
          outputDir: tempOut,
          fps: 24,
          resolution: '720p',
        },
      },
    },
  ];

  const responses = await callMcpBatch(rpcCalls, env);
  const expCapsule = JSON.parse(responses.get(5).result.content[0].text);
  assert.equal(expCapsule.ok, true);
  assert.equal(expCapsule.packMode, 'camera_space');
  assert.equal(expCapsule.actorProxy, 'capsule');

  // 1. Exact file list in A01_CAPSULE_SHOT (no clay MP4, no skeleton, no lineart, no clay PNGs!)
  const capsuleFiles = fs.readdirSync(path.join(tempOut, 'A01_CAPSULE_SHOT')).sort();
  assert.deepEqual(
    capsuleFiles,
    ['camera_data.json', 'control_depth.mp4', 'prompt.txt', 'references', 'zion_clip.json'],
    `Unexpected file list in camera_space folder: ${JSON.stringify(capsuleFiles)}`
  );

  const manifest = JSON.parse(
    fs.readFileSync(path.join(tempOut, 'A01_CAPSULE_SHOT', 'zion_clip.json'), 'utf8')
  );
  assert.equal(manifest.firstFramePngPath, null);
  assert.equal(manifest.lastFramePngPath, null);
  assert.equal(manifest.firstLastFrameSource, 'omitted_no_user_still');
  assert.ok(manifest.framesNote.includes('omitted'));

  // 2. Verify CLI `control-pack camera_space --actor-proxy none` exports set-only depth
  const cliOutRaw = execFileSync(
    process.execPath,
    [
      CLI_PATH,
      'control-pack',
      'camera_space',
      '--actor-proxy',
      'none',
      '--name',
      'A01_NONE_SHOT',
      '--out',
      tempOut,
    ],
    { encoding: 'utf8', env: { ...process.env, ...env } }
  );
  const cliParsed = JSON.parse(cliOutRaw);
  assert.equal(cliParsed.actorProxy, 'none');
  const noneFiles = fs.readdirSync(path.join(tempOut, 'A01_NONE_SHOT')).sort();
  assert.deepEqual(noneFiles, [
    'camera_data.json',
    'control_depth.mp4',
    'prompt.txt',
    'references',
    'zion_clip.json',
  ]);

  // 3. Verify capsule screen [u, v] matches camera_data.json projected [u, v] within 2% of frame width!
  const camData = JSON.parse(
    fs.readFileSync(path.join(tempOut, 'A01_CAPSULE_SHOT', 'camera_data.json'), 'utf8')
  );
  assert.equal(camData.schema, 'zion.camera_control.v3');
  const frame0Tracks = camData.frames[0].actorPointTracks2D;
  assert.equal(frame0Tracks.length, 2, 'camera_data.json must keep 2D actor trajectories');

  const W = 320;
  const H = 180;
  const fCaps = decodeFirstGrayFrame(
    path.join(tempOut, 'A01_CAPSULE_SHOT', 'control_depth.mp4'),
    W,
    H
  );
  const fNone = decodeFirstGrayFrame(
    path.join(tempOut, 'A01_NONE_SHOT', 'control_depth.mp4'),
    W,
    H
  );

  // Subtract set-only depth from capsule depth: foreground capsules stand out cleanly!
  // Use binary mask (diff > 6) so upper-body vs floor background depth contrast doesn't bias centroid.
  let leftSumU = 0,
    leftSumV = 0,
    leftCount = 0;
  let rightSumU = 0,
    rightSumV = 0,
    rightCount = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const diff = fCaps[y * W + x] - fNone[y * W + x];
      if (diff > 6) {
        const u = (x + 0.5) / W;
        const v = (y + 0.5) / H;
        if (u < 0.5) {
          leftSumU += u;
          leftSumV += v;
          leftCount++;
        } else {
          rightSumU += u;
          rightSumV += v;
          rightCount++;
        }
      }
    }
  }

  assert.ok(leftCount > 150 && rightCount > 150, 'Expected clear capsule silhouettes in depth pass vs set-only pass');
  const measLeftU = leftSumU / leftCount;
  const measLeftV = leftSumV / leftCount;
  const measRightU = rightSumU / rightCount;
  const measRightV = rightSumV / rightCount;

  const leftTrack = frame0Tracks.find((t) => t.actorId === 'actor_left').points.center;
  const rightTrack = frame0Tracks.find((t) => t.actorId === 'actor_right').points.center;

  // Check horizontal & vertical position against camera_data.json within 2% of frame width (0.02 * W = 6.4px -> 0.0356 in v for 16:9)
  const tolU = 0.02;
  const tolV = (0.02 * W) / H + 0.02;
  assert.ok(
    Math.abs(measLeftU - leftTrack.u) <= tolU,
    `Left capsule u=${measLeftU.toFixed(4)} must match camera_data.json u=${leftTrack.u} within 2%`
  );
  assert.ok(
    Math.abs(measRightU - rightTrack.u) <= tolU,
    `Right capsule u=${measRightU.toFixed(4)} must match camera_data.json u=${rightTrack.u} within 2%`
  );
  assert.ok(
    Math.abs(measLeftV - leftTrack.v) <= tolV && Math.abs(measRightV - rightTrack.v) <= tolV,
    `Capsule vertical center (${measLeftV.toFixed(3)}, ${measRightV.toFixed(3)}) must align with camera_data.json (${leftTrack.v}, ${rightTrack.v})`
  );

  // 4. Verify user-supplied firstFrameStillPath is copied cleanly when provided
  const stillFiles = fs.readdirSync(path.join(tempOut, 'A01_WITH_STILL')).sort();
  assert.ok(stillFiles.includes('first_frame.png'), 'User still must be bundled as first_frame.png');
  assert.ok(!stillFiles.includes('last_frame.png'), 'Unsupplied last_frame.png must remain omitted');

  console.log(
    `✅ A0.1 Camera & Space Pack tests PASSED! (Left Δu=${(Math.abs(measLeftU - leftTrack.u) * 100).toFixed(2)}%, Right Δu=${(Math.abs(measRightU - rightTrack.u) * 100).toFixed(2)}%)`
  );
} finally {
  serverProc.kill('SIGTERM');
  fs.rmSync(tempSupport, { recursive: true, force: true });
  fs.rmSync(tempOut, { recursive: true, force: true });
}
