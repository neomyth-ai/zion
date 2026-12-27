#!/usr/bin/env node
/**
 * ZION CLI — Direct Terminal / Agent Command Interface for Zion 3D Camera Lab
 *
 * Examples:
 *   node cli/zion.mjs catalog
 *   node cli/zion.mjs state
 *   node cli/zion.mjs op '{"type":"load_preset","presetId":"dialogue_room"}'
 *   node cli/zion.mjs op --file my_scene_ops.json
 *   node cli/zion.mjs location "/path/to/location.jpg" --mode photo
 *   node cli/zion.mjs character "/path/to/hero.png" --name "Hero" --pos 0,0,-1.0 --height 1.8
 *   node cli/zion.mjs shot orbit_180 --rig gimbal
 *   node cli/zion.mjs snapshot --time 0.5 --name check
 *   node cli/zion.mjs export --name sc01_sh01 --pass both --fps 24 --res 720p
 */

import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT_ROOT = path.resolve(__dirname, '..');

function expandTildePath(p) {
  let s = String(p).trim();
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

function getZionAppSupportDir() {
  if (process.env.ZION_APP_SUPPORT_DIR && process.env.ZION_APP_SUPPORT_DIR.trim()) {
    return path.resolve(process.env.ZION_APP_SUPPORT_DIR.trim());
  }
  if (process.platform === 'win32') {
    return process.env.LOCALAPPDATA && process.env.LOCALAPPDATA.trim()
      ? path.join(process.env.LOCALAPPDATA.trim(), 'Zion')
      : path.join(os.homedir(), 'AppData', 'Local', 'Zion');
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'Zion');
  }
  return path.join(
    process.env.XDG_CONFIG_HOME && process.env.XDG_CONFIG_HOME.trim()
      ? process.env.XDG_CONFIG_HOME.trim()
      : path.join(os.homedir(), '.config'),
    'Zion'
  );
}

function resolveConfiguredWorkspaceRoot() {
  if (process.env.ZION_HOME && process.env.ZION_HOME.trim()) {
    return expandTildePath(process.env.ZION_HOME);
  }
  const appSupport = getZionAppSupportDir();
  for (const fn of ['config.json', 'settings.json']) {
    const cfgFile = path.join(appSupport, fn);
    if (fs.existsSync(cfgFile)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
        if (typeof parsed.workspaceRoot === 'string' && parsed.workspaceRoot.trim()) {
          const cand = expandTildePath(parsed.workspaceRoot);
          if (fs.existsSync(cand)) return cand;
        }
      } catch {
        // ignore
      }
    }
  }
  return SCRIPT_ROOT;
}

const PROJECT_ROOT = resolveConfiguredWorkspaceRoot();

function resolveZionBaseUrl() {
  if (process.env.ZION_URL && process.env.ZION_URL.trim()) {
    return process.env.ZION_URL.trim().replace(/\/+$/, '');
  }
  const rtPath = path.join(getZionAppSupportDir(), 'runtime.json');
  if (fs.existsSync(rtPath)) {
    try {
      const rt = JSON.parse(fs.readFileSync(rtPath, 'utf8'));
      if (rt?.activePort && Number.isFinite(Number(rt.activePort))) {
        return `http://127.0.0.1:${Number(rt.activePort)}`;
      }
    } catch {
      // ignore
    }
  }
  return `http://127.0.0.1:${Number(process.env.ZION_PORT || 5179)}`;
}

function getLocalZionApiToken() {
  if (process.env.ZION_API_TOKEN && process.env.ZION_API_TOKEN.trim().length >= 16) {
    return process.env.ZION_API_TOKEN.trim();
  }
  const tokenFile = path.join(getZionAppSupportDir(), '.api_token');
  if (fs.existsSync(tokenFile)) {
    try {
      const t = fs.readFileSync(tokenFile, 'utf8').trim();
      if (t.length >= 32) return t;
    } catch {
      // fall through
    }
  }
  if (process.platform === 'darwin' && process.env.ZION_SKIP_KEYCHAIN !== '1') {
    try {
      const kc = execFileSync(
        '/usr/bin/security',
        ['find-generic-password', '-s', 'ai.neomyth.zion', '-a', 'local-api-token', '-w'],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 }
      ).trim();
      if (kc.length >= 32) return kc;
    } catch {
      // fall through
    }
  }
  fs.mkdirSync(getZionAppSupportDir(), { recursive: true });
  const fresh = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(tokenFile, fresh + '\n', { encoding: 'utf8', mode: 0o600 });
  if (process.platform === 'darwin' && process.env.ZION_SKIP_KEYCHAIN !== '1') {
    try {
      execFileSync(
        '/usr/bin/security',
        ['add-generic-password', '-U', '-s', 'ai.neomyth.zion', '-a', 'local-api-token', '-w', fresh],
        { stdio: 'ignore', timeout: 2000 }
      );
    } catch {
      // ignore
    }
  }
  return fresh;
}
const ENRICHED_PATH =
  process.platform === 'win32'
    ? process.env.PATH || ''
    : `/opt/homebrew/bin:/usr/local/bin:${
        process.env.PATH || '/usr/bin:/bin:/usr/sbin:/sbin'
      }`;
const NODE_BIN = fs.existsSync(process.execPath)
  ? process.execPath
  : process.platform === 'win32'
  ? [
      path.resolve(SCRIPT_ROOT, '..', '..', 'runtime', 'node.exe'),
      path.resolve(SCRIPT_ROOT, 'runtime', 'node.exe'),
      'C:\\Program Files\\nodejs\\node.exe',
    ].find((p) => fs.existsSync(p)) || 'node.exe'
  : fs.existsSync('/opt/homebrew/bin/node')
  ? '/opt/homebrew/bin/node'
  : fs.existsSync('/usr/local/bin/node')
  ? '/usr/local/bin/node'
  : 'node';
const NPM_BIN =
  process.platform === 'win32'
    ? 'npm.cmd'
    : fs.existsSync('/usr/local/bin/npm')
    ? '/usr/local/bin/npm'
    : fs.existsSync('/opt/homebrew/bin/npm')
    ? '/opt/homebrew/bin/npm'
    : 'npm';

