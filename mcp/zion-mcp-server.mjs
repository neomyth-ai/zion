#!/usr/bin/env node
/**
 * ZION 4.2.0 — Model Context Protocol (MCP) Server for Claude Desktop, Claude Code & AI Agents
 *
 * Includes all 13 Battle-Tested v4 Director Upgrades:
 * 1. Inline Base64 MCP Image Vision on `zion_snapshot_frame` + Whole-Scene Contact Sheets (`zion_render_contact_sheet`)
 * 2. Full 6-DOF + Scale + Visibility `transformTrack` for ANY Prop or Actor (rolling slabs, doors, darts, tumbling bodies)
 * 3. One-Command Bone & Object Socket Attachment (`attachTo`: weapon -> right_hand, crown -> crown/head, with `attachAtSec`/`detachAtSec`)
 * 4. Rigged `.glb` SkinnedMesh + AnimationMixer `clipTrack` & original PBR texture preservation + native creature `morphology` (muzzle, animated tail) & 20 poses
 * 5. On-the-Spot Turning (`facingYawDeg` / `turnToActorId`) + 2-Bone Analytical Arm IK (`leftHandTarget` / `rightHandTarget`)
 * 6. Placeable, Colorable, Flickering & Fading 3D Lights (`lights` + `intensityTrack` + `pitch_dark` atmosphere)
 * 7. Physical Aperture Bokeh & Rack-Focus Pulls (`apertureFStop`, `focusDistanceM`, `focusTargetActorId`)
 * 8. Expressive 3D Facial Rigs (`face`: eyelids, eye direction, brows, open/closed mouth)
 * 9. Deterministic VFX & Working Mirrors (`fire`, `lava`, see-through `smoke_volume`, `mirror` Reflector, scene fog)
 * 10. 150m–300m+ Epic Set Auto-Fitting 4096² Shadows & Adaptive Full-Range Depth Pass
 * 11. Saved Shot-List Incremental Re-Render (`<sequenceName>.shotlist.json`, `onlyChanged: true` skips unchanged shots in 0ms)
 * 12. Closed-Loop Telemetry Checks for Character-Blocking-Character, Cropped Heads/Crowns & Crossing the 180° Line
 * 13. One-Export-Per-HappyWan-Clip Bundle (`happywan_clip_bundle`: control MP4s + prompt.txt + first/last PNGs + reference images together)
 */

import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { advanceCarriedActorsWithVariance } from '../src/shared/crowdVariance.mjs';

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
  const rt = readAppSupportRuntime();
  if (rt?.activePort && Number.isFinite(Number(rt.activePort))) {
    return `http://127.0.0.1:${Number(rt.activePort)}`;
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
  // Pre-seed token file if server hasn't booted yet so client & spawned server share one token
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

function readAppSupportRuntime() {
  const rtPath = path.join(getZionAppSupportDir(), 'runtime.json');
  if (!fs.existsSync(rtPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(rtPath, 'utf8'));
  } catch {
    return null;
  }
}

function resolveStandaloneServerBundle() {
  const rt = readAppSupportRuntime();
  const candidates = [
    path.join(PROJECT_ROOT, 'dist-server', 'server.mjs'),
    path.join(SCRIPT_ROOT, 'dist-server', 'server.mjs'),
    path.join(SCRIPT_ROOT, 'server.mjs'),
    rt?.appResourcesDir ? path.join(rt.appResourcesDir, 'app', 'server.mjs') : '',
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

function resolveBundledAgentGuideText() {
  const rt = readAppSupportRuntime();
  const candidates = [
    path.join(PROJECT_ROOT, 'docs', 'AGENT_GUIDE.md'),
    path.join(SCRIPT_ROOT, 'docs', 'AGENT_GUIDE.md'),
    path.join(getZionAppSupportDir(), 'AGENT_GUIDE.md'),
    rt?.appResourcesDir ? path.join(rt.appResourcesDir, 'app', 'docs', 'AGENT_GUIDE.md') : '',
    process.platform === 'win32' && process.env.LOCALAPPDATA
      ? path.join(process.env.LOCALAPPDATA, 'Programs', 'Zion', 'resources', 'app', 'docs', 'AGENT_GUIDE.md')
      : '',
    '/Applications/Zion.app/Contents/Resources/app/docs/AGENT_GUIDE.md',
    path.join(os.homedir(), 'Applications', 'Zion.app', 'Contents', 'Resources', 'app', 'docs', 'AGENT_GUIDE.md'),
    path.join(PROJECT_ROOT, 'CLAUDE.md'),
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) {
      return fs.readFileSync(c, 'utf8');
    }
  }
  return '# Zion AI Director Guide\nCall `zion_get_catalog_and_state` to inspect available tools and scene state.';
}

let bootPromise = null;

async function isServerAlive() {
  try {
    const base = resolveZionBaseUrl();
    const token = getLocalZionApiToken();
    const res = await fetch(`${base}/api/agent/catalog`, {
      headers: { 'X-Zion-Token': token },
      signal: AbortSignal.timeout(1500),
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function ensureZionServer() {
  if (await isServerAlive()) return;
  if (bootPromise) return bootPromise;

  bootPromise = (async () => {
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
      if (await isServerAlive()) return;
    }
    throw new Error(`Failed to start Zion server at ${resolveZionBaseUrl()}`);
  })();

  try {
    await bootPromise;
  } finally {
    bootPromise = null;
  }
}

async function zionApi(endpoint, method = 'GET', body = undefined) {
  await ensureZionServer();
  const base = resolveZionBaseUrl();
  const token = getLocalZionApiToken();
  const headers = { 'X-Zion-Token': token };
  if (body) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${base}${endpoint}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = { raw: text };
  }
  if (!res.ok || parsed?.ok === false) {
    throw new Error(parsed?.error || `HTTP ${res.status}: ${text.slice(0, 300)}`);
  }
  return parsed;
}

const POSE_ENUM = [
  'standing',
  'walking',
  'running',
  'seated',
  'action',
  'kneeling',
  'looking_up',
  'draw_weapon',
  'strike_lunge',
  'defend_block',
  'recoil_hit',
  'point_forward',
  'crouch_stealth',
  'hands_raised',
  'kick',
  'throw',
  'fall_back',
  'fall_prone',
  'leap_airborne',
  'roar_chant',
];

const AIM_BONE_ENUM = [
  'eyes',
  'head',
  'crown',
  'mouth',
  'chest',
  'spine',
  'pelvis',
  'left_hand',
  'right_hand',
  'weapon_tip',
  'left_foot',
  'right_foot',
  'feet',
  'tail_tip',
];

const PRIMITIVE_KIND_ENUM = [
  'wall',
  'pillar',
  'stairs',
  'arch',
  'box',
  'cylinder',
  'cone',
  'sphere',
  'ramp',
  'table',
  'chair',
  'rock',
  'lamp',
  'glb',
  'fire',
  'lava',
  'smoke_volume',
  'mirror',
];

const RENDER_PASS_ENUM = ['clay', 'depth', 'normal', 'lineart', 'skeleton'];

const STUNT_PRESET_ENUM = [
  'helix_spiral_rise',
  'fpv_gap_thread',
  'pendulum_swoop',
  'whip_pan_two_subject',
  'bullet_time_orbit_ramps',
  'ankle_to_eyes_pedestal_reveal',
  'weapon_follow_slash',
  'vertigo_dolly_counter_zoom',
];

const SPEED_RAMP_PRESET_ENUM = [
  'none',
  'bullet_time_whip',
  'whip_snap_hitstop',
  'slow_mo_impact',
  'ramp_in_out',
];

const TRANSFORM_TRACK_SCHEMA = {
  type: 'array',
  description:
    'Full 6-DOF + Scale + Visibility track over time for ANY object (`position: [x,y,z]`, continuous multi-turn `rotation: [rxDeg, ryDeg, rzDeg]` so slabs can roll 720°+ and bodies can tumble, `scale: [sx,sy,sz]`, and step `visible: true|false`).',
  items: {
    type: 'object',
    properties: {
      timeSec: { type: 'number' },
      position: { type: 'array', items: { type: 'number' } },
      rotation: {
        type: 'array',
        items: { type: 'number' },
        description: '[pitchX, yawY, rollZ] in continuous degrees.',
      },
      scale: { type: 'array', items: { type: 'number' } },
      visible: { type: 'boolean' },
      ease: {
        type: 'string',
        enum: ['easeInOut', 'easeOut', 'easeIn', 'linear', 'whip', 'settle'],
        description: 'Defaults to "easeInOut" when omitted. Use "settle" for weighted <=5% overshoot & settle.',
      },
    },
    required: ['timeSec'],
  },
};

const ATTACH_TO_SCHEMA = {
  type: 'object',
  description:
    'One-command parent-to-bone socket constraint (e.g. `{ targetId: "hero_lead", bone: "right_hand" }` for a weapon or `{ targetId: "guard_captain", bone: "crown" }` for headgear). Optional `attachAtSec` / `detachAtSec` for picking up or throwing.',
  properties: {
    targetType: { type: 'string', enum: ['actor', 'prop'] },
    targetId: { type: 'string' },
    bone: {
      type: 'string',
      description:
        'Socket/bone name: "right_hand", "left_hand", "head", "crown", "eyes", "mouth", "chest", "spine", "pelvis", "left_foot", "right_foot", "tail_tip", "weapon_tip", or any rigged GLB bone name.',
    },
    offsetPosition: { type: 'array', items: { type: 'number' } },
    offsetRotation: { type: 'array', items: { type: 'number' } },
    attachAtSec: { type: 'number' },
    detachAtSec: { type: 'number' },
  },
  required: ['targetId'],
};

const HAND_IK_TARGET_SCHEMA = {
  type: 'object',
  description:
    '2-bone analytical arm IK target: point/reach a hand directly to `worldPoint: [x,y,z]`, `targetActorId` (+ `targetBone`), or `targetPropId`!',
  properties: {
    worldPoint: { type: 'array', items: { type: 'number' } },
    targetActorId: { type: 'string' },
    targetBone: { type: 'string' },
    targetPropId: { type: 'string' },
    offset: { type: 'array', items: { type: 'number' } },
    weight: { type: 'number', description: '0..1 IK blend weight (default 1.0).' },
  },
};

const FACE_EXPRESSION_SCHEMA = {
  type: 'object',
  description:
    '3D facial expression for reaction shots: `eyelids` (0=wide shocked, 0.2=neutral, 0.65=narrowed glare, 1=closed/blink), `eyeYawDeg`/`eyePitchDeg`, `brows` ("neutral"|"angry"|"sad_worried"|"surprised"|"determined"|"raised_left"), `mouthOpen` (0=closed..1=roar/gasp), `mouthCurve` (-1 frown..+1 smirk).',
  properties: {
    eyelids: { type: 'number' },
    eyeYawDeg: { type: 'number' },
    eyePitchDeg: { type: 'number' },
    brows: {
      type: 'string',
      enum: [
        'neutral',
        'angry',
        'sad_worried',
        'surprised',
        'determined',
        'raised_left',
      ],
    },
    browAngleDeg: { type: 'number' },
    browLift: { type: 'number' },
    mouthOpen: { type: 'number' },
    mouthCurve: { type: 'number' },
  },
};

const CLIP_TRACK_SCHEMA = {
  type: 'array',
  description:
    'Timed skeletal animation clip sequence for rigged `.glb` models (e.g. `[{ timeSec: 0, clip: "Idle" }, { timeSec: 0.8, clip: "Kick", crossfadeSec: 0.2 }]`).',
  items: {
    type: 'object',
    properties: {
      timeSec: { type: 'number' },
      clip: { type: 'string' },
      speed: { type: 'number' },
      loop: { type: 'boolean' },
      clipOffsetSec: { type: 'number' },
      crossfadeSec: { type: 'number' },
    },
    required: ['timeSec', 'clip'],
  },
};

const ACTION_TRACK_SCHEMA = {
  type: 'array',
  description:
    'Timed performance/combat beats across the shot timeline: blends 20 poses, on-the-spot turning (`facingYawDeg` / `turnToActorId`), 2-bone hand IK (`leftHandTarget`/`rightHandTarget`), head eyelines (`lookAtActorId`), and 3D facial reactions (`face`)!',
  items: {
    type: 'object',
    properties: {
      timeSec: { type: 'number' },
      pose: { type: 'string', enum: POSE_ENUM },
      transitionSec: { type: 'number' },
      facingYawDeg: {
        type: 'number',
        description: 'Turn character on the spot to this heading (degrees) without walking!',
      },
      turnToActorId: {
        type: 'string',
        description: 'Spin character on the spot to face another actor ID!',
      },
      lookAtActorId: { type: 'string' },
      headYawDeg: { type: 'number' },
      headPitchDeg: { type: 'number' },
      torsoTwistDeg: { type: 'number' },
      leftHandTarget: HAND_IK_TARGET_SCHEMA,
      rightHandTarget: HAND_IK_TARGET_SCHEMA,
      face: FACE_EXPRESSION_SCHEMA,
      ease: {
        type: 'string',
        enum: ['easeInOut', 'easeOut', 'easeIn', 'linear', 'whip', 'settle'],
      },
      performanceNote: {
        type: 'string',
        description:
          'Acting beat direction written in time order into PERFORMANCE: section of prompt.txt (e.g. "eyes flick left toward the pillar before he inhales").',
      },
    },
    required: ['timeSec'],
  },
};

const CROWD_VARIANCE_SCHEMA = {
  type: 'object',
  description:
    'Per-group timing variance `{ [group]: { offsetSec: [min, max], speedPct, seed } }`. Default when a group has 3+ actors: `offsetSec: [0.1, 0.6]`, `speedPct: 15`.',
  additionalProperties: {
    type: 'object',
    properties: {
      offsetSec: {
        type: 'array',
        items: { type: 'number' },
        description: '[minSec, maxSec] reaction offset window.',
      },
      speedPct: {
        type: 'number',
        description: 'Speed variance percentage (e.g. 15 = +-15%).',
      },
      seed: { type: 'number' },
    },
  },
};

const LIFE_OBJECT_SCHEMA = {
  type: 'object',
  description:
    'Seeded procedural life layer (breath, weight shift, <=2° idle head/eye drift, randomized 3–6s blinks). Enabled by default on mannequins; disabled by default on .glb (where additive to spine/neck/head when enabled).',
  properties: {
    enabled: { type: 'boolean' },
    breathAmp: { type: 'number', description: '0..1 chest breath amplitude.' },
    breathRateHz: { type: 'number' },
    weightShiftAmp: { type: 'number' },
    headDriftDeg: { type: 'number' },
    eyeDriftDeg: { type: 'number' },
    blinkEveryS: { type: 'number' },
    seed: { type: 'number' },
  },
};

const PERFORMANCE_OBJECT_SCHEMA = {
  type: 'object',
  description:
    'Actor acting subtext written into PERFORMANCE: section of prompt.txt (want & thought first, then beat performanceNotes, then physicality — never pose enum names).',
  properties: {
    want: { type: 'string' },
    thought: { type: 'string' },
    physicality: { type: 'string' },
  },
};

const MOTION_PATH_SCHEMA = {
  type: 'object',
  properties: {
    startDelaySec: { type: 'number' },
    ease: {
      type: 'string',
      enum: ['easeInOut', 'easeOut', 'easeIn', 'linear', 'whip', 'settle'],
      description: 'Defaults to "easeInOut" when omitted; avoid "linear" on actors.',
    },
    autoFaceDirection: { type: 'boolean' },
    gait: { type: 'string', enum: ['walk', 'run'] },
    waypoints: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          label: { type: 'string' },
          position: { type: 'array', items: { type: 'number' } },
          travelSec: { type: 'number' },
          staySec: { type: 'number' },
        },
        required: ['position'],
      },
    },
  },
};

const LIGHTS_ARRAY_SCHEMA = {
  type: 'array',
  description:
    'Placeable, colorable, flickering & time-fading 3D lights (`point`, `spot`, `directional`). Supports `attachTo` (e.g. attach torch light to hand) and `intensityTrack` fades!',
  items: {
    type: 'object',
    properties: {
      id: { type: 'string' },
      name: { type: 'string' },
      kind: { type: 'string', enum: ['point', 'spot', 'directional'] },
      position: { type: 'array', items: { type: 'number' } },
      targetPosition: { type: 'array', items: { type: 'number' } },
      targetActorId: { type: 'string' },
      attachTo: ATTACH_TO_SCHEMA,
      color: { type: 'string', description: 'Hex color e.g. "#ff6a1a".' },
      intensity: { type: 'number', description: 'Light brightness (e.g. 0..60).' },
      distance: { type: 'number', description: 'Falloff range in meters (default 35).' },
      angleDeg: { type: 'number', description: 'Spot cone angle in degrees.' },
      penumbra: { type: 'number' },
      castShadow: { type: 'boolean' },
      flicker: { type: 'number', description: '0..1 organic fire flicker.' },
      visible: { type: 'boolean' },
      intensityTrack: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            timeSec: { type: 'number' },
            intensity: { type: 'number' },
            color: { type: 'string' },
            position: { type: 'array', items: { type: 'number' } },
            visible: { type: 'boolean' },
          },
          required: ['timeSec'],
        },
      },
    },
    required: ['position'],
  },
};

