/**
 * ZION COMMERCIAL v1 — A0.4 Project & Scene Schema Versioning, Migrations & Canonical Hashing
 *
 * Rules (ZION_COMMERCIAL_ROADMAP.md §2 A0.4):
 * 1. Every scene file (*.zion.json), project file (project.json), shotlist.json, and export manifest
 *    carries `schemaVersion` (current: "4.1"). Files without `schemaVersion` default to "4.0".
 * 2. Ordered migration chain (`migrate_4_0_to_4_1`, ...) runs on open and records `migrationLog`.
 * 3. Default changes in P0 (easeInOut, life layer enabled, camera/blocking guidance) apply ONLY to new shots.
 *    Migrated 4.0 shots get old 4.0 behaviour written explicitly:
 *      - `ease: "linear"` where `ease` was omitted on actor/prop tracks & keyframes
 *      - `life: { enabled: false }` on actors where `life` was omitted
 *      - `guidance: "full"` on scenes/shots where `guidance` was omitted
 * 4. Files with a newer `schemaVersion` than `CURRENT_SCHEMA_VERSION` open read-only (`readOnly: true`)
 *    with a clear user-facing message and are NEVER overwritten or backed up.
 */

export const CURRENT_SCHEMA_VERSION = '4.1';

export type ZionDocumentKind = 'scene' | 'project' | 'shotlist' | 'manifest';

export interface MigrationResult<T = Record<string, unknown>> {
  data: T;
  originalVersion: string;
  currentVersion: string;
  migrated: boolean;
  readOnly: boolean;
  readOnlyReason: string | null;
  changes: string[];
}

export function parseVersionTuple(v: unknown): [number, number, number] {
  if (typeof v !== 'string' || !v.trim()) return [4, 0, 0];
  const cleaned = v.trim().replace(/^v/i, '');
  const parts = cleaned.split('.').map((n) => parseInt(n, 10));
  return [
    Number.isFinite(parts[0]) ? parts[0] : 4,
    Number.isFinite(parts[1]) ? parts[1] : 0,
    Number.isFinite(parts[2]) ? parts[2] : 0,
  ];
}

export function compareSchemaVersions(a: unknown, b: unknown): number {
  const ta = parseVersionTuple(a);
  const tb = parseVersionTuple(b);
  for (let i = 0; i < 3; i++) {
    if (ta[i] > tb[i]) return 1;
    if (ta[i] < tb[i]) return -1;
  }
  return 0;
}

export function detectDocumentSchemaVersion(raw: Record<string, unknown>): string {
  if (typeof raw.schemaVersion === 'string' && raw.schemaVersion.trim()) {
    return raw.schemaVersion.trim();
  }
  // Pre-4.1 files either had `version: "1.0" | "3.0" | "4.0"` or no schemaVersion; A0.4 treats all pre-schemaVersion files as "4.0"
  return '4.0';
}

/**
 * Migration Step: 4.0 -> 4.1
 * Locks 4.0 implicit defaults explicitly so migrated 4.0 scenes re-render identically.
 */
