import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import type {
  ActorAimBone,
  CharacterArchetype,
  CharacterPose,
  HandIkTarget,
  LightingPreset,
  PhotoStageConfig,
  StageActorNode,
  StageAtmosphereConfig,
  StagePropNode,
} from '../types/stage';
import { focalLengthToVerticalFov } from './cameraPhysics';
import type { EvaluatedFacialState } from './actorMotion';
import {
  applyTwoBoneArmIK,
  evaluateGlbAnimationAtTime,
  getBaseObjectRotationDeg,
  resolveHandTargetWorldPoint,
} from './objectAnimation';
import {
  buildFireVfxPrimitive,
  buildLavaVfxPrimitive,
  buildPlanarMirrorPrimitive,
  buildSmokeVolumeVfxPrimitive,
} from './vfxAndLighting';

const ARCHETYPE_SPECS: Record<
  CharacterArchetype,
  { height: number; widthScale: number; headRatio: number }
> = {
  hero: { height: 1.8, widthScale: 1.0, headRatio: 1.0 },
  costar: { height: 1.7, widthScale: 0.94, headRatio: 0.98 },
  guard: { height: 1.96, widthScale: 1.2, headRatio: 0.96 },
  youth: { height: 1.32, widthScale: 0.85, headRatio: 1.12 },
};

let cachedClayBump: THREE.CanvasTexture | null = null;
let cachedGridTexture: THREE.CanvasTexture | null = null;

const asyncAssetListeners = new Set<() => void>();
export function onAsyncStageAssetLoaded(listener: () => void): () => void {
  asyncAssetListeners.add(listener);
  return () => {
    asyncAssetListeners.delete(listener);
  };
}
function notifyAsyncStageAssetLoaded(): void {
  for (const fn of asyncAssetListeners) {
    try {
      fn();
    } catch {
      // ignore listener errors
    }
  }
}

function disposeMaterialAndOwnedMaps(mat: THREE.Material | null | undefined): void {
  if (!mat || mat.userData?.isSharedCached) return;
  const rec = mat as unknown as Record<string, unknown>;
  for (const key of [
    'map',
    'alphaMap',
    'bumpMap',
    'normalMap',
    'roughnessMap',
    'metalnessMap',
    'emissiveMap',
    'aoMap',
  ]) {
    const tex = rec[key] as THREE.Texture | undefined;
    if (tex && tex.isTexture && !tex.userData?.isSharedCached) {
      tex.dispose();
    }
  }
  mat.dispose();
}

/**
 * Safely disposes all non-shared GPU BufferGeometries, Materials, Textures,
 * Reflector render targets, Light shadow maps, and AnimationMixers inside `group`
 * before clearing its children — preventing Metal GPU VRAM & JS heap leaks.
 */
export function disposeThreeGroupChildren(group: THREE.Object3D): void {
  for (const rootChild of group.children) {
    rootChild.traverse((obj) => {
      if (obj.userData?.glbMixer) {
        const mixer = obj.userData.glbMixer as THREE.AnimationMixer;
        try {
          mixer.stopAllAction();
          mixer.uncacheRoot(mixer.getRoot());
        } catch {
          // ignore
        }
        delete obj.userData.glbMixer;
      }

      // Planar Mirror (`Reflector`) owns a private offscreen WebGLRenderTarget!
      const maybeReflector = obj as unknown as {
        getRenderTarget?: () => THREE.WebGLRenderTarget | undefined;
        dispose?: () => void;
      };
      if (typeof maybeReflector.getRenderTarget === 'function') {
        maybeReflector.getRenderTarget()?.dispose();
        maybeReflector.dispose?.();
      }

      // Shadow-casting lights own an offscreen shadow.map WebGLRenderTarget!
      if ((obj as THREE.Light).isLight) {
        const shadowMap = (
          obj as THREE.DirectionalLight | THREE.SpotLight | THREE.PointLight
        ).shadow?.map;
        if (shadowMap) {
          shadowMap.dispose();
        }
      }

      const renderable = obj as THREE.Mesh;
      if (
        renderable.isMesh ||
        (obj as THREE.Line).isLine ||
        (obj as THREE.Points).isPoints
      ) {
        if (renderable.geometry && !renderable.geometry.userData?.isSharedCached) {
          renderable.geometry.dispose();
        }
        if (renderable.customDepthMaterial) {
          disposeMaterialAndOwnedMaps(renderable.customDepthMaterial);
        }
        if (Array.isArray(renderable.material)) {
          for (const m of renderable.material) disposeMaterialAndOwnedMaps(m);
        } else if (renderable.material) {
          disposeMaterialAndOwnedMaps(renderable.material);
        }
      }
    });
  }
  group.clear();
}

function getClayMicroTexture(): THREE.CanvasTexture {
  if (cachedClayBump) return cachedClayBump;
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, 128, 128);

  // Subtle sculptor clay grain + brushed tool strokes
  for (let i = 0; i < 1800; i++) {
    const x = Math.random() * 128;
    const y = Math.random() * 128;
    const v = 112 + Math.floor(Math.random() * 32);
    ctx.fillStyle = `rgb(${v},${v},${v})`;
    ctx.fillRect(x, y, 2, 1);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 3);
  tex.userData = { isSharedCached: true };
  cachedClayBump = tex;
  return tex;
}

export function createClayMaterial(
  hexColor: string,
  options?: { roughness?: number; emissive?: string; emissiveIntensity?: number; selected?: boolean }
): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(hexColor),
    roughness: options?.roughness ?? 0.86,
    metalness: 0.03,
    bumpMap: getClayMicroTexture(),
    bumpScale: 0.008,
  });
  if (options?.emissive) {
    mat.emissive = new THREE.Color(options.emissive);
    mat.emissiveIntensity = options.emissiveIntensity ?? 1.2;
  } else if (options?.selected) {
    mat.emissive = new THREE.Color('#eab308');
    mat.emissiveIntensity = 0.16;
  }
  return mat;
}

export function createParallaxFloor(showGrid: boolean): THREE.Group {
  const group = new THREE.Group();
  group.name = 'zion-floor';

  if (!cachedGridTexture) {
    const size = 512;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;

    // Warm matte clay floor base — crucial for Seedance/HappyWan optical flow
    ctx.fillStyle = '#8c867c';
    ctx.fillRect(0, 0, size, size);

    // Subtle organic floor mottling so motion vectors never hit flat blank pixels
    for (let i = 0; i < 2400; i++) {
      const x = Math.random() * size;
      const y = Math.random() * size;
      const r = 2 + Math.random() * 7;
      ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.025)' : 'rgba(0,0,0,0.03)';
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }

    // Sub-meter 0.5m faint ticks
    ctx.strokeStyle = 'rgba(45, 42, 38, 0.18)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(size / 2, 0);
    ctx.lineTo(size / 2, size);
    ctx.moveTo(0, size / 2);
    ctx.lineTo(size, size / 2);
    ctx.stroke();

    // Crisp 1.0m metric boundary
    ctx.strokeStyle = 'rgba(35, 32, 28, 0.36)';
    ctx.lineWidth = 3;
    ctx.strokeRect(0, 0, size, size);

    // Corner cross-tick for depth perception
    ctx.fillStyle = 'rgba(245, 240, 230, 0.25)';
    ctx.fillRect(size - 8, size - 8, 8, 8);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(320, 320);
    tex.anisotropy = 8;
    tex.userData = { isSharedCached: true };
    cachedGridTexture = tex;
  }

  const floorGeo = new THREE.PlaneGeometry(320, 320);
  const floorMat = new THREE.MeshStandardMaterial({
    color: showGrid ? '#ffffff' : '#8c867c',
    map: showGrid ? cachedGridTexture : null,
    roughness: 0.92,
    metalness: 0.02,
    bumpMap: getClayMicroTexture(),
    bumpScale: 0.006,
  });
  const floorMesh = new THREE.Mesh(floorGeo, floorMat);
  floorMesh.rotation.x = -Math.PI / 2;
  floorMesh.receiveShadow = true;
  group.add(floorMesh);

  return group;
}

export function applyStageLighting(
  scene: THREE.Scene,
  lightRig: THREE.Group,
  preset: LightingPreset,
  atmosphere?: StageAtmosphereConfig | null,
  shadowCenter?: THREE.Vector3,
  stageSpanM = 28
): void {
  disposeThreeGroupChildren(lightRig);

  const configs: Record<
    LightingPreset,
    {
      bg: string;
      fog: string;
      hemiSky: string;
      hemiGround: string;
      hemiInt: number;
      keyColor: string;
      keyInt: number;
      keyPos: [number, number, number];
      rimColor: string;
      rimInt: number;
    }
  > = {
    daylight: {
      bg: '#262930',
      fog: '#262930',
      hemiSky: '#eef4ff',
      hemiGround: '#6e665c',
      hemiInt: 0.85,
      keyColor: '#fff6e8',
      keyInt: 2.35,
      keyPos: [8, 14, 9],
      rimColor: '#9ec5ff',
      rimInt: 0.55,
    },
    golden: {
      bg: '#282220',
      fog: '#282220',
      hemiSky: '#ffd9b3',
      hemiGround: '#594b42',
      hemiInt: 0.72,
      keyColor: '#ffb469',
      keyInt: 2.7,
      keyPos: [13, 7.5, -8],
      rimColor: '#7ca3d4',
      rimInt: 0.65,
    },
    moonlight: {
      bg: '#141923',
      fog: '#141923',
      hemiSky: '#8bb2e8',
      hemiGround: '#2e333d',
      hemiInt: 0.55,
      keyColor: '#a8ccff',
      keyInt: 1.9,
      keyPos: [-9, 13, -7],
      rimColor: '#f59e0b',
      rimInt: 0.45,
    },
    studio: {
      bg: '#222428',
      fog: '#222428',
      hemiSky: '#f5f5f5',
      hemiGround: '#6c6a66',
      hemiInt: 1.05,
      keyColor: '#ffffff',
      keyInt: 2.0,
      keyPos: [7, 12, 10],
      rimColor: '#d4dce8',
      rimInt: 0.7,
    },
    pitch_dark: {
      bg: '#040508',
      fog: '#040508',
      hemiSky: '#1b2232',
      hemiGround: '#07080c',
      hemiInt: 0.04,
      keyColor: '#6b88b8',
      keyInt: 0.0,
      keyPos: [-8, 14, -8],
      rimColor: '#334155',
      rimInt: 0.0,
    },
    custom: {
      bg: '#0a0c12',
      fog: '#0a0c12',
      hemiSky: '#94a3b8',
      hemiGround: '#1e293b',
      hemiInt: 0.18,
      keyColor: '#e2e8f0',
      keyInt: 0.6,
      keyPos: [10, 16, 10],
      rimColor: '#64748b',
      rimInt: 0.2,
    },
  };

  const cfg = configs[preset] ?? configs.golden;
  const bgHex = atmosphere?.backgroundColor || cfg.bg;
  const fogHex = atmosphere?.fogColor || atmosphere?.backgroundColor || cfg.fog;
  scene.background = new THREE.Color(bgHex);

  const fogMode = atmosphere?.fogMode ?? 'preset';
  if (fogMode === 'none') {
    scene.fog = null;
  } else if (fogMode === 'linear') {
    scene.fog = new THREE.Fog(
      fogHex,
      atmosphere?.fogNearM ?? 8,
      atmosphere?.fogFarM ?? Math.max(95, stageSpanM * 1.45)
    );
  } else if (fogMode === 'exp2') {
    scene.fog = new THREE.FogExp2(fogHex, atmosphere?.fogDensity ?? 0.014);
  } else {
    // Auto-scale preset exponential fog inversely with hall size so 118m+ sets stay crisp & visible!
    const adaptiveDensity =
      preset === 'pitch_dark'
        ? 0.008
        : Math.min(0.015, 0.72 / Math.max(48, stageSpanM));
    scene.fog = new THREE.FogExp2(
      fogHex,
      atmosphere?.fogDensity ?? adaptiveDensity
    );
  }

  const hemiInt =
    atmosphere?.ambientIntensity !== undefined
      ? atmosphere.ambientIntensity
      : cfg.hemiInt;
  if (hemiInt > 0) {
    const hemi = new THREE.HemisphereLight(
      atmosphere?.ambientSkyColor || cfg.hemiSky,
      atmosphere?.ambientGroundColor || cfg.hemiGround,
      hemiInt
    );
    lightRig.add(hemi);
  }

  const keyInt =
    atmosphere?.keyLightIntensity !== undefined
      ? atmosphere.keyLightIntensity
      : cfg.keyInt;
  const center = shadowCenter ?? new THREE.Vector3(0, 0, 0);
  const d =
    atmosphere?.shadowRangeM ??
    THREE.MathUtils.clamp(Math.max(22, stageSpanM * 0.66), 22, 165);
  const keyOffset = atmosphere?.keyLightPosition ?? cfg.keyPos;

  if (keyInt > 0) {
    const keyLight = new THREE.DirectionalLight(
      atmosphere?.keyLightColor || cfg.keyColor,
      keyInt
    );
    const dirScale = Math.max(1, d / 16);
    keyLight.position.set(
      center.x + keyOffset[0] * dirScale,
      center.y + Math.max(14, keyOffset[1] * dirScale),
      center.z + keyOffset[2] * dirScale
    );
    keyLight.target.position.copy(center);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.width = d > 36 ? 4096 : 2048;
    keyLight.shadow.mapSize.height = d > 36 ? 4096 : 2048;
    keyLight.shadow.camera.near = 1;
    keyLight.shadow.camera.far = Math.max(90, d * 3.8);
    keyLight.shadow.camera.left = -d;
    keyLight.shadow.camera.right = d;
    keyLight.shadow.camera.top = d;
    keyLight.shadow.camera.bottom = -d;
    keyLight.shadow.bias = -0.00035;
    keyLight.shadow.radius = 2;
    lightRig.add(keyLight, keyLight.target);
  }

  const rimInt =
    atmosphere?.rimLightIntensity !== undefined
      ? atmosphere.rimLightIntensity
      : cfg.rimInt;
  if (rimInt > 0) {
    const rimLight = new THREE.DirectionalLight(cfg.rimColor, rimInt);
    rimLight.position.set(
      center.x - keyOffset[0] * 0.8,
      center.y + 8,
      center.z - keyOffset[2] * 0.8
    );
    lightRig.add(rimLight);
  }
}

