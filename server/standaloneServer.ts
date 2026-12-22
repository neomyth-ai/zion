/**
 * ZION — Zero-Dependency Standalone Production HTTP/SSE/FFmpeg Server
 *
 * Bundled inside `Zion.app/Contents/Resources/app/server.mjs` so `/Applications/Zion.app`
 * boots in <15ms without Vite or `node_modules`, serving `dist/` + all `/api/projects/*`
 * and `/api/agent/*` endpoints on `http://127.0.0.1:5179`.
 */

import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { zionAgentBridgePlugin } from './agentBridgePlugin';
import { zionProjectManagerPlugin } from './projectManagerPlugin';
import {
  enforceLocalServerSecurity,
  getOrCreateZionApiToken,
  writeActiveRuntimeInfo,
} from './serverSecurity';
import {
  getZionAppSupportDir,
  readZionUserSettings,
  resolveActiveProjectsRoot,
} from './zionSettings';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PREFERRED_PORT = Number(
  process.env.ZION_PORT || readZionUserSettings().port || 5179
);
let activeBoundPort = PREFERRED_PORT;
const HOST = '127.0.0.1';
const serverApiToken = getOrCreateZionApiToken();

function resolveDataWorkspaceRoot(): {
  appSupportDir: string;
  settings: ReturnType<typeof readZionUserSettings>;
} {
  const settings = readZionUserSettings();
  if (settings.missingSavedRoot) {
    console.warn(
      `[Zion Startup] WARNING: Saved workspace root is missing on disk: ${settings.missingSavedRoot} (source: ${settings.source}) — refusing silent fallback.`
    );
  } else {
    resolveActiveProjectsRoot();
    console.log(
      `[Zion Startup] Resolved workspaceRoot: ${settings.workspaceRoot} | projectsRoot: ${settings.projectsRoot} (source: ${settings.source})`
    );
  }
  if (process.env.ZION_DATA_DIR && process.env.ZION_DATA_DIR.trim()) {
    const custom = path.resolve(process.env.ZION_DATA_DIR.trim());
    fs.mkdirSync(custom, { recursive: true });
    return { appSupportDir: custom, settings };
  }
  return { appSupportDir: getZionAppSupportDir(), settings };
}

const startupWorkspace = resolveDataWorkspaceRoot();
const dataRoot = startupWorkspace.appSupportDir;
process.chdir(dataRoot);

const bundledDist = path.resolve(__dirname, 'dist');
const parentRepoDist = path.resolve(__dirname, '..', 'dist');
const workspaceDist = path.resolve(dataRoot, 'dist');
const distDir = fs.existsSync(path.join(bundledDist, 'index.html'))
  ? bundledDist
  : fs.existsSync(path.join(parentRepoDist, 'index.html'))
    ? parentRepoDist
    : workspaceDist;

type ConnectHandler = (
  req: IncomingMessage,
  res: ServerResponse,
  next: (err?: unknown) => void
) => void;

const routes: Array<{ prefix: string; handler: ConnectHandler }> = [];

const fakeViteServer = {
  middlewares: {
    use(prefix: string, handler: ConnectHandler) {
      routes.push({ prefix, handler });
    },
  },
};

// Mount identical studio plugins used in dev mode
const pmPlugin = zionProjectManagerPlugin();
if (typeof pmPlugin.configureServer === 'function') {
  (pmPlugin.configureServer as unknown as (s: typeof fakeViteServer) => void)(
    fakeViteServer
  );
}

const agentPlugin = zionAgentBridgePlugin();
if (typeof agentPlugin.configureServer === 'function') {
  (agentPlugin.configureServer as unknown as (s: typeof fakeViteServer) => void)(
    fakeViteServer
  );
}

