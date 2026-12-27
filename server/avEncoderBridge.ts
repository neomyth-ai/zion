import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * Resolves the native macOS `ZionAVEncoder` binary (Apple AVFoundation / VideoToolbox).
 * Searches:
 * 1. `ZION_AV_ENCODER_BIN` override
 * 2. Inside `Zion.app/Contents/MacOS/ZionAVEncoder` (relative to `Contents/Resources/app/server.mjs`)
 * 3. `<repo>/dist-server/ZionAVEncoder`
 * If running from source in dev mode and not yet compiled, compiles `macos/ZionAVEncoder.swift` once.
 */
export function resolveZionAvEncoderBinary(): string {
  const envOverride = process.env.ZION_AV_ENCODER_BIN;
  if (envOverride && fs.existsSync(envOverride)) {
    return path.resolve(envOverride);
  }

  if (process.platform === 'win32') {
    const winCandidates = [
      // Packaged Windows app: server.mjs is at <InstallDir>\resources\app\server.mjs -> ..\..\ZionAVEncoder.exe
      path.resolve(__dirname, '..', '..', 'ZionAVEncoder.exe'),
      path.resolve(__dirname, '..', 'ZionAVEncoder.exe'),
      path.resolve(__dirname, 'ZionAVEncoder.exe'),
      path.resolve(__dirname, '..', 'dist-server', 'ZionAVEncoder.exe'),
      path.resolve(process.cwd(), 'dist-server', 'ZionAVEncoder.exe'),
      path.resolve(
        __dirname,
        '..',
        'windows',
        'target',
        'x86_64-pc-windows-msvc',
        'release',
        'ZionAVEncoder.exe'
      ),
      path.resolve(
        __dirname,
        '..',
        'windows',
        'target',
        'aarch64-pc-windows-msvc',
        'release',
        'ZionAVEncoder.exe'
      ),
      path.resolve(__dirname, '..', 'windows', 'target', 'release', 'ZionAVEncoder.exe'),
      path.resolve(
        process.cwd(),
        'windows',
        'target',
        'x86_64-pc-windows-msvc',
        'release',
        'ZionAVEncoder.exe'
      ),
      path.resolve(
        process.cwd(),
        'windows',
        'target',
        'aarch64-pc-windows-msvc',
        'release',
        'ZionAVEncoder.exe'
      ),
      path.resolve(process.cwd(), 'windows', 'target', 'release', 'ZionAVEncoder.exe'),
      process.env.LOCALAPPDATA
        ? path.join(process.env.LOCALAPPDATA, 'Programs', 'Zion', 'ZionAVEncoder.exe')
        : '',
    ].filter(Boolean);

    for (const candidate of winCandidates) {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
    throw new Error(
      'ZionAVEncoder.exe binary not found (build windows/ target or set ZION_AV_ENCODER_BIN)'
    );
  }

  const candidates = [
    // Packaged macOS app: server.mjs is at Contents/Resources/app/server.mjs -> ../../MacOS/ZionAVEncoder
    path.resolve(__dirname, '..', '..', 'MacOS', 'ZionAVEncoder'),
    // Repo dist-server/server.mjs -> ./ZionAVEncoder
    path.resolve(__dirname, 'ZionAVEncoder'),
    // Dev mode Vite server/avEncoderBridge.ts -> ../dist-server/ZionAVEncoder
    path.resolve(__dirname, '..', 'dist-server', 'ZionAVEncoder'),
    path.resolve(process.cwd(), 'dist-server', 'ZionAVEncoder'),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  // On-demand compile in local source tree if swiftc + macos/ZionAVEncoder.swift exist
  const swiftSrcCandidates = [
    path.resolve(__dirname, '..', 'macos', 'ZionAVEncoder.swift'),
    path.resolve(process.cwd(), 'macos', 'ZionAVEncoder.swift'),
  ];
  const swiftSrc = swiftSrcCandidates.find((p) => fs.existsSync(p));
  if (swiftSrc && fs.existsSync('/usr/bin/swiftc')) {
    const outBin = path.resolve(path.dirname(swiftSrc), '..', 'dist-server', 'ZionAVEncoder');
    fs.mkdirSync(path.dirname(outBin), { recursive: true });
    execFileSync(
      '/usr/bin/swiftc',
      [
        '-O',
        '-target',
        'arm64-apple-macos13.0',
        swiftSrc,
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
        outBin,
      ],
      { stdio: 'pipe' }
    );
    return outBin;
  }

  throw new Error('ZionAVEncoder binary not found');
}

export interface AvEncodeResult {
  ok: boolean;
  encoder: string;
  codec: 'h264' | 'prores422';
  frames: number;
  fps: number;
  width: number;
  height: number;
  rawFramesSha256: string;
  outputPath: string;
}

export function getZionAvEncoderInfo(): Record<string, unknown> {
  const bin = resolveZionAvEncoderBinary();
  const out = execFileSync(bin, ['info'], { encoding: 'utf8' });
  return JSON.parse(out) as Record<string, unknown>;
}

export function movePathToMacOsTrash(targetAbsPath: string): {
  ok: boolean;
  originalPath: string;
  trashedPath: string;
  trashPath: string;
  method: string;
} {
  const bin = resolveZionAvEncoderBinary();
  const out = execFileSync(bin, ['trash', path.resolve(targetAbsPath)], {
    encoding: 'utf8',
  });
  return JSON.parse(out.trim());
}

export function spawnZionAvEncodeFromStream(params: {
  inputStream: NodeJS.ReadableStream;
  fps: number;
  pass: string;
  codec?: 'h264' | 'prores422';
  outputPath: string;
}): Promise<AvEncodeResult> {
  const bin = resolveZionAvEncoderBinary();
  const codec = params.codec === 'prores422' ? 'prores422' : 'h264';
  const args = [
    'encode',
    '--fps',
    String(params.fps),
    '--codec',
    codec,
    '--pass',
    params.pass || 'clay',
    '--output',
    params.outputPath,
  ];

  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => {
      stdout += d.toString('utf8');
    });
    child.stderr.on('data', (d) => {
      stderr += d.toString('utf8');
    });
    child.on('error', (err) => {
      reject(new Error(`ZionAVEncoder launch failed: ${err.message}`));
    });
    params.inputStream.pipe(child.stdin);
    child.on('close', (code) => {
      if (code !== 0 || !fs.existsSync(params.outputPath)) {
        reject(
          new Error(
            `ZionAVEncoder exited with code ${code}: ${(stderr || stdout).slice(-500)}`
          )
        );
        return;
      }
      try {
        const parsed = JSON.parse(stdout.trim()) as AvEncodeResult;
        resolve(parsed);
      } catch {
        resolve({
          ok: true,
          encoder: 'Apple AVFoundation / VideoToolbox',
          codec,
          frames: 0,
          fps: params.fps,
          width: 0,
          height: 0,
          rawFramesSha256: '',
          outputPath: params.outputPath,
        });
      }
    });
  });
}

