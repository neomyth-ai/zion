#!/usr/bin/env node
/**
 * Cross-platform `zion --mcp` / `zion.exe --mcp` stdio JSON-RPC 2.0 transport verification.
 * Exercises the exact `child_process.spawn(..., ['--mcp'], { stdio: ['pipe', 'pipe', 'inherit'] })`
 * pipe transport used by Claude Desktop, Claude Code, Cursor, and Windsurf on Windows & macOS.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const cliPath = path.resolve(process.argv[2] || 'cli/zion.mjs');
assert.ok(fs.existsSync(cliPath), `CLI binary not found at ${cliPath}`);

const child = spawn(cliPath, ['--mcp'], {
  stdio: ['pipe', 'pipe', 'inherit'],
  env: {
    ...process.env,
    ZION_MCP_DEBUG: process.env.ZION_MCP_DEBUG || '1',
  },
});

let buf = '';
const got = [];

const timer = setTimeout(() => {
  console.error(`Timed out (15s) waiting for ${cliPath} --mcp`);
  try {
    child.kill();
  } catch {
    // ignore
  }
  process.exit(1);
}, 15000);

child.on('error', (err) => {
  clearTimeout(timer);
  console.error(`Failed spawning ${cliPath} --mcp:`, err);
  process.exit(1);
});

child.on('exit', (code) => {
  if (got.length < 3) {
    clearTimeout(timer);
    console.error(
      `${cliPath} --mcp exited prematurely (code=${code}) after ${got.length} message(s)`
    );
    process.exit(1);
  }
});

child.stdout.on('data', (chunk) => {
  buf += chunk.toString('utf8');
  let nl;
  while ((nl = buf.indexOf('\n')) !== -1) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    got.push(JSON.parse(line));
    if (got.length >= 3) {
      clearTimeout(timer);
      const initMsg = got.find((m) => m.id === 1);
      const toolsMsg = got.find((m) => m.id === 2);
      const pingMsg = got.find((m) => m.id === 3);
      assert.equal(initMsg?.result?.serverInfo?.name, 'zion-camera-lab');
      const count = toolsMsg?.result?.tools?.length || 0;
      assert.ok(count >= 11, `Expected >= 11 MCP tools, got ${count}`);
      assert.deepEqual(pingMsg?.result, {});
      console.log(
        `✅ Verified ${path.basename(cliPath)} --mcp exposes ${count} native tools over stdio!`
      );
      try {
        child.stdin.end();
      } catch {
        // ignore
      }
      setTimeout(() => {
        try {
          child.kill();
        } catch {
          // ignore
        }
        process.exit(0);
      }, 150);
    }
  }
});

child.stdin.write(
  JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2024-11-05' },
  }) + '\n'
);
child.stdin.write(
  JSON.stringify({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/list',
    params: {},
  }) + '\n'
);
child.stdin.write(
  JSON.stringify({
    jsonrpc: '2.0',
    id: 3,
    method: 'ping',
    params: {},
  }) + '\n'
);
