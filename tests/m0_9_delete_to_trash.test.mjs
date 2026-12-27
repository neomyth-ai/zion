#!/usr/bin/env node
/**
 * M0.9 — "Delete production" Moves Folder to macOS Trash Test
 *
 * Verifies:
 * 1. `zion_manage_projects` `delete_project` moves the production folder to macOS Trash
 *    (`FileManager.trashItem`) instead of permanently deleting it (`rmSync`), and returns
 *    the exact `trashPath` / `trashedPath`.
 * 2. Restoring the folder from `trashPath` back to `projectsRoot` allows the production
 *    to reopen 100% intact (all episodes, subfolders, takes, and metadata preserved).
 * 3. `ProjectHubScreen.tsx` modal explicitly informs the user that deletion moves to Trash.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const MCP_PATH = path.join(REPO_ROOT, 'mcp', 'zion-mcp-server.mjs');
const SERVER_BUNDLE = path.join(REPO_ROOT, 'dist-server', 'server.mjs');

function callMcpBatch(requests, envOverrides) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [MCP_PATH], {
      cwd: REPO_ROOT,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, ...envOverrides },
    });
    const responses = new Map();
    let buf = '';
    child.stdout.on('data', (d) => {
      buf += d.toString('utf8');
      let nl;
      while ((nl = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        try {
          const msg = JSON.parse(line);
          if (msg.id !== undefined) responses.set(msg.id, msg);
          if (responses.size >= requests.length) {
            child.kill('SIGTERM');
          }
        } catch {
          // ignore
        }
      }
    });
    child.on('error', reject);
    child.on('close', () => resolve(responses));
    for (const r of requests) {
      child.stdin.write(JSON.stringify(r) + '\n');
    }
  });
}

// Verify UI modal wording in ProjectHubScreen.tsx
const hubSource = fs.readFileSync(
  path.join(REPO_ROOT, 'src', 'components', 'ProjectHubScreen.tsx'),
  'utf8'
);
assert.ok(
  hubSource.includes('Move to Trash') && hubSource.includes('macOS Trash'),
  'ProjectHubScreen.tsx delete modal must explicitly say Move to Trash / macOS Trash'
);
assert.ok(
  !hubSource.includes('permanently remove this production folder'),
  'ProjectHubScreen.tsx must not claim permanent removal'
);

const tempSupport = fs.mkdtempSync(path.join(os.tmpdir(), 'zion-m09-support-'));
const tempProjectsRoot = path.join(tempSupport, 'Projects');
fs.mkdirSync(tempProjectsRoot, { recursive: true });
const testPort = 18599;

let observedTrashPath = null;

const serverProc = spawn(process.execPath, [SERVER_BUNDLE], {
  cwd: REPO_ROOT,
  stdio: ['ignore', 'pipe', 'pipe'],
  env: {
    ...process.env,
    ZION_APP_SUPPORT_DIR: tempSupport,
    ZION_PROJECTS_DIR: tempProjectsRoot,
    ZION_SKIP_KEYCHAIN: '1',
    ZION_PORT: String(testPort),
  },
});

try {
  const rtPath = path.join(tempSupport, 'runtime.json');
  for (let i = 0; i < 40; i++) {
    if (fs.existsSync(rtPath)) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  const rt = JSON.parse(fs.readFileSync(rtPath, 'utf8'));
  const env = {
    ZION_APP_SUPPORT_DIR: tempSupport,
    ZION_SKIP_KEYCHAIN: '1',
    ZION_PORT: String(rt.activePort),
  };

  // 1. Create a production + subfolder via MCP
  const uniqueTitle = `Trash Recovery Test ${Date.now()}`;
  const createMap = await callMcpBatch(
    [
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'zion_manage_projects',
          arguments: {
            action: 'create_project',
            name: uniqueTitle,
            description: 'Season 1 episodic test',
            aspectRatio: '9:16',
            template: 'microdrama',
            openInUi: false,
          },
        },
      },
    ],
    env
  );
  const created = JSON.parse(createMap.get(1).result.content[0].text);
  assert.equal(created.ok, true);
  const projectId = created.project.id;
  const origRootAbs = created.project.rootAbsPath;
  assert.ok(fs.existsSync(path.join(origRootAbs, 'project.json')));

  // Write a synthetic rendered take + prompt sidecar inside Episode 01
  const epDir = path.join(origRootAbs, '02_Episodes', 'Episode 01');
  fs.mkdirSync(epDir, { recursive: true });
  fs.writeFileSync(path.join(epDir, 'SH01_clay_24fps.mp4'), Buffer.from('fake-mp4-payload'));
  fs.writeFileSync(path.join(epDir, 'SH01_clay_24fps_prompt.txt'), 'SHOT: Locked-off.\n', 'utf8');

  // 2. Delete production via MCP (`delete_project`) -> must move to macOS Trash!
  const delMap = await callMcpBatch(
    [
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'zion_manage_projects',
          arguments: {
            action: 'delete_project',
            projectId,
          },
        },
      },
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'zion_manage_projects',
          arguments: {
            action: 'list_projects',
          },
        },
      },
    ],
    env
  );

  const delRes = JSON.parse(delMap.get(2).result.content[0].text);
  assert.equal(delRes.ok, true);
  assert.equal(delRes.movedToTrash, true);
  assert.ok(
    typeof delRes.trashPath === 'string' && delRes.trashPath.length > 0,
    `Expected MCP delete_project to return trashPath, got: ${JSON.stringify(delRes)}`
  );
  observedTrashPath = delRes.trashPath;

  // Original workspace folder is gone, and Trash folder exists intact!
  assert.equal(fs.existsSync(origRootAbs), false, 'Project must be removed from projectsRoot');
  assert.equal(fs.existsSync(observedTrashPath), true, `Expected folder in Trash at ${observedTrashPath}`);
  assert.equal(
    fs.existsSync(path.join(observedTrashPath, '02_Episodes', 'Episode 01', 'SH01_clay_24fps.mp4')),
    true,
    'Rendered take inside trashed production must remain intact'
  );

  const afterDelList = JSON.parse(delMap.get(3).result.content[0].text);
  assert.equal(
    afterDelList.projects.some((p) => p.id === projectId),
    false,
    'Trashed project must not appear in list_projects'
  );

  // 3. Restore production from macOS Trash back to projectsRoot ("Put Back") and verify it reopens intact!
  fs.renameSync(observedTrashPath, origRootAbs);
  observedTrashPath = null;

  const reopenMap = await callMcpBatch(
    [
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'zion_manage_projects',
          arguments: {
            action: 'get_project_tree',
            projectId,
          },
        },
      },
    ],
    env
  );
  const reopened = JSON.parse(reopenMap.get(4).result.content[0].text);
  assert.equal(reopened.ok, true);
  assert.equal(reopened.project.name, uniqueTitle);
  assert.equal(reopened.project.description, 'Season 1 episodic test');
  assert.equal(reopened.takes.length, 1);
  assert.equal(reopened.takes[0].baseName, 'SH01_clay_24fps');

  console.log(
    `PASS tests/m0_9_delete_to_trash.test.mjs — Production moved to macOS Trash (${delRes.trashPath}), restored intact with ${reopened.takes.length} take(s).`
  );
} finally {
  serverProc.kill('SIGTERM');
  if (serverProc.exitCode === null) {
    await new Promise((r) => {
      serverProc.once('exit', r);
      setTimeout(r, 1500);
    });
  }
  if (observedTrashPath && fs.existsSync(observedTrashPath)) {
    fs.rmSync(observedTrashPath, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 });
  }
  fs.rmSync(tempSupport, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 });
}