export function runZionAvConcat(params: {
  manifestPath: string;
  codec?: 'h264' | 'prores422';
  outputPath: string;
}): Promise<{
  ok: boolean;
  codec: 'h264' | 'prores422';
  segments: number;
  frames: number;
  fps: number;
  width: number;
  height: number;
  outputPath: string;
}> {
  const bin = resolveZionAvEncoderBinary();
  const codec = params.codec === 'prores422' ? 'prores422' : 'h264';
  const args = [
    'concat',
    '--manifest',
    params.manifestPath,
    '--codec',
    codec,
    '--output',
    params.outputPath,
  ];

  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => {
      stdout += d.toString('utf8');
    });
    child.stderr.on('data', (d) => {
      stderr += d.toString('utf8');
    });
    child.on('error', (err) => {
      reject(new Error(`ZionAVEncoder concat launch failed: ${err.message}`));
    });
    child.on('close', (code) => {
      if (code !== 0 || !fs.existsSync(params.outputPath)) {
        reject(
          new Error(
            `ZionAVEncoder concat failed (${code}): ${(stderr || stdout).slice(-500)}`
          )
        );
        return;
      }
      try {
        resolve(JSON.parse(stdout.trim()));
      } catch (err) {
        reject(
          new Error(
            `Invalid JSON from ZionAVEncoder concat: ${
              err instanceof Error ? err.message : String(err)
            }`
          )
        );
      }
    });
  });
}
