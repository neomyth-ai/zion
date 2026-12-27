import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getZionAppSupportDir } from './zionSettings';

/**
 * Licence-Clean External Sculta Subprocess Bridge for Zion 4.1
 *
 * IMPORTANT LICENCE BOUNDARY (M0.6):
 * Sculta (`wrong-nebula/sculta`) is licensed under GPL-3.0-or-later.
 * Zion NEVER bundles, links, or embeds Sculta binaries, WASM, or source code inside `Zion.app`.
 * When the user has installed `sculta` (and optionally `sculta-cad` / `sculta-print`) on their
 * system PATH (`~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin`), Zion invokes the external
 * CLI executable in a separate OS process communicating strictly via `.glb` files on disk,
 * with content-addressed SHA-256 caching in `~/Library/Application Support/Zion/sculta-cache/`.
 */

const CONVERTIBLE_SCULTA_EXTS = new Set([
  '.sculta',
  '.fbx',
  '.obj',
  '.stl',
  '.3mf',
  '.ply',
  '.off',
  '.usda',
  '.usdz',
  '.dae',
  '.amf',
  '.x3d',
  '.wrl',
  '.vox',
  '.svg',
  '.dxf',
  '.blend',
  '.step',
  '.stp',
]);

function buildScultaSearchPath(): string {
  const extra =
    process.platform === 'win32'
      ? [
          path.join(os.homedir(), '.local', 'bin'),
          path.join(os.homedir(), '.cargo', 'bin'),
          process.env.LOCALAPPDATA
            ? path.join(process.env.LOCALAPPDATA, 'Programs', 'Sculta')
            : '',
        ].filter(Boolean)
      : [
          path.join(os.homedir(), '.local', 'bin'),
          '/opt/homebrew/bin',
          '/usr/local/bin',
          '/usr/bin',
          '/bin',
        ];
  return [...extra, process.env.PATH || ''].filter(Boolean).join(path.delimiter);
}

