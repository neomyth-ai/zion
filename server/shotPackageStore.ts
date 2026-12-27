import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  canonicalizeShotSignatureForHash,
  CURRENT_SCHEMA_VERSION,
} from '../src/shared/schemaMigrations';
import { composeStructuredPromptTxt } from '../src/shared/promptWriter';
import type {
  ProjectShotRevisionSummary,
  SavedShotSceneSidecar,
  ShotAuthorKind,
} from '../src/types/project';
import type {
  CameraKeyframe,
  ShotGuidanceLevel,
  StageActorNode,
} from '../src/types/stage';
import {
  assertWritableSchemaDocument,
  openAndMigrateJsonFileOnDisk,
} from './schemaFileStore';
import { resolveActiveProjectsRoot } from './zionSettings';

export const SHOT_SCENES_DIR = '00_3D_Shots';
export const SHOT_REVISIONS_DIR = '_revisions';
export const SHOT_QC_DIR = '00_Contact_Sheets_&_QC';

const MAX_REVISIONS_PER_SHOT = 15;

export function sanitizeShotSlug(raw: string): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/\.mp4$/i, '')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 64);
  return cleaned || 'SH01';
}

export function isPathInsideActiveProjectsRoot(absTarget: string): {
  insideProject: boolean;
  projectsRootAbs: string;
  projectId: string | null;
  projectRootAbs: string | null;
} {
  try {
    const projectsRootAbs = path.resolve(resolveActiveProjectsRoot());
    const resolved = path.resolve(absTarget);
    if (
      resolved !== projectsRootAbs &&
      resolved.startsWith(projectsRootAbs + path.sep)
    ) {
      const rel = path.relative(projectsRootAbs, resolved);
      const projectId = rel.split(path.sep)[0] || null;
      const projectRootAbs = projectId
        ? path.join(projectsRootAbs, projectId)
        : null;
      if (
        projectRootAbs &&
        fs.existsSync(path.join(projectRootAbs, 'project.json'))
      ) {
        return {
          insideProject: true,
          projectsRootAbs,
          projectId,
          projectRootAbs,
        };
      }
    }
    return {
      insideProject: false,
      projectsRootAbs,
      projectId: null,
      projectRootAbs: null,
    };
  } catch {
    return {
      insideProject: false,
      projectsRootAbs: '',
      projectId: null,
      projectRootAbs: null,
    };
  }
}