export function migrate_4_0_to_4_1(
  doc: Record<string, unknown>,
  kind: ZionDocumentKind
): { next: Record<string, unknown>; changes: string[] } {
  const clone = JSON.parse(JSON.stringify(doc)) as Record<string, unknown>;
  const changes: string[] = [];

  clone.schemaVersion = '4.1';
  if (typeof clone.version === 'string' || kind === 'scene' || kind === 'shotlist') {
    clone.version = '4.1';
  }
  changes.push('Set schemaVersion to "4.1".');

  if (kind === 'scene') {
    if (clone.guidance === undefined) {
      clone.guidance = 'full';
      changes.push('Locked legacy scene guidance="full".');
    }

    if (Array.isArray(clone.props)) {
      let propEaseCount = 0;
      for (const p of clone.props as Array<Record<string, unknown>>) {
        if (Array.isArray(p.transformTrack)) {
          for (const kf of p.transformTrack as Array<Record<string, unknown>>) {
            if (!kf.ease) {
              kf.ease = 'linear';
              propEaseCount++;
            }
          }
        }
      }
      if (propEaseCount > 0) {
        changes.push(
          `Set explicit ease="linear" on ${propEaseCount} legacy prop transform keyframe(s).`
        );
      }
    }

    if (Array.isArray(clone.actors)) {
      let lifeCount = 0;
      let actorEaseCount = 0;
      for (const a of clone.actors as Array<Record<string, unknown>>) {
        if (a.life === undefined) {
          a.life = { enabled: false };
          lifeCount++;
        }
        if (a.motionPath && typeof a.motionPath === 'object') {
          const mp = a.motionPath as Record<string, unknown>;
          if (!mp.ease) {
            mp.ease = 'linear';
            actorEaseCount++;
          }
        }
        if (Array.isArray(a.actionTrack)) {
          for (const beat of a.actionTrack as Array<Record<string, unknown>>) {
            if (!beat.ease) {
              beat.ease = 'linear';
              actorEaseCount++;
            }
          }
        }
        if (Array.isArray(a.transformTrack)) {
          for (const kf of a.transformTrack as Array<Record<string, unknown>>) {
            if (!kf.ease) {
              kf.ease = 'linear';
              actorEaseCount++;
            }
          }
        }
      }
      if (lifeCount > 0) {
        changes.push(`Locked life.enabled=false on ${lifeCount} legacy actor(s).`);
      }
      if (actorEaseCount > 0) {
        changes.push(
          `Set explicit ease="linear" on ${actorEaseCount} legacy actor track entry/entries.`
        );
      }
    }

    if (Array.isArray(clone.keyframes)) {
      let camEaseCount = 0;
      for (const kf of clone.keyframes as Array<Record<string, unknown>>) {
        if (!kf.ease) {
          kf.ease = 'linear';
          camEaseCount++;
        }
      }
      if (camEaseCount > 0) {
        changes.push(
          `Set explicit ease="linear" on ${camEaseCount} legacy camera keyframe(s).`
        );
      }
    }
  } else if (kind === 'shotlist') {
    if (clone.shots && typeof clone.shots === 'object') {
      const shotsRec = clone.shots as Record<string, Record<string, unknown>>;
      for (const [shotKey, entry] of Object.entries(shotsRec)) {
        if (!entry || typeof entry !== 'object') continue;
        if (entry.guidance === undefined) {
          entry.guidance = 'full';
          changes.push(`Locked guidance="full" on shotlist entry "${shotKey}".`);
        }
        if (typeof entry.hash === 'string') {
          const prevLegacy = Array.isArray(entry.legacyHashes)
            ? (entry.legacyHashes as string[])
            : [];
          if (!prevLegacy.includes(entry.hash)) {
            entry.legacyHashes = [...prevLegacy, entry.hash];
          }
        }
      }
    }
  }

  return { next: clone, changes };
}

export function migrateZionDocument<T = Record<string, unknown>>(
  rawDoc: unknown,
  kind: ZionDocumentKind
): MigrationResult<T> {
  const obj =
    rawDoc && typeof rawDoc === 'object'
      ? (rawDoc as Record<string, unknown>)
      : {};
  const originalVersion = detectDocumentSchemaVersion(obj);
  const cmp = compareSchemaVersions(originalVersion, CURRENT_SCHEMA_VERSION);

  // Newer schemaVersion than this app build -> open strictly read-only, never mutate!
  if (cmp > 0) {
    return {
      data: JSON.parse(JSON.stringify(obj)) as T,
      originalVersion,
      currentVersion: originalVersion,
      migrated: false,
      readOnly: true,
      readOnlyReason: `This file uses schemaVersion "${originalVersion}", which is newer than this Zion build ("${CURRENT_SCHEMA_VERSION}"). Opened in read-only mode so no newer data is overwritten.`,
      changes: [],
    };
  }

  // Already at CURRENT_SCHEMA_VERSION (with explicit schemaVersion field present)
  if (cmp === 0 && typeof obj.schemaVersion === 'string') {
    return {
      data: JSON.parse(JSON.stringify(obj)) as T,
      originalVersion,
      currentVersion: CURRENT_SCHEMA_VERSION,
      migrated: false,
      readOnly: false,
      readOnlyReason: null,
      changes: [],
    };
  }

  // Run ordered migration chain: 4.0 -> 4.1
  let working = obj;
  const allChanges: string[] = [];
  if (compareSchemaVersions(detectDocumentSchemaVersion(working), '4.1') < 0) {
    const step = migrate_4_0_to_4_1(working, kind);
    working = step.next;
    allChanges.push(...step.changes);
  }

  return {
    data: working as T,
    originalVersion,
    currentVersion: CURRENT_SCHEMA_VERSION,
    migrated: true,
    readOnly: false,
    readOnlyReason: null,
    changes: allChanges,
  };
}

