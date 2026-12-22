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

      const subDirs = entries
        .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
        .sort((a, b) => {
          // Keep NOT GOOD at the bottom of its parent folder for clean visual scanning
          const aNg = a.name.toUpperCase() === 'NOT GOOD' ? 1 : 0;
          const bNg = b.name.toUpperCase() === 'NOT GOOD' ? 1 : 0;
          if (aNg !== bNg) return aNg - bNg;
          return a.name.localeCompare(b.name, undefined, { numeric: true });
        });

      for (const d of subDirs) {
        folderCount++;
        const childRel = relPath ? `${relPath}/${d.name}` : d.name;
        children.push(walkFolder(path.join(dirAbs, d.name), childRel));
      }

      const mp4Files = entries
        .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.mp4'))
        .sort((a, b) => a.name.localeCompare(b.name));

      const isFolderNotGood = relPath
        .split('/')
        .some((seg) => seg.toUpperCase() === 'NOT GOOD');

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

        // Parse pass & fps from standard naming `<shot>_<pass>_<fps>fps_<timestamp>`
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

        // Clean human display name stripping timestamp tail if present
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
      takes.find((t) => t.status !== 'not_good' && t.pass !== 'depth') ??
      takes.find((t) => t.status !== 'not_good') ??
      takes[0] ??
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
      // 0a. NATIVE MACOS FOLDER PICKER FOR WORKSPACE / PROJECTS ROOT
      server.middlewares.use('/api/settings/pick-folder', async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { error: 'Method Not Allowed' });
          return;
        }
        try {
          if (process.platform !== 'darwin') {
            sendJson(res, 400, {
              ok: false,
              error: 'Native folder picker is only supported on macOS. Enter path manually.',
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

      // 0b. REVEAL ACTIVE WORKSPACE / PROJECTS ROOT IN FINDER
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
        spawn('/usr/bin/open', [target], { detached: true, stdio: 'ignore' }).unref();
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

          const sidecarPath = resolvedMp4.replace(/\.mp4$/i, '_scene.zion.json');
          assertWritableSchemaDocument(sidecarPath, 'scene');
          const rawScene =
            body.sceneData && typeof body.sceneData === 'object'
              ? (body.sceneData as Record<string, unknown>)
              : {};
          const stampedScene = {
            schemaVersion: CURRENT_SCHEMA_VERSION,
            version: CURRENT_SCHEMA_VERSION,
            ...rawScene,
          };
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

          // A0.4: Auto-migrate *.zion.json scene files on open (writes .bak-<ver> backup; preserves read-only if newer!)
          if (fileAbs.toLowerCase().endsWith('.zion.json')) {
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
          const args = isFile ? ['-R', targetAbs] : [targetAbs];
          const child = spawn('open', args, { detached: true, stdio: 'ignore' });
          child.unref();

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
    },
  };
}