export function buildClayPrimitive(node: StagePropNode, selected: boolean): THREE.Group {
  const group = new THREE.Group();
  group.name = node.id;
  group.userData = {
    nodeType: 'prop',
    nodeId: node.id,
    baseScale: [
      Math.max(1e-3, node.scale[0] || 1),
      Math.max(1e-3, node.scale[1] || 1),
      Math.max(1e-3, node.scale[2] || 1),
    ],
  };

  const baseColor = node.tint ?? '#c8c2b6';
  const accentColor = '#b4aea2';
  const mat = createClayMaterial(baseColor, {
    selected,
    emissive:
      node.materialMode === 'emissive'
        ? node.emissiveColor || baseColor
        : node.emissiveColor,
    emissiveIntensity: node.emissiveIntensity,
  });
  if (node.opacity !== undefined && node.opacity < 0.999) {
    mat.transparent = true;
    mat.opacity = THREE.MathUtils.clamp(node.opacity, 0.02, 1);
  }
  const accentMat = createClayMaterial(accentColor, { selected });

  const [sx, sy, sz] = node.scale;

  const enableShadow = (mesh: THREE.Mesh) => {
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.userData = { nodeType: 'prop', nodeId: node.id };
  };

  switch (node.kind) {
    case 'box': {
      // Origin at center
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), mat);
      enableShadow(mesh);
      group.add(mesh);
      break;
    }
    case 'wall': {
      // Origin at bottom center
      const wall = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), mat);
      wall.position.y = sy / 2;
      enableShadow(wall);
      group.add(wall);

      // Subtle architectural plinth baseboard
      if (sy > 0.6) {
        const trim = new THREE.Mesh(
          new THREE.BoxGeometry(sx + 0.03, Math.min(0.14, sy * 0.1), sz + 0.04),
          accentMat
        );
        trim.position.y = Math.min(0.07, sy * 0.05);
        enableShadow(trim);
        group.add(trim);
      }
      break;
    }
    case 'pillar': {
      // Origin at bottom center
      const radius = 0.28 * sx;
      const plinthH = Math.min(0.24, sy * 0.08);
      const capH = Math.min(0.22, sy * 0.08);
      const shaftH = Math.max(0.2, sy - plinthH - capH);

      const plinth = new THREE.Mesh(
        new THREE.BoxGeometry(radius * 2.5, plinthH, radius * 2.5),
        accentMat
      );
      plinth.position.y = plinthH / 2;
      enableShadow(plinth);

      const shaft = new THREE.Mesh(
        new THREE.CylinderGeometry(radius * 0.88, radius, shaftH, 16),
        mat
      );
      shaft.position.y = plinthH + shaftH / 2;
      enableShadow(shaft);

      const cap = new THREE.Mesh(
        new THREE.BoxGeometry(radius * 2.4, capH, radius * 2.4),
        accentMat
      );
      cap.position.y = plinthH + shaftH + capH / 2;
      enableShadow(cap);

      group.add(plinth, shaft, cap);
      break;
    }
    case 'stairs': {
      // Origin at bottom center; climbs from -Z (low) to +Z (high)
      const steps = 6;
      const stepH = sy / steps;
      const stepD = sz / steps;
      for (let i = 0; i < steps; i++) {
        const h = stepH * (i + 1);
        const step = new THREE.Mesh(
          new THREE.BoxGeometry(sx, h, stepD + 0.01),
          i % 2 === 0 ? mat : accentMat
        );
        step.position.y = h / 2;
        step.position.z = -sz / 2 + stepD * (i + 0.5);
        enableShadow(step);
        group.add(step);
      }
      break;
    }
    case 'arch': {
      // Origin at bottom center
      const pillarW = Math.max(0.28, sx * 0.16);
      const lintelH = Math.max(0.35, sy * 0.18);
      const legH = Math.max(0.4, sy - lintelH);

      const leftLeg = new THREE.Mesh(new THREE.BoxGeometry(pillarW, legH, sz), mat);
      leftLeg.position.set(-sx / 2 + pillarW / 2, legH / 2, 0);
      enableShadow(leftLeg);

      const rightLeg = new THREE.Mesh(new THREE.BoxGeometry(pillarW, legH, sz), mat);
      rightLeg.position.set(sx / 2 - pillarW / 2, legH / 2, 0);
      enableShadow(rightLeg);

      const lintel = new THREE.Mesh(
        new THREE.BoxGeometry(sx + 0.12, lintelH, sz + 0.08),
        accentMat
      );
      lintel.position.set(0, legH + lintelH / 2, 0);
      enableShadow(lintel);

      group.add(leftLeg, rightLeg, lintel);
      break;
    }
    case 'table': {
      // Origin at bottom center
      const topThick = 0.07;
      const top = new THREE.Mesh(new THREE.BoxGeometry(sx, topThick, sz), mat);
      top.position.y = sy - topThick / 2;
      enableShadow(top);
      group.add(top);

      const legW = 0.08;
      const legH = Math.max(0.1, sy - topThick);
      const offsets = [
        [-sx / 2 + 0.12, -sz / 2 + 0.12],
        [sx / 2 - 0.12, -sz / 2 + 0.12],
        [-sx / 2 + 0.12, sz / 2 - 0.12],
        [sx / 2 - 0.12, sz / 2 - 0.12],
      ];
      for (const [lx, lz] of offsets) {
        const leg = new THREE.Mesh(new THREE.BoxGeometry(legW, legH, legW), accentMat);
        leg.position.set(lx, legH / 2, lz);
        enableShadow(leg);
        group.add(leg);
      }
      break;
    }
    case 'chair': {
      // Origin at bottom center, faces +Z
      const seatY = 0.45 * sy;
      const seat = new THREE.Mesh(
        new THREE.BoxGeometry(0.48 * sx, 0.06, 0.48 * sz),
        mat
      );
      seat.position.y = seatY;
      enableShadow(seat);

      const back = new THREE.Mesh(
        new THREE.BoxGeometry(0.48 * sx, 0.48 * sy, 0.06),
        accentMat
      );
      back.position.set(0, seatY + 0.25 * sy, -0.21 * sz);
      enableShadow(back);

      group.add(seat, back);
      const legOffsets = [
        [-0.2 * sx, -0.2 * sz],
        [0.2 * sx, -0.2 * sz],
        [-0.2 * sx, 0.2 * sz],
        [0.2 * sx, 0.2 * sz],
      ];
      for (const [lx, lz] of legOffsets) {
        const leg = new THREE.Mesh(new THREE.BoxGeometry(0.05, seatY, 0.05), accentMat);
        leg.position.set(lx, seatY / 2, lz);
        enableShadow(leg);
        group.add(leg);
      }
      break;
    }
    case 'rock': {
      // Origin at center — faceted clay boulder
      const geo = new THREE.DodecahedronGeometry(0.55, 0);
      const rock = new THREE.Mesh(geo, accentMat);
      rock.scale.set(sx, sy, sz);
      enableShadow(rock);
      group.add(rock);
      break;
    }
    case 'cylinder': {
      // Origin at bottom center — columns, tree trunks, circular altars, towers
      const cyl = new THREE.Mesh(
        new THREE.CylinderGeometry(0.5, 0.5, sy, 24),
        mat
      );
      cyl.scale.set(sx, 1, sz);
      cyl.position.y = sy / 2;
      enableShadow(cyl);
      group.add(cyl);
      break;
    }
    case 'cone': {
      // Origin at bottom center — trees, spires, gopurams, roofs, mountains
      const cone = new THREE.Mesh(new THREE.ConeGeometry(0.5, sy, 20), mat);
      cone.scale.set(sx, 1, sz);
      cone.position.y = sy / 2;
      enableShadow(cone);
      group.add(cone);
      break;
    }
    case 'sphere': {
      // Origin at center — domes, tree canopies, orbs, boulders
      const sph = new THREE.Mesh(new THREE.SphereGeometry(0.5, 22, 18), mat);
      sph.scale.set(sx, sy, sz);
      enableShadow(sph);
      group.add(sph);
      break;
    }
    case 'ramp': {
      // Origin at bottom center; climbs smoothly from -Z (y=0) to +Z (y=sy)
      const shape = new THREE.Shape();
      shape.moveTo(-sz / 2, 0);
      shape.lineTo(sz / 2, 0);
      shape.lineTo(sz / 2, sy);
      shape.closePath();
      const extrudeGeo = new THREE.ExtrudeGeometry(shape, {
        depth: sx,
        bevelEnabled: false,
      });
      // Rotate extruded prism so width spans X (-sx/2..+sx/2), height spans Y (0..sy), depth spans Z (-sz/2..+sz/2)
      extrudeGeo.rotateY(-Math.PI / 2);
      extrudeGeo.translate(sx / 2, 0, 0);
      const rampMesh = new THREE.Mesh(extrudeGeo, mat);
      enableShadow(rampMesh);
      group.add(rampMesh);
      break;
    }
    case 'lamp': {
      // Origin at bottom center — practical light post
      const base = new THREE.Mesh(
        new THREE.CylinderGeometry(0.14 * sx, 0.2 * sx, 0.14, 12),
        accentMat
      );
      base.position.y = 0.07;
      enableShadow(base);

      const poleH = Math.max(0.4, sy - 0.3);
      const pole = new THREE.Mesh(
        new THREE.CylinderGeometry(0.04 * sx, 0.055 * sx, poleH, 10),
        mat
      );
      pole.position.y = 0.14 + poleH / 2;
      enableShadow(pole);

      const lanternMat = createClayMaterial('#fff3d1', {
        emissive: '#f59e0b',
        emissiveIntensity: 1.8,
      });
      const lantern = new THREE.Mesh(new THREE.SphereGeometry(0.13 * sx, 12, 12), lanternMat);
      lantern.position.y = sy - 0.1;
      lantern.userData = { nodeType: 'prop', nodeId: node.id };

      const glow = new THREE.PointLight('#ffae42', 1.2, 6.5, 1.8);
      glow.position.y = sy - 0.1;

      group.add(base, pole, lantern, glow);
      break;
    }
    case 'glb': {
      if (node.glbUrl) {
        attachNormalizedClayGlb(
          group,
          node.glbUrl,
          sy,
          mat,
          'prop',
          node.id,
          node.materialMode !== 'clay',
          node.preserveMetricScale === true,
          [sx, sy, sz]
        );
      } else {
        const placeholder = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), mat);
        placeholder.position.y = sy / 2;
        enableShadow(placeholder);
        group.add(placeholder);
      }
      break;
    }
    case 'fire': {
      const fire = buildFireVfxPrimitive(sx, sy, sz, node.tint);
      group.add(fire);
      break;
    }
    case 'lava': {
      const lava = buildLavaVfxPrimitive(sx, sy, sz, node.tint);
      group.add(lava);
      break;
    }
    case 'smoke_volume': {
      const smoke = buildSmokeVolumeVfxPrimitive(
        sx,
        sy,
        sz,
        node.tint,
        node.opacity ?? 0.42
      );
      group.add(smoke);
      break;
    }
    case 'mirror': {
      const mirror = buildPlanarMirrorPrimitive(sx, sy, sz, node.tint);
      group.add(mirror);
      break;
    }
  }

  const rotDeg = getBaseObjectRotationDeg(node);
  group.position.set(...node.position);
  group.rotation.set(
    THREE.MathUtils.degToRad(rotDeg[0]),
    THREE.MathUtils.degToRad(rotDeg[1]),
    THREE.MathUtils.degToRad(rotDeg[2]),
    'YXZ'
  );
  group.visible = node.visible !== false;
  return group;
}

