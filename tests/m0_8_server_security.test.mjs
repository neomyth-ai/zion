#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

function rawHttpGet(port, urlPath, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: urlPath,
        method: 'GET',
        headers: {
          Host: headers.Host || `127.0.0.1:${port}`,
          ...headers,
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

const tempSupport = fs.mkdtempSync(path.join(os.tmpdir(), 'zion-m08-test-'));

// Occupy base port 18479 to prove automatic port fallback -> 18480!
const blocker = net.createServer();
await new Promise((resolve) => blocker.listen(18479, '127.0.0.1', resolve));

const serverProc = spawn('node', [path.join(REPO_ROOT, 'dist-server/server.mjs')], {
  cwd: REPO_ROOT,
  stdio: ['ignore', 'pipe', 'pipe'],
  env: {
    ...process.env,
    ZION_APP_SUPPORT_DIR: tempSupport,
    ZION_PROJECTS_DIR: path.join(tempSupport, 'Projects'),
    ZION_SKIP_KEYCHAIN: '1',
    ZION_PORT: '18479',
  },
});

try {
  // Wait for runtime.json to record fallback port
  const rtPath = path.join(tempSupport, 'runtime.json');
  const tokenPath = path.join(tempSupport, '.api_token');
  for (let i = 0; i < 40; i++) {
    if (fs.existsSync(rtPath) && fs.existsSync(tokenPath)) break;
    await new Promise((r) => setTimeout(r, 100));
  }

  const rt = JSON.parse(fs.readFileSync(rtPath, 'utf8'));
  const token = fs.readFileSync(tokenPath, 'utf8').trim();
  const boundPort = rt.activePort;

  assert.equal(boundPort, 18480, 'Expected automatic fallback from occupied 18479 to 18480');
  assert.ok(token.length >= 64, 'Expected 256-bit hex API token');

  // 1. Unauthenticated curl / GET without token -> 401
  const noAuth = await rawHttpGet(boundPort, '/api/agent/catalog');
  assert.equal(noAuth.status, 401, 'Request without token must get 401');

  // 2. Wrong token -> 401
  const badAuth = await rawHttpGet(boundPort, '/api/agent/catalog', {
    'X-Zion-Token': '0'.repeat(64),
  });
  assert.equal(badAuth.status, 401, 'Request with wrong token must get 401');

  // 3. Cross-origin web page -> 403 (even if token were guessed)
  const badOrigin = await rawHttpGet(boundPort, '/api/agent/catalog', {
    Origin: 'https://evil.example.com',
    'X-Zion-Token': token,
  });
  assert.equal(badOrigin.status, 403, 'Cross-origin request must get 403');

  // 4. DNS rebinding Host header -> 403
  const badHost = await rawHttpGet(boundPort, '/api/agent/catalog', {
    Host: `rebind.attacker.com:${boundPort}`,
    'X-Zion-Token': token,
  });
  assert.equal(badHost.status, 403, 'DNS-rebind Host header must get 403');

  // 5. Authorized request with valid token & localhost Host -> 200 OK & NO CORS wildcard
  const okRes = await rawHttpGet(boundPort, '/api/agent/catalog', {
    'X-Zion-Token': token,
  });
  assert.equal(okRes.status, 200, 'Valid token request must succeed with 200');
  assert.equal(
    okRes.headers['access-control-allow-origin'],
    undefined,
    'Must not emit Access-Control-Allow-Origin wildcard'
  );

  // 6. Boot URL `/?token=<token>` issues SameSite=Strict HttpOnly session cookie
  const bootRes = await rawHttpGet(boundPort, `/?token=${encodeURIComponent(token)}`);
  assert.equal(bootRes.status, 200);
  const setCookie = String(bootRes.headers['set-cookie'] || '');
  assert.ok(setCookie.includes('SameSite=Strict'), 'Expected SameSite=Strict session cookie');
  assert.ok(setCookie.includes('HttpOnly'), 'Expected HttpOnly session cookie');

  console.log('✅ M0.8 Local Server Security & Port Fallback tests PASSED!');
} finally {
  serverProc.kill('SIGTERM');
  if (serverProc.exitCode === null) {
    await new Promise((r) => {
      serverProc.once('exit', r);
      setTimeout(r, 1500);
    });
  }
  blocker.close();
  fs.rmSync(tempSupport, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 });
}
