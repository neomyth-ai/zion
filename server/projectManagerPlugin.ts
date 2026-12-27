import type { Plugin } from 'vite';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  CURRENT_SCHEMA_VERSION,
  migrateZionDocument,
} from '../src/shared/schemaMigrations';
import {
  assertWritableSchemaDocument,
  openAndMigrateJsonFileOnDisk,
} from './schemaFileStore';
import {
  readZionUserSettings,
  resolveActiveProjectsRoot,
  writeZionUserSettings,
} from './zionSettings';
import { movePathToMacOsTrash } from './avEncoderBridge';
import type { SavedShotSceneSidecar } from '../src/types/project';
import {
  computeShotDurationFromScene,
  isPathInsideActiveProjectsRoot,
  isRecognizedShotPackageFolder,
  listShotRevisions,
  packageSingleMp4IntoShotFolder,
  persistEditableShotScene,
  readExistingEditableShotScene,
  restoreShotRevision,
  sanitizeShotSlug,
  SHOT_QC_DIR,
  SHOT_REVISIONS_DIR,
  SHOT_SCENES_DIR,
  summarizeShotLenses,
  tidyLooseFilesInBin,
} from './shotPackageStore';

interface ProjectMetaDisk {
  schemaVersion?: string;
  id: string;
  name: string;
  description: string;
  aspectRatio: '9:16' | '16:9' | '2.39:1';
  template: 'microdrama' | 'film' | 'blank';
  defaultFolderRelPath: string;
  createdAt: string;
  updatedAt: string;
  takeStatuses?: Record<string, 'unreviewed' | 'approved' | 'not_good'>;
}

interface FolderNodeDisk {
  name: string;
  relPath: string;
  absPath: string;
  isNotGood: boolean;
  directTakeCount: number;
  totalTakeCount: number;
  looseLegacyFileCount?: number;
  children: FolderNodeDisk[];
}

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res: ServerResponse, status: number, data: unknown) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(data, null, 2));
}

function sanitizeFolderSegment(raw: string): string {
  return raw
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 72);
}

function slugifyProjectId(name: string): string {
  const cleaned = sanitizeFolderSegment(name);
  return cleaned || `Project_${Date.now()}`;
}

function safeResolveInside(rootAbs: string, relPath: string): string {
  const normalizedRel = (relPath || '').replace(/^[/\\]+/, '');
  const resolved = path.resolve(rootAbs, normalizedRel);
  if (resolved !== rootAbs && !resolved.startsWith(rootAbs + path.sep)) {
    throw new Error('Path outside project root is forbidden');
  }
  return resolved;
}

