import type { Plugin } from 'vite';
import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  canonicalizeShotSignatureForHash,
  CURRENT_SCHEMA_VERSION,
} from '../src/shared/schemaMigrations';
import {
  assertWritableSchemaDocument,
  openAndMigrateJsonFileOnDisk,
} from './schemaFileStore';
import { resolveActiveProjectsRoot } from './zionSettings';
import { getOrCreateZionApiToken } from './serverSecurity';
import { renderHudBadgePngBuffer } from './animaticBadgePng';
import {
  getZionAvEncoderInfo,
  runZionAvConcat,
  spawnZionAvEncodeFromStream,
} from './avEncoderBridge';
import {
  compileScultaCodeToCachedGlb,
  convertExternal3dFileToCachedGlb,
  getScultaCapabilities,
  isScultaConvertibleExtension,
} from './scultaBridge';
import { composeStructuredPromptTxt } from '../src/shared/promptWriter';
import type { ShotGuidanceLevel, StageActorNode } from '../src/types/stage';
import {
  buildEditableSceneFromSyncedState,
  persistEditableShotScene,
} from './shotPackageStore';

interface SseClient {
  id: string;
  res: ServerResponse;
  isHeadless: boolean;
}

interface PendingJob {
  resolve: (val: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

const ALLOWED_LOCAL_EXTS: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
};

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

function readRawBuffer(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function sendJson(res: ServerResponse, status: number, data: unknown) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(data, null, 2));
}

