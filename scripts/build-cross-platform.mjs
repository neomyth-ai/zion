#!/usr/bin/env node
/**
 * Cross-platform (macOS + Windows + Linux) build driver for Zion 4.2.0.
 * Eliminates POSIX-only `NODE_OPTIONS='...'` / `mkdir -p` shell syntax so `npm run build`
 * runs identically on macOS zsh and Windows PowerShell / cmd.exe.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);

const mode = process.argv[2] || 'all'; // 'all' | 'web' | 'server' | 'encoder'
const env = {
  ...process.env,
  NODE_OPTIONS: [process.env.NODE_OPTIONS || '', '--preserve-symlinks']
    .filter(Boolean)
    .join(' '),
};

function runNodeBin(pkgName, binRel, args) {
  const pkgJsonPath = require.resolve(`${pkgName}/package.json`, { paths: [ROOT] });
  const binPath = path.resolve(path.dirname(pkgJsonPath), binRel);
  const res = spawnSync(process.execPath, ['--preserve-symlinks', binPath, ...args], {
    cwd: ROOT,
    stdio: 'inherit',
    env,
  });
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
}

function buildNativeEncoderIfApplicable() {
  const distServer = path.join(ROOT, 'dist-server');
  fs.mkdirSync(distServer, { recursive: true });

  if (process.platform === 'darwin' && fs.existsSync('/usr/bin/swiftc')) {
    execFileSync(
      '/usr/bin/swiftc',
      [
        '-O',
        '-target',
        'arm64-apple-macos13.0',
        path.join(ROOT, 'macos', 'ZionAVEncoder.swift'),
        '-framework',
        'Foundation',
        '-framework',
        'AVFoundation',
        '-framework',
        'CoreMedia',
        '-framework',
        'CoreVideo',
        '-framework',
        'CoreGraphics',
        '-framework',
        'ImageIO',
        '-o',
        path.join(distServer, 'ZionAVEncoder'),
      ],
      { cwd: ROOT, stdio: 'inherit' }
    );
    return;
  }

  if (process.platform === 'win32') {
    const winCandidates = [
      path.join(ROOT, 'windows', 'target', 'x86_64-pc-windows-msvc', 'release', 'ZionAVEncoder.exe'),
      path.join(ROOT, 'windows', 'target', 'aarch64-pc-windows-msvc', 'release', 'ZionAVEncoder.exe'),
      path.join(ROOT, 'windows', 'target', 'release', 'ZionAVEncoder.exe'),
    ];
    const built = winCandidates.find((p) => fs.existsSync(p));
    if (built) {
      fs.copyFileSync(built, path.join(distServer, 'ZionAVEncoder.exe'));
    }
  }
}

function bundleStandaloneServer() {
  const distServer = path.join(ROOT, 'dist-server');
  fs.mkdirSync(distServer, { recursive: true });
  const esbuild = require('esbuild');
  esbuild.buildSync({
    absWorkingDir: ROOT,
    entryPoints: ['server/standaloneServer.ts'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    outfile: path.join(distServer, 'server.mjs'),
  });
}

if (mode === 'encoder') {
  buildNativeEncoderIfApplicable();
} else if (mode === 'server') {
  buildNativeEncoderIfApplicable();
  bundleStandaloneServer();
} else if (mode === 'web') {
  runNodeBin('typescript', 'bin/tsc', ['-b']);
  runNodeBin('vite', 'bin/vite.js', ['build']);
} else {
  runNodeBin('typescript', 'bin/tsc', ['-b']);
  runNodeBin('vite', 'bin/vite.js', ['build']);
  buildNativeEncoderIfApplicable();
  bundleStandaloneServer();
}