const ATMOSPHERE_SCHEMA = {
  type: 'object',
  description:
    'Scene darkness, exposure, fog, and epic-scale 150m+ hall depth/shadow bounds. For pitch darkness set `{ backgroundColor: "#040508", ambientIntensity: 0.02, keyLightIntensity: 0 }`.',
  properties: {
    backgroundColor: { type: 'string' },
    ambientSkyColor: { type: 'string' },
    ambientGroundColor: { type: 'string' },
    ambientIntensity: { type: 'number' },
    keyLightIntensity: { type: 'number' },
    keyLightColor: { type: 'string' },
    keyLightPosition: { type: 'array', items: { type: 'number' } },
    rimLightIntensity: { type: 'number' },
    exposure: { type: 'number' },
    fogMode: { type: 'string', enum: ['preset', 'none', 'exp2', 'linear'] },
    fogColor: { type: 'string' },
    fogDensity: { type: 'number' },
    fogNearM: { type: 'number' },
    fogFarM: { type: 'number' },
    depthNearM: { type: 'number' },
    depthFarM: { type: 'number' },
    shadowRangeM: { type: 'number' },
  },
};

const SPEED_RAMPS_SCHEMA = {
  type: 'array',
  items: {
    type: 'object',
    properties: {
      startSec: { type: 'number' },
      endSec: { type: 'number' },
      speedMultiplier: { type: 'number' },
    },
    required: ['startSec', 'endSec', 'speedMultiplier'],
  },
};

const IMPULSES_SCHEMA = {
  type: 'array',
  items: {
    type: 'object',
    properties: {
      timeSec: { type: 'number' },
      intensity: { type: 'number' },
      durationSec: { type: 'number' },
      frequencyHz: { type: 'number' },
      direction: {
        type: 'string',
        enum: ['omni', 'vertical', 'lateral', 'axial_punch', 'rotational_roll'],
      },
      focalPunchMm: { type: 'number' },
    },
    required: ['timeSec', 'intensity'],
  },
};

const STUNT_SPLINE_OBJECT_SCHEMA = {
  type: 'object',
  properties: {
    preset: { type: 'string', enum: STUNT_PRESET_ENUM },
    presetId: { type: 'string', enum: STUNT_PRESET_ENUM },
    targetActorId: { type: 'string' },
    secondActorId: { type: 'string' },
    secondaryActorId: { type: 'string' },
    throughPropId: { type: 'string' },
    durationSec: { type: 'number' },
    startRadiusM: { type: 'number' },
    endRadiusM: { type: 'number' },
    startHeightM: { type: 'number' },
    endHeightM: { type: 'number' },
    arcDegrees: { type: 'number' },
    bankRollDeg: { type: 'number' },
    focalLengthMm: { type: 'number' },
    endFocalLengthMm: { type: 'number' },
    clearanceM: { type: 'number' },
    direction: { type: 'string', enum: ['ccw', 'cw'] },
  },
};

const KEYFRAMES_ARRAY_SCHEMA = {
  type: 'array',
  description:
    'Custom Stay + Travel 3D keyframes with `aimBone` transfers AND physical Depth-of-Field / Rack-Focus pulls (`apertureFStop`, `focusDistanceM`, `focusTargetActorId`)!',
  items: {
    type: 'object',
    properties: {
      label: { type: 'string' },
      position: { type: 'array', items: { type: 'number' } },
      lookAt: { type: 'array', items: { type: 'number' } },
      aimWorldPoint: { type: 'array', items: { type: 'number' } },
      targetActorId: { type: 'string' },
      aimBone: { type: 'string', enum: AIM_BONE_ENUM },
      framingOffsetYaw: { type: 'number' },
      framingOffsetPitch: { type: 'number' },
      roll: { type: 'number' },
      focalLengthMm: { type: 'number' },
      apertureFStop: {
        type: 'number',
        description:
          'Optical aperture f-stop (e.g. 1.4, 2.0, 2.8, 5.6; >=11 or omitted = deep sharp focus). Smoothly interpolated across keyframes!',
      },
      focusDistanceM: {
        type: 'number',
        description: 'Explicit focus plane distance in meters for rack-focus pulls.',
      },
      focusTargetActorId: {
        type: 'string',
        description:
          'Auto-pull focus onto this actor ID (can differ from camera aim `targetActorId` and transfer mid-shot!).',
      },
      focusAimBone: { type: 'string', enum: AIM_BONE_ENUM },
      staySec: { type: 'number' },
      travelSec: { type: 'number' },
      ease: {
        type: 'string',
        enum: ['easeInOut', 'easeOut', 'easeIn', 'linear', 'whip', 'settle'],
        description: 'Defaults to "easeInOut" when omitted. Use "settle" for weighted <=5% overshoot & settle.',
      },
    },
    required: ['position'],
  },
};

const PROP_ITEM_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    name: { type: 'string' },
    kind: { type: 'string', enum: PRIMITIVE_KIND_ENUM },
    position: { type: 'array', items: { type: 'number' } },
    rotationY: { type: 'number' },
    rotationX: { type: 'number' },
    rotationZ: { type: 'number' },
    rotation: {
      type: 'array',
      items: { type: 'number' },
      description: 'Full [rx, ry, rz] degrees.',
    },
    scale: { type: 'array', items: { type: 'number' } },
    visible: { type: 'boolean' },
    tint: { type: 'string' },
    emissiveColor: { type: 'string' },
    emissiveIntensity: { type: 'number' },
    opacity: { type: 'number' },
    materialMode: { type: 'string', enum: ['clay', 'original', 'emissive'] },
    preserveMetricScale: {
      type: 'boolean',
      description:
        'Set true (default on scultaCode/.sculta/.step) to keep exact 1:1 glTF metric dimensions & origin.',
    },
    glbFilePath: {
      type: 'string',
      description:
        'Path to .glb/.gltf OR any Sculta-supported 3D/CAD/2D file (.sculta, .step, .fbx, .obj, .stl, .3mf, .usdz, .usda, .dae, .ply, .vox, .svg, .dxf, .blend).',
    },
    scultaCode: {
      type: 'string',
      description:
        '1-turn inline Sculta-Pipe 3D modeling script (e.g. `arch = box(4,0.8,4.2,z0=0) | cut(box(2.4,2,3.2,z0=0)) | bevel(vertical,0.1) | mat("stone",color=(0.74,0.66,0.54))`).Evaluates --strict --scene into a cached Y-up PBR .glb in ~12ms!',
    },
    scultaUnit: {
      type: 'string',
      enum: ['m', 'cm', 'mm', 'in', 'ft'],
      description: 'Model unit for scultaCode or file conversion (default "m").',
    },
    scultaScene: {
      type: 'boolean',
      description: 'Export all named Sculta parts together (default true).',
    },
    scultaExtrude: {
      type: 'number',
      description: 'Extrusion thickness in meters when glbFilePath points to a 2D .svg or .dxf profile.',
    },
    animationClip: { type: 'string' },
    animationSpeed: { type: 'number' },
    animationLoop: { type: 'boolean' },
    clipTrack: CLIP_TRACK_SCHEMA,
    transformTrack: TRANSFORM_TRACK_SCHEMA,
    attachTo: ATTACH_TO_SCHEMA,
  },
};

const ACTOR_ITEM_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    name: { type: 'string' },
    group: {
      type: 'string',
      description:
        'Crowd group name (e.g. "soldiers"); 3+ actors sharing a group automatically stagger actionTrack beats and motionPath delays/speeds.',
    },
    archetype: { type: 'string' },
    pose: { type: 'string', enum: POSE_ENUM },
    prop: {
      type: 'string',
      enum: ['none', 'staff', 'sword', 'shield', 'torch'],
    },
    position: { type: 'array', items: { type: 'number' } },
    rotationY: { type: 'number' },
    rotation: { type: 'array', items: { type: 'number' } },
    scale: { type: 'array', items: { type: 'number' } },
    visible: { type: 'boolean' },
    heightMeters: { type: 'number' },
    widthScaleOverride: { type: 'number' },
    tint: { type: 'string' },
    glbFilePath: {
      type: 'string',
      description:
        'Optional local rigged or static `.glb` file path (preserves original textured body & SkinnedMesh animation clips!).',
    },
    materialMode: {
      type: 'string',
      enum: ['original', 'clay'],
      description: 'Default "original" keeps GLB textures/colors; "clay" paints sculptor clay.',
    },
    animationClip: { type: 'string' },
    animationSpeed: { type: 'number' },
    animationLoop: { type: 'boolean' },
    clipTrack: CLIP_TRACK_SCHEMA,
    morphology: {
      type: 'object',
      description:
        'Built-in anatomical extensions (e.g. `{ muzzle: true, tail: { lengthM: 1.25, curl: 0.6, wagAmpDeg: 16 }, ears: "simian" }`, or `{ crown: true, horns: true }`).',
      properties: {
        muzzle: { type: ['boolean', 'number'] },
        tail: {
          type: ['boolean', 'object'],
          properties: {
            lengthM: { type: 'number' },
            curl: { type: 'number' },
            wagAmpDeg: { type: 'number' },
            wagSpeedHz: { type: 'number' },
          },
        },
        ears: { type: 'string', enum: ['human', 'simian', 'pointed'] },
        horns: { type: 'boolean' },
        crown: { type: 'boolean' },
      },
    },
    face: FACE_EXPRESSION_SCHEMA,
    life: LIFE_OBJECT_SCHEMA,
    performance: PERFORMANCE_OBJECT_SCHEMA,
    leftHandTarget: HAND_IK_TARGET_SCHEMA,
    rightHandTarget: HAND_IK_TARGET_SCHEMA,
    lookAtActorId: { type: 'string' },
    motionPath: MOTION_PATH_SCHEMA,
    actionTrack: ACTION_TRACK_SCHEMA,
    transformTrack: TRANSFORM_TRACK_SCHEMA,
    attachTo: ATTACH_TO_SCHEMA,
  },
  required: ['name', 'position'],
};