export function resolveExternalScultaBinary(
  toolName: 'sculta' | 'sculta-cad' | 'sculta-print' = 'sculta'
): string | null {
  if (toolName === 'sculta' && process.env.SCULTA_BIN?.trim()) {
    const custom = path.resolve(process.env.SCULTA_BIN.trim());
    if (fs.existsSync(custom)) return custom;
  }

  const exeName = process.platform === 'win32' ? `${toolName}.exe` : toolName;
  const candidates =
    process.platform === 'win32'
      ? [
          path.join(os.homedir(), '.local', 'bin', exeName),
          path.join(os.homedir(), '.cargo', 'bin', exeName),
          ...(process.env.LOCALAPPDATA
            ? [path.join(process.env.LOCALAPPDATA, 'Programs', 'Sculta', exeName)]
            : []),
          ...(process.env.PATH || '')
            .split(path.delimiter)
            .filter(Boolean)
            .map((dir) => path.join(dir, exeName)),
        ]
      : [
          path.join(os.homedir(), '.local', 'bin', exeName),
          path.join('/opt/homebrew/bin', exeName),
          path.join('/usr/local/bin', exeName),
        ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

export function getScultaCapabilities(): {
  available: boolean;
  version: string | null;
  cadAvailable: boolean;
  printAvailable: boolean;
  supportedInlineField: string;
  supportedConvertExtensions: string[];
} {
  const scultaBin = resolveExternalScultaBinary('sculta');
  let version: string | null = null;
  if (scultaBin) {
    try {
      version = execFileSync(scultaBin, ['--version'], {
        encoding: 'utf8',
        timeout: 2500,
      }).trim();
    } catch {
      version = null;
    }
  }
  return {
    available: Boolean(scultaBin && version),
    version,
    cadAvailable: Boolean(resolveExternalScultaBinary('sculta-cad')),
    printAvailable: Boolean(resolveExternalScultaBinary('sculta-print')),
    supportedInlineField: 'scultaCode',
    supportedConvertExtensions: ['.glb', '.gltf', ...CONVERTIBLE_SCULTA_EXTS],
  };
}

function getScultaCacheDir(): string {
  const dir = path.join(getZionAppSupportDir(), 'sculta-cache');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function compileScultaCodeToCachedGlb(params: {
  code: string;
  unit?: string;
  scene?: boolean;
  strict?: boolean;
}): {
  glbAbsPath: string;
  cached: boolean;
  observation: string;
} {
  const scultaBin = resolveExternalScultaBinary('sculta');
  if (!scultaBin) {
    throw new Error(
      'External `sculta` CLI not found on system (~/.local/bin/sculta or /opt/homebrew/bin/sculta). Install wrong-nebula/sculta to use inline `scultaCode`.'
    );
  }

  const trimmedCode = String(params.code ?? '').trim();
  if (!trimmedCode) {
    throw new Error('`scultaCode` cannot be empty');
  }

  const unit = typeof params.unit === 'string' && params.unit.trim() ? params.unit.trim() : '';
  const includeScene = params.scene !== false;
  const strictMode = params.strict !== false;

  const key = crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        v: 1,
        code: trimmedCode,
        unit,
        includeScene,
        strictMode,
      })
    )
    .digest('hex')
    .slice(0, 32);

  const cacheDir = getScultaCacheDir();
  const outGlb = path.join(cacheDir, `pipe_${key}.glb`);
  const outObs = path.join(cacheDir, `pipe_${key}.obs.txt`);

  if (fs.existsSync(outGlb) && fs.statSync(outGlb).size > 0) {
    const obs = fs.existsSync(outObs) ? fs.readFileSync(outObs, 'utf8').trim() : 'OK [cached]';
    return { glbAbsPath: outGlb, cached: true, observation: obs };
  }

  const tmpGlb = path.join(
    cacheDir,
    `tmp_${process.pid}_${Date.now()}_${Math.floor(Math.random() * 9999)}.glb`
  );
  const args = ['eval'];
  args.push(strictMode ? '--strict' : '--no-strict');
  args.push('--critique');
  if (includeScene) args.push('--scene');
  if (unit) args.push('--unit', unit);
  args.push('--out', tmpGlb, '-');

  const run = spawnSync(scultaBin, args, {
    input: trimmedCode,
    encoding: 'utf8',
    timeout: 30_000,
    windowsHide: true,
    env: {
      ...process.env,
      PATH: buildScultaSearchPath(),
    },
  });

  if (run.status !== 0 || !fs.existsSync(tmpGlb)) {
    try {
      if (fs.existsSync(tmpGlb)) fs.unlinkSync(tmpGlb);
    } catch {
      // ignore
    }
    const detail = `${run.stderr || ''}\n${run.stdout || ''}`.trim();
    throw new Error(
      `Sculta strict evaluation failed (exit ${run.status}): ${detail || 'no output'}`
    );
  }

  fs.renameSync(tmpGlb, outGlb);
  const observation = (run.stdout || '').trim();
  try {
    fs.writeFileSync(outObs, observation + '\n', 'utf8');
  } catch {
    // optional cache note
  }
  return { glbAbsPath: outGlb, cached: false, observation };
}

export function isScultaConvertibleExtension(filePath: string): boolean {
  const ext = path.extname(filePath).toLowerCase();
  return CONVERTIBLE_SCULTA_EXTS.has(ext);
}