export function buildClayActor(
  actor: StageActorNode,
  selected: boolean,
  showEyeline: boolean
): THREE.Group {
  const root = new THREE.Group();
  root.name = actor.id;
  root.userData = { nodeType: 'actor', nodeId: actor.id };

  const spec = ARCHETYPE_SPECS[actor.archetype] ?? ARCHETYPE_SPECS.hero;
  const h = actor.heightMeters ?? spec.height;
  const w = actor.widthScaleOverride ?? spec.widthScale;

  const bodyMat = createClayMaterial(actor.tint, { roughness: 0.82, selected });
  const jointMat = createClayMaterial('#dfd9ce', { roughness: 0.88, selected });
  const visorMat = createClayMaterial('#2b2f38', { roughness: 0.7 });
  const propMat = createClayMaterial('#8d7f6e', { roughness: 0.8 });

  // Mode A (Default for uploaded character image): Clean Full-Color Photo Cutout Standee with 3D shadow + Depth backing
  if (actor.renderMode === 'cutout' && actor.photoCutoutUrl) {
    attachPhotoCutoutStandee(
      root,
      actor.photoCutoutUrl,
      actor.silhouetteCutoutUrl ?? actor.photoCutoutUrl,
      h,
      actor.cutoutAspect ?? 0.52,
      bodyMat,
      actor.id,
      actor.billboardToCamera ?? true
    );
    addActorFloorRing(root, actor, w, selected);
    addActorDepthCapsuleProxy(root, actor, h, w, bodyMat);
    root.position.set(...actor.position);
    root.rotation.y = THREE.MathUtils.degToRad(actor.rotationY);
    return root;
  }

  // Mode C: Custom Rigged or Static .GLB 3D Character Mesh (preserves textured PBR skin/fur/armor & SkinnedMesh animation clips by default!)
  if (actor.renderMode === 'glb' && actor.glbUrl) {
    attachNormalizedClayGlb(
      root,
      actor.glbUrl,
      h,
      bodyMat,
      'actor',
      actor.id,
      actor.materialMode !== 'clay'
    );
    root.userData.glbActorConfig = {
      animationClip: actor.animationClip,
      animationSpeed: actor.animationSpeed,
      animationLoop: actor.animationLoop,
      clipTrack: actor.clipTrack,
    };
    addActorFloorRing(root, actor, w, selected);
    addActorDepthCapsuleProxy(root, actor, h, w, bodyMat);
    const rotDeg = getBaseObjectRotationDeg(actor);
    root.position.set(...actor.position);
    root.rotation.set(
      THREE.MathUtils.degToRad(rotDeg[0]),
      THREE.MathUtils.degToRad(rotDeg[1]),
      THREE.MathUtils.degToRad(rotDeg[2]),
      'YXZ'
    );
    root.visible = actor.visible !== false;
    return root;
  }

  // Mode B: 3D Extruded Sculpted Clay Silhouette Figurine from uploaded 2D Character Image
  if (actor.renderMode === 'silhouette' && actor.silhouetteCutoutUrl) {
    attachSculptedClayFigurine(
      root,
      actor.silhouetteCutoutUrl,
      h,
      bodyMat,
      jointMat,
      actor.id,
      showEyeline,
      selected,
      actor.tint
    );
    addActorFloorRing(root, actor, w, selected);
    addActorDepthCapsuleProxy(root, actor, h, w, bodyMat);
    root.position.set(...actor.position);
    root.rotation.y = THREE.MathUtils.degToRad(actor.rotationY);
    return root;
  }

  const tagMesh = (m: THREE.Mesh) => {
    m.castShadow = true;
    m.receiveShadow = true;
    m.userData = { nodeType: 'actor', nodeId: actor.id };
    return m;
  };

  // Proportional rigging dimensions (feet at local y = 0, facing +Z)
  const legLen = h * 0.48;
  const thighLen = legLen * 0.52;
  const calfLen = legLen * 0.48;
  const torsoLen = h * 0.31;
  const headRadius = h * 0.072 * spec.headRatio;
  const shoulderW = h * 0.23 * w;
  const hipW = h * 0.13 * w;

  const bodyRig = new THREE.Group();
  root.add(bodyRig);

  // Pelvis
  const pelvis = tagMesh(
    new THREE.Mesh(
      new THREE.BoxGeometry(hipW * 1.45, h * 0.08, h * 0.11 * w),
      jointMat
    )
  );
  pelvis.position.y = legLen;
  bodyRig.add(pelvis);

  // Spine / Chest pivot at pelvis
  const spinePivot = new THREE.Group();
  spinePivot.position.set(0, legLen + h * 0.03, 0);
  bodyRig.add(spinePivot);

  const chest = tagMesh(
    new THREE.Mesh(
      new THREE.CylinderGeometry(shoulderW * 0.62, hipW * 0.72, torsoLen, 12),
      bodyMat
    )
  );
  chest.scale.z = 0.66;
  chest.position.y = torsoLen * 0.5;
  spinePivot.add(chest);

  // Head & unmistakable eyeline geometry (brow visor + nose wedge pointing +Z)
  const headPivot = new THREE.Group();
  headPivot.position.set(0, torsoLen + h * 0.045, 0);
  spinePivot.add(headPivot);

  const neck = tagMesh(
    new THREE.Mesh(
      new THREE.CylinderGeometry(headRadius * 0.42, headRadius * 0.48, h * 0.05, 10),
      jointMat
    )
  );
  neck.position.y = -h * 0.015;
  headPivot.add(neck);

  const cranium = tagMesh(
    new THREE.Mesh(new THREE.SphereGeometry(headRadius, 18, 16), jointMat)
  );
  cranium.scale.set(0.88, 1.08, 0.96);
  cranium.position.y = headRadius * 0.85;
  headPivot.add(cranium);

  // Crown / Brow-Circlet Socket (sits flush on skull crown seat so attached crowns/helmets hug the head!)
  const crownSocket = new THREE.Object3D();
  crownSocket.name = 'crown';
  crownSocket.position.set(0, headRadius * 1.62, 0);
  headPivot.add(crownSocket);

  // Eyes Center Socket
  const eyesSocket = new THREE.Object3D();
  eyesSocket.name = 'eyes';
  eyesSocket.position.set(0, headRadius * 0.98, headRadius * 0.88);
  headPivot.add(eyesSocket);

  // ========================================================================
  // v4 FEATURE #8 & #4b: EXPRESSIVE 3D FACIAL RIG + CHARACTER MORPHOLOGY
  // (Articulated Eyeballs/Pupils, Upper/Lower Eyelids, Left/Right Brows, Hinged Jaw/Mouth, Simian Muzzle, Crown, Horns)
  // ========================================================================
  const scleraMat = new THREE.MeshStandardMaterial({
    color: '#f8fafc',
    roughness: 0.35,
  });
  const pupilMat = new THREE.MeshStandardMaterial({
    color: '#111827',
    roughness: 0.25,
  });
  const lidMat = createClayMaterial('#cbc4b6', { roughness: 0.85, selected });
  const browMat = visorMat;
  const mouthInteriorMat = new THREE.MeshStandardMaterial({
    color: '#181014',
    roughness: 0.95,
  });

  const morph = actor.morphology;
  const muzzleScale =
    typeof morph?.muzzle === 'number'
      ? THREE.MathUtils.clamp(morph.muzzle, 0, 2)
      : morph?.muzzle
      ? 1.0
      : 0;

  const eyeR = headRadius * 0.165;
  const eyeX = headRadius * 0.33;
  const eyeY = headRadius * 0.99;
  const eyeZ = headRadius * 0.8;

  const makeArticulatedEye = (side: -1 | 1) => {
    const socketHolder = new THREE.Group();
    socketHolder.position.set(side * eyeX, eyeY, eyeZ);
    headPivot.add(socketHolder);

    const eyeballPivot = new THREE.Group();
    socketHolder.add(eyeballPivot);

    const sclera = tagMesh(
      new THREE.Mesh(new THREE.SphereGeometry(eyeR, 12, 10), scleraMat)
    );
    eyeballPivot.add(sclera);

    const iris = tagMesh(
      new THREE.Mesh(new THREE.SphereGeometry(eyeR * 0.54, 10, 8), pupilMat)
    );
    iris.scale.z = 0.45;
    iris.position.z = eyeR * 0.82;
    eyeballPivot.add(iris);

    const upperLid = new THREE.Group();
    const upperCap = tagMesh(
      new THREE.Mesh(
        new THREE.SphereGeometry(
          eyeR * 1.09,
          12,
          8,
          0,
          Math.PI * 2,
          0,
          Math.PI * 0.54
        ),
        lidMat
      )
    );
    upperLid.add(upperCap);
    // At rotation.x = -0.75 lid is tucked up (wide open); at +0.18 lid closes down over front (+Z) of eye
    upperLid.rotation.x = -0.52;
    socketHolder.add(upperLid);

    const lowerLid = new THREE.Group();
    const lowerCap = tagMesh(
      new THREE.Mesh(
        new THREE.SphereGeometry(
          eyeR * 1.07,
          12,
          8,
          0,
          Math.PI * 2,
          Math.PI * 0.5,
          Math.PI * 0.5
        ),
        lidMat
      )
    );
    lowerLid.add(lowerCap);
    lowerLid.rotation.x = 0.42;
    socketHolder.add(lowerLid);

    return { eyeballPivot, upperLid, lowerLid };
  };

  const leftEye = makeArticulatedEye(1);
  const rightEye = makeArticulatedEye(-1);

  const browW = headRadius * 0.36;
  const browH = headRadius * 0.085;
  const browD = headRadius * 0.14;
  const browBaseY = eyeY + eyeR * 1.18;
  const browBaseZ = eyeZ + eyeR * 0.52;

  const leftBrow = new THREE.Group();
  leftBrow.position.set(eyeX, browBaseY, browBaseZ);
  const lBrowMesh = tagMesh(
    new THREE.Mesh(new THREE.BoxGeometry(browW, browH, browD), browMat)
  );
  leftBrow.add(lBrowMesh);
  headPivot.add(leftBrow);

  const rightBrow = new THREE.Group();
  rightBrow.position.set(-eyeX, browBaseY, browBaseZ);
  const rBrowMesh = tagMesh(
    new THREE.Mesh(new THREE.BoxGeometry(browW, browH, browD), browMat)
  );
  rightBrow.add(rBrowMesh);
  headPivot.add(rightBrow);

  // Nose or Sculpted Simian / Creature Muzzle (+Z)
  if (muzzleScale > 0.05) {
    const upperMuzzle = tagMesh(
      new THREE.Mesh(
        new THREE.SphereGeometry(headRadius * (0.46 + 0.12 * muzzleScale), 14, 12),
        bodyMat
      )
    );
    upperMuzzle.scale.set(0.95, 0.72, 1.18 + 0.25 * muzzleScale);
    upperMuzzle.position.set(0, headRadius * 0.58, headRadius * (0.76 + 0.16 * muzzleScale));
    headPivot.add(upperMuzzle);

    const nostrils = tagMesh(
      new THREE.Mesh(
        new THREE.BoxGeometry(headRadius * 0.28, headRadius * 0.11, headRadius * 0.14),
        visorMat
      )
    );
    nostrils.position.set(0, headRadius * 0.72, headRadius * (1.16 + 0.25 * muzzleScale));
    headPivot.add(nostrils);
  } else {
    const nose = tagMesh(
      new THREE.Mesh(
        new THREE.ConeGeometry(headRadius * 0.19, headRadius * 0.44, 4),
        jointMat
      )
    );
    nose.rotation.x = Math.PI / 2;
    nose.position.set(0, headRadius * 0.82, headRadius * 0.96);
    headPivot.add(nose);
  }

  // Articulated Jaw & Open/Closed Mouth Rig
  const jawPivot = new THREE.Group();
  const mouthZ = headRadius * (muzzleScale > 0.05 ? 0.98 + 0.2 * muzzleScale : 0.78);
  const mouthY = headRadius * 0.44;
  jawPivot.position.set(0, headRadius * 0.48, headRadius * 0.35);
  headPivot.add(jawPivot);

  const mouthCavity = tagMesh(
    new THREE.Mesh(
      new THREE.BoxGeometry(
        headRadius * (muzzleScale > 0.05 ? 0.54 : 0.42),
        headRadius * 0.24,
        headRadius * 0.28
      ),
      mouthInteriorMat
    )
  );
  mouthCavity.position.set(0, mouthY, mouthZ - headRadius * 0.06);
  mouthCavity.scale.y = 0.08;
  headPivot.add(mouthCavity);

  const lowerJaw = tagMesh(
    new THREE.Mesh(
      new THREE.SphereGeometry(
        headRadius * (muzzleScale > 0.05 ? 0.42 : 0.34),
        12,
        10
      ),
      muzzleScale > 0.05 ? bodyMat : jointMat
    )
  );
  lowerJaw.scale.set(1.0, 0.56, muzzleScale > 0.05 ? 1.35 : 1.05);
  lowerJaw.position.set(0, -headRadius * 0.12, mouthZ - headRadius * 0.35);
  jawPivot.add(lowerJaw);

  const lipBar = tagMesh(
    new THREE.Mesh(
      new THREE.BoxGeometry(
        headRadius * (muzzleScale > 0.05 ? 0.52 : 0.38),
        headRadius * 0.055,
        headRadius * 0.1
      ),
      visorMat
    )
  );
  lipBar.position.set(0, -headRadius * 0.03, mouthZ - headRadius * 0.35 + headRadius * 0.12);
  jawPivot.add(lipBar);

  const mouthSocket = new THREE.Object3D();
  mouthSocket.name = 'mouth';
  mouthSocket.position.set(0, mouthY, mouthZ + headRadius * 0.08);
  headPivot.add(mouthSocket);

  // Optional Simian / Pointed Ears, Built-in Crown, or Demon Horns
  if (morph?.ears === 'simian' || muzzleScale > 0.05) {
    for (const s of [-1, 1] as const) {
      const ear = tagMesh(
        new THREE.Mesh(new THREE.SphereGeometry(headRadius * 0.26, 10, 10), bodyMat)
      );
      ear.scale.set(0.35, 1.0, 0.85);
      ear.position.set(s * headRadius * 0.92, headRadius * 0.92, headRadius * 0.05);
      headPivot.add(ear);
    }
  } else if (morph?.ears === 'pointed') {
    for (const s of [-1, 1] as const) {
      const ear = tagMesh(
        new THREE.Mesh(new THREE.ConeGeometry(headRadius * 0.16, headRadius * 0.55, 6), jointMat)
      );
      ear.rotation.z = -s * THREE.MathUtils.degToRad(58);
      ear.position.set(s * headRadius * 0.98, headRadius * 0.98, 0);
      headPivot.add(ear);
    }
  }

  if (morph?.horns) {
    const hornMat = createClayMaterial('#2a2523', { roughness: 0.55 });
    for (const s of [-1, 1] as const) {
      const horn = tagMesh(
        new THREE.Mesh(new THREE.ConeGeometry(headRadius * 0.15, headRadius * 0.72, 8), hornMat)
      );
      horn.rotation.z = -s * THREE.MathUtils.degToRad(26);
      horn.rotation.x = THREE.MathUtils.degToRad(14);
      horn.position.set(s * headRadius * 0.56, headRadius * 1.85, headRadius * 0.22);
      headPivot.add(horn);
    }
  }

  if (morph?.crown) {
    const goldMat = createClayMaterial('#eab308', { roughness: 0.42 });
    const circlet = tagMesh(
      new THREE.Mesh(
        new THREE.CylinderGeometry(headRadius * 0.86, headRadius * 0.82, headRadius * 0.42, 14),
        goldMat
      )
    );
    circlet.position.set(0, headRadius * 1.72, 0);
    const spire = tagMesh(
      new THREE.Mesh(
        new THREE.ConeGeometry(headRadius * 0.42, headRadius * 0.78, 8),
        goldMat
      )
    );
    spire.position.set(0, headRadius * 2.22, 0);
    headPivot.add(circlet, spire);
  }

  if (showEyeline) {
    const sightGeo = new THREE.CylinderGeometry(0.01, 0.01, 1.1, 6);
    const sightMat = new THREE.MeshBasicMaterial({
      color: selected ? '#facc15' : actor.tint,
      transparent: true,
      opacity: 0.65,
    });
    const sightRay = new THREE.Mesh(sightGeo, sightMat);
    sightRay.rotation.x = Math.PI / 2;
    sightRay.position.set(0, headRadius * 0.96, headRadius + 0.55);
    sightRay.userData = { isHelperGizmo: true };
    headPivot.add(sightRay);
  }

  // Optional Articulated 5-Segment Tail (`morphology.tail` — e.g. articulated creature tail)
  const tailPivots: THREE.Group[] = [];
  let tailTipSocket: THREE.Object3D | null = null;
  const tailSpec = morph?.tail
    ? typeof morph.tail === 'object'
      ? morph.tail
      : {}
    : null;
  if (tailSpec) {
    const tailLen = Math.max(0.35, tailSpec.lengthM ?? h * 0.68);
    const segCount = 5;
    const segLen = tailLen / segCount;
    let parentPivot: THREE.Object3D = bodyRig;

    for (let ti = 0; ti < segCount; ti++) {
      const tp = new THREE.Group();
      if (ti === 0) {
        tp.position.set(0, legLen + h * 0.02, -h * 0.065 * w);
        // Angle backward (-Z) and upward
        tp.rotation.x = THREE.MathUtils.degToRad(-68);
      } else {
        tp.position.set(0, segLen, 0);
      }
      const r0 = h * (0.022 - ti * 0.0024);
      const r1 = h * (0.019 - ti * 0.0022);
      const segMesh = tagMesh(
        new THREE.Mesh(
          new THREE.CylinderGeometry(Math.max(0.008, r1), Math.max(0.01, r0), segLen * 1.05, 8),
          bodyMat
        )
      );
      segMesh.position.y = segLen * 0.5;
      tp.add(segMesh);

      if (ti === segCount - 1) {
        const tuft = tagMesh(
          new THREE.Mesh(new THREE.SphereGeometry(h * 0.026, 8, 8), jointMat)
        );
        tuft.scale.y = 1.45;
        tuft.position.y = segLen;
        tp.add(tuft);

        tailTipSocket = new THREE.Object3D();
        tailTipSocket.name = 'tail_tip';
        tailTipSocket.position.set(0, segLen * 1.15, 0);
        tp.add(tailTipSocket);
      }

      parentPivot.add(tp);
      tailPivots.push(tp);
      parentPivot = tp;
    }
  }

  // Arms helper
  const makeArm = (side: -1 | 1) => {
    const shoulder = new THREE.Group();
    shoulder.position.set(side * shoulderW * 0.78, torsoLen * 0.88, 0);
    spinePivot.add(shoulder);

    const sJoint = tagMesh(
      new THREE.Mesh(new THREE.SphereGeometry(h * 0.036 * w, 10, 10), jointMat)
    );
    shoulder.add(sJoint);

    const upperLen = h * 0.17;
    const upper = tagMesh(
      new THREE.Mesh(
        new THREE.CylinderGeometry(h * 0.028 * w, h * 0.024 * w, upperLen, 10),
        bodyMat
      )
    );
    upper.position.y = -upperLen / 2;
    shoulder.add(upper);

    const elbow = new THREE.Group();
    elbow.position.y = -upperLen;
    shoulder.add(elbow);

    const foreLen = h * 0.155;
    const fore = tagMesh(
      new THREE.Mesh(
        new THREE.CylinderGeometry(h * 0.023 * w, h * 0.019 * w, foreLen, 10),
        jointMat
      )
    );
    fore.position.y = -foreLen / 2;
    elbow.add(fore);

    const hand = new THREE.Group();
    hand.position.y = -foreLen;
    elbow.add(hand);

    const palm = tagMesh(
      new THREE.Mesh(new THREE.SphereGeometry(h * 0.024 * w, 8, 8), jointMat)
    );
    hand.add(palm);

    return { shoulder, elbow, hand };
  };

  // Legs helper
  const makeLeg = (side: -1 | 1) => {
    const hip = new THREE.Group();
    hip.position.set(side * hipW * 0.55, legLen, 0);
    bodyRig.add(hip);

    const thigh = tagMesh(
      new THREE.Mesh(
        new THREE.CylinderGeometry(h * 0.042 * w, h * 0.033 * w, thighLen, 10),
        bodyMat
      )
    );
    thigh.position.y = -thighLen / 2;
    hip.add(thigh);

    const knee = new THREE.Group();
    knee.position.y = -thighLen;
    hip.add(knee);

    const calf = tagMesh(
      new THREE.Mesh(
        new THREE.CylinderGeometry(h * 0.032 * w, h * 0.024 * w, calfLen, 10),
        jointMat
      )
    );
    calf.position.y = -calfLen / 2;
    knee.add(calf);

    const foot = tagMesh(
      new THREE.Mesh(
        new THREE.BoxGeometry(h * 0.052 * w, h * 0.032, h * 0.13),
        visorMat
      )
    );
    foot.position.set(0, -calfLen + h * 0.016, h * 0.03);
    knee.add(foot);

    const footSocket = new THREE.Object3D();
    footSocket.position.set(0, -calfLen + h * 0.016, h * 0.03);
    knee.add(footSocket);

    return { hip, knee, footSocket };
  };

  const leftArm = makeArm(1);
  const rightArm = makeArm(-1);
  const leftLeg = makeLeg(1);
  const rightLeg = makeLeg(-1);

  const d2r = THREE.MathUtils.degToRad;
  const poseState = computePoseRigAngles(actor.pose, h, legLen, thighLen);
  bodyRig.position.y = poseState.bodyY;
  spinePivot.rotation.set(poseState.spineX, poseState.spineY, 0);
  headPivot.rotation.set(poseState.headX, poseState.headY, 0);
  leftArm.shoulder.rotation.set(poseState.lArmX, 0, poseState.lArmZ);
  leftArm.elbow.rotation.set(poseState.lElbowX, 0, 0);
  rightArm.shoulder.rotation.set(poseState.rArmX, 0, poseState.rArmZ);
  rightArm.elbow.rotation.set(poseState.rElbowX, 0, 0);
  leftLeg.hip.rotation.set(poseState.lLegX, 0, poseState.lLegZ);
  leftLeg.knee.rotation.set(poseState.lKneeX, 0, 0);
  rightLeg.hip.rotation.set(poseState.rLegX, 0, poseState.rLegZ);
  rightLeg.knee.rotation.set(poseState.rKneeX, 0, 0);

  // Prop Attachment in Right Hand (or Left Hand for Shield) + Weapon-Tip Landmark Node
  let weaponTipNode: THREE.Object3D | null = null;
  if (actor.prop === 'staff') {
    const staffLen = h * 1.18;
    const staff = tagMesh(
      new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, staffLen, 10), propMat)
    );
    staff.rotation.x = d2r(75);
    staff.position.set(0, 0.15, 0.25);
    weaponTipNode = new THREE.Object3D();
    weaponTipNode.position.set(0, staffLen * 0.48, 0);
    staff.add(weaponTipNode);
    rightArm.hand.add(staff);
  } else if (actor.prop === 'sword') {
    const blade = tagMesh(
      new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.88, 0.07), jointMat)
    );
    blade.rotation.x = d2r(82);
    blade.position.set(0, -0.02, 0.44);
    weaponTipNode = new THREE.Object3D();
    weaponTipNode.position.set(0, 0.44, 0);
    blade.add(weaponTipNode);
    const guard = tagMesh(
      new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.04, 0.06), propMat)
    );
    guard.position.set(0, -0.02, 0.05);
    rightArm.hand.add(blade, guard);
  } else if (actor.prop === 'shield') {
    const shield = tagMesh(
      new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.34, 0.05, 16), propMat)
    );
    shield.rotation.z = Math.PI / 2;
    shield.position.set(0.08, 0, 0.08);
    weaponTipNode = shield;
    leftArm.hand.add(shield);
  } else if (actor.prop === 'torch') {
    const handle = tagMesh(
      new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.02, 0.46, 8), propMat)
    );
    handle.rotation.x = d2r(45);
    handle.position.set(0, 0.05, 0.14);
    const flameMat = createClayMaterial('#ffedd5', {
      emissive: '#f97316',
      emissiveIntensity: 2.2,
    });
    const flame = new THREE.Mesh(new THREE.ConeGeometry(0.065, 0.18, 8), flameMat);
    flame.position.set(0, 0.24, 0.3);
    const torchLight = new THREE.PointLight('#fb923c', 1.4, 5.5, 1.8);
    torchLight.position.set(0, 0.26, 0.32);
    weaponTipNode = flame;
    rightArm.hand.add(handle, flame, torchLight);
  }

  addActorFloorRing(root, actor, w, selected);
  addActorDepthCapsuleProxy(root, actor, h, w, bodyMat);

  const chestSocket = new THREE.Object3D();
  chestSocket.name = 'chest';
  chestSocket.position.set(0, torsoLen * 0.62, 0);
  spinePivot.add(chestSocket);

  // Named Socket Registry for 1-command `attachTo` (gada -> right_hand, crown -> crown/head, shield -> left_hand, tail_tip, etc.)
  root.userData.sockets = {
    head: headPivot,
    crown: crownSocket,
    eyes: eyesSocket,
    mouth: mouthSocket,
    chest: chestSocket,
    spine: spinePivot,
    pelvis,
    left_hand: leftArm.hand,
    right_hand: rightArm.hand,
    left_elbow: leftArm.elbow,
    right_elbow: rightArm.elbow,
    left_foot: leftLeg.footSocket,
    right_foot: rightLeg.footSocket,
    weapon_tip: weaponTipNode ?? rightArm.hand,
    ...(tailTipSocket ? { tail_tip: tailTipSocket } : {}),
  };

  // Store limb joints, facial rig, tail & dimensions for Action Beats, Walk/Run, Arm IK, Head Eyelines & OpenPose!
  root.userData.animRig = {
    height: h,
    upperArmLen: h * 0.17,
    foreArmLen: h * 0.155,
    legLen,
    thighLen,
    headRadius,
    browBaseY,
    shoulderBaseY: torsoLen * 0.88,
    chestMesh: chest,
    bodyRig,
    spinePivot,
    headPivot,
    leftArm,
    rightArm,
    leftLeg,
    rightLeg,
    weaponTipNode,
    faceRig: {
      leftEye,
      rightEye,
      leftBrow,
      rightBrow,
      jawPivot,
      mouthCavity,
      lipBar,
    },
    tailRig: tailSpec
      ? {
          pivots: tailPivots,
          curl: tailSpec.curl ?? 0.55,
          wagAmpDeg: tailSpec.wagAmpDeg ?? 14,
          wagSpeedHz: tailSpec.wagSpeedHz ?? 0.9,
        }
      : null,
    base: poseState,
  };

  const rotDeg = getBaseObjectRotationDeg(actor);
  root.position.set(...actor.position);
  root.rotation.set(
    d2r(rotDeg[0]),
    d2r(rotDeg[1]),
    d2r(rotDeg[2]),
    'YXZ'
  );
  root.visible = actor.visible !== false;
  return root;
}

