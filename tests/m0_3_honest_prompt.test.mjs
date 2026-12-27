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

const POSE_ENUMS = [
  'standing',
  'walking',
  'running',
  'seated',
  'action',
  'kneeling',
  'looking_up',
  'draw_weapon',
  'strike_lunge',
  'defend_block',
  'recoil_hit',
  'point_forward',
  'crouch_stealth',
  'hands_raised',
  'kick',
  'throw',
  'fall_back',
  'fall_prone',
  'leap_airborne',
  'roar_chant',
];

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

const tempSupport = fs.mkdtempSync(path.join(os.tmpdir(), 'zion-m03-support-'));
const tempOut = fs.mkdtempSync(path.join(os.tmpdir(), 'zion-m03-out-'));
const testPort = 18540;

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

  // Load external Shot 2 fixture if ZION_GOLDEN_S02_JSON is set, otherwise use embedded coordinates
  const p03S02Path = process.env.ZION_GOLDEN_S02_JSON || '';
  const p03S02 = p03S02Path && fs.existsSync(p03S02Path)
    ? JSON.parse(fs.readFileSync(p03S02Path, 'utf8'))
    : {
        aspectRatio: '9:16',
        actors: [
          {
            id: 'lead_warrior',
            name: 'Warrior',
            position: [0, 0, 0],
            heightMeters: 2.1,
            pose: 'standing',
            actionTrack: [{ timeSec: 0, pose: 'standing', face: { brows: 'determined' } }],
          },
        ],
        keyframes: [
          {
            label: 'M1',
            position: [1.7730625035396375, 1.871652, 1.7631824208421412],
            lookAt: [0, 1.8, 0],
            focalLengthMm: 100,
            staySec: 0,
            travelSec: 0.6,
          },
          {
            label: 'M2',
            position: [1.7730625035396375, 1.871652, 1.7631824208421412],
            lookAt: [0, 1.8, 0],
            focalLengthMm: 100,
            staySec: 0,
            travelSec: 0.2,
          },
        ],
      };

  // Shorten travelSec for fast test render while keeping exact coordinates & focal lengths
  const s02Keyframes = p03S02.keyframes.map((k, idx) => ({
    ...k,
    travelSec: idx === 0 ? 0.5 : 0.2,
  }));

  const userScenePrompt =
    'Torchlit subterranean stone hall, sweat catching warm ember flicker across weathered skin.';
  const userNegPrompt = 'cartoon, waxy skin, studio backdrop, extra fingers';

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
            stageName: 'm03_p03_s02_repro',
            aspectRatio: p03S02.aspectRatio || '9:16',
            lighting: 'moonlight',
            props: [
              {
                id: 'pillar_bg',
                name: 'Hall Pillar',
                kind: 'pillar',
                position: [-2, 0, -4],
                scale: [1.0, 6.0, 1.0],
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
            clayActors: p03S02.actors,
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
            keyframes: s02Keyframes,
          },
        },
      },
      // Verify NO_PERFORMANCE_DIRECTION triggers before performance fields are added!
      {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: {
          name: 'zion_verify_shot_telemetry',
          arguments: { guidance: 'camera' },
        },
      },
      {
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: {
          name: 'zion_export_video',
          arguments: {
            shotName: 'P03_S02_REGEN_CAMERA',
            guidance: 'camera',
            outputDir: tempOut,
            generationPrompt: userScenePrompt,
            negativePrompt: userNegPrompt,
          },
        },
      },
    ],
    env
  );

  const verifyNoPerf = JSON.parse(res1.get(5).result.content[0].text).report;
  assert.ok(
    verifyNoPerf.warningCodes.includes('NO_PERFORMANCE_DIRECTION') &&
      verifyNoPerf.warnings.some((w) => w.includes('NO_PERFORMANCE_DIRECTION')),
    'Expected NO_PERFORMANCE_DIRECTION warning when actor has no performance fields'
  );

  const s02Prompt = fs.readFileSync(
    path.join(tempOut, 'P03_S02_REGEN_CAMERA', 'prompt.txt'),
    'utf8'
  );
  assert.ok(
    /SHOT:\s*Locked-off/i.test(s02Prompt),
    `P03 Shot 2 must be described as Locked-off, got:\n${s02Prompt}`
  );
  assert.ok(
    !s02Prompt.toLowerCase().includes('parallel lateral tracking truck'),
    'P03 Shot 2 must never be falsely called a parallel lateral tracking truck'
  );

  // Extract PERFORMANCE section and verify zero pose enum names
  const perfSection1 = s02Prompt.split('PERFORMANCE:')[1].split('SCENE:')[0];
  for (const poseWord of POSE_ENUMS) {
    assert.ok(
      !new RegExp(`\\b${poseWord}\\b`, 'i').test(perfSection1),
      `PERFORMANCE section must not contain pose enum "${poseWord}"`
    );
  }

  // Now add rich performance direction + test truck-left move AND all 3 guidance CONTROL USE lines!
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
            clayActors: [
              {
                id: 'lead',
                name: 'Lead',
                position: [0, 0, -2.5],
                heightMeters: 1.85,
                pose: 'crouch_stealth',
                performance: {
                  want: 'Force the captain to show his hand without drawing first.',
                  thought: 'Count the footsteps echoing behind the left pillar.',
                  physicality: 'Jaw set, chest rising in slow controlled breaths, fingers resting lightly on iron.',
                },
                actionTrack: [
                  {
                    timeSec: 0.4,
                    pose: 'strike_lunge',
                    performanceNote: 'Eyes flick toward the upper gallery as dust falls.',
                  },
                  {
                    timeSec: 0.1,
                    pose: 'standing',
                    performanceNote: 'Holds dead eye contact before exhaling slowly.',
                  },
                ],
              },
            ],
          },
        },
      },
      // First apply a conflicting shotId ('push_in'), then set explicit truck-left keyframes!
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'zion_choreograph_camera',
          arguments: { shotId: 'push_in' },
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
                label: 'Right Start',
                position: [1.4, 1.5, 1.5],
                yaw: 0,
                pitch: 0,
                focalLengthMm: 50,
                staySec: 0,
                travelSec: 0.6,
              },
              {
                label: 'Left End',
                position: [-1.4, 1.5, 1.5],
                yaw: 0,
                pitch: 0,
                focalLengthMm: 50,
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
          name: 'zion_verify_shot_telemetry',
          arguments: { guidance: 'blocking' },
        },
      },
      {
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: {
          name: 'zion_export_video',
          arguments: {
            shotName: 'M03_BLOCKING_TRUCK_LEFT',
            guidance: 'blocking',
            outputDir: tempOut,
            generationPrompt: userScenePrompt,
            negativePrompt: userNegPrompt,
          },
        },
      },
      {
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: {
          name: 'zion_export_video',
          arguments: {
            shotName: 'M03_FULL_BUNDLE',
            guidance: 'full',
            outputDir: tempOut,
            generationPrompt: userScenePrompt,
            negativePrompt: userNegPrompt,
          },
        },
      },
    ],
    env
  );

  const verifyWithPerf = JSON.parse(res2.get(5).result.content[0].text).report;
  assert.ok(
    !verifyWithPerf.warningCodes.includes('NO_PERFORMANCE_DIRECTION'),
    'NO_PERFORMANCE_DIRECTION must clear once performance direction is supplied'
  );

  const blockingPrompt = fs.readFileSync(
    path.join(tempOut, 'M03_BLOCKING_TRUCK_LEFT', 'prompt.txt'),
    'utf8'
  );
  const fullPrompt = fs.readFileSync(
    path.join(tempOut, 'M03_FULL_BUNDLE', 'prompt.txt'),
    'utf8'
  );

  // Verify exact CONTROL USE lines for all 3 guidance levels
  assert.ok(
    s02Prompt.includes(
      'CONTROL USE: Take only the camera movement, lens and framing from the control video. The grey figures are stand-ins: ignore their poses, gestures and timing.'
    )
  );
  assert.ok(
    blockingPrompt.includes(
      "CONTROL USE: Take only the camera movement, lens and framing from the control video. The grey figures are stand-ins: ignore their poses, gestures and timing. Keep the characters' positions and paths."
    )
  );
  assert.ok(fullPrompt.includes('CONTROL USE: Follow the body motion in the control video.'));

  // Verify 5-section order: CONTROL USE -> SHOT -> PERFORMANCE -> SCENE -> NEGATIVE
  const idxControl = blockingPrompt.indexOf('CONTROL USE:');
  const idxShot = blockingPrompt.indexOf('SHOT:');
  const idxPerf = blockingPrompt.indexOf('PERFORMANCE:');
  const idxScene = blockingPrompt.indexOf('SCENE:');
  const idxNeg = blockingPrompt.indexOf('NEGATIVE:');
  assert.ok(
    idxControl === 0 &&
      idxControl < idxShot &&
      idxShot < idxPerf &&
      idxPerf < idxScene &&
      idxScene < idxNeg,
    `Expected strict 5-section order in prompt.txt:\n${blockingPrompt}`
  );

  // Verify truck-left telemetry description (independent of prior shotId 'push_in')
  const shotSection = blockingPrompt.slice(idxShot, idxPerf);
  assert.ok(
    /lateral truck to the left/i.test(shotSection),
    `Expected lateral truck to the left in SHOT section, got:\n${shotSection}`
  );

  // Verify PERFORMANCE ordering (want & thought -> time-ordered 0.1s then 0.4s -> physicality) & zero pose enums
  const perfSection2 = blockingPrompt.slice(idxPerf, idxScene);
  assert.ok(
    perfSection2.indexOf('Want:') < perfSection2.indexOf('Thought:') &&
      perfSection2.indexOf('Thought:') < perfSection2.indexOf('[0.1s]') &&
      perfSection2.indexOf('[0.1s]') < perfSection2.indexOf('[0.4s]') &&
      perfSection2.indexOf('[0.4s]') < perfSection2.indexOf('Physicality:'),
    `Expected want -> thought -> time-ordered beats -> physicality, got:\n${perfSection2}`
  );
  for (const poseWord of POSE_ENUMS) {
    assert.ok(
      !new RegExp(`\\b${poseWord}\\b`, 'i').test(perfSection2),
      `PERFORMANCE section leaked pose enum "${poseWord}"`
    );
  }

  // Verify generationPrompt verbatim in SCENE:
  assert.ok(blockingPrompt.includes(`SCENE: ${userScenePrompt}`));
  assert.ok(blockingPrompt.includes(`NEGATIVE: ${userNegPrompt}`));

  console.log('✅ M0.3 Honest Telemetry & Performance-First prompt.txt tests PASSED!');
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
