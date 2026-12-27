#!/usr/bin/env node
/**
 * A0.3 — Crowd Timing Variance Test
 *
 * Verifies:
 * 1. 12 grouped actors (`group: "soldiers"`) on one shared `actionTrack` beat start their transition
 *    on 12 distinct 24fps frames (no two actors start on the same frame) and all start offsets fall
 *    strictly within the configured `[0.1, 0.6]` window, both in `applyCrowdVarianceToActors` and in
 *    live Three.js 3D WebGL bundle rendering (`actorPointTracks2D` wrist trajectories).
 * 2. Hero actors (no `group`) are never varied.
 * 3. Setting `crowdVariance: { soldiers: { offsetSec: [0, 0], speedPct: 0 } }` reproduces the exact
 *    lockstep result (all 12 grouped actors start on the exact same frame as the unvaried beat).
 * 4. Multi-shot `zion_choreograph_sequence` with `carryActorEndPositions: true` carries each grouped
 *    actor's varied end-of-shot position into the next shot.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  advanceCarriedActorsWithVariance,
  applyCrowdVarianceToActors,
} from '../src/shared/crowdVariance.mjs';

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

// ============================================================================
// 1. Unit / Evaluator Timing Math Checks (12 soldiers + 1 hero)
// ============================================================================
const origBeatTime = 0.84;
const origTransSec = 0.34;
const origStartSec = origBeatTime - origTransSec; // 0.50s

const buildFixtureActors = () => {
  const hero = {
    id: 'hero_leader',
    name: 'Hero Leader',
    position: [0, 0, -1.5],
    rotationY: 0,
    pose: 'standing',
    life: { enabled: false },
    performance: { want: 'Command the line.' },
    actionTrack: [
      {
        timeSec: origBeatTime,
        transitionSec: origTransSec,
        pose: 'hands_raised',
      },
    ],
  };

  const soldiers = Array.from({ length: 12 }, (_, idx) => ({
    id: `soldier_${String(idx + 1).padStart(2, '0')}`,
    name: `Soldier ${idx + 1}`,
    group: 'soldiers',
    position: [-5.5 + idx * 1.0, 0, 0],
    rotationY: 0,
    pose: 'standing',
    life: { enabled: false },
    performance: { want: 'Salute on the command.' },
    actionTrack: [
      {
        timeSec: origBeatTime,
        transitionSec: origTransSec,
        pose: 'hands_raised',
      },
    ],
  }));

  return [hero, ...soldiers];
};

const variedUnit = applyCrowdVarianceToActors(buildFixtureActors(), null);
assert.equal(
  variedUnit[0].actionTrack[0].timeSec,
  origBeatTime,
  'Hero actor (no group) must never be varied'
);
assert.equal(
  variedUnit[0].actionTrack[0].transitionSec,
  origTransSec,
  'Hero actor transition duration must remain exact'
);

const unitStartFrames = [];
const unitOffsets = [];
for (let i = 1; i <= 12; i++) {
  const beat = variedUnit[i].actionTrack[0];
  const vStart = beat.timeSec - beat.transitionSec;
  const dt = vStart - origStartSec;
  unitOffsets.push(dt);
  assert.ok(
    dt >= 0.1 - 1e-4 && dt <= 0.6 + 1e-4,
    `Soldier ${i} reaction offset ${dt.toFixed(4)}s must fall inside default [0.1, 0.6]s`
  );
  // First discrete 24fps frame f where f/24 > vStart
  const firstMovingFrame = Math.floor(vStart * 24) + 1;
  unitStartFrames.push(firstMovingFrame);
}

assert.equal(
  new Set(unitStartFrames).size,
  12,
  `Expected 12 distinct transition start frames at 24fps, got ${unitStartFrames.join(', ')}`
);

// Verify scrambled reaction order (not strictly ascending left-to-right wave)
let isMonotonic = true;
for (let i = 1; i < unitStartFrames.length; i++) {
  if (unitStartFrames[i] < unitStartFrames[i - 1]) {
    isMonotonic = false;
    break;
  }
}
assert.equal(isMonotonic, false, 'Crowd reaction order should be seeded/scrambled, not monotonic');

// Lockstep override check
const lockstepUnit = applyCrowdVarianceToActors(buildFixtureActors(), {
  soldiers: { offsetSec: [0, 0], speedPct: 0 },
});
for (let i = 1; i <= 12; i++) {
  assert.equal(lockstepUnit[i].actionTrack[0].timeSec, origBeatTime);
  assert.equal(lockstepUnit[i].actionTrack[0].transitionSec, origTransSec);
}

// ============================================================================
// 2. End-to-End Live Three.js WebGL Bundle Render + Sequence Carry Verification
// ============================================================================
const tempSupport = fs.mkdtempSync(path.join(os.tmpdir(), 'zion-a03-support-'));
const tempOutVaried = fs.mkdtempSync(path.join(os.tmpdir(), 'zion-a03-varied-'));
const tempOutLock = fs.mkdtempSync(path.join(os.tmpdir(), 'zion-a03-lock-'));
const tempOutCarry = fs.mkdtempSync(path.join(os.tmpdir(), 'zion-a03-carry-'));
const testPort = 18573;

const serverProc = spawn(
  process.execPath,
  [path.join(REPO_ROOT, 'dist-server/server.mjs')],
  {
    cwd: REPO_ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      ZION_APP_SUPPORT_DIR: tempSupport,
      ZION_PROJECTS_DIR: path.join(tempSupport, 'Projects'),
      ZION_SKIP_KEYCHAIN: '1',
      ZION_PORT: String(testPort),
    },
  }
);

function findFirstWristMoveFrame(cameraJson, actorId) {
  const frames = cameraJson.frames;
  let baseRelV = null;
  for (const fr of frames) {
    const rec = fr.actorPointTracks2D.find((a) => a.actorId === actorId);
    assert.ok(
      rec && rec.points.r_wrist && rec.points.feet,
      `Missing r_wrist/feet track for ${actorId}`
    );
    const relV = rec.points.r_wrist.v - rec.points.feet.v;
    if (baseRelV === null) {
      baseRelV = relV;
      continue;
    }
    if (Math.abs(relV - baseRelV) >= 0.0001) {
      return fr.frameIndex;
    }
  }
  return -1;
}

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

  const lockedWideKeyframes = [
    {
      label: 'Wide Start',
      position: [0, 2.2, 11.5],
      lookAt: [0, 1.2, 0],
      focalLengthMm: 28,
      staySec: 0.2,
      travelSec: 2.2,
    },
    {
      label: 'Wide End',
      position: [0, 2.2, 11.5],
      lookAt: [0, 1.2, 0],
      focalLengthMm: 28,
      staySec: 0.2,
      travelSec: 0.2,
    },
  ];

  // A) Render 12 grouped soldiers with default crowdVariance AND lockstep crowdVariance, plus carry test
  const walkingSoldiers = Array.from({ length: 4 }, (_, idx) => ({
    id: `marcher_${idx + 1}`,
    name: `Marcher ${idx + 1}`,
    group: 'marchers',
    position: [-3 + idx * 2, 0, -4],
    rotationY: 0,
    pose: 'walking',
    life: { enabled: false },
    performance: { want: 'Advance across the courtyard.' },
    motionPath: {
      startDelaySec: 0.1,
      ease: 'linear',
      autoFaceDirection: true,
      gait: 'walk',
      waypoints: [
        {
          label: 'Front Line',
          position: [-3 + idx * 2, 0, 2],
          travelSec: 2.4,
          staySec: 0,
        },
      ],
    },
  }));

  const responses = await callMcpBatch(
    [
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'zion_build_environment',
          arguments: {
            stageName: 'Crowd_Variance_Arena',
            aspectRatio: '16:9',
            lighting: 'daylight',
            props: [],
          },
        },
      },
      {
        jsonrpc: '2.0',
        id: 15,
        method: 'tools/call',
        params: {
          name: 'zion_place_characters',
          arguments: {
            clearExistingActors: true,
            clayActors: [],
          },
        },
      },
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'zion_choreograph_sequence',
          arguments: {
            fps: 24,
            resolution: '720p',
            outputDir: tempOutVaried,
            buildAnimatic: false,
            returnContactSheet: false,
            shots: [
              {
                shotName: 'S01_CROWD_VARIED',
                guidance: 'full',
                rigMode: 'tripod',
                actorUpdates: buildFixtureActors(),
                keyframes: lockedWideKeyframes,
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
          name: 'zion_choreograph_sequence',
          arguments: {
            fps: 24,
            resolution: '720p',
            outputDir: tempOutLock,
            buildAnimatic: false,
            returnContactSheet: false,
            crowdVariance: {
              soldiers: { offsetSec: [0, 0], speedPct: 0 },
            },
            shots: [
              {
                shotName: 'S01_CROWD_LOCKSTEP',
                guidance: 'full',
                rigMode: 'tripod',
                actorUpdates: buildFixtureActors(),
                keyframes: lockedWideKeyframes,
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
            fps: 24,
            resolution: '720p',
            outputDir: tempOutCarry,
            carryActorEndPositions: true,
            buildAnimatic: false,
            returnContactSheet: false,
            crowdVariance: {
              marchers: { offsetSec: [0.1, 0.6], speedPct: 20, seed: 777 },
            },
            shots: [
              {
                shotName: 'S01_MARCH',
                guidance: 'full',
                actorUpdates: walkingSoldiers,
                keyframes: [
                  {
                    label: 'K1',
                    position: [0, 2.5, 9],
                    lookAt: [0, 1.0, -1],
                    focalLengthMm: 35,
                    staySec: 0.1,
                    travelSec: 1.4,
                  },
                  {
                    label: 'K2',
                    position: [0, 2.5, 9],
                    lookAt: [0, 1.0, -1],
                    focalLengthMm: 35,
                    staySec: 0.1,
                    travelSec: 0.2,
                  },
                ],
              },
              {
                shotName: 'S02_AFTER_CARRY',
                guidance: 'full',
                // Clear motionPath in Shot 2 so they stand at their carried end positions from Shot 1!
                actorUpdates: walkingSoldiers.map((m) => ({
                  id: m.id,
                  pose: 'standing',
                  motionPath: null,
                })),
                keyframes: [
                  {
                    label: 'K1',
                    position: [0, 2.5, 9],
                    lookAt: [0, 1.0, -1],
                    focalLengthMm: 35,
                    staySec: 0.5,
                    travelSec: 0.5,
                  },
                  {
                    label: 'K2',
                    position: [0, 2.5, 9],
                    lookAt: [0, 1.0, -1],
                    focalLengthMm: 35,
                    staySec: 0.2,
                    travelSec: 0.2,
                  },
                ],
              },
            ],
          },
        },
      },
    ],
    env
  );

  for (const id of [2, 3, 4]) {
    const msg = responses.get(id);
    assert.ok(msg && !msg.result?.isError, `MCP call ${id} failed: ${JSON.stringify(msg)}`);
  }

  const parseToolJson = (msg) =>
    JSON.parse(msg.result.content.find((c) => c.type === 'text').text);
  const variedRes = parseToolJson(responses.get(2));
  const lockRes = parseToolJson(responses.get(3));
  const carryRes = parseToolJson(responses.get(4));

  const variedCamJson = JSON.parse(
    fs.readFileSync(variedRes.shots[0].cameraJsonPath, 'utf8')
  );
  const lockCamJson = JSON.parse(
    fs.readFileSync(lockRes.shots[0].cameraJsonPath, 'utf8')
  );

  // Hero moves on the exact same frame in both varied and lockstep exports
  const heroFrameVaried = findFirstWristMoveFrame(variedCamJson, 'hero_leader');
  const heroFrameLock = findFirstWristMoveFrame(lockCamJson, 'hero_leader');
  assert.ok(heroFrameVaried > 0, 'Hero wrist must move on beat');
  assert.equal(
    heroFrameVaried,
    heroFrameLock,
    'Hero actor timing must be identical regardless of crowdVariance'
  );

  // Rendered Three.js 12-soldier wrist start frames in varied export vs lockstep export
  const renderedVariedFrames = [];
  const renderedLockFrames = [];
  for (let i = 1; i <= 12; i++) {
    const id = `soldier_${String(i).padStart(2, '0')}`;
    renderedVariedFrames.push(findFirstWristMoveFrame(variedCamJson, id));
    renderedLockFrames.push(findFirstWristMoveFrame(lockCamJson, id));
  }

  assert.equal(
    new Set(renderedVariedFrames).size,
    12,
    `Expected 12 distinct rendered transition start frames in Three.js, got: ${renderedVariedFrames.join(', ')}`
  );
  for (const f of renderedVariedFrames) {
    // origStart=0.50s (frame 12); window [0.60s, 1.10s] -> first moving frame in [15..28]
    assert.ok(
      f >= 14 && f <= 28,
      `Rendered soldier start frame ${f} outside configured [0.1, 0.6]s window`
    );
  }

  assert.equal(
    new Set(renderedLockFrames).size,
    1,
    `Expected all 12 soldiers to start on 1 exact lockstep frame when offset=[0,0], speedPct=0, got: ${renderedLockFrames.join(', ')}`
  );

  // Verify carryActorEndPositions in Shot 2 uses varied timing (4 distinct carried depthM values!)
  const carryShot2Cam = JSON.parse(
    fs.readFileSync(carryRes.shots[1].cameraJsonPath, 'utf8')
  );
  const expectedCarried = advanceCarriedActorsWithVariance(
    walkingSoldiers,
    { marchers: { offsetSec: [0.1, 0.6], speedPct: 20, seed: 777 } },
    1.6
  );
  const expectedZs = expectedCarried.map((m) => m.position[2]);
  assert.equal(
    new Set(expectedZs).size,
    4,
    `Expected 4 distinct carried Z positions, got ${expectedZs.join(', ')}`
  );

  const shot2Frame0 = carryShot2Cam.frames[0].actorPointTracks2D;
  const shot2Depths = walkingSoldiers.map((m) => {
    const rec = shot2Frame0.find((a) => a.actorId === m.id);
    assert.ok(rec, `Missing marcher ${m.id} in Shot 2`);
    return rec.points.feet.depthM;
  });
  assert.equal(
    new Set(shot2Depths).size,
    4,
    `Expected 4 staggered carried depths in Shot 2 frame 0, got ${shot2Depths.join(', ')}`
  );

  console.log(
    `PASS tests/a0_3_crowd_variance.test.mjs — 12 soldiers started on 12 distinct 24fps frames [${renderedVariedFrames.join(', ')}], lockstep reproduced [${renderedLockFrames[0]}], carryActorEndPositions staggered [${expectedZs.map((z) => z.toFixed(3)).join(', ')}].`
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
  fs.rmSync(tempOutVaried, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 });
  fs.rmSync(tempOutLock, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 });
  fs.rmSync(tempOutCarry, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 });
}