function addActorDepthCapsuleProxy(
  root: THREE.Group,
  actor: StageActorNode,
  h: number,
  w: number,
  bodyMat: THREE.Material
): void {
  const radius = Math.max(0.14, Math.min(0.42, h * 0.135 * w));
  const length = Math.max(0.04, h - 2 * radius);
  const capsule = new THREE.Mesh(
    new THREE.CapsuleGeometry(radius, length, 10, 20),
    bodyMat
  );
  capsule.name = `${actor.id}__capsule_proxy`;
  capsule.position.set(0, radius + length * 0.5, 0);
  capsule.visible = false;
  capsule.userData = {
    isActorCapsuleProxy: true,
    nodeType: 'actor',
    nodeId: actor.id,
  };
  root.add(capsule);
}

interface PoseRigAngles {
  bodyY: number;
  spineX: number;
  spineY: number;
  headX: number;
  headY: number;
  lArmX: number;
  lArmZ: number;
  lElbowX: number;
  rArmX: number;
  rArmZ: number;
  rElbowX: number;
  lLegX: number;
  lLegZ: number;
  lKneeX: number;
  rLegX: number;
  rLegZ: number;
  rKneeX: number;
}

export function computePoseRigAngles(
  pose: CharacterPose,
  h: number,
  legLen: number,
  thighLen: number
): PoseRigAngles {
  const d2r = THREE.MathUtils.degToRad;
  const p: PoseRigAngles = {
    bodyY: 0,
    spineX: 0,
    spineY: 0,
    headX: 0,
    headY: 0,
    lArmX: 0,
    lArmZ: d2r(7),
    lElbowX: d2r(-10),
    rArmX: 0,
    rArmZ: d2r(-7),
    rElbowX: d2r(-10),
    lLegX: 0,
    lLegZ: d2r(3),
    lKneeX: 0,
    rLegX: 0,
    rLegZ: d2r(-3),
    rKneeX: 0,
  };

  switch (pose) {
    case 'walking': {
      p.bodyY = -h * 0.02;
      p.spineX = d2r(5);
      p.lLegX = d2r(-26);
      p.lKneeX = d2r(14);
      p.rLegX = d2r(22);
      p.rKneeX = d2r(26);
      p.lArmX = d2r(20);
      p.lElbowX = d2r(-24);
      p.rArmX = d2r(-26);
      p.rElbowX = d2r(-32);
      break;
    }
    case 'running': {
      p.bodyY = -h * 0.055;
      p.spineX = d2r(18);
      p.headX = d2r(-12);
      p.lLegX = d2r(-48);
      p.lKneeX = d2r(32);
      p.rLegX = d2r(42);
      p.rKneeX = d2r(64);
      p.lArmX = d2r(44);
      p.lElbowX = d2r(-78);
      p.rArmX = d2r(-52);
      p.rElbowX = d2r(-84);
      break;
    }
    case 'seated': {
      p.bodyY = -(legLen - 0.47);
      p.lLegX = d2r(-86);
      p.rLegX = d2r(-86);
      p.lKneeX = d2r(86);
      p.rKneeX = d2r(86);
      p.spineX = d2r(4);
      p.lArmX = d2r(-35);
      p.lElbowX = d2r(-50);
      p.rArmX = d2r(-32);
      p.rElbowX = d2r(-48);
      break;
    }
    case 'action': {
      p.bodyY = -h * 0.07;
      p.spineX = d2r(12);
      p.spineY = d2r(-16);
      p.headY = d2r(16);
      p.lLegX = d2r(-34);
      p.lLegZ = d2r(10);
      p.lKneeX = d2r(36);
      p.rLegX = d2r(28);
      p.rLegZ = d2r(-12);
      p.rKneeX = d2r(18);
      p.rArmX = d2r(-55);
      p.rArmZ = d2r(-18);
      p.rElbowX = d2r(-48);
      p.lArmX = d2r(-35);
      p.lArmZ = d2r(22);
      p.lElbowX = d2r(-42);
      break;
    }
    case 'kneeling': {
      p.bodyY = -thighLen * 0.88;
      p.lLegX = d2r(-85);
      p.lKneeX = d2r(88);
      p.rLegX = d2r(12);
      p.rKneeX = d2r(95);
      p.spineX = d2r(8);
      p.headX = d2r(-14);
      p.lArmX = d2r(-24);
      p.rArmX = d2r(-20);
      break;
    }
    case 'looking_up': {
      p.spineX = d2r(-7);
      p.headX = d2r(-28);
      p.rArmX = d2r(-48);
      p.rElbowX = d2r(-25);
      p.lArmZ = d2r(10);
      break;
    }
    case 'draw_weapon': {
      p.bodyY = -h * 0.05;
      p.spineX = d2r(8);
      p.spineY = d2r(22);
      p.headY = d2r(-20);
      p.lLegX = d2r(-22);
      p.lKneeX = d2r(24);
      p.rLegX = d2r(18);
      p.rKneeX = d2r(16);
      p.rArmX = d2r(-95);
      p.rArmZ = d2r(-34);
      p.rElbowX = d2r(-68);
      p.lArmX = d2r(-28);
      p.lArmZ = d2r(18);
      p.lElbowX = d2r(-38);
      break;
    }
    case 'strike_lunge': {
      p.bodyY = -h * 0.13;
      p.spineX = d2r(24);
      p.spineY = d2r(-26);
      p.headX = d2r(-14);
      p.headY = d2r(22);
      p.lLegX = d2r(-58);
      p.lKneeX = d2r(56);
      p.rLegX = d2r(44);
      p.rKneeX = d2r(14);
      p.rArmX = d2r(-92);
      p.rArmZ = d2r(-8);
      p.rElbowX = d2r(-10);
      p.lArmX = d2r(32);
      p.lArmZ = d2r(26);
      p.lElbowX = d2r(-35);
      break;
    }
    case 'defend_block': {
      p.bodyY = -h * 0.08;
      p.spineX = d2r(-6);
      p.spineY = d2r(18);
      p.headY = d2r(-16);
      p.lLegX = d2r(-26);
      p.lKneeX = d2r(32);
      p.rLegX = d2r(26);
      p.rKneeX = d2r(28);
      p.lArmX = d2r(-78);
      p.lArmZ = d2r(-12);
      p.lElbowX = d2r(-64);
      p.rArmX = d2r(-82);
      p.rArmZ = d2r(18);
      p.rElbowX = d2r(-74);
      break;
    }
    case 'recoil_hit': {
      p.bodyY = -h * 0.07;
      p.spineX = d2r(-22);
      p.spineY = d2r(16);
      p.headX = d2r(-24);
      p.headY = d2r(18);
      p.lLegX = d2r(14);
      p.lKneeX = d2r(28);
      p.rLegX = d2r(-32);
      p.rKneeX = d2r(36);
      p.lArmX = d2r(-48);
      p.lArmZ = d2r(36);
      p.lElbowX = d2r(-32);
      p.rArmX = d2r(-42);
      p.rArmZ = d2r(-38);
      p.rElbowX = d2r(-28);
      break;
    }
    case 'point_forward': {
      p.spineY = d2r(-12);
      p.headY = d2r(12);
      p.rArmX = d2r(-88);
      p.rArmZ = d2r(-4);
      p.rElbowX = d2r(-4);
      p.lArmX = d2r(8);
      p.lArmZ = d2r(10);
      p.lElbowX = d2r(-18);
      break;
    }
    case 'crouch_stealth': {
      p.bodyY = -h * 0.22;
      p.spineX = d2r(28);
      p.headX = d2r(-24);
      p.lLegX = d2r(-68);
      p.lKneeX = d2r(78);
      p.rLegX = d2r(-54);
      p.rKneeX = d2r(74);
      p.lArmX = d2r(-34);
      p.lElbowX = d2r(-52);
      p.rArmX = d2r(-38);
      p.rElbowX = d2r(-46);
      break;
    }
    case 'hands_raised': {
      p.lArmX = d2r(-148);
      p.lArmZ = d2r(18);
      p.lElbowX = d2r(-22);
      p.rArmX = d2r(-148);
      p.rArmZ = d2r(-18);
      p.rElbowX = d2r(-22);
      p.headX = d2r(-8);
      break;
    }
    case 'kick': {
      p.bodyY = -h * 0.04;
      p.spineX = d2r(-16);
      p.spineY = d2r(18);
      p.headX = d2r(10);
      p.headY = d2r(-16);
      // Planted left support leg, extended high right front kick (+Z)
      p.lLegX = d2r(8);
      p.lKneeX = d2r(14);
      p.rLegX = d2r(-102);
      p.rLegZ = d2r(-8);
      p.rKneeX = d2r(10);
      p.lArmX = d2r(-68);
      p.lArmZ = d2r(22);
      p.lElbowX = d2r(-58);
      p.rArmX = d2r(32);
      p.rArmZ = d2r(-28);
      p.rElbowX = d2r(-42);
      break;
    }
    case 'throw': {
      p.bodyY = -h * 0.09;
      p.spineX = d2r(22);
      p.spineY = d2r(-34);
      p.headX = d2r(-14);
      p.headY = d2r(28);
      p.lLegX = d2r(-46);
      p.lKneeX = d2r(44);
      p.rLegX = d2r(38);
      p.rKneeX = d2r(18);
      p.rArmX = d2r(-118);
      p.rArmZ = d2r(-14);
      p.rElbowX = d2r(-14);
      p.lArmX = d2r(38);
      p.lArmZ = d2r(28);
      p.lElbowX = d2r(-36);
      break;
    }
    case 'fall_back': {
      p.bodyY = -legLen * 0.65;
      p.spineX = d2r(-58);
      p.headX = d2r(22);
      p.lLegX = d2r(-44);
      p.lLegZ = d2r(14);
      p.lKneeX = d2r(36);
      p.rLegX = d2r(-32);
      p.rLegZ = d2r(-16);
      p.rKneeX = d2r(42);
      p.lArmX = d2r(-76);
      p.lArmZ = d2r(48);
      p.lElbowX = d2r(-22);
      p.rArmX = d2r(-68);
      p.rArmZ = d2r(-52);
      p.rElbowX = d2r(-26);
      break;
    }
    case 'fall_prone': {
      p.bodyY = -legLen * 0.92;
      p.spineX = d2r(82);
      p.headX = d2r(-18);
      p.headY = d2r(28);
      p.lLegX = d2r(78);
      p.lLegZ = d2r(10);
      p.lKneeX = d2r(18);
      p.rLegX = d2r(72);
      p.rLegZ = d2r(-14);
      p.rKneeX = d2r(34);
      p.lArmX = d2r(-74);
      p.lArmZ = d2r(36);
      p.lElbowX = d2r(-62);
      p.rArmX = d2r(-48);
      p.rArmZ = d2r(-32);
      p.rElbowX = d2r(-45);
      break;
    }
    case 'leap_airborne': {
      p.bodyY = h * 0.28;
      p.spineX = d2r(20);
      p.headX = d2r(-18);
      p.lLegX = d2r(-84);
      p.lKneeX = d2r(78);
      p.rLegX = d2r(34);
      p.rKneeX = d2r(42);
      p.rArmX = d2r(-128);
      p.rArmZ = d2r(-18);
      p.rElbowX = d2r(-24);
      p.lArmX = d2r(-52);
      p.lArmZ = d2r(28);
      p.lElbowX = d2r(-64);
      break;
    }
    case 'roar_chant': {
      p.bodyY = -h * 0.06;
      p.spineX = d2r(-18);
      p.headX = d2r(-26);
      p.lLegX = d2r(-18);
      p.lLegZ = d2r(16);
      p.lKneeX = d2r(24);
      p.rLegX = d2r(-18);
      p.rLegZ = d2r(-16);
      p.rKneeX = d2r(24);
      p.lArmX = d2r(-62);
      p.lArmZ = d2r(44);
      p.lElbowX = d2r(-58);
      p.rArmX = d2r(-62);
      p.rArmZ = d2r(-44);
      p.rElbowX = d2r(-58);
      break;
    }
    case 'standing':
    default:
      break;
  }
  return p;
}