/**
 * Normalizes a shot signature payload into a canonical form so that:
 * - A 4.0 shot and its migrated 4.1 equivalent (where legacy defaults were made explicit:
 *   `life: { enabled: false }`, `guidance: "full"`, explicit `ease`) hash IDENTICALLY (`0` changed shots!).
 * - Any real change (seed, breathAmp, crowdVariance, guidance change, camera/actor move, prompt)
 *   produces a distinct deterministic SHA-256 hash.
 */
export function canonicalizeShotSignatureForHash(payload: unknown): string {
  const rootRec =
    payload && typeof payload === 'object'
      ? (payload as Record<string, unknown>)
      : {};
  const actorsArr = Array.isArray(rootRec.liveActors)
    ? (rootRec.liveActors as Array<Record<string, unknown>>)
    : [];
  // Detect unmigrated 4.0 payload (where actors do not yet carry explicit `life` field and shotSpec lacks `guidance`)
  const shotSpecRec =
    rootRec.shotSpec && typeof rootRec.shotSpec === 'object'
      ? (rootRec.shotSpec as Record<string, unknown>)
      : {};
  const isUnmigratedLegacy40 =
    shotSpecRec.guidance === undefined &&
    (actorsArr.length === 0 || actorsArr.every((a) => a.life === undefined));
  const implicitDefaultEase = isUnmigratedLegacy40 ? 'linear' : 'easeInOut';

  const stripNoOpDefaults = (val: unknown, keyName = ''): unknown => {
    if (val === null || val === undefined) return undefined;
    if (Array.isArray(val)) {
      return val.map((item) => stripNoOpDefaults(item, keyName));
    }
    if (typeof val === 'object') {
      const rec = val as Record<string, unknown>;
      // Treat `{ enabled: false }` life config as canonical undefined (no-op life layer)
      if (keyName === 'life' && rec.enabled === false) {
        return undefined;
      }
      const needsExplicitEase =
        (keyName === 'motionPath' && Array.isArray(rec.waypoints)) ||
        ((keyName === 'transformTrack' ||
          keyName === 'actionTrack' ||
          keyName === 'keyframes') &&
          (rec.timeSec !== undefined || rec.travelSec !== undefined));

      const workingRec: Record<string, unknown> = needsExplicitEase && !rec.ease
        ? { ...rec, ease: implicitDefaultEase }
        : rec;

      const sortedKeys = Object.keys(workingRec).sort();
      const out: Record<string, unknown> = {};
      for (const k of sortedKeys) {
        if (
          k === 'schemaVersion' ||
          k === 'version' ||
          k === 'savedAt' ||
          k === 'updatedAt' ||
          k === 'id'
        ) {
          if (
            k === 'id' &&
            typeof workingRec.id === 'string' &&
            !/^(kf-|wp-|act-|tf-)/.test(workingRec.id)
          ) {
            out[k] = workingRec.id;
          }
          continue;
        }
        if (k === 'guidance' && workingRec[k] === 'full') {
          continue;
        }
        const cleaned = stripNoOpDefaults(workingRec[k], k);
        if (cleaned !== undefined) {
          out[k] = cleaned;
        }
      }
      return out;
    }
    if (typeof val === 'number') {
      return Math.round(val * 1e6) / 1e6;
    }
    return val;
  };

  return JSON.stringify(stripNoOpDefaults(payload));
}
