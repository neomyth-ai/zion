#!/usr/bin/env node
/**
 * Zion Commercial v1 (4.1.0) — Complete P0 Golden Regression Suite (Batches 1-3: 15 Tests)
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

const SUITE = [
  // Batch 1 — Foundations
  'a0_4_migrations.test.mjs',
  'm0_7_portable_paths.test.mjs',
  'm0_8_server_security.test.mjs',
  // Batch 2 — Guidance & Acting Integrity
  'a0_6_bench.test.mjs',
  'a0_1_camera_space.test.mjs',
  'm0_1_shot_guidance.test.mjs',
  'm0_2_seedance_pack.test.mjs',
  'm0_3_honest_prompt.test.mjs',
  'm0_4_easing_and_settle.test.mjs',
  'a0_2_procedural_life.test.mjs',
  'a0_3_crowd_variance.test.mjs',
  // Batch 3 — First Outside Build
  'm0_6_clean_encoder.test.mjs',
  'm0_9_delete_to_trash.test.mjs',
  'm0_5_packaging.test.mjs',
  'a0_5_auto_update.test.mjs',
  'sculta_zion_bridge.test.mjs',
  'shot_edit_and_organization.test.mjs',
];

const startedAt = Date.now();
let passed = 0;

for (let i = 0; i < SUITE.length; i++) {
  const file = SUITE[i];
  const fullPath = path.join(__dirname, file);
  const t0 = Date.now();
  process.stdout.write(`[${String(i + 1).padStart(2, '0')}/${SUITE.length}] ${file} ... `);
  const res = spawnSync(process.execPath, [fullPath], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 240_000,
  });
  const sec = ((Date.now() - t0) / 1000).toFixed(1);
  if (res.status !== 0) {
    console.log(`FAIL (${sec}s)\n`);
    if (res.stdout) console.error(res.stdout);
    if (res.stderr) console.error(res.stderr);
    process.exit(1);
  }
  passed += 1;
  const passLine =
    (res.stdout || '')
      .trim()
      .split('\n')
      .filter((l) => l.startsWith('PASS'))
      .pop() || 'PASS';
  console.log(`OK (${sec}s) — ${passLine}`);
}

const totalSec = ((Date.now() - startedAt) / 1000).toFixed(1);
console.log(`\nALL ${passed}/${SUITE.length} P0 GOLDEN TESTS PASSED ON MAIN (${totalSec}s).`);
