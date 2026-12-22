#!/usr/bin/env node
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const CLI_PATH = path.join(REPO_ROOT, 'cli', 'zion.mjs');
const FFMPEG = fs.existsSync('/opt/homebrew/bin/ffmpeg') ? '/opt/homebrew/bin/ffmpeg' : 'ffmpeg';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zion-a06-bench-'));

try {
  // 1. Portable synthetic 2-shot test (runs anywhere without external Drive files)
  const previzSynth = path.join(tempDir, 'synth_previz.mp4');
  const genDead = path.join(tempDir, 'synth_dead.mp4');
  const genAlive = path.join(tempDir, 'synth_alive.mp4');
  const shotlistPath = path.join(tempDir, 'shotlist.json');

  fs.writeFileSync(
    shotlistPath,
    JSON.stringify(
      {
        schemaVersion: '4.1',
        shots: [
          { shotId: 'S01_wide', durationSec: 1.0 },
          { shotId: 'S02_action', durationSec: 1.0 },
        ],
      },
      null,
      2
    )
  );

  // Build deterministic 2s 24fps (48 frames) 144x256 rawvideo MP4s
  function writeSynthMp4(filePath, boxSpeedX, boxSpeedY) {
    const W = 144;
    const H = 256;
    const frames = Buffer.alloc(48 * W * H, 12);
    for (let f = 0; f < 48; f++) {
      const bx = Math.round(20 + boxSpeedX * f);
      const by = Math.round(60 + boxSpeedY * f);
      const base = f * W * H;
      for (let y = Math.max(0, by); y < Math.min(H, by + 70); y++) {
        for (let x = Math.max(0, bx); x < Math.min(W, bx + 46); x++) {
          frames[base + y * W + x] = 235;
        }
      }
    }
    execFileSync(
      FFMPEG,
      [
        '-y',
        '-v',
        'error',
        '-f',
        'rawvideo',
        '-pix_fmt',
        'gray',
        '-s',
        `${W}x${H}`,
        '-r',
        '24',
        '-i',
        'pipe:0',
        '-c:v',
        'mpeg4',
        '-q:v',
        '3',
        filePath,
      ],
      { input: frames }
    );
  }

  writeSynthMp4(previzSynth, 1.2, 0.5);
  writeSynthMp4(genDead, 0.15, 0.0);
  writeSynthMp4(genAlive, 1.8, 1.1);

  const synthOut = path.join(tempDir, 'synth_report');
  execFileSync(
    process.execPath,
    [CLI_PATH, 'bench', previzSynth, genDead, genAlive, '--shotlist', shotlistPath, '--out', synthOut],
    { encoding: 'utf8' }
  );

  assert.ok(fs.existsSync(`${synthOut}.json`), 'Expected JSON benchmark report');
  assert.ok(fs.existsSync(`${synthOut}.md`), 'Expected Markdown benchmark report');
  const synthJson = JSON.parse(fs.readFileSync(`${synthOut}.json`, 'utf8'));
  assert.equal(synthJson.schema, 'zion.previz_benchmark.v1');
  assert.equal(synthJson.generations.length, 2);
  assert.equal(synthJson.generations[0].shots.length, 2);
  assert.ok(
    synthJson.generations[0].overall.motionEnergyMad < synthJson.generations[1].overall.motionEnergyMad,
    'Dead run must report lower motion energy than alive run'
  );

  // 2. Optional External Multi-Shot Benchmark Fixture Verification (when ZION_BENCH_FIXTURE_DIR is set)
  const p03Dir = process.env.ZION_BENCH_FIXTURE_DIR || '';
  const p03Previz = p03Dir ? path.join(p03Dir, 'Video1_P03_previz_v2.mp4') : '';
  const p03Guided = p03Dir ? path.join(p03Dir, 'P03 Test_With Previz.mp4.mp4') : '';
  const p03Unguided = p03Dir ? path.join(p03Dir, 'P03 Test_Without Previz.mp4') : '';

  if (p03Dir && fs.existsSync(p03Previz) && fs.existsSync(p03Guided) && fs.existsSync(p03Unguided)) {
    const p03Out = path.join(tempDir, 'p03_diagnosis_repro');
    const stdout = execFileSync(
      process.execPath,
      [CLI_PATH, 'bench', p03Previz, p03Guided, p03Unguided, '--out', p03Out],
      { encoding: 'utf8' }
    );
    console.log(stdout.trim());

    const p03Report = JSON.parse(fs.readFileSync(`${p03Out}.json`, 'utf8'));
    assert.equal(
      p03Report.previz.shots.length,
      6,
      'Auto-detected shot cuts on P03 previz must find all 6 shots (0-4-7-9-12-15-18s)'
    );

    const overallPct = p03Report.comparisonVsBaseline.overallMotionPctOfBaseline;
    const shot6Pct =
      p03Report.comparisonVsBaseline.perShotMotionPctOfBaseline[5].motionPctOfBaseline;
    const shot1Corr = p03Report.generations[0].shots[0].edgeLayoutCorrelation;
    const shot6Corr = p03Report.generations[0].shots[5].edgeLayoutCorrelation;

    // A0.6 Acceptance: reproduce 17 Dec diagnosis within ±5% (overall ≈ 49%, shot 6 ≈ 30%)
    assert.ok(
      Math.abs(overallPct - 49.0) <= 5.0,
      `Expected overall guided/unguided ratio within 49% ± 5%, got ${overallPct}%`
    );
    assert.ok(
      Math.abs(shot6Pct - 30.0) <= 5.0,
      `Expected Shot 6 guided/unguided ratio within 30% ± 5%, got ${shot6Pct}%`
    );
    assert.ok(
      shot1Corr >= 0.135 && shot6Corr >= 0.14,
      `Expected guided layout correlation >= ~0.14 on Shots 1 & 6, got S1=${shot1Corr}, S6=${shot6Corr}`
    );
    console.log(
      `✅ A0.6 P03 Golden Check: Overall=${overallPct}% (target 49±5%), Shot6=${shot6Pct}% (target 30±5%), S1 Corr=${shot1Corr}, S6 Corr=${shot6Corr}!`
    );
  }

  console.log('✅ A0.6 Previz Performance Benchmark tests PASSED!');
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true });
}