function resolveStandaloneServerBundle() {
  let rtDir = '';
  const rtPath = path.join(getZionAppSupportDir(), 'runtime.json');
  if (fs.existsSync(rtPath)) {
    try {
      rtDir = JSON.parse(fs.readFileSync(rtPath, 'utf8'))?.appResourcesDir || '';
    } catch {
      rtDir = '';
    }
  }
  const candidates = [
    path.join(PROJECT_ROOT, 'dist-server', 'server.mjs'),
    path.join(SCRIPT_ROOT, 'dist-server', 'server.mjs'),
    path.join(SCRIPT_ROOT, 'server.mjs'),
    rtDir ? path.join(rtDir, 'app', 'server.mjs') : '',
    path.join(getZionAppSupportDir(), 'server.mjs'),
    process.platform === 'win32' && process.env.LOCALAPPDATA
      ? path.join(process.env.LOCALAPPDATA, 'Programs', 'Zion', 'resources', 'app', 'server.mjs')
      : '',
    process.platform === 'win32' && process.env.ProgramFiles
      ? path.join(process.env.ProgramFiles, 'Zion', 'resources', 'app', 'server.mjs')
      : '',
    '/Applications/Zion.app/Contents/Resources/app/server.mjs',
    path.join(os.homedir(), 'Applications', 'Zion.app', 'Contents', 'Resources', 'app', 'server.mjs'),
    path.join(PROJECT_ROOT, 'Zion.app', 'Contents', 'Resources', 'app', 'server.mjs'),
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

async function isAlive() {
  try {
    const base = resolveZionBaseUrl();
    const token = getLocalZionApiToken();
    const r = await fetch(`${base}/api/agent/catalog`, {
      headers: { 'X-Zion-Token': token },
      signal: AbortSignal.timeout(1500),
    });
    return r.ok;
  } catch {
    return false;
  }
}

async function ensureServer() {
  if (await isAlive()) return;
  const token = getLocalZionApiToken();
  const standaloneScript = resolveStandaloneServerBundle();
  const child = standaloneScript
    ? spawn(NODE_BIN, [standaloneScript], {
        cwd: PROJECT_ROOT,
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        env: {
          ...process.env,
          PATH: ENRICHED_PATH,
          ZION_AUTO_EXIT_IDLE: '1',
          ZION_API_TOKEN: token,
        },
      })
    : spawn(NPM_BIN, ['run', 'dev'], {
        cwd: PROJECT_ROOT,
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        shell: process.platform === 'win32',
        env: {
          ...process.env,
          PATH: ENRICHED_PATH,
          NODE_OPTIONS: '--preserve-symlinks',
          ZION_API_TOKEN: token,
        },
      });
  child.unref();
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 250));
    if (await isAlive()) return;
  }
  throw new Error(`Could not start Zion server at ${resolveZionBaseUrl()}`);
}

async function api(endpoint, method = 'GET', body = undefined) {
  await ensureServer();
  const base = resolveZionBaseUrl();
  const token = getLocalZionApiToken();
  const headers = { 'X-Zion-Token': token };
  if (body) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${base}${endpoint}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json();
  if (!res.ok || json?.ok === false) {
    throw new Error(json?.error || `HTTP ${res.status}`);
  }
  return json;
}

function getFlag(args, flag, fallback = undefined) {
  const idx = args.indexOf(flag);
  if (idx !== -1 && idx + 1 < args.length) return args[idx + 1];
  return fallback;
}

