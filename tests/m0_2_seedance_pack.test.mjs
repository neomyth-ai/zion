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

const tempSupport = fs.mkdtempSync(path.join(os.tmpdir(), 'zion-m02-support-'));
const tempOut = fs.mkdtempSync(path.join(os.tmpdir(), 'zion-m02-out-'));
const testPort = 18530;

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
            stageName: 'm02_seedance_cu',
            aspectRatio: '9:16',
            lighting: 'golden',
            props: [
              {
                id: 'wall_back',
                name: 'Back Wall',
                kind: 'wall',
                position: [0, 0, -5],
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
                id: 'hero',
                name: 'Hero',
                position: [0, 0, 0],
                heightMeters: 1.8,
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
                label: 'CU Start',
                position: [0, 1.56, 1.5],
                lookAt: [0, 1.56, 0],
                focalLengthMm: 100,
                staySec: 0.5,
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
            shotName: 'SEEDANCE_CAM_CU',
            controlPack: 'seedance_omni',
            outputDir: tempOut,
            fps: 24,
            resolution: '720p',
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
            shotName: 'SEEDANCE_FULL_LEGACY',
            controlPack: 'seedance_omni',
            guidance: 'full',
            outputDir: tempOut,
            fps: 24,
            resolution: '720p',
          },
        },
      },
    ],
    env
  );

  const camOut = JSON.parse(responses.get(5).result.content[0].text);
  assert.equal(camOut.ok, true);
  assert.equal(camOut.guidance, 'camera');
  assert.ok(
    camOut.seedanceOmniSlots?.video1?.endsWith('control_depth.mp4'),
    'Seedance camera/blocking guidance must map depth as @video1'
  );

  const camFiles = fs.readdirSync(path.join(tempOut, 'SEEDANCE_CAM_CU')).sort();
  assert.deepEqual(
    camFiles,
    ['camera_data.json', 'control_depth.mp4', 'prompt.txt', 'references', 'zion_clip.json'],
    'A camera shot exported with seedance_omni must contain NO clay MP4 and NO clay PNGs'
  );

  // Verify explicit guidance: "full" preserves legacy clay + depth + clay PNGs
  const fullOut = JSON.parse(responses.get(6).result.content[0].text);
  assert.equal(fullOut.guidance, 'full');
  assert.ok(
    fullOut.seedanceOmniSlots?.video1?.endsWith('control_clay.mp4'),
    'Seedance full guidance preserves clay as @video1'
  );
  const fullFiles = fs.readdirSync(path.join(tempOut, 'SEEDANCE_FULL_LEGACY')).sort();
  assert.ok(fullFiles.includes('control_clay.mp4'));
  assert.ok(fullFiles.includes('first_frame.png'));

  console.log('✅ M0.2 seedance_omni guidance-aware pack tests PASSED!');
} finally {
  serverProc.kill('SIGTERM');
  fs.rmSync(tempSupport, { recursive: true, force: true });
  fs.rmSync(tempOut, { recursive: true, force: true });
}