function blendPoseRigAngles(
  a: PoseRigAngles,
  b: PoseRigAngles,
  t: number
): PoseRigAngles {
  const L = THREE.MathUtils.lerp;
  return {
    bodyY: L(a.bodyY, b.bodyY, t),
    spineX: L(a.spineX, b.spineX, t),
    spineY: L(a.spineY, b.spineY, t),
    headX: L(a.headX, b.headX, t),
    headY: L(a.headY, b.headY, t),
    lArmX: L(a.lArmX, b.lArmX, t),
    lArmZ: L(a.lArmZ, b.lArmZ, t),
    lElbowX: L(a.lElbowX, b.lElbowX, t),
    rArmX: L(a.rArmX, b.rArmX, t),
    rArmZ: L(a.rArmZ, b.rArmZ, t),
    rElbowX: L(a.rElbowX, b.rElbowX, t),
    lLegX: L(a.lLegX, b.lLegX, t),
    lLegZ: L(a.lLegZ, b.lLegZ, t),
    lKneeX: L(a.lKneeX, b.lKneeX, t),
    rLegX: L(a.rLegX, b.rLegX, t),
    rLegZ: L(a.rLegZ, b.rLegZ, t),
    rKneeX: L(a.rKneeX, b.rKneeX, t),
  };
}