export function convertExternal3dFileToCachedGlb(params: {
  filePath: string;
  extrudeDepth?: number;
  fromUnit?: string;
  fromUp?: string;
}): {
  glbAbsPath: string;
  converted: boolean;
  cached: boolean;
} {
  const absSrc = path.resolve(params.filePath.trim());
  if (!fs.existsSync(absSrc) || !fs.statSync(absSrc).isFile()) {
    throw new Error(`Referenced 3D file does not exist: ${absSrc}`);
  }

  const ext = path.extname(absSrc).toLowerCase();
  if (ext === '.glb' || ext === '.gltf') {
    return { glbAbsPath: absSrc, converted: false, cached: true };
  }

  if (!CONVERTIBLE_SCULTA_EXTS.has(ext)) {
    return { glbAbsPath: absSrc, converted: false, cached: false };
  }

  const stat = fs.statSync(absSrc);
  const fileBytes = fs.readFileSync(absSrc);
  const fileDigest = crypto.createHash('sha256').update(fileBytes).digest('hex').slice(0, 28);
  const optsDigest = crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        ext,
        size: stat.size,
        extrudeDepth: params.extrudeDepth ?? null,
        fromUnit: params.fromUnit ?? null,
        fromUp: params.fromUp ?? null,
      })
    )
    .digest('hex')
    .slice(0, 12);

  const cacheDir = getScultaCacheDir();
  const outGlb = path.join(cacheDir, `conv_${fileDigest}_${optsDigest}.glb`);
  if (fs.existsSync(outGlb) && fs.statSync(outGlb).size > 0) {
    return { glbAbsPath: outGlb, converted: true, cached: true };
  }

  const tmpGlb = path.join(
    cacheDir,
    `tmp_conv_${process.pid}_${Date.now()}_${Math.floor(Math.random() * 9999)}.glb`
  );
  const env = {
    ...process.env,
    PATH: buildScultaSearchPath(),
  };

  let run: ReturnType<typeof spawnSync>;
  if (ext === '.step' || ext === '.stp') {
    const cadBin = resolveExternalScultaBinary('sculta-cad');
    if (!cadBin) {
      throw new Error(
        'External `sculta-cad` binary is required to import .step/.stp CAD assemblies into Zion.'
      );
    }
    run = spawnSync(cadBin, ['convert', absSrc, '-o', tmpGlb], {
      encoding: 'utf8',
      timeout: 60_000,
      env,
    });
    if (run.status !== 0 || !fs.existsSync(tmpGlb)) {
      // Fallback to import-step when convert subcommand aliases differ
      run = spawnSync(cadBin, ['import-step', absSrc, '--out', tmpGlb], {
        encoding: 'utf8',
        timeout: 60_000,
        env,
      });
    }
  } else if (ext === '.sculta') {
    const scultaBin = resolveExternalScultaBinary('sculta');
    if (!scultaBin) {
      throw new Error('External `sculta` CLI is required to evaluate .sculta scripts.');
    }
    const args = ['eval', '--strict', '--scene'];
    if (params.fromUnit) args.push('--unit', params.fromUnit);
    args.push('--out', tmpGlb, absSrc);
    run = spawnSync(scultaBin, args, {
      encoding: 'utf8',
      timeout: 30_000,
      env,
    });
  } else {
    const scultaBin = resolveExternalScultaBinary('sculta');
    if (!scultaBin) {
      throw new Error(`External \`sculta\` CLI is required to convert ${ext} files into .glb.`);
    }
    const args = ['convert'];
    if (params.fromUnit) args.push('--from-unit', params.fromUnit);
    if (params.fromUp) args.push('--from-up', params.fromUp);
    if (
      (ext === '.svg' || ext === '.dxf') &&
      params.extrudeDepth !== undefined &&
      Number.isFinite(Number(params.extrudeDepth))
    ) {
      args.push('--extrude', String(Number(params.extrudeDepth)));
    } else if (ext === '.svg' || ext === '.dxf') {
      // Default 0.2m extrusion for 2D vector emblems/profiles dropped onto a 3D stage
      args.push('--extrude', '0.2');
    }
    args.push(absSrc, '-o', tmpGlb);
    run = spawnSync(scultaBin, args, {
      encoding: 'utf8',
      timeout: 60_000,
      env,
    });
  }

  if (run.status !== 0 || !fs.existsSync(tmpGlb)) {
    try {
      if (fs.existsSync(tmpGlb)) fs.unlinkSync(tmpGlb);
    } catch {
      // ignore
    }
    const detail = `${run.stderr || ''}\n${run.stdout || ''}`.trim();
    throw new Error(`Sculta conversion failed for ${absSrc} (exit ${run.status}): ${detail}`);
  }

  fs.renameSync(tmpGlb, outGlb);
  return { glbAbsPath: outGlb, converted: true, cached: false };
}
