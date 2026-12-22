import type {
  AspectRatio,
  CameraState,
  CharacterArchetype,
  CharacterPose,
  EnvironmentTopology,
  LightingPreset,
  PhotoStageConfig,
  PrimitiveKind,
  StageActorNode,
  StagePropNode,
} from '../types/stage';

export interface EnvironmentAnalysisResult {
  detectedAspect: AspectRatio;
  detectedLighting: LightingPreset;
  horizonRatio: number; // 0 = top of frame, 1 = bottom of frame
  suggestedFocalMm: number;
  matchedCamera: CameraState;
  clayWallTint: string;
  clayAccentTint: string;
  photoStage: PhotoStageConfig;
}

export interface CharacterAnalysisResult {
  suggestedName: string;
  archetype: CharacterArchetype;
  pose: CharacterPose;
  heightMeters: number;
  widthScale: number;
  clayTint: string;
  photoCutoutUrl: string; // clean background-removed full-color PNG
  silhouetteCutoutUrl: string; // clay-shaded cutout for 3D clay figurine mode
  cutoutAspect: number;
  thumbUrl: string;
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to decode uploaded image'));
    img.src = src;
  });
}

function rgbToMutedClayHex(
  r: number,
  g: number,
  b: number,
  lightnessBias = 0.65
): string {
  const lum = 0.299 * r + 0.587 * g + 0.114 * b;
  const satMix = 0.35;
  const cr = r * satMix + lum * (1 - satMix);
  const cg = g * satMix + lum * (1 - satMix);
  const cb = b * satMix + lum * (1 - satMix);

  const targetBase = 192;
  const fr = Math.round(
    Math.min(235, Math.max(75, cr * (1 - lightnessBias) + targetBase * lightnessBias))
  );
  const fg = Math.round(
    Math.min(
      230,
      Math.max(72, cg * (1 - lightnessBias) + (targetBase - 6) * lightnessBias)
    )
  );
  const fb = Math.round(
    Math.min(
      222,
      Math.max(68, cb * (1 - lightnessBias) + (targetBase - 14) * lightnessBias)
    )
  );

  return `#${[fr, fg, fb].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

function rgbToActorClayHex(r: number, g: number, b: number): string {
  const lum = 0.299 * r + 0.587 * g + 0.114 * b;
  const satMix = 0.65;
  let cr = r * satMix + lum * (1 - satMix);
  let cg = g * satMix + lum * (1 - satMix);
  let cb = b * satMix + lum * (1 - satMix);

  const avg = (cr + cg + cb) / 3 || 128;
  const targetAvg = Math.min(178, Math.max(115, avg));
  const scale = targetAvg / Math.max(1, avg);
  cr = Math.min(218, Math.max(65, cr * scale));
  cg = Math.min(208, Math.max(65, cg * scale));
  cb = Math.min(208, Math.max(65, cb * scale));

  return `#${[cr, cg, cb]
    .map((v) => Math.round(v).toString(16).padStart(2, '0'))
    .join('')}`;
}

/**
 * Converts ANY uploaded Environment Image into a true 3D Ray-Unprojected Photo-Depth Stage:
 * - Bottom ground/pathway unprojects onto a walkable 3D ground surface (y ~ 0, z = +2.5m .. -8.5m)
 * - Side foliage/walls wrap forward in 3D parallax
 * - Upper canopy/horizon curves smoothly upward with multi-scale relief depth
 * - Renders immediately as the user's ACTUAL uploaded location (toggleable between Photo 3D & Clay 3D!)
 */
export async function analyzeEnvironmentImage(
  imageUrl: string
): Promise<EnvironmentAnalysisResult> {
  const img = await loadImageElement(imageUrl);
  const imageAspect = img.naturalWidth / Math.max(1, img.naturalHeight);

  let detectedAspect: AspectRatio = '16:9';
  if (imageAspect < 0.85) detectedAspect = '9:16';
  else if (imageAspect > 2.05) detectedAspect = '2.39:1';

  const W = 128;
  const H = 128;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(img, 0, 0, W, H);
  const data = ctx.getImageData(0, 0, W, H).data;

  const gray = new Float32Array(W * H);
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const idx = (y * W + x) * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      gray[y * W + x] = 0.299 * r + 0.587 * g + 0.114 * b;
      sumR += r;
      sumG += g;
      sumB += b;
    }
  }

  const pxCount = W * H;
  const avgR = sumR / pxCount;
  const avgG = sumG / pxCount;
  const avgB = sumB / pxCount;
  const avgLum = (avgR + avgG + avgB) / 3;

  let detectedLighting: LightingPreset = 'daylight';
  if (avgLum < 82 || avgB > avgR + 14) {
    detectedLighting = 'moonlight';
  } else if (avgR > avgB + 22) {
    detectedLighting = 'golden';
  } else if (Math.abs(avgR - avgB) < 8 && avgLum > 148) {
    detectedLighting = 'studio';
  }

  const clayWallTint = rgbToMutedClayHex(avgR, avgG, avgB, 0.58);
  const clayAccentTint = rgbToMutedClayHex(
    avgR * 0.85,
    avgG * 0.85,
    avgB * 0.85,
    0.52
  );

  // Estimate horizon row (0.25 .. 0.62 from top)
  const rowHorizontalEnergy = new Float32Array(H);
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const gy = Math.abs(gray[(y + 1) * W + x] - gray[(y - 1) * W + x]);
      if (y > H * 0.2 && y < H * 0.68) {
        rowHorizontalEnergy[y] += gy;
      }
    }
  }

  let bestHorizonY = Math.floor(H * 0.42);
  let bestScore = -1;
  for (let y = Math.floor(H * 0.24); y <= Math.floor(H * 0.64); y++) {
    const smoothScore =
      rowHorizontalEnergy[y - 1] * 0.25 +
      rowHorizontalEnergy[y] * 0.5 +
      rowHorizontalEnergy[y + 1] * 0.25;
    if (smoothScore > bestScore) {
      bestScore = smoothScore;
      bestHorizonY = y;
    }
  }
  const horizonRatio = Math.min(0.62, Math.max(0.26, bestHorizonY / H));

  // Build smoothed local relief map (local contrast + foreground saturation/detail pushes closer)
  const reliefW = 128;
  const reliefH = 96;
  const reliefCanvas = document.createElement('canvas');
  reliefCanvas.width = reliefW;
  reliefCanvas.height = reliefH;
  const rCtx = reliefCanvas.getContext('2d')!;
  rCtx.filter = 'blur(3px)';
  rCtx.drawImage(img, 0, 0, reliefW, reliefH);
  const rImg = rCtx.getImageData(0, 0, reliefW, reliefH);

  for (let y = 0; y < reliefH; y++) {
    for (let x = 0; x < reliefW; x++) {
      const i = (y * reliefW + x) * 4;
      const r = rImg.data[i];
      const g = rImg.data[i + 1];
      const b = rImg.data[i + 2];
      // Foreground objects typically carry richer local saturation & mid-dark occlusion mass vs bright sky haze
      const maxC = Math.max(r, g, b);
      const minC = Math.min(r, g, b);
      const sat = maxC > 0 ? (maxC - minC) / maxC : 0;
      const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
      const closeness = Math.min(
        255,
        Math.max(0, Math.round(((1 - lum * 0.72) * 0.65 + sat * 0.35) * 255))
      );
      rImg.data[i] = closeness;
      rImg.data[i + 1] = closeness;
      rImg.data[i + 2] = closeness;
      rImg.data[i + 3] = 255;
    }
  }
  rCtx.putImageData(rImg, 0, 0);
  const heightMapUrl = reliefCanvas.toDataURL('image/png');

  const refFocalMm = 35;
  const refCamY = 1.55;
  const refCamZ = 5.2;

  const matchedCamera: CameraState = {
    position: [0, refCamY, refCamZ],
    yaw: 0,
    pitch: 0,
    roll: 0,
    focalLengthMm: refFocalMm,
    targetActorId: null,
  };

  const photoStage: PhotoStageConfig = {
    sourceImageUrl: imageUrl,
    heightMapUrl,
    visible: true,
    lookMode: 'photo',
    depthStrength: 1.0,
    horizonRatio,
    refFocalMm,
    refCamY,
    refCamZ,
    imageAspect:
      detectedAspect === '9:16'
        ? 9 / 16
        : detectedAspect === '2.39:1'
        ? 2.39
        : 16 / 9,
    clayTint: clayWallTint,
  };

  return {
    detectedAspect,
    detectedLighting,
    horizonRatio,
    suggestedFocalMm: refFocalMm,
    matchedCamera,
    clayWallTint,
    clayAccentTint,
    photoStage,
  };
}

export function buildModularPropsForTopology(
  topology: Exclude<EnvironmentTopology, 'auto' | 'photo_3d'>,
  wallTint: string,
  accentTint: string,
  leftWeight = 1.0,
  rightWeight = 1.0
): StagePropNode[] {
  const idPrefix = `custom-${topology}`;
  switch (topology) {
    case 'room':
      return [
        { id: `${idPrefix}-wall-l`, name: 'Left Chamber Wall', kind: 'wall', position: [-3.6, 0, -0.5], rotationY: 90, scale: [6.8, 3.5 * leftWeight, 0.28], tint: wallTint },
        { id: `${idPrefix}-wall-r`, name: 'Right Doorway Arch', kind: 'arch', position: [3.6, 0, -0.4], rotationY: 90, scale: [2.6, 3.2 * rightWeight, 0.35], tint: wallTint },
        { id: `${idPrefix}-back-l`, name: 'Rear Wall Left', kind: 'wall', position: [-2.3, 0, -3.8], rotationY: 0, scale: [2.6, 3.5, 0.28], tint: wallTint },
        { id: `${idPrefix}-back-r`, name: 'Rear Wall Right', kind: 'wall', position: [2.3, 0, -3.8], rotationY: 0, scale: [2.6, 3.5, 0.28], tint: wallTint },
        { id: `${idPrefix}-table`, name: 'Center Table', kind: 'table', position: [0, 0, -0.4], rotationY: 0, scale: [1.65, 0.76, 0.95], tint: accentTint },
        { id: `${idPrefix}-chair-a`, name: 'Chair A', kind: 'chair', position: [-1.1, 0, -0.4], rotationY: 90, scale: [1, 1, 1], tint: accentTint },
        { id: `${idPrefix}-chair-b`, name: 'Chair B', kind: 'chair', position: [1.1, 0, -0.4], rotationY: -90, scale: [1, 1, 1], tint: accentTint },
        { id: `${idPrefix}-lamp`, name: 'Practical Lamp', kind: 'lamp', position: [-2.8, 0, -2.9], rotationY: 0, scale: [1, 2.0, 1], tint: accentTint },
      ];

    case 'corridor':
      return [
        { id: `${idPrefix}-wl1`, name: 'Corridor Wall L1', kind: 'wall', position: [-2.3, 0, 1.8], rotationY: 90, scale: [5.5, 4.4 * leftWeight, 0.38], tint: wallTint },
        { id: `${idPrefix}-wl2`, name: 'Corridor Wall L2', kind: 'wall', position: [-2.2, 0, -3.8], rotationY: 90, scale: [5.5, 4.6, 0.38], tint: wallTint },
        { id: `${idPrefix}-wr1`, name: 'Corridor Wall R1', kind: 'wall', position: [2.3, 0, 1.8], rotationY: 90, scale: [5.5, 4.4 * rightWeight, 0.38], tint: wallTint },
        { id: `${idPrefix}-wr2`, name: 'Corridor Wall R2', kind: 'wall', position: [2.2, 0, -3.8], rotationY: 90, scale: [5.5, 4.6, 0.38], tint: wallTint },
        { id: `${idPrefix}-arch`, name: 'Portal Archway', kind: 'arch', position: [0, 0, -6.2], rotationY: 0, scale: [4.2, 4.2, 0.65], tint: accentTint },
        { id: `${idPrefix}-beam1`, name: 'Ceiling Beam Fore', kind: 'box', position: [0, 3.85, 0.8], rotationY: 0, scale: [4.5, 0.32, 0.42], tint: accentTint },
        { id: `${idPrefix}-beam2`, name: 'Ceiling Beam Mid', kind: 'box', position: [0, 3.85, -2.6], rotationY: 0, scale: [4.5, 0.32, 0.42], tint: accentTint },
      ];

    case 'exterior':
      return [
        { id: `${idPrefix}-rock-l`, name: 'Foreground Outcrop L', kind: 'rock', position: [-2.4, 0.65, 1.2], rotationY: 22, scale: [1.3, 1.3, 1.2], tint: accentTint },
        { id: `${idPrefix}-rock-r`, name: 'Outcrop R', kind: 'rock', position: [2.5, 0.55, -0.6], rotationY: -35, scale: [1.2, 1.1, 1.1], tint: accentTint },
      ];

    case 'colonnade':
    default:
      return [
        { id: `${idPrefix}-dais`, name: 'Stage Platform', kind: 'box', position: [0, 0.22, -1.8], rotationY: 0, scale: [5.8, 0.44, 4.0], tint: wallTint },
        { id: `${idPrefix}-stairs`, name: 'Front Steps', kind: 'stairs', position: [0, 0, 0.85], rotationY: 180, scale: [3.0, 0.44, 1.3], tint: accentTint },
        { id: `${idPrefix}-arch`, name: 'Hero Focal Arch', kind: 'arch', position: [0, 0.44, -3.6], rotationY: 0, scale: [3.6, 4.1, 0.75], tint: accentTint },
        { id: `${idPrefix}-pl1`, name: 'Pillar L1', kind: 'pillar', position: [-3.4, 0, 1.6], rotationY: 0, scale: [1.0, 3.9, 1.0], tint: wallTint },
        { id: `${idPrefix}-pr1`, name: 'Pillar R1', kind: 'pillar', position: [3.4, 0, 1.6], rotationY: 0, scale: [1.0, 3.9, 1.0], tint: wallTint },
      ];
  }
}

/**
 * Extracts a clean background-removed full-color Character Cutout PNG (using native PNG alpha
 * OR Border BFS Flood-Fill Matte Extraction for flat/studio JPGs so interior shirt/eye colors
 * are NEVER punched out!) PLUS a clay-shaded cutout for 3D Clay Figurine mode.
 */
export async function analyzeCharacterImage(
  imageUrl: string,
  rawFileName: string
): Promise<CharacterAnalysisResult> {
  const img = await loadImageElement(imageUrl);
  const maxDim = 512;
  const scale = Math.min(
    1,
    maxDim / Math.max(img.naturalWidth, img.naturalHeight, 1)
  );
  const W = Math.max(32, Math.round(img.naturalWidth * scale));
  const H = Math.max(32, Math.round(img.naturalHeight * scale));

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(img, 0, 0, W, H);
  const imgData = ctx.getImageData(0, 0, W, H);
  const d = imgData.data;

  // Detect native PNG transparency
  let transparentCount = 0;
  for (let i = 3; i < d.length; i += 16) {
    if (d[i] < 210) transparentCount++;
  }
  const hasNativeAlpha = transparentCount > (W * H) / 45;

  // mask[i] = 255 foreground, 0 background
  const mask = new Uint8Array(W * H);

  if (hasNativeAlpha) {
    for (let i = 0; i < W * H; i++) {
      mask[i] = d[i * 4 + 3] > 64 ? 255 : 0;
    }
  } else {
    // Border BFS Flood-Fill: starts from outer image perimeter and floods inward through
    // connected background pixels similar to border colors — protects interior character details!
    mask.fill(255);
    const visited = new Uint8Array(W * H);
    const queue = new Int32Array(W * H);
    let head = 0;
    let tail = 0;

    const samplePatch = (sx: number, sy: number) => {
      let r = 0,
        g = 0,
        b = 0,
        n = 0;
      for (let dy = 0; dy < 5; dy++) {
        for (let dx = 0; dx < 5; dx++) {
          const px = Math.min(W - 1, Math.max(0, sx + dx));
          const py = Math.min(H - 1, Math.max(0, sy + dy));
          const idx = (py * W + px) * 4;
          r += d[idx];
          g += d[idx + 1];
          b += d[idx + 2];
          n++;
        }
      }
      return [r / n, g / n, b / n];
    };

    const bgSeeds = [
      samplePatch(1, 1),
      samplePatch(W - 6, 1),
      samplePatch(1, H - 6),
      samplePatch(W - 6, H - 6),
      samplePatch(Math.floor(W / 2), 1),
    ];

    const matchesBgSeed = (pxIdx: number, tol: number) => {
      const r = d[pxIdx * 4];
      const g = d[pxIdx * 4 + 1];
      const b = d[pxIdx * 4 + 2];
      for (const [sr, sg, sb] of bgSeeds) {
        if (Math.hypot(r - sr, g - sg, b - sb) <= tol) return true;
      }
      return false;
    };

    const tryEnqueue = (x: number, y: number, refIdx?: number) => {
      if (x < 0 || x >= W || y < 0 || y >= H) return;
      const idx = y * W + x;
      if (visited[idx]) return;

      let ok = matchesBgSeed(idx, 46);
      if (!ok && refIdx !== undefined) {
        const dr = d[idx * 4] - d[refIdx * 4];
        const dg = d[idx * 4 + 1] - d[refIdx * 4 + 1];
        const db = d[idx * 4 + 2] - d[refIdx * 4 + 2];
        // Allow smooth gradient backdrops if step-to-step delta is tiny AND still somewhat near seed
        if (Math.hypot(dr, dg, db) < 12 && matchesBgSeed(idx, 72)) {
          ok = true;
        }
      }

      if (ok) {
        visited[idx] = 1;
        mask[idx] = 0;
        queue[tail++] = idx;
      }
    };

    for (let x = 0; x < W; x++) {
      tryEnqueue(x, 0);
      tryEnqueue(x, H - 1);
    }
    for (let y = 0; y < H; y++) {
      tryEnqueue(0, y);
      tryEnqueue(W - 1, y);
    }

    while (head < tail) {
      const curr = queue[head++];
      const cx = curr % W;
      const cy = Math.floor(curr / W);
      tryEnqueue(cx + 1, cy, curr);
      tryEnqueue(cx - 1, cy, curr);
      tryEnqueue(cx, cy + 1, curr);
      tryEnqueue(cx, cy - 1, curr);
    }
  }

  // Compute foreground bounding box & average costume color
  let minX = W;
  let maxX = 0;
  let minY = H;
  let maxY = 0;
  let fgSumR = 0;
  let fgSumG = 0;
  let fgSumB = 0;
  let fgCount = 0;

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const m = mask[y * W + x];
      if (m > 0) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        const idx = (y * W + x) * 4;
        fgSumR += d[idx];
        fgSumG += d[idx + 1];
        fgSumB += d[idx + 2];
        fgCount++;
      }
    }
  }

  // If photo had a complex non-uniform outdoor background where flood-fill removed <5%, keep clean full figure
  if (fgCount < 50 || maxX - minX < 10 || maxY - minY < 10) {
    minX = 0;
    maxX = W - 1;
    minY = 0;
    maxY = H - 1;
    mask.fill(255);
    fgCount = W * H;
  }

  const clayTint = rgbToActorClayHex(
    fgSumR / Math.max(1, fgCount),
    fgSumG / Math.max(1, fgCount),
    fgSumB / Math.max(1, fgCount)
  );
  const tintR = parseInt(clayTint.slice(1, 3), 16);
  const tintG = parseInt(clayTint.slice(3, 5), 16);
  const tintB = parseInt(clayTint.slice(5, 7), 16);

  const cropW = Math.max(16, maxX - minX + 1);
  const cropH = Math.max(16, maxY - minY + 1);
  const cutoutAspect = cropW / cropH;

  // Output 1: Full-Color Clean Photo Cutout PNG (with soft 1px anti-aliased edge)
  const photoCanvas = document.createElement('canvas');
  photoCanvas.width = cropW;
  photoCanvas.height = cropH;
  const pCtx = photoCanvas.getContext('2d')!;
  const pImg = pCtx.createImageData(cropW, cropH);

  // Output 2: Clay-Toned Cutout PNG for 3D Sculpted Clay Figurine mode
  const clayCanvas = document.createElement('canvas');
  clayCanvas.width = cropW;
  clayCanvas.height = cropH;
  const cCtx = clayCanvas.getContext('2d')!;
  const cImg = cCtx.createImageData(cropW, cropH);

  for (let cy = 0; cy < cropH; cy++) {
    for (let cx = 0; cx < cropW; cx++) {
      const sx = minX + cx;
      const sy = minY + cy;
      const m = mask[sy * W + sx];
      const dstIdx = (cy * cropW + cx) * 4;
      if (m === 0) {
        pImg.data[dstIdx + 3] = 0;
        cImg.data[dstIdx + 3] = 0;
        continue;
      }

      // Soften 1px silhouette boundary for crisp anti-aliased cutout edges
      let neighborBg = 0;
      if (sx > 0 && mask[sy * W + sx - 1] === 0) neighborBg++;
      if (sx < W - 1 && mask[sy * W + sx + 1] === 0) neighborBg++;
      if (sy > 0 && mask[(sy - 1) * W + sx] === 0) neighborBg++;
      if (sy < H - 1 && mask[(sy + 1) * W + sx] === 0) neighborBg++;

      const srcIdx = (sy * W + sx) * 4;
      const outAlpha = hasNativeAlpha
        ? d[srcIdx + 3]
        : neighborBg >= 2
        ? 185
        : 255;

      pImg.data[dstIdx] = d[srcIdx];
      pImg.data[dstIdx + 1] = d[srcIdx + 1];
      pImg.data[dstIdx + 2] = d[srcIdx + 2];
      pImg.data[dstIdx + 3] = outAlpha;

      const lum =
        (0.299 * d[srcIdx] + 0.587 * d[srcIdx + 1] + 0.114 * d[srcIdx + 2]) / 255;
      const shade = 0.42 + 0.78 * Math.pow(lum, 0.85);
      cImg.data[dstIdx] = Math.min(245, Math.round(tintR * shade));
      cImg.data[dstIdx + 1] = Math.min(240, Math.round(tintG * shade));
      cImg.data[dstIdx + 2] = Math.min(235, Math.round(tintB * shade));
      cImg.data[dstIdx + 3] = outAlpha;
    }
  }

  pCtx.putImageData(pImg, 0, 0);
  cCtx.putImageData(cImg, 0, 0);

  const photoCutoutUrl = photoCanvas.toDataURL('image/png');
  const silhouetteCutoutUrl = clayCanvas.toDataURL('image/png');

  let archetype: CharacterArchetype = 'hero';
  const pose: CharacterPose = cutoutAspect > 0.68 ? 'action' : 'standing';
  let heightMeters = 1.78;
  let widthScale = 1.0;

  const cleanName =
    rawFileName
      .replace(/\.[^.]+$/, '')
      .replace(/^LOCK_/i, '')
      .replace(/[_-]+/g, ' ')
      .trim()
      .slice(0, 24) || 'Character';

  const lowerName = cleanName.toLowerCase();
  if (
    lowerName.includes('child') ||
    lowerName.includes('youth') ||
    lowerName.includes('kid')
  ) {
    archetype = 'youth';
    heightMeters = 1.34;
    widthScale = 0.86;
  } else if (
    lowerName.includes('guard') ||
    lowerName.includes('heavy') ||
    lowerName.includes('demon')
  ) {
    archetype = 'guard';
    heightMeters = 1.95;
    widthScale = 1.15;
  }

  return {
    suggestedName: cleanName,
    archetype,
    pose,
    heightMeters,
    widthScale,
    clayTint,
    photoCutoutUrl,
    silhouetteCutoutUrl,
    cutoutAspect,
    thumbUrl: photoCutoutUrl,
  };
}

export async function parseStageWithGeminiVision(params: {
  apiKey: string;
  envImageUrl: string;
  charImageUrl?: string | null;
  fallbackWallTint: string;
}): Promise<{
  lighting: LightingPreset;
  focalLengthMm: number;
  cameraHeightM: number;
  cameraPitchDeg: number;
  props: StagePropNode[];
  actorPatch?: Partial<StageActorNode>;
}> {
  const toInlinePart = async (blobUrl: string) => {
    const resp = await fetch(blobUrl);
    const blob = await resp.blob();
    const mimeType = blob.type || 'image/jpeg';
    const b64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const res = String(reader.result || '');
        resolve(res.split(',')[1] || '');
      };
      reader.onerror = () => reject(new Error('Base64 read failed'));
      reader.readAsDataURL(blob);
    });
    return { inlineData: { mimeType, data: b64 } };
  };

  const parts: Array<Record<string, unknown>> = [
    {
      text: `You are a 3D film previz stage builder. Analyze the image (environment location) and reconstruct 3D modular clay occluder props in meters (ground is y=0, camera starts near z=+5.2 looking toward -Z).