const STATIC_MIMES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function serveStaticDist(req: IncomingMessage, res: ServerResponse) {
  const parsed = new URL(req.url ?? '/', `http://${HOST}:${activeBoundPort}`);
  let rel = decodeURIComponent(parsed.pathname).replace(/^\/+/, '');
  if (!rel) rel = 'index.html';

  let candidate = path.resolve(distDir, rel);
  if (!candidate.startsWith(distDir)) {
    res.statusCode = 403;
    res.end('Forbidden');
    return;
  }

  if (!fs.existsSync(candidate) || fs.statSync(candidate).isDirectory()) {
    candidate = path.join(distDir, 'index.html');
  }

  if (!fs.existsSync(candidate)) {
    res.statusCode = 404;
    res.end('Zion frontend bundle not found');
    return;
  }

  const ext = path.extname(candidate).toLowerCase();
  const mime = STATIC_MIMES[ext] || 'application/octet-stream';
  const stat = fs.statSync(candidate);

  res.writeHead(200, {
    'Content-Type': mime,
    'Content-Length': stat.size,
    'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
  });
  fs.createReadStream(candidate).pipe(res);
}

const server = http.createServer((req, res) => {
  touchServerActivity();
  if (!enforceLocalServerSecurity(req, res, activeBoundPort)) {
    return;
  }
  const originalUrl = req.url ?? '/';
  const qIdx = originalUrl.indexOf('?');
  const pathname = qIdx === -1 ? originalUrl : originalUrl.slice(0, qIdx);
  const search = qIdx === -1 ? '' : originalUrl.slice(qIdx);

  let idx = 0;
  const dispatchNext = () => {
    while (idx < routes.length) {
      const route = routes[idx++];
      if (
        pathname === route.prefix ||
        pathname.startsWith(`${route.prefix}/`)
      ) {
        const strippedPath = pathname.slice(route.prefix.length) || '/';
        req.url = `${strippedPath}${search}`;
        route.handler(req, res, () => {
          req.url = originalUrl;
          dispatchNext();
        });
        return;
      }
    }
    req.url = originalUrl;
    serveStaticDist(req, res);
  };

  dispatchNext();
});

// Optional auto-idle shutdown when spawned headlessly by MCP/CLI (never when owned by open Zion.app window)
const AUTO_EXIT_IDLE_MS =
  process.env.ZION_AUTO_EXIT_IDLE === '1'
    ? Math.max(60_000, Number(process.env.ZION_IDLE_TIMEOUT_MS || 300_000))
    : 0;
let lastActivityAt = Date.now();
function touchServerActivity() {
  lastActivityAt = Date.now();
}

if (AUTO_EXIT_IDLE_MS > 0) {
  const idleWatchdog = setInterval(async () => {
    if (Date.now() - lastActivityAt < AUTO_EXIT_IDLE_MS) return;
    try {
      const r = await fetch(`http://${HOST}:${activeBoundPort}/api/agent/state`, {
        headers: { 'X-Zion-Token': serverApiToken },
        signal: AbortSignal.timeout(1200),
      });
      if (r.ok) {
        const st = (await r.json()) as {
          connectedBrowsers?: number;
          pendingJobsCount?: number;
        };
        if ((st.connectedBrowsers || 0) > 0 || (st.pendingJobsCount || 0) > 0) {
          lastActivityAt = Date.now();
          return;
        }
      }
    } catch {
      // proceed to shutdown
    }
    clearInterval(idleWatchdog);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 500).unref();
  }, 30_000);
  idleWatchdog.unref();
}

function listenWithAutoFallback(candidatePort: number, retriesLeft: number): void {
  const onError = (err: NodeJS.ErrnoException) => {
    server.removeListener('error', onError);
    if (err.code === 'EADDRINUSE' && retriesLeft > 0) {
      listenWithAutoFallback(candidatePort + 1, retriesLeft - 1);
      return;
    }
    console.error('[Zion Studio Server] Failed to bind port:', err);
    process.exit(1);
  };

  server.once('error', onError);
  server.listen(candidatePort, HOST, () => {
    server.removeListener('error', onError);
    activeBoundPort = candidatePort;
    process.env.ZION_BOUND_PORT = String(activeBoundPort);
    writeActiveRuntimeInfo(activeBoundPort);
    const liveSettings = readZionUserSettings();
    console.log(
      `[Zion Studio Server] Live at http://${HOST}:${activeBoundPort}/ (workspaceRoot: ${liveSettings.workspaceRoot}, source: ${liveSettings.source})`
    );
  });
}

listenWithAutoFallback(PREFERRED_PORT, 25);