export function zionAgentBridgePlugin(): Plugin {
  const sseClients = new Set<SseClient>();
  const pendingJobs = new Map<string, PendingJob>();

  // Rolling op history since last full stage reset so newly spawned headless Chrome hydrates identically
  let opHistory: Array<Record<string, unknown>> = [];
  let latestSyncedState: Record<string, unknown> = {
    status: 'booting',
    note: 'Connect a browser or call any op/render endpoint to auto-launch headless WebGL worker.',
  };

  let headlessProc: ChildProcess | null = null;
  let headlessWaiters: Array<() => void> = [];
  let headlessIdleTimer: NodeJS.Timeout | null = null;
  const HEADLESS_IDLE_TIMEOUT_MS = 45_000;

  const shutdownHeadlessWorker = () => {
    if (headlessIdleTimer) {
      clearTimeout(headlessIdleTimer);
      headlessIdleTimer = null;
    }
    if (headlessProc && !headlessProc.killed) {
      try {
        headlessProc.kill('SIGTERM');
      } catch {
        // ignore
      }
      headlessProc = null;
    }
    for (const c of Array.from(sseClients)) {
      if (c.isHeadless) sseClients.delete(c);
    }
  };

  const touchHeadlessActivity = () => {
    if (!headlessProc || headlessProc.killed) return;
    if (headlessIdleTimer) clearTimeout(headlessIdleTimer);
    headlessIdleTimer = setTimeout(() => {
      if (pendingJobs.size > 0) {
        touchHeadlessActivity();
        return;
      }
      shutdownHeadlessWorker();
    }, HEADLESS_IDLE_TIMEOUT_MS);
    headlessIdleTimer.unref?.();
  };

  const sendSseEvent = (
    client: SseClient,
    eventName: string,
    payload: unknown
  ) => {
    try {
      client.res.write(
        `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`
      );
    } catch {
      sseClients.delete(client);
    }
  };

  const broadcastSse = (eventName: string, payload: unknown) => {
    for (const c of sseClients) {
      sendSseEvent(c, eventName, payload);
    }
  };

  const pickRenderClient = (): SseClient | null => {
    // Prefer visible user tab so Naresh sees the render live; otherwise use headless worker
    for (const c of sseClients) {
      if (!c.isHeadless) return c;
    }
    for (const c of sseClients) {
      return c;
    }
    return null;
  };

  const resolveHeadlessBrowser = (): { bin: string; glArgs: string[] } | null => {
    const customBin = process.env.ZION_BROWSER_BIN?.trim();
    if (customBin && fs.existsSync(customBin)) {
      return {
        bin: customBin,
        glArgs:
          process.platform === 'win32'
            ? ['--enable-gpu', '--enable-gpu-rasterization', '--enable-unsafe-swiftshader']
            : process.platform === 'darwin'
            ? ['--use-gl=angle', '--use-angle=metal']
            : ['--use-gl=angle'],
      };
    }

    if (process.platform === 'win32') {
      const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
      const pf = process.env.ProgramFiles || 'C:\\Program Files';
      const localApp =
        process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
      const winCandidates = [
        // Microsoft Edge is pre-installed on 100% of Windows 10 & Windows 11 PCs
        path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(localApp, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(localApp, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      ];
      for (const cand of winCandidates) {
        if (fs.existsSync(cand)) {
          return {
            bin: cand,
            glArgs: ['--enable-gpu', '--enable-gpu-rasterization', '--enable-unsafe-swiftshader'],
          };
        }
      }
      return null;
    }

    const macCandidates = [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    ];
    for (const cand of macCandidates) {
      if (fs.existsSync(cand)) {
        return {
          bin: cand,
          glArgs: ['--use-gl=angle', '--use-angle=metal'],
        };
      }
    }
    return null;
  };

  const ensureConnectedClient = async (): Promise<SseClient> => {
    const existing = pickRenderClient();
    if (existing) {
      if (existing.isHeadless) touchHeadlessActivity();
      return existing;
    }

    // Auto-launch headless Edge/Chrome with Direct3D11 (Windows) or Apple Silicon Metal (macOS) WebGL (auto-reaped after 45s idle!)
    const browserSpec = resolveHeadlessBrowser();
    if (!browserSpec) {
      throw new Error(
        process.platform === 'win32'
          ? 'No open Zion window and Microsoft Edge / Google Chrome was not found for headless WebGL fallback. Launch Zion.exe or open http://127.0.0.1:5179/.'
          : 'No open Zion window and Google Chrome was not found for headless WebGL fallback. Open /Applications/Zion.app or http://127.0.0.1:5179/.'
      );
    }

    shutdownHeadlessWorker();

    const profileDir = path.join(
      os.tmpdir(),
      `zion-headless-webgl-${process.pid}-${Date.now()}`
    );
    fs.mkdirSync(profileDir, { recursive: true });
    headlessProc = spawn(
      browserSpec.bin,
      [
        '--headless=new',
        ...browserSpec.glArgs,
        '--enable-webgl',
        '--ignore-gpu-blocklist',
        '--renderer-process-limit=1',
        '--disable-extensions',
        '--disable-background-networking',
        '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        '--disable-component-update',
        '--disable-sync',
        '--disable-default-apps',
        '--mute-audio',
        '--no-first-run',
        '--no-default-browser-check',
        '--window-size=1280,720',
        `--user-data-dir=${profileDir}`,
        `http://127.0.0.1:${Number(
          process.env.ZION_BOUND_PORT || process.env.ZION_PORT || 5179
        )}/?headless=1&token=${encodeURIComponent(getOrCreateZionApiToken())}`,
      ],
      { stdio: 'ignore', detached: false, windowsHide: true }
    );
    headlessProc.on('exit', () => {
      headlessProc = null;
      if (headlessIdleTimer) {
        clearTimeout(headlessIdleTimer);
        headlessIdleTimer = null;
      }
      try {
        fs.rmSync(profileDir, { recursive: true, force: true });
      } catch {
        // ignore cleanup race
      }
    });

    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => {
        reject(new Error('Timed out waiting for headless WebGL renderer to connect'));
      }, 20000);
      headlessWaiters.push(() => {
        clearTimeout(t);
        resolve();
      });
    });

    touchHeadlessActivity();
    const connected = pickRenderClient();
    if (!connected) {
      throw new Error('Headless WebGL worker disconnected unexpectedly');
    }
    return connected;
  };

  const createJobPromise = (
    jobId: string,
    timeoutMs: number
  ): Promise<Record<string, unknown>> => {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingJobs.delete(jobId);
        reject(new Error(`Zion WebGL job ${jobId} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      pendingJobs.set(jobId, { resolve, reject, timer });
    });
  };

  let activeEncoderCount = 0;
  let uiExportLockActive = false;

  return {
    name: 'zion-agent-bridge-and-exporter',
    configureServer(server) {
      server.httpServer?.on('close', () => {
        shutdownHeadlessWorker();
      });

      // ======================================================================
      // 1. SELF-DOCUMENTING CATALOG FOR CLAUDE / AI AGENTS
      // ======================================================================
      server.middlewares.use('/api/agent/acknowledgements', (req, res) => {
        if (req.method !== 'GET') {
          sendJson(res, 405, { error: 'Method Not Allowed' });
          return;
        }
        const hereDir = path.dirname(fileURLToPath(import.meta.url));
        const candidates = [
          path.resolve(hereDir, 'THIRD_PARTY.md'),
          path.resolve(hereDir, '..', 'THIRD_PARTY.md'),
          path.resolve(hereDir, '..', '..', 'THIRD_PARTY.md'),
          path.resolve(process.cwd(), 'THIRD_PARTY.md'),
        ];
        const found = candidates.find((p) => fs.existsSync(p));
        const markdown = found ? fs.readFileSync(found, 'utf8') : '';
        sendJson(res, 200, {
          ok: true,
          encoder: getZionAvEncoderInfo(),
          thirdPartyPath: found ?? null,
          markdown,
        });
      });

      server.middlewares.use('/api/agent/catalog', (req, res) => {
        if (req.method !== 'GET') {
          sendJson(res, 405, { error: 'Method Not Allowed' });
          return;
        }
        sendJson(res, 200, {
          app: 'ZION — 3D Cinema Camera & Previz Lab',
          baseUrl: 'http://127.0.0.1:5179',
          videoEncoder: getZionAvEncoderInfo(),
          sculta: getScultaCapabilities(),
          worldConventions: {
            units: 'meters (1.0 = 1m)',
            axes: 'Y-up, ground plane at y = 0. Camera at +Z looking toward -Z has yaw = 0.',
            actorFacing:
              'At rotationY = 0, actors face +Z (toward a camera positioned at +Z). rotationY = 90 faces +X; rotationY = -90 faces -X; rotationY = 180 faces -Z.',
            primitiveOrigins: {
              bottomAtY0: [
                'wall',
                'pillar',
                'stairs',
                'arch',
                'table',
                'chair',
                'lamp',
                'cylinder',
                'cone',
                'ramp',
                'glb',
              ],
              centerAtPositionY: ['box', 'rock', 'sphere'],
            },
          },
          stagePresets: [
            'courtyard',
            'dialogue_room',
            'urban_alley',
            'cliff_overlook',
            'soundstage',
          ],
          aspectRatios: ['9:16', '16:9', '2.39:1'],
          lightingPresets: [
            'golden',
            'daylight',
            'moonlight',
            'pitch_dark',
            'studio',
            'custom',
          ],
          stabilizationRigs: [
            'gimbal',
            'fluid',
            'tripod',
            'handheld',
            'crane',
            'fpv',
          ],
          actorArchetypes: [
            { id: 'hero', defaultHeightM: 1.8 },
            { id: 'costar', defaultHeightM: 1.7 },
            { id: 'guard', defaultHeightM: 1.96 },
            { id: 'youth', defaultHeightM: 1.32 },
          ],
          actorPoses: [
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
          ],
          actorAimBones: [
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
          ],
          renderPasses: ['clay', 'depth', 'normal', 'lineart', 'skeleton'],
          stuntSplinePresets: [
            'helix_spiral_rise',
            'fpv_gap_thread',
            'pendulum_swoop',
            'whip_pan_two_subject',
            'bullet_time_orbit_ramps',
            'ankle_to_eyes_pedestal_reveal',
            'weapon_follow_slash',
            'vertigo_dolly_counter_zoom',
          ],
          speedRampPresets: [
            'none',
            'bullet_time_whip',
            'whip_snap_hitstop',
            'slow_mo_impact',
            'ramp_in_out',
          ],
          actorProps: ['none', 'staff', 'sword', 'shield', 'torch'],
          actorRenderModes: [
            'mannequin',
            'cutout',
            'silhouette',
            'glb',
          ],
          easeCurves: ['easeInOut', 'easeOut', 'easeIn', 'settle', 'whip', 'linear'],
          shotCatalogIds: {
            dolly: [
              'push_in',
              'wide_to_ecu',
              'pull_out_reveal',
              'punch_dolly',
              'lead_backward',
              'follow_behind',
            ],
            lateral: [
              'lateral_truck',
              'foreground_wipe',
              'pedestal_rise',
              'pedestal_drop',
              'diagonal_glide',
            ],
            orbit: [
              'quarter_arc',
              'orbit_180',
              'orbit_360',
              'low_hero_arc',
              'two_shot_orbit',
            ],
            nodal: [
              'static_hold',
              'nodal_pan',
              'whip_pan',
              'tilt_up_reveal',
              'slow_creep_zoom',
              'crash_zoom',
            ],
            crane: [
              'crane_reveal',
              'crane_landing',
              'top_down_gods_eye',
              'drone_approach',
              'aerial_wide_orbit',
            ],
            coverage: [
              'ots_push_single',
              'two_shot_to_cu',
              'low_power_push',
              'dutch_creep',
              'ground_worms_eye',
            ],
            specialty: [
              'dolly_zoom',
              'reverse_vertigo',
              'fpv_dive_skim',
              'barrel_roll_180',
            ],
          },
          endpoints: {
            state: 'GET /api/agent/state',
            op: 'POST /api/agent/op  (body: { ops: [...] } or single op object)',
            verifyShot:
              'POST /api/agent/verify-shot  (body: { sampleCount?: number, previousShotAxisSign?: number })',
            snapshot:
              'POST /api/agent/snapshot  (body: { timeSec?: number, pass?: "clay"|"depth"|"normal"|"lineart"|"skeleton", shotName?: string, outputDir?: string })',
            renderMp4:
              'POST /api/agent/render-mp4  (body: { fps?: 24|30, pass?: "clay"|"depth"|"normal"|"lineart"|"skeleton", resolution?: "720p"|"1080p", shotName?: string, outputDir?: string })',
            renderControlPack:
              'POST /api/agent/render-control-pack  (body: { fps?: 24|30, passes?: string[], exportFirstLastFrames?: boolean, exportCameraJson?: boolean, shotName?: string, outputDir?: string })',
            concatAnimatic:
              'POST /api/agent/concat-animatic  (body: { mp4Paths: string[], sequenceName?: string, outputDir?: string })',
          },
        });
      });

      // ======================================================================
      // 2. SAFE LOCAL MEDIA STREAMER FOR AI-REFERENCED LOCATION/CHARACTER FILES
      // ======================================================================
      server.middlewares.use('/api/agent/local-file', (req, res) => {
        if (req.method !== 'GET') {
          res.statusCode = 405;
          res.end('Method Not Allowed');
          return;
        }
        const remote = req.socket.remoteAddress ?? '';
        if (
          remote &&
          !remote.includes('127.0.0.1') &&
          !remote.includes('::1')
        ) {
          res.statusCode = 403;
          res.end('Loopback access only');
          return;
        }

        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        const filePath = url.searchParams.get('path') ?? '';
        if (!filePath) {
          res.statusCode = 400;
          res.end('Missing path query param');
          return;
        }

        const absPath = path.resolve(filePath);
        const ext = path.extname(absPath).toLowerCase();
        const mime = ALLOWED_LOCAL_EXTS[ext];
        if (!mime) {
          res.statusCode = 400;
          res.end(`Unsupported media extension: ${ext}`);
          return;
        }
        if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) {
          res.statusCode = 404;
          res.end(`File not found: ${absPath}`);
          return;
        }

        res.statusCode = 200;
        res.setHeader('Content-Type', mime);
        res.setHeader('Cache-Control', 'no-cache');
        fs.createReadStream(absPath).pipe(res);
      });

      // ======================================================================
      // 3. SSE STREAM TO BROWSER CLIENTS (/api/agent/events)
      // ======================================================================
      server.middlewares.use('/api/agent/events', (req, res) => {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        const isHeadless = url.searchParams.get('headless') === '1';

        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
        });

        const client: SseClient = {
          id: `client-${Date.now()}-${Math.floor(Math.random() * 9999)}`,
          res,
          isHeadless,
        };
        sseClients.add(client);

        // If a real user window opens while no render job is mid-flight, reap any redundant headless Chrome worker immediately!
        if (!isHeadless && headlessProc && pendingJobs.size === 0) {
          shutdownHeadlessWorker();
        }

        // Replay any queued ops immediately so newly connected browser/headless worker matches state
        if (opHistory.length > 0) {
          sendSseEvent(client, 'agent_op', {
            jobId: null,
            ops: opHistory,
          });
        } else {
          sendSseEvent(client, 'connected', { clientId: client.id });
        }

        if (headlessWaiters.length > 0) {
          const waiters = headlessWaiters;
          headlessWaiters = [];
          // Brief 350ms settle so React + Three.js finish mounting WebGL context
          setTimeout(() => waiters.forEach((fn) => fn()), 350);
        }

        req.on('close', () => {
          sseClients.delete(client);
        });
      });

      // ======================================================================
      // 4. STATE SYNC & JOB COMPLETION ACK FROM BROWSER
      // ======================================================================
      server.middlewares.use('/api/agent/sync', async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { error: 'Method Not Allowed' });
          return;
        }
        try {
          const body = await readJsonBody(req);
          latestSyncedState = body;
          sendJson(res, 200, { ok: true });
        } catch (err) {
          sendJson(res, 400, {
            error: err instanceof Error ? err.message : String(err),
          });
        }
      });

      server.middlewares.use('/api/agent/job-done', async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { error: 'Method Not Allowed' });
          return;
        }
        try {
          const body = await readJsonBody(req);
          if (body.state && typeof body.state === 'object') {
            latestSyncedState = body.state as Record<string, unknown>;
          }
          const jobId = String(body.jobId ?? '');
          const pending = pendingJobs.get(jobId);
          if (pending) {
            clearTimeout(pending.timer);
            pendingJobs.delete(jobId);
            if (body.ok === false) {
              pending.reject(new Error(String(body.error ?? 'WebGL job failed')));
            } else {
              pending.resolve(body);
            }
          }
          sendJson(res, 200, { ok: true });
        } catch (err) {
          sendJson(res, 400, {
            error: err instanceof Error ? err.message : String(err),
          });
        }
      });

      server.middlewares.use('/api/agent/export-lock', async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { error: 'Method Not Allowed' });
          return;
        }
        try {
          const body = await readJsonBody(req);
          uiExportLockActive = Boolean(body.active);
          sendJson(res, 200, {
            ok: true,
            uiExportLockActive,
            exportInProgress:
              pendingJobs.size > 0 || activeEncoderCount > 0 || uiExportLockActive,
          });
        } catch (err) {
          sendJson(res, 400, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      });

      server.middlewares.use('/api/agent/state', (req, res) => {
        if (req.method !== 'GET') {
          sendJson(res, 405, { error: 'Method Not Allowed' });
          return;
        }
        const exportsDir = path.resolve(process.cwd(), 'exports');
        let recentExports: string[] = [];
        if (fs.existsSync(exportsDir)) {
          recentExports = fs
            .readdirSync(exportsDir)
            .filter((f) => f.endsWith('.mp4') || f.endsWith('.jpg'))
            .sort()
            .slice(-12)
            .map((f) => path.join(exportsDir, f));
        }

        const exportInProgress =
          pendingJobs.size > 0 || activeEncoderCount > 0 || uiExportLockActive;
        sendJson(res, 200, {
          connectedBrowsers: Array.from(sseClients).filter((c) => !c.isHeadless)
            .length,
          headlessWorkers: Array.from(sseClients).filter((c) => c.isHeadless)
            .length,
          pendingJobsCount: pendingJobs.size,
          activeEncoderCount,
          uiExportLockActive,
          exportInProgress,
          state: latestSyncedState,
          recentExports,
        });
      });

      // ======================================================================
      // 5. AGENT SCENE / CAMERA OPERATIONS (POST /api/agent/op & /api/agent/sculta-eval)
      // ======================================================================
      server.middlewares.use('/api/agent/sculta-eval', async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { error: 'Method Not Allowed' });
          return;
        }
        try {
          const body = await readJsonBody(req);
          const compiled = compileScultaCodeToCachedGlb({
            code: String(body.code ?? body.scultaCode ?? ''),
            unit: typeof body.unit === 'string' ? body.unit : undefined,
            scene: body.scene !== false,
            strict: body.strict !== false,
          });
          sendJson(res, 200, {
            ok: true,
            glbPath: compiled.glbAbsPath,
            glbUrl: `/api/agent/local-file?path=${encodeURIComponent(compiled.glbAbsPath)}`,
            cached: compiled.cached,
            observation: compiled.observation,
          });
        } catch (err) {
          sendJson(res, 422, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      });

      server.middlewares.use('/api/agent/op', async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { error: 'Method Not Allowed' });
          return;
        }
        try {
          const body = await readJsonBody(req);
          const rawOps = Array.isArray(body.ops) ? body.ops : [body];

          // Rewrite local `filePath` / `glbFilePath` / inline `scultaCode` (and 20 Sculta CAD/DCC formats) into `/api/agent/local-file?path=...` URLs automatically!
          const resolveAssetRecord = (
            item: Record<string, unknown>,
            isPropContext: boolean
          ): Record<string, unknown> => {
            if (typeof item.scultaCode === 'string' && item.scultaCode.trim()) {
              const compiled = compileScultaCodeToCachedGlb({
                code: item.scultaCode,
                unit:
                  typeof item.scultaUnit === 'string' ? item.scultaUnit : undefined,
                scene: item.scultaScene !== false,
                strict: item.scultaStrict !== false,
              });
              const localUrl = `/api/agent/local-file?path=${encodeURIComponent(
                compiled.glbAbsPath
              )}`;
              return {
                ...item,
                ...(isPropContext
                  ? {
                      kind: 'glb',
                      preserveMetricScale: item.preserveMetricScale ?? true,
                      materialMode: item.materialMode ?? 'original',
                    }
                  : {
                      renderMode: item.renderMode ?? 'glb',
                      materialMode: item.materialMode ?? 'original',
                    }),
                resolvedUrl: localUrl,
                fileName: item.fileName ?? path.basename(compiled.glbAbsPath),
              };
            }

            const rawFp = item.glbFilePath ?? item.filePath;
            if (typeof rawFp !== 'string' || !rawFp.trim()) {
              return item;
            }
            const absInput = path.resolve(rawFp.trim());
            if (!fs.existsSync(absInput)) {
              throw new Error(`Referenced file does not exist: ${absInput}`);
            }

            if (isScultaConvertibleExtension(absInput)) {
              const ext = path.extname(absInput).toLowerCase();
              const conv = convertExternal3dFileToCachedGlb({
                filePath: absInput,
                extrudeDepth:
                  item.scultaExtrude !== undefined
                    ? Number(item.scultaExtrude)
                    : undefined,
                fromUnit:
                  typeof item.scultaUnit === 'string' ? item.scultaUnit : undefined,
                fromUp:
                  typeof item.scultaFromUp === 'string'
                    ? item.scultaFromUp
                    : undefined,
              });
              const localUrl = `/api/agent/local-file?path=${encodeURIComponent(
                conv.glbAbsPath
              )}`;
              return {
                ...item,
                ...(isPropContext
                  ? {
                      kind: 'glb',
                      preserveMetricScale:
                        item.preserveMetricScale ??
                        (ext === '.sculta' || ext === '.step' || ext === '.stp'),
                      materialMode: item.materialMode ?? 'original',
                    }
                  : {
                      renderMode: item.renderMode ?? 'glb',
                      materialMode: item.materialMode ?? 'original',
                    }),
                resolvedUrl: localUrl,
                fileName: item.fileName ?? path.basename(absInput),
              };
            }

            return {
              ...item,
              resolvedUrl: `/api/agent/local-file?path=${encodeURIComponent(absInput)}`,
              fileName: item.fileName ?? path.basename(absInput),
              ...(!isPropContext &&
              (absInput.toLowerCase().endsWith('.glb') ||
                absInput.toLowerCase().endsWith('.gltf'))
                ? { renderMode: item.renderMode ?? 'glb' }
                : {}),
            };
          };

          const normalizedOps = rawOps.map((rawOp: Record<string, unknown>) => {
            let op = resolveAssetRecord(
              { ...rawOp },
              rawOp.target === 'prop'
            );
            if (Array.isArray(op.props)) {
              op.props = op.props.map((p: Record<string, unknown>) =>
                resolveAssetRecord(p, true)
              );
            }
            if (Array.isArray(op.actors)) {
              op.actors = op.actors.map((a: Record<string, unknown>) =>
                resolveAssetRecord(a, false)
              );
            }
            return op;
          });

          // Trim & bound opHistory so long multi-shot sessions never accumulate unbounded RAM
          for (const op of normalizedOps) {
            if (
              op.type === 'load_preset' ||
              op.type === 'load_location_image' ||
              (op.type === 'set_stage' && op.replaceStage !== false)
            ) {
              opHistory = [];
            } else if (op.type === 'upsert_actors' && op.replaceAll === true) {
              opHistory = opHistory.filter(
                (prev) => !(prev.type === 'upsert_actors' && prev.replaceAll === true)
              );
            } else if (
              op.type === 'set_keyframes' ||
              op.type === 'apply_shot' ||
              op.type === 'apply_stunt_spline'
            ) {
              opHistory = opHistory.filter(
                (prev) =>
                  prev.type !== 'set_keyframes' &&
                  prev.type !== 'apply_shot' &&
                  prev.type !== 'apply_stunt_spline'
              );
            }
            if (op.type !== 'say') {
              opHistory.push(op);
            }
          }
          if (opHistory.length > 36) {
            opHistory = opHistory.slice(-36);
          }

          await ensureConnectedClient();

          const jobId = `op-${Date.now()}-${Math.floor(Math.random() * 9999)}`;
          const waitPromise = createJobPromise(jobId, 15000);
          broadcastSse('agent_op', { jobId, ops: normalizedOps });

          const ack = await waitPromise;
          sendJson(res, 200, {
            ok: true,
            appliedOps: normalizedOps.length,
            state: ack.state ?? latestSyncedState,
          });
        } catch (err) {
          sendJson(res, 500, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      });

      // ======================================================================
      // 6. AGENT SINGLE-FRAME SNAPSHOT (POST /api/agent/snapshot)
      // ======================================================================
      server.middlewares.use('/api/agent/snapshot', async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { error: 'Method Not Allowed' });
          return;
        }
        try {
          const body = await readJsonBody(req);
          const client = await ensureConnectedClient();
          const jobId = `snap-${Date.now()}-${Math.floor(Math.random() * 9999)}`;
          const waitPromise = createJobPromise(jobId, 20000);

          const validPasses = new Set([
            'clay',
            'depth',
            'normal',
            'lineart',
            'skeleton',
          ]);
          const reqPass = validPasses.has(String(body.pass))
            ? String(body.pass)
            : 'clay';

          sendSseEvent(client, 'agent_render', {
            jobId,
            kind: 'snapshot',
            timeSec: Number(body.timeSec ?? 0),
            pass: reqPass,
            shotName: String(body.shotName ?? 'zion_preview'),
            outputDir: body.outputDir ? String(body.outputDir) : undefined,
            actorProxy:
              body.actorProxy === 'capsule' || body.actorProxy === 'none'
                ? body.actorProxy
                : 'full',
          });

          const done = await waitPromise;
          sendJson(res, 200, {
            ok: true,
            ...(done.result as Record<string, unknown>),
          });
        } catch (err) {
          sendJson(res, 500, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      });

      // ======================================================================
      // 7. AGENT AUTONOMOUS MP4 VIDEO RENDER (POST /api/agent/render-mp4)
      // ======================================================================
      server.middlewares.use('/api/agent/render-mp4', async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { error: 'Method Not Allowed' });
          return;
        }
        try {
          const body = await readJsonBody(req);
          const client = await ensureConnectedClient();
          const jobId = `mp4-${Date.now()}-${Math.floor(Math.random() * 9999)}`;
          const waitPromise = createJobPromise(jobId, 90000);

          const validPasses = new Set([
            'clay',
            'depth',
            'normal',
            'lineart',
            'skeleton',
          ]);
          const reqPass = validPasses.has(String(body.pass))
            ? String(body.pass)
            : 'clay';

          sendSseEvent(client, 'agent_render', {
            jobId,
            kind: 'mp4',
            fps: Number(body.fps) === 30 ? 30 : 24,
            pass: reqPass,
            resolution: body.resolution === '1080p' ? '1080p' : '720p',
            shotName: String(body.shotName ?? 'zion_agent_shot'),
            outputDir: body.outputDir ? String(body.outputDir) : undefined,
            actorProxy:
              body.actorProxy === 'capsule' || body.actorProxy === 'none'
                ? body.actorProxy
                : 'full',
            skipSidecar: body.skipSidecar === true,
            suppressDownload: true,
          });

          const done = await waitPromise;
          sendJson(res, 200, {
            ok: true,
            ...(done.result as Record<string, unknown>),
          });
        } catch (err) {
          sendJson(res, 500, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      });

      // ======================================================================
      // 7B. v3 CLOSED-LOOP 3D RAYCAST & 180°-AXIS SHOT VERIFIER (/api/agent/verify-shot)
      // ======================================================================
      server.middlewares.use('/api/agent/verify-shot', async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { error: 'Method Not Allowed' });
          return;
        }
        try {
          const body = await readJsonBody(req);
          const client = await ensureConnectedClient();
          const jobId = `verify-${Date.now()}-${Math.floor(Math.random() * 9999)}`;
          const waitPromise = createJobPromise(jobId, 20000);

          sendSseEvent(client, 'agent_render', {
            jobId,
            kind: 'verify',
            sampleCount:
              body.sampleCount !== undefined ? Number(body.sampleCount) : 9,
            previousShotAxisSign:
              typeof body.previousShotAxisSign === 'number'
                ? body.previousShotAxisSign
                : null,
            guidance:
              body.guidance === 'camera' ||
              body.guidance === 'blocking' ||
              body.guidance === 'full'
                ? body.guidance
                : undefined,
          });

          const done = await waitPromise;
          sendJson(res, 200, {
            ok: true,
            report: done.result,
          });
        } catch (err) {
          sendJson(res, 500, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      });

      // ======================================================================
      // 7C. v3 MULTI-PASS AI CONTROL PACK EXPORTER (/api/agent/render-control-pack)
      // ======================================================================
      server.middlewares.use('/api/agent/render-control-pack', async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { error: 'Method Not Allowed' });
          return;
        }
        try {
          const body = await readJsonBody(req);
          const client = await ensureConnectedClient();
          const jobId = `pack-${Date.now()}-${Math.floor(Math.random() * 9999)}`;
          const waitPromise = createJobPromise(jobId, 240000);

          const validPasses = new Set([
            'clay',
            'depth',
            'normal',
            'lineart',
            'skeleton',
          ]);
          const requestedPasses = Array.isArray(body.passes)
            ? body.passes
                .map((p) => String(p))
                .filter((p) => validPasses.has(p))
            : ['clay', 'depth', 'skeleton'];

          sendSseEvent(client, 'agent_render', {
            jobId,
            kind: 'control_pack',
            fps: Number(body.fps) === 30 ? 30 : 24,
            passes: requestedPasses.length > 0 ? requestedPasses : ['clay', 'depth'],
            resolution: body.resolution === '1080p' ? '1080p' : '720p',
            shotName: String(body.shotName ?? 'zion_control_pack'),
            outputDir: body.outputDir ? String(body.outputDir) : undefined,
            exportFirstLastFrames: body.exportFirstLastFrames !== false,
            exportCameraJson: body.exportCameraJson !== false,
            guidance:
              body.guidance === 'camera' ||
              body.guidance === 'blocking' ||
              body.guidance === 'full'
                ? body.guidance
                : undefined,
            actorProxy:
              body.actorProxy === 'capsule' || body.actorProxy === 'none'
                ? body.actorProxy
                : 'full',
            passActorProxy:
              body.passActorProxy && typeof body.passActorProxy === 'object'
                ? body.passActorProxy
                : undefined,
            skipSidecar: body.skipSidecar === true,
            customPromptPrefix:
              typeof body.generationPrompt === 'string'
                ? body.generationPrompt
                : undefined,
          });

          const done = await waitPromise;
          sendJson(res, 200, {
            ok: true,
            ...(done.result as Record<string, unknown>),
          });
        } catch (err) {
          sendJson(res, 500, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      });

      // ======================================================================
      // 7D. v3 SAVE CONTROL-PACK PNG GUIDES & CAMERA EXTRINSICS JSON (/api/export-control-files)
      // ======================================================================
      server.middlewares.use('/api/export-control-files', async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { error: 'Method Not Allowed' });
          return;
        }
        try {
          const body = await readJsonBody(req);
          const rawName = String(body.shotName ?? 'zion_shot')
            .replace(/[^a-zA-Z0-9_-]/g, '_')
            .slice(0, 64);
          const targetDir = body.outputDir
            ? path.resolve(String(body.outputDir))
            : path.resolve(process.cwd(), 'exports');
          fs.mkdirSync(targetDir, { recursive: true });

          const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
          let firstFramePngPath: string | null = null;
          let lastFramePngPath: string | null = null;
          let cameraJsonPath: string | null = null;

          if (typeof body.firstFramePngB64 === 'string' && body.firstFramePngB64) {
            firstFramePngPath = path.join(
              targetDir,
              `${rawName}_first_frame_${stamp}.png`
            );
            fs.writeFileSync(
              firstFramePngPath,
              Buffer.from(body.firstFramePngB64, 'base64')
            );
          }

          if (typeof body.lastFramePngB64 === 'string' && body.lastFramePngB64) {
            lastFramePngPath = path.join(
              targetDir,
              `${rawName}_last_frame_${stamp}.png`
            );
            fs.writeFileSync(
              lastFramePngPath,
              Buffer.from(body.lastFramePngB64, 'base64')
            );
          }

          if (body.cameraData && typeof body.cameraData === 'object') {
            cameraJsonPath = path.join(
              targetDir,
              `${rawName}_camera_data_${stamp}.json`
            );
            fs.writeFileSync(
              cameraJsonPath,
              JSON.stringify(body.cameraData, null, 2) + '\n',
              'utf8'
            );
          }

          sendJson(res, 200, {
            ok: true,
            firstFramePngPath,
            lastFramePngPath,
            cameraJsonPath,
          });
        } catch (err) {
          sendJson(res, 500, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      });

      // ======================================================================
      // 7E. v3/v4.1 MULTI-SHOT SCENE ANIMATIC CONCATENATOR (/api/agent/concat-animatic)
      // ======================================================================
      server.middlewares.use('/api/agent/concat-animatic', async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { error: 'Method Not Allowed' });
          return;
        }
        try {
          const body = await readJsonBody(req);
          const rawSegments: Array<{
            mp4Path: string;
            shotName?: string;
            guidance?: string;
          }> = Array.isArray(body.segments)
            ? body.segments.map((s: Record<string, unknown>) => ({
                mp4Path: path.resolve(String(s.mp4Path || '')),
                shotName: typeof s.shotName === 'string' ? s.shotName : undefined,
                guidance: typeof s.guidance === 'string' ? s.guidance : undefined,
              }))
            : Array.isArray(body.mp4Paths)
              ? body.mp4Paths.map((p: unknown) => ({
                  mp4Path: path.resolve(String(p)),
                }))
              : [];

          const validSegments = rawSegments.filter(
            (s) => s.mp4Path && fs.existsSync(s.mp4Path)
          );
          if (validSegments.length === 0) {
            sendJson(res, 400, {
              ok: false,
              error: 'No valid MP4 paths provided to concatenate',
            });
            return;
          }

          const isInsideBundleDir = (dir: string): boolean => {
            let cur = path.resolve(dir);
            for (let depth = 0; depth < 4; depth++) {
              if (
                fs.existsSync(path.join(cur, 'zion_clip.json')) ||
                fs.existsSync(path.join(cur, 'happywan_clip.json')) ||
                path.basename(cur) === 'references'
              ) {
                return true;
              }
              const parent = path.dirname(cur);
              if (parent === cur) break;
              cur = parent;
            }
            return false;
          };

          if (body.outputDir) {
            const requestedOut = path.resolve(String(body.outputDir));
            if (isInsideBundleDir(requestedOut)) {
              sendJson(res, 400, {
                ok: false,
                code: 'ANIMATIC_INSIDE_BUNDLE_FORBIDDEN',
                error: `Refusing to write _ANIMATIC.mp4 inside clip bundle folder "${requestedOut}" (animatics must never become generator references).`,
              });
              return;
            }
          }

          let targetDir = body.outputDir
            ? path.resolve(String(body.outputDir))
            : path.dirname(validSegments[0].mp4Path);
          while (isInsideBundleDir(targetDir)) {
            const parent = path.dirname(targetDir);
            if (parent === targetDir) break;
            targetDir = parent;
          }
          fs.mkdirSync(targetDir, { recursive: true });

          const animaticCodec: 'h264' | 'prores422' =
            body.codec === 'prores422' || body.animaticCodec === 'prores422'
              ? 'prores422'
              : 'h264';
          const outExt = animaticCodec === 'prores422' ? 'mov' : 'mp4';
          const rawSeqName = String(body.sequenceName ?? 'SCENE_ANIMATIC')
            .replace(/[^a-zA-Z0-9_-]/g, '_')
            .slice(0, 64);
          const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
          const outAnimaticPath = path.join(
            targetDir,
            `${rawSeqName}_ANIMATIC_${stamp}.${outExt}`
          );

          const tempCleanupFiles: string[] = [];

          try {
            const manifestSegments: Array<{
              videoPath: string;
              badgePngPath: string | null;
            }> = [];

            for (let idx = 0; idx < validSegments.length; idx++) {
              const seg = validSegments[idx];
              if (seg.guidance || seg.shotName) {
                const badgeLabel = [
                  seg.shotName || `SH${String(idx + 1).padStart(2, '0')}`,
                  seg.guidance ? `GUIDANCE: ${seg.guidance.toUpperCase()}` : '',
                ]
                  .filter(Boolean)
                  .join(' | ');
                const badgePngPath = path.join(
                  os.tmpdir(),
                  `zion-badge-${process.pid}-${Date.now()}-${idx}.png`
                );
                fs.writeFileSync(
                  badgePngPath,
                  renderHudBadgePngBuffer(badgeLabel, 2)
                );
                tempCleanupFiles.push(badgePngPath);
                manifestSegments.push({
                  videoPath: seg.mp4Path,
                  badgePngPath,
                });
              } else {
                manifestSegments.push({
                  videoPath: seg.mp4Path,
                  badgePngPath: null,
                });
              }
            }

            const concatManifestPath = path.join(
              os.tmpdir(),
              `zion-concat-${process.pid}-${Date.now()}.json`
            );
            tempCleanupFiles.push(concatManifestPath);
            fs.writeFileSync(
              concatManifestPath,
              JSON.stringify(
                {
                  fps: Number(body.fps) === 30 ? 30 : 24,
                  segments: manifestSegments,
                },
                null,
                2
              ),
              'utf8'
            );

            activeEncoderCount += 1;
            try {
              await runZionAvConcat({
                manifestPath: concatManifestPath,
                codec: animaticCodec,
                outputPath: outAnimaticPath,
              });
            } finally {
              activeEncoderCount = Math.max(0, activeEncoderCount - 1);
            }
          } finally {
            for (const tmp of tempCleanupFiles) {
              try {
                if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
              } catch {
                // ignore
              }
            }
          }

          const stat = fs.statSync(outAnimaticPath);
          sendJson(res, 200, {
            ok: true,
            animaticMp4Path: outAnimaticPath,
            codec: animaticCodec,
            shotCount: validSegments.length,
            bytes: stat.size,
          });
        } catch (err) {
          sendJson(res, 500, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      });

      // ======================================================================
      // 7F. v4 INLINE FRAME & WHOLE-SCENE CONTACT SHEET RENDERERS
      // ======================================================================
      server.middlewares.use('/api/agent/capture-inline-frame', async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { error: 'Method Not Allowed' });
          return;
        }
        try {
          const body = await readJsonBody(req);
          const client = await ensureConnectedClient();
          const jobId = `cell-${Date.now()}-${Math.floor(Math.random() * 9999)}`;
          const waitPromise = createJobPromise(jobId, 20000);

          sendSseEvent(client, 'agent_render', {
            jobId,
            kind: 'inline_frame',
            timeSec: Number(body.timeSec ?? 0),
            pass: body.pass ? String(body.pass) : 'clay',
          });

          const done = await waitPromise;
          sendJson(res, 200, {
            ok: true,
            ...(done.result as Record<string, unknown>),
          });
        } catch (err) {
          sendJson(res, 500, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      });

      server.middlewares.use('/api/agent/render-contact-sheet', async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { error: 'Method Not Allowed' });
          return;
        }
        try {
          const body = await readJsonBody(req);
          const client = await ensureConnectedClient();
          const jobId = `sheet-${Date.now()}-${Math.floor(Math.random() * 9999)}`;
          const waitPromise = createJobPromise(jobId, 45000);

          sendSseEvent(client, 'agent_render', {
            jobId,
            kind: 'contact_sheet',
            shotName: String(body.shotName ?? 'SCENE_REVIEW'),
            pass: body.pass ? String(body.pass) : 'clay',
            frameCount:
              body.frameCount !== undefined ? Number(body.frameCount) : 6,
            columns: body.columns !== undefined ? Number(body.columns) : undefined,
            outputDir: body.outputDir ? String(body.outputDir) : undefined,
            customCells: Array.isArray(body.customCells)
              ? body.customCells
              : undefined,
          });

          const done = await waitPromise;
          sendJson(res, 200, {
            ok: true,
            ...(done.result as Record<string, unknown>),
          });
        } catch (err) {
          sendJson(res, 500, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      });

      // ======================================================================
      // 7G. v4 SAVED SHOT-LIST INCREMENTAL RE-RENDER CACHE (/api/agent/shot-list-cache)
      // ======================================================================
      server.middlewares.use('/api/agent/shot-list-cache', async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { error: 'Method Not Allowed' });
          return;
        }
        try {
          const body = await readJsonBody(req);
          const rawSeq = String(body.sequenceName ?? 'SCENE')
            .replace(/[^a-zA-Z0-9_-]/g, '_')
            .slice(0, 64);
          const activeProjOut = (
            latestSyncedState?.activeProject as Record<string, unknown> | null
          )?.activeOutputDirAbs as string | undefined;
          const targetDir = body.outputDir
            ? path.resolve(String(body.outputDir))
            : activeProjOut
            ? path.resolve(activeProjOut)
            : path.resolve(process.cwd(), 'exports');
          fs.mkdirSync(targetDir, { recursive: true });

          const manifestPath = path.join(targetDir, `${rawSeq}.shotlist.json`);
          const action = String(body.action || 'check');

          if (action === 'check') {
            const canonicalPayload = canonicalizeShotSignatureForHash(
              body.shotSignaturePayload ?? {}
            );
            const hash = crypto
              .createHash('sha256')
              .update(canonicalPayload)
              .digest('hex')
              .slice(0, 24);
            // Also compute raw v4.0 JSON.stringify hash so un-rehashed 4.0 shotlists match seamlessly!
            const legacyRawHash = crypto
              .createHash('sha256')
              .update(JSON.stringify(body.shotSignaturePayload ?? {}))
              .digest('hex')
              .slice(0, 24);
            const shotName = String(body.shotName ?? '');

            let cachedEntry: Record<string, unknown> | null = null;
            if (fs.existsSync(manifestPath)) {
              try {
                const migratedManifest = openAndMigrateJsonFileOnDisk<{
                  shots?: Record<string, Record<string, unknown>>;
                }>(manifestPath, 'shotlist');
                const entry = migratedManifest.data.shots?.[shotName];
                if (entry) {
                  const legacyList = Array.isArray(entry.legacyHashes)
                    ? (entry.legacyHashes as string[])
                    : [];
                  const hashMatches =
                    entry.hash === hash ||
                    entry.hash === legacyRawHash ||
                    legacyList.includes(hash) ||
                    legacyList.includes(legacyRawHash);
                  if (hashMatches) {
                    const vids = (entry.videos || {}) as Record<
                      string,
                      string | null
                    >;
                    const vidValues = Object.values(vids).filter(
                      Boolean
                    ) as string[];
                    const allExist =
                      vidValues.length > 0 &&
                      vidValues.every((vp) => fs.existsSync(vp));
                    if (allExist) {
                      cachedEntry = entry;
                    }
                  }
                }
              } catch {
                cachedEntry = null;
              }
            }

            sendJson(res, 200, {
              ok: true,
              manifestPath,
              hash,
              hit: Boolean(cachedEntry),
              cachedEntry,
            });
            return;
          }

          if (action === 'save') {
            assertWritableSchemaDocument(manifestPath, 'shotlist');
            let existing: {
              schemaVersion: string;
              version: string;
              sequenceName: string;
              updatedAt: string;
              animaticMp4Path?: string | null;
              shots: Record<string, Record<string, unknown>>;
            } = {
              schemaVersion: CURRENT_SCHEMA_VERSION,
              version: CURRENT_SCHEMA_VERSION,
              sequenceName: rawSeq,
              updatedAt: new Date().toISOString(),
              shots: {},
            };
            if (fs.existsSync(manifestPath)) {
              try {
                const mig = openAndMigrateJsonFileOnDisk<typeof existing>(
                  manifestPath,
                  'shotlist'
                );
                existing = {
                  ...existing,
                  ...mig.data,
                  schemaVersion: CURRENT_SCHEMA_VERSION,
                  version: CURRENT_SCHEMA_VERSION,
                };
              } catch {
                // overwrite corrupt manifest
              }
            }
            existing.updatedAt = new Date().toISOString();
            if (body.animaticMp4Path !== undefined) {
              existing.animaticMp4Path = body.animaticMp4Path as string | null;
            }
            if (body.shotName && body.entry && typeof body.entry === 'object') {
              existing.shots[String(body.shotName)] = body.entry as Record<
                string,
                unknown
              >;
            }
            if (Array.isArray(body.orderedShotNames)) {
              existing = {
                ...existing,
                orderedShotNames: body.orderedShotNames,
              } as typeof existing;
            }
            fs.writeFileSync(
              manifestPath,
              JSON.stringify(existing, null, 2) + '\n',
              'utf8'
            );
            sendJson(res, 200, { ok: true, manifestPath });
            return;
          }

          sendJson(res, 400, { ok: false, error: `Unknown cache action: ${action}` });
        } catch (err) {
          sendJson(res, 500, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      });

      // ======================================================================
      // 7H. v4 ONE-EXPORT-PER-HAPPYWAN-CLIP BUNDLER (/api/agent/package-happywan-clip)
      //     (Bundles video passes + prompt.txt + first/last PNGs + reference images together!)
      // ======================================================================
      server.middlewares.use('/api/agent/package-happywan-clip', async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { error: 'Method Not Allowed' });
          return;
        }
        try {
          const body = await readJsonBody(req);
          const cleanShot = String(body.shotName ?? 'SH01_CLIP')
            .replace(/[^a-zA-Z0-9_-]/g, '_')
            .slice(0, 64);

          const activeProj = latestSyncedState?.activeProject as
            | { id?: string; activeOutputDirAbs?: string }
            | null
            | undefined;
          const baseOutDir = body.outputDir
            ? path.resolve(String(body.outputDir))
            : activeProj?.activeOutputDirAbs
            ? path.resolve(activeProj.activeOutputDirAbs)
            : path.resolve(process.cwd(), 'exports');

          const clipDir = path.join(baseOutDir, cleanShot);
          const refsDir = path.join(clipDir, 'references');
          fs.mkdirSync(refsDir, { recursive: true });

          const isSeedancePack = body.controlPack === 'seedance_omni';
          const packMode =
            body.packMode === 'camera_space' ||
            body.controlPack === 'camera_space' ||
            body.guidance === 'camera' ||
            body.guidance === 'blocking' ||
            (isSeedancePack && body.guidance !== 'full')
              ? 'camera_space'
              : 'happywan_clip_bundle';
          const guidanceLevel =
            body.guidance === 'camera' ||
            body.guidance === 'blocking' ||
            body.guidance === 'full'
              ? String(body.guidance)
              : packMode === 'camera_space'
                ? body.actorProxy === 'none'
                  ? 'camera'
                  : 'blocking'
                : 'full';
          const actorProxyMode =
            body.actorProxy === 'none' ||
            body.actorProxy === 'capsule' ||
            body.actorProxy === 'full'
              ? String(body.actorProxy)
              : packMode === 'camera_space'
                ? 'capsule'
                : 'full';

          // 1. Consolidate rendered video passes into clean deterministic filenames inside <shotName>/
          const rawVideos = (body.videos || {}) as Record<string, string | null>;
          const bundledVideos: Record<string, string> = {};
          const controlVideoHashes: Record<
            string,
            { mp4Sha256: string; rawFramesSha256: string | null }
          > = {};
          for (const [passKey, srcPath] of Object.entries(rawVideos)) {
            if (packMode === 'camera_space' && (passKey === 'clay' || passKey === 'skeleton')) {
              // Never bundle clay or skeleton MP4s into camera_space folders
              if (srcPath && fs.existsSync(srcPath)) {
                for (const p of [srcPath, `${srcPath}.rawframes.sha256`]) {
                  try {
                    if (fs.existsSync(p)) fs.unlinkSync(p);
                  } catch {
                    // ignore
                  }
                }
              }
              continue;
            }
            if (srcPath && fs.existsSync(srcPath)) {
              const rawHashSidecar = `${srcPath}.rawframes.sha256`;
              const rawFramesSha256 = fs.existsSync(rawHashSidecar)
                ? fs.readFileSync(rawHashSidecar, 'utf8').trim() || null
                : null;
              const destMp4 = path.join(clipDir, `control_${passKey}.mp4`);
              if (path.resolve(srcPath) !== path.resolve(destMp4)) {
                fs.renameSync(srcPath, destMp4);
              }
              const mp4Sha256 = crypto
                .createHash('sha256')
                .update(fs.readFileSync(destMp4))
                .digest('hex');
              controlVideoHashes[passKey] = { mp4Sha256, rawFramesSha256 };
              // Clean up sibling per-pass _prompt.txt / _scene.zion.json / .zion.json / .rawframes.sha256
              for (const extra of [
                srcPath.replace(/\.mp4$/i, '_prompt.txt'),
                srcPath.replace(/\.mp4$/i, '_scene.zion.json'),
                `${srcPath}.zion.json`,
                rawHashSidecar,
              ]) {
                if (fs.existsSync(extra)) {
                  try {
                    fs.unlinkSync(extra);
                  } catch {
                    // ignore
                  }
                }
              }
              bundledVideos[passKey] = destMp4;
            }
          }

          // 2. First/Last Frame PNGs:
          //    In camera_space (and camera/blocking guidance), NEVER include clay-rendered PNGs!
          //    Include first_frame.png / last_frame.png ONLY when user supplies firstFrameStillPath / lastFrameStillPath.
          let firstFramePath: string | null = null;
          let lastFramePath: string | null = null;
          let firstLastFrameSource: 'user_still' | 'clay_render' | 'omitted_no_user_still' =
            'omitted_no_user_still';

          const userFirstStill =
            typeof body.firstFrameStillPath === 'string' && body.firstFrameStillPath.trim()
              ? path.resolve(body.firstFrameStillPath.trim())
              : null;
          const userLastStill =
            typeof body.lastFrameStillPath === 'string' && body.lastFrameStillPath.trim()
              ? path.resolve(body.lastFrameStillPath.trim())
              : null;

          if (userFirstStill && fs.existsSync(userFirstStill)) {
            firstFramePath = path.join(clipDir, 'first_frame.png');
            fs.copyFileSync(userFirstStill, firstFramePath);
            firstLastFrameSource = 'user_still';
          } else if (
            packMode !== 'camera_space' &&
            typeof body.firstFramePngPath === 'string' &&
            fs.existsSync(body.firstFramePngPath)
          ) {
            firstFramePath = path.join(clipDir, 'first_frame.png');
            fs.renameSync(body.firstFramePngPath, firstFramePath);
            firstLastFrameSource = 'clay_render';
          }

          // Clean up unbundled clay firstFramePngPath if camera_space rejected it
          if (
            typeof body.firstFramePngPath === 'string' &&
            fs.existsSync(body.firstFramePngPath) &&
            (!firstFramePath || path.resolve(body.firstFramePngPath) !== path.resolve(firstFramePath))
          ) {
            try {
              fs.unlinkSync(body.firstFramePngPath);
            } catch {
              // ignore
            }
          }

          if (userLastStill && fs.existsSync(userLastStill)) {
            lastFramePath = path.join(clipDir, 'last_frame.png');
            fs.copyFileSync(userLastStill, lastFramePath);
            firstLastFrameSource = 'user_still';
          } else if (
            packMode !== 'camera_space' &&
            typeof body.lastFramePngPath === 'string' &&
            fs.existsSync(body.lastFramePngPath)
          ) {
            lastFramePath = path.join(clipDir, 'last_frame.png');
            fs.renameSync(body.lastFramePngPath, lastFramePath);
            if (firstLastFrameSource === 'omitted_no_user_still') {
              firstLastFrameSource = 'clay_render';
            }
          }

          if (
            typeof body.lastFramePngPath === 'string' &&
            fs.existsSync(body.lastFramePngPath) &&
            (!lastFramePath || path.resolve(body.lastFramePngPath) !== path.resolve(lastFramePath))
          ) {
            try {
              fs.unlinkSync(body.lastFramePngPath);
            } catch {
              // ignore
            }
          }

          let cameraJsonPath: string | null = null;
          if (
            typeof body.cameraJsonPath === 'string' &&
            fs.existsSync(body.cameraJsonPath)
          ) {
            cameraJsonPath = path.join(clipDir, 'camera_data.json');
            fs.renameSync(body.cameraJsonPath, cameraJsonPath);
          }

          // 3. Write structured 5-section M0.3 prompt.txt:
          //    CONTROL USE: -> SHOT: -> PERFORMANCE: -> SCENE: -> NEGATIVE:
          const syncedActors = Array.isArray(latestSyncedState?.actors)
            ? (latestSyncedState.actors as StageActorNode[])
            : [];
          const rawShotText =
            typeof body.shotText === 'string' && body.shotText.trim()
              ? body.shotText.trim()
              : typeof body.promptText === 'string' && body.promptText.trim()
                ? body.promptText
                    .replace(/^CONTROL USE:[^\n]*\n*/i, '')
                    .replace(/\n*PERFORMANCE:[\s\S]*$/i, '')
                    .replace(/^SHOT:\s*/i, '')
                    .trim()
                : 'Locked-off camera.';
          const rawPerfText =
            typeof body.performanceText === 'string' && body.performanceText.trim()
              ? body.performanceText.trim()
              : undefined;

          const finalPromptText = composeStructuredPromptTxt({
            guidance: guidanceLevel as ShotGuidanceLevel,
            shotText: rawShotText,
            performanceText: rawPerfText,
            actors: syncedActors,
            generationPrompt:
              typeof body.generationPrompt === 'string' ? body.generationPrompt : '',
            negativePrompt:
              typeof body.negativePrompt === 'string' ? body.negativePrompt : '',
          });
          const promptFilePath = path.join(clipDir, 'prompt.txt');
          fs.writeFileSync(promptFilePath, finalPromptText + '\n', 'utf8');

          // 4. Bundle Reference Images (explicit `referenceImages` + active project `01_Locations_&_Cast` vault!)
          const copiedRefs: string[] = [];
          const seenSrc = new Set<string>();
          const copyRefIfExists = (absSrc: string, prefix = '') => {
            const resolved = path.resolve(absSrc);
            if (seenSrc.has(resolved) || !fs.existsSync(resolved)) return;
            const ext = path.extname(resolved).toLowerCase();
            if (!['.png', '.jpg', '.jpeg', '.webp'].includes(ext)) return;
            seenSrc.add(resolved);
            const cleanBase = path.basename(resolved).replace(/[^a-zA-Z0-9._-]/g, '_');
            const destRef = path.join(
              refsDir,
              prefix ? `${prefix}_${cleanBase}` : cleanBase
            );
            fs.copyFileSync(resolved, destRef);
            copiedRefs.push(destRef);
          };

          if (Array.isArray(body.referenceImages)) {
            body.referenceImages.forEach((rp, idx) => {
              if (typeof rp === 'string' && rp.trim()) {
                copyRefIfExists(rp.trim(), `ref_${String(idx + 1).padStart(2, '0')}`);
              }
            });
          }

          // Auto-include active project's `01_Locations_&_Cast` reference images when available!
          if (activeProj?.id) {
            const vaultDir = path.resolve(
              resolveActiveProjectsRoot(),
              activeProj.id,
              '01_Locations_&_Cast'
            );
            if (fs.existsSync(vaultDir)) {
              for (const entry of fs.readdirSync(vaultDir)) {
                if (entry === 'NOT GOOD' || entry.startsWith('.')) continue;
                copyRefIfExists(path.join(vaultDir, entry), 'vault');
              }
            }
          }

          // 5. Persist editable 3D shot scene (`00_3D_Shots/<shotName>.zion.json` inside Projects + embedded `editableScene` in manifest!)
          const authorRole = body.author === 'human' ? 'human' : 'agent';
          const incomingSceneObj =
            body.sceneData && typeof body.sceneData === 'object'
              ? (body.sceneData as Record<string, unknown>)
              : {};
          const builtEditableScene = buildEditableSceneFromSyncedState(
            latestSyncedState,
            {
              ...(incomingSceneObj as Partial<import('../src/types/project').SavedShotSceneSidecar>),
              shotName: cleanShot,
              guidance: guidanceLevel as ShotGuidanceLevel,
              actorProxy: actorProxyMode as import('../src/types/stage').ActorProxyMode,
              controlPack: String(body.controlPack || packMode),
              generationPrompt:
                typeof body.generationPrompt === 'string'
                  ? body.generationPrompt
                  : undefined,
              negativePrompt:
                typeof body.negativePrompt === 'string'
                  ? body.negativePrompt
                  : undefined,
              referenceImages: copiedRefs,
              lastEditedBy: authorRole,
            }
          );

          const persistedScene = persistEditableShotScene({
            binDirAbs: baseOutDir,
            shotName: cleanShot,
            sceneData: builtEditableScene,
            author: authorRole,
            promptText: finalPromptText,
            archiveExistingVideos: false,
          });

          // 6. Write ready-to-run manifest (`zion_clip.json` for camera_space, `happywan_clip.json` for full bundle)
          const manifestFileName =
            packMode === 'camera_space' ? 'zion_clip.json' : 'happywan_clip.json';
          const clipManifestPath = path.join(clipDir, manifestFileName);
          const framesNote =
            !firstFramePath && !lastFramePath
              ? 'first_frame.png and last_frame.png omitted: camera_space omits clay renders unless user stills (firstFrameStillPath / lastFrameStillPath) are supplied.'
              : firstLastFrameSource === 'user_still'
                ? 'Bundled user-supplied keyframe still(s).'
                : 'Bundled clay guide frame(s) for full body guidance.';
          const clipManifest = {
            schemaVersion: CURRENT_SCHEMA_VERSION,
            schema: 'zion.happywan_clip_bundle.v5',
            packMode,
            guidance: guidanceLevel,
            actorProxy: actorProxyMode,
            shotName: cleanShot,
            revision: persistedScene.revision,
            lastEditedBy: authorRole,
            sceneFilePath: persistedScene.sceneFilePath,
            clipDir,
            primaryMotionVideo:
              isSeedancePack && guidanceLevel === 'full'
                ? bundledVideos.clay ?? bundledVideos.depth ?? null
                : bundledVideos.depth ??
                  bundledVideos.skeleton ??
                  bundledVideos.clay ??
                  Object.values(bundledVideos)[0] ??
                  null,
            ...(isSeedancePack
              ? {
                  seedanceOmniSlots: {
                    video1:
                      guidanceLevel === 'full'
                        ? bundledVideos.clay ?? bundledVideos.depth ?? null
                        : bundledVideos.depth ?? null,
                    ...(guidanceLevel === 'full' && bundledVideos.depth
                      ? { video2: bundledVideos.depth }
                      : bundledVideos.lineart
                        ? { video2: bundledVideos.lineart }
                        : {}),
                    images: [
                      ...(firstFramePath ? [firstFramePath] : []),
                      ...(lastFramePath ? [lastFramePath] : []),
                      ...copiedRefs,
                    ].slice(0, 9),
                  },
                }
              : {}),
            controlVideos: bundledVideos,
            controlVideoHashes,
            videoEncoder: 'Apple AVFoundation / VideoToolbox (No GPL / No libx264)',
            promptPath: promptFilePath,
            prompt: finalPromptText,
            negativePrompt:
              typeof body.negativePrompt === 'string' ? body.negativePrompt : '',
            firstFramePngPath: firstFramePath,
            lastFramePngPath: lastFramePath,
            firstLastFrameSource,
            framesNote,
            cameraDataJsonPath: cameraJsonPath,
            referenceImages: copiedRefs,
            editableScene: persistedScene.finalScene,
          };
          fs.writeFileSync(
            clipManifestPath,
            JSON.stringify(clipManifest, null, 2) + '\n',
            'utf8'
          );

          sendJson(res, 200, {
            ok: true,
            ...clipManifest,
            manifestPath: clipManifestPath,
          });
        } catch (err) {
          sendJson(res, 500, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      });

      // ======================================================================
      // 8. SAVE SNAPSHOT JPEG TO DISK (/api/export-snapshot)
      // ======================================================================
      server.middlewares.use('/api/export-snapshot', async (req, res) => {
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end('Method Not Allowed');
          return;
        }
        try {
          const url = new URL(req.url ?? '/', 'http://127.0.0.1');
          const rawName = (url.searchParams.get('name') ?? 'zion_preview')
            .replace(/[^a-zA-Z0-9_-]/g, '_')
            .slice(0, 64);
          const pass = (url.searchParams.get('pass') ?? 'clay').replace(
            /[^a-z]/g,
            ''
          );
          const customDir = url.searchParams.get('outputDir');
          const targetDir = customDir
            ? path.resolve(customDir)
            : path.resolve(process.cwd(), 'exports');
          fs.mkdirSync(targetDir, { recursive: true });

          const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
          const outPath = path.join(targetDir, `${rawName}_${pass}_${stamp}.jpg`);
          const jpegBuf = await readRawBuffer(req);
          fs.writeFileSync(outPath, jpegBuf);

          sendJson(res, 200, {
            ok: true,
            imagePath: outPath,
            bytes: jpegBuf.byteLength,
          });
        } catch (err) {
          sendJson(res, 500, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      });

      // ======================================================================
      // 9. NATIVE APPLE AVFOUNDATION / VIDEOTOOLBOX ENCODER (/api/export-mp4)
      //    (Zero GPL / zero libx264; supports H.264 .mp4 and ProRes 422 .mov)
      // ======================================================================
      server.middlewares.use('/api/export-mp4', (req, res) => {
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end('Method Not Allowed');
          return;
        }

        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        const fps = Math.max(
          12,
          Math.min(60, Number(url.searchParams.get('fps') ?? '24'))
        );
        const rawName = (url.searchParams.get('name') ?? 'zion_shot')
          .replace(/[^a-zA-Z0-9_-]/g, '_')
          .slice(0, 64);
        const pass = (url.searchParams.get('pass') ?? 'clay').replace(
          /[^a-z]/g,
          ''
        );
        const codec: 'h264' | 'prores422' =
          url.searchParams.get('codec') === 'prores422' ? 'prores422' : 'h264';
        const outExt = codec === 'prores422' ? 'mov' : 'mp4';
        const mimeType = codec === 'prores422' ? 'video/quicktime' : 'video/mp4';
        const customDir = url.searchParams.get('outputDir');
        const promptB64 = req.headers['x-zion-prompt'] as string | undefined;

        const exportsDir = customDir
          ? path.resolve(customDir)
          : path.resolve(process.cwd(), 'exports');
        fs.mkdirSync(exportsDir, { recursive: true });

        const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        const baseFile = `${rawName}_${pass}_${fps}fps_${stamp}`;
        const outVideoPath = path.join(exportsDir, `${baseFile}.${outExt}`);
        const outTxtPath = path.join(exportsDir, `${baseFile}_prompt.txt`);

        let decodedPrompt = '';
        if (promptB64) {
          try {
            decodedPrompt = Buffer.from(promptB64, 'base64').toString('utf8');
            fs.writeFileSync(outTxtPath, decodedPrompt + '\n', 'utf8');
          } catch {
            // optional sidecar
          }
        }

        activeEncoderCount += 1;
        spawnZionAvEncodeFromStream({
          inputStream: req,
          fps,
          pass,
          codec,
          outputPath: outVideoPath,
        })
          .then((encResult) => {
            activeEncoderCount = Math.max(0, activeEncoderCount - 1);
            if (encResult.rawFramesSha256) {
              try {
                fs.writeFileSync(
                  `${outVideoPath}.rawframes.sha256`,
                  encResult.rawFramesSha256 + '\n',
                  'utf8'
                );
              } catch {
                // optional sidecar
              }
            }
            const videoBytes = fs.readFileSync(outVideoPath);
            const relDisplay = path.relative(process.cwd(), outVideoPath);
            res.statusCode = 200;
            res.setHeader('Content-Type', mimeType);
            res.setHeader(
              'X-Zion-Saved-Path',
              encodeURIComponent(
                relDisplay.startsWith('..') ? outVideoPath : relDisplay
              )
            );
            res.setHeader(
              'X-Zion-Abs-Mp4-Path',
              encodeURIComponent(outVideoPath)
            );
            res.setHeader(
              'X-Zion-Abs-Prompt-Path',
              encodeURIComponent(outTxtPath)
            );
            res.setHeader('X-Zion-Encoder', 'AVFoundation-VideoToolbox');
            if (encResult.rawFramesSha256) {
              res.setHeader(
                'X-Zion-Raw-Frames-Sha256',
                encResult.rawFramesSha256
              );
            }
            res.setHeader(
              'Content-Disposition',
              `attachment; filename="${baseFile}.${outExt}"`
            );
            res.end(videoBytes);
          })
          .catch((err) => {
            activeEncoderCount = Math.max(0, activeEncoderCount - 1);
            res.statusCode = 500;
            res.end(
              `AVFoundation encode failed: ${
                err instanceof Error ? err.message : String(err)
              }`
            );
          });
      });
    },
  };
}