async function main() {
  const [, , cmd, ...rest] = process.argv;

  if (cmd === '--version' || cmd === '-v' || cmd === 'version') {
    console.log('4.2.0');
    return;
  }

  if (!cmd || cmd === '--help' || cmd === 'help') {
    console.log(`Zion 4.2.0 — 3D Camera Lab CLI
Commands:
  settings [--projects-root <dir>]                Read or set user projects root (default ~/Movies/Zion Projects)
  connect-agent                                   Register portable Zion MCP server into Claude Desktop
  catalog                                         Print 36 shots, 18 primitives & schema
  state                                           Print live 3D scene state & active project
  projects                                        List all studio projects in projects/
  create-project <name> [--template microdrama|film|blank] [--aspect 9:16|16:9|2.39:1]
  tree <projectId>                                Inspect nested folders & takes in project
  mkdir <projectId> <folderName> [--parent <rel>] [--no-not-good]
  open-project <projectId> [--folder <rel>]       Set active project & episode folder in UI
  shelf <projectId>                               List saved 01_Locations_&_Cast shelf assets
  shelf-add <projectId> <location|cast> <file>    Import show location/character into shelf
  take <projectId> <mp4Rel> <approve|not-good|move|rename> [--to <rel>] [--name <new>]
  op '<json>' | op --file <ops.json>              Execute scene/camera operation(s)
  location <imagePath> [--mode photo|clay]        Build 3D stage from local location image
  character <imagePath> [--name N] [--pos x,y,z]  Place cutout character into 3D scene
  shot <shotId> [--rig gimbal|crane|fpv|...]      Choreograph 1 of 36 named cinema shots
  stunt <preset> [--actor id] [--ramp preset]     Choreograph 1 of 8 parametric stunt splines
  verify [--samples 9] [--prev-axis -1|1]         Run 3D raycast, actor-blocking & 180°-axis shot audit
  snapshot [--time 0] [--pass clay|depth|skeleton|lineart|normal]
  contact-sheet [--samples 6] [--cols 3] [--pass clay] [--name sheet]
  attach <objectId> <targetId> <bone> [--offset x,y,z] [--rot rx,ry,rz]
  sculta '<Sculta-Pipe code>' [--id id] [--name Name] [--pos x,y,z] [--unit m|mm]
  export [--name shot] [--pass clay|depth|skeleton|lineart|normal|both]
  control-pack [camera_space|happywan_clip_bundle|seedance_omni|full_pack]
               [--name shot] [--actor-proxy capsule|none] [--passes clay,depth,...]
               [--first-still <imgPath>] [--last-still <imgPath>]
               [--fps 24|30] [--res 720p|1080p] [--out <dir>]
  bench <previz.mp4> <gen1.mp4> [<gen2.mp4> ...] [--shotlist <shotlist.json>]
        [--cuts <0,4,7,...>] [--out <report_prefix>] [--static-threshold 1.0]`);
    return;
  }

  if (cmd === 'settings') {
    const newWsRoot = getFlag(rest, '--workspace-root');
    const newProjRoot = getFlag(rest, '--projects-root');
    if (newWsRoot || newProjRoot) {
      console.log(
        JSON.stringify(
          await api('/api/settings', 'POST', {
            ...(newWsRoot ? { workspaceRoot: newWsRoot } : {}),
            ...(newProjRoot ? { projectsRoot: newProjRoot } : {}),
          }),
          null,
          2
        )
      );
    } else {
      console.log(JSON.stringify(await api('/api/settings'), null, 2));
    }
    return;
  }

  if (cmd === 'connect-agent') {
    const appSupport = getZionAppSupportDir();
    const mcpDestDir = path.join(appSupport, 'mcp');
    const cliDestDir = path.join(appSupport, 'cli');
    const sharedDestDir = path.join(appSupport, 'src', 'shared');
    fs.mkdirSync(mcpDestDir, { recursive: true });
    fs.mkdirSync(cliDestDir, { recursive: true });
    fs.mkdirSync(sharedDestDir, { recursive: true });

    const srcCli = fileURLToPath(import.meta.url);
    const destCli = path.join(cliDestDir, 'zion.mjs');
    if (path.resolve(srcCli) !== path.resolve(destCli)) {
      fs.copyFileSync(srcCli, destCli);
      if (process.platform !== 'win32') fs.chmodSync(destCli, 0o755);
    }

    const winResRoot =
      process.platform === 'win32' && process.env.LOCALAPPDATA
        ? path.join(process.env.LOCALAPPDATA, 'Programs', 'Zion', 'resources', 'app')
        : '';

    const candidateMcp = [
      path.join(PROJECT_ROOT, 'mcp', 'zion-mcp-server.mjs'),
      path.join(SCRIPT_ROOT, 'mcp', 'zion-mcp-server.mjs'),
      winResRoot ? path.join(winResRoot, 'mcp', 'zion-mcp-server.mjs') : '',
      '/Applications/Zion.app/Contents/Resources/app/mcp/zion-mcp-server.mjs',
      path.join(mcpDestDir, 'zion-mcp-server.mjs'),
    ]
      .filter(Boolean)
      .find((p) => fs.existsSync(p));
    const destMcp = path.join(mcpDestDir, 'zion-mcp-server.mjs');
    if (candidateMcp && path.resolve(candidateMcp) !== path.resolve(destMcp)) {
      fs.copyFileSync(candidateMcp, destMcp);
      if (process.platform !== 'win32') fs.chmodSync(destMcp, 0o755);
    }

    const candidateCrowd = [
      path.join(PROJECT_ROOT, 'src', 'shared', 'crowdVariance.mjs'),
      path.join(SCRIPT_ROOT, 'src', 'shared', 'crowdVariance.mjs'),
      winResRoot ? path.join(winResRoot, 'src', 'shared', 'crowdVariance.mjs') : '',
      '/Applications/Zion.app/Contents/Resources/app/src', 'shared',
      '/Applications/Zion.app/Contents/Resources/app/src/shared/crowdVariance.mjs',
      path.join(sharedDestDir, 'crowdVariance.mjs'),
    ]
      .filter((p) => typeof p === 'string' && p.endsWith('.mjs'))
      .find((p) => fs.existsSync(p));
    const destCrowd = path.join(sharedDestDir, 'crowdVariance.mjs');
    if (candidateCrowd && path.resolve(candidateCrowd) !== path.resolve(destCrowd)) {
      fs.copyFileSync(candidateCrowd, destCrowd);
    }

    const claudeDir =
      process.platform === 'win32'
        ? path.join(
            process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'),
            'Claude'
          )
        : path.join(os.homedir(), 'Library', 'Application Support', 'Claude');
    fs.mkdirSync(claudeDir, { recursive: true });
    const claudeCfgPath = path.join(claudeDir, 'claude_desktop_config.json');
    let cfg = {};
    if (fs.existsSync(claudeCfgPath)) {
      try {
        cfg = JSON.parse(fs.readFileSync(claudeCfgPath, 'utf8'));
      } catch {
        cfg = {};
      }
    }
    cfg.mcpServers = cfg.mcpServers || {};
    cfg.mcpServers.zion = {
      command: NODE_BIN,
      args: [destMcp],
    };
    fs.writeFileSync(claudeCfgPath, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
    console.log(
      JSON.stringify(
        {
          ok: true,
          installedCliPath: destCli,
          installedMcpPath: destMcp,
          claudeDesktopConfigPath: claudeCfgPath,
          mcpConfigSnippet: { mcpServers: { zion: cfg.mcpServers.zion } },
        },
        null,
        2
      )
    );
    return;
  }

  if (cmd === 'projects') {
    console.log(JSON.stringify(await api('/api/projects/list'), null, 2));
    return;
  }

  if (cmd === 'create-project') {
    const name = rest[0];
    if (!name) throw new Error('Usage: zion create-project "Show Name" [--template microdrama] [--aspect 9:16]');
    const template = getFlag(rest, '--template', 'microdrama');
    const aspectRatio = getFlag(rest, '--aspect', template === 'microdrama' ? '9:16' : '16:9');
    const description = getFlag(rest, '--desc', '');
    const created = await api('/api/projects/create', 'POST', {
      name,
      description,
      template,
      aspectRatio,
    });
    const st = await api('/api/agent/state');
    if ((st.connectedBrowsers || 0) + (st.headlessWorkers || 0) > 0 && created?.project?.id) {
      await api('/api/agent/op', 'POST', {
        type: 'set_active_project',
        projectId: created.project.id,
        folderRelPath: created.project.defaultFolderRelPath,
      });
    }
    console.log(JSON.stringify(created, null, 2));
    return;
  }

  if (cmd === 'tree') {
    const projectId = rest[0];
    if (!projectId) throw new Error('Usage: zion tree <projectId>');
    console.log(
      JSON.stringify(
        await api(`/api/projects/tree?projectId=${encodeURIComponent(projectId)}`),
        null,
        2
      )
    );
    return;
  }

  if (cmd === 'mkdir') {
    const [projectId, folderName] = rest;
    if (!projectId || !folderName) {
      throw new Error('Usage: zion mkdir <projectId> <folderName> [--parent "02_Episodes"]');
    }
    const parentRelPath = getFlag(rest, '--parent', '');
    const addNotGoodSubfolder = !rest.includes('--no-not-good');
    console.log(
      JSON.stringify(
        await api('/api/projects/mkdir', 'POST', {
          projectId,
          parentRelPath,
          folderName,
          addNotGoodSubfolder,
        }),
        null,
        2
      )
    );
    return;
  }

  if (cmd === 'open-project') {
    const projectId = rest[0];
    if (!projectId) throw new Error('Usage: zion open-project <projectId> [--folder "02_Episodes/Episode 01"]');
    const folderRelPath = getFlag(rest, '--folder');
    console.log(
      JSON.stringify(
        await api('/api/agent/op', 'POST', {
          type: 'set_active_project',
          projectId,
          folderRelPath,
        }),
        null,
        2
      )
    );
    return;
  }

  if (cmd === 'shelf') {
    const projectId = rest[0];
    if (!projectId) throw new Error('Usage: zion shelf <projectId>');
    console.log(
      JSON.stringify(
        await api(`/api/projects/assets?projectId=${encodeURIComponent(projectId)}`),
        null,
        2
      )
    );
    return;
  }

  if (cmd === 'shelf-add') {
    const [projectId, category, sourceAbsPath] = rest;
    if (!projectId || !category || !sourceAbsPath) {
      throw new Error('Usage: zion shelf-add <projectId> <location|cast> <filePath> [--name Label]');
    }
    const name = getFlag(rest, '--name');
    console.log(
      JSON.stringify(
        await api('/api/projects/assets-upload', 'POST', {
          projectId,
          category: category === 'cast' ? 'cast' : 'location',
          sourceAbsPath,
          overwrite: true,
          meta: name ? { name } : {},
        }),
        null,
        2
      )
    );
    return;
  }

  if (cmd === 'take') {
    const [projectId, mp4RelPath, rawAct] = rest;
    if (!projectId || !mp4RelPath || !rawAct) {
      throw new Error('Usage: zion take <projectId> <mp4RelPath> <approve|not-good|move|rename>');
    }
    const action = rawAct === 'not-good' ? 'unapprove_to_not_good' : rawAct;
    const targetFolderRelPath = getFlag(rest, '--to');
    const newShotName = getFlag(rest, '--name');
    console.log(
      JSON.stringify(
        await api('/api/projects/take-action', 'POST', {
          projectId,
          mp4RelPath,
          action,
          targetFolderRelPath,
          newShotName,
        }),
        null,
        2
      )
    );
    return;
  }

  if (cmd === 'catalog') {
    console.log(JSON.stringify(await api('/api/agent/catalog'), null, 2));
    return;
  }

  if (cmd === 'state') {
    console.log(JSON.stringify(await api('/api/agent/state'), null, 2));
    return;
  }

  if (cmd === 'sculta') {
    const fileFlag = getFlag(rest, '--file');
    const code = fileFlag
      ? fs.readFileSync(path.resolve(fileFlag), 'utf8')
      : rest[0];
    if (!code || code.startsWith('--')) {
      throw new Error("Usage: zion sculta '<Sculta-Pipe code>' [--file script.sculta] [--id id] [--name Name] [--pos x,y,z] [--unit m|mm]");
    }
    const id = getFlag(rest, '--id', `sculta_${Date.now()}`);
    const name = getFlag(rest, '--name', id);
    const unit = getFlag(rest, '--unit');
    const posStr = getFlag(rest, '--pos', '0,0,0');
    const pos = posStr.split(',').map((n) => Number(n) || 0);
    const out = await api('/api/agent/op', 'POST', {
      type: 'upsert_props',
      replaceAll: false,
      props: [
        {
          id,
          name,
          kind: 'glb',
          scultaCode: code,
          ...(unit ? { scultaUnit: unit } : {}),
          position: [pos[0] ?? 0, pos[1] ?? 0, pos[2] ?? 0],
          scale: [1, 1, 1],
          materialMode: 'original',
          preserveMetricScale: true,
        },
      ],
    });
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  if (cmd === 'op') {
    const filePath = getFlag(rest, '--file');
    const raw = filePath ? fs.readFileSync(path.resolve(filePath), 'utf8') : rest[0];
    if (!raw) throw new Error('Provide JSON string or --file <path>');
    const parsed = JSON.parse(raw);
    const body = Array.isArray(parsed) ? { ops: parsed } : parsed;
    console.log(JSON.stringify(await api('/api/agent/op', 'POST', body), null, 2));
    return;
  }

  if (cmd === 'location') {
    const imgPath = rest[0];
    if (!imgPath) throw new Error('Usage: zion location <imagePath> [--mode photo|clay]');
    const lookMode = getFlag(rest, '--mode', 'photo');
    const depth = Number(getFlag(rest, '--depth', '1.0'));
    const out = await api('/api/agent/op', 'POST', {
      type: 'load_location_image',
      filePath: imgPath,
      lookMode,
      depthStrength: depth,
    });
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  if (cmd === 'character') {
    const imgPath = rest[0];
    if (!imgPath) throw new Error('Usage: zion character <imagePath> [--name Hero] [--pos 0,0,-1]');
    const name = getFlag(rest, '--name');
    const posStr = getFlag(rest, '--pos', '0,0,-0.6');
    const position = posStr.split(',').map(Number);
    const heightMeters = Number(getFlag(rest, '--height', '1.78'));
    const renderMode = getFlag(rest, '--mode', 'cutout');
    const out = await api('/api/agent/op', 'POST', {
      type: 'add_character_image',
      filePath: imgPath,
      name,
      position,
      heightMeters,
      renderMode,
    });
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  if (cmd === 'shot') {
    const shotId = rest[0] || 'push_in';
    const rigMode = getFlag(rest, '--rig');
    const targetActorId = getFlag(rest, '--actor');
    const speedRampPreset = getFlag(rest, '--ramp');
    const out = await api('/api/agent/op', 'POST', {
      type: 'apply_shot',
      shotId,
      rigMode,
      targetActorId,
      ...(speedRampPreset ? { speedRampPreset } : {}),
      autoPlay: true,
    });
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  if (cmd === 'stunt') {
    const preset = rest[0] || 'helix_spiral_rise';
    const rigMode = getFlag(rest, '--rig');
    const targetActorId = getFlag(rest, '--actor');
    const secondActorId = getFlag(rest, '--actor2');
    const throughPropId = getFlag(rest, '--prop');
    const speedRampPreset = getFlag(rest, '--ramp');
    const out = await api('/api/agent/op', 'POST', {
      type: 'apply_stunt_spline',
      preset,
      rigMode,
      targetActorId,
      secondActorId,
      throughPropId,
      ...(speedRampPreset ? { speedRampPreset } : {}),
      autoPlay: true,
    });
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  if (cmd === 'verify') {
    const sampleCount = Number(getFlag(rest, '--samples', '9'));
    const prevStr = getFlag(rest, '--prev-axis');
    const out = await api('/api/agent/verify-shot', 'POST', {
      sampleCount,
      previousShotAxisSign: prevStr !== undefined ? Number(prevStr) : null,
    });
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  if (cmd === 'control-pack') {
    const firstArg = rest[0] && !rest[0].startsWith('--') ? rest[0] : undefined;
    const packName = getFlag(rest, '--pack', firstArg);
    const shotName = getFlag(rest, '--name', 'zion_control_pack');
    const fps = Number(getFlag(rest, '--fps', '24')) === 30 ? 30 : 24;
    const resolution = getFlag(rest, '--res', '720p');
    const outputDir = getFlag(rest, '--out');

    if (packName === 'camera_space' || packName === 'seedance_omni') {
      const explicitGuidance = getFlag(rest, '--guidance');
      let guidance =
        explicitGuidance === 'camera' ||
        explicitGuidance === 'blocking' ||
        explicitGuidance === 'full'
          ? explicitGuidance
          : undefined;
      if (!guidance && packName === 'seedance_omni') {
        const vRes = await api('/api/agent/verify-shot', 'POST', { sampleCount: 5 });
        guidance = vRes?.report?.recommendedGuidance || 'blocking';
      }
      const isFullSeedance = packName === 'seedance_omni' && guidance === 'full';
      const actorProxy = isFullSeedance
        ? 'full'
        : guidance === 'camera' || getFlag(rest, '--actor-proxy') === 'none'
          ? 'none'
          : 'capsule';
      const firstFrameStillPath = getFlag(rest, '--first-still');
      const lastFrameStillPath = getFlag(rest, '--last-still');
      const packOut = await api('/api/agent/render-control-pack', 'POST', {
        shotName,
        passes: isFullSeedance ? ['clay', 'depth'] : ['depth'],
        fps,
        resolution,
        outputDir,
        exportFirstLastFrames: isFullSeedance,
        exportCameraJson: true,
        actorProxy,
        skipSidecar: true,
      });
      const bundled = await api('/api/agent/package-happywan-clip', 'POST', {
        shotName,
        outputDir,
        packMode: isFullSeedance ? 'happywan_clip_bundle' : 'camera_space',
        controlPack: packName,
        guidance: guidance || (actorProxy === 'none' ? 'camera' : 'blocking'),
        actorProxy,
        firstFrameStillPath,
        lastFrameStillPath,
        videos: packOut.videos,
        firstFramePngPath: packOut.firstFramePngPath,
        lastFramePngPath: packOut.lastFramePngPath,
        cameraJsonPath: packOut.cameraJsonPath,
        promptText: packOut.promptText,
      });
      console.log(JSON.stringify(bundled, null, 2));
      return;
    }

    const passesStr = getFlag(rest, '--passes', 'clay,depth,skeleton,lineart');
    const passes = passesStr.split(',').map((s) => s.trim()).filter(Boolean);
    const out = await api('/api/agent/render-control-pack', 'POST', {
      shotName,
      passes,
      fps,
      resolution,
      outputDir,
      exportFirstLastFrames: !rest.includes('--no-png'),
      exportCameraJson: !rest.includes('--no-json'),
    });
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  if (cmd === 'snapshot') {
    const timeSec = Number(getFlag(rest, '--time', '0'));
    const pass = getFlag(rest, '--pass', 'clay');
    const shotName = getFlag(rest, '--name', 'zion_check');
    const outputDir = getFlag(rest, '--out');
    const out = await api('/api/agent/snapshot', 'POST', {
      timeSec,
      pass,
      shotName,
      outputDir,
      returnInlineImage: false,
    });
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  if (cmd === 'contact-sheet') {
    const frameCount = Number(getFlag(rest, '--samples', getFlag(rest, '--frames', '6')));
    const columns = Number(getFlag(rest, '--cols', '3'));
    const pass = getFlag(rest, '--pass', 'clay');
    const shotName = getFlag(rest, '--name', 'zion_contact_sheet');
    const outputDir = getFlag(rest, '--out');
    const out = await api('/api/agent/render-contact-sheet', 'POST', {
      frameCount,
      columns,
      pass,
      shotName,
      outputDir,
    });
    const { jpegBase64: _omitB64, ...clean } = out;
    console.log(JSON.stringify(clean, null, 2));
    return;
  }

  if (cmd === 'attach') {
    const [objectId, targetId, bone] = rest;
    if (!objectId || !targetId || !bone) {
      throw new Error('Usage: zion attach <objectId> <targetId> <bone> [--offset 0,0,0] [--rot 0,0,0]');
    }
    const offsetStr = getFlag(rest, '--offset');
    const rotStr = getFlag(rest, '--rot');
    const out = await api('/api/agent/op', 'POST', {
      type: 'attach_to_bone',
      objectId,
      attachTo: {
        targetId,
        bone,
        ...(offsetStr ? { offsetPosition: offsetStr.split(',').map(Number) } : {}),
        ...(rotStr ? { offsetRotation: rotStr.split(',').map(Number) } : {}),
      },
    });
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  if (cmd === 'export') {
    const shotName = getFlag(rest, '--name', 'zion_shot');
    const passArg = getFlag(rest, '--pass', 'clay');
    const fps = Number(getFlag(rest, '--fps', '24')) === 30 ? 30 : 24;
    const resolution = getFlag(rest, '--res', '720p');
    const outputDir = getFlag(rest, '--out');

    const passes = passArg === 'both' ? ['clay', 'depth'] : [passArg];
    const results = [];
    for (const p of passes) {
      results.push(
        await api('/api/agent/render-mp4', 'POST', {
          shotName,
          pass: p,
          fps,
          resolution,
          outputDir,
        })
      );
    }
    console.log(
      JSON.stringify(passes.length === 1 ? results[0] : { ok: true, exports: results }, null, 2)
    );
    return;
  }

  if (cmd === 'bench') {
    const out = runPrevizBenchmarkCli(rest);
    console.log(out.markdown);
    console.log(`\nJSON report: ${out.jsonPath}`);
    console.log(`Markdown report: ${out.mdPath}`);
    return;
  }

  throw new Error(`Unknown command: ${cmd}`);
}

function resolveFfmpegBin(tool = 'ffmpeg') {
  const envKey = tool === 'ffprobe' ? process.env.ZION_FFPROBE_PATH : process.env.ZION_FFMPEG_PATH;
  const candidates = [
    envKey || '',
    `/opt/homebrew/bin/${tool}`,
    `/usr/local/bin/${tool}`,
    `/Applications/Zion.app/Contents/Resources/bin/${tool}`,
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return tool;
}

function probeVideoDimensions(videoPath) {
  const ffprobe = resolveFfmpegBin('ffprobe');
  try {
    const raw = execFileSync(
      ffprobe,
      [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=width,height,duration',
        '-of',
        'json',
        videoPath,
      ],
      { encoding: 'utf8', env: { ...process.env, PATH: ENRICHED_PATH } }
    );
    const parsed = JSON.parse(raw);
    const stream = parsed?.streams?.[0] || {};
    return {
      width: Number(stream.width) || 720,
      height: Number(stream.height) || 1280,
      durationSec: Number(stream.duration) || 0,
    };
  } catch {
    return { width: 720, height: 1280, durationSec: 0 };
  }
}

function decodeGrayFrames(videoPath, width, height, fps) {
  const ffmpeg = resolveFfmpegBin('ffmpeg');
  const buf = execFileSync(
    ffmpeg,
    [
      '-v',
      'error',
      '-i',
      videoPath,
      '-vf',
      `fps=${fps},scale=${width}:${height}:flags=area,format=gray`,
      '-f',
      'rawvideo',
      'pipe:1',
    ],
    {
      maxBuffer: 256 * 1024 * 1024,
      env: { ...process.env, PATH: ENRICHED_PATH },
    }
  );
  const framePixels = width * height;
  const count = Math.floor(buf.length / framePixels);
  const frames = [];
  for (let i = 0; i < count; i++) {
    frames.push(buf.subarray(i * framePixels, (i + 1) * framePixels));
  }
  return frames;
}

function computeFrameMad(frameA, frameB, pixelCount) {
  let sum = 0;
  for (let i = 0; i < pixelCount; i++) {
    sum += Math.abs(frameA[i] - frameB[i]);
  }
  return sum / pixelCount;
}

function computeSobelMagnitude(frame, width, height) {
  const out = new Float32Array(width * height);
  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const idx = row + x;
      const gx =
        -frame[idx - width - 1] +
        frame[idx - width + 1] -
        2 * frame[idx - 1] +
        2 * frame[idx + 1] -
        frame[idx + width - 1] +
        frame[idx + width + 1];
      const gy =
        -frame[idx - width - 1] -
        2 * frame[idx - width] -
        frame[idx - width + 1] +
        frame[idx + width - 1] +
        2 * frame[idx + width] +
        frame[idx + width + 1];
      out[idx] = Math.hypot(gx, gy);
    }
  }
  return out;
}

function computePearsonCorrelation(arrA, arrB, length) {
  let meanA = 0;
  let meanB = 0;
  for (let i = 0; i < length; i++) {
    meanA += arrA[i];
    meanB += arrB[i];
  }
  meanA /= length;
  meanB /= length;
  let num = 0;
  let denA = 0;
  let denB = 0;
  for (let i = 0; i < length; i++) {
    const da = arrA[i] - meanA;
    const db = arrB[i] - meanB;
    num += da * db;
    denA += da * da;
    denB += db * db;
  }
  return denA > 0 && denB > 0 ? num / Math.sqrt(denA * denB) : 0;
}

function resolveBenchShotSegments({ previzPath, previzFrames, fps, shotlistPath, cutsArg, pixelCount }) {
  const totalFrames = previzFrames.length;
  const candidateShotlist =
    shotlistPath ||
    (fs.existsSync(path.join(path.dirname(previzPath), 'shotlist.json'))
      ? path.join(path.dirname(previzPath), 'shotlist.json')
      : null);

  if (candidateShotlist && fs.existsSync(candidateShotlist)) {
    const raw = JSON.parse(fs.readFileSync(candidateShotlist, 'utf8'));
    const list = Array.isArray(raw) ? raw : Array.isArray(raw?.shots) ? raw.shots : [];
    if (list.length > 0) {
      let cursorSec = 0;
      return {
        boundarySource: `shotlist:${candidateShotlist}`,
        segments: list.map((shot, i) => {
          const startSec = Number.isFinite(Number(shot.startSec)) ? Number(shot.startSec) : cursorSec;
          const durSec = Number(shot.durationSec) || 3;
          const endSec = Number.isFinite(Number(shot.endSec)) ? Number(shot.endSec) : startSec + durSec;
          cursorSec = endSec;
          const startFrame = Math.max(0, Math.min(totalFrames, Math.round(startSec * fps)));
          const endFrame = Math.max(startFrame + 1, Math.min(totalFrames, Math.round(endSec * fps)));
          return {
            shotIndex: i + 1,
            shotId: String(shot.shotId || shot.name || `shot_${String(i + 1).padStart(2, '0')}`),
            startSec: Number((startFrame / fps).toFixed(3)),
            endSec: Number((endFrame / fps).toFixed(3)),
            startFrame,
            endFrame,
          };
        }),
      };
    }
  }

  if (cutsArg) {
    const nums = cutsArg
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n) && n >= 0)
      .sort((a, b) => a - b);
    const totalSec = totalFrames / fps;
    if (nums.length === 0 || nums[0] > 0.001) nums.unshift(0);
    if (nums[nums.length - 1] < totalSec - 0.02) nums.push(totalSec);
    const segments = [];
    for (let i = 0; i < nums.length - 1; i++) {
      const startFrame = Math.max(0, Math.min(totalFrames, Math.round(nums[i] * fps)));
      const endFrame = Math.max(startFrame + 1, Math.min(totalFrames, Math.round(nums[i + 1] * fps)));
      segments.push({
        shotIndex: i + 1,
        shotId: `shot_${String(i + 1).padStart(2, '0')}`,
        startSec: Number((startFrame / fps).toFixed(3)),
        endSec: Number((endFrame / fps).toFixed(3)),
        startFrame,
        endFrame,
      });
    }
    return { boundarySource: `cuts:${cutsArg}`, segments };
  }

  // Auto-detect hard shot cuts on previz reference MP4 via frame-diff spikes
  const diffs = new Float64Array(totalFrames);
  const nonZero = [];
  for (let i = 1; i < totalFrames; i++) {
    const d = computeFrameMad(previzFrames[i - 1], previzFrames[i], pixelCount);
    diffs[i] = d;
    nonZero.push(d);
  }
  nonZero.sort((a, b) => a - b);
  const median = nonZero.length > 0 ? nonZero[Math.floor(nonZero.length / 2)] : 1;
  const threshold = Math.max(12.0, median * 4.5);
  const minGapFrames = Math.max(6, Math.round(fps * 0.5));
  const cutFrames = [0];

  for (let i = 1; i < totalFrames - 1; i++) {
    if (diffs[i] >= threshold && diffs[i] >= diffs[i - 1] && diffs[i] >= diffs[i + 1]) {
      if (i - cutFrames[cutFrames.length - 1] >= minGapFrames && totalFrames - i >= minGapFrames) {
        cutFrames.push(i);
      }
    }
  }
  cutFrames.push(totalFrames);

  const segments = [];
  for (let i = 0; i < cutFrames.length - 1; i++) {
    const startFrame = cutFrames[i];
    const endFrame = cutFrames[i + 1];
    segments.push({
      shotIndex: i + 1,
      shotId: `shot_${String(i + 1).padStart(2, '0')}`,
      startSec: Number((startFrame / fps).toFixed(3)),
      endSec: Number((endFrame / fps).toFixed(3)),
      startFrame,
      endFrame,
    });
  }
  return { boundarySource: 'previz_hard_cut_autodetect', segments };
}

function runPrevizBenchmarkCli(args) {
  const valueFlags = new Set(['--shotlist', '--cuts', '--out', '--fps', '--static-threshold']);
  const positionals = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (valueFlags.has(a)) {
      i += 1;
      continue;
    }
    if (a.startsWith('--')) continue;
    positionals.push(a);
  }

  if (positionals.length < 2) {
    throw new Error(
      'Usage: zion bench <previz.mp4> <gen1.mp4> [<gen2.mp4> ...] [--shotlist <shotlist.json>] [--cuts <0,4,7,...>] [--out <report_prefix>]'
    );
  }

  const previzPath = path.resolve(positionals[0]);
  const genPaths = positionals.slice(1).map((p) => path.resolve(p));
  for (const p of [previzPath, ...genPaths]) {
    if (!fs.existsSync(p)) {
      throw new Error(`Video file not found: ${p}`);
    }
  }

  const fps = Math.max(1, Number(getFlag(args, '--fps', '24')) || 24);
  const staticThresholdMad = Number(getFlag(args, '--static-threshold', '1.0')) || 1.0;
  const shotlistPathArg = getFlag(args, '--shotlist');
  const shotlistPath = shotlistPathArg ? path.resolve(shotlistPathArg) : undefined;
  const cutsArg = getFlag(args, '--cuts');
  const outPrefixArg = getFlag(args, '--out', path.join(process.cwd(), 'zion_bench_report'));
  const outPrefix = path.resolve(outPrefixArg).replace(/\.(json|md)$/i, '');

  const dims = probeVideoDimensions(previzPath);
  const shortEdge = 144;
  const evalWidth =
    dims.width <= dims.height
      ? shortEdge
      : Math.max(shortEdge, Math.round(((shortEdge * dims.width) / dims.height) / 2) * 2);
  const evalHeight =
    dims.height < dims.width
      ? shortEdge
      : Math.max(shortEdge, Math.round(((shortEdge * dims.height) / dims.width) / 2) * 2);
  const pixelCount = evalWidth * evalHeight;

  const previzFrames = decodeGrayFrames(previzPath, evalWidth, evalHeight, fps);
  if (previzFrames.length < 2) {
    throw new Error(`Previz video has fewer than 2 frames: ${previzPath}`);
  }
  const previzSobels = previzFrames.map((f) => computeSobelMagnitude(f, evalWidth, evalHeight));

  const { boundarySource, segments } = resolveBenchShotSegments({
    previzPath,
    previzFrames,
    fps,
    shotlistPath,
    cutsArg,
    pixelCount,
  });

  function evaluateVideo(videoPath, label, isPreviz = false) {
    const frames = isPreviz ? previzFrames : decodeGrayFrames(videoPath, evalWidth, evalHeight, fps);
    const allIntraDiffs = [];
    const allCorrs = [];

    const perShot = segments.map((seg) => {
      const endF = Math.min(seg.endFrame, frames.length, previzFrames.length);
      const diffs = [];
      for (let f = seg.startFrame + 1; f < endF; f++) {
        const d = computeFrameMad(frames[f - 1], frames[f], pixelCount);
        diffs.push(d);
        allIntraDiffs.push(d);
      }
      const corrs = [];
      for (let f = seg.startFrame; f < endF; f++) {
        if (isPreviz) {
          corrs.push(1.0);
          allCorrs.push(1.0);
        } else {
          const sb = computeSobelMagnitude(frames[f], evalWidth, evalHeight);
          const c = computePearsonCorrelation(previzSobels[f], sb, pixelCount);
          corrs.push(c);
          allCorrs.push(c);
        }
      }
      const motionEnergyMad =
        diffs.length > 0 ? diffs.reduce((a, b) => a + b, 0) / diffs.length : 0;
      const staticCount = diffs.filter((d) => d < staticThresholdMad).length;
      const staticFramesPct = diffs.length > 0 ? (staticCount / diffs.length) * 100 : 100;
      const edgeLayoutCorrelation =
        corrs.length > 0 ? corrs.reduce((a, b) => a + b, 0) / corrs.length : 0;

      return {
        shotIndex: seg.shotIndex,
        shotId: seg.shotId,
        startSec: seg.startSec,
        endSec: seg.endSec,
        frameCount: Math.max(0, endF - seg.startFrame),
        motionEnergyMad: Number(motionEnergyMad.toFixed(4)),
        staticFramesPct: Number(staticFramesPct.toFixed(2)),
        edgeLayoutCorrelation: Number(edgeLayoutCorrelation.toFixed(4)),
      };
    });

    const overallMotionMad =
      allIntraDiffs.length > 0
        ? allIntraDiffs.reduce((a, b) => a + b, 0) / allIntraDiffs.length
        : 0;
    const overallStaticPct =
      allIntraDiffs.length > 0
        ? (allIntraDiffs.filter((d) => d < staticThresholdMad).length / allIntraDiffs.length) * 100
        : 100;
    const overallEdgeCorr =
      allCorrs.length > 0 ? allCorrs.reduce((a, b) => a + b, 0) / allCorrs.length : 0;

    return {
      label,
      path: videoPath,
      fileName: path.basename(videoPath),
      totalFrames: frames.length,
      overall: {
        motionEnergyMad: Number(overallMotionMad.toFixed(4)),
        staticFramesPct: Number(overallStaticPct.toFixed(2)),
        edgeLayoutCorrelation: Number(overallEdgeCorr.toFixed(4)),
      },
      shots: perShot,
    };
  }

  const previzMetrics = evaluateVideo(previzPath, 'previz', true);
  const generations = genPaths.map((gp, idx) =>
    evaluateVideo(gp, `gen_${idx + 1}`, false)
  );

  // When 2+ generations are supplied, attach motion ratio vs final baseline generation (e.g., guided vs unguided)
  let comparisonVsBaseline = null;
  if (generations.length >= 2) {
    const candidate = generations[0];
    const baseline = generations[generations.length - 1];
    const overallRatioPct =
      baseline.overall.motionEnergyMad > 0
        ? Number(
            ((candidate.overall.motionEnergyMad / baseline.overall.motionEnergyMad) * 100).toFixed(2)
          )
        : 0;
    comparisonVsBaseline = {
      candidateFile: candidate.fileName,
      baselineFile: baseline.fileName,
      overallMotionPctOfBaseline: overallRatioPct,
      perShotMotionPctOfBaseline: segments.map((seg, i) => {
        const cm = candidate.shots[i]?.motionEnergyMad || 0;
        const bm = baseline.shots[i]?.motionEnergyMad || 0;
        return {
          shotIndex: seg.shotIndex,
          shotId: seg.shotId,
          motionPctOfBaseline: bm > 0 ? Number(((cm / bm) * 100).toFixed(2)) : 0,
          candidateEdgeCorrelation: candidate.shots[i]?.edgeLayoutCorrelation ?? 0,
          baselineEdgeCorrelation: baseline.shots[i]?.edgeLayoutCorrelation ?? 0,
        };
      }),
    };
  }

  const report = {
    schema: 'zion.previz_benchmark.v1',
    generatedAt: new Date().toISOString(),
    config: {
      fps,
      evalWidth,
      evalHeight,
      staticThresholdMad,
      boundarySource,
    },
    previz: previzMetrics,
    generations,
    comparisonVsBaseline,
  };

  const mdLines = [
    `# Zion Previz Performance Benchmark`,
    ``,
    `- **Previz Reference:** \`${previzMetrics.fileName}\` (${previzMetrics.totalFrames} frames @ ${fps} fps, eval ${evalWidth}×${evalHeight})`,
    `- **Shot Boundaries (${segments.length} shots):** \`${boundarySource}\``,
    `- **Static Frame Threshold:** MAD < ${staticThresholdMad.toFixed(2)}`,
    ``,
    `## Overall Summary`,
    ``,
    `| Run | File | Motion Energy (MAD) | Static Frames % | Edge-Layout Corr vs Previz |${
      comparisonVsBaseline ? ` % of Baseline (${comparisonVsBaseline.baselineFile}) |` : ''
    }`,
    `|---|---|---:|---:|---:|${comparisonVsBaseline ? '---:|' : ''}`,
    `| Previz | \`${previzMetrics.fileName}\` | ${previzMetrics.overall.motionEnergyMad.toFixed(3)} | ${previzMetrics.overall.staticFramesPct.toFixed(1)}% | 1.000 |${
      comparisonVsBaseline ? ' — |' : ''
    }`,
  ];

  for (const gen of generations) {
    const baseMad = generations[generations.length - 1].overall.motionEnergyMad;
    const pctStr =
      comparisonVsBaseline && baseMad > 0
        ? ` ${((gen.overall.motionEnergyMad / baseMad) * 100).toFixed(1)}% |`
        : comparisonVsBaseline
          ? ' — |'
          : '';
    mdLines.push(
      `| ${gen.label} | \`${gen.fileName}\` | ${gen.overall.motionEnergyMad.toFixed(3)} | ${gen.overall.staticFramesPct.toFixed(1)}% | ${gen.overall.edgeLayoutCorrelation.toFixed(3)} |${pctStr}`
    );
  }

  mdLines.push(``, `## Per-Shot Breakdown`, ``);
  const shotHeaderCols = [
    'Shot',
    'Window (s)',
    ...generations.flatMap((g) => [
      `${g.label} MAD`,
      `${g.label} Static%`,
      `${g.label} EdgeCorr`,
    ]),
  ];
  if (comparisonVsBaseline) {
    shotHeaderCols.push('gen_1 / baseline %');
  }
  mdLines.push(`| ${shotHeaderCols.join(' | ')} |`);
  mdLines.push(
    `| ${shotHeaderCols.map((_, idx) => (idx < 2 ? '---' : '---:')).join(' | ')} |`
  );

  segments.forEach((seg, idx) => {
    const row = [
      `${seg.shotIndex} (\`${seg.shotId}\`)`,
      `${seg.startSec.toFixed(2)}–${seg.endSec.toFixed(2)}`,
    ];
    for (const g of generations) {
      const s = g.shots[idx];
      row.push(
        s.motionEnergyMad.toFixed(3),
        `${s.staticFramesPct.toFixed(1)}%`,
        s.edgeLayoutCorrelation.toFixed(3)
      );
    }
    if (comparisonVsBaseline) {
      row.push(
        `${comparisonVsBaseline.perShotMotionPctOfBaseline[idx].motionPctOfBaseline.toFixed(1)}%`
      );
    }
    mdLines.push(`| ${row.join(' | ')} |`);
  });

  const markdown = mdLines.join('\n') + '\n';
  const jsonPath = `${outPrefix}.json`;
  const mdPath = `${outPrefix}.md`;
  fs.mkdirSync(path.dirname(jsonPath), { recursive: true });
  fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  fs.writeFileSync(mdPath, markdown, 'utf8');

  return { report, markdown, jsonPath, mdPath };
}

main().catch((err) => {
  console.error('Zion CLI Error:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
