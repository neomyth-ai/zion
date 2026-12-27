import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface ZionUserSettings {
  workspaceRoot: string;
  projectsRoot: string;
  source: string;
  missingSavedRoot: string | null;
  port?: number;
  updateChannel?: 'stable' | 'beta';
  appcastUrl?: string;
  updatedAt?: string;
}

interface RawConfigDisk {
  workspaceRoot?: string;
  projectsRoot?: string;
  port?: number;
  updateChannel?: 'stable' | 'beta';
  appcastUrl?: string;
  updatedAt?: string;
}

export function getZionAppSupportDir(): string {
  if (process.env.ZION_APP_SUPPORT_DIR && process.env.ZION_APP_SUPPORT_DIR.trim()) {
    const custom = path.resolve(process.env.ZION_APP_SUPPORT_DIR.trim());
    fs.mkdirSync(custom, { recursive: true });
    return custom;
  }
  const dir =
    process.platform === 'win32'
      ? process.env.LOCALAPPDATA && process.env.LOCALAPPDATA.trim()
        ? path.join(process.env.LOCALAPPDATA.trim(), 'Zion')
        : path.join(os.homedir(), 'AppData', 'Local', 'Zion')
      : process.platform === 'darwin'
      ? path.join(os.homedir(), 'Library', 'Application Support', 'Zion')
      : path.join(
          process.env.XDG_CONFIG_HOME && process.env.XDG_CONFIG_HOME.trim()
            ? process.env.XDG_CONFIG_HOME.trim()
            : path.join(os.homedir(), '.config'),
          'Zion'
        );
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getZionConfigFilePath(): string {
  return path.join(getZionAppSupportDir(), 'config.json');
}

export function getZionSettingsFilePath(): string {
  return path.join(getZionAppSupportDir(), 'settings.json');
}

export function getDefaultFallbackWorkspaceRoot(): string {
  if (process.platform === 'win32') {
    return path.join(os.homedir(), 'Videos', 'Zion Camera Lab');
  }
  return path.join(os.homedir(), 'Movies', 'Zion Camera Lab');
}

function expandTilde(rawPath: string): string {
  let s = rawPath.trim();
  if (process.platform === 'win32') {
    s = s
      .replace(/%USERPROFILE%/gi, os.homedir())
      .replace(
        /%LOCALAPPDATA%/gi,
        process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
      );
  }
  return path.resolve(s.replace(/^~(?=$|[/\\])/, os.homedir()));
}

function deriveProjectsRootFromWorkspace(workspaceOrProjectsAbs: string): {
  workspaceRoot: string;
  projectsRoot: string;
} {
  const resolved = path.resolve(workspaceOrProjectsAbs);
  if (
    path.basename(resolved) === 'projects' &&
    fs.existsSync(path.join(path.dirname(resolved), 'package.json'))
  ) {
    return {
      workspaceRoot: path.dirname(resolved),
      projectsRoot: resolved,
    };
  }
  const candidateProjectsSubdir = path.join(resolved, 'projects');
  if (
    fs.existsSync(candidateProjectsSubdir) ||
    fs.existsSync(path.join(resolved, 'package.json'))
  ) {
    return {
      workspaceRoot: resolved,
      projectsRoot: candidateProjectsSubdir,
    };
  }
  return {
    workspaceRoot: resolved,
    projectsRoot: resolved,
  };
}

function discoverGoogleDriveZionWorkspace(): {
  root: string;
  label: string;
} | null {
  if (process.platform === 'win32') {
    const winCandidates = [
      path.join(os.homedir(), 'Google Drive', 'My Drive', 'NeoMyth.ai', 'All Repos', 'Zion'),
      'G:\\My Drive\\NeoMyth.ai\\All Repos\\Zion',
      'H:\\My Drive\\NeoMyth.ai\\All Repos\\Zion',
    ];
    for (const cand of winCandidates) {
      if (fs.existsSync(cand)) {
        return { root: cand, label: 'default (All Repos/Zion)' };
      }
    }
    return null;
  }

  const cloudStorageDir = path.join(os.homedir(), 'Library', 'CloudStorage');
  if (!fs.existsSync(cloudStorageDir)) return null;

  let entries: fs.Dirent[] = [];
  try {
    entries = fs
      .readdirSync(cloudStorageDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name.startsWith('GoogleDrive-'))
      .sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return null;
  }

  // Google Drive: My Drive/NeoMyth.ai/All Repos/Zion
  for (const d of entries) {
    const allReposCandidate = path.join(
      cloudStorageDir,
      d.name,
      'My Drive',
      'NeoMyth.ai',
      'All Repos',
      'Zion'
    );
    if (fs.existsSync(allReposCandidate)) {
      return { root: allReposCandidate, label: 'default (All Repos/Zion)' };
    }
  }

  return null;
}

function readMergedRawConfig(): {
  merged: RawConfigDisk;
  savedRootSource: 'config.json' | 'settings.json' | null;
  savedRootValue: string | null;
} {
  const configPath = getZionConfigFilePath();
  const settingsPath = getZionSettingsFilePath();
  let cfgObj: RawConfigDisk = {};
  let setObj: RawConfigDisk = {};

  if (fs.existsSync(settingsPath)) {
    try {
      setObj = JSON.parse(fs.readFileSync(settingsPath, 'utf8')) as RawConfigDisk;
    } catch {
      setObj = {};
    }
  }
  if (fs.existsSync(configPath)) {
    try {
      cfgObj = JSON.parse(fs.readFileSync(configPath, 'utf8')) as RawConfigDisk;
    } catch {
      cfgObj = {};
    }
  }

  const merged: RawConfigDisk = { ...setObj, ...cfgObj };
  if (typeof cfgObj.workspaceRoot === 'string' && cfgObj.workspaceRoot.trim()) {
    return {
      merged,
      savedRootSource: 'config.json',
      savedRootValue: expandTilde(cfgObj.workspaceRoot),
    };
  }
  if (typeof cfgObj.projectsRoot === 'string' && cfgObj.projectsRoot.trim()) {
    return {
      merged,
      savedRootSource: 'config.json',
      savedRootValue: expandTilde(cfgObj.projectsRoot),
    };
  }
  if (typeof setObj.workspaceRoot === 'string' && setObj.workspaceRoot.trim()) {
    return {
      merged,
      savedRootSource: 'settings.json',
      savedRootValue: expandTilde(setObj.workspaceRoot),
    };
  }
  if (typeof setObj.projectsRoot === 'string' && setObj.projectsRoot.trim()) {
    return {
      merged,
      savedRootSource: 'settings.json',
      savedRootValue: expandTilde(setObj.projectsRoot),
    };
  }

  return { merged, savedRootSource: null, savedRootValue: null };
}

/**
 * Unified Zion Workspace & Projects Root Resolution Order:
 * 1. `ZION_HOME` env var (or `ZION_PROJECTS_DIR` override for isolated test runs)
 * 2. `workspaceRoot` saved in `~/Library/Application Support/Zion/config.json` (or legacy `settings.json`)
 *    - NEVER falls back silently: if a saved root is missing on disk, reports `missingSavedRoot` without creating an empty directory or switching to `~/Movies`.
 * 3. `~/Library/CloudStorage/GoogleDrive-<account>/My Drive/NeoMyth.ai/All Repos/Zion`
 * 4. `~/Movies/Zion Camera Lab`
 */
export function readZionUserSettings(): ZionUserSettings {
  const { merged, savedRootSource, savedRootValue } = readMergedRawConfig();

  // Test-harness explicit direct projects dir override
  if (process.env.ZION_PROJECTS_DIR && process.env.ZION_PROJECTS_DIR.trim()) {
    const envProj = expandTilde(process.env.ZION_PROJECTS_DIR);
    return {
      ...merged,
      workspaceRoot: envProj,
      projectsRoot: envProj,
      source: 'ZION_PROJECTS_DIR',
      missingSavedRoot: null,
    };
  }

  // 1. ZION_HOME env var
  if (process.env.ZION_HOME && process.env.ZION_HOME.trim()) {
    const envHome = expandTilde(process.env.ZION_HOME);
    if (!fs.existsSync(envHome)) {
      return {
        ...merged,
        workspaceRoot: envHome,
        projectsRoot: path.join(envHome, 'projects'),
        source: 'ZION_HOME (missing)',
        missingSavedRoot: envHome,
      };
    }
    const derived = deriveProjectsRootFromWorkspace(envHome);
    return {
      ...merged,
      workspaceRoot: derived.workspaceRoot,
      projectsRoot: derived.projectsRoot,
      source: 'ZION_HOME',
      missingSavedRoot: null,
    };
  }

  // 2. Saved workspaceRoot in ~/Library/Application Support/Zion/config.json (never fall back silently!)
  if (savedRootValue && savedRootSource) {
    if (!fs.existsSync(savedRootValue)) {
      return {
        ...merged,
        workspaceRoot: savedRootValue,
        projectsRoot: savedRootValue,
        source: `${savedRootSource} (missing)`,
        missingSavedRoot: savedRootValue,
      };
    }
    const derived = deriveProjectsRootFromWorkspace(savedRootValue);
    return {
      ...merged,
      workspaceRoot: derived.workspaceRoot,
      projectsRoot: derived.projectsRoot,
      source: savedRootSource,
      missingSavedRoot: null,
    };
  }

  // 3 & 4. Google Drive All Repos/Zion -> legacy Camera Lab
  const driveHit = discoverGoogleDriveZionWorkspace();
  if (driveHit) {
    const derived = deriveProjectsRootFromWorkspace(driveHit.root);
    return {
      ...merged,
      workspaceRoot: derived.workspaceRoot,
      projectsRoot: derived.projectsRoot,
      source: driveHit.label,
      missingSavedRoot: null,
    };
  }

  // 5. Fallback ~/Movies/Zion Camera Lab (macOS) or %USERPROFILE%\Videos\Zion Camera Lab (Windows)
  const fallback = getDefaultFallbackWorkspaceRoot();
  return {
    ...merged,
    workspaceRoot: fallback,
    projectsRoot: fallback,
    source:
      process.platform === 'win32'
        ? 'default (%USERPROFILE%\\Videos\\Zion Camera Lab)'
        : 'default (~/Movies/Zion Camera Lab)',
    missingSavedRoot: null,
  };
}

export function writeZionUserSettings(
  patch: Partial<RawConfigDisk> & { allowCreateIfMissing?: boolean }
): ZionUserSettings {
  const { merged } = readMergedRawConfig();
  const rawRequested =
    typeof patch.workspaceRoot === 'string' && patch.workspaceRoot.trim()
      ? patch.workspaceRoot
      : typeof patch.projectsRoot === 'string' && patch.projectsRoot.trim()
      ? patch.projectsRoot
      : null;

  let nextWorkspaceRoot = merged.workspaceRoot;
  let nextProjectsRoot = merged.projectsRoot;

  if (rawRequested) {
    const resolvedTarget = expandTilde(rawRequested);
    if (!fs.existsSync(resolvedTarget)) {
      if (patch.allowCreateIfMissing) {
        fs.mkdirSync(resolvedTarget, { recursive: true });
      } else {
        throw new Error(`Selected folder does not exist: ${resolvedTarget}`);
      }
    }
    const derived = deriveProjectsRootFromWorkspace(resolvedTarget);
    nextWorkspaceRoot = derived.workspaceRoot;
    nextProjectsRoot = derived.projectsRoot;
    fs.mkdirSync(nextProjectsRoot, { recursive: true });
  }

  const now = new Date().toISOString();
  const toSave: RawConfigDisk = {
    ...merged,
    ...(patch.port !== undefined ? { port: patch.port } : {}),
    ...(patch.updateChannel !== undefined ? { updateChannel: patch.updateChannel } : {}),
    ...(patch.appcastUrl !== undefined ? { appcastUrl: patch.appcastUrl } : {}),
    ...(nextWorkspaceRoot ? { workspaceRoot: nextWorkspaceRoot } : {}),
    ...(nextProjectsRoot ? { projectsRoot: nextProjectsRoot } : {}),
    updatedAt: now,
  };

  const payload = JSON.stringify(toSave, null, 2) + '\n';
  fs.writeFileSync(getZionConfigFilePath(), payload, 'utf8');
  fs.writeFileSync(getZionSettingsFilePath(), payload, 'utf8');

  return readZionUserSettings();
}

export function resolveActiveProjectsRoot(): string {
  const settings = readZionUserSettings();
  if (settings.missingSavedRoot) {
    // Never create an empty folder over a missing saved workspaceRoot!
    return settings.projectsRoot;
  }
  fs.mkdirSync(settings.projectsRoot, { recursive: true });
  return settings.projectsRoot;
}
