#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

// Sync docs/AGENT_GUIDE.md -> CLAUDE.md check & scan for hardcoded NeoMyth Drive paths
const filesToScan = [
  'server/standaloneServer.ts',
  'server/projectManagerPlugin.ts',
  'server/agentBridgePlugin.ts',
  'server/zionSettings.ts',
  'macos/ZionApp.swift',
  'mcp/zion-mcp-server.mjs',
  'cli/zion.mjs',
  'docs/AGENT_GUIDE.md',
  'CLAUDE.md',
  'SKILL.md',
];

for (const rel of filesToScan) {
  const txt = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
  assert.ok(
    !/GoogleDrive-[^/\s'"]+@gmail\.com/i.test(txt),
    `Hardcoded personal Google Drive path found in ${rel}`
  );
  assert.ok(
    !/\/Volumes\/[^/\s'"]+\/[^/\n'"]*Mac Mini/i.test(txt),
    `Hardcoded personal machine volume path found in ${rel}`
  );
}

// Verify MCP `zion://guide` resource & prompt in an isolated temp ZION_APP_SUPPORT_DIR
const tempAppSupport = fs.mkdtempSync(path.join(os.tmpdir(), 'zion-m07-test-'));

const mcp = spawn('node', [path.join(REPO_ROOT, 'mcp/zion-mcp-server.mjs')], {
  stdio: ['pipe', 'pipe', 'inherit'],
  env: {
    ...process.env,
    ZION_APP_SUPPORT_DIR: tempAppSupport,
  },
});

let buf = '';
const pending = new Map();
let nextId = 1;

mcp.stdout.on('data', (chunk) => {
  buf += chunk.toString('utf8');
  let nl;
  while ((nl = buf.indexOf('\n')) !== -1) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  }
});

function rpc(method, params = {}) {
  const id = nextId++;
  mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
}

try {
  const init = await rpc('initialize', { protocolVersion: '2024-11-05' });
  assert.ok(init.capabilities.resources, 'Expected MCP resources capability');
  assert.ok(init.capabilities.prompts, 'Expected MCP prompts capability');

  const resList = await rpc('resources/list');
  assert.ok(
    resList.resources.some((r) => r.uri === 'zion://guide'),
    'Expected zion://guide in resources/list'
  );

  const guideRes = await rpc('resources/read', { uri: 'zion://guide' });
  const guideText = guideRes.contents[0].text;
  assert.ok(guideText.includes('zion://guide'));
  assert.ok(
    !/GoogleDrive-[^/\s'"]+@gmail\.com/i.test(guideText),
    'Bundled zion://guide must not contain personal cloud storage paths'
  );

  const promptsList = await rpc('prompts/list');
  assert.ok(
    promptsList.prompts.some((p) => p.name === 'zion_director_guide'),
    'Expected zion_director_guide in prompts/list'
  );

  console.log('✅ M0.7 Portable Paths & MCP zion://guide tests PASSED!');
} finally {
  mcp.kill();
  if (mcp.exitCode === null) {
    await new Promise((r) => {
      mcp.once('exit', r);
      setTimeout(r, 1200);
    });
  }
  fs.rmSync(tempAppSupport, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 });
}