export function applyEvaluatedActorMotionToGroup(
  actorObj: THREE.Object3D,
  motion: {
    position: [number, number, number];
    rotationY: number;
    rotationX?: number;
    rotationZ?: number;
    scale?: [number, number, number];
    visible?: boolean;
    walkBlend: number;
    isRunningGait?: boolean;
    stridePhaseRad: number;
    fromPose?: CharacterPose;
    toPose?: CharacterPose;
    poseBlendAlpha?: number;
    lookAtActorId?: string | null;
    headYawDegOffset?: number;
    headPitchDegOffset?: number;
    torsoTwistDegOffset?: number;
    leftHandTarget?: HandIkTarget | null;
    leftHandIkWeight?: number;
    rightHandTarget?: HandIkTarget | null;
    rightHandIkWeight?: number;
    face?: EvaluatedFacialState;
    life?: import('./proceduralLife').EvaluatedProceduralLife;
    timeSec?: number;
  },
  allActorsAtTime?: StageActorNode[],
  contentGroup?: THREE.Group | null
) {
  const b = THREE.MathUtils.clamp(motion.walkBlend, 0, 1);
  const ph = motion.stridePhaseRad;
  const d2r = THREE.MathUtils.degToRad;
  const tSec = motion.timeSec ?? 0;

  if (motion.visible !== undefined) {
    actorObj.visible = motion.visible;
  }
  if (motion.scale) {
    actorObj.scale.set(motion.scale[0], motion.scale[1], motion.scale[2]);
  }

  // Undo any previous additive procedural-life GLB bone delta before mixer evaluation
  const prevGlbLifeApplied = actorObj.userData?.glbLifeApplied as
    | Array<{ bone: THREE.Object3D; invDelta: THREE.Quaternion }>
    | undefined;
  if (prevGlbLifeApplied && prevGlbLifeApplied.length > 0) {
    for (const entry of prevGlbLifeApplied) {
      entry.bone.quaternion.multiply(entry.invDelta);
    }
    actorObj.userData.glbLifeApplied = [];
  }

  // Evaluate deterministic rigged .GLB AnimationMixer clips if present!
  if (actorObj.userData?.glbMixer) {
    const cfg = actorObj.userData.glbActorConfig as
      | {
          animationClip?: string;
          animationSpeed?: number;
          animationLoop?: boolean;
          clipTrack?: import('../types/stage').GlbClipKeyframe[];
        }
      | undefined;
    evaluateGlbAnimationAtTime(
      actorObj,
      cfg?.animationClip,
      cfg?.animationSpeed,
      cfg?.animationLoop,
      cfg?.clipTrack,
      tSec
    );
  }

  // Apply additive procedural life to spine/neck/head bones ONLY when enabled on a .GLB actor!
  if (!actorObj.userData?.animRig && motion.life?.enabled) {
    const applied: Array<{ bone: THREE.Object3D; invDelta: THREE.Quaternion }> = [];
    actorObj.traverse((ch) => {
      if (!(ch as THREE.Bone).isBone || !ch.name) return;
      if (/spine|chest/i.test(ch.name) && applied.length < 4) {
        const dq = new THREE.Quaternion().setFromEuler(
          new THREE.Euler(motion.life!.spinePitchRad * 0.5, 0, motion.life!.spineRollRad * 0.5, 'YXZ')
        );
        ch.quaternion.multiply(dq);
        applied.push({ bone: ch, invDelta: dq.clone().invert() });
      } else if (/neck|head/i.test(ch.name) && !/end|top/i.test(ch.name) && applied.length < 6) {
        const dq = new THREE.Quaternion().setFromEuler(
          new THREE.Euler(
            motion.life!.headPitchRad * 0.5,
            motion.life!.headYawRad * 0.5,
            motion.life!.headRollRad * 0.5,
            'YXZ'
          )
        );
        ch.quaternion.multiply(dq);
        applied.push({ bone: ch, invDelta: dq.clone().invert() });
      }
    });
    actorObj.userData.glbLifeApplied = applied;
  }

  const rig = actorObj.userData?.animRig as
    | {
        height: number;
        upperArmLen: number;
        foreArmLen: number;
        legLen: number;
        thighLen: number;
        headRadius: number;
        browBaseY: number;
        shoulderBaseY?: number;
        chestMesh?: THREE.Mesh;
        bodyRig: THREE.Group;
        spinePivot: THREE.Group;
        headPivot?: THREE.Group;
        leftArm: { shoulder: THREE.Group; elbow: THREE.Group };
        rightArm: { shoulder: THREE.Group; elbow: THREE.Group };
        leftLeg: { hip: THREE.Group; knee: THREE.Group };
        rightLeg: { hip: THREE.Group; knee: THREE.Group };
        faceRig?: {
          leftEye: {
            eyeballPivot: THREE.Group;
            upperLid: THREE.Group;
            lowerLid: THREE.Group;
          };
          rightEye: {
            eyeballPivot: THREE.Group;
            upperLid: THREE.Group;
            lowerLid: THREE.Group;
          };
          leftBrow: THREE.Group;
          rightBrow: THREE.Group;
          jawPivot: THREE.Group;
          mouthCavity: THREE.Mesh;
          lipBar: THREE.Mesh;
        };
        tailRig?: {
          pivots: THREE.Group[];
          curl: number;
          wagAmpDeg: number;
          wagSpeedHz: number;
        } | null;
        base: PoseRigAngles;
      }
    | undefined;

  if (rig) {
    actorObj.position.set(...motion.position);
    actorObj.rotation.set(
      d2r(motion.rotationX ?? 0),
      d2r(motion.rotationY),
      d2r(motion.rotationZ ?? 0),
      'YXZ'
    );

    // 1. Evaluate timed Action Track pose blend (or fallback to static base pose)
    let poseTarget = rig.base;
    if (motion.fromPose && motion.toPose) {
      const pFrom = computePoseRigAngles(
        motion.fromPose,
        rig.height,
        rig.legLen,
        rig.thighLen
      );
      const pTo = computePoseRigAngles(
        motion.toPose,
        rig.height,
        rig.legLen,
        rig.thighLen
      );
      poseTarget = blendPoseRigAngles(
        pFrom,
        pTo,
        THREE.MathUtils.clamp(motion.poseBlendAlpha ?? 1, 0, 1)
      );
    }

    // 2. Biomechanical walk vs run stride cycle overlay
    const isRun = Boolean(motion.isRunningGait);
    const swing = Math.sin(ph);
    const hipAmp = isRun ? 48 : 27;
    const kneeBase = isRun ? 22 : 12;
    const kneeLift = isRun ? 48 : 26;
    const armAmp = isRun ? 44 : 22;
    const elbowBase = isRun ? -72 : -22;

    const lHipWalk = d2r(-hipAmp * swing);
    const rHipWalk = d2r(hipAmp * swing);
    const lKneeWalk = d2r(kneeBase + kneeLift * Math.max(0, Math.sin(ph - 0.55)));
    const rKneeWalk = d2r(
      kneeBase + kneeLift * Math.max(0, Math.sin(ph + Math.PI - 0.55))
    );

    const lArmWalk = d2r(armAmp * swing);
    const rArmWalk = d2r(-armAmp * swing);
    const lElbowWalk = d2r(elbowBase - 14 * Math.max(0, -swing));
    const rElbowWalk = d2r(elbowBase - 14 * Math.max(0, swing));

    const bobAmp = isRun ? 0.042 : 0.018;
    const bounceY =
      -rig.height * bobAmp + Math.abs(Math.cos(ph)) * rig.height * bobAmp;
    const walkSpineX = d2r(isRun ? 16 : 5.5);

    const upperActionActive =
      motion.toPose === 'draw_weapon' ||
      motion.toPose === 'strike_lunge' ||
      motion.toPose === 'defend_block' ||
      motion.toPose === 'point_forward' ||
      motion.toPose === 'hands_raised' ||
      motion.toPose === 'throw' ||
      motion.toPose === 'roar_chant';
    const armWalkWeight = upperActionActive ? b * 0.2 : b;

    const life = motion.life;
    const lifeExp = life?.enabled ? life.chestBreathExpansion : 0;

    rig.bodyRig.position.x = life?.enabled ? life.hipSwayXM : 0;
    rig.bodyRig.position.y = THREE.MathUtils.lerp(poseTarget.bodyY, bounceY, b);
    rig.spinePivot.rotation.x =
      THREE.MathUtils.lerp(
        poseTarget.spineX,
        walkSpineX,
        b * (upperActionActive ? 0.4 : 1)
      ) + (life?.enabled ? life.spinePitchRad : 0);
    rig.spinePivot.rotation.y =
      poseTarget.spineY + d2r(motion.torsoTwistDegOffset || 0);
    rig.spinePivot.rotation.z = life?.enabled ? life.spineRollRad : 0;

    if (rig.chestMesh) {
      rig.chestMesh.scale.set(
        1 + lifeExp * 0.55,
        1 + lifeExp * 0.18,
        0.66 * (1 + lifeExp)
      );
    }

    if (rig.shoulderBaseY !== undefined) {
      rig.leftArm.shoulder.position.y =
        rig.shoulderBaseY +
        (life?.enabled ? life.shoulderRiseM * life.leftArmGate : 0);
      rig.rightArm.shoulder.position.y =
        rig.shoulderBaseY +
        (life?.enabled ? life.shoulderRiseM * life.rightArmGate : 0);
    }

    rig.leftLeg.hip.rotation.x = THREE.MathUtils.lerp(poseTarget.lLegX, lHipWalk, b);
    rig.leftLeg.hip.rotation.z = poseTarget.lLegZ;
    rig.rightLeg.hip.rotation.x = THREE.MathUtils.lerp(poseTarget.rLegX, rHipWalk, b);
    rig.rightLeg.hip.rotation.z = poseTarget.rLegZ;
    rig.leftLeg.knee.rotation.x = THREE.MathUtils.lerp(poseTarget.lKneeX, lKneeWalk, b);
    rig.rightLeg.knee.rotation.x = THREE.MathUtils.lerp(poseTarget.rKneeX, rKneeWalk, b);

    // Reset shoulder rotation mode cleanly before FK / IK
    rig.leftArm.shoulder.rotation.set(
      THREE.MathUtils.lerp(poseTarget.lArmX, lArmWalk, armWalkWeight),
      0,
      poseTarget.lArmZ
    );
    rig.rightArm.shoulder.rotation.set(
      THREE.MathUtils.lerp(poseTarget.rArmX, rArmWalk, armWalkWeight),
      0,
      poseTarget.rArmZ
    );
    rig.leftArm.elbow.rotation.set(
      THREE.MathUtils.lerp(poseTarget.lElbowX, lElbowWalk, armWalkWeight),
      0,
      0
    );
    rig.rightArm.elbow.rotation.set(
      THREE.MathUtils.lerp(poseTarget.rElbowX, rElbowWalk, armWalkWeight),
      0,
      0
    );

    // 3. Head-Turn Eyeline Tracking (`lookAtActorId` + explicit head offsets)
    let residualEyeYawDeg = 0;
    let residualEyePitchDeg = 0;
    if (rig.headPivot) {
      let targetHeadYaw = poseTarget.headY + d2r(motion.headYawDegOffset || 0);
      let targetHeadPitch =
        poseTarget.headX + d2r(motion.headPitchDegOffset || 0);

      if (motion.lookAtActorId && allActorsAtTime) {
        const other = allActorsAtTime.find((a) => a.id === motion.lookAtActorId);
        if (other) {
          const otherH = other.heightMeters ?? 1.8;
          const dx = other.position[0] - motion.position[0];
          const dy =
            other.position[1] +
            otherH * 0.82 -
            (motion.position[1] + rig.height * 0.82);
          const dz = other.position[2] - motion.position[2];
          const horiz = Math.hypot(dx, dz);
          if (horiz > 0.1) {
            const worldHeadingDeg = THREE.MathUtils.radToDeg(Math.atan2(dx, dz));
            const bodyPlusSpineDeg =
              motion.rotationY +
              THREE.MathUtils.radToDeg(rig.spinePivot.rotation.y);
            const relYawDeg =
              ((((worldHeadingDeg - bodyPlusSpineDeg) % 360) + 540) % 360) - 180;
            const clampedYawDeg = THREE.MathUtils.clamp(relYawDeg, -68, 68);
            const relPitchDeg = THREE.MathUtils.clamp(
              -THREE.MathUtils.radToDeg(Math.atan2(dy, horiz)),
              -34,
              34
            );
            // Eyes lead the head slightly (+22% of head gaze angle) for natural living eye contact!
            residualEyeYawDeg = THREE.MathUtils.clamp(relYawDeg * 0.24, -22, 22);
            residualEyePitchDeg = THREE.MathUtils.clamp(relPitchDeg * 0.22, -16, 16);
            targetHeadYaw = d2r(clampedYawDeg) + d2r(motion.headYawDegOffset || 0);
            targetHeadPitch =
              d2r(relPitchDeg) + d2r(motion.headPitchDegOffset || 0);
          }
        }
      }

      rig.headPivot.rotation.y =
        targetHeadYaw + (life?.enabled ? life.headYawRad : 0);
      rig.headPivot.rotation.x =
        targetHeadPitch + (life?.enabled ? life.headPitchRad : 0);
      rig.headPivot.rotation.z = life?.enabled ? life.headRollRad : 0;
    }

    // 4. Expressive 3D Facial Rig (Eyelids, Pupil Direction, Brows, Jaw/Mouth)
    if (rig.faceRig) {
      const f = motion.face;
      const autoRoarOpen = motion.toPose === 'roar_chant' ? 0.82 : 0;
      const baseLids = f?.eyelids ?? 0.18;
      const blinkAdd = life?.enabled ? life.blinkCloseAmount : 0;
      const lids = THREE.MathUtils.clamp(
        baseLids + blinkAdd * (1 - baseLids),
        0,
        1
      );
      const eyeYaw = d2r(
        (f?.eyeYawDeg ?? 0) +
          residualEyeYawDeg +
          (life?.enabled ? life.eyeYawDeg : 0)
      );
      const eyePitch = d2r(
        (f?.eyePitchDeg ?? 0) +
          residualEyePitchDeg +
          (life?.enabled ? life.eyePitchDeg : 0)
      );

      rig.faceRig.leftEye.eyeballPivot.rotation.set(eyePitch, eyeYaw, 0);
      rig.faceRig.rightEye.eyeballPivot.rotation.set(eyePitch, eyeYaw, 0);

      // Upper lid: -0.78 (wide open) -> +0.16 (closed); Lower lid: +0.52 (open) -> -0.05 (closed)
      const upperX = THREE.MathUtils.lerp(-0.78, 0.16, lids);
      const lowerX = THREE.MathUtils.lerp(0.52, -0.05, lids);
      rig.faceRig.leftEye.upperLid.rotation.x = upperX;
      rig.faceRig.rightEye.upperLid.rotation.x = upperX;
      rig.faceRig.leftEye.lowerLid.rotation.x = lowerX;
      rig.faceRig.rightEye.lowerLid.rotation.x = lowerX;

      // Left brow (+X side): negative Z lowers inner (-X) edge (angry); positive Z raises inner edge (worried)
      const lBrowAng = f?.leftBrowAngleDeg ?? 0;
      const rBrowAng = f?.rightBrowAngleDeg ?? 0;
      rig.faceRig.leftBrow.rotation.z = d2r(-lBrowAng);
      rig.faceRig.rightBrow.rotation.z = d2r(rBrowAng);
      rig.faceRig.leftBrow.position.y =
        rig.browBaseY + (f?.leftBrowLift ?? 0) * rig.headRadius * 0.18;
      rig.faceRig.rightBrow.position.y =
        rig.browBaseY + (f?.rightBrowLift ?? 0) * rig.headRadius * 0.18;

      const mouthOpen = Math.max(autoRoarOpen, f?.mouthOpen ?? 0);
      rig.faceRig.jawPivot.rotation.x = d2r(mouthOpen * 34);
      rig.faceRig.mouthCavity.scale.y = Math.max(0.08, mouthOpen * 1.15);
      rig.faceRig.lipBar.rotation.z = d2r((f?.mouthCurve ?? 0) * 8);
    }

    // 5. Animated Articulated Creature Tail (`morphology.tail`)
    if (rig.tailRig && rig.tailRig.pivots.length > 0) {
      const { pivots, curl, wagAmpDeg, wagSpeedHz } = rig.tailRig;
      const omega = wagSpeedHz * Math.PI * 2;
      const actionCurlBoost =
        motion.toPose === 'leap_airborne' ||
        motion.toPose === 'kick' ||
        motion.toPose === 'strike_lunge'
          ? 0.35
          : 0;
      for (let ti = 0; ti < pivots.length; ti++) {
        const tp = pivots[ti];
        const swayY = d2r(
          wagAmpDeg * Math.sin(tSec * omega - ti * 0.65) * (0.5 + ti * 0.18)
        );
        const segCurlX =
          ti === 0
            ? d2r(-68 + (curl + actionCurlBoost) * 16)
            : d2r((curl + actionCurlBoost) * (ti < 3 ? 24 : -18));
        tp.rotation.set(segCurlX, swayY, 0);
      }
    }

    // 6. 2-Bone Analytical Arm IK (`leftHandTarget` / `rightHandTarget`)
    if (contentGroup) {
      if (motion.leftHandTarget && (motion.leftHandIkWeight ?? 0) > 1e-3) {
        const tgt = resolveHandTargetWorldPoint(
          contentGroup,
          motion.leftHandTarget
        );
        if (tgt) {
          applyTwoBoneArmIK(
            rig.spinePivot,
            rig.leftArm,
            rig.upperArmLen,
            rig.foreArmLen,
            tgt,
            motion.leftHandIkWeight ?? 1
          );
        }
      }
      if (motion.rightHandTarget && (motion.rightHandIkWeight ?? 0) > 1e-3) {
        const tgt = resolveHandTargetWorldPoint(
          contentGroup,
          motion.rightHandTarget
        );
        if (tgt) {
          applyTwoBoneArmIK(
            rig.spinePivot,
            rig.rightArm,
            rig.upperArmLen,
            rig.foreArmLen,
            tgt,
            motion.rightHandIkWeight ?? 1
          );
        }
      }
    }
  } else {
    const stepBob = Math.abs(Math.cos(ph)) * 0.022 * b;
    actorObj.position.set(
      motion.position[0],
      motion.position[1] + stepBob,
      motion.position[2]
    );
    actorObj.rotation.set(
      d2r(motion.rotationX ?? 0),
      d2r(motion.rotationY),
      d2r(motion.rotationZ ?? 0),
      'YXZ'
    );
  }
}