const SEQUENCE_SHOT_ITEM_SCHEMA = {
  type: 'object',
  properties: {
    shotName: { type: 'string' },
    guidance: {
      type: 'string',
      enum: ['camera', 'blocking', 'full'],
      description:
        'Per-shot guidance level ("camera" = depth set-only, "blocking" = capsule depth + set-only lineart, "full" = clay+depth+skeleton+lineart). Auto-selected from framing when omitted.',
    },
    actorProxy: {
      type: 'string',
      enum: ['none', 'capsule'],
      description: 'Actor proxy mode for camera_space depth pass (default "capsule").',
    },
    firstFrameStillPath: {
      type: 'string',
      description: 'Optional user keyframe still copied as first_frame.png (never clay in camera_space).',
    },
    lastFrameStillPath: {
      type: 'string',
      description: 'Optional user keyframe still copied as last_frame.png (never clay in camera_space).',
    },
    generationPrompt: {
      type: 'string',
      description:
        'Visual prompt text bundled directly into this clip’s `prompt.txt` & `happywan_clip.json`.',
    },
    negativePrompt: { type: 'string' },
    referenceImages: {
      type: 'array',
      items: { type: 'string' },
      description:
        'Local file paths of character/location reference images to copy directly into this clip’s `references/` bundle!',
    },
    actorUpdates: {
      type: 'array',
      description:
        'Per-shot actor overrides, `actionTrack`, `motionPath`, `face`, `leftHandTarget`/`rightHandTarget`, or `transformTrack`.',
      items: {
        ...ACTOR_ITEM_SCHEMA,
        required: [],
      },
    },
    objectAnimations: {
      type: 'array',
      description: 'Per-shot moving props/objects (`transformTrack`, `attachTo`, `visible`).',
      items: {
        type: 'object',
        properties: {
          objectId: { type: 'string' },
          visible: { type: 'boolean' },
          attachTo: ATTACH_TO_SCHEMA,
          transformTrack: TRANSFORM_TRACK_SCHEMA,
        },
        required: ['objectId'],
      },
    },
    lightUpdates: LIGHTS_ARRAY_SCHEMA,
    crowdVariance: CROWD_VARIANCE_SCHEMA,
    shotId: { type: 'string' },
    stuntSpline: STUNT_SPLINE_OBJECT_SCHEMA,
    targetActorId: { type: 'string' },
    rigMode: {
      type: 'string',
      enum: ['gimbal', 'fluid', 'tripod', 'handheld', 'crane', 'fpv'],
    },
    keyframes: KEYFRAMES_ARRAY_SCHEMA,
    speedRampPreset: { type: 'string', enum: SPEED_RAMP_PRESET_ENUM },
    speedRamps: SPEED_RAMPS_SCHEMA,
    impulses: IMPULSES_SCHEMA,
  },
  required: ['shotName'],
};

const TOOLS = [
  {
    name: 'zion_get_catalog_and_state',
    description:
      'Get Zion 4.0 live 3D scene state (props, lights, atmosphere, characters, action tracks, camera keyframes, dynamics, recent exports) plus the complete catalog of 18 primitives (including `fire`, `lava`, `smoke_volume`, `mirror`), 36 cinema shots, 8 stunt splines, 20 actor poses, 14 bone sockets, and 5 render passes.',
    inputSchema: {
      type: 'object',
      properties: {
        includeCatalog: { type: 'boolean' },
      },
    },
  },
  {
    name: 'zion_build_environment',
    description:
      'Build or reconstruct a 3D set (supports 150m–300m+ epic halls with auto-scaled 4096² shadows & depth pass!): load a `locationImagePath`, load a `presetId`, or spawn modular `props` (including `fire`, `lava`, see-through `smoke_volume`, working planar `mirror`, moving `transformTrack` doors/slabs/darts, and `attachTo` props), plus custom `lights` and `atmosphere` (`pitch_dark`, fog, exposure).',
    inputSchema: {
      type: 'object',
      properties: {
        directorNote: { type: 'string' },
        presetId: {
          type: 'string',
          enum: [
            'courtyard',
            'dialogue_room',
            'urban_alley',
            'cliff_overlook',
            'soundstage',
          ],
        },
        locationImagePath: { type: 'string' },
        lookMode: { type: 'string', enum: ['photo', 'clay'] },
        depthStrength: { type: 'number' },
        stageName: { type: 'string' },
        aspectRatio: { type: 'string', enum: ['9:16', '16:9', '2.39:1'] },
        lighting: {
          type: 'string',
          enum: [
            'golden',
            'daylight',
            'moonlight',
            'pitch_dark',
            'studio',
            'custom',
          ],
        },
        atmosphere: ATMOSPHERE_SCHEMA,
        crowdVariance: CROWD_VARIANCE_SCHEMA,
        lights: LIGHTS_ARRAY_SCHEMA,
        props: {
          type: 'array',
          items: PROP_ITEM_SCHEMA,
        },
      },
    },
  },
  {
    name: 'zion_place_characters',
    description:
      'Place or update characters: rigged/textured `.glb` models with `animationClip`/`clipTrack`, 2D character image cutouts, or articulated 3D actors with 20 poses (`kick`, `throw`, `fall_back`, `leap_airborne`, `roar_chant`...), creature `morphology` (`muzzle`, animated `tail`, `crown`, `horns`), expressive 3D `face` (eyelids, eye look, brows, open/closed mouth), on-the-spot turning (`facingYawDeg`/`turnToActorId`), and 2-bone arm IK (`leftHandTarget`/`rightHandTarget`).',
    inputSchema: {
      type: 'object',
      properties: {
        clearExistingActors: { type: 'boolean' },
        crowdVariance: CROWD_VARIANCE_SCHEMA,
        characterImages: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              filePath: { type: 'string' },
              id: { type: 'string' },
              name: { type: 'string' },
              position: { type: 'array', items: { type: 'number' } },
              heightMeters: { type: 'number' },
              renderMode: {
                type: 'string',
                enum: ['cutout', 'silhouette', 'mannequin'],
              },
              billboardToCamera: { type: 'boolean' },
              lookAtActorId: { type: 'string' },
              life: LIFE_OBJECT_SCHEMA,
              performance: PERFORMANCE_OBJECT_SCHEMA,
              motionPath: MOTION_PATH_SCHEMA,
              actionTrack: ACTION_TRACK_SCHEMA,
            },
            required: ['filePath'],
          },
        },
        clayActors: {
          type: 'array',
          items: ACTOR_ITEM_SCHEMA,
        },
        glbModels: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              filePath: {
                type: 'string',
                description:
                  'Path to .glb/.gltf OR any Sculta 20-format file (.sculta, .step, .fbx, .obj, .stl, .3mf, .usdz, .svg, .dxf, .blend). Omit when passing scultaCode.',
              },
              scultaCode: {
                type: 'string',
                description: 'Inline Sculta-Pipe script compiled in ~12ms to a watertight PBR .glb.',
              },
              scultaUnit: { type: 'string', enum: ['m', 'cm', 'mm', 'in', 'ft'] },
              scultaScene: { type: 'boolean' },
              scultaExtrude: { type: 'number' },
              preserveMetricScale: { type: 'boolean' },
              id: { type: 'string' },
              target: { type: 'string', enum: ['actor', 'prop'] },
              name: { type: 'string' },
              position: { type: 'array', items: { type: 'number' } },
              rotationY: { type: 'number' },
              rotation: { type: 'array', items: { type: 'number' } },
              scale: { type: 'array', items: { type: 'number' } },
              heightMeters: { type: 'number' },
              materialMode: { type: 'string', enum: ['original', 'clay'] },
              animationClip: { type: 'string' },
              animationSpeed: { type: 'number' },
              animationLoop: { type: 'boolean' },
              clipTrack: CLIP_TRACK_SCHEMA,
              life: LIFE_OBJECT_SCHEMA,
              performance: PERFORMANCE_OBJECT_SCHEMA,
              attachTo: ATTACH_TO_SCHEMA,
              transformTrack: TRANSFORM_TRACK_SCHEMA,
              motionPath: MOTION_PATH_SCHEMA,
              actionTrack: ACTION_TRACK_SCHEMA,
            },
            required: ['target'],
          },
        },
      },
    },
  },
  {
    name: 'zion_animate_objects_and_lights',
    description:
      'One-call animation, bone-parenting & lighting controller: (1) attach any prop/weapon/crown/light to an actor bone (`attachments`, e.g. weapon -> `right_hand`, crown -> `crown`), (2) move/roll/tumble/scale/hide ANY prop or actor over time (`objectAnimations` with 6-DOF `transformTrack`), and (3) place, color, flicker, and fade 3D `lights` & `atmosphere`.',
    inputSchema: {
      type: 'object',
      properties: {
        attachments: {
          type: 'array',
          description:
            'Fix objects to actor/prop sockets in one command (or pass `detach: true` to release).',
          items: {
            type: 'object',
            properties: {
              objectId: {
                type: 'string',
                description: 'Prop, actor, or light ID (or name) to attach.',
              },
              detach: { type: 'boolean' },
              targetType: { type: 'string', enum: ['actor', 'prop'] },
              targetId: { type: 'string' },
              bone: { type: 'string' },
              offsetPosition: { type: 'array', items: { type: 'number' } },
              offsetRotation: { type: 'array', items: { type: 'number' } },
              attachAtSec: { type: 'number' },
              detachAtSec: { type: 'number' },
            },
            required: ['objectId'],
          },
        },
        objectAnimations: {
          type: 'array',
          description:
            'Animate position, continuous 3-axis rotation (rolling slabs, swinging doors, flying darts, tumbling bodies), scale, and visibility on any prop or actor.',
          items: {
            type: 'object',
            properties: {
              objectId: { type: 'string' },
              visible: { type: 'boolean' },
              attachTo: ATTACH_TO_SCHEMA,
              transformTrack: TRANSFORM_TRACK_SCHEMA,
            },
            required: ['objectId'],
          },
        },
        upsertProps: {
          type: 'array',
          description: 'Optionally spawn new props (gada, crown, darts, fire, lava, mirror) in the same call.',
          items: PROP_ITEM_SCHEMA,
        },
        lights: LIGHTS_ARRAY_SCHEMA,
        replaceAllLights: { type: 'boolean' },
        atmosphere: ATMOSPHERE_SCHEMA,
        lighting: {
          type: 'string',
          enum: [
            'golden',
            'daylight',
            'moonlight',
            'pitch_dark',
            'studio',
            'custom',
          ],
        },
      },
    },
  },
  {
    name: 'zion_choreograph_camera',
    description:
      'Choreograph camera motion using 8 collision-avoiding Stunt Splines (`stuntSpline`), 36 Cinema Shots (`shotId`), or custom `keyframes` (with `aimBone` transfers + `apertureFStop` & `focusDistanceM` / `focusTargetActorId` optical bokeh focus pulls), plus `speedRampPreset`/`speedRamps` and `impulses`.',
    inputSchema: {
      type: 'object',
      properties: {
        shotId: { type: 'string' },
        stuntSpline: STUNT_SPLINE_OBJECT_SCHEMA,
        targetActorId: { type: 'string' },
        rigMode: {
          type: 'string',
          enum: ['gimbal', 'fluid', 'tripod', 'handheld', 'crane', 'fpv'],
        },
        damping: { type: 'number' },
        handheldIntensity: { type: 'number' },
        keyframes: KEYFRAMES_ARRAY_SCHEMA,
        speedRampPreset: { type: 'string', enum: SPEED_RAMP_PRESET_ENUM },
        speedRamps: SPEED_RAMPS_SCHEMA,
        impulses: IMPULSES_SCHEMA,
      },
    },
  },
  {
    name: 'zion_verify_shot_telemetry',
    description:
      'Instant (<50ms) closed-loop 3D Raycast QC: checks Character-Blocking-Character (`occludedByActors`), Cropped Heads & Attached Crowns (`headClippedTop`), Crossing the 180° Line (`lineCrossingStatus` + exact mirror coordinate fix), architecture occlusion %, and camera-prop collisions.',
    inputSchema: {
      type: 'object',
      properties: {
        sampleCount: { type: 'number' },
        previousShotAxisSign: { type: 'number' },
        guidance: { type: 'string', enum: ['camera', 'blocking', 'full'] },
      },
    },
  },
  {
    name: 'zion_snapshot_frame',
    description:
      'Render a 720p JPEG frame at `timeSec` in any of the 5 passes (`clay`, `depth`, `skeleton`, `lineart`, `normal`) AND return the actual JPEG image directly inline so you can visually inspect the frame immediately!',
    inputSchema: {
      type: 'object',
      properties: {
        timeSec: { type: 'number' },
        pass: { type: 'string', enum: RENDER_PASS_ENUM },
        shotName: { type: 'string' },
        outputDir: { type: 'string' },
        returnImageInline: {
          type: 'boolean',
          description: 'Return rendered JPEG image directly to Claude vision (default true).',
        },
      },
    },
  },
  {
    name: 'zion_render_contact_sheet',
    description:
      'Visually inspect an entire shot OR a whole multi-shot scene in ONE call! Renders a timestamped grid Contact Sheet JPEG (either `frameCount` frames across the active shot, OR `framesPerShot` frames across every shot in `shots: [...]` with actor continuity!) and returns the contact sheet image directly inline to your vision.',
    inputSchema: {
      type: 'object',
      properties: {
        shotName: {
          type: 'string',
          description: 'Title printed on the contact sheet header.',
        },
        pass: { type: 'string', enum: RENDER_PASS_ENUM },
        frameCount: {
          type: 'number',
          description: 'Frames to sample when inspecting the single active shot (default 6).',
        },
        framesPerShot: {
          type: 'number',
          description: 'Frames per shot (e.g. 2 or 3 = Start/Mid/End) when passing `shots` for a whole scene (default 3).',
        },
        columns: { type: 'number' },
        outputDir: { type: 'string' },
        carryActorEndPositions: { type: 'boolean' },
        shots: {
          type: 'array',
          description:
            'Optional whole-scene shot list to preview in a single master contact sheet before rendering MP4s!',
          items: SEQUENCE_SHOT_ITEM_SCHEMA,
        },
      },
    },
  },
  {
    name: 'zion_manage_projects',
    description:
      'Manage Zion Studio Projects & Editable 3D Shots (`list_projects`, `create_project`, `update_project`, `delete_project`, `get_project_tree`, `create_subfolder`, `rename_folder`, `open_project_in_ui`, `take_action`, `list_shots`, `load_shot`, `tidy_folder`, `list_shelf_assets`, `save_shelf_asset`). Use `list_shots` and `load_shot` to inspect or reopen shots edited by the human director in the 3D Stage!',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [
            'list_projects',
            'create_project',
            'update_project',
            'delete_project',
            'get_project_tree',
            'create_subfolder',
            'rename_folder',
            'open_project_in_ui',
            'take_action',
            'list_shots',
            'load_shot',
            'tidy_folder',
            'list_shelf_assets',
            'save_shelf_asset',
          ],
        },
        projectId: { type: 'string' },
        shotName: {
          type: 'string',
          description: 'Shot folder/name for `load_shot` (e.g. "SH02_OTS_Dialogue").',
        },
        name: { type: 'string' },
        description: { type: 'string' },
        aspectRatio: { type: 'string', enum: ['9:16', '16:9', '2.39:1'] },
        template: { type: 'string', enum: ['microdrama', 'film', 'blank'] },
        parentRelPath: { type: 'string' },
        folderName: { type: 'string' },
        folderRelPath: { type: 'string' },
        addNotGoodSubfolder: { type: 'boolean' },
        openInUi: { type: 'boolean' },
        mp4RelPath: { type: 'string' },
        takeDecision: {
          type: 'string',
          enum: ['approve', 'unapprove_to_not_good', 'move', 'rename'],
        },
        targetFolderRelPath: { type: 'string' },
        newShotName: { type: 'string' },
        assetCategory: { type: 'string', enum: ['location', 'cast'] },
        sourceAbsPath: { type: 'string' },
      },
      required: ['action'],
    },
  },
  {
    name: 'zion_export_video',
    description:
      'Export H.264 MP4 control videos + first/last PNGs + camera JSON. Set `controlPack: "happywan_clip_bundle"` (or `bundlePerClip: true`) to export ONE self-contained folder for the HappyWan clip containing control videos, `prompt.txt`, `first_frame.png`, `last_frame.png`, and `references/` images together!',
    inputSchema: {
      type: 'object',
      properties: {
        shotName: { type: 'string' },
        pass: {
          type: 'string',
          enum: ['clay', 'depth', 'normal', 'lineart', 'skeleton', 'both'],
        },
        controlPack: {
          type: 'string',
          enum: [
            'camera_space',
            'happywan_clip_bundle',
            'happywan_vace',
            'seedance_omni',
            'full_pack',
          ],
        },
        guidance: {
          type: 'string',
          enum: ['camera', 'blocking', 'full'],
        },
        actorProxy: {
          type: 'string',
          enum: ['none', 'capsule'],
          description: 'Actor representation in camera_space depth pass (default "capsule").',
        },
        firstFrameStillPath: {
          type: 'string',
          description: 'Optional user keyframe still copied into camera_space bundle as first_frame.png.',
        },
        lastFrameStillPath: {
          type: 'string',
          description: 'Optional user keyframe still copied into camera_space bundle as last_frame.png.',
        },
        bundlePerClip: {
          type: 'boolean',
          description:
            'Package video, prompt.txt, first/last PNGs, and reference images together into `<outputDir>/<shotName>/` (automatic when controlPack="happywan_clip_bundle").',
        },
        generationPrompt: {
          type: 'string',
          description: 'Visual generation prompt written into `prompt.txt` & `happywan_clip.json`.',
        },
        negativePrompt: { type: 'string' },
        referenceImages: {
          type: 'array',
          items: { type: 'string' },
          description: 'Local image paths copied into `<shotName>/references/` alongside vault assets.',
        },
        passes: {
          type: 'array',
          items: { type: 'string', enum: RENDER_PASS_ENUM },
        },
        exportFirstLastFrames: { type: 'boolean' },
        exportCameraJson: { type: 'boolean' },
        fps: { type: 'number', enum: [24, 30] },
        resolution: { type: 'string', enum: ['720p', '1080p'] },
        outputDir: { type: 'string' },
      },
    },
  },
  {
    name: 'zion_choreograph_sequence',
    description:
      'Saved Shot-List Scene Sequencer & Master Animatic Builder: blocks, raycast-audits (actor blocking, head/crown cropping, 180° line), and exports an ordered `shots: [...]` list. Saves `<sequenceName>.shotlist.json` and when `onlyChanged: true` (default!), skips unchanged shots in 0ms and re-renders ONLY the shots you edited! Supports `controlPack: "happywan_clip_bundle"` (one folder per HappyWan clip with video + prompt + reference images) and returns a visual Contact Sheet inline!',
    inputSchema: {
      type: 'object',
      properties: {
        sequenceName: { type: 'string' },
        onlyChanged: {
          type: 'boolean',
          description:
            'Incremental re-render using `<sequenceName>.shotlist.json`: re-renders ONLY shots whose blocking/camera/lighting changed and reuses cached MP4s for unchanged shots (default true)!',
        },
        forceRerenderAll: {
          type: 'boolean',
          description: 'Set true to bypass shotlist cache and re-render every shot.',
        },
        carryActorEndPositions: { type: 'boolean' },
        crowdVariance: CROWD_VARIANCE_SCHEMA,
        controlPack: {
          type: 'string',
          enum: [
            'camera_space',
            'happywan_clip_bundle',
            'happywan_vace',
            'seedance_omni',
            'full_pack',
            'clay_and_depth',
            'clay_only',
          ],
        },
        guidance: {
          type: 'string',
          enum: ['camera', 'blocking', 'full'],
          description:
            'Optional fallback guidance level for shots without an explicit `guidance` field.',
        },
        actorProxy: {
          type: 'string',
          enum: ['none', 'capsule'],
        },
        bundlePerClip: { type: 'boolean' },
        referenceImages: {
          type: 'array',
          items: { type: 'string' },
          description: 'Scene-wide reference images copied into every clip’s `references/` folder.',
        },
        passes: {
          type: 'array',
          items: { type: 'string', enum: RENDER_PASS_ENUM },
        },
        fps: { type: 'number', enum: [24, 30] },
        resolution: { type: 'string', enum: ['720p', '1080p'] },
        outputDir: { type: 'string' },
        buildAnimatic: { type: 'boolean' },
        animaticCodec: {
          type: 'string',
          enum: ['h264', 'prores422'],
          description:
            'Codec for the sequence animatic: `h264` (.mp4, default) or `prores422` (.mov for NLE editing).',
        },
        returnContactSheet: {
          type: 'boolean',
          description: 'Return an inline visual Contact Sheet image of the sequence (default true).',
        },
        shots: {
          type: 'array',
          items: SEQUENCE_SHOT_ITEM_SCHEMA,
        },
      },
      required: ['sequenceName', 'shots'],
    },
  },
];

