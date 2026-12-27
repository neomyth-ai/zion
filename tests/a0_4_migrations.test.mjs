#!/usr/bin/env node
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

// Bundle schemaFileStore + schemaMigrations into temp ESM module for direct Node test execution
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zion-a04-test-'));
const bundleOut = path.join(tmpDir, 'schemaStore.mjs');

esbuild.buildSync({
  entryPoints: [path.join(REPO_ROOT, 'server/schemaFileStore.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  outfile: bundleOut,
});

const migBundleOut = path.join(tmpDir, 'schemaMigrations.mjs');
esbuild.buildSync({
  entryPoints: [path.join(REPO_ROOT, 'src/shared/schemaMigrations.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  outfile: migBundleOut,
});

const { openAndMigrateJsonFileOnDisk, assertWritableSchemaDocument } = await import(
  pathToFileURL(bundleOut).href
);
const { CURRENT_SCHEMA_VERSION, canonicalizeShotSignatureForHash } = await import(
  pathToFileURL(migBundleOut).href
);

try {
  // 1. Checked-in Golden 4.0 Fixture Migration + .bak-4.0 Backup + Legacy Explicit Defaults
  const fixtureSrc = path.join(__dirname, 'fixtures/legacy_v4_0_scene.zion.json');
  const workScene = path.join(tmpDir, 'scene.zion.json');
  fs.copyFileSync(fixtureSrc, workScene);
  const originalRaw = fs.readFileSync(fixtureSrc, 'utf8');

  const outcome = openAndMigrateJsonFileOnDisk(workScene, 'scene');
  assert.equal(outcome.migrated, true);
  assert.equal(outcome.originalVersion, '4.0');
  assert.equal(outcome.currentVersion, CURRENT_SCHEMA_VERSION);
  assert.equal(outcome.readOnly, false);
  assert.ok(outcome.backupPath && fs.existsSync(outcome.backupPath), 'Expected .bak-4.0 backup file');
  assert.equal(fs.readFileSync(outcome.backupPath, 'utf8'), originalRaw, 'Backup must match original bytes verbatim');

  const migratedDoc = outcome.data;
  assert.equal(migratedDoc.schemaVersion, '4.1');
  assert.equal(migratedDoc.guidance, 'full', 'Migrated 4.0 shot must lock guidance="full"');
  assert.equal(migratedDoc.props[0].transformTrack[0].ease, 'linear');
  assert.deepEqual(migratedDoc.actors[0].life, { enabled: false }, 'Migrated 4.0 actor must lock life.enabled=false');
  assert.equal(migratedDoc.actors[0].motionPath.ease, 'linear');
  assert.equal(migratedDoc.actors[0].actionTrack[0].ease, 'linear');
  assert.equal(migratedDoc.keyframes[0].ease, 'linear');

  // Re-opening an already-migrated 4.1 file must be a no-op
  const secondOpen = openAndMigrateJsonFileOnDisk(workScene, 'scene');
  assert.equal(secondOpen.migrated, false);

  // 2. Future schemaVersion ("9.2") must open read-only and NEVER overwrite
  const futureScenePath = path.join(tmpDir, 'future_v9.zion.json');
  const futureContent = JSON.stringify({ schemaVersion: '9.2', name: 'Future_Scene', props: [], actors: [], keyframes: [] }, null, 2);
  fs.writeFileSync(futureScenePath, futureContent, 'utf8');
  const futureRes = openAndMigrateJsonFileOnDisk(futureScenePath, 'scene');
  assert.equal(futureRes.readOnly, true);
  assert.equal(futureRes.migrated, false);
  assert.ok(futureRes.readOnlyReason && futureRes.readOnlyReason.includes('9.2'));
  assert.equal(fs.readFileSync(futureScenePath, 'utf8'), futureContent, 'Future-version file must never be modified');
  assert.throws(() => assertWritableSchemaDocument(futureScenePath, 'scene'), /newer than this Zion build/);

  // 3. Optional External Golden Scene Directory Check (via ZION_GOLDEN_SCENES_DIR):
  //    Verify external 4.0 scene files migrate cleanly AND `onlyChanged` canonical hash reports 0 changed shots!
  const p03Dir = process.env.ZION_GOLDEN_SCENES_DIR
    ? path.resolve(process.env.ZION_GOLDEN_SCENES_DIR)
    : '';
  if (p03Dir && fs.existsSync(p03Dir)) {
    const p03JsonFiles = fs.readdirSync(p03Dir).filter((f) => f.endsWith('_scene.zion.json')).sort();
    assert.equal(p03JsonFiles.length, 6, 'Expected 6 P03 Zion4 scene JSON files');
    let changedShotsAfterMigration = 0;

    for (const file of p03JsonFiles) {
      const tempP03 = path.join(tmpDir, file);
      fs.copyFileSync(path.join(p03Dir, file), tempP03);
      const beforeDoc = JSON.parse(fs.readFileSync(tempP03, 'utf8'));

      // Build pre-migration signature (with explicit 4.0 defaults that already existed in P03 files)
      const preHash = crypto.createHash('sha256').update(canonicalizeShotSignatureForHash({
        stageSignature: { aspectRatio: beforeDoc.aspectRatio, lighting: beforeDoc.lighting, atmosphere: beforeDoc.atmosphere, props: beforeDoc.props, lights: beforeDoc.lights },
        liveActors: beforeDoc.actors,
        shotSpec: { keyframes: beforeDoc.keyframes },
      })).digest('hex').slice(0, 24);

      const migP03 = openAndMigrateJsonFileOnDisk(tempP03, 'scene');
      assert.equal(migP03.migrated, true);
      assert.equal(migP03.data.schemaVersion, '4.1');
      assert.equal(migP03.data.guidance, 'full');

      const postHash = crypto.createHash('sha256').update(canonicalizeShotSignatureForHash({
        stageSignature: { aspectRatio: migP03.data.aspectRatio, lighting: migP03.data.lighting, atmosphere: migP03.data.atmosphere, props: migP03.data.props, lights: migP03.data.lights },
        liveActors: migP03.data.actors,
        shotSpec: { keyframes: migP03.data.keyframes, guidance: migP03.data.guidance },
      })).digest('hex').slice(0, 24);

      if (preHash !== postHash) {
        changedShotsAfterMigration++;
      }
    }
    assert.equal(changedShotsAfterMigration, 0, 'Expected 0 changed shots after migrating legacy 4.0 golden scenes!');
    console.log(`✅ A0.4 Golden Check: All ${p03JsonFiles.length} golden 4.0 scenes migrated with 0 changed shots!`);
  }

  console.log('✅ A0.4 Schema Versioning & Migrations tests PASSED!');
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
