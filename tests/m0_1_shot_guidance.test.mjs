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

const tempSupport = fs.mkdtempSync(path.join(os.tmpdir(), 'zion-m01-support-'));
const tempOut = fs.mkdtempSync(path.join(os.tmpdir(), 'zion-m01-out-'));
const testPort = 18520;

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
  const tokenPath = path.join(tempSupport, '.api_token');
  for (let i = 0; i < 40; i++) {
    if (fs.existsSync(rtPath) && fs.existsSync(tokenPath)) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  const rt = JSON.parse(fs.readFileSync(rtPath, 'utf8'));
  const apiToken = fs.readFileSync(tokenPath, 'utf8').trim();
  const env = {
    ZION_APP_SUPPORT_DIR: tempSupport,
    ZION_SKIP_KEYCHAIN: '1',
    ZION_PORT: String(rt.activePort),
  };

  // 6-shot fixture modelled on P03: wide, CU, ECU, wide crowd, MCU, wide action (9:16 vertical)
  const makeSixShots = (shot6Full = false) => [
    {
      shotName: 'S01_WIDE',
      keyframes: [
        {
          label: 'Start',
          position: [0, 1.8, 5.2],
          lookAt: [0, 1.2, 0],
          focalLengthMm: 28,
          staySec: 0,
          travelSec: 0.6,
        },
        {
          label: 'End',
          position: [0, 1.8, 4.8],
          lookAt: [0, 1.2, 0],
          focalLengthMm: 28,
          staySec: 0,
          travelSec: 0.2,
        },
      ],
    },
    {
      shotName: 'S02_CU',
      keyframes: [
        {
          label: 'Start',
          position: [0, 1.58, 1.65],
          lookAt: [0, 1.58, 0],
          focalLengthMm: 100,
          staySec: 0.6,
          travelSec: 0.2,
        },
      ],
    },
    {
      shotName: 'S03_ECU',
      keyframes: [
        {
          label: 'Start',
          position: [0, 1.58, 1.25],
          lookAt: [0, 1.58, 0],
          focalLengthMm: 135,
          staySec: 0.6,
          travelSec: 0.2,
        },
      ],
    },
    {
      shotName: 'S04_WIDE_CROWD',
      keyframes: [
        {
          label: 'Start',
          position: [-2.4, 2.0, 4.0],
          lookAt: [2.0, 1.1, -3.5],
          focalLengthMm: 35,
          staySec: 0,
          travelSec: 0.6,
        },
      ],
    },
    {
      shotName: 'S05_MCU',
      keyframes: [
        {
          label: 'Start',
          position: [2.0, 1.52, -1.6],
          lookAt: [2.0, 1.52, -3.5],
          focalLengthMm: 85,
          staySec: 0.6,
          travelSec: 0.2,
        },
      ],
    },
    {
      shotName: 'S06_WIDE_ACTION',
      ...(shot6Full ? { guidance: 'full' } : {}),
      keyframes: [
        {
          label: 'Start',
          position: [-2.2, 0.9, 4.5],
          lookAt: [0.5, 1.2, -1.2],
          focalLengthMm: 28,
          staySec: 0,
          travelSec: 0.6,
        },
      ],
    },
  ];

  const responses = await callMcpBatch(
    [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'zion_build_environment',
          arguments: {
            stageName: 'm01_p03_six_shot_hall',
            aspectRatio: '9:16',
            lighting: 'moonlight',
            props: [
              {
                id: 'hall_wall',
                name: 'Hall Wall',
                kind: 'wall',
                position: [0, 0, -8],
                scale: [18, 7, 0.5],
              },
              {
                id: 'pillar_l',
                name: 'Left Pillar',
                kind: 'pillar',
                position: [-3.5, 0, -2.5],
                scale: [0.8, 5.5, 0.8],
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
                id: 'lead_hero',
                name: 'Lead Hero',
                position: [0, 0, 0],
                heightMeters: 1.85,
                pose: 'standing',
              },
              {
                id: 'guard_01',
                name: 'Guard 01',
                position: [2.0, 0, -3.5],
                heightMeters: 1.8,
                pose: 'action',
              },
              {
                id: 'guard_02',
                name: 'Guard 02',
                position: [3.1, 0, -4.2],
                heightMeters: 1.82,
                pose: 'action',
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
            sequenceName: 'P03_GUIDANCE_TEST',
            outputDir: tempOut,
            shots: makeSixShots(false),
          },
        },
      },
    ],
    env
  );

  const seq1 = JSON.parse(responses.get(4).result.content[1].text);
  assert.equal(seq1.ok, true);
  assert.equal(seq1.shotCount, 6);

  const guidanceLevels = seq1.shots.map((s) => s.guidance);
  assert.deepEqual(
    guidanceLevels,
    ['blocking', 'camera', 'camera', 'blocking', 'camera', 'blocking'],
    `Expected [blocking, camera, camera, blocking, camera, blocking], got ${JSON.stringify(guidanceLevels)}`
  );

  // Verify exact file lists per guidance level & that _ANIMATIC.mp4 is outside every bundle folder!
  const expectedBlockingFiles = [
    'camera_data.json',
    'control_depth.mp4',
    'control_lineart.mp4',
    'prompt.txt',
    'references',
    'zion_clip.json',
  ];
  const expectedCameraFiles = [
    'camera_data.json',
    'control_depth.mp4',
    'prompt.txt',
    'references',
    'zion_clip.json',
  ];

  for (const s of seq1.shots) {
    const files = fs.readdirSync(s.clipDir).sort();
    assert.ok(
      !files.some((f) => f.includes('ANIMATIC')),
      `Bundle folder ${s.shotName} must never contain _ANIMATIC.mp4`
    );
    if (s.guidance === 'blocking') {
      assert.deepEqual(files, expectedBlockingFiles, `Wrong blocking files in ${s.shotName}`);
    } else if (s.guidance === 'camera') {
      assert.deepEqual(files, expectedCameraFiles, `Wrong camera files in ${s.shotName}`);
    }
  }

  assert.ok(seq1.animaticMp4Path && fs.existsSync(seq1.animaticMp4Path));
  assert.equal(
    path.dirname(seq1.animaticMp4Path),
    tempOut,
    '_ANIMATIC.mp4 must sit at sequence root outside all clip bundle folders'
  );

  // Verify concat-animatic refuses to write inside a bundle folder!
  const forbiddenResp = await fetch(
    `http://127.0.0.1:${rt.activePort}/api/agent/concat-animatic`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Zion-Token': apiToken,
      },
      body: JSON.stringify({
        sequenceName: 'BAD_TARGET',
        mp4Paths: [path.join(tempOut, 'S01_WIDE', 'control_depth.mp4')],
        outputDir: path.join(tempOut, 'S01_WIDE'),
      }),
    }
  );
  assert.equal(
    forbiddenResp.status,
    400,
    'concat-animatic must refuse outputDir inside a clip bundle folder with 400'
  );
  const forbiddenBody = await forbiddenResp.json();
  assert.equal(forbiddenBody.code, 'ANIMATIC_INSIDE_BUNDLE_FORBIDDEN');

  // Re-run setting guidance: "full" on Shot 6 ONLY -> Shots 1..5 cached, Shot 6 restored to full bundle!
  const responses2 = await callMcpBatch(
    [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'zion_choreograph_sequence',
          arguments: {
            sequenceName: 'P03_GUIDANCE_TEST',
            outputDir: tempOut,
            shots: makeSixShots(true),
          },
        },
      },
    ],
    env
  );

  const seq2 = JSON.parse(responses2.get(2).result.content[1].text);
  assert.equal(seq2.skippedUnchangedShotCount, 5, 'Shots 1..5 must be skipped from cache');
  assert.equal(seq2.renderedShotCount, 1, 'Only Shot 6 should re-render when upgraded to full');
  assert.equal(seq2.shots[5].guidance, 'full');

  const s6Files = fs.readdirSync(path.join(tempOut, 'S06_WIDE_ACTION')).sort();
  for (const reqFile of [
    'camera_data.json',
    'control_clay.mp4',
    'control_depth.mp4',
    'control_lineart.mp4',
    'control_skeleton.mp4',
    'first_frame.png',
    'happywan_clip.json',
    'last_frame.png',
    'prompt.txt',
    'references',
  ]) {
    assert.ok(s6Files.includes(reqFile), `Shot 6 full bundle missing ${reqFile}`);
  }
  const s6Manifest = JSON.parse(
    fs.readFileSync(path.join(tempOut, 'S06_WIDE_ACTION', 'happywan_clip.json'), 'utf8')
  );
  assert.equal(s6Manifest.schema, 'zion.happywan_clip_bundle.v5');
  assert.equal(s6Manifest.guidance, 'full');

  console.log('✅ M0.1 Per-Shot Guidance Levels (blocking/camera/full) tests PASSED!');
} finally {
  serverProc.kill('SIGTERM');
  fs.rmSync(tempSupport, { recursive: true, force: true });
  fs.rmSync(tempOut, { recursive: true, force: true });
}