function resolveSeedanceBundleSpec(guidance) {
  if (guidance === 'full') {
    return {
      guidance: 'full',
      packMode: 'happywan_clip_bundle',
      passes: ['clay', 'depth'],
      actorProxy: 'full',
      passActorProxy: undefined,
      exportFirstLastFrames: true,
    };
  }
  const proxy = guidance === 'camera' ? 'none' : 'capsule';
  return {
    guidance: guidance === 'camera' ? 'camera' : 'blocking',
    packMode: 'camera_space',
    passes: ['depth'],
    actorProxy: proxy,
    passActorProxy: { depth: proxy },
    exportFirstLastFrames: false,
  };
}

function resolveGuidanceBundleSpec(guidance, explicitPasses, controlPack) {
  if (controlPack === 'seedance_omni') {
    return resolveSeedanceBundleSpec(guidance);
  }
  if (guidance === 'camera') {
    return {
      guidance: 'camera',
      packMode: 'camera_space',
      passes: ['depth'],
      actorProxy: 'none',
      passActorProxy: { depth: 'none' },
      exportFirstLastFrames: false,
    };
  }
  if (guidance === 'blocking') {
    return {
      guidance: 'blocking',
      packMode: 'camera_space',
      passes: ['depth', 'lineart'],
      actorProxy: 'capsule',
      passActorProxy: { depth: 'capsule', lineart: 'none' },
      exportFirstLastFrames: false,
    };
  }
  return {
    guidance: 'full',
    packMode: 'happywan_clip_bundle',
    passes:
      Array.isArray(explicitPasses) && explicitPasses.length > 0
        ? explicitPasses
        : ['clay', 'depth', 'skeleton', 'lineart'],
    actorProxy: 'full',
    passActorProxy: undefined,
    exportFirstLastFrames: true,
  };
}

function resolveControlPackPasses(controlPack, explicitPasses) {
  if (Array.isArray(explicitPasses) && explicitPasses.length > 0) {
    return explicitPasses;
  }
  switch (controlPack) {
    case 'camera_space':
      return ['depth'];
    case 'happywan_clip_bundle':
    case 'happywan_vace':
      return ['clay', 'depth', 'skeleton', 'lineart'];
    case 'seedance_omni':
      return ['clay', 'depth'];
    case 'full_pack':
      return ['clay', 'depth', 'skeleton', 'lineart', 'normal'];
    case 'clay_and_depth':
      return ['clay', 'depth'];
    case 'clay_only':
      return ['clay'];
    default:
      return null;
  }
}

function buildChoreographyOpFromArgs(args) {
  const dynamicsFields = {
    ...(args.speedRampPreset ? { speedRampPreset: args.speedRampPreset } : {}),
    ...(Array.isArray(args.speedRamps) ? { speedRamps: args.speedRamps } : {}),
    ...(Array.isArray(args.impulses) ? { impulses: args.impulses } : {}),
  };

  if (args.stuntSpline && typeof args.stuntSpline === 'object') {
    const sp = args.stuntSpline;
    return {
      type: 'apply_stunt_spline',
      ...sp,
      preset: sp.preset || sp.presetId || 'helix_spiral_rise',
      ...(sp.secondaryActorId && !sp.secondActorId
        ? { secondActorId: sp.secondaryActorId }
        : {}),
      ...(args.targetActorId && !sp.targetActorId
        ? { targetActorId: args.targetActorId }
        : {}),
      ...(args.rigMode ? { rigMode: args.rigMode } : {}),
      ...dynamicsFields,
      autoPlay: true,
    };
  }

  if (args.shotId) {
    return {
      type: 'apply_shot',
      shotId: args.shotId,
      targetActorId: args.targetActorId,
      rigMode: args.rigMode,
      ...dynamicsFields,
      autoPlay: true,
    };
  }

  if (Array.isArray(args.keyframes)) {
    return {
      type: 'set_keyframes',
      keyframes: args.keyframes,
      rigMode: args.rigMode,
      rig: {
        ...(args.rigMode ? { mode: args.rigMode } : {}),
        ...(args.damping !== undefined ? { damping: args.damping } : {}),
        ...(args.handheldIntensity !== undefined
          ? { handheldIntensity: args.handheldIntensity }
          : {}),
      },
      ...dynamicsFields,
      autoPlay: true,
    };
  }

  if (Object.keys(dynamicsFields).length > 0) {
    return {
      type: 'set_dynamics',
      ...dynamicsFields,
    };
  }

  return null;
}