export function isRecognizedShotPackageFolder(dirAbs: string): boolean {
  try {
    if (!fs.existsSync(dirAbs) || !fs.statSync(dirAbs).isDirectory()) {
      return false;
    }
    const base = path.basename(dirAbs);
    if (
      base.startsWith('.') ||
      base === SHOT_SCENES_DIR ||
      base === SHOT_REVISIONS_DIR ||
      base === SHOT_QC_DIR ||
      base === '01_Locations_&_Cast' ||
      base.toUpperCase() === 'NOT GOOD'
    ) {
      return false;
    }
    if (
      fs.existsSync(path.join(dirAbs, 'zion_clip.json')) ||
      fs.existsSync(path.join(dirAbs, 'happywan_clip.json')) ||
      fs.existsSync(path.join(dirAbs, 'shot_package.json'))
    ) {
      return true;
    }
    // Also recognize a clean folder containing control_<pass>.mp4 + matching 00_3D_Shots/<base>.zion.json
    const parentScenesFile = path.join(
      path.dirname(dirAbs),
      SHOT_SCENES_DIR,
      `${base}.zion.json`
    );
    if (fs.existsSync(parentScenesFile)) {
      const entries = fs.readdirSync(dirAbs);
      if (entries.some((n) => /^control_(clay|depth|lineart|skeleton|normal)\.mp4$/i.test(n))) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

export function summarizeShotLenses(keyframes: unknown): string | null {
  if (!Array.isArray(keyframes) || keyframes.length === 0) return null;
  const kfs = keyframes as CameraKeyframe[];
  const firstMm = Math.round(Number(kfs[0]?.focalLengthMm) || 35);
  const lastMm = Math.round(
    Number(kfs[kfs.length - 1]?.focalLengthMm) || firstMm
  );
  const fStops = kfs
    .map((k) => Number(k.apertureFStop))
    .filter((n) => Number.isFinite(n) && n > 0 && n < 11);
  const minF = fStops.length > 0 ? Math.min(...fStops) : null;
  const dofTag = minF ? ` f/${minF.toFixed(1).replace(/\.0$/, '')}` : '';
  return firstMm === lastMm
    ? `${firstMm}mm${dofTag}`
    : `${firstMm}→${lastMm}mm${dofTag}`;
}

export function computeShotDurationFromScene(
  scene: Partial<SavedShotSceneSidecar> | null | undefined
): number | null {
  if (!scene || !Array.isArray(scene.keyframes) || scene.keyframes.length === 0) {
    return null;
  }
  const kfs = scene.keyframes;
  let total = 0;
  for (let i = 0; i < kfs.length; i++) {
    total += Math.max(0, Number(kfs[i].staySec) || 0);
    if (i < kfs.length - 1) {
      total += Math.max(0.15, Number(kfs[i].travelSec) || 0);
    }
  }
  return Math.round(total * 100) / 100;
}

export function buildEditableSceneFromSyncedState(
  syncedState: Record<string, unknown> | null | undefined,
  overrides: Partial<SavedShotSceneSidecar> & {
    shotName: string;
    lastEditedBy?: ShotAuthorKind;
  }
): SavedShotSceneSidecar {
  const st = syncedState || {};
  const full =
    st.fullEditableScene && typeof st.fullEditableScene === 'object'
      ? (st.fullEditableScene as Partial<SavedShotSceneSidecar>)
      : {};

  const now = new Date().toISOString();
  const shotName = sanitizeShotSlug(overrides.shotName);

  const aspectRatio =
    overrides.aspectRatio ??
    full.aspectRatio ??
    ((st.aspectRatio as SavedShotSceneSidecar['aspectRatio']) || '16:9');
  const lighting =
    overrides.lighting ??
    full.lighting ??
    ((st.lighting as SavedShotSceneSidecar['lighting']) || 'golden');

  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    version: CURRENT_SCHEMA_VERSION,
    name: String(
      overrides.name ||
        full.name ||
        (st.activeProject as { name?: string } | null)?.name ||
        st.activePresetId ||
        shotName
    ),
    shotName,
    savedAt: overrides.savedAt || now,
    activeShotId:
      overrides.activeShotId !== undefined
        ? overrides.activeShotId
        : full.activeShotId ?? ((st.activeShotId as string | null) ?? null),
    activePresetId:
      overrides.activePresetId ??
      full.activePresetId ??
      (typeof st.activePresetId === 'string' ? st.activePresetId : 'courtyard'),
    aspectRatio,
    lighting,
    photoStage:
      overrides.photoStage !== undefined
        ? overrides.photoStage
        : full.photoStage ?? null,
    props: Array.isArray(overrides.props)
      ? overrides.props
      : Array.isArray(full.props)
      ? full.props
      : Array.isArray(st.props)
      ? (st.props as SavedShotSceneSidecar['props'])
      : [],
    actors: Array.isArray(overrides.actors)
      ? overrides.actors
      : Array.isArray(full.actors)
      ? full.actors
      : Array.isArray(st.actors)
      ? (st.actors as SavedShotSceneSidecar['actors'])
      : [],
    lights: Array.isArray(overrides.lights)
      ? overrides.lights
      : Array.isArray(full.lights)
      ? full.lights
      : Array.isArray(st.lights)
      ? (st.lights as SavedShotSceneSidecar['lights'])
      : [],
    atmosphere:
      overrides.atmosphere !== undefined
        ? overrides.atmosphere
        : full.atmosphere ??
          ((st.atmosphere as SavedShotSceneSidecar['atmosphere']) || undefined),
    crowdVariance:
      overrides.crowdVariance !== undefined
        ? overrides.crowdVariance
        : full.crowdVariance ??
          ((st.crowdVariance as SavedShotSceneSidecar['crowdVariance']) ||
            undefined),
    rig:
      overrides.rig ??
      full.rig ??
      ((st.rig as SavedShotSceneSidecar['rig']) || {
        mode: 'gimbal',
        moveSpeed: 3.4,
        lookSensitivity: 1.0,
        damping: 1.0,
        handheldIntensity: 1.0,
      }),
    keyframes: Array.isArray(overrides.keyframes)
      ? overrides.keyframes
      : Array.isArray(full.keyframes)
      ? full.keyframes
      : Array.isArray(st.keyframes)
      ? (st.keyframes as SavedShotSceneSidecar['keyframes'])
      : [],
    dynamics:
      overrides.dynamics ??
      full.dynamics ??
      ((st.dynamics as SavedShotSceneSidecar['dynamics']) || {
        speedRamps: [],
        normalizeDuration: true,
        impulses: [],
      }),
    guidance: overrides.guidance ?? full.guidance,
    actorProxy: overrides.actorProxy ?? full.actorProxy,
    controlPack: overrides.controlPack ?? full.controlPack,
    generationPrompt:
      overrides.generationPrompt !== undefined
        ? overrides.generationPrompt
        : full.generationPrompt,
    negativePrompt:
      overrides.negativePrompt !== undefined
        ? overrides.negativePrompt
        : full.negativePrompt,
    referenceImages:
      overrides.referenceImages ?? full.referenceImages ?? undefined,
    exportFps: overrides.exportFps ?? full.exportFps ?? 24,
    exportResolution:
      overrides.exportResolution ?? full.exportResolution ?? '720p',
    revision: overrides.revision ?? full.revision ?? 1,
    lastEditedBy: overrides.lastEditedBy ?? full.lastEditedBy ?? 'agent',
  };
}

export function readExistingEditableShotScene(
  binDirAbs: string,
  shotName: string
): SavedShotSceneSidecar | null {
  const slug = sanitizeShotSlug(shotName);
  const scenePath = path.join(binDirAbs, SHOT_SCENES_DIR, `${slug}.zion.json`);
  if (fs.existsSync(scenePath)) {
    try {
      const mig = openAndMigrateJsonFileOnDisk<SavedShotSceneSidecar>(
        scenePath,
        'scene'
      );
      return mig.data;
    } catch {
      // fall through to manifest check
    }
  }
  const clipDir = path.join(binDirAbs, slug);
  for (const mf of ['zion_clip.json', 'happywan_clip.json']) {
    const mp = path.join(clipDir, mf);
    if (fs.existsSync(mp)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(mp, 'utf8'));
        if (parsed?.editableScene && typeof parsed.editableScene === 'object') {
          return parsed.editableScene as SavedShotSceneSidecar;
        }
      } catch {
        // ignore
      }
    }
  }
  return null;
}