Return STRICT JSON ONLY:
{
  "lighting": "daylight" | "golden" | "moonlight" | "studio",
  "focalLengthMm": number (18..85),
  "cameraHeightM": number (0.5..3.5),
  "cameraPitchDeg": number (-25..20),
  "props": [
    {
      "name": string,
      "kind": "wall" | "pillar" | "stairs" | "arch" | "box" | "table" | "chair" | "rock" | "lamp",
      "position": [x, y, z],
      "rotationY": number (-180..180),
      "scale": [width, height, depth]
    }
  ]
}`,
    },
    await toInlinePart(params.envImageUrl),
  ];

  if (params.charImageUrl) {
    parts.push(await toInlinePart(params.charImageUrl));
  }

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(
    params.apiKey.trim()
  )}`;

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts }],
      generationConfig: {
        responseMimeType: 'application/json',
        temperature: 0.2,
      },
    }),
  });

  if (!res.ok) {
    const errTxt = await res.text();
    throw new Error(`Gemini Vision HTTP ${res.status}: ${errTxt.slice(0, 180)}`);
  }

  const payload = await res.json();
  const rawText = payload?.candidates?.[0]?.content?.parts?.[0]?.text ?? '{}';
  const parsed = JSON.parse(rawText);

  const validKinds = new Set<PrimitiveKind>([
    'wall',
    'pillar',
    'stairs',
    'arch',
    'box',
    'table',
    'chair',
    'rock',
    'lamp',
  ]);

  const props: StagePropNode[] = Array.isArray(parsed.props)
    ? parsed.props.slice(0, 18).map((p: Record<string, unknown>, idx: number) => {
        const kind = validKinds.has(p.kind as PrimitiveKind)
          ? (p.kind as PrimitiveKind)
          : 'box';
        const pos = Array.isArray(p.position) ? p.position : [0, 0, -2];
        const sc = Array.isArray(p.scale) ? p.scale : [1, 1, 1];
        return {
          id: `ai-prop-${Date.now()}-${idx}`,
          name: String(p.name || `${kind} ${idx + 1}`),
          kind,
          position: [
            Number(pos[0]) || 0,
            Math.max(0, Number(pos[1]) || 0),
            Number(pos[2]) || 0,
          ],
          rotationY: Number(p.rotationY) || 0,
          scale: [
            Math.max(0.2, Number(sc[0]) || 1),
            Math.max(0.2, Number(sc[1]) || 1),
            Math.max(0.15, Number(sc[2]) || 1),
          ],
          tint: params.fallbackWallTint,
        };
      })
    : [];

  return {
    lighting: (['daylight', 'golden', 'moonlight', 'studio'].includes(
      parsed.lighting
    )
      ? parsed.lighting
      : 'daylight') as LightingPreset,
    focalLengthMm: Math.min(135, Math.max(16, Number(parsed.focalLengthMm) || 35)),
    cameraHeightM: Math.min(5, Math.max(0.3, Number(parsed.cameraHeightM) || 1.55)),
    cameraPitchDeg: Math.min(35, Math.max(-35, Number(parsed.cameraPitchDeg) || 0)),
    props,
  };
}