function advanceCarriedActors(liveActors) {
  return liveActors.map((a) => {
    let nextPos = a.position;
    let nextYaw = a.rotationY ?? 0;

    if (
      a.motionPath &&
      Array.isArray(a.motionPath.waypoints) &&
      a.motionPath.waypoints.length > 0
    ) {
      const wps = a.motionPath.waypoints;
      const lastWp = wps[wps.length - 1];
      const prevPt =
        wps.length >= 2 ? wps[wps.length - 2].position : a.position;
      const dx = lastWp.position[0] - prevPt[0];
      const dz = lastWp.position[2] - prevPt[2];
      if (
        a.motionPath.autoFaceDirection !== false &&
        Math.hypot(dx, dz) > 0.05
      ) {
        nextYaw = Math.round(((Math.atan2(dx, dz) * 180) / Math.PI) * 10) / 10;
      }
      nextPos = [...lastWp.position];
    }

    if (Array.isArray(a.transformTrack) && a.transformTrack.length > 0) {
      const sortedTf = [...a.transformTrack].sort(
        (x, y) => x.timeSec - y.timeSec
      );
      for (const kf of sortedTf) {
        if (Array.isArray(kf.position) && kf.position.length >= 3) {
          nextPos = [...kf.position];
        }
        if (Array.isArray(kf.rotation) && kf.rotation.length >= 3) {
          nextYaw = kf.rotation[1];
        }
      }
    }

    let nextPose = a.pose || 'standing';
    let nextFace = a.face;
    if (Array.isArray(a.actionTrack) && a.actionTrack.length > 0) {
      const sorted = [...a.actionTrack].sort((x, y) => x.timeSec - y.timeSec);
      for (const beat of sorted) {
        if (beat.pose) nextPose = beat.pose;
        if (beat.facingYawDeg !== undefined) nextYaw = beat.facingYawDeg;
        if (beat.face) nextFace = { ...(nextFace || {}), ...beat.face };
      }
    }

    return {
      ...a,
      position: nextPos,
      rotationY: nextYaw,
      pose: nextPose,
      ...(nextFace ? { face: nextFace } : {}),
    };
  });
}

function mergeShotActorUpdates(liveActors, actorUpdates, shotIndex) {
  const mergedActors = liveActors.map((existing) => ({
    ...existing,
    motionPath: undefined,
    actionTrack: undefined,
    transformTrack: undefined,
  }));

  if (!Array.isArray(actorUpdates) || actorUpdates.length === 0) {
    return mergedActors;
  }

  for (const upd of actorUpdates) {
    const matchIdx = mergedActors.findIndex(
      (a) =>
        (upd.id && a.id === upd.id) ||
        (upd.name &&
          String(a.name).toLowerCase() === String(upd.name).toLowerCase())
    );
    if (matchIdx !== -1) {
      mergedActors[matchIdx] = {
        ...mergedActors[matchIdx],
        ...upd,
        id: mergedActors[matchIdx].id,
        name: upd.name || mergedActors[matchIdx].name,
        position: upd.position || mergedActors[matchIdx].position,
        rotationY:
          upd.rotationY !== undefined
            ? upd.rotationY
            : mergedActors[matchIdx].rotationY,
        pose: upd.pose || mergedActors[matchIdx].pose,
        prop: upd.prop || mergedActors[matchIdx].prop,
      };
    } else {
      mergedActors.push({
        id: upd.id || `actor-seq-${shotIndex}-${mergedActors.length}`,
        name: upd.name || `Actor ${mergedActors.length + 1}`,
        archetype: upd.archetype || 'hero',
        pose: upd.pose || 'standing',
        prop: upd.prop || 'none',
        position: upd.position || [0, 0, 0],
        rotationY: upd.rotationY || 0,
        ...upd,
      });
    }
  }
  return mergedActors;
}

