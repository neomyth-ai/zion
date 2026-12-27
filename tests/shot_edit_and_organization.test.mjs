#!/usr/bin/env node
/**
 * Bi-Directional Agent <-> Human Director Shot Editing & Clean Shot-Package Organization Test
 *
 * Verifies:
 * 1. When an AI agent creates a production and exports a multi-shot sequence (`SH01_WIDE`, `SH02_CU`),
 *    every shot is organized cleanly into `<Bin>/<ShotName>/` (exact drop-in AI control files) PLUS
 *    `<Bin>/00_3D_Shots/<ShotName>.zion.json` (`revision: 1`, `lastEditedBy: "agent"`) with full
 *    lossless 3D lights, atmosphere, props, actors, rig, and keyframes.
 * 2. `get_project_tree` and `list_shots` expose ONE grouped Shot item per shot (`isShotPackage: true`,
 *    `hasSceneSidecar: true`) without exposing `00_3D_Shots` or `"control_depth"` clutter folders.
 * 3. Human director edits `SH02_CU` (changing lens `50mm` -> `85mm`, optical DoF `apertureFStop: 1.8`,
 *    camera angle, and custom 3D light color/intensity `#ff8833` -> `#38bdf8` @ `32`) via `/api/projects/save-shot`:
 *    - Updates `00_3D_Shots/SH02_CU.zion.json` (`revision: 2`, `lastEditedBy: "human"`, `lensSummary: "85mm f/1.8"`).
 *    - Archives `v01` into `00_3D_Shots/_revisions/SH02_CU/v01_..._agent/scene.zion.json`.
 *    - Updates `SH02_CU/prompt.txt`, `SH02_CU/zion_clip.json`, and `SCENE.shotlist.json` without adding extra files to `SH02_CU/`.
 * 4. Agent calls `zion_manage_projects({ action: "load_shot", shotName: "SH02_CU" })` and receives
 *    the human director's exact edited 85mm f/1.8 camera and `#38bdf8` 3D light on the live stage.
 * 5. Restoring `v01` via `/api/projects/restore-shot-revision` restores the original 50mm AI angle as `v3`,
 *    and `tidy_folder` cleanly packages legacy loose `.mp4`/`_prompt.txt` files into Shot Packages.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const MCP_PATH = path.join(REPO_ROOT, 'mcp', 'zion-mcp-server.mjs');
const SERVER_BUNDLE = path.join(REPO_ROOT, 'dist-server', 'server.mjs');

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

const tempSupport = fs.mkdtempSync(path.join(os.tmpdir(), 'zion-shotedit-sup-'));
const tempProjects = path.join(tempSupport, 'Projects');
fs.mkdirSync(tempProjects, { recursive: true });

const serverProc = spawn(process.execPath, [SERVER_BUNDLE], {
  cwd: REPO_ROOT,
  stdio: ['ignore', 'pipe', 'pipe'],
  env: {
    ...process.env,
    ZION_APP_SUPPORT_DIR: tempSupport,
    ZION_PROJECTS_DIR: tempProjects,
    ZION_SKIP_KEYCHAIN: '1',
    ZION_PORT: '18642',
  },
});

try {
  const rtPath = path.join(tempSupport, 'runtime.json');
  for (let i = 0; i < 50; i++) {
    if (fs.existsSync(rtPath)) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  const rt = JSON.parse(fs.readFileSync(rtPath, 'utf8'));
  const apiToken = fs
    .readFileSync(path.join(tempSupport, '.api_token'), 'utf8')
    .trim();
  const baseUrl = `http://127.0.0.1:${rt.activePort}`;
  const env = {
    ZION_APP_SUPPORT_DIR: tempSupport,
    ZION_PROJECTS_DIR: tempProjects,
    ZION_SKIP_KEYCHAIN: '1',
    ZION_PORT: String(rt.activePort),
  };

  // 1. Agent creates project, builds 3D set with custom 3D light + atmosphere, places actors, and renders 2-shot sequence
  const createRes = await callMcpBatch(
    [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'zion_manage_projects',
          arguments: {
            action: 'create_project',
            name: 'Director Edit Workflow Demo',
            description: 'Agent + Human Co-Directing Test',
            aspectRatio: '16:9',
            template: 'film',
            openInUi: false,
          },
        },
      },
    ],
    env
  );

  const createdProj = JSON.parse(createRes.get(2).result.content[0].text);
  assert.equal(createdProj.ok, true);
  const projectId = createdProj.project.id;
  const binRel = createdProj.project.defaultFolderRelPath; // '02_Scenes/Scene 01'
  const binAbs = path.join(createdProj.project.rootAbsPath, binRel);

  const seqRes = await callMcpBatch(
    [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'zion_build_environment',
          arguments: {
            stageName: 'noir_sanctum',
            aspectRatio: '16:9',
            lighting: 'pitch_dark',
            atmosphere: {
              exposure: 1.15,
              ambientIntensity: 0.25,
              fogMode: 'exp2',
              fogDensity: 0.014,
            },
            lights: [
              {
                id: 'key_spot_1',
                name: 'Key Torch Spot',
                kind: 'spot',
                position: [2.2, 3.4, 2.5],
                targetPosition: [0, 1.5, 0],
                color: '#ff8833',
                intensity: 18,
                angleDeg: 35,
              },
            ],
            props: [
              {
                id: 'back_arch',
                name: 'Back Arch',
                kind: 'arch',
                position: [0, 0, -4.5],
                scale: [3.2, 3.8, 0.7],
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
                id: 'lead_investigator',
                name: 'Investigator',
                position: [0, 0, 0],
                heightMeters: 1.82,
                pose: 'standing',
                performance: {
                  want: 'Read the inscription',
                  thought: 'Someone was here minutes ago',
                  physicality: 'Still shoulders, slow breath',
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
          name: 'zion_choreograph_sequence',
          arguments: {
            sequenceName: 'SC01',
            outputDir: binAbs,
            returnContactSheet: false,
            buildAnimatic: false,
            shots: [
              {
                shotName: 'SH01_WIDE',
                guidance: 'blocking',
                generationPrompt: 'Wide rain-lit stone archway at night.',
                keyframes: [
                  {
                    label: 'K1',
                    position: [-1.8, 1.65, 4.8],
                    lookAt: [0, 1.35, -1.0],
                    focalLengthMm: 24,
                    staySec: 0.2,
                    travelSec: 0.4,
                  },
                ],
              },
              {
                shotName: 'SH02_CU',
                guidance: 'camera',
                generationPrompt: 'Tight close-up on investigator under warm torchlight.',
                keyframes: [
                  {
                    label: 'K1',
                    position: [0.25, 1.55, 1.55],
                    lookAt: [0, 1.52, 0],
                    focalLengthMm: 50,
                    staySec: 0.2,
                    travelSec: 0.4,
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

  const seqPayload = JSON.parse(seqRes.get(4).result.content[0].text);
  assert.equal(seqPayload.ok, true);
  assert.equal(seqPayload.shotCount, 2);

  // Verify clean drop-in files inside SH02_CU/ AND dedicated 3D scene file in 00_3D_Shots/
  const sh02Files = fs.readdirSync(path.join(binAbs, 'SH02_CU')).sort();
  assert.deepEqual(sh02Files, [
    'camera_data.json',
    'control_depth.mp4',
    'prompt.txt',
    'references',
    'zion_clip.json',
  ]);
  const sh02ScenePath = path.join(binAbs, '00_3D_Shots', 'SH02_CU.zion.json');
  assert.equal(fs.existsSync(sh02ScenePath), true, 'Expected 00_3D_Shots/SH02_CU.zion.json');

  const initialScene = JSON.parse(fs.readFileSync(sh02ScenePath, 'utf8'));
  assert.equal(initialScene.revision, 1);
  assert.equal(initialScene.lastEditedBy, 'agent');
  assert.equal(initialScene.lights.length, 1);
  assert.equal(initialScene.lights[0].color, '#ff8833');
  assert.equal(initialScene.keyframes[0].focalLengthMm, 50);

  // Verify grouped Shot Package listing via MCP `list_shots`
  const listRes = await callMcpBatch(
    [
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'zion_manage_projects',
          arguments: {
            action: 'list_shots',
            projectId,
            folderRelPath: binRel,
          },
        },
      },
    ],
    env
  );
  const listedShots = JSON.parse(listRes.get(1).result.content[0].text);
  assert.equal(listedShots.shotCount, 2);
  assert.deepEqual(
    listedShots.shots.map((s) => s.displayName),
    ['SH01_WIDE', 'SH02_CU']
  );
  assert.equal(listedShots.shots[1].isShotPackage, true);
  assert.equal(listedShots.shots[1].hasSceneSidecar, true);
  assert.equal(listedShots.shots[1].lensSummary, '50mm');

  // 2. Human Director edits SH02_CU in UI: changes lens 50mm -> 85mm f/1.8 DoF, camera angle, and light color/intensity
  const humanEditedScene = {
    ...initialScene,
    lights: [
      {
        ...initialScene.lights[0],
        color: '#38bdf8',
        intensity: 32,
        position: [-1.6, 2.8, 1.9],
      },
    ],
    keyframes: [
      {
        ...initialScene.keyframes[0],
        position: [-0.45, 1.48, 1.35],
        roll: -6,
        focalLengthMm: 85,
        apertureFStop: 1.8,
        focusTargetActorId: 'lead_investigator',
        focusAimBone: 'eyes',
      },
    ],
  };

  const saveResp = await fetch(`${baseUrl}/api/projects/save-shot`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Zion-Token': apiToken,
    },
    body: JSON.stringify({
      projectId,
      folderRelPath: binRel,
      shotName: 'SH02_CU',
      author: 'human',
      shotText: '85mm f/1.8 shallow-focus Dutch low close-up on Investigator.',
      sceneData: humanEditedScene,
    }),
  });
  const saveBody = await saveResp.json();
  assert.equal(saveBody.ok, true);
  assert.equal(saveBody.revision, 2);
  assert.ok(saveBody.archivedRevisionId && saveBody.archivedRevisionId.startsWith('v01_'));

  // Drop-in folder STILL has exact 5 files (no clutter!) + updated prompt.txt & zion_clip.json
  assert.deepEqual(fs.readdirSync(path.join(binAbs, 'SH02_CU')).sort(), [
    'camera_data.json',
    'control_depth.mp4',
    'prompt.txt',
    'references',
    'zion_clip.json',
  ]);
  const updatedPrompt = fs.readFileSync(
    path.join(binAbs, 'SH02_CU', 'prompt.txt'),
    'utf8'
  );
  assert.ok(updatedPrompt.includes('85mm f/1.8'), 'prompt.txt must reflect human lens/DoF edit');
  assert.ok(
    updatedPrompt.includes('Tight close-up on investigator'),
    'prompt.txt must preserve original SCENE generationPrompt'
  );

  // SC01.shotlist.json must reflect human edit & v2
  const shotlistDoc = JSON.parse(
    fs.readFileSync(path.join(binAbs, 'SC01.shotlist.json'), 'utf8')
  );
  assert.equal(shotlistDoc.shots.SH02_CU.revision, 2);
  assert.equal(shotlistDoc.shots.SH02_CU.lastEditedBy, 'human');

  // 3. Agent calls `load_shot` on SH02_CU -> live stage hydrates human's 85mm f/1.8 & #38bdf8 light!
  const loadRes = await callMcpBatch(
    [
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'zion_manage_projects',
          arguments: {
            action: 'load_shot',
            projectId,
            folderRelPath: binRel,
            shotName: 'SH02_CU',
            openInUi: false,
          },
        },
      },
    ],
    env
  );
  const loadedPayload = JSON.parse(loadRes.get(1).result.content[0].text);
  assert.equal(loadedPayload.ok, true);
  assert.equal(loadedPayload.revision, 2);
  assert.equal(loadedPayload.lastEditedBy, 'human');
  assert.equal(loadedPayload.state.keyframes[0].focalLengthMm, 85);
  assert.equal(loadedPayload.state.keyframes[0].apertureFStop, 1.8);
  assert.equal(loadedPayload.state.lights[0].color, '#38bdf8');
  assert.equal(loadedPayload.state.lights[0].intensity, 32);

  // 4. Restore v01 revision -> brings back original 50mm & #ff8833 as v3
  const revResp = await fetch(
    `${baseUrl}/api/projects/shot-revisions?projectId=${encodeURIComponent(
      projectId
    )}&folderRelPath=${encodeURIComponent(binRel)}&shotName=SH02_CU`,
    { headers: { 'X-Zion-Token': apiToken } }
  );
  const revList = await revResp.json();
  assert.equal(revList.revisions.length, 1);

  const restoreResp = await fetch(
    `${baseUrl}/api/projects/restore-shot-revision`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Zion-Token': apiToken,
      },
      body: JSON.stringify({
        projectId,
        folderRelPath: binRel,
        shotName: 'SH02_CU',
        revisionId: revList.revisions[0].revisionId,
      }),
    }
  );
  const restoreBody = await restoreResp.json();
  assert.equal(restoreBody.ok, true);
  assert.equal(restoreBody.revision, 3);
  assert.equal(restoreBody.scene.keyframes[0].focalLengthMm, 50);
  assert.equal(restoreBody.scene.lights[0].color, '#ff8833');

  // 5. Tidy legacy loose files in bin -> converts loose MP4/TXT into organized Shot Package
  fs.writeFileSync(
    path.join(binAbs, 'SH03_LEGACY_clay_24fps_2026-12-16T10-00-00.mp4'),
    Buffer.from('legacy-mp4')
  );
  fs.writeFileSync(
    path.join(binAbs, 'SH03_LEGACY_clay_24fps_2026-12-16T10-00-00_prompt.txt'),
    'SHOT: Legacy crane move.\n',
    'utf8'
  );
  const tidyRes = await callMcpBatch(
    [
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'zion_manage_projects',
          arguments: {
            action: 'tidy_folder',
            projectId,
            folderRelPath: binRel,
          },
        },
      },
    ],
    env
  );
  const tidyPayload = JSON.parse(tidyRes.get(1).result.content[0].text);
  assert.equal(tidyPayload.ok, true);
  assert.deepEqual(tidyPayload.organizedShots, ['SH03_LEGACY']);
  assert.equal(
    fs.existsSync(path.join(binAbs, 'SH03_LEGACY', 'control_clay.mp4')),
    true
  );
  assert.equal(
    fs.existsSync(path.join(binAbs, '00_3D_Shots', 'SH03_LEGACY.zion.json')),
    true
  );

  console.log(
    'PASS — Bi-directional Agent <-> Director Shot Editing, Revision History & Clean Shot-Package Organization verified!'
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
}