function pruneOldRevisions(revRootDir: string) {
  if (!fs.existsSync(revRootDir)) return;
  const dirs = fs
    .readdirSync(revRootDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
    .map((d) => d.name)
    .sort();
  if (dirs.length <= MAX_REVISIONS_PER_SHOT) return;
  const excess = dirs.slice(0, dirs.length - MAX_REVISIONS_PER_SHOT);
  for (const old of excess) {
    try {
      fs.rmSync(path.join(revRootDir, old), { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

export function syncShotListManifestAfterEdit(params: {
  binDirAbs: string;
  shotName: string;
  scene: SavedShotSceneSidecar;
}) {
  const { binDirAbs, shotName, scene } = params;
  if (!fs.existsSync(binDirAbs)) return;
  const shotlistFiles = fs
    .readdirSync(binDirAbs)
    .filter((n) => n.endsWith('.shotlist.json'));
  if (shotlistFiles.length === 0) return;

  const newHash = crypto
    .createHash('sha256')
    .update(
      canonicalizeShotSignatureForHash({
        stageSignature: {
          aspectRatio: scene.aspectRatio,
          lighting: scene.lighting,
          atmosphere: scene.atmosphere,
          props: scene.props,
          lights: scene.lights,
        },
        liveActors: scene.actors,
        crowdVariance: scene.crowdVariance ?? null,
        shotSpec: {
          keyframes: scene.keyframes,
          guidance: scene.guidance,
          generationPrompt: scene.generationPrompt,
          negativePrompt: scene.negativePrompt,
        },
      })
    )
    .digest('hex')
    .slice(0, 24);

  for (const slFile of shotlistFiles) {
    const slPath = path.join(binDirAbs, slFile);
    try {
      const mig = openAndMigrateJsonFileOnDisk<{
        schemaVersion?: string;
        version?: string;
        updatedAt?: string;
        shots?: Record<string, Record<string, unknown>>;
      }>(slPath, 'shotlist');
      if (mig.readOnly) continue;
      const doc = mig.data;
      if (doc.shots && doc.shots[shotName]) {
        doc.shots[shotName] = {
          ...doc.shots[shotName],
          hash: newHash,
          guidance: scene.guidance ?? doc.shots[shotName].guidance,
          revision: scene.revision ?? 1,
          lastEditedBy: scene.lastEditedBy ?? 'human',
          durationSec:
            computeShotDurationFromScene(scene) ??
            doc.shots[shotName].durationSec,
          updatedAt: scene.savedAt,
        };
        doc.updatedAt = scene.savedAt;
        fs.writeFileSync(slPath, JSON.stringify(doc, null, 2) + '\n', 'utf8');
      }
    } catch {
      // non-fatal
    }
  }
}

export function persistEditableShotScene(params: {
  binDirAbs: string;
  shotName: string;
  sceneData: SavedShotSceneSidecar;
  author: ShotAuthorKind;
  promptText?: string;
  shotText?: string;
  archiveExistingVideos?: boolean;
  forceWriteSceneFolder?: boolean;
}): {
  sceneFilePath: string | null;
  revision: number;
  archivedRevisionId: string | null;
  finalScene: SavedShotSceneSidecar;
} {
  const slug = sanitizeShotSlug(params.shotName);
  const binDirAbs = path.resolve(params.binDirAbs);
  const projCheck = isPathInsideActiveProjectsRoot(binDirAbs);
  const shouldWriteSceneFolder =
    projCheck.insideProject || params.forceWriteSceneFolder === true;

  const existing = readExistingEditableShotScene(binDirAbs, slug);
  const prevRev = Math.max(0, Number(existing?.revision) || 0);
  const nextRevision = existing ? prevRev + 1 : Math.max(1, Number(params.sceneData.revision) || 1);

  let archivedRevisionId: string | null = null;
  const scenesDirAbs = path.join(binDirAbs, SHOT_SCENES_DIR);
  const sceneFileAbs = path.join(scenesDirAbs, `${slug}.zion.json`);
  const clipDirAbs = path.join(binDirAbs, slug);

  // Non-destructive revision backup whenever overwriting an existing shot inside a project
  if (shouldWriteSceneFolder && existing) {
    const stamp = (existing.savedAt || new Date().toISOString())
      .replace(/[:.]/g, '-')
      .slice(0, 19);
    const prevAuthor = existing.lastEditedBy || 'agent';
    archivedRevisionId = `v${String(Math.max(1, prevRev)).padStart(2, '0')}_${stamp}_${prevAuthor}`;
    const revDirAbs = path.join(
      scenesDirAbs,
      SHOT_REVISIONS_DIR,
      slug,
      archivedRevisionId
    );
    fs.mkdirSync(revDirAbs, { recursive: true });
    fs.writeFileSync(
      path.join(revDirAbs, 'scene.zion.json'),
      JSON.stringify(existing, null, 2) + '\n',
      'utf8'
    );

    if (params.archiveExistingVideos && fs.existsSync(clipDirAbs)) {
      for (const entry of fs.readdirSync(clipDirAbs)) {
        if (
          entry.endsWith('.mp4') ||
          entry === 'prompt.txt' ||
          entry === 'camera_data.json'
        ) {
          try {
            fs.copyFileSync(
              path.join(clipDirAbs, entry),
              path.join(revDirAbs, entry)
            );
          } catch {
            // optional video archive
          }
        }
      }
    }
    pruneOldRevisions(path.join(scenesDirAbs, SHOT_REVISIONS_DIR, slug));
  }

  const now = new Date().toISOString();
  const finalScene: SavedShotSceneSidecar = {
    ...params.sceneData,
    schemaVersion: CURRENT_SCHEMA_VERSION,
    version: CURRENT_SCHEMA_VERSION,
    shotName: slug,
    savedAt: now,
    revision: nextRevision,
    lastEditedBy: params.author,
  };

  let writtenScenePath: string | null = null;
  if (shouldWriteSceneFolder) {
    fs.mkdirSync(scenesDirAbs, { recursive: true });
    if (fs.existsSync(sceneFileAbs)) {
      assertWritableSchemaDocument(sceneFileAbs, 'scene');
    }
    fs.writeFileSync(
      sceneFileAbs,
      JSON.stringify(finalScene, null, 2) + '\n',
      'utf8'
    );
    writtenScenePath = sceneFileAbs;
  }

  // Update prompt.txt & embedded editableScene inside <clipDir>/zion_clip.json or happywan_clip.json if present
  // (Crucial: NEVER adds extra filenames inside <clipDir>/ so drop-in AI video bundle tests stay 100% clean!)
  if (fs.existsSync(clipDirAbs) && fs.statSync(clipDirAbs).isDirectory()) {
    const resolvedPrompt =
      typeof params.promptText === 'string' && params.promptText.trim()
        ? params.promptText.trim()
        : typeof params.shotText === 'string' && params.shotText.trim()
        ? composeStructuredPromptTxt({
            guidance: (finalScene.guidance || 'blocking') as ShotGuidanceLevel,
            shotText: params.shotText.trim(),
            actors: (finalScene.actors || []) as StageActorNode[],
            generationPrompt: finalScene.generationPrompt || '',
            negativePrompt: finalScene.negativePrompt || '',
          })
        : null;

    if (resolvedPrompt) {
      fs.writeFileSync(
        path.join(clipDirAbs, 'prompt.txt'),
        resolvedPrompt + '\n',
        'utf8'
      );
    }

    for (const mf of ['zion_clip.json', 'happywan_clip.json']) {
      const mp = path.join(clipDirAbs, mf);
      if (fs.existsSync(mp)) {
        try {
          const parsed = JSON.parse(fs.readFileSync(mp, 'utf8'));
          parsed.revision = nextRevision;
          parsed.lastEditedBy = params.author;
          parsed.updatedAt = now;
          parsed.editableScene = finalScene;
          if (resolvedPrompt) {
            parsed.promptText = resolvedPrompt;
          }
          fs.writeFileSync(mp, JSON.stringify(parsed, null, 2) + '\n', 'utf8');
        } catch {
          // ignore
        }
      }
    }
  }

  if (shouldWriteSceneFolder) {
    syncShotListManifestAfterEdit({
      binDirAbs,
      shotName: slug,
      scene: finalScene,
    });
  }

  return {
    sceneFilePath: writtenScenePath,
    revision: nextRevision,
    archivedRevisionId,
    finalScene,
  };
}

export function packageSingleMp4IntoShotFolder(params: {
  mp4AbsPath: string;
  shotName: string;
  pass?: string;
  fps?: number;
  promptText?: string;
  sceneData: SavedShotSceneSidecar;
  author: ShotAuthorKind;
}): {
  packagedMp4Abs: string;
  clipDirAbs: string;
  sceneFilePath: string | null;
  revision: number;
} {
  const resolvedMp4 = path.resolve(params.mp4AbsPath);
  const srcDir = path.dirname(resolvedMp4);
  // If already inside its own Shot Package folder (e.g. control_clay.mp4 inside SH01/), determine binDirAbs properly
  const parentIsPackage = isRecognizedShotPackageFolder(srcDir);
  const binDirAbs = parentIsPackage ? path.dirname(srcDir) : srcDir;
  const slug = sanitizeShotSlug(
    parentIsPackage ? path.basename(srcDir) : params.shotName
  );
  const clipDirAbs = path.join(binDirAbs, slug);
  fs.mkdirSync(clipDirAbs, { recursive: true });
  fs.mkdirSync(path.join(clipDirAbs, 'references'), { recursive: true });

  // Archive any existing scene + existing video pass BEFORE replacing!
  const persisted = persistEditableShotScene({
    binDirAbs,
    shotName: slug,
    sceneData: params.sceneData,
    author: params.author,
    promptText: params.promptText,
    archiveExistingVideos: true,
    forceWriteSceneFolder: true,
  });

  const inferredPass =
    params.pass ||
    (/_depth_/i.test(resolvedMp4)
      ? 'depth'
      : /_skeleton_/i.test(resolvedMp4)
      ? 'skeleton'
      : /_lineart_/i.test(resolvedMp4)
      ? 'lineart'
      : /_normal_/i.test(resolvedMp4)
      ? 'normal'
      : 'clay');

  const destMp4 = path.join(clipDirAbs, `control_${inferredPass}.mp4`);
  if (path.resolve(resolvedMp4) !== path.resolve(destMp4) && fs.existsSync(resolvedMp4)) {
    fs.renameSync(resolvedMp4, destMp4);
  }

  // Clean up loose timestamped sidecars from bin root
  for (const extra of [
    resolvedMp4.replace(/\.mp4$/i, '_prompt.txt'),
    resolvedMp4.replace(/\.mp4$/i, '_scene.zion.json'),
    `${resolvedMp4}.rawframes.sha256`,
  ]) {
    if (fs.existsSync(extra) && path.dirname(extra) === binDirAbs) {
      try {
        if (!params.promptText && extra.endsWith('_prompt.txt')) {
          const txt = fs.readFileSync(extra, 'utf8');
          fs.writeFileSync(path.join(clipDirAbs, 'prompt.txt'), txt, 'utf8');
        }
        fs.unlinkSync(extra);
      } catch {
        // ignore
      }
    }
  }

  if (params.promptText) {
    fs.writeFileSync(
      path.join(clipDirAbs, 'prompt.txt'),
      params.promptText.trim() + '\n',
      'utf8'
    );
  } else if (!fs.existsSync(path.join(clipDirAbs, 'prompt.txt'))) {
    fs.writeFileSync(
      path.join(clipDirAbs, 'prompt.txt'),
      'SHOT:Choreographed 3D camera move.\n',
      'utf8'
    );
  }

  // Discover all control_*.mp4 passes currently in clipDirAbs
  const controlVideos: Record<string, string> = {};
  for (const f of fs.readdirSync(clipDirAbs)) {
    const m = f.match(/^control_(clay|depth|lineart|skeleton|normal)\.mp4$/i);
    if (m) {
      controlVideos[m[1].toLowerCase()] = path.join(clipDirAbs, f);
    }
  }

  const manifestPath = path.join(clipDirAbs, 'zion_clip.json');
  let existingManifest: Record<string, unknown> = {};
  if (fs.existsSync(manifestPath)) {
    try {
      existingManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    } catch {
      existingManifest = {};
    }
  }
  const nextManifest = {
    ...existingManifest,
    schemaVersion: CURRENT_SCHEMA_VERSION,
    schema: existingManifest.schema || 'zion.happywan_clip_bundle.v5',
    packMode: existingManifest.packMode || 'single_or_multi_pass',
    guidance: persisted.finalScene.guidance || existingManifest.guidance || 'blocking',
    shotName: slug,
    clipDir: clipDirAbs,
    fps: params.fps || persisted.finalScene.exportFps || 24,
    primaryMotionVideo:
      controlVideos.clay ||
      controlVideos.depth ||
      Object.values(controlVideos)[0] ||
      destMp4,
    controlVideos,
    promptPath: path.join(clipDirAbs, 'prompt.txt'),
    revision: persisted.revision,
    lastEditedBy: params.author,
    updatedAt: persisted.finalScene.savedAt,
    editableScene: persisted.finalScene,
  };
  fs.writeFileSync(
    manifestPath,
    JSON.stringify(nextManifest, null, 2) + '\n',
    'utf8'
  );

  return {
    packagedMp4Abs: destMp4,
    clipDirAbs,
    sceneFilePath: persisted.sceneFilePath,
    revision: persisted.revision,
  };
}

export function listShotRevisions(params: {
  binDirAbs: string;
  shotName: string;
}): ProjectShotRevisionSummary[] {
  const slug = sanitizeShotSlug(params.shotName);
  const revRoot = path.join(
    path.resolve(params.binDirAbs),
    SHOT_SCENES_DIR,
    SHOT_REVISIONS_DIR,
    slug
  );
  if (!fs.existsSync(revRoot)) return [];

  const out: ProjectShotRevisionSummary[] = [];
  const entries = fs
    .readdirSync(revRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
    .sort((a, b) => b.name.localeCompare(a.name));

  for (const d of entries) {
    const dirAbs = path.join(revRoot, d.name);
    const sceneFile = path.join(dirAbs, 'scene.zion.json');
    if (!fs.existsSync(sceneFile)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(sceneFile, 'utf8'));
      const files = fs.readdirSync(dirAbs);
      out.push({
        revisionId: d.name,
        revision: Number(parsed.revision) || 1,
        author: parsed.lastEditedBy === 'human' ? 'human' : 'agent',
        savedAt: String(parsed.savedAt || fs.statSync(sceneFile).mtime.toISOString()),
        hasArchivedVideos: files.some((f) => f.endsWith('.mp4')),
      });
    } catch {
      // skip corrupt revision
    }
  }
  return out;
}

export function restoreShotRevision(params: {
  binDirAbs: string;
  shotName: string;
  revisionId: string;
}): {
  restoredScene: SavedShotSceneSidecar;
  revision: number;
  restoredVideos: string[];
} {
  const slug = sanitizeShotSlug(params.shotName);
  const binDirAbs = path.resolve(params.binDirAbs);
  const revId = path.basename(String(params.revisionId || ''));
  const revDirAbs = path.join(
    binDirAbs,
    SHOT_SCENES_DIR,
    SHOT_REVISIONS_DIR,
    slug,
    revId
  );
  const revSceneFile = path.join(revDirAbs, 'scene.zion.json');
  if (!fs.existsSync(revSceneFile)) {
    throw new Error(`Revision not found: ${revId}`);
  }

  const migrated = openAndMigrateJsonFileOnDisk<SavedShotSceneSidecar>(
    revSceneFile,
    'scene'
  );
  const revPromptPath = path.join(revDirAbs, 'prompt.txt');
  const revPrompt = fs.existsSync(revPromptPath)
    ? fs.readFileSync(revPromptPath, 'utf8')
    : undefined;

  const persisted = persistEditableShotScene({
    binDirAbs,
    shotName: slug,
    sceneData: migrated.data,
    author: 'human',
    promptText: revPrompt,
    archiveExistingVideos: true,
    forceWriteSceneFolder: true,
  });

  const restoredVideos: string[] = [];
  const clipDirAbs = path.join(binDirAbs, slug);
  const revFiles = fs.readdirSync(revDirAbs);
  const archivedMp4s = revFiles.filter((f) => f.endsWith('.mp4'));
  if (archivedMp4s.length > 0) {
    fs.mkdirSync(clipDirAbs, { recursive: true });
    for (const mp4 of archivedMp4s) {
      const dest = path.join(clipDirAbs, mp4);
      fs.copyFileSync(path.join(revDirAbs, mp4), dest);
      restoredVideos.push(dest);
    }
    if (fs.existsSync(path.join(revDirAbs, 'camera_data.json'))) {
      fs.copyFileSync(
        path.join(revDirAbs, 'camera_data.json'),
        path.join(clipDirAbs, 'camera_data.json')
      );
    }
  }

  return {
    restoredScene: persisted.finalScene,
    revision: persisted.revision,
    restoredVideos,
  };
}

export function tidyLooseFilesInBin(binDirAbs: string): {
  organizedShots: string[];
  movedImagesCount: number;
} {
  const resolvedBin = path.resolve(binDirAbs);
  if (!fs.existsSync(resolvedBin)) {
    return { organizedShots: [], movedImagesCount: 0 };
  }

  const entries = fs.readdirSync(resolvedBin, { withFileTypes: true });
  const looseMp4s = entries
    .filter(
      (e) =>
        e.isFile() &&
        e.name.toLowerCase().endsWith('.mp4') &&
        !/_ANIMATIC\.mp4$/i.test(e.name)
    )
    .map((e) => e.name)
    .sort(); // chronological order so latest timestamp lands as active version!

  const organizedSet = new Set<string>();
  for (const mp4Name of looseMp4s) {
    const mp4Abs = path.join(resolvedBin, mp4Name);
    const baseName = mp4Name.slice(0, -4);
    const cleanDisplay = baseName
      .replace(/_\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}$/, '')
      .replace(/_(clay|depth|normal|lineart|skeleton)_\d{2}fps$/i, '')
      .replace(/_(clay|depth|normal|lineart|skeleton)$/i, '');
    const shotSlug = sanitizeShotSlug(cleanDisplay || baseName);

    const sidecarAbs = path.join(resolvedBin, `${baseName}_scene.zion.json`);
    const promptAbs = path.join(resolvedBin, `${baseName}_prompt.txt`);
    const promptText = fs.existsSync(promptAbs)
      ? fs.readFileSync(promptAbs, 'utf8')
      : undefined;

    let sceneData: SavedShotSceneSidecar;
    if (fs.existsSync(sidecarAbs)) {
      sceneData = openAndMigrateJsonFileOnDisk<SavedShotSceneSidecar>(
        sidecarAbs,
        'scene'
      ).data;
    } else {
      sceneData =
        readExistingEditableShotScene(resolvedBin, shotSlug) ||
        buildEditableSceneFromSyncedState(null, {
          shotName: shotSlug,
          lastEditedBy: 'agent',
        });
    }

    const fpsMatch = baseName.match(/_(\d{2})fps/i);
    const fps = fpsMatch ? Number(fpsMatch[1]) : 24;

    packageSingleMp4IntoShotFolder({
      mp4AbsPath: mp4Abs,
      shotName: shotSlug,
      fps,
      promptText,
      sceneData,
      author: sceneData.lastEditedBy || 'agent',
    });
    organizedSet.add(shotSlug);
  }

  // Also tidy loose contact-sheet / snapshot JPEGs into 00_Contact_Sheets_&_QC/
  let movedImagesCount = 0;
  const refreshedEntries = fs.readdirSync(resolvedBin, { withFileTypes: true });
  for (const e of refreshedEntries) {
    if (!e.isFile()) continue;
    if (/\.(jpg|jpeg|png)$/i.test(e.name) && !e.name.startsWith('.')) {
      const qcDir = path.join(resolvedBin, SHOT_QC_DIR);
      fs.mkdirSync(qcDir, { recursive: true });
      const dst = path.join(qcDir, e.name);
      if (!fs.existsSync(dst)) {
        fs.renameSync(path.join(resolvedBin, e.name), dst);
        movedImagesCount++;
      }
    }
  }

  return {
    organizedShots: Array.from(organizedSet),
    movedImagesCount,
  };
}