async function executeTool(name, args = {}) {
  switch (name) {
    case 'zion_get_catalog_and_state': {
      const state = await zionApi('/api/agent/state');
      if (args.includeCatalog === false) {
        return state;
      }
      const catalog = await zionApi('/api/agent/catalog');
      return { state, catalog };
    }

    case 'zion_build_environment': {
      const ops = [];
      if (args.directorNote) {
        ops.push({ type: 'say', text: args.directorNote });
      }
      if (args.presetId) {
        ops.push({ type: 'load_preset', presetId: args.presetId });
      }
      if (args.locationImagePath) {
        ops.push({
          type: 'load_location_image',
          filePath: args.locationImagePath,
          lookMode: args.lookMode || 'photo',
          depthStrength: args.depthStrength,
          aspectRatio: args.aspectRatio,
          lighting: args.lighting,
        });
      }
      if (
        Array.isArray(args.props) ||
        Array.isArray(args.lights) ||
        args.atmosphere !== undefined ||
        (!args.locationImagePath &&
          (args.aspectRatio || args.lighting || args.stageName))
      ) {
        ops.push({
          type: 'set_stage',
          ...(args.stageName
            ? { name: args.stageName }
            : !args.presetId && !args.locationImagePath
            ? { name: 'ai_custom_stage' }
            : {}),
          aspectRatio: args.aspectRatio,
          lighting: args.lighting,
          atmosphere: args.atmosphere,
          ...(args.crowdVariance !== undefined
            ? { crowdVariance: args.crowdVariance }
            : {}),
          lights: args.lights,
          replaceStage: !args.locationImagePath && !args.presetId,
          ...(Array.isArray(args.props) ? { props: args.props } : {}),
        });
      }
      return await zionApi('/api/agent/op', 'POST', { ops });
    }

    case 'zion_place_characters': {
      const ops = [];
      let cleared = false;

      if (args.clearExistingActors) {
        ops.push({
          type: 'upsert_actors',
          actors: [],
          replaceAll: true,
          ...(args.crowdVariance !== undefined
            ? { crowdVariance: args.crowdVariance }
            : {}),
        });
        cleared = true;
      }

      if (Array.isArray(args.clayActors) && args.clayActors.length > 0) {
        ops.push({
          type: 'upsert_actors',
          actors: args.clayActors,
          replaceAll: false,
          ...(args.crowdVariance !== undefined
            ? { crowdVariance: args.crowdVariance }
            : {}),
        });
      } else if (!cleared && args.crowdVariance !== undefined) {
        ops.push({
          type: 'upsert_actors',
          actors: [],
          replaceAll: false,
          crowdVariance: args.crowdVariance,
        });
      }

      if (Array.isArray(args.characterImages)) {
        for (let i = 0; i < args.characterImages.length; i++) {
          const ci = args.characterImages[i];
          ops.push({
            type: 'add_character_image',
            filePath: ci.filePath,
            id: ci.id,
            name: ci.name,
            position: ci.position,
            heightMeters: ci.heightMeters,
            renderMode: ci.renderMode || 'cutout',
            billboardToCamera: ci.billboardToCamera ?? true,
            lookAtActorId: ci.lookAtActorId,
            motionPath: ci.motionPath,
            actionTrack: ci.actionTrack,
            clearExistingActors: !cleared && args.clearExistingActors && i === 0,
          });
        }
      }

      if (Array.isArray(args.glbModels)) {
        for (const g of args.glbModels) {
          ops.push({
            type: 'load_glb',
            ...g,
            filePath: g.filePath,
            target: g.target || 'actor',
          });
        }
      }

      return await zionApi('/api/agent/op', 'POST', { ops });
    }

    case 'zion_animate_objects_and_lights': {
      const ops = [];
      if (Array.isArray(args.upsertProps) && args.upsertProps.length > 0) {
        ops.push({
          type: 'upsert_props',
          props: args.upsertProps,
          replaceAll: false,
        });
      }
      if (args.atmosphere !== undefined || args.lighting) {
        ops.push({
          type: 'set_atmosphere',
          lighting: args.lighting,
          atmosphere: args.atmosphere,
        });
      }
      if (Array.isArray(args.lights)) {
        ops.push({
          type: 'upsert_lights',
          lights: args.lights,
          replaceAll: Boolean(args.replaceAllLights),
        });
      }
      if (Array.isArray(args.attachments)) {
        for (const att of args.attachments) {
          ops.push({
            type: 'attach_to_bone',
            ...att,
          });
        }
      }
      if (Array.isArray(args.objectAnimations) && args.objectAnimations.length > 0) {
        ops.push({
          type: 'animate_objects',
          animations: args.objectAnimations,
        });
      }
      return await zionApi('/api/agent/op', 'POST', { ops });
    }

    case 'zion_choreograph_camera': {
      const op = buildChoreographyOpFromArgs(args);
      if (!op) {
        throw new Error(
          'Provide `stuntSpline`, `shotId`, `keyframes`, or `speedRampPreset`/`speedRamps`/`impulses`.'
        );
      }
      return await zionApi('/api/agent/op', 'POST', { ops: [op] });
    }

    case 'zion_verify_shot_telemetry': {
      return await zionApi('/api/agent/verify-shot', 'POST', {
        sampleCount: args.sampleCount ?? 9,
        previousShotAxisSign:
          typeof args.previousShotAxisSign === 'number'
            ? args.previousShotAxisSign
            : null,
        guidance: args.guidance,
      });
    }

    case 'zion_snapshot_frame': {
      const snap = await zionApi('/api/agent/snapshot', 'POST', {
        timeSec: args.timeSec ?? 0,
        pass: args.pass || 'clay',
        shotName: args.shotName || 'zion_check',
        outputDir: args.outputDir,
      });
      const { jpegBase64, ...meta } = snap;
      if (
        args.returnImageInline !== false &&
        args.returnInlineImage !== false &&
        jpegBase64
      ) {
        return {
          ...meta,
          __mcpImageBase64: jpegBase64,
          __mcpImageMimeType: 'image/jpeg',
        };
      }
      return meta;
    }

    case 'zion_render_contact_sheet': {
      const pass = args.pass || 'clay';
      if (Array.isArray(args.shots) && args.shots.length > 0) {
        // Whole-scene multi-shot contact sheet in ONE call!
        const framesPerShot = Math.max(1, Math.min(6, Number(args.framesPerShot ?? 3)));
        const carryEnd = args.carryActorEndPositions !== false;
        const initSt = await zionApi('/api/agent/state');
        let liveActors = Array.isArray(initSt?.state?.actors)
          ? initSt.state.actors
          : [];
        const customCells = [];

        for (let i = 0; i < args.shots.length; i++) {
          const sh = args.shots[i];
          const shotLabel = String(
            sh.shotName || `SH${String(i + 1).padStart(2, '0')}`
          );
          liveActors = mergeShotActorUpdates(liveActors, sh.actorUpdates, i);

          const ops = [
            { type: 'upsert_actors', actors: liveActors, replaceAll: true },
          ];
          if (Array.isArray(sh.lightUpdates) && sh.lightUpdates.length > 0) {
            ops.push({
              type: 'upsert_lights',
              lights: sh.lightUpdates,
              replaceAll: false,
            });
          }
          if (Array.isArray(sh.objectAnimations) && sh.objectAnimations.length > 0) {
            ops.push({
              type: 'animate_objects',
              animations: sh.objectAnimations,
            });
          }
          const camOp = buildChoreographyOpFromArgs({
            ...sh,
            ...(!sh.stuntSpline && !sh.shotId && !Array.isArray(sh.keyframes)
              ? { shotId: 'push_in' }
              : {}),
            autoPlay: false,
          });
          if (camOp) ops.push({ ...camOp, autoPlay: false });

          const opRes = await zionApi('/api/agent/op', 'POST', { ops });
          const dur = Math.max(1.0, Number(opRes?.state?.totalDurationSec) || 2.4);
          const verifyRes = await zionApi('/api/agent/verify-shot', 'POST', {
            sampleCount: 5,
          });
          const resolvedGuidance =
            sh.guidance === 'camera' || sh.guidance === 'blocking' || sh.guidance === 'full'
              ? sh.guidance
              : verifyRes?.report?.recommendedGuidance || 'blocking';

          for (let f = 0; f < framesPerShot; f++) {
            const tSec =
              framesPerShot === 1 ? dur * 0.5 : (f / (framesPerShot - 1)) * dur;
            const cell = await zionApi('/api/agent/capture-inline-frame', 'POST', {
              timeSec: tSec,
              pass,
            });
            if (cell?.jpegBase64) {
              customCells.push({
                label: `${shotLabel} · ${cell.label}`,
                subLabel: `${cell.subLabel} · GUIDANCE: ${resolvedGuidance.toUpperCase()}`,
                jpegBase64: cell.jpegBase64,
              });
            }
          }

          if (carryEnd) {
            liveActors = advanceCarriedActors(liveActors);
          }
        }

        const sheet = await zionApi('/api/agent/render-contact-sheet', 'POST', {
          shotName: args.shotName || 'SCENE_CONTACT_SHEET',
          pass,
          columns: args.columns || framesPerShot,
          outputDir: args.outputDir,
          customCells,
        });
        const { jpegBase64, ...meta } = sheet;
        return {
          ...meta,
          shotCount: args.shots.length,
          framesPerShot,
          __mcpImageBase64: jpegBase64,
          __mcpImageMimeType: 'image/jpeg',
        };
      }

      // Single active shot contact sheet (include guidance badge in header)
      const singleVerify = await zionApi('/api/agent/verify-shot', 'POST', {
        sampleCount: 5,
      }).catch(() => null);
      const activeGuidance =
        args.guidance === 'camera' || args.guidance === 'blocking' || args.guidance === 'full'
          ? args.guidance
          : singleVerify?.report?.recommendedGuidance || 'blocking';
      const sheet = await zionApi('/api/agent/render-contact-sheet', 'POST', {
        shotName: `${args.shotName || 'SHOT_CONTACT_SHEET'} [GUIDANCE: ${activeGuidance.toUpperCase()}]`,
        pass,
        frameCount: args.frameCount ?? args.sampleCount ?? 6,
        columns: args.columns,
        outputDir: args.outputDir,
      });
      const { jpegBase64, ...meta } = sheet;
      return {
        ...meta,
        guidance: activeGuidance,
        contactSheetPath: meta.imagePath ?? meta.contactSheetPath ?? null,
        __mcpImageBase64: jpegBase64,
        __mcpImageMimeType: 'image/jpeg',
      };
    }

    case 'zion_manage_projects': {
      const act = args.action;
      if (act === 'list_projects') {
        return await zionApi('/api/projects/list');
      }
      if (act === 'create_project') {
        const created = await zionApi('/api/projects/create', 'POST', {
          name: args.name,
          description: args.description || '',
          aspectRatio: args.aspectRatio || '9:16',
          template: args.template || 'microdrama',
        });
        if (args.openInUi !== false && created?.project?.id) {
          const st = await zionApi('/api/agent/state');
          if ((st.connectedBrowsers || 0) + (st.headlessWorkers || 0) > 0) {
            await zionApi('/api/agent/op', 'POST', {
              type: 'set_active_project',
              projectId: created.project.id,
              folderRelPath: created.project.defaultFolderRelPath,
            });
          }
        }
        return created;
      }
      if (act === 'get_project_tree') {
        return await zionApi(
          `/api/projects/tree?projectId=${encodeURIComponent(args.projectId || '')}`
        );
      }
      if (act === 'create_subfolder') {
        const res = await zionApi('/api/projects/mkdir', 'POST', {
          projectId: args.projectId,
          parentRelPath: args.parentRelPath || '',
          folderName: args.folderName,
          addNotGoodSubfolder: args.addNotGoodSubfolder !== false,
        });
        if (args.openInUi !== false && args.projectId && res?.createdRelPath) {
          const st = await zionApi('/api/agent/state');
          if ((st.connectedBrowsers || 0) + (st.headlessWorkers || 0) > 0) {
            await zionApi('/api/agent/op', 'POST', {
              type: 'set_active_project',
              projectId: args.projectId,
              folderRelPath: res.createdRelPath,
            });
          }
        }
        return res;
      }
      if (act === 'rename_folder') {
        return await zionApi('/api/projects/rename-folder', 'POST', {
          projectId: args.projectId,
          folderRelPath: args.folderRelPath,
          newName: args.folderName,
        });
      }
      if (act === 'update_project') {
        return await zionApi('/api/projects/update', 'POST', {
          projectId: args.projectId,
          name: args.name,
          description: args.description,
          aspectRatio: args.aspectRatio,
          template: args.template,
        });
      }
      if (act === 'delete_project') {
        return await zionApi('/api/projects/delete', 'POST', {
          projectId: args.projectId,
        });
      }
      if (act === 'open_project_in_ui') {
        return await zionApi('/api/agent/op', 'POST', {
          type: 'set_active_project',
          projectId: args.projectId,
          folderRelPath: args.folderRelPath,
        });
      }
      if (act === 'take_action') {
        return await zionApi('/api/projects/take-action', 'POST', {
          projectId: args.projectId,
          mp4RelPath: args.mp4RelPath,
          action: args.takeDecision,
          targetFolderRelPath: args.targetFolderRelPath,
          newShotName: args.newShotName,
        });
      }
      if (act === 'list_shelf_assets') {
        return await zionApi(
          `/api/projects/assets?projectId=${encodeURIComponent(args.projectId || '')}`
        );
      }
      if (act === 'save_shelf_asset') {
        return await zionApi('/api/projects/assets-upload', 'POST', {
          projectId: args.projectId,
          category: args.assetCategory === 'cast' ? 'cast' : 'location',
          sourceAbsPath: args.sourceAbsPath,
          overwrite: true,
          meta: args.name ? { name: args.name } : {},
        });
      }
      if (act === 'list_shots') {
        const st = await zionApi('/api/agent/state');
        const pid = args.projectId || st?.state?.activeProject?.id || '';
        const q = new URLSearchParams({ projectId: pid });
        if (args.folderRelPath !== undefined) {
          q.set('folderRelPath', String(args.folderRelPath));
        } else if (st?.state?.activeProject?.activeFolderRelPath !== undefined) {
          q.set(
            'folderRelPath',
            String(st.state.activeProject.activeFolderRelPath)
          );
        }
        return await zionApi(`/api/projects/list-shots?${q.toString()}`);
      }
      if (act === 'load_shot') {
        const st = await zionApi('/api/agent/state');
        const pid = args.projectId || st?.state?.activeProject?.id || '';
        const folderRel =
          args.folderRelPath !== undefined
            ? String(args.folderRelPath)
            : String(st?.state?.activeProject?.activeFolderRelPath || '');
        const wantedShot = String(args.shotName || args.name || '').trim();
        if (!pid || !wantedShot) {
          throw new Error('`load_shot` requires `projectId` (or an active project) and `shotName`.');
        }
        const q = new URLSearchParams({ projectId: pid });
        const listed = await zionApi(`/api/projects/list-shots?${q.toString()}`);
        const match =
          (listed.shots || []).find(
            (s) =>
              (s.folderRelPath === folderRel || !folderRel) &&
              (s.shotName === wantedShot || s.displayName === wantedShot)
          ) ||
          (listed.shots || []).find(
            (s) => s.shotName === wantedShot || s.displayName === wantedShot
          );
        if (!match || !match.sceneRelPath) {
          throw new Error(
            `Editable 3D scene not found for shot "${wantedShot}" in project "${pid}".`
          );
        }
        const extractFlag = /zion_clip\.json$|happywan_clip\.json$/i.test(
          match.sceneRelPath
        )
          ? '&extractScene=1'
          : '';
        const sceneObj = await zionApi(
          `/api/projects/media?projectId=${encodeURIComponent(
            pid
          )}&relPath=${encodeURIComponent(match.sceneRelPath)}${extractFlag}`
        );
        const opRes = await zionApi('/api/agent/op', 'POST', {
          ops: [
            ...(args.openInUi !== false
              ? [
                  {
                    type: 'set_active_project',
                    projectId: pid,
                    folderRelPath: match.folderRelPath,
                  },
                ]
              : []),
            {
              type: 'load_saved_shot_scene',
              scene: sceneObj,
            },
          ],
        });
        return {
          ok: true,
          loadedShot: match.shotName || match.displayName,
          folderRelPath: match.folderRelPath,
          revision: sceneObj?.revision || match.revision || 1,
          lastEditedBy: sceneObj?.lastEditedBy || match.lastEditedBy || 'agent',
          state: opRes?.state ?? null,
        };
      }
      if (act === 'tidy_folder') {
        const st = await zionApi('/api/agent/state');
        const pid = args.projectId || st?.state?.activeProject?.id || '';
        const folderRel =
          args.folderRelPath !== undefined
            ? String(args.folderRelPath)
            : String(st?.state?.activeProject?.activeFolderRelPath || '');
        return await zionApi('/api/projects/tidy-bin', 'POST', {
          projectId: pid,
          folderRelPath: folderRel,
        });
      }
      throw new Error(`Unsupported zion_manage_projects action: ${act}`);
    }

    case 'zion_export_video': {
      const shotName = args.shotName || 'zion_shot';
      const fps = args.fps === 30 ? 30 : 24;
      const resolution = args.resolution === '1080p' ? '1080p' : '720p';
      const hasExplicitGuidance =
        args.guidance === 'camera' ||
        args.guidance === 'blocking' ||
        args.guidance === 'full';
      const isCameraSpace = args.controlPack === 'camera_space';
      const isSeedanceOmni = args.controlPack === 'seedance_omni';
      const shouldBundle =
        hasExplicitGuidance ||
        args.bundlePerClip === true ||
        args.controlPack === 'happywan_clip_bundle' ||
        isCameraSpace ||
        isSeedanceOmni;

      if (
        hasExplicitGuidance ||
        isSeedanceOmni ||
        (args.bundlePerClip === true && !args.controlPack)
      ) {
        let targetGuidance = args.guidance;
        if (!hasExplicitGuidance) {
          const vRes = await zionApi('/api/agent/verify-shot', 'POST', {
            sampleCount: 5,
          });
          targetGuidance = vRes?.report?.recommendedGuidance || 'blocking';
        }
        const gSpec = resolveGuidanceBundleSpec(
          targetGuidance,
          args.passes,
          args.controlPack
        );
        const packOut = await zionApi('/api/agent/render-control-pack', 'POST', {
          shotName,
          passes: gSpec.passes,
          fps,
          resolution,
          outputDir: args.outputDir,
          exportFirstLastFrames: gSpec.exportFirstLastFrames,
          exportCameraJson: args.exportCameraJson !== false,
          actorProxy: gSpec.actorProxy,
          passActorProxy: gSpec.passActorProxy,
          skipSidecar: true,
          generationPrompt: args.generationPrompt,
        });
        return await zionApi('/api/agent/package-happywan-clip', 'POST', {
          shotName,
          outputDir: args.outputDir,
          packMode: gSpec.packMode,
          controlPack: args.controlPack,
          guidance: gSpec.guidance,
          actorProxy: gSpec.actorProxy,
          firstFrameStillPath: args.firstFrameStillPath,
          lastFrameStillPath: args.lastFrameStillPath,
          videos: packOut.videos,
          firstFramePngPath: packOut.firstFramePngPath,
          lastFramePngPath: packOut.lastFramePngPath,
          cameraJsonPath: packOut.cameraJsonPath,
          shotText: packOut.shotText,
          performanceText: packOut.performanceText,
          promptText: packOut.promptText,
          generationPrompt: args.generationPrompt,
          negativePrompt: args.negativePrompt,
          referenceImages: args.referenceImages || args.extraReferencePaths,
        });
      }

      const actorProxy = isCameraSpace
        ? args.actorProxy === 'none'
          ? 'none'
          : 'capsule'
        : args.actorProxy === 'none' || args.actorProxy === 'capsule'
          ? args.actorProxy
          : 'full';
      const packPasses = resolveControlPackPasses(
        shouldBundle && !args.controlPack ? 'happywan_clip_bundle' : args.controlPack,
        args.passes
      );

      if (
        shouldBundle ||
        packPasses ||
        args.exportFirstLastFrames === true ||
        args.exportCameraJson === true
      ) {
        const packOut = await zionApi('/api/agent/render-control-pack', 'POST', {
          shotName,
          passes: packPasses || (isCameraSpace ? ['depth'] : ['clay', 'depth']),
          fps,
          resolution,
          outputDir: args.outputDir,
          exportFirstLastFrames: isCameraSpace
            ? false
            : args.exportFirstLastFrames !== false,
          exportCameraJson: args.exportCameraJson !== false,
          actorProxy,
          skipSidecar: shouldBundle,
          generationPrompt: args.generationPrompt,
        });

        if (shouldBundle) {
          return await zionApi('/api/agent/package-happywan-clip', 'POST', {
            shotName,
            outputDir: args.outputDir,
            packMode: isCameraSpace ? 'camera_space' : 'happywan_clip_bundle',
            controlPack: args.controlPack,
            actorProxy,
            firstFrameStillPath: args.firstFrameStillPath,
            lastFrameStillPath: args.lastFrameStillPath,
            videos: packOut.videos,
            firstFramePngPath: packOut.firstFramePngPath,
            lastFramePngPath: packOut.lastFramePngPath,
            cameraJsonPath: packOut.cameraJsonPath,
            shotText: packOut.shotText,
            performanceText: packOut.performanceText,
            promptText: packOut.promptText,
            generationPrompt: args.generationPrompt,
            negativePrompt: args.negativePrompt,
            referenceImages:
              args.referenceImages || args.extraReferencePaths,
          });
        }
        return packOut;
      }

      const passes =
        args.pass === 'both'
          ? ['clay', 'depth']
          : [RENDER_PASS_ENUM.includes(args.pass) ? args.pass : 'clay'];

      const exports = [];
      for (const p of passes) {
        const out = await zionApi('/api/agent/render-mp4', 'POST', {
          shotName,
          pass: p,
          fps,
          resolution,
          outputDir: args.outputDir,
        });
        exports.push(out);
      }
      return passes.length === 1 ? exports[0] : { ok: true, exports };
    }

    case 'zion_choreograph_sequence': {
      const shots = Array.isArray(args.shots) ? args.shots : [];
      if (shots.length === 0) {
        throw new Error('`zion_choreograph_sequence` requires at least 1 shot in `shots`.');
      }

      const fps = args.fps === 30 ? 30 : 24;
      const resolution = args.resolution === '1080p' ? '1080p' : '720p';
      const carryEnd = args.carryActorEndPositions !== false;
      const useIncrementalCache =
        args.onlyChanged !== false && args.forceRerenderAll !== true;
      const isUnbundledLegacyPack =
        args.bundlePerClip === false ||
        ((args.controlPack === 'clay_only' || args.controlPack === 'clay_and_depth') &&
          args.bundlePerClip !== true);

      const initSt = await zionApi('/api/agent/state');
      const stageSignature = {
        aspectRatio: initSt?.state?.aspectRatio,
        lighting: initSt?.state?.lighting,
        atmosphere: initSt?.state?.atmosphere,
        props: initSt?.state?.props,
        lights: initSt?.state?.lights,
      };
      let liveActors = Array.isArray(initSt?.state?.actors)
        ? initSt.state.actors
        : [];
      let liveCrowdVariance =
        args.crowdVariance !== undefined
          ? args.crowdVariance
          : initSt?.state?.crowdVariance ?? null;

      let prevAxisSign = null;
      const shotResults = [];
      const animaticSegments = [];
      const contactCells = [];
      let renderedCount = 0;
      let cachedSkipCount = 0;
      let shotListManifestPath = null;

      for (let i = 0; i < shots.length; i++) {
        const sh = shots[i];
        const shotName = String(
          sh.shotName || `${args.sequenceName}_SH${String(i + 1).padStart(2, '0')}`
        );

        liveActors = mergeShotActorUpdates(liveActors, sh.actorUpdates, i);
        if (sh.crowdVariance !== undefined) {
          liveCrowdVariance =
            sh.crowdVariance === null
              ? null
              : { ...(liveCrowdVariance || {}), ...sh.crowdVariance };
        }

        // 1. Apply shot state onto live 3D stage first (<100ms) so telemetry & framing guidance are exact!
        const ops = [
          {
            type: 'say',
            text: `Sequencer [${i + 1}/${shots.length}]: Evaluating ${shotName}...`,
          },
          {
            type: 'upsert_actors',
            actors: liveActors,
            crowdVariance: liveCrowdVariance,
            replaceAll: true,
          },
        ];
        if (Array.isArray(sh.lightUpdates) && sh.lightUpdates.length > 0) {
          ops.push({
            type: 'upsert_lights',
            lights: sh.lightUpdates,
            replaceAll: false,
          });
        }
        if (Array.isArray(sh.objectAnimations) && sh.objectAnimations.length > 0) {
          ops.push({
            type: 'animate_objects',
            animations: sh.objectAnimations,
          });
        }
        const camOp = buildChoreographyOpFromArgs({
          ...sh,
          ...(!sh.stuntSpline && !sh.shotId && !Array.isArray(sh.keyframes)
            ? { shotId: 'push_in' }
            : {}),
        });
        if (camOp) ops.push(camOp);

        const opAck = await zionApi('/api/agent/op', 'POST', { ops });
        const shotDur = Math.max(1.0, Number(opAck?.state?.totalDurationSec) || 2.4);

        // 2. Closed-loop 3D Raycast, 180° Continuity, & Mid-Frame Head-to-Chin Guidance Computation
        const verifyRes = await zionApi('/api/agent/verify-shot', 'POST', {
          sampleCount: 7,
          previousShotAxisSign: prevAxisSign,
        });
        const report = verifyRes?.report ?? null;
        if (report && typeof report.axisSignSummary === 'number') {
          prevAxisSign = report.axisSignSummary;
        }

        // Resolve per-shot guidance level (M0.1):
        // - explicit sh.guidance wins
        // - else args.guidance fallback
        // - else args.controlPack fallback ('happywan_clip_bundle' / 'full_pack' / 'happywan_vace' -> 'full'; 'camera_space' + explicit actorProxy)
        // - else auto-computed from mid-frame framing (>20% head-to-chin -> 'camera', else 'blocking'; 'full' is NEVER default!)
        let shotGuidance = 'blocking';
        let shotBundleSpec = null;
        if (
          sh.guidance === 'camera' ||
          sh.guidance === 'blocking' ||
          sh.guidance === 'full'
        ) {
          shotGuidance = sh.guidance;
          shotBundleSpec = resolveGuidanceBundleSpec(
            shotGuidance,
            args.passes,
            args.controlPack
          );
        } else if (
          args.guidance === 'camera' ||
          args.guidance === 'blocking' ||
          args.guidance === 'full'
        ) {
          shotGuidance = args.guidance;
          shotBundleSpec = resolveGuidanceBundleSpec(
            shotGuidance,
            args.passes,
            args.controlPack
          );
        } else if (
          args.controlPack === 'happywan_clip_bundle' ||
          args.controlPack === 'full_pack' ||
          args.controlPack === 'happywan_vace'
        ) {
          shotGuidance = 'full';
          shotBundleSpec = resolveGuidanceBundleSpec('full', args.passes, args.controlPack);
          if (args.controlPack === 'full_pack' && !args.passes) {
            shotBundleSpec.passes = ['clay', 'depth', 'skeleton', 'lineart', 'normal'];
          }
        } else if (args.controlPack === 'camera_space' && (sh.actorProxy || args.actorProxy)) {
          const explicitProxy = (sh.actorProxy || args.actorProxy) === 'none' ? 'none' : 'capsule';
          shotGuidance = explicitProxy === 'none' ? 'camera' : 'blocking';
          shotBundleSpec = {
            guidance: shotGuidance,
            packMode: 'camera_space',
            passes: ['depth'],
            actorProxy: explicitProxy,
            passActorProxy: { depth: explicitProxy },
            exportFirstLastFrames: false,
          };
        } else {
          shotGuidance = report?.recommendedGuidance || 'blocking';
          shotBundleSpec = resolveGuidanceBundleSpec(
            shotGuidance,
            args.passes,
            args.controlPack
          );
        }

        const shouldBundleShot = !isUnbundledLegacyPack;
        const shotPasses = isUnbundledLegacyPack
          ? resolveControlPackPasses(args.controlPack, args.passes) || ['clay', 'depth']
          : shotBundleSpec.passes;

        // 3. Compute deterministic content signature for incremental re-rendering!
        const shotSignaturePayload = {
          stageSignature,
          liveActors,
          crowdVariance: liveCrowdVariance,
          shotSpec: {
            shotId: sh.shotId,
            stuntSpline: sh.stuntSpline,
            targetActorId: sh.targetActorId,
            rigMode: sh.rigMode,
            keyframes: sh.keyframes,
            speedRampPreset: sh.speedRampPreset,
            speedRamps: sh.speedRamps,
            impulses: sh.impulses,
            objectAnimations: sh.objectAnimations,
            lightUpdates: sh.lightUpdates,
            guidance: shotGuidance,
            firstFrameStillPath: sh.firstFrameStillPath,
            lastFrameStillPath: sh.lastFrameStillPath,
            generationPrompt: sh.generationPrompt,
            negativePrompt: sh.negativePrompt,
            referenceImages: [
              ...(Array.isArray(args.referenceImages) ? args.referenceImages : []),
              ...(Array.isArray(args.extraReferencePaths) ? args.extraReferencePaths : []),
              ...(Array.isArray(sh.referenceImages) ? sh.referenceImages : []),
              ...(Array.isArray(sh.extraReferencePaths) ? sh.extraReferencePaths : []),
            ],
          },
          renderSpec: {
            guidance: shotGuidance,
            packPasses: shotPasses,
            fps,
            resolution,
            shouldBundle: shouldBundleShot,
          },
        };

        const cacheCheck = await zionApi('/api/agent/shot-list-cache', 'POST', {
          action: 'check',
          sequenceName: args.sequenceName,
          shotName,
          outputDir: args.outputDir,
          shotSignaturePayload,
        });
        shotListManifestPath = cacheCheck.manifestPath;

        // 4. Capture Mid-Shot frame for inline Sequence Contact Sheet (labeled with guidance level!)
        if (args.returnContactSheet !== false) {
          const midCell = await zionApi('/api/agent/capture-inline-frame', 'POST', {
            timeSec: shotDur * 0.5,
            pass: 'clay',
          });
          if (midCell?.jpegBase64) {
            contactCells.push({
              label: `${shotName} (${
                useIncrementalCache && cacheCheck.hit ? 'CACHED' : 'RENDERED'
              })`,
              subLabel: `${midCell.subLabel} · GUIDANCE: ${shotGuidance.toUpperCase()}`,
              jpegBase64: midCell.jpegBase64,
            });
          }
        }

        if (useIncrementalCache && cacheCheck.hit && cacheCheck.cachedEntry) {
          cachedSkipCount++;
          const ce = cacheCheck.cachedEntry;
          const animaticCandidate =
            ce.videos?.clay ?? ce.videos?.depth ?? Object.values(ce.videos || {})[0] ?? null;
          if (animaticCandidate) {
            animaticSegments.push({
              mp4Path: animaticCandidate,
              shotName,
              guidance: shotGuidance,
            });
          }

          shotResults.push({
            shotIndex: i + 1,
            shotName,
            guidance: ce.guidance ?? shotGuidance,
            midFrameMaxHeadHeightPct: report?.midFrameMaxHeadHeightPct ?? 0,
            cached: true,
            telemetryStatus: report?.status ?? 'CLEAN',
            lineCrossingStatus: report?.lineCrossingStatus ?? 'OK',
            warnings: report?.warnings ?? [],
            autoFixSuggestions: report?.autoFixSuggestions ?? [],
            clipDir: ce.clipDir ?? null,
            manifestPath: ce.manifestPath ?? null,
            videos: ce.videos ?? {},
            firstFramePngPath: ce.firstFramePngPath ?? null,
            lastFramePngPath: ce.lastFramePngPath ?? null,
            cameraJsonPath: ce.cameraJsonPath ?? null,
            promptPath: ce.promptPath ?? null,
            referenceImages: ce.referenceImages ?? [],
            durationSec: ce.durationSec ?? shotDur,
          });
        } else {
          renderedCount++;
          const packOut = await zionApi('/api/agent/render-control-pack', 'POST', {
            shotName,
            passes: shotPasses,
            fps,
            resolution,
            outputDir: args.outputDir,
            exportFirstLastFrames: isUnbundledLegacyPack
              ? args.controlPack !== 'clay_only'
              : shotBundleSpec.exportFirstLastFrames,
            exportCameraJson: args.controlPack !== 'clay_only',
            actorProxy: isUnbundledLegacyPack ? 'full' : shotBundleSpec.actorProxy,
            passActorProxy: isUnbundledLegacyPack
              ? undefined
              : shotBundleSpec.passActorProxy,
            skipSidecar: shouldBundleShot,
            generationPrompt: sh.generationPrompt,
          });

          let finalVideos = packOut?.videos ?? {};
          let finalFirstPng = packOut?.firstFramePngPath ?? null;
          let finalLastPng = packOut?.lastFramePngPath ?? null;
          let finalCamJson = packOut?.cameraJsonPath ?? null;
          let finalPromptPath = packOut?.promptPath ?? null;
          let clipDir = null;
          let clipManifestPath = null;
          let bundledRefs = [];

          if (shouldBundleShot) {
            const combinedRefs = [
              ...(Array.isArray(args.referenceImages) ? args.referenceImages : []),
              ...(Array.isArray(args.extraReferencePaths) ? args.extraReferencePaths : []),
              ...(Array.isArray(sh.referenceImages) ? sh.referenceImages : []),
              ...(Array.isArray(sh.extraReferencePaths) ? sh.extraReferencePaths : []),
            ];
            const bundled = await zionApi(
              '/api/agent/package-happywan-clip',
              'POST',
              {
                shotName,
                outputDir: args.outputDir,
                packMode: shotBundleSpec.packMode,
                controlPack: args.controlPack,
                guidance: shotGuidance,
                actorProxy: shotBundleSpec.actorProxy,
                firstFrameStillPath: sh.firstFrameStillPath || args.firstFrameStillPath,
                lastFrameStillPath: sh.lastFrameStillPath || args.lastFrameStillPath,
                videos: finalVideos,
                firstFramePngPath: finalFirstPng,
                lastFramePngPath: finalLastPng,
                cameraJsonPath: finalCamJson,
                shotText: packOut?.shotText,
                performanceText: packOut?.performanceText,
                promptText: packOut?.promptText,
                generationPrompt: sh.generationPrompt,
                negativePrompt: sh.negativePrompt,
                referenceImages: combinedRefs,
              }
            );
            finalVideos = bundled.controlVideos || finalVideos;
            finalFirstPng = bundled.firstFramePngPath ?? null;
            finalLastPng = bundled.lastFramePngPath ?? null;
            finalCamJson = bundled.cameraDataJsonPath ?? finalCamJson;
            finalPromptPath = bundled.promptPath ?? finalPromptPath;
            clipDir = bundled.clipDir ?? null;
            clipManifestPath = bundled.manifestPath ?? null;
            bundledRefs = bundled.referenceImages ?? [];
          }

          const animaticCandidate =
            finalVideos.clay ?? finalVideos.depth ?? Object.values(finalVideos)[0] ?? null;
          if (animaticCandidate) {
            animaticSegments.push({
              mp4Path: animaticCandidate,
              shotName,
              guidance: shotGuidance,
            });
          }

          const cacheEntry = {
            hash: cacheCheck.hash,
            shotName,
            guidance: shotGuidance,
            clipDir,
            manifestPath: clipManifestPath,
            videos: finalVideos,
            firstFramePngPath: finalFirstPng,
            lastFramePngPath: finalLastPng,
            cameraJsonPath: finalCamJson,
            promptPath: finalPromptPath,
            referenceImages: bundledRefs,
            durationSec: packOut?.durationSec ?? shotDur,
            updatedAt: new Date().toISOString(),
          };

          await zionApi('/api/agent/shot-list-cache', 'POST', {
            action: 'save',
            sequenceName: args.sequenceName,
            shotName,
            outputDir: args.outputDir,
            entry: cacheEntry,
            orderedShotNames: shots.map((x, idx) =>
              String(x.shotName || `${args.sequenceName}_SH${String(idx + 1).padStart(2, '0')}`)
            ),
          });

          shotResults.push({
            shotIndex: i + 1,
            shotName,
            guidance: shotGuidance,
            midFrameMaxHeadHeightPct: report?.midFrameMaxHeadHeightPct ?? 0,
            cached: false,
            telemetryStatus: report?.status ?? 'UNKNOWN',
            lineCrossingStatus: report?.lineCrossingStatus ?? 'OK',
            warnings: report?.warnings ?? [],
            autoFixSuggestions: report?.autoFixSuggestions ?? [],
            clipDir,
            manifestPath: clipManifestPath,
            videos: finalVideos,
            firstFramePngPath: finalFirstPng,
            lastFramePngPath: finalLastPng,
            cameraJsonPath: finalCamJson,
            promptPath: finalPromptPath,
            referenceImages: bundledRefs,
            durationSec: packOut?.durationSec ?? shotDur,
          });
        }

        if (carryEnd) {
          liveActors = advanceCarriedActorsWithVariance(
            liveActors,
            liveCrowdVariance,
            shotDur
          );
        }
      }

      // Stitch Master Scene Animatic MP4 across all shots (strictly OUTSIDE bundle folders, with burned-in guidance badges!)
      let animaticMp4Path = null;
      if (args.buildAnimatic !== false && animaticSegments.length >= 1) {
        const sequenceRootDir = shotListManifestPath
          ? path.dirname(shotListManifestPath)
          : args.outputDir;
        const concatRes = await zionApi('/api/agent/concat-animatic', 'POST', {
          sequenceName: args.sequenceName,
          segments: animaticSegments,
          outputDir: sequenceRootDir,
          fps: args.fps === 30 ? 30 : 24,
          codec: args.animaticCodec === 'prores422' ? 'prores422' : 'h264',
        });
        animaticMp4Path = concatRes?.animaticMp4Path ?? null;
        await zionApi('/api/agent/shot-list-cache', 'POST', {
          action: 'save',
          sequenceName: args.sequenceName,
          outputDir: sequenceRootDir,
          animaticMp4Path,
        });
      }

      let contactSheetPath = null;
      let inlineSheetB64 = null;
      if (args.returnContactSheet !== false && contactCells.length > 0) {
        const sheet = await zionApi('/api/agent/render-contact-sheet', 'POST', {
          shotName: `${args.sequenceName}_OVERVIEW`,
          pass: 'clay',
          outputDir: args.outputDir,
          customCells: contactCells,
        });
        contactSheetPath = sheet?.imagePath ?? null;
        inlineSheetB64 = sheet?.jpegBase64 ?? null;
      }

      return {
        ok: true,
        sequenceName: args.sequenceName,
        shotListManifestPath,
        shotCount: shotResults.length,
        renderedShotCount: renderedCount,
        skippedUnchangedShotCount: cachedSkipCount,
        animaticMp4Path,
        contactSheetPath,
        shots: shotResults,
        ...(inlineSheetB64
          ? {
              __mcpImageBase64: inlineSheetB64,
              __mcpImageMimeType: 'image/jpeg',
            }
          : {}),
      };
    }

    default:
      throw new Error(`Unknown MCP tool: ${name}`);
  }
}

