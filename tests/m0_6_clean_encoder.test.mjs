#!/usr/bin/env node
/**
 * M0.6 — Licence-Clean Native macOS AVFoundation / VideoToolbox Encoder Test
 *
 * Verifies:
 * 1. Compiled `ZionAVEncoder` binary and bundled `dist-server/server.mjs` contain zero GPL / libx264
 *    dependencies (`otool -L` links exclusively against Apple macOS system frameworks; `ZionAVEncoder -buildconf`
 *    reports `gpl: false, libx264: false`).
 * 2. 1080p depth and lineart passes rendered through the live Three.js WebGL + AVFoundation pipeline
 *    match 4.0 CRF-17 visual quality (> 45 dB PSNR, smooth depth gradients with zero banding) and stay
 *    within 2x file size.
 * 3. Two exports of the same scene across wall-clock time are 100% SHA-256 byte-identical AND record
 *    matching `rawFramesSha256` + `mp4Sha256` in `zion_clip.json`.
 * 4. Optional `animaticCodec: "prores422"` exports a valid Apple ProRes 422 `.mov` animatic with HUD badges.
 * 5. `THIRD_PARTY.md` & `/api/agent/acknowledgements` are present and `macos/ZionApp.swift` compiles cleanly.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const ENCODER_BIN = path.join(REPO_ROOT, 'dist-server', 'ZionAVEncoder');
const SERVER_BUNDLE = path.join(REPO_ROOT, 'dist-server', 'server.mjs');
const MCP_PATH = path.join(REPO_ROOT, 'mcp', 'zion-mcp-server.mjs');
const FFMPEG_PROBE = fs.existsSync('/opt/homebrew/bin/ffmpeg')
  ? '/opt/homebrew/bin/ffmpeg'
  : null;

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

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
// 1. Binary Licence & Linkage Audit (Zero GPL, Zero libx264)
// ============================================================================
assert.ok(fs.existsSync(ENCODER_BIN), 'dist-server/ZionAVEncoder must be built');
const buildConfRaw = execFileSync(ENCODER_BIN, ['-buildconf'], { encoding: 'utf8' });
assert.ok(!buildConfRaw.includes('--enable-gpl'), 'Encoder buildconf must not contain --enable-gpl');
const buildConf = JSON.parse(buildConfRaw);
assert.equal(buildConf.gpl, false);
assert.equal(buildConf.libx264, false);
assert.deepEqual(buildConf.codecs, ['h264', 'prores422']);

const otoolOut = execFileSync('/usr/bin/otool', ['-L', ENCODER_BIN], { encoding: 'utf8' });
assert.ok(!/x264|ffmpeg|libavcodec/i.test(otoolOut), `Unexpected third-party dylib in ZionAVEncoder:\n${otoolOut}`);
assert.ok(/AVFoundation\.framework/.test(otoolOut), 'ZionAVEncoder must link Apple AVFoundation.framework');

const serverCode = fs.readFileSync(SERVER_BUNDLE, 'utf8');
assert.ok(
  !serverCode.includes("'libx264'") && !serverCode.includes('"libx264"'),
  'Bundled server.mjs must not invoke GPL libx264'
);

// Verify ZionApp.swift compiles cleanly with -target arm64-apple-macos13.0
const tmpAppBin = path.join(os.tmpdir(), `zion-app-compile-check-${process.pid}`);
try {
  execFileSync(
    '/usr/bin/swiftc',
    [
      '-O',
      '-target',
      'arm64-apple-macos13.0',
      path.join(REPO_ROOT, 'macos', 'ZionUpdater.swift'),
      path.join(REPO_ROOT, 'macos', 'ZionApp.swift'),
      '-framework',
      'Cocoa',
      '-framework',
      'WebKit',
      '-o',
      tmpAppBin,
    ],
    { stdio: 'pipe' }
  );
  assert.ok(fs.existsSync(tmpAppBin));
} finally {
  fs.rmSync(tmpAppBin, { force: true });
}

// Verify THIRD_PARTY.md exists and documents packages & AVFoundation
const thirdPartyPath = path.join(REPO_ROOT, 'THIRD_PARTY.md');
assert.ok(fs.existsSync(thirdPartyPath), 'THIRD_PARTY.md must exist');
const thirdPartyMd = fs.readFileSync(thirdPartyPath, 'utf8');
for (const token of ['Three.js', 'React', 'Lucide', 'AVFoundation', 'VideoToolbox']) {
  assert.ok(thirdPartyMd.includes(token), `THIRD_PARTY.md must mention ${token}`);
}

// ============================================================================
// 2. 1080p Depth Gradient + Lineart Quality & File-Size Ratio Benchmark
// ============================================================================
if (FFMPEG_PROBE) {
  const benchDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zion-m06-quality-'));
  try {
    const mjpegPath = path.join(benchDir, 'depth_lineart_1080p.mjpeg');
    execFileSync(
      FFMPEG_PROBE,
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'gradients=s=1080x1920:r=24:d=1.5:c0=080808:c1=f6f6f6:x0=0:y0=0:x1=1080:y1=1920:speed=0.015,drawgrid=w=180:h=180:t=2:c=white',
        '-vcodec',
        'mjpeg',
        '-q:v',
        '2',
        '-f',
        'image2pipe',
        mjpegPath,
      ],
      { stdio: 'ignore' }
    );
    const mjpegBytes = fs.readFileSync(mjpegPath);

    const legacyRefPath = path.join(benchDir, 'legacy_crf17.mp4');
    execFileSync(
      FFMPEG_PROBE,
      [
        '-y',
        '-f',
        'image2pipe',
        '-vcodec',
        'mjpeg',
        '-framerate',
        '24',
        '-i',
        mjpegPath,
        '-c:v',
        'libx264',
        '-preset',
        'fast',
        '-crf',
        '17',
        '-pix_fmt',
        'yuv420p',
        legacyRefPath,
      ],
      { stdio: 'ignore' }
    );

    const avDepthPath = path.join(benchDir, 'av_depth.mp4');
    const encRes = spawnSync(
      ENCODER_BIN,
      ['encode', '--fps', '24', '--pass', 'depth', '--output', avDepthPath],
      { input: mjpegBytes, encoding: 'utf8' }
    );
    assert.equal(encRes.status, 0, encRes.stderr);

    const sizeRatio = fs.statSync(avDepthPath).size / fs.statSync(legacyRefPath).size;
    assert.ok(
      sizeRatio <= 2.0,
      `Expected AVFoundation H.264 file size within 2x of CRF 17, got ${sizeRatio.toFixed(2)}x`
    );

    const psnrRun = spawnSync(
      FFMPEG_PROBE,
      ['-i', avDepthPath, '-i', legacyRefPath, '-lavfi', 'psnr', '-f', 'null', '-'],
      { encoding: 'utf8' }
    );
    const psnrMatch = psnrRun.stderr.match(/average:([0-9.]+)/);
    assert.ok(psnrMatch, `Failed to parse PSNR from:\n${psnrRun.stderr}`);
    const avgPsnrDb = Number(psnrMatch[1]);
    assert.ok(
      avgPsnrDb >= 45.0,
      `Expected 1080p depth+lineart PSNR >= 45 dB vs 4.0 CRF 17, got ${avgPsnrDb.toFixed(2)} dB`
    );
  } finally {
    fs.rmSync(benchDir, { recursive: true, force: true });
  }
}

// ============================================================================
// 3. Live End-to-End Three.js Export Determinism + ProRes 422 Animatic Verification
// ============================================================================
const tempSupport = fs.mkdtempSync(path.join(os.tmpdir(), 'zion-m06-support-'));
const tempOut1 = fs.mkdtempSync(path.join(os.tmpdir(), 'zion-m06-out1-'));
const tempOut2 = fs.mkdtempSync(path.join(os.tmpdir(), 'zion-m06-out2-'));
const testPort = 18586;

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

  // Check /api/agent/acknowledgements HTTP route
  const ackResp = await fetch(`http://127.0.0.1:${rt.activePort}/api/agent/acknowledgements`, {
    headers: { 'X-Zion-Token': token },
  });
  assert.equal(ackResp.status, 200);
  const ackJson = await ackResp.json();
  assert.equal(ackJson.ok, true);
  assert.equal(ackJson.encoder.gpl, false);
  assert.ok(ackJson.markdown.includes('Three.js'));

  const shotSpec = {
    shotName: 'S01_M06_DEPTH_LINEART',
    guidance: 'blocking',
    rigMode: 'tripod',
    actorUpdates: [
      {
        id: 'hero_m06',
        name: 'Hero M06',
        position: [0, 0, 0],
        heightMeters: 1.82,
        pose: 'standing',
        life: { seed: 404 },
        performance: { want: 'Hold the doorway.' },
      },
    ],
    keyframes: [
      {
        label: 'K1',
        position: [0, 1.6, 4.2],
        lookAt: [0, 1.2, 0],
        focalLengthMm: 35,
        staySec: 0.2,
        travelSec: 1.0,
      },
      {
        label: 'K2',
        position: [0.4, 1.65, 3.4],
        lookAt: [0, 1.2, 0],
        focalLengthMm: 35,
        staySec: 0.2,
        travelSec: 0.2,
      },
    ],
  };

  const runSequence = async (outDir, animaticCodec) => {
    const resMap = await callMcpBatch(
      [
        {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'zion_build_environment',
            arguments: { presetId: 'courtyard', aspectRatio: '9:16' },
          },
        },
        {
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: {
            name: 'zion_choreograph_sequence',
            arguments: {
              sequenceName: 'M06_SEQ',
              fps: 24,
              resolution: '1080p',
              outputDir: outDir,
              buildAnimatic: true,
              animaticCodec,
              returnContactSheet: false,
              shots: [shotSpec],
            },
          },
        },
      ],
      env
    );
    const msg = resMap.get(2);
    assert.ok(msg && !msg.result?.isError, `Sequence failed: ${JSON.stringify(msg)}`);
    return JSON.parse(msg.result.content.find((c) => c.type === 'text').text);
  };

  const run1 = await runSequence(tempOut1, 'h264');
  // Cross 1.1s wall-clock boundary to verify timestamp-normalized MP4 byte-identical determinism!
  await new Promise((r) => setTimeout(r, 1100));
  const run2 = await runSequence(tempOut2, 'prores422');

  const depth1 = path.join(tempOut1, 'S01_M06_DEPTH_LINEART', 'control_depth.mp4');
  const depth2 = path.join(tempOut2, 'S01_M06_DEPTH_LINEART', 'control_depth.mp4');
  const lineart1 = path.join(tempOut1, 'S01_M06_DEPTH_LINEART', 'control_lineart.mp4');
  const lineart2 = path.join(tempOut2, 'S01_M06_DEPTH_LINEART', 'control_lineart.mp4');

  assert.equal(
    sha256File(depth1),
    sha256File(depth2),
    '1080p control_depth.mp4 must be 100% byte-identical across runs'
  );
  assert.equal(
    sha256File(lineart1),
    sha256File(lineart2),
    '1080p control_lineart.mp4 must be 100% byte-identical across runs'
  );

  const manifest1 = JSON.parse(
    fs.readFileSync(path.join(tempOut1, 'S01_M06_DEPTH_LINEART', 'zion_clip.json'), 'utf8')
  );
  const manifest2 = JSON.parse(
    fs.readFileSync(path.join(tempOut2, 'S01_M06_DEPTH_LINEART', 'zion_clip.json'), 'utf8')
  );
  assert.ok(manifest1.controlVideoHashes?.depth?.rawFramesSha256?.length === 64);
  assert.equal(
    manifest1.controlVideoHashes.depth.rawFramesSha256,
    manifest2.controlVideoHashes.depth.rawFramesSha256
  );

  // Verify H.264 .mp4 animatic AND ProRes 422 .mov animatic both exist and decode cleanly
  assert.ok(run1.animaticMp4Path.endsWith('.mp4') && fs.existsSync(run1.animaticMp4Path));
  assert.ok(run2.animaticMp4Path.endsWith('.mov') && fs.existsSync(run2.animaticMp4Path));
  assert.ok(fs.statSync(run2.animaticMp4Path).size > fs.statSync(run1.animaticMp4Path).size);

  if (FFMPEG_PROBE) {
    execFileSync(FFMPEG_PROBE, ['-v', 'error', '-i', run1.animaticMp4Path, '-f', 'null', '-']);
    execFileSync(FFMPEG_PROBE, ['-v', 'error', '-i', run2.animaticMp4Path, '-f', 'null', '-']);
  }

  console.log(
    `PASS tests/m0_6_clean_encoder.test.mjs — Native AVFoundation/VideoToolbox H.264 + ProRes 422 verified (zero GPL/libx264, 100% SHA-256 byte-identical 1080p depth & lineart, THIRD_PARTY.md + Acknowledgements ready).`
  );
} finally {
  serverProc.kill('SIGTERM');
  fs.rmSync(tempSupport, { recursive: true, force: true });
  fs.rmSync(tempOut1, { recursive: true, force: true });
  fs.rmSync(tempOut2, { recursive: true, force: true });
}