export function zionProjectManagerPlugin(): Plugin {
  const startupSettings = readZionUserSettings();
  if (startupSettings.missingSavedRoot) {
    console.warn(
      `[Zion Project Manager] WARNING: Saved workspaceRoot not found: ${startupSettings.missingSavedRoot} (${startupSettings.source})`
    );
  } else {
    console.log(
      `[Zion Project Manager] Active workspaceRoot: ${startupSettings.workspaceRoot} | projectsRoot: ${startupSettings.projectsRoot} (${startupSettings.source})`
    );
  }

  const getProjectsRoot = () => resolveActiveProjectsRoot();

  const ensureProjectsRoot = () => {
    const settings = readZionUserSettings();
    if (settings.missingSavedRoot) {
      throw new Error(
        `Saved workspace folder not found: ${settings.missingSavedRoot}. Please choose your workspace folder.`
      );
    }
    const root = getProjectsRoot();
    fs.mkdirSync(root, { recursive: true });
    return root;
  };

  const readProjectMeta = (
    projectId: string
  ): {
    rootAbs: string;
    meta: ProjectMetaDisk;
    readOnly: boolean;
    readOnlyReason: string | null;
  } => {
    const projectsRoot = ensureProjectsRoot();
    const rootAbs = safeResolveInside(projectsRoot, projectId);
    const metaPath = path.join(rootAbs, 'project.json');
    if (!fs.existsSync(metaPath)) {
      throw new Error(`Project not found: ${projectId}`);
    }
    // Pure read-only in-memory schema normalization on GET so browsing never mutates files inside projects/
    const rawParsed = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as Record<
      string,
      unknown
    >;
    const migrated = migrateZionDocument<ProjectMetaDisk>(rawParsed, 'project');
    return {
      rootAbs,
      meta: migrated.data,
      readOnly: migrated.readOnly,
      readOnlyReason: migrated.readOnlyReason,
    };
  };

  const writeProjectMeta = (rootAbs: string, meta: ProjectMetaDisk) => {
    const metaPath = path.join(rootAbs, 'project.json');
    if (fs.existsSync(metaPath)) {
      openAndMigrateJsonFileOnDisk<ProjectMetaDisk>(metaPath, 'project');
    }
    assertWritableSchemaDocument(metaPath, 'project');
    meta.schemaVersion = CURRENT_SCHEMA_VERSION;
    meta.updatedAt = new Date().toISOString();
    fs.writeFileSync(
      metaPath,
      JSON.stringify(meta, null, 2) + '\n',
      'utf8'
    );
  };

  const scanProjectDirectory = (projectId: string) => {
    const { rootAbs, meta, readOnly, readOnlyReason } = readProjectMeta(projectId);
    const takeStatuses = meta.takeStatuses ?? {};
    const takes: Array<Record<string, unknown>> = [];
    let folderCount = 0;

    const walkFolder = (dirAbs: string, relPath: string): FolderNodeDisk => {
      const entries = fs.readdirSync(dirAbs, { withFileTypes: true });
      const children: FolderNodeDisk[] = [];
      let directTakes = 0;

      const isFolderNotGood = relPath
        .split('/')
        .some((seg) => seg.toUpperCase() === 'NOT GOOD');

      const allSubDirs = entries
        .filter(
          (e) =>
            e.isDirectory() &&
            !e.name.startsWith('.') &&
            e.name !== SHOT_SCENES_DIR &&
            e.name !== SHOT_REVISIONS_DIR &&
            e.name !== SHOT_QC_DIR
        )
        .sort((a, b) => {
          // Keep NOT GOOD at the bottom of its parent folder for clean visual scanning
          const aNg = a.name.toUpperCase() === 'NOT GOOD' ? 1 : 0;
          const bNg = b.name.toUpperCase() === 'NOT GOOD' ? 1 : 0;
          if (aNg !== bNg) return aNg - bNg;
          return a.name.localeCompare(b.name, undefined, { numeric: true });
        });

      const seenShotSlugsInBin = new Set<string>();

      for (const d of allSubDirs) {
        const subDirAbs = path.join(dirAbs, d.name);
        const childRel = relPath ? `${relPath}/${d.name}` : d.name;

        // 1. Unified Shot Package Folder (<Bin>/<ShotName>/): treat as ONE clean Shot in this bin!
        if (isRecognizedShotPackageFolder(subDirAbs)) {
          directTakes++;
          seenShotSlugsInBin.add(d.name);

          let manifestObj: Record<string, unknown> | null = null;
          let manifestFileName: string | null = null;
          for (const mf of ['zion_clip.json', 'happywan_clip.json', 'shot_package.json']) {
            const mp = path.join(subDirAbs, mf);
            if (fs.existsSync(mp)) {
              manifestFileName = mf;
              try {
                manifestObj = JSON.parse(fs.readFileSync(mp, 'utf8'));
              } catch {
                manifestObj = null;
              }
              break;
            }
          }

          const dedicatedSceneAbs = path.join(
            dirAbs,
            SHOT_SCENES_DIR,
            `${d.name}.zion.json`
          );
          const hasDedicatedScene = fs.existsSync(dedicatedSceneAbs);
          const embeddedScene =
            manifestObj?.editableScene &&
            typeof manifestObj.editableScene === 'object'
              ? (manifestObj.editableScene as Partial<SavedShotSceneSidecar>)
              : null;
          const loadedScene =
            readExistingEditableShotScene(dirAbs, d.name) || embeddedScene;

          const subFiles = fs
            .readdirSync(subDirAbs, { withFileTypes: true })
            .filter((x) => x.isFile() && x.name.toLowerCase().endsWith('.mp4'))
            .map((x) => x.name)
            .sort();

          const passOrder: Record<string, number> = {
            clay: 0,
            depth: 1,
            lineart: 2,
            skeleton: 3,
            normal: 4,
            unknown: 5,
          };
          const availablePasses = subFiles
            .map((fn) => {
              const fAbs = path.join(subDirAbs, fn);
              const fRel = `${childRel}/${fn}`;
              const st = fs.statSync(fAbs);
              let p:
                | 'clay'
                | 'depth'
                | 'normal'
                | 'lineart'
                | 'skeleton'
                | 'unknown' = 'unknown';
              if (/depth/i.test(fn)) p = 'depth';
              else if (/clay/i.test(fn)) p = 'clay';
              else if (/lineart/i.test(fn)) p = 'lineart';
              else if (/skeleton/i.test(fn)) p = 'skeleton';
              else if (/normal/i.test(fn)) p = 'normal';
              return {
                pass: p,
                mp4RelPath: fRel,
                mp4AbsPath: fAbs,
                mediaUrl: `/api/projects/media?projectId=${encodeURIComponent(
                  projectId
                )}&relPath=${encodeURIComponent(fRel)}`,
                sizeBytes: st.size,
                mtimeIso: st.mtime.toISOString(),
                birthtimeIso: st.birthtime.toISOString(),
              };
            })
            .sort((a, b) => (passOrder[a.pass] ?? 9) - (passOrder[b.pass] ?? 9));

          const primaryVideo = availablePasses[0] ?? null;
          const totalBytes = availablePasses.reduce((s, x) => s + x.sizeBytes, 0);
          const promptAbs = path.join(subDirAbs, 'prompt.txt');
          const hasPrompt = fs.existsSync(promptAbs);
          const promptText = hasPrompt
            ? fs.readFileSync(promptAbs, 'utf8').trim()
            : typeof manifestObj?.prompt === 'string'
            ? String(manifestObj.prompt).trim()
            : null;

          const sceneRelPath = hasDedicatedScene
            ? relPath
              ? `${relPath}/${SHOT_SCENES_DIR}/${d.name}.zion.json`
              : `${SHOT_SCENES_DIR}/${d.name}.zion.json`
            : embeddedScene && manifestFileName
            ? `${childRel}/${manifestFileName}`
            : null;

          const revisionsCount = listShotRevisions({
            binDirAbs: dirAbs,
            shotName: d.name,
          }).length;

          const statusKey = primaryVideo ? primaryVideo.mp4RelPath : childRel;
          const status = isFolderNotGood
            ? 'not_good'
            : takeStatuses[childRel] ??
              takeStatuses[statusKey] ??
              'unreviewed';

          const folderStat = fs.statSync(subDirAbs);
          const createdIso =
            primaryVideo?.birthtimeIso || folderStat.birthtime.toISOString();
          const updatedIso =
            loadedScene?.savedAt ||
            (typeof manifestObj?.updatedAt === 'string'
              ? manifestObj.updatedAt
              : primaryVideo?.mtimeIso || folderStat.mtime.toISOString());

          takes.push({
            id: primaryVideo ? primaryVideo.mp4RelPath : childRel,
            baseName: d.name,
            displayName: d.name,
            shotName: d.name,
            isShotPackage: true,
            shotPackageRelPath: childRel,
            hasVideo: Boolean(primaryVideo),
            pass: primaryVideo ? primaryVideo.pass : 'clay',
            availablePasses: availablePasses.map(
              ({ pass: p, mp4RelPath: r, mediaUrl: u, sizeBytes: sz }) => ({
                pass: p,
                mp4RelPath: r,
                mediaUrl: u,
                sizeBytes: sz,
              })
            ),
            fps:
              Number(manifestObj?.fps) ||
              Number(loadedScene?.exportFps) ||
              24,
            folderRelPath: relPath,
            mp4RelPath: primaryVideo ? primaryVideo.mp4RelPath : childRel,
            mp4AbsPath: primaryVideo ? primaryVideo.mp4AbsPath : subDirAbs,
            mediaUrl: primaryVideo ? primaryVideo.mediaUrl : '',
            promptRelPath: hasPrompt ? `${childRel}/prompt.txt` : null,
            promptText,
            sceneRelPath,
            hasSceneSidecar: Boolean(sceneRelPath),
            revision:
              Number(loadedScene?.revision) ||
              Number(manifestObj?.revision) ||
              1,
            revisionsCount,
            lastEditedBy:
              loadedScene?.lastEditedBy === 'human' ||
              manifestObj?.lastEditedBy === 'human'
                ? 'human'
                : 'agent',
            guidance:
              (loadedScene?.guidance as 'camera' | 'blocking' | 'full') ||
              (manifestObj?.guidance as 'camera' | 'blocking' | 'full') ||
              undefined,
            actorProxy: loadedScene?.actorProxy,
            controlPack:
              String(
                loadedScene?.controlPack ||
                  manifestObj?.packMode ||
                  ''
              ) || null,
            lensSummary: summarizeShotLenses(loadedScene?.keyframes),
            lightsCount: Array.isArray(loadedScene?.lights)
              ? loadedScene!.lights!.length
              : 0,
            durationSec: computeShotDurationFromScene(loadedScene),
            status,
            sizeBytes: totalBytes,
            createdAt: createdIso,
            updatedAt: updatedIso,
          });
          continue;
        }

        folderCount++;
        children.push(walkFolder(subDirAbs, childRel));
      }

      // 2. Also surface 3D-only saved shot drafts in `00_3D_Shots/*.zion.json` that don't have a rendered folder yet!
      const scenesDirAbs = path.join(dirAbs, SHOT_SCENES_DIR);
      if (fs.existsSync(scenesDirAbs) && fs.statSync(scenesDirAbs).isDirectory()) {
        const draftFiles = fs
          .readdirSync(scenesDirAbs, { withFileTypes: true })
          .filter((e) => e.isFile() && e.name.endsWith('.zion.json'))
          .sort((a, b) => a.name.localeCompare(b.name));

        for (const df of draftFiles) {
          const shotSlug = df.name.replace(/\.zion\.json$/i, '');
          if (seenShotSlugsInBin.has(shotSlug)) continue;
          seenShotSlugsInBin.add(shotSlug);
          directTakes++;

          const sceneAbs = path.join(scenesDirAbs, df.name);
          const sceneRel = relPath
            ? `${relPath}/${SHOT_SCENES_DIR}/${df.name}`
            : `${SHOT_SCENES_DIR}/${df.name}`;
          const st = fs.statSync(sceneAbs);
          const loaded = readExistingEditableShotScene(dirAbs, shotSlug);
          const revisionsCount = listShotRevisions({
            binDirAbs: dirAbs,
            shotName: shotSlug,
          }).length;
          const status = isFolderNotGood
            ? 'not_good'
            : takeStatuses[sceneRel] ?? 'unreviewed';

          takes.push({
            id: sceneRel,
            baseName: shotSlug,
            displayName: shotSlug,
            shotName: shotSlug,
            isShotPackage: true,
            shotPackageRelPath: relPath ? `${relPath}/${shotSlug}` : shotSlug,
            hasVideo: false,
            pass: 'clay',
            availablePasses: [],
            fps: Number(loaded?.exportFps) || 24,
            folderRelPath: relPath,
            mp4RelPath: sceneRel,
            mp4AbsPath: sceneAbs,
            mediaUrl: '',
            promptRelPath: null,
            promptText: loaded?.generationPrompt || null,
            sceneRelPath: sceneRel,
            hasSceneSidecar: true,
            revision: Number(loaded?.revision) || 1,
            revisionsCount,
            lastEditedBy: loaded?.lastEditedBy === 'human' ? 'human' : 'agent',
            guidance: loaded?.guidance,
            actorProxy: loaded?.actorProxy,
            controlPack: loaded?.controlPack ? String(loaded.controlPack) : null,
            lensSummary: summarizeShotLenses(loaded?.keyframes),
            lightsCount: Array.isArray(loaded?.lights) ? loaded!.lights!.length : 0,
            durationSec: computeShotDurationFromScene(loaded),
            status,
            sizeBytes: st.size,
            createdAt: st.birthtime.toISOString(),
            updatedAt: loaded?.savedAt || st.mtime.toISOString(),
          });
        }
      }

      // 3. Scan flat `.mp4` files (legacy loose takes or `*_ANIMATIC.mp4`)
      const mp4Files = entries
        .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.mp4'))
        .sort((a, b) => a.name.localeCompare(b.name));

      const looseLegacyFileCount = mp4Files.filter(
        (e) => !/_ANIMATIC\.mp4$/i.test(e.name)
      ).length;

      for (const f of mp4Files) {
        directTakes++;
        const mp4Abs = path.join(dirAbs, f.name);
        const mp4Rel = relPath ? `${relPath}/${f.name}` : f.name;
        const baseName = f.name.slice(0, -4);
        const stat = fs.statSync(mp4Abs);

        const promptAbs = path.join(dirAbs, `${baseName}_prompt.txt`);
        const hasPrompt = fs.existsSync(promptAbs);
        const promptText = hasPrompt
          ? fs.readFileSync(promptAbs, 'utf8').trim()
          : null;

        const sceneAbs = path.join(dirAbs, `${baseName}_scene.zion.json`);
        const hasScene = fs.existsSync(sceneAbs);

        let pass:
          | 'clay'
          | 'depth'
          | 'normal'
          | 'lineart'
          | 'skeleton'
          | 'unknown' = 'unknown';
        if (/_depth_/i.test(baseName)) pass = 'depth';
        else if (/_skeleton_/i.test(baseName)) pass = 'skeleton';
        else if (/_normal_/i.test(baseName)) pass = 'normal';
        else if (/_lineart_/i.test(baseName)) pass = 'lineart';
        else if (/_clay_/i.test(baseName)) pass = 'clay';

        const fpsMatch = baseName.match(/_(\d{2})fps/i);
        const fps = fpsMatch ? Number(fpsMatch[1]) : null;

        const displayName = baseName
          .replace(/_\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}$/, '')
          .replace(/_(clay|depth|normal|lineart|skeleton)_\d{2}fps$/i, '');

        const status = isFolderNotGood
          ? 'not_good'
          : takeStatuses[mp4Rel] ?? 'unreviewed';

        takes.push({
          id: mp4Rel,
          baseName,
          displayName,
          hasVideo: true,
          pass,
          fps,
          folderRelPath: relPath,
          mp4RelPath: mp4Rel,
          mp4AbsPath: mp4Abs,
          mediaUrl: `/api/projects/media?projectId=${encodeURIComponent(
            projectId
          )}&relPath=${encodeURIComponent(mp4Rel)}`,
          promptRelPath: hasPrompt
            ? relPath
              ? `${relPath}/${baseName}_prompt.txt`
              : `${baseName}_prompt.txt`
            : null,
          promptText,
          sceneRelPath: hasScene
            ? relPath
              ? `${relPath}/${baseName}_scene.zion.json`
              : `${baseName}_scene.zion.json`
            : null,
          hasSceneSidecar: hasScene,
          status,
          sizeBytes: stat.size,
          createdAt: stat.birthtime.toISOString(),
          updatedAt: stat.mtime.toISOString(),
        });
      }

      const childSum = children.reduce((acc, c) => acc + c.totalTakeCount, 0);
      const nodeName = relPath ? path.basename(dirAbs) : meta.name;

      return {
        name: nodeName,
        relPath,
        absPath: dirAbs,
        isNotGood: isFolderNotGood,
        directTakeCount: directTakes,
        totalTakeCount: directTakes + childSum,
        looseLegacyFileCount,
        children,
      };
    };

    const rootTree = walkFolder(rootAbs, '');
    // Sort takes newest first
    takes.sort((a, b) =>
      String(b.createdAt).localeCompare(String(a.createdAt))
    );

    const approvedCount = takes.filter((t) => t.status === 'approved').length;
    const outtakeCount = takes.filter((t) => t.status === 'not_good').length;
    const heroTake =
      takes.find(
        (t) => t.hasVideo !== false && t.status !== 'not_good' && t.pass !== 'depth'
      ) ??
      takes.find((t) => t.hasVideo !== false && t.status !== 'not_good') ??
      takes.find((t) => t.hasVideo !== false) ??
      null;

    const summary = {
      id: meta.id,
      name: meta.name,
      description: meta.description,
      aspectRatio: meta.aspectRatio,
      template: meta.template,
      rootAbsPath: rootAbs,
      defaultFolderRelPath: meta.defaultFolderRelPath,
      createdAt: meta.createdAt,
      updatedAt: meta.updatedAt,
      folderCount,
      takeCount: takes.length,
      approvedCount,
      outtakeCount,
      latestTakeMediaUrl: heroTake ? String(heroTake.mediaUrl) : null,
      latestTakeName: heroTake ? String(heroTake.displayName) : null,
      schemaVersion: meta.schemaVersion || CURRENT_SCHEMA_VERSION,
      readOnly,
      readOnlyReason,
    };

    return { project: summary, rootTree, takes, meta, rootAbs };
  };

  return {
    name: 'zion-project-manager',
    configureServer(server) {
      // 0a. NATIVE MACOS / WINDOWS FOLDER PICKER FOR WORKSPACE / PROJECTS ROOT
      server.middlewares.use('/api/settings/pick-folder', async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { error: 'Method Not Allowed' });
          return;
        }
        try {
          if (process.platform === 'win32') {
            const psScript = [
              'Add-Type -AssemblyName System.Windows.Forms',
              '$dlg = New-Object System.Windows.Forms.FolderBrowserDialog',
              '$dlg.Description = "Choose Zion Workspace or Projects Folder:"',
              '$dlg.ShowNewFolderButton = $true',
              'if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $dlg.SelectedPath }',
            ].join('; ');
            const pickedWin = execFileSync(
              'powershell.exe',
              ['-NoProfile', '-STA', '-WindowStyle', 'Hidden', '-Command', psScript],
              { encoding: 'utf8', timeout: 120_000, windowsHide: true }
            )
              .trim()
              .replace(/[\\/]+$/, '');
            if (!pickedWin) {
              sendJson(res, 200, { ok: false, cancelled: true });
              return;
            }
            const updatedWin = writeZionUserSettings({ workspaceRoot: pickedWin });
            sendJson(res, 200, { ok: true, settings: updatedWin });
            return;
          }
          if (process.platform !== 'darwin') {
            sendJson(res, 400, {
              ok: false,
              error: 'Native folder picker is only supported on macOS and Windows. Enter path manually.',
            });
            return;
          }
          const picked = execFileSync(
            '/usr/bin/osascript',
            [
              '-e',
              'POSIX path of (choose folder with prompt "Choose Zion Workspace or Projects Folder:")',
            ],
            { encoding: 'utf8', timeout: 120_000 }
          )
            .trim()
            .replace(/\/+$/, '');
          if (!picked) {
            sendJson(res, 200, { ok: false, cancelled: true });
            return;
          }
          const updated = writeZionUserSettings({ workspaceRoot: picked });
          sendJson(res, 200, { ok: true, settings: updated });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (/User canceled|-128/i.test(msg)) {
            sendJson(res, 200, { ok: false, cancelled: true });
            return;
          }
          sendJson(res, 400, { ok: false, error: msg });
        }
      });

      // 0b. REVEAL ACTIVE WORKSPACE / PROJECTS ROOT IN FINDER / WINDOWS EXPLORER
      server.middlewares.use('/api/settings/reveal-root', async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { error: 'Method Not Allowed' });
          return;
        }
        const cur = readZionUserSettings();
        if (cur.missingSavedRoot || !fs.existsSync(cur.workspaceRoot)) {
          sendJson(res, 404, {
            ok: false,
            error: `Folder not found on disk: ${cur.missingSavedRoot || cur.workspaceRoot}`,
          });
          return;
        }
        const target = fs.existsSync(cur.projectsRoot)
          ? cur.projectsRoot
          : cur.workspaceRoot;
        if (process.platform === 'win32') {
          spawn('explorer.exe', [path.win32.normalize(target)], {
            detached: true,
            stdio: 'ignore',
            windowsHide: true,
          }).unref();
        } else {
          spawn('/usr/bin/open', [target], { detached: true, stdio: 'ignore' }).unref();
        }
        sendJson(res, 200, { ok: true, opened: target });
      });

      // 0. USER SETTINGS (UNIFIED ZION_HOME -> config.json workspaceRoot -> Drive -> ~/Movies)
      server.middlewares.use('/api/settings', async (req, res) => {
        if (req.method === 'GET') {
          sendJson(res, 200, { ok: true, settings: readZionUserSettings() });
          return;
        }
        if (req.method === 'POST') {
          try {
            const body = await readJsonBody(req);
            const updated = writeZionUserSettings({
              workspaceRoot:
                typeof body.workspaceRoot === 'string'
                  ? body.workspaceRoot
                  : undefined,
              projectsRoot:
                typeof body.projectsRoot === 'string'
                  ? body.projectsRoot
                  : undefined,
              allowCreateIfMissing: body.allowCreateIfMissing === true,
            });
            sendJson(res, 200, { ok: true, settings: updated });
          } catch (err) {
            sendJson(res, 400, {
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            });
          }
          return;
        }
        sendJson(res, 405, { error: 'Method Not Allowed' });
      });

      // 1. LIST ALL PROJECTS
      server.middlewares.use('/api/projects/list', (req, res) => {
        if (req.method !== 'GET') {
          sendJson(res, 405, { error: 'Method Not Allowed' });
          return;
        }
        try {
          const settings = readZionUserSettings();
          if (settings.missingSavedRoot) {
            // Never fall back silently when a saved workspaceRoot is missing!
            sendJson(res, 200, {
              ok: true,
              workspaceRoot: settings.workspaceRoot,
              projectsRoot: settings.projectsRoot,
              source: settings.source,
              missingSavedRoot: settings.missingSavedRoot,
              projects: [],
            });
            return;
          }
          const projectsRoot = ensureProjectsRoot();
          const dirs = fs
            .readdirSync(projectsRoot, { withFileTypes: true })
            .filter((d) => d.isDirectory() && !d.name.startsWith('.'));

          const projects = [];
          for (const d of dirs) {
            const metaFile = path.join(projectsRoot, d.name, 'project.json');
            if (!fs.existsSync(metaFile)) continue;
            try {
              const scanned = scanProjectDirectory(d.name);
              projects.push(scanned.project);
            } catch {
              // skip corrupt
            }
          }

          projects.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
          sendJson(res, 200, {
            ok: true,
            workspaceRoot: settings.workspaceRoot,
            projectsRoot,
            source: settings.source,
            missingSavedRoot: null,
            projects,
          });
        } catch (err) {
          sendJson(res, 500, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      });

      // 2. CREATE NEW PROJECT WITH HIERARCHICAL TEMPLATE
      server.middlewares.use('/api/projects/create', async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { error: 'Method Not Allowed' });
          return;
        }
        try {
          const projectsRoot = ensureProjectsRoot();
          const body = await readJsonBody(req);
          const rawName = String(body.name ?? '').trim();
          if (!rawName) {
            sendJson(res, 400, { ok: false, error: 'Project name is required' });
            return;
          }

          let projectId = slugifyProjectId(rawName);
          let rootAbs = safeResolveInside(projectsRoot, projectId);
          if (fs.existsSync(path.join(rootAbs, 'project.json'))) {
            projectId = `${projectId}_${Date.now().toString().slice(-4)}`;
            rootAbs = safeResolveInside(projectsRoot, projectId);
          }

          fs.mkdirSync(rootAbs, { recursive: true });

          const aspectRatio = (
            ['9:16', '16:9', '2.39:1'].includes(String(body.aspectRatio))
              ? body.aspectRatio
              : '9:16'
          ) as '9:16' | '16:9' | '2.39:1';

          const template = (
            ['microdrama', 'film', 'blank'].includes(String(body.template))
              ? body.template
              : 'microdrama'
          ) as 'microdrama' | 'film' | 'blank';

          let defaultFolderRelPath = '';

          if (template === 'microdrama') {
            const folders = [
              '01_Locations_&_Cast',
              '02_Episodes/Episode 01',
              '02_Episodes/Episode 01/NOT GOOD',
              '02_Episodes/Episode 02',
              '02_Episodes/Episode 02/NOT GOOD',
            ];
            for (const f of folders) {
              fs.mkdirSync(path.join(rootAbs, f), { recursive: true });
            }
            defaultFolderRelPath = '02_Episodes/Episode 01';
          } else if (template === 'film') {
            const folders = [
              '01_Locations_&_Cast',
              '02_Scenes/Scene 01',
              '02_Scenes/Scene 01/NOT GOOD',
              '02_Scenes/Scene 02',
              '02_Scenes/Scene 02/NOT GOOD',
            ];
            for (const f of folders) {
              fs.mkdirSync(path.join(rootAbs, f), { recursive: true });
            }
            defaultFolderRelPath = '02_Scenes/Scene 01';
          } else {
            fs.mkdirSync(path.join(rootAbs, 'NOT GOOD'), { recursive: true });
            defaultFolderRelPath = '';
          }

          const now = new Date().toISOString();
          const meta: ProjectMetaDisk = {
            schemaVersion: CURRENT_SCHEMA_VERSION,
            id: projectId,
            name: rawName,
            description: String(body.description ?? '').trim(),
            aspectRatio,
            template,
            defaultFolderRelPath,
            createdAt: now,
            updatedAt: now,
            takeStatuses: {},
          };
          writeProjectMeta(rootAbs, meta);

          const scanned = scanProjectDirectory(projectId);
          sendJson(res, 200, {
            ok: true,
            project: scanned.project,
            rootTree: scanned.rootTree,
            takes: scanned.takes,
          });
        } catch (err) {
          sendJson(res, 500, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      });

      // 3. GET NESTED FOLDER TREE & TAKES FOR A PROJECT
      server.middlewares.use('/api/projects/tree', (req, res) => {
        if (req.method !== 'GET') {
          sendJson(res, 405, { error: 'Method Not Allowed' });
          return;
        }
        try {
          const url = new URL(req.url ?? '/', 'http://127.0.0.1');
          const projectId = url.searchParams.get('projectId') ?? '';
          if (!projectId) {
            sendJson(res, 400, { ok: false, error: 'Missing projectId' });
            return;
          }
          const scanned = scanProjectDirectory(projectId);
          sendJson(res, 200, {
            ok: true,
            project: scanned.project,
            rootTree: scanned.rootTree,
            takes: scanned.takes,
          });
        } catch (err) {
          sendJson(res, 404, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      });

      // 4. CREATE NESTED SUBFOLDER (OR NEW EPISODE + NOT GOOD)
      server.middlewares.use('/api/projects/mkdir', async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { error: 'Method Not Allowed' });
          return;
        }
        try {
          const body = await readJsonBody(req);
          const projectId = String(body.projectId ?? '');
          const parentRel = String(body.parentRelPath ?? '');
          const rawFolderName = sanitizeFolderSegment(
            String(body.folderName ?? '')
          );
          if (!projectId || !rawFolderName) {
            sendJson(res, 400, {
              ok: false,
              error: 'projectId and folderName are required',
            });
            return;
          }

          const { rootAbs, meta } = readProjectMeta(projectId);
          const parentAbs = safeResolveInside(rootAbs, parentRel);
          const targetAbs = safeResolveInside(parentAbs, rawFolderName);
          // Re-verify inside rootAbs
          safeResolveInside(rootAbs, path.relative(rootAbs, targetAbs));

          fs.mkdirSync(targetAbs, { recursive: true });
          if (body.addNotGoodSubfolder) {
            fs.mkdirSync(path.join(targetAbs, 'NOT GOOD'), { recursive: true });
          }

          const createdRel = path
            .relative(rootAbs, targetAbs)
            .split(path.sep)
            .join('/');

          meta.defaultFolderRelPath = createdRel;
          writeProjectMeta(rootAbs, meta);

          const scanned = scanProjectDirectory(projectId);
          sendJson(res, 200, {
            ok: true,
            createdRelPath: createdRel,
            createdAbsPath: targetAbs,
            project: scanned.project,
            rootTree: scanned.rootTree,
            takes: scanned.takes,
          });
        } catch (err) {
          sendJson(res, 500, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      });

      // 5. RENAME FOLDER
      server.middlewares.use('/api/projects/rename-folder', async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { error: 'Method Not Allowed' });
          return;
        }
        try {
          const body = await readJsonBody(req);
          const projectId = String(body.projectId ?? '');
          const folderRel = String(body.folderRelPath ?? '');
          const newName = sanitizeFolderSegment(String(body.newName ?? ''));
          if (!projectId || !folderRel || !newName) {
            sendJson(res, 400, {
              ok: false,
              error: 'projectId, folderRelPath, and newName are required',
            });
            return;
          }

          const { rootAbs, meta } = readProjectMeta(projectId);
          const oldAbs = safeResolveInside(rootAbs, folderRel);
          if (oldAbs === rootAbs) {
            throw new Error('Cannot rename project root folder via this endpoint');
          }
          const newAbs = path.join(path.dirname(oldAbs), newName);
          safeResolveInside(rootAbs, path.relative(rootAbs, newAbs));
          if (fs.existsSync(newAbs)) {
            throw new Error(`A folder named "${newName}" already exists here`);
          }

          fs.renameSync(oldAbs, newAbs);
          const newRel = path.relative(rootAbs, newAbs).split(path.sep).join('/');
          if (meta.defaultFolderRelPath === folderRel) {
            meta.defaultFolderRelPath = newRel;
          }
          writeProjectMeta(rootAbs, meta);

          const scanned = scanProjectDirectory(projectId);
          sendJson(res, 200, {
            ok: true,
            newRelPath: newRel,
            project: scanned.project,
            rootTree: scanned.rootTree,
            takes: scanned.takes,
          });
        } catch (err) {
          sendJson(res, 500, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      });

      // 6. TAKE APPROVAL / MOVE TO "NOT GOOD" / MOVE TO ANY SUBFOLDER / RENAME
      server.middlewares.use('/api/projects/take-action', async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { error: 'Method Not Allowed' });
          return;
        }
        try {
          const body = await readJsonBody(req);
          const projectId = String(body.projectId ?? '');
          const mp4RelPath = String(body.mp4RelPath ?? '');
          const action = String(body.action ?? '');

          const { rootAbs, meta } = readProjectMeta(projectId);
          meta.takeStatuses = meta.takeStatuses ?? {};

          const srcMp4Abs = safeResolveInside(rootAbs, mp4RelPath);
          if (!fs.existsSync(srcMp4Abs)) {
            throw new Error(`Take file not found: ${mp4RelPath}`);
          }

          // Detect whether this take belongs to an organized Shot Package (<Bin>/<ShotName>/ or 00_3D_Shots/<ShotName>.zion.json)
          const parentOfSrc = path.dirname(srcMp4Abs);
          const isDirectoryPackage =
            fs.statSync(srcMp4Abs).isDirectory() &&
            isRecognizedShotPackageFolder(srcMp4Abs);
          const isMp4InsidePackage =
            fs.statSync(srcMp4Abs).isFile() &&
            isRecognizedShotPackageFolder(parentOfSrc);
          const isDraftSceneFile =
            fs.statSync(srcMp4Abs).isFile() &&
            path.basename(parentOfSrc) === SHOT_SCENES_DIR &&
            srcMp4Abs.endsWith('.zion.json');

          const isShotPkg =
            isDirectoryPackage || isMp4InsidePackage || isDraftSceneFile;

          if (isShotPkg) {
            const pkgShotName = isDirectoryPackage
              ? path.basename(srcMp4Abs)
              : isMp4InsidePackage
              ? path.basename(parentOfSrc)
              : path.basename(srcMp4Abs).replace(/\.zion\.json$/i, '');
            const srcBinAbs = isDirectoryPackage
              ? parentOfSrc
              : path.dirname(parentOfSrc);

            const moveShotPackage = (destBinAbs: string, destShotSlug: string) => {
              fs.mkdirSync(destBinAbs, { recursive: true });
              const srcClipDir = path.join(srcBinAbs, pkgShotName);
              const dstClipDir = path.join(destBinAbs, destShotSlug);
              if (fs.existsSync(srcClipDir) && srcClipDir !== dstClipDir) {
                fs.renameSync(srcClipDir, dstClipDir);
              }

              const srcScene = path.join(
                srcBinAbs,
                SHOT_SCENES_DIR,
                `${pkgShotName}.zion.json`
              );
              if (fs.existsSync(srcScene)) {
                const dstScenesDir = path.join(destBinAbs, SHOT_SCENES_DIR);
                fs.mkdirSync(dstScenesDir, { recursive: true });
                const dstScene = path.join(
                  dstScenesDir,
                  `${destShotSlug}.zion.json`
                );
                if (srcScene !== dstScene) {
                  fs.renameSync(srcScene, dstScene);
                }
                if (destShotSlug !== pkgShotName) {
                  try {
                    const sc = JSON.parse(fs.readFileSync(dstScene, 'utf8'));
                    sc.shotName = destShotSlug;
                    fs.writeFileSync(
                      dstScene,
                      JSON.stringify(sc, null, 2) + '\n',
                      'utf8'
                    );
                  } catch {
                    // ignore
                  }
                }
              }

              if (destShotSlug !== pkgShotName && fs.existsSync(dstClipDir)) {
                for (const mf of ['zion_clip.json', 'happywan_clip.json']) {
                  const mp = path.join(dstClipDir, mf);
                  if (fs.existsSync(mp)) {
                    try {
                      const mObj = JSON.parse(fs.readFileSync(mp, 'utf8'));
                      mObj.shotName = destShotSlug;
                      mObj.clipDir = dstClipDir;
                      if (mObj.editableScene) {
                        mObj.editableScene.shotName = destShotSlug;
                      }
                      fs.writeFileSync(
                        mp,
                        JSON.stringify(mObj, null, 2) + '\n',
                        'utf8'
                      );
                    } catch {
                      // ignore
                    }
                  }
                }
              }

              const srcRev = path.join(
                srcBinAbs,
                SHOT_SCENES_DIR,
                SHOT_REVISIONS_DIR,
                pkgShotName
              );
              if (fs.existsSync(srcRev)) {
                const dstRevParent = path.join(
                  destBinAbs,
                  SHOT_SCENES_DIR,
                  SHOT_REVISIONS_DIR
                );
                fs.mkdirSync(dstRevParent, { recursive: true });
                const dstRev = path.join(dstRevParent, destShotSlug);
                if (srcRev !== dstRev && !fs.existsSync(dstRev)) {
                  fs.renameSync(srcRev, dstRev);
                }
              }

              return path
                .relative(rootAbs, dstClipDir)
                .split(path.sep)
                .join('/');
            };

            const oldPkgRel = path
              .relative(rootAbs, path.join(srcBinAbs, pkgShotName))
              .split(path.sep)
              .join('/');
            let updatedRelPath = oldPkgRel;

            if (action === 'approve') {
              if (path.basename(srcBinAbs).toUpperCase() === 'NOT GOOD') {
                const parentBin = path.dirname(srcBinAbs);
                updatedRelPath = moveShotPackage(parentBin, pkgShotName);
                delete meta.takeStatuses[mp4RelPath];
                delete meta.takeStatuses[oldPkgRel];
              }
              meta.takeStatuses[updatedRelPath] = 'approved';
            } else if (action === 'unapprove_to_not_good') {
              if (path.basename(srcBinAbs).toUpperCase() !== 'NOT GOOD') {
                const ngDir = path.join(srcBinAbs, 'NOT GOOD');
                updatedRelPath = moveShotPackage(ngDir, pkgShotName);
                delete meta.takeStatuses[mp4RelPath];
                delete meta.takeStatuses[oldPkgRel];
              }
              meta.takeStatuses[updatedRelPath] = 'not_good';
            } else if (action === 'move') {
              const targetFolderRel = String(body.targetFolderRelPath ?? '');
              const destBinAbs = safeResolveInside(rootAbs, targetFolderRel);
              const prevStatus =
                meta.takeStatuses[oldPkgRel] ?? meta.takeStatuses[mp4RelPath];
              updatedRelPath = moveShotPackage(destBinAbs, pkgShotName);
              delete meta.takeStatuses[mp4RelPath];
              delete meta.takeStatuses[oldPkgRel];
              if (
                prevStatus &&
                !targetFolderRel.toUpperCase().includes('NOT GOOD')
              ) {
                meta.takeStatuses[updatedRelPath] = prevStatus;
              }
            } else if (action === 'rename') {
              const cleanNew = sanitizeShotSlug(String(body.newShotName ?? ''));
              if (!cleanNew) throw new Error('New shot name cannot be empty');
              const prevStatus =
                meta.takeStatuses[oldPkgRel] ?? meta.takeStatuses[mp4RelPath];
              updatedRelPath = moveShotPackage(srcBinAbs, cleanNew);
              delete meta.takeStatuses[mp4RelPath];
              delete meta.takeStatuses[oldPkgRel];
              if (prevStatus) meta.takeStatuses[updatedRelPath] = prevStatus;
            } else {
              throw new Error(`Unknown take action: ${action}`);
            }

            writeProjectMeta(rootAbs, meta);
            const scanned = scanProjectDirectory(projectId);
            sendJson(res, 200, {
              ok: true,
              updatedRelPath,
              project: scanned.project,
              rootTree: scanned.rootTree,
              takes: scanned.takes,
            });
            return;
          }

          const srcDirAbs = path.dirname(srcMp4Abs);
          const srcBaseName = path.basename(srcMp4Abs, '.mp4');

          const moveTakeBundle = (destDirAbs: string, destBaseName: string) => {
            fs.mkdirSync(destDirAbs, { recursive: true });
            const dstMp4Abs = path.join(destDirAbs, `${destBaseName}.mp4`);
            if (dstMp4Abs !== srcMp4Abs) {
              fs.renameSync(srcMp4Abs, dstMp4Abs);
            }

            for (const suffix of ['_prompt.txt', '_scene.zion.json']) {
              const sFile = path.join(srcDirAbs, `${srcBaseName}${suffix}`);
              if (fs.existsSync(sFile)) {
                const dFile = path.join(destDirAbs, `${destBaseName}${suffix}`);
                if (dFile !== sFile) fs.renameSync(sFile, dFile);
              }
            }
            return path.relative(rootAbs, dstMp4Abs).split(path.sep).join('/');
          };

          let updatedRelPath = mp4RelPath;

          if (action === 'approve') {
            // If take is currently inside a NOT GOOD subfolder, restore it up to its parent episode folder!
            if (path.basename(srcDirAbs).toUpperCase() === 'NOT GOOD') {
              const parentDir = path.dirname(srcDirAbs);
              updatedRelPath = moveTakeBundle(parentDir, srcBaseName);
              delete meta.takeStatuses[mp4RelPath];
            }
            meta.takeStatuses[updatedRelPath] = 'approved';
          } else if (action === 'unapprove_to_not_good') {
            // Move into ./NOT GOOD/ subfolder inside the take's current folder (never delete!)
            const alreadyInNotGood =
              path.basename(srcDirAbs).toUpperCase() === 'NOT GOOD';
            if (!alreadyInNotGood) {
              const notGoodDir = path.join(srcDirAbs, 'NOT GOOD');
              updatedRelPath = moveTakeBundle(notGoodDir, srcBaseName);
              delete meta.takeStatuses[mp4RelPath];
            }
            meta.takeStatuses[updatedRelPath] = 'not_good';
          } else if (action === 'move') {
            const targetFolderRel = String(body.targetFolderRelPath ?? '');
            const destDirAbs = safeResolveInside(rootAbs, targetFolderRel);
            const prevStatus = meta.takeStatuses[mp4RelPath];
            updatedRelPath = moveTakeBundle(destDirAbs, srcBaseName);
            delete meta.takeStatuses[mp4RelPath];
            if (
              prevStatus &&
              !targetFolderRel.toUpperCase().includes('NOT GOOD')
            ) {
              meta.takeStatuses[updatedRelPath] = prevStatus;
            }
          } else if (action === 'rename') {
            const cleanNew = sanitizeFolderSegment(
              String(body.newShotName ?? '')
            ).replace(/\.mp4$/i, '');
            if (!cleanNew) throw new Error('New shot name cannot be empty');
            const prevStatus = meta.takeStatuses[mp4RelPath];
            updatedRelPath = moveTakeBundle(srcDirAbs, cleanNew);
            delete meta.takeStatuses[mp4RelPath];
            if (prevStatus) meta.takeStatuses[updatedRelPath] = prevStatus;
          } else {
            throw new Error(`Unknown take action: ${action}`);
          }

          writeProjectMeta(rootAbs, meta);
          const scanned = scanProjectDirectory(projectId);
          sendJson(res, 200, {
            ok: true,
            updatedRelPath,
            project: scanned.project,
            rootTree: scanned.rootTree,
            takes: scanned.takes,
          });
        } catch (err) {
          sendJson(res, 500, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      });

      // 7. SAVE 3D SCENE SIDECAR JSON ALONGSIDE AN EXPORTED MP4
      server.middlewares.use('/api/projects/save-sidecar', async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { error: 'Method Not Allowed' });
          return;
        }
        try {
          const body = await readJsonBody(req);
          const mp4AbsPath = String(body.mp4AbsPath ?? '');
          if (!mp4AbsPath || !mp4AbsPath.endsWith('.mp4')) {
            sendJson(res, 400, { ok: false, error: 'Valid mp4AbsPath required' });
            return;
          }
          const resolvedMp4 = path.resolve(mp4AbsPath);
          if (!fs.existsSync(resolvedMp4)) {
            sendJson(res, 404, {
              ok: false,
              error: 'Target MP4 file must exist before writing scene sidecar',
            });
            return;
          }

          const rawScene =
            body.sceneData && typeof body.sceneData === 'object'
              ? (body.sceneData as Record<string, unknown>)
              : {};
          const stampedScene = {
            schemaVersion: CURRENT_SCHEMA_VERSION,
            version: CURRENT_SCHEMA_VERSION,
            ...rawScene,
          } as SavedShotSceneSidecar;

          // Inside an active Zion Project, automatically organize single-pass exports into clean
          // `<Bin>/<ShotName>/control_<pass>.mp4` + `00_3D_Shots/<ShotName>.zion.json` (zero loose timestamp clutter!)
          const projInfo = isPathInsideActiveProjectsRoot(resolvedMp4);
          if (projInfo.insideProject && body.organizeIntoShotFolder !== false) {
            const fallbackShot = path
              .basename(resolvedMp4, '.mp4')
              .replace(/_\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}$/, '')
              .replace(/_(clay|depth|normal|lineart|skeleton)_\d{2}fps$/i, '');
            const shotName = sanitizeShotSlug(
              String(stampedScene.shotName || body.shotName || fallbackShot)
            );
            const packaged = packageSingleMp4IntoShotFolder({
              mp4AbsPath: resolvedMp4,
              shotName,
              promptText:
                typeof body.promptText === 'string' ? body.promptText : undefined,
              sceneData: stampedScene,
              author:
                stampedScene.lastEditedBy === 'human' || body.author === 'human'
                  ? 'human'
                  : 'agent',
            });
            sendJson(res, 200, {
              ok: true,
              organized: true,
              sidecarPath: packaged.sceneFilePath,
              packagedMp4Path: packaged.packagedMp4Abs,
              clipDir: packaged.clipDirAbs,
              revision: packaged.revision,
            });
            return;
          }

          const sidecarPath = resolvedMp4.replace(/\.mp4$/i, '_scene.zion.json');
          assertWritableSchemaDocument(sidecarPath, 'scene');
          fs.writeFileSync(
            sidecarPath,
            JSON.stringify(stampedScene, null, 2) + '\n',
            'utf8'
          );
          sendJson(res, 200, { ok: true, sidecarPath });
        } catch (err) {
          sendJson(res, 500, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      });

      // 8. BYTE-RANGE STREAMING FOR IN-APP VIDEO PREVIEW & SCENE SIDECAR LOADING
      server.middlewares.use('/api/projects/media', (req, res) => {
        if (req.method !== 'GET') {
          res.statusCode = 405;
          res.end('Method Not Allowed');
          return;
        }
        try {
          const url = new URL(req.url ?? '/', 'http://127.0.0.1');
          const projectId = url.searchParams.get('projectId') ?? '';
          const relPath = url.searchParams.get('relPath') ?? '';
          const { rootAbs } = readProjectMeta(projectId);
          const fileAbs = safeResolveInside(rootAbs, relPath);

          if (!fs.existsSync(fileAbs) || !fs.statSync(fileAbs).isFile()) {
            res.statusCode = 404;
            res.end('File not found');
            return;
          }

          const ext = path.extname(fileAbs).toLowerCase();

          // A0.4: Auto-migrate *.zion.json scene files OR extract embedded editableScene from zion_clip.json / happywan_clip.json!
          const lowerFile = fileAbs.toLowerCase();
          if (
            lowerFile.endsWith('zion_clip.json') ||
            lowerFile.endsWith('happywan_clip.json')
          ) {
            if (url.searchParams.get('extractScene') === '1') {
              const rawManifest = JSON.parse(fs.readFileSync(fileAbs, 'utf8'));
              if (!rawManifest?.editableScene) {
                sendJson(res, 404, {
                  error: 'No editableScene embedded in clip manifest',
                });
                return;
              }
              const mig = migrateZionDocument<Record<string, unknown>>(
                rawManifest.editableScene,
                'scene'
              );
              sendJson(
                res,
                200,
                mig.readOnly
                  ? {
                      ...mig.data,
                      readOnly: true,
                      readOnlyReason: mig.readOnlyReason,
                    }
                  : mig.data
              );
              return;
            }
          }
          if (lowerFile.endsWith('.zion.json')) {
            const migrated = openAndMigrateJsonFileOnDisk<Record<string, unknown>>(
              fileAbs,
              'scene'
            );
            const payload = migrated.readOnly
              ? {
                  ...migrated.data,
                  readOnly: true,
                  readOnlyReason: migrated.readOnlyReason,
                }
              : migrated.data;
            sendJson(res, 200, payload);
            return;
          }

          const stat = fs.statSync(fileAbs);
          const mime =
            ext === '.mp4'
              ? 'video/mp4'
              : ext === '.json'
              ? 'application/json; charset=utf-8'
              : ext === '.png'
              ? 'image/png'
              : ext === '.webp'
              ? 'image/webp'
              : ext === '.gif'
              ? 'image/gif'
              : ext === '.glb'
              ? 'model/gltf-binary'
              : ext === '.gltf'
              ? 'model/gltf+json'
              : 'image/jpeg';

          if (ext === '.mp4' && req.headers.range) {
            const parts = req.headers.range.replace(/bytes=/, '').split('-');
            const start = parseInt(parts[0], 10);
            const end = parts[1] ? parseInt(parts[1], 10) : stat.size - 1;
            const chunkSize = end - start + 1;

            res.writeHead(206, {
              'Content-Range': `bytes ${start}-${end}/${stat.size}`,
              'Accept-Ranges': 'bytes',
              'Content-Length': chunkSize,
              'Content-Type': mime,
            });
            fs.createReadStream(fileAbs, { start, end }).pipe(res);
            return;
          }

          res.writeHead(200, {
            'Content-Length': stat.size,
            'Content-Type': mime,
            'Accept-Ranges': 'bytes',
            'Cache-Control': 'no-cache',
          });
          fs.createReadStream(fileAbs).pipe(res);
        } catch (err) {
          res.statusCode = 400;
          res.end(err instanceof Error ? err.message : String(err));
        }
      });

      // 9. REVEAL FOLDER OR TAKE IN MACOS FINDER
      server.middlewares.use('/api/projects/reveal-finder', async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { error: 'Method Not Allowed' });
          return;
        }
        try {
          const body = await readJsonBody(req);
          const projectId = String(body.projectId ?? '');
          const relPath = String(body.relPath ?? '');
          const { rootAbs } = readProjectMeta(projectId);
          const targetAbs = safeResolveInside(rootAbs, relPath);

          if (!fs.existsSync(targetAbs)) {
            throw new Error('Target path does not exist on disk');
          }
          const isFile = fs.statSync(targetAbs).isFile();
          if (process.platform === 'win32') {
            const winTarget = path.win32.normalize(targetAbs);
            const winArgs = isFile ? [`/select,${winTarget}`] : [winTarget];
            const child = spawn('explorer.exe', winArgs, {
              detached: true,
              stdio: 'ignore',
              windowsHide: true,
            });
            child.unref();
          } else {
            const args = isFile ? ['-R', targetAbs] : [targetAbs];
            const child = spawn('open', args, { detached: true, stdio: 'ignore' });
            child.unref();
          }

          sendJson(res, 200, { ok: true, revealed: targetAbs });
        } catch (err) {
          sendJson(res, 500, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      });

      // ======================================================================
      // 10. PROJECT ASSET SHELF (`01_Locations_&_Cast` REUSE ACROSS EPISODES)
      // ======================================================================
      const scanProjectAssetShelf = (projectId: string) => {
        const { rootAbs } = readProjectMeta(projectId);
        const shelfRoot = path.join(rootAbs, '01_Locations_&_Cast');
        const locDir = path.join(shelfRoot, 'Locations');
        const castDir = path.join(shelfRoot, 'Cast');
        fs.mkdirSync(locDir, { recursive: true });
        fs.mkdirSync(castDir, { recursive: true });

        const imgExts = new Set(['.png', '.jpg', '.jpeg', '.webp']);
        const glbExts = new Set(['.glb', '.gltf']);

        const readAssetMeta = (fileAbs: string): Record<string, unknown> => {
          const metaAbs = `${fileAbs}.asset.json`;
          if (!fs.existsSync(metaAbs)) return {};
          try {
            return JSON.parse(fs.readFileSync(metaAbs, 'utf8'));
          } catch {
            return {};
          }
        };

        const locations: Array<Record<string, unknown>> = [];
        const cast: Array<Record<string, unknown>> = [];

        const ingestLocFile = (fileAbs: string) => {
          const ext = path.extname(fileAbs).toLowerCase();
          if (!imgExts.has(ext)) return;
          const relPath = path.relative(rootAbs, fileAbs).split(path.sep).join('/');
          const stat = fs.statSync(fileAbs);
          const meta = readAssetMeta(fileAbs);
          const fallbackName = path
            .basename(fileAbs, ext)
            .replace(/[_-]+/g, ' ')
            .trim();
          locations.push({
            id: relPath,
            name: String(meta.name || fallbackName || 'Location'),
            relPath,
            mediaUrl: `/api/projects/media?projectId=${encodeURIComponent(
              projectId
            )}&relPath=${encodeURIComponent(relPath)}`,
            lookMode: meta.lookMode === 'clay' ? 'clay' : 'photo',
            depthStrength:
              typeof meta.depthStrength === 'number' ? meta.depthStrength : 1.0,
            createdAt: stat.birthtime.toISOString(),
          });
        };

        const ingestCastFile = (fileAbs: string) => {
          const ext = path.extname(fileAbs).toLowerCase();
          if (!imgExts.has(ext) && !glbExts.has(ext)) return;
          const relPath = path.relative(rootAbs, fileAbs).split(path.sep).join('/');
          const stat = fs.statSync(fileAbs);
          const meta = readAssetMeta(fileAbs);
          const isGlb = glbExts.has(ext);
          const fallbackName = path
            .basename(fileAbs, ext)
            .replace(/[_-]+/g, ' ')
            .trim();
          cast.push({
            id: relPath,
            name: String(meta.name || fallbackName || 'Character'),
            relPath,
            mediaUrl: `/api/projects/media?projectId=${encodeURIComponent(
              projectId
            )}&relPath=${encodeURIComponent(relPath)}`,
            kind: isGlb ? 'glb' : 'image',
            heightMeters:
              typeof meta.heightMeters === 'number' ? meta.heightMeters : 1.8,
            renderMode: isGlb
              ? 'glb'
              : (meta.renderMode as string) || 'cutout',
            createdAt: stat.birthtime.toISOString(),
          });
        };

        for (const e of fs.readdirSync(locDir, { withFileTypes: true })) {
          if (e.isFile() && !e.name.startsWith('.')) {
            ingestLocFile(path.join(locDir, e.name));
          }
        }
        for (const e of fs.readdirSync(castDir, { withFileTypes: true })) {
          if (e.isFile() && !e.name.startsWith('.')) {
            ingestCastFile(path.join(castDir, e.name));
          }
        }
        // Also support files dropped directly into `01_Locations_&_Cast/` in macOS Finder
        for (const e of fs.readdirSync(shelfRoot, { withFileTypes: true })) {
          if (!e.isFile() || e.name.startsWith('.')) continue;
          const full = path.join(shelfRoot, e.name);
          const ext = path.extname(e.name).toLowerCase();
          if (glbExts.has(ext) || /^(char|cast|actor|hero)_/i.test(e.name)) {
            ingestCastFile(full);
          } else if (imgExts.has(ext)) {
            ingestLocFile(full);
          }
        }

        locations.sort((a, b) =>
          String(b.createdAt).localeCompare(String(a.createdAt))
        );
        cast.sort((a, b) =>
          String(b.createdAt).localeCompare(String(a.createdAt))
        );

        return { locations, cast };
      };

      server.middlewares.use('/api/projects/assets-upload', async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { error: 'Method Not Allowed' });
          return;
        }
        try {
          const body = await readJsonBody(req);
          const projectId = String(body.projectId ?? '');
          const category = body.category === 'cast' ? 'Cast' : 'Locations';
          const { rootAbs } = readProjectMeta(projectId);

          const destFolder = path.join(rootAbs, '01_Locations_&_Cast', category);
          fs.mkdirSync(destFolder, { recursive: true });

          let rawFileName = sanitizeFolderSegment(
            String(body.fileName ?? `${category.toLowerCase()}_${Date.now()}.png`)
          );
          let fileBytes: Buffer;

          if (typeof body.sourceAbsPath === 'string' && body.sourceAbsPath.trim()) {
            const srcAbs = path.resolve(body.sourceAbsPath.trim());
            if (!fs.existsSync(srcAbs) || !fs.statSync(srcAbs).isFile()) {
              throw new Error(`Source asset file not found: ${srcAbs}`);
            }
            fileBytes = fs.readFileSync(srcAbs);
            if (!body.fileName) {
              rawFileName = sanitizeFolderSegment(path.basename(srcAbs));
            }
          } else if (typeof body.dataUrl === 'string' && body.dataUrl.startsWith('data:')) {
            const commaIdx = body.dataUrl.indexOf(',');
            if (commaIdx === -1) throw new Error('Invalid dataUrl');
            const header = body.dataUrl.slice(0, commaIdx);
            const b64 = body.dataUrl.slice(commaIdx + 1);
            fileBytes = Buffer.from(b64, 'base64');
            if (!path.extname(rawFileName)) {
              const ext = header.includes('jpeg') || header.includes('jpg')
                ? '.jpg'
                : header.includes('webp')
                ? '.webp'
                : header.includes('gltf') || header.includes('glb')
                ? '.glb'
                : '.png';
              rawFileName = `${rawFileName}${ext}`;
            }
          } else {
            throw new Error('Provide dataUrl or sourceAbsPath');
          }

          if (!path.extname(rawFileName)) {
            rawFileName = `${rawFileName}.png`;
          }

          let destAbs = safeResolveInside(destFolder, rawFileName);
          if (fs.existsSync(destAbs) && body.overwrite !== true) {
            const ext = path.extname(rawFileName);
            const stem = path.basename(rawFileName, ext);
            destAbs = safeResolveInside(
              destFolder,
              `${stem}_${Date.now().toString().slice(-4)}${ext}`
            );
          }

          fs.writeFileSync(destAbs, fileBytes);
          const metaObj =
            body.meta && typeof body.meta === 'object'
              ? (body.meta as Record<string, unknown>)
              : {};
          if (Object.keys(metaObj).length > 0) {
            fs.writeFileSync(
              `${destAbs}.asset.json`,
              JSON.stringify(metaObj, null, 2) + '\n',
              'utf8'
            );
          }

          const savedRelPath = path
            .relative(rootAbs, destAbs)
            .split(path.sep)
            .join('/');
          const shelf = scanProjectAssetShelf(projectId);
          sendJson(res, 200, {
            ok: true,
            savedRelPath,
            ...shelf,
          });
        } catch (err) {
          sendJson(res, 500, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      });

      server.middlewares.use('/api/projects/assets-remove', async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { error: 'Method Not Allowed' });
          return;
        }
        try {
          const body = await readJsonBody(req);
          const projectId = String(body.projectId ?? '');
          const relPath = String(body.relPath ?? '');
          const { rootAbs } = readProjectMeta(projectId);
          const srcAbs = safeResolveInside(rootAbs, relPath);
          if (!fs.existsSync(srcAbs)) {
            throw new Error('Shelf asset not found');
          }

          // Quarantine removed asset into 01_Locations_&_Cast/NOT GOOD/ (never delete!)
          const ngDir = path.join(rootAbs, '01_Locations_&_Cast', 'NOT GOOD');
          fs.mkdirSync(ngDir, { recursive: true });
          const destAbs = path.join(ngDir, path.basename(srcAbs));
          fs.renameSync(srcAbs, destAbs);
          if (fs.existsSync(`${srcAbs}.asset.json`)) {
            fs.renameSync(`${srcAbs}.asset.json`, `${destAbs}.asset.json`);
          }

          const shelf = scanProjectAssetShelf(projectId);
          sendJson(res, 200, { ok: true, ...shelf });
        } catch (err) {
          sendJson(res, 500, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      });

      server.middlewares.use('/api/projects/assets', (req, res) => {
        if (req.method !== 'GET') {
          sendJson(res, 405, { error: 'Method Not Allowed' });
          return;
        }
        try {
          const url = new URL(req.url ?? '/', 'http://127.0.0.1');
          const projectId = url.searchParams.get('projectId') ?? '';
          if (!projectId) {
            sendJson(res, 400, { ok: false, error: 'Missing projectId' });
            return;
          }
          const shelf = scanProjectAssetShelf(projectId);
          sendJson(res, 200, { ok: true, ...shelf });
        } catch (err) {
          sendJson(res, 404, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      });

      // 11. UPDATE PROJECT DETAILS (NAME, DESCRIPTION, ASPECT RATIO, WORKFLOW CATEGORY)
      server.middlewares.use('/api/projects/update', async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { error: 'Method Not Allowed' });
          return;
        }
        try {
          const body = await readJsonBody(req);
          const projectId = String(body.projectId ?? '').trim();
          if (!projectId) {
            sendJson(res, 400, { ok: false, error: 'projectId is required' });
            return;
          }

          const { rootAbs, meta } = readProjectMeta(projectId);

          if (body.name !== undefined) {
            const trimmedName = String(body.name ?? '').trim();
            if (!trimmedName) {
              sendJson(res, 400, {
                ok: false,
                error: 'Production title cannot be empty',
              });
              return;
            }
            meta.name = trimmedName;
          }

          if (body.description !== undefined) {
            meta.description = String(body.description ?? '').trim();
          }

          if (
            body.aspectRatio !== undefined &&
            ['9:16', '16:9', '2.39:1'].includes(String(body.aspectRatio))
          ) {
            meta.aspectRatio = body.aspectRatio as '9:16' | '16:9' | '2.39:1';
          }

          if (
            body.template !== undefined &&
            ['microdrama', 'film', 'blank'].includes(String(body.template))
          ) {
            meta.template = body.template as 'microdrama' | 'film' | 'blank';
          }

          writeProjectMeta(rootAbs, meta);
          const scanned = scanProjectDirectory(projectId);
          sendJson(res, 200, {
            ok: true,
            project: scanned.project,
          });
        } catch (err) {
          sendJson(res, 500, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      });

      // 12. MOVE PRODUCTION TO MACOS TRASH (M0.9 — NEVER PERMANENTLY DELETE)
      server.middlewares.use('/api/projects/delete', async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { error: 'Method Not Allowed' });
          return;
        }
        try {
          const projectsRoot = ensureProjectsRoot();
          const body = await readJsonBody(req);
          const projectId = String(body.projectId ?? '').trim();
          if (!projectId || projectId === '.' || projectId.includes('/') || projectId.includes('\\')) {
            sendJson(res, 400, { ok: false, error: 'Valid projectId is required' });
            return;
          }

          const rootAbs = safeResolveInside(projectsRoot, projectId);
          if (rootAbs === projectsRoot) {
            throw new Error('Refusing to trash workspace projects root');
          }
          const metaPath = path.join(rootAbs, 'project.json');
          if (!fs.existsSync(metaPath)) {
            sendJson(res, 404, { ok: false, error: `Project "${projectId}" not found` });
            return;
          }

          const trashResult = movePathToMacOsTrash(rootAbs);
          sendJson(res, 200, {
            ok: true,
            deletedProjectId: projectId,
            movedToTrash: true,
            originalPath: trashResult.originalPath,
            trashPath: trashResult.trashPath,
            trashedPath: trashResult.trashedPath,
          });
        } catch (err) {
          sendJson(res, 500, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      });

      // 13. SAVE / UPDATE ORGANIZED 3D SHOT IN PLACE OR SAVE AS NEW SHOT (/api/projects/save-shot)
      server.middlewares.use('/api/projects/save-shot', async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { error: 'Method Not Allowed' });
          return;
        }
        try {
          const body = await readJsonBody(req);
          const projectId = String(body.projectId ?? '').trim();
          const folderRelPath = String(body.folderRelPath ?? '').trim();
          const shotName = sanitizeShotSlug(String(body.shotName ?? 'SH01'));
          if (!projectId) {
            sendJson(res, 400, { ok: false, error: 'projectId is required' });
            return;
          }
          const { rootAbs, meta } = readProjectMeta(projectId);
          const binDirAbs = safeResolveInside(rootAbs, folderRelPath);
          fs.mkdirSync(binDirAbs, { recursive: true });

          const rawScene =
            body.sceneData && typeof body.sceneData === 'object'
              ? (body.sceneData as SavedShotSceneSidecar)
              : ({} as SavedShotSceneSidecar);

          const persisted = persistEditableShotScene({
            binDirAbs,
            shotName,
            sceneData: {
              ...rawScene,
              shotName,
            },
            author: body.author === 'agent' ? 'agent' : 'human',
            promptText:
              typeof body.promptText === 'string' ? body.promptText : undefined,
            shotText:
              typeof body.shotText === 'string' ? body.shotText : undefined,
            archiveExistingVideos: false,
            forceWriteSceneFolder: true,
          });

          writeProjectMeta(rootAbs, meta);
          const scanned = scanProjectDirectory(projectId);
          const sceneRelPath = persisted.sceneFilePath
            ? path
                .relative(rootAbs, persisted.sceneFilePath)
                .split(path.sep)
                .join('/')
            : null;

          sendJson(res, 200, {
            ok: true,
            shotName,
            revision: persisted.revision,
            archivedRevisionId: persisted.archivedRevisionId,
            sceneRelPath,
            scene: persisted.finalScene,
            project: scanned.project,
            rootTree: scanned.rootTree,
            takes: scanned.takes,
          });
        } catch (err) {
          sendJson(res, 500, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      });

      // 14. LIST ORGANIZED SHOTS IN A BIN OR PROJECT (/api/projects/list-shots)
      server.middlewares.use('/api/projects/list-shots', (req, res) => {
        if (req.method !== 'GET') {
          sendJson(res, 405, { error: 'Method Not Allowed' });
          return;
        }
        try {
          const url = new URL(req.url ?? '/', 'http://127.0.0.1');
          const projectId = url.searchParams.get('projectId') ?? '';
          const folderFilter = url.searchParams.get('folderRelPath');
          if (!projectId) {
            sendJson(res, 400, { ok: false, error: 'Missing projectId' });
            return;
          }
          const scanned = scanProjectDirectory(projectId);
          const shots = scanned.takes
            .filter((t) =>
              folderFilter !== null ? t.folderRelPath === folderFilter : true
            )
            .sort((a, b) =>
              String(a.displayName).localeCompare(
                String(b.displayName),
                undefined,
                { numeric: true }
              )
            );
          sendJson(res, 200, {
            ok: true,
            projectId,
            folderRelPath: folderFilter,
            shotCount: shots.length,
            shots,
          });
        } catch (err) {
          sendJson(res, 404, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      });

      // 15. LIST & RESTORE SHOT REVISIONS (/api/projects/shot-revisions & /api/projects/restore-shot-revision)
      server.middlewares.use('/api/projects/shot-revisions', (req, res) => {
        if (req.method !== 'GET') {
          sendJson(res, 405, { error: 'Method Not Allowed' });
          return;
        }
        try {
          const url = new URL(req.url ?? '/', 'http://127.0.0.1');
          const projectId = url.searchParams.get('projectId') ?? '';
          const folderRelPath = url.searchParams.get('folderRelPath') ?? '';
          const shotName = url.searchParams.get('shotName') ?? '';
          if (!projectId || !shotName) {
            sendJson(res, 400, {
              ok: false,
              error: 'projectId and shotName are required',
            });
            return;
          }
          const { rootAbs } = readProjectMeta(projectId);
          const binDirAbs = safeResolveInside(rootAbs, folderRelPath);
          const revisions = listShotRevisions({ binDirAbs, shotName });
          sendJson(res, 200, { ok: true, shotName, revisions });
        } catch (err) {
          sendJson(res, 500, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      });

      server.middlewares.use(
        '/api/projects/restore-shot-revision',
        async (req, res) => {
          if (req.method !== 'POST') {
            sendJson(res, 405, { error: 'Method Not Allowed' });
            return;
          }
          try {
            const body = await readJsonBody(req);
            const projectId = String(body.projectId ?? '').trim();
            const folderRelPath = String(body.folderRelPath ?? '').trim();
            const shotName = sanitizeShotSlug(String(body.shotName ?? ''));
            const revisionId = String(body.revisionId ?? '').trim();
            if (!projectId || !shotName || !revisionId) {
              sendJson(res, 400, {
                ok: false,
                error: 'projectId, shotName, and revisionId are required',
              });
              return;
            }
            const { rootAbs, meta } = readProjectMeta(projectId);
            const binDirAbs = safeResolveInside(rootAbs, folderRelPath);
            const restored = restoreShotRevision({
              binDirAbs,
              shotName,
              revisionId,
            });
            writeProjectMeta(rootAbs, meta);
            const scanned = scanProjectDirectory(projectId);
            sendJson(res, 200, {
              ok: true,
              shotName,
              revision: restored.revision,
              scene: restored.restoredScene,
              restoredVideosCount: restored.restoredVideos.length,
              project: scanned.project,
              rootTree: scanned.rootTree,
              takes: scanned.takes,
            });
          } catch (err) {
            sendJson(res, 500, {
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }
      );

      // 16. ONE-CLICK TIDY LEGACY LOOSE FILES IN A BIN (/api/projects/tidy-bin)
      server.middlewares.use('/api/projects/tidy-bin', async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { error: 'Method Not Allowed' });
          return;
        }
        try {
          const body = await readJsonBody(req);
          const projectId = String(body.projectId ?? '').trim();
          const folderRelPath = String(body.folderRelPath ?? '').trim();
          if (!projectId) {
            sendJson(res, 400, { ok: false, error: 'projectId is required' });
            return;
          }
          const { rootAbs, meta } = readProjectMeta(projectId);
          const binDirAbs = safeResolveInside(rootAbs, folderRelPath);
          const tidied = tidyLooseFilesInBin(binDirAbs);
          writeProjectMeta(rootAbs, meta);
          const scanned = scanProjectDirectory(projectId);
          sendJson(res, 200, {
            ok: true,
            ...tidied,
            project: scanned.project,
            rootTree: scanned.rootTree,
            takes: scanned.takes,
          });
        } catch (err) {
          sendJson(res, 500, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      });
    },
  };
}