// ============================================================================
// DUAL-FRAMING STDIO JSON-RPC 2.0 TRANSPORT (SUPPORTS INLINE MCP IMAGE BLOCKS!)
// ============================================================================
let useContentLengthFraming = false;

const tcpRelayPort = Number(process.env.ZION_MCP_STDIO_TCP_PORT || 0);
const tcpRelayToken = process.env.ZION_MCP_STDIO_TCP_TOKEN || '';
let activeOutputStream = process.stdout;

function writeRpcMessage(obj) {
  const json = JSON.stringify(obj);
  if (useContentLengthFraming) {
    const byteLen = Buffer.byteLength(json, 'utf8');
    activeOutputStream.write(`Content-Length: ${byteLen}\r\n\r\n${json}`);
  } else {
    activeOutputStream.write(`${json}\n`);
  }
}

async function handleRpcRequest(msg) {
  if (!msg || typeof msg !== 'object') return;
  const { id, method, params } = msg;

  if (method === '__zion_eof__') {
    setTimeout(() => process.exit(0), 60).unref();
    if (activeOutputStream !== process.stdout && typeof activeOutputStream.end === 'function') {
      activeOutputStream.end(() => process.exit(0));
    } else {
      activeOutputStream.write('', () => process.exit(0));
    }
    return;
  }

  if (id === undefined || id === null) return;

  try {
    if (method === 'initialize') {
      const clientProto = params?.protocolVersion || '2024-11-05';
      writeRpcMessage({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: clientProto,
          capabilities: {
            tools: {},
            resources: {},
            prompts: {},
          },
          serverInfo: {
            name: 'zion-camera-lab',
            version: '4.2.0',
          },
        },
      });
      return;
    }

    if (method === 'resources/list') {
      writeRpcMessage({
        jsonrpc: '2.0',
        id,
        result: {
          resources: [
            {
              uri: 'zion://guide',
              name: 'Zion 4.1 AI Director & Previz Guide',
              description:
                'Official versioned Zion camera, blocking, guidance levels, coordinate rules, and control-pack manual.',
              mimeType: 'text/markdown',
            },
          ],
        },
      });
      return;
    }

    if (method === 'resources/read') {
      const uri = String(params?.uri || '');
      if (uri !== 'zion://guide') {
        writeRpcMessage({
          jsonrpc: '2.0',
          id,
          error: { code: -32602, message: `Unknown resource URI: ${uri}` },
        });
        return;
      }
      writeRpcMessage({
        jsonrpc: '2.0',
        id,
        result: {
          contents: [
            {
              uri: 'zion://guide',
              mimeType: 'text/markdown',
              text: resolveBundledAgentGuideText(),
            },
          ],
        },
      });
      return;
    }

    if (method === 'prompts/list') {
      writeRpcMessage({
        jsonrpc: '2.0',
        id,
        result: {
          prompts: [
            {
              name: 'zion_director_guide',
              description:
                'Load the versioned Zion 4.1 AI Director & Previz Guide (zion://guide).',
            },
          ],
        },
      });
      return;
    }

    if (method === 'prompts/get') {
      const promptName = String(params?.name || '');
      if (promptName !== 'zion_director_guide') {
        writeRpcMessage({
          jsonrpc: '2.0',
          id,
          error: { code: -32602, message: `Unknown prompt: ${promptName}` },
        });
        return;
      }
      writeRpcMessage({
        jsonrpc: '2.0',
        id,
        result: {
          description: 'Zion 4.1 AI Director & Previz Guide',
          messages: [
            {
              role: 'user',
              content: {
                type: 'text',
                text: resolveBundledAgentGuideText(),
              },
            },
          ],
        },
      });
      return;
    }

    if (method === 'ping') {
      writeRpcMessage({ jsonrpc: '2.0', id, result: {} });
      return;
    }

    if (method === 'tools/list') {
      writeRpcMessage({
        jsonrpc: '2.0',
        id,
        result: { tools: TOOLS },
      });
      return;
    }

    if (method === 'tools/call') {
      const toolName = params?.name;
      const toolArgs = params?.arguments ?? {};
      try {
        const output = await executeTool(toolName, toolArgs);
        const content = [];

        if (output && typeof output === 'object' && output.__mcpImageBase64) {
          const {
            __mcpImageBase64,
            __mcpImageMimeType,
            ...cleanJsonPayload
          } = output;
          content.push({
            type: 'image',
            data: __mcpImageBase64,
            mimeType: __mcpImageMimeType || 'image/jpeg',
          });
          content.push({
            type: 'text',
            text: JSON.stringify(cleanJsonPayload, null, 2),
          });
        } else {
          content.push({
            type: 'text',
            text: JSON.stringify(output, null, 2),
          });
        }

        writeRpcMessage({
          jsonrpc: '2.0',
          id,
          result: { content },
        });
      } catch (toolErr) {
        writeRpcMessage({
          jsonrpc: '2.0',
          id,
          result: {
            isError: true,
            content: [
              {
                type: 'text',
                text: `Zion error: ${
                  toolErr instanceof Error ? toolErr.message : String(toolErr)
                }`,
              },
            ],
          },
        });
      }
      return;
    }

    writeRpcMessage({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    });
  } catch (err) {
    writeRpcMessage({
      jsonrpc: '2.0',
      id,
      error: {
        code: -32603,
        message: err instanceof Error ? err.message : String(err),
      },
    });
  }
}

