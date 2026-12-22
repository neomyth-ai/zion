import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { getZionAppSupportDir } from './zionSettings';

const KEYCHAIN_SERVICE = 'ai.neomyth.zion';
const KEYCHAIN_ACCOUNT = 'local-api-token';

let cachedToken: string | null = null;

function getTokenMirrorPath(): string {
  return path.join(getZionAppSupportDir(), '.api_token');
}

function readTokenFromKeychain(): string | null {
  if (process.platform !== 'darwin' || process.env.ZION_SKIP_KEYCHAIN === '1') {
    return null;
  }
  try {
    const out = execFileSync(
      '/usr/bin/security',
      [
        'find-generic-password',
        '-s',
        KEYCHAIN_SERVICE,
        '-a',
        KEYCHAIN_ACCOUNT,
        '-w',
      ],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 }
    ).trim();
    return out.length >= 32 ? out : null;
  } catch {
    return null;
  }
}

function writeTokenToKeychain(token: string): void {
  if (process.platform !== 'darwin' || process.env.ZION_SKIP_KEYCHAIN === '1') {
    return;
  }
  try {
    execFileSync(
      '/usr/bin/security',
      [
        'add-generic-password',
        '-U',
        '-s',
        KEYCHAIN_SERVICE,
        '-a',
        KEYCHAIN_ACCOUNT,
        '-w',
        token,
      ],
      { stdio: 'ignore', timeout: 2500 }
    );
  } catch {
    // Non-fatal in headless CI environments without unlocked login keychain
  }
}

function writeTokenMirror(token: string): void {
  const file = getTokenMirrorPath();
  fs.writeFileSync(file, token + '\n', { encoding: 'utf8', mode: 0o600 });
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    // ignore
  }
}

export function getOrCreateZionApiToken(): string {
  if (process.env.ZION_API_TOKEN && process.env.ZION_API_TOKEN.trim().length >= 16) {
    return process.env.ZION_API_TOKEN.trim();
  }
  if (cachedToken) return cachedToken;

  const mirrorPath = getTokenMirrorPath();
  if (fs.existsSync(mirrorPath)) {
    try {
      const mirrored = fs.readFileSync(mirrorPath, 'utf8').trim();
      if (mirrored.length >= 32) {
        cachedToken = mirrored;
        return mirrored;
      }
    } catch {
      // fall through
    }
  }

  const kc = readTokenFromKeychain();
  if (kc) {
    cachedToken = kc;
    writeTokenMirror(kc);
    return kc;
  }

  const generated = crypto.randomBytes(32).toString('hex');
  writeTokenToKeychain(generated);
  writeTokenMirror(generated);
  cachedToken = generated;
  return generated;
}

export function constantTimeTokenMatches(
  candidate: string | null | undefined,
  expected: string
): boolean {
  if (!candidate || typeof candidate !== 'string') return false;
  const a = Buffer.from(candidate.trim(), 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  if (!cookieHeader) return {};
  const out: Record<string, string> = {};
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

/**
 * Enforces M0.8 Local Server Security:
 * 1. Host header must be `127.0.0.1:<port>` or `localhost:<port>` (blocks DNS rebinding).
 * 2. Origin header (when present) must match `http://127.0.0.1:<port>` or `http://localhost:<port>` (blocks cross-origin web pages; zero CORS wildcard).
 * 3. Every `/api/*` HTTP & SSE request requires the per-install API token (`X-Zion-Token`, `Authorization: Bearer`, `?token=`, or SameSite=Strict `zion_session` cookie).
 * 4. Visiting `/?token=<validToken>` from WKWebView or Headless Chrome sets an `HttpOnly; SameSite=Strict` session cookie for first-party `<img src>` / `<video src>` / `GLTFLoader` requests.
 */
export function enforceLocalServerSecurity(
  req: IncomingMessage,
  res: ServerResponse,
  boundPort: number
): boolean {
  const expectedToken = getOrCreateZionApiToken();
  const allowedHosts = new Set([
    `127.0.0.1:${boundPort}`,
    `localhost:${boundPort}`,
    ...(boundPort === 80 ? ['127.0.0.1', 'localhost'] : []),
  ]);

  const hostHeader = String(req.headers.host || '').trim().toLowerCase();
  if (!allowedHosts.has(hostHeader)) {
    res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(
      JSON.stringify({
        ok: false,
        code: 'INVALID_HOST',
        error: `Forbidden Host header "${hostHeader}". Only 127.0.0.1:${boundPort} or localhost:${boundPort} is permitted.`,
      })
    );
    return false;
  }

  const originHeader = req.headers.origin
    ? String(req.headers.origin).trim().toLowerCase()
    : '';
  if (originHeader && originHeader !== 'null') {
    const allowedOrigins = new Set([
      `http://127.0.0.1:${boundPort}`,
      `http://localhost:${boundPort}`,
    ]);
    if (!allowedOrigins.has(originHeader)) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          ok: false,
          code: 'FORBIDDEN_ORIGIN',
          error: `Cross-origin request from "${originHeader}" blocked.`,
        })
      );
      return false;
    }
  }

  const parsedUrl = new URL(req.url ?? '/', `http://127.0.0.1:${boundPort}`);
  const queryToken = parsedUrl.searchParams.get('token');

  // Bootstrap SameSite=Strict HttpOnly cookie when WKWebView / Headless Chrome launches `/?token=<token>`
  if (!parsedUrl.pathname.startsWith('/api/')) {
    if (queryToken && constantTimeTokenMatches(queryToken, expectedToken)) {
      res.setHeader(
        'Set-Cookie',
        `zion_session=${encodeURIComponent(expectedToken)}; Path=/; HttpOnly; SameSite=Strict`
      );
    }
    return true;
  }

  // All `/api/*` routes require valid token!
  const headerToken = req.headers['x-zion-token']
    ? String(req.headers['x-zion-token'])
    : null;
  const authHeader = req.headers.authorization
    ? String(req.headers.authorization)
    : '';
  const bearerToken = authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7).trim()
    : null;
  const cookies = parseCookies(req.headers.cookie);
  const cookieToken = cookies.zion_session || null;

  const isAuthorized =
    constantTimeTokenMatches(headerToken, expectedToken) ||
    constantTimeTokenMatches(bearerToken, expectedToken) ||
    constantTimeTokenMatches(queryToken, expectedToken) ||
    constantTimeTokenMatches(cookieToken, expectedToken);

  if (!isAuthorized) {
    res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(
      JSON.stringify({
        ok: false,
        code: 'UNAUTHORIZED',
        error: 'Missing or invalid Zion API token (X-Zion-Token required).',
      })
    );
    return false;
  }

  return true;
}

export function writeActiveRuntimeInfo(port: number): void {
  const rtPath = path.join(getZionAppSupportDir(), 'runtime.json');
  let existing: Record<string, unknown> = {};
  if (fs.existsSync(rtPath)) {
    try {
      existing = JSON.parse(fs.readFileSync(rtPath, 'utf8'));
    } catch {
      existing = {};
    }
  }
  const updated = {
    ...existing,
    activePort: port,
    baseUrl: `http://127.0.0.1:${port}`,
    pid: process.pid,
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(rtPath, JSON.stringify(updated, null, 2) + '\n', 'utf8');
}