function addActorFloorRing(
  root: THREE.Group,
  actor: StageActorNode,
  w: number,
  selected: boolean
) {
  const ringGeo = new THREE.RingGeometry(0.32 * w, 0.38 * w, 28);
  const ringMat = new THREE.MeshBasicMaterial({
    color: selected ? '#facc15' : actor.tint,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: selected ? 0.9 : 0.35,
  });
  const ring = new THREE.Mesh(ringGeo, ringMat);
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.008;
  ring.userData = { isHelperGizmo: true };
  root.add(ring);
}

/**
 * Resolves the exact 3D world landmark point on an actor for `aimBone` (`'eyes' | 'head' |
 * 'chest' | 'pelvis' | 'left_hand' | 'right_hand' | 'weapon_tip' | 'feet'`).
 */
export function getActorFocusPoint(
  actor: StageActorNode,
  aimBone: ActorAimBone = 'eyes'
): THREE.Vector3 {
  const spec = ARCHETYPE_SPECS[actor.archetype] ?? ARCHETYPE_SPECS.hero;
  const h = actor.heightMeters ?? spec.height;
  const yawRad = THREE.MathUtils.degToRad(actor.rotationY || 0);
  const fwdX = Math.sin(yawRad);
  const fwdZ = Math.cos(yawRad);
  // Actor local +X is actor's LEFT side (`cross(up, fwd) = (cos, 0, -sin)`)
  const leftX = Math.cos(yawRad);
  const leftZ = -Math.sin(yawRad);

  let drop = 0;
  if (
    actor.renderMode !== 'cutout' &&
    actor.renderMode !== 'silhouette' &&
    actor.renderMode !== 'glb'
  ) {
    if (actor.pose === 'seated') drop = h * 0.24;
    else if (actor.pose === 'kneeling') drop = h * 0.32;
    else if (actor.pose === 'crouch_stealth') drop = h * 0.22;
    else if (actor.pose === 'strike_lunge') drop = h * 0.13;
  }

  const px = actor.position[0];
  const py = actor.position[1];
  const pz = actor.position[2];

  switch (aimBone) {
    case 'feet':
    case 'left_foot':
    case 'right_foot':
      return new THREE.Vector3(px, py + h * 0.07, pz);
    case 'tail_tip':
      return new THREE.Vector3(
        px - fwdX * h * 0.55,
        Math.max(0.25, py + h * 0.72 - drop),
        pz - fwdZ * h * 0.55
      );
    case 'pelvis':
      return new THREE.Vector3(px, Math.max(0.15, py + h * 0.5 - drop), pz);
    case 'spine':
      return new THREE.Vector3(px, Math.max(0.22, py + h * 0.6 - drop), pz);
    case 'chest':
      return new THREE.Vector3(px, Math.max(0.25, py + h * 0.68 - drop), pz);
    case 'crown':
      return new THREE.Vector3(px, Math.max(0.35, py + h * 0.98 - drop), pz);
    case 'mouth':
      return new THREE.Vector3(
        px + fwdX * h * 0.06,
        Math.max(0.25, py + h * 0.78 - drop),
        pz + fwdZ * h * 0.06
      );
    case 'left_hand': {
      const reach =
        actor.pose === 'hands_raised'
          ? { y: 1.12, fwd: 0.12, side: 0.16 }
          : actor.pose === 'defend_block'
          ? { y: 0.78, fwd: 0.26, side: 0.08 }
          : { y: 0.52, fwd: 0.14, side: 0.17 };
      return new THREE.Vector3(
        px + fwdX * h * reach.fwd + leftX * h * reach.side,
        Math.max(0.15, py + h * reach.y - drop),
        pz + fwdZ * h * reach.fwd + leftZ * h * reach.side
      );
    }
    case 'right_hand':
    case 'weapon_tip': {
      const hasLongWeapon =
        aimBone === 'weapon_tip' &&
        (actor.prop === 'sword' || actor.prop === 'staff' || actor.prop === 'torch');
      const extraFwd = hasLongWeapon ? 0.52 : 0;
      const extraUp = hasLongWeapon && actor.pose === 'draw_weapon' ? 0.35 : hasLongWeapon ? 0.14 : 0;

      const reach =
        actor.pose === 'strike_lunge' || actor.pose === 'point_forward'
          ? { y: 0.76, fwd: 0.38, side: -0.1 }
          : actor.pose === 'draw_weapon'
          ? { y: 0.88, fwd: 0.28, side: -0.18 }
          : actor.pose === 'hands_raised'
          ? { y: 1.12, fwd: 0.12, side: -0.16 }
          : { y: 0.54, fwd: 0.18, side: -0.17 };

      return new THREE.Vector3(
        px + fwdX * (h * reach.fwd + extraFwd) + leftX * h * reach.side,
        Math.max(0.15, py + h * reach.y - drop + extraUp),
        pz + fwdZ * (h * reach.fwd + extraFwd) + leftZ * h * reach.side
      );
    }
    case 'head':
    case 'eyes':
    default: {
      const baseRatio =
        actor.renderMode === 'cutout' ||
        actor.renderMode === 'silhouette' ||
        actor.renderMode === 'glb'
          ? 0.78
          : 0.82;
      return new THREE.Vector3(
        px,
        Math.max(0.25, py + h * baseRatio - drop),
        pz
      );
    }
  }
}

// ============================================================================
// PHASE 4: 3D SCULPTED CLAY BAS-RELIEF BACKDROP, 3D SILHOUETTE FIGURINE & .GLB LOADER
// ============================================================================

const gltfLoader = new GLTFLoader();
const textureLoader = new THREE.TextureLoader();
const cachedGlbAssets = new Map<
  string,
  { scene: THREE.Group; animations: THREE.AnimationClip[] }
>();
const cachedFigurineGeos = new Map<string, THREE.BufferGeometry>();
const cachedTextures = new Map<string, THREE.Texture>();
const cachedReliefPixels = new Map<
  string,
  { width: number; height: number; lum: Float32Array }
>();

const MAX_ASSET_CACHE_SIZE = 24;

function trimBoundedMap<K, V>(
  map: Map<K, V>,
  onEvict?: (val: V) => void
): void {
  while (map.size > MAX_ASSET_CACHE_SIZE) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) break;
    const val = map.get(oldestKey);
    map.delete(oldestKey);
    if (val !== undefined && onEvict) {
      try {
        onEvict(val);
      } catch {
        // ignore eviction cleanup error
      }
    }
  }
}

function getCachedSrgbTexture(url: string): THREE.Texture {
  const existing = cachedTextures.get(url);
  if (existing) return existing;
  const tex = textureLoader.load(url, () => {
    notifyAsyncStageAssetLoaded();
  });
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.userData = { isSharedCached: true };
  cachedTextures.set(url, tex);
  trimBoundedMap(cachedTextures, (oldTex) => {
    oldTex.userData = {};
    oldTex.dispose();
  });
  return tex;
}

/**
 * Full-Color Background-Removed Character Cutout Standee:
 * - Stands upright in the 3D uploaded environment at exact `targetHeightMeters`
 * - Casts a real character-shaped 3D ground shadow (`customDepthMaterial` with alphaTest)
 * - Carries an invisible watertight 3D silhouette backing mesh that activates during Depth Map Pass
 *   so Normalized Depth exports have crisp character silhouettes (never a rectangle!)
 */
function attachPhotoCutoutStandee(
  parent: THREE.Group,
  photoCutoutUrl: string,
  silhouetteUrl: string,
  targetHeightMeters: number,
  cutoutAspect: number,
  clayMat: THREE.MeshStandardMaterial,
  actorId: string,
  billboardToCamera: boolean
): void {
  const pivot = new THREE.Group();
  pivot.userData = {
    isBillboardPivot: billboardToCamera,
  };
  parent.add(pivot);

  const tex = getCachedSrgbTexture(photoCutoutUrl);
  const cardW = Math.max(0.28, targetHeightMeters * cutoutAspect);
  const cardGeo = new THREE.PlaneGeometry(cardW, targetHeightMeters);

  const cardMat = new THREE.MeshStandardMaterial({
    map: tex,
    emissiveMap: tex,
    emissive: new THREE.Color('#ffffff'),
    emissiveIntensity: 0.38,
    roughness: 0.85,
    metalness: 0.0,
    alphaTest: 0.24,
    transparent: true,
    side: THREE.DoubleSide,
  });

  const cardMesh = new THREE.Mesh(cardGeo, cardMat);
  cardMesh.position.y = targetHeightMeters / 2;
  cardMesh.castShadow = true;
  cardMesh.receiveShadow = false;
  cardMesh.customDepthMaterial = new THREE.MeshDepthMaterial({
    depthPacking: THREE.RGBADepthPacking,
    map: tex,
    alphaTest: 0.28,
  });
  cardMesh.userData = {
    nodeType: 'actor',
    nodeId: actorId,
    isAlphaCutoutCard: true,
  };
  pivot.add(cardMesh);

  // Watertight 3D silhouette mesh hidden during normal Photo/Clay view, activated during Depth Map Pass!
  const depthProxyHolder = new THREE.Group();
  depthProxyHolder.visible = false;
  depthProxyHolder.userData = { isDepthOnlyProxy: true };
  attachSculptedClayFigurine(
    depthProxyHolder,
    silhouetteUrl,
    targetHeightMeters,
    clayMat,
    clayMat,
    actorId,
    false,
    false,
    '#ffffff'
  );
  pivot.add(depthProxyHolder);
}