let incomingBuffer = Buffer.alloc(0);
let rpcExecutionChain = Promise.resolve();

function enqueueRpcRequest(parsed) {
  rpcExecutionChain = rpcExecutionChain
    .then(() => handleRpcRequest(parsed))
    .catch(() => {});
}

function onIncomingChunk(chunk) {
  incomingBuffer = Buffer.concat([incomingBuffer, chunk]);

  while (incomingBuffer.length > 0) {
    const preview = incomingBuffer.subarray(0, 32).toString('utf8');
    if (preview.startsWith('Content-Length:')) {
      useContentLengthFraming = true;
      const headerEnd = incomingBuffer.indexOf('\r\n\r\n');
      if (headerEnd === -1) break;
      const headerStr = incomingBuffer.subarray(0, headerEnd).toString('utf8');
      const m = headerStr.match(/Content-Length:\s*(\d+)/i);
      if (!m) {
        incomingBuffer = incomingBuffer.subarray(headerEnd + 4);
        continue;
      }
      const len = Number(m[1]);
      const bodyStart = headerEnd + 4;
      if (incomingBuffer.length < bodyStart + len) break;
      const bodyStr = incomingBuffer
        .subarray(bodyStart, bodyStart + len)
        .toString('utf8');
      incomingBuffer = incomingBuffer.subarray(bodyStart + len);
      try {
        enqueueRpcRequest(JSON.parse(bodyStr));
      } catch {
        // skip malformed
      }
    } else {
      const nlIdx = incomingBuffer.indexOf('\n');
      if (nlIdx === -1) break;
      const line = incomingBuffer.subarray(0, nlIdx).toString('utf8').trim();
      incomingBuffer = incomingBuffer.subarray(nlIdx + 1);
      if (!line) continue;
      try {
        enqueueRpcRequest(JSON.parse(line));
      } catch {
        // skip non-JSON line
      }
    }
  }
}

let stdinClosed = false;
function handleStdinClosed() {
  if (stdinClosed) return;
  stdinClosed = true;
  const leftover = incomingBuffer.toString('utf8').trim();
  incomingBuffer = Buffer.alloc(0);
  if (leftover && leftover.startsWith('{')) {
    try {
      enqueueRpcRequest(JSON.parse(leftover));
    } catch {
      // ignore trailing partial bytes
    }
  }
  rpcExecutionChain.finally(() => {
    if (activeOutputStream !== process.stdout && typeof activeOutputStream.end === 'function') {
      activeOutputStream.end(() => setTimeout(() => process.exit(0), 10));
    } else {
      setTimeout(() => process.exit(0), 20);
    }
  });
}

if (tcpRelayPort > 0) {
  const sock = net.createConnection(
    { host: '127.0.0.1', port: tcpRelayPort, allowHalfOpen: true },
    () => {
      if (tcpRelayToken) {
        sock.write(`ZION_HELLO ${tcpRelayToken}\n`);
      }
    }
  );
  sock.setNoDelay(true);
  activeOutputStream = sock;
  sock.on('data', onIncomingChunk);
  sock.on('end', handleStdinClosed);
  sock.on('close', () => process.exit(0));
  sock.on('error', () => process.exit(1));
} else {
  process.stdin.on('data', onIncomingChunk);
  process.stdin.on('end', handleStdinClosed);
  process.stdin.on('close', handleStdinClosed);
  process.stdin.on('error', (err) => {
    if (err && err.code !== 'EOF' && err.code !== 'EPIPE') {
      process.stderr.write(`[zion-mcp] stdin error: ${err.code || err.message}\n`);
    }
    handleStdinClosed();
  });
}