function attachNormalizedClayGlb(
  parent: THREE.Group,
  glbUrl: string,
  targetHeightMeters: number,
  clayMat: THREE.MeshStandardMaterial,
  nodeType: 'actor' | 'prop',
  nodeId: string,
  preserveOriginalMaterials = true,
  preserveMetricScale = false,
  metricScaleVec: [number, number, number] = [1, 1, 1]
): void {
  const mountClone = (asset: {
    scene: THREE.Group;
    animations: THREE.AnimationClip[];
  }) => {
    // SkeletonUtils.clone preserves THREE.SkinnedMesh bone bindings!
    const clone = SkeletonUtils.clone(asset.scene) as THREE.Group;
    if (preserveMetricScale) {
      clone.scale.set(
        metricScaleVec[0] || 1,
        metricScaleVec[1] || 1,
        metricScaleVec[2] || 1
      );
      clone.position.set(0, 0, 0);
    } else {
      const box = new THREE.Box3().setFromObject(clone);
      const size = new THREE.Vector3();
      box.getSize(size);

      const rawH = Math.max(0.01, size.y);
      const uniformScale = targetHeightMeters / rawH;
      clone.scale.setScalar(uniformScale);

      const scaledBox = new THREE.Box3().setFromObject(clone);
      const scaledCenter = new THREE.Vector3();
      scaledBox.getCenter(scaledCenter);
      clone.position.set(-scaledCenter.x, -scaledBox.min.y, -scaledCenter.z);
    }

    const sockets: Record<string, THREE.Object3D> = {};

    clone.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        const m = child as THREE.Mesh;
        if (!preserveOriginalMaterials || !m.material) {
          m.material = clayMat;
        }
        m.castShadow = true;
        m.receiveShadow = true;
        m.userData = { ...m.userData, nodeType, nodeId };
      }

      const nm = (child.name || '').toLowerCase();
      if (nm) {
        if (!sockets.right_hand && /right.?hand|hand.?r\b|hand_r|wrist.?r/.test(nm)) {
          sockets.right_hand = child;
        } else if (!sockets.left_hand && /left.?hand|hand.?l\b|hand_l|wrist.?l/.test(nm)) {
          sockets.left_hand = child;
        } else if (!sockets.crown && /crown|headtop|head_end/.test(nm)) {
          sockets.crown = child;
        } else if (!sockets.head && /\bhead\b/.test(nm)) {
          sockets.head = child;
        } else if (!sockets.chest && /chest|spine2|upper_?body/.test(nm)) {
          sockets.chest = child;
        } else if (!sockets.pelvis && /hips|pelvis/.test(nm)) {
          sockets.pelvis = child;
        } else if (!sockets.right_foot && /right.?foot|foot.?r\b|foot_r/.test(nm)) {
          sockets.right_foot = child;
        } else if (!sockets.left_foot && /left.?foot|foot.?l\b|foot_l/.test(nm)) {
          sockets.left_foot = child;
        } else if (!sockets.tail_tip && /tail/.test(nm)) {
          sockets.tail_tip = child;
        }
      }
    });

    if (Object.keys(sockets).length > 0) {
      if (!sockets.crown && sockets.head) sockets.crown = sockets.head;
      if (!sockets.eyes && sockets.head) sockets.eyes = sockets.head;
      parent.userData.sockets = { ...(parent.userData.sockets || {}), ...sockets };
    }

    if (asset.animations && asset.animations.length > 0) {
      const mixer = new THREE.AnimationMixer(clone);
      parent.userData.glbMixer = mixer;
      parent.userData.glbClips = asset.animations;
      parent.userData.availableClipNames = asset.animations.map((c) => c.name);
      // Apply frame 0 pose immediately
      const cfg = parent.userData.glbActorConfig;
      evaluateGlbAnimationAtTime(
        parent,
        cfg?.animationClip,
        cfg?.animationSpeed,
        cfg?.animationLoop,
        cfg?.clipTrack,
        0
      );
    }

    parent.add(clone);
  };

  const cached = cachedGlbAssets.get(glbUrl);
  if (cached) {
    mountClone(cached);
    return;
  }

  gltfLoader.load(
    glbUrl,
    (gltf) => {
      gltf.scene.traverse((obj) => {
        const m = obj as THREE.Mesh;
        if (m.isMesh) {
          if (m.geometry) {
            m.geometry.userData = { ...m.geometry.userData, isSharedCached: true };
          }
          const mats = Array.isArray(m.material)
            ? m.material
            : m.material
            ? [m.material]
            : [];
          for (const mat of mats) {
            mat.userData = { ...mat.userData, isSharedCached: true };
            const rec = mat as unknown as Record<string, unknown>;
            for (const k of [
              'map',
              'normalMap',
              'roughnessMap',
              'metalnessMap',
              'emissiveMap',
              'aoMap',
            ]) {
              const t = rec[k] as THREE.Texture | undefined;
              if (t && t.isTexture) {
                t.userData = { ...t.userData, isSharedCached: true };
              }
            }
          }
        }
      });
      const entry = {
        scene: gltf.scene,
        animations: gltf.animations || [],
      };
      cachedGlbAssets.set(glbUrl, entry);
      trimBoundedMap(cachedGlbAssets);
      mountClone(entry);
      notifyAsyncStageAssetLoaded();
    },
    undefined,
    () => {
      const fallback = new THREE.Mesh(
        new THREE.CylinderGeometry(0.25, 0.3, targetHeightMeters, 14),
        clayMat
      );
      fallback.position.y = targetHeightMeters / 2;
      fallback.castShadow = true;
      fallback.receiveShadow = true;
      fallback.userData = { nodeType, nodeId };
      parent.add(fallback);
    }
  );
}

/**
 * Builds a watertight 3D extruded clay relief mesh from an actor's silhouette cutout image.
 * Zero transparent planes: casts true character-shaped 3D shadows AND renders cleanly in Depth Map!
 */
function attachSculptedClayFigurine(
  parent: THREE.Group,
  cutoutUrl: string,
  targetHeightMeters: number,
  bodyMat: THREE.MeshStandardMaterial,
  plinthMat: THREE.MeshStandardMaterial,
  actorId: string,
  showEyeline: boolean,
  selected: boolean,
  tint: string
): void {
  // Sculptor pedestal base disc
  const plinth = new THREE.Mesh(
    new THREE.CylinderGeometry(0.28, 0.32, 0.05, 20),
    plinthMat
  );
  plinth.position.y = 0.025;
  plinth.castShadow = true;
  plinth.receiveShadow = true;
  plinth.userData = { nodeType: 'actor', nodeId: actorId };
  parent.add(plinth);

  if (showEyeline) {
    const sightGeo = new THREE.CylinderGeometry(0.01, 0.01, 1.0, 6);
    const sightMat = new THREE.MeshBasicMaterial({
      color: selected ? '#facc15' : tint,
      transparent: true,
      opacity: 0.65,
    });
    const sightRay = new THREE.Mesh(sightGeo, sightMat);
    sightRay.rotation.x = Math.PI / 2;
    sightRay.position.set(0, targetHeightMeters * 0.82, 0.58);
    sightRay.userData = { isHelperGizmo: true };
    parent.add(sightRay);
  }

  const mountGeo = (unitGeo: THREE.BufferGeometry) => {
    const mesh = new THREE.Mesh(unitGeo, bodyMat);
    mesh.scale.setScalar(targetHeightMeters - 0.05);
    mesh.position.y = 0.05;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.userData = { nodeType: 'actor', nodeId: actorId };
    parent.add(mesh);
  };

  const cached = cachedFigurineGeos.get(cutoutUrl);
  if (cached) {
    mountGeo(cached);
    return;
  }

  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    const cols = 40;
    const rows = 60;
    const aspect = img.naturalWidth / Math.max(1, img.naturalHeight);
    const canvas = document.createElement('canvas');
    canvas.width = cols;
    canvas.height = rows;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(img, 0, 0, cols, rows);
    const d = ctx.getImageData(0, 0, cols, rows).data;

    const unitW = Math.min(0.95, Math.max(0.28, aspect));
    const cellW = unitW / cols;
    const cellH = 1.0 / rows;

    const positions: number[] = [];
    const pushBox = (
      x0: number,
      y0: number,
      z0: number,
      x1: number,
      y1: number,
      z1: number
    ) => {
      // Front (+Z)
      positions.push(x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y0, z1, x1, y1, z1, x0, y1, z1);
      // Back (-Z)
      positions.push(x1, y0, z0, x0, y0, z0, x0, y1, z0, x1, y0, z0, x0, y1, z0, x1, y1, z0);
      // Left / Right / Top / Bottom sides for solid 3D profile thickness
      positions.push(x0, y0, z0, x0, y0, z1, x0, y1, z1, x0, y0, z0, x0, y1, z1, x0, y1, z0);
      positions.push(x1, y0, z1, x1, y0, z0, x1, y1, z0, x1, y0, z1, x1, y1, z0, x1, y1, z1);
      positions.push(x0, y1, z1, x1, y1, z1, x1, y1, z0, x0, y1, z1, x1, y1, z0, x0, y1, z0);
      positions.push(x0, y0, z0, x1, y0, z0, x1, y0, z1, x0, y0, z0, x1, y0, z1, x0, y0, z1);
    };

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const idx = (r * cols + c) * 4;
        if (d[idx + 3] < 110) continue;
        const lum = (0.299 * d[idx] + 0.587 * d[idx + 1] + 0.114 * d[idx + 2]) / 255;
        // Center horizontally; flip Y so row 0 is top of head (y = 1) and row rows-1 is feet (y = 0)
        // Mirror X slightly so facing +Z matches front view
        const x0 = -unitW / 2 + c * cellW;
        const x1 = x0 + cellW * 1.02;
        const y0 = (rows - 1 - r) * cellH;
        const y1 = y0 + cellH * 1.02;
        const halfThick = 0.038 + lum * 0.042;
        pushBox(x0, y0, -halfThick, x1, y1, halfThick);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.computeVertexNormals();
    geo.userData = { isSharedCached: true };
    cachedFigurineGeos.set(cutoutUrl, geo);
    trimBoundedMap(cachedFigurineGeos, (oldGeo) => {
      oldGeo.userData = {};
      oldGeo.dispose();
    });
    mountGeo(geo);
    notifyAsyncStageAssetLoaded();
  };
  img.src = cutoutUrl;
}

/**
 * Ray-Unprojected 3D Walkable Photo-Depth Stage (`PhotoStageConfig`):
 * Unprojects every pixel `(u, v)` from the Reference Start Camera onto a continuous 3D ground
 * pathway (`y ~ 0`) + curved wrap-around side & backdrop dome with local image relief.
 * - From the Start Camera, matches the uploaded location photo 100% pixel-for-pixel.
 * - Flying forward/sideways/upward produces genuine 3D ground perspective & depth parallax.
 * - Toggleable 1-click between `photo` (actual uploaded photo receiving real 3D actor shadows!)
 *   and `clay` (pure Matte Sculptor Clay 3D terrain!).
 * - Marked `isStageSurface: true` so clicking anywhere on the 3D location places characters directly on that spot!
 */
export function buildPhotoEnvironmentStage(
  photoStage: PhotoStageConfig
): THREE.Group {
  const group = new THREE.Group();
  group.name = 'zion-photo-3d-stage';
  if (!photoStage.visible) return group;

  const segX = 128;
  const segY = 96;
  const geo = new THREE.PlaneGeometry(2, 2, segX, segY);

  const fovDeg = focalLengthToVerticalFov(
    photoStage.refFocalMm,
    photoStage.imageAspect
  );
  const tanHalfV = Math.tan(THREE.MathUtils.degToRad(fovDeg) / 2);
  const tanHalfH = tanHalfV * photoStage.imageAspect;

  const smoothMin = (a: number, b: number, k: number) => {
    const h = Math.max(k - Math.abs(a - b), 0) / k;
    return Math.min(a, b) - h * h * k * 0.25;
  };

  const applyUnprojection = (sample?: {
    width: number;
    height: number;
    lum: Float32Array;
  }) => {
    const pos = geo.attributes.position;
    const uv = geo.attributes.uv;
    const farWallDist = 13.8;
    // Horizon NDC Y (`+1` = top, `-1` = bottom): horizonRatio is measured from top (0..1)
    const horizonNdcY = 1 - 2 * photoStage.horizonRatio;

    for (let i = 0; i < pos.count; i++) {
      const u = uv.getX(i); // 0..1 left-to-right
      const v = uv.getY(i); // 0..1 bottom-to-top
      const ndcX = (u - 0.5) * 2;
      const ndcY = (v - 0.5) * 2;

      const dirX = ndcX * tanHalfH;
      const dirY = ndcY * tanHalfV;

      // Ground plane ray distance (`Y_world = 0`) below horizon
      const effectiveDownSlope = Math.max(
        0.045,
        -(ndcY - Math.max(-0.05, horizonNdcY)) * tanHalfV
      );
      const zGround =
        ndcY < horizonNdcY
          ? photoStage.refCamY / effectiveDownSlope
          : farWallDist + 4;

      let zDepth = smoothMin(zGround, farWallDist, 2.4);

      // Wrap left/right edges gently forward above the floor so panning/trucking has 3D side enclosure
      const aboveFloor = THREE.MathUtils.smoothstep(
        ndcY,
        horizonNdcY - 0.35,
        horizonNdcY + 0.25
      );
      const sideWrap =
        -1.9 * photoStage.depthStrength * (ndcX * ndcX) * aboveFloor;
      zDepth += sideWrap;

      if (sample) {
        const px = Math.min(sample.width - 1, Math.floor(u * sample.width));
        const py = Math.min(
          sample.height - 1,
          Math.floor((1 - v) * sample.height)
        );
        const closeness = sample.lum[py * sample.width + px]; // 0..1
        const edgeFade = Math.sin(u * Math.PI) * Math.sin(v * Math.PI);
        // Stronger relief on walls/trees/foliage, subtle stone relief on walkable floor
        const reliefAmp = (0.3 + 0.7 * aboveFloor) * photoStage.depthStrength;
        zDepth -= (closeness - 0.38) * 1.35 * reliefAmp * (0.35 + 0.65 * edgeFade);
      }

      zDepth = THREE.MathUtils.clamp(zDepth, 1.5, 16.5);

      const worldX = zDepth * dirX;
      const worldY = Math.max(-0.02, photoStage.refCamY + zDepth * dirY);
      const worldZ = photoStage.refCamZ - zDepth;

      pos.setXYZ(i, worldX, worldY, worldZ);
    }

    pos.needsUpdate = true;
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    geo.computeBoundingBox();
  };

  const cached = cachedReliefPixels.get(photoStage.heightMapUrl);
  if (cached) {
    applyUnprojection(cached);
  } else {
    // Immediate analytical ground+bowl unprojection on frame 0, refined as soon as heightmap loads
    applyUnprojection();
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      const w = 128;
      const h = 96;
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const ctx = c.getContext('2d')!;
      ctx.drawImage(img, 0, 0, w, h);
      const data = ctx.getImageData(0, 0, w, h).data;
      const lum = new Float32Array(w * h);
      for (let i = 0; i < w * h; i++) {
        lum[i] = data[i * 4] / 255;
      }
      const entry = { width: w, height: h, lum };
      cachedReliefPixels.set(photoStage.heightMapUrl, entry);
      trimBoundedMap(cachedReliefPixels);
      applyUnprojection(entry);
      notifyAsyncStageAssetLoaded();
    };
    img.src = photoStage.heightMapUrl;
  }

  let mat: THREE.MeshStandardMaterial;
  if (photoStage.lookMode === 'photo') {
    const tex = getCachedSrgbTexture(photoStage.sourceImageUrl);
    mat = new THREE.MeshStandardMaterial({
      map: tex,
      emissiveMap: tex,
      emissive: new THREE.Color('#ffffff'),
      emissiveIntensity: 0.48,
      roughness: 0.92,
      metalness: 0.0,
      side: THREE.DoubleSide,
    });
  } else {
    mat = createClayMaterial(photoStage.clayTint, { roughness: 0.88 });
    mat.side = THREE.DoubleSide;
  }

  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  mesh.castShadow = false;
  mesh.userData = { isStageSurface: true };
  group.add(mesh);

  return group;
}
