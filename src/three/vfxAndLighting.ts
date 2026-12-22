import * as THREE from 'three';
import { Reflector } from 'three/examples/jsm/objects/Reflector.js';
import type {
  LightingPreset,
  LightKeyframe,
  StageActorNode,
  StageAtmosphereConfig,
  StageLightNode,
  StagePropNode,
} from '../types/stage';
import {
  applyAttachmentToThreeObject,
  applyEaseCurve,
  isAttachmentActiveAtTime,
} from './objectAnimation';

// ============================================================================
// 1. PROCEDURAL DETERMINISTIC VFX PRIMITIVES (FIRE, LAVA, SEE-THROUGH SMOKE, MIRROR)
// ============================================================================

export function buildFireVfxPrimitive(
  sx: number,
  sy: number,
  sz: number,
  tint?: string
): THREE.Group {
  const holder = new THREE.Group();
  const baseColor = new THREE.Color(tint || '#ff5a00');

  const makeFlameMaterial = (phaseOffset: number) =>
    new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uPhase: { value: phaseOffset },
        uColorCore: { value: new THREE.Color('#fff4b8') },
        uColorMid: { value: baseColor },
        uColorOuter: { value: new THREE.Color('#991b00') },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        uniform float uTime;
        uniform float uPhase;
        void main() {
          vUv = uv;
          vec3 p = position;
          float h = clamp(uv.y, 0.0, 1.0);
          p.x += sin(uTime * 6.5 + h * 5.2 + uPhase) * 0.09 * h * h;
          p.z += cos(uTime * 5.3 + h * 4.6 + uPhase * 1.3) * 0.07 * h * h;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec2 vUv;
        uniform float uTime;
        uniform float uPhase;
        uniform vec3 uColorCore;
        uniform vec3 uColorMid;
        uniform vec3 uColorOuter;

        float hash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
        }
        float noise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(hash(i + vec2(0.0, 0.0)), hash(i + vec2(1.0, 0.0)), u.x),
            mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
            u.y
          );
        }
        float fbm(vec2 p) {
          float v = 0.0;
          float a = 0.5;
          for (int i = 0; i < 4; i++) {
            v += a * noise(p);
            p *= 2.05;
            a *= 0.5;
          }
          return v;
        }

        void main() {
          vec2 uv = vUv;
          float xCentered = abs(uv.x - 0.5) * 2.0;
          float taper = mix(0.92, 0.08, pow(uv.y, 0.85));
          float n = fbm(vec2(uv.x * 3.8 + uPhase, uv.y * 4.4 - uTime * 3.4));
          float shape = (1.0 - smoothstep(taper * 0.35, taper, xCentered - (n - 0.5) * 0.42));
          float vertFade = smoothstep(0.0, 0.14, uv.y) * (1.0 - smoothstep(0.55, 1.0, uv.y));
          float intensity = clamp(shape * vertFade * (0.75 + 0.55 * n), 0.0, 1.0);
          if (intensity < 0.03) discard;

          vec3 col = mix(uColorOuter, uColorMid, smoothstep(0.1, 0.55, intensity));
          col = mix(col, uColorCore, smoothstep(0.58, 0.95, intensity * (1.15 - uv.y * 0.55)));
          gl_FragColor = vec4(col * 1.45, intensity * 0.92);
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });

  // 3 crossed flame sheets so fire reads volumetrically from 360 degrees!
  const w = Math.max(0.25, sx);
  const h = Math.max(0.35, sy);
  for (let i = 0; i < 3; i++) {
    const mat = makeFlameMaterial(i * 2.1);
    const plane = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h, 8, 18),
      mat
    );
    plane.position.y = h * 0.5;
    plane.rotation.y = (i * Math.PI) / 3;
    plane.userData = { isTranslucentVfx: true, vfxMaterial: mat };
    holder.add(plane);
  }

  // Glowing ember coal bed + practical fire light
  const emberMat = new THREE.MeshStandardMaterial({
    color: '#26130d',
    emissive: baseColor,
    emissiveIntensity: 2.2,
    roughness: 0.9,
  });
  const coals = new THREE.Mesh(
    new THREE.CylinderGeometry(w * 0.28, w * 0.38, Math.min(0.12, h * 0.1), 12),
    emberMat
  );
  coals.position.y = Math.min(0.06, h * 0.05);
  coals.scale.z = Math.max(0.4, sz / Math.max(0.01, sx));
  holder.add(coals);

  const fireLight = new THREE.PointLight(
    tint || '#ff7b24',
    Math.min(18, 2.5 * Math.max(w, h)),
    Math.max(9, h * 7.5),
    1.6
  );
  fireLight.position.set(0, h * 0.45, 0);
  fireLight.userData = { isFireAutoLight: true, baseIntensity: fireLight.intensity };
  holder.add(fireLight);

  return holder;
}

export function buildLavaVfxPrimitive(
  sx: number,
  sy: number,
  sz: number,
  tint?: string
): THREE.Group {
  const holder = new THREE.Group();
  const hotCol = new THREE.Color(tint || '#ff4500');

  const lavaMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uHotColor: { value: hotCol },
      uScaleXZ: { value: new THREE.Vector2(Math.max(1, sx * 0.45), Math.max(1, sz * 0.45)) },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vWorldPos;
      uniform float uTime;
      void main() {
        vUv = uv;
        vec3 p = position;
        vec4 wp = modelMatrix * vec4(p, 1.0);
        p.y += sin(wp.x * 1.4 + uTime * 1.3) * cos(wp.z * 1.3 - uTime * 1.1) * 0.035;
        vWorldPos = (modelMatrix * vec4(p, 1.0)).xyz;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vWorldPos;
      uniform float uTime;
      uniform vec3 uHotColor;
      uniform vec2 uScaleXZ;

      float hash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
      }
      float noise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(hash(i + vec2(0.0, 0.0)), hash(i + vec2(1.0, 0.0)), u.x),
          mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
          u.y
        );
      }
      float fbm(vec2 p) {
        float v = 0.0;
        float a = 0.5;
        for (int i = 0; i < 4; i++) {
          v += a * noise(p);
          p *= 2.1;
          a *= 0.5;
        }
        return v;
      }

      void main() {
        vec2 p = vUv * uScaleXZ * 2.2;
        float flow1 = fbm(p + vec2(uTime * 0.16, -uTime * 0.11));
        float flow2 = fbm(p * 1.9 - vec2(uTime * 0.12, uTime * 0.19) + flow1 * 1.4);
        float crack = 1.0 - abs(flow2 - 0.5) * 2.0;
        float magma = pow(clamp(crack, 0.0, 1.0), 3.4);

        vec3 basaltCrust = vec3(0.08, 0.025, 0.018);
        vec3 deepCrimson = vec3(0.58, 0.06, 0.01);
        vec3 moltenOrange = clamp(uHotColor, vec3(0.0), vec3(1.0));
        vec3 incandescentVein = vec3(1.0, 0.72, 0.14);

        vec3 col = mix(basaltCrust, deepCrimson, smoothstep(0.18, 0.52, magma));
        col = mix(col, moltenOrange, smoothstep(0.48, 0.82, magma));
        col = mix(col, incandescentVein, smoothstep(0.84, 0.99, magma));
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });

  const h = Math.max(0.08, sy);
  const geo = new THREE.BoxGeometry(sx, h, sz, 24, 1, 24);
  const mesh = new THREE.Mesh(geo, lavaMat);
  mesh.position.y = h / 2;
  mesh.userData = { vfxMaterial: lavaMat };
  holder.add(mesh);

  const lavaGlow = new THREE.PointLight(
    tint || '#ff4d00',
    Math.min(22, 1.6 * Math.sqrt(sx * sz)),
    Math.max(12, Math.max(sx, sz) * 2.2),
    1.5
  );
  lavaGlow.position.set(0, h + 0.65, 0);
  lavaGlow.userData = { isFireAutoLight: true, baseIntensity: lavaGlow.intensity };
  holder.add(lavaGlow);

  return holder;
}

export function buildSmokeVolumeVfxPrimitive(
  sx: number,
  sy: number,
  sz: number,
  tint?: string,
  opacity = 0.42
): THREE.Group {
  const holder = new THREE.Group();
  const smokeColor = new THREE.Color(tint || '#9ca3af');
  const clampedOpacity = THREE.MathUtils.clamp(opacity, 0.05, 0.92);

  const makeSmokeMat = (seed: number) =>
    new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uSeed: { value: seed },
        uColor: { value: smokeColor },
        uOpacity: { value: clampedOpacity },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec2 vUv;
        uniform float uTime;
        uniform float uSeed;
        uniform vec3 uColor;
        uniform float uOpacity;

        float hash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
        }
        float noise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(hash(i + vec2(0.0, 0.0)), hash(i + vec2(1.0, 0.0)), u.x),
            mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
            u.y
          );
        }
        float fbm(vec2 p) {
          float v = 0.0;
          float a = 0.5;
          for (int i = 0; i < 4; i++) {
            v += a * noise(p);
            p *= 2.02;
            a *= 0.5;
          }
          return v;
        }

        void main() {
          vec2 centered = (vUv - 0.5) * 2.0;
          float radial = 1.0 - smoothstep(0.18, 1.0, length(centered));
          float n = fbm(vUv * 3.4 + vec2(uTime * 0.14 + uSeed, -uTime * 0.19));
          float alpha = radial * smoothstep(0.24, 0.82, n) * uOpacity;
          if (alpha < 0.01) discard;
          gl_FragColor = vec4(uColor * (0.78 + 0.38 * n), alpha);
        }
      `,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

  // Layered multi-slice see-through volume across Z and X so camera can fly straight through the mist!
  const slices = 5;
  for (let i = 0; i < slices; i++) {
    const frac = slices > 1 ? i / (slices - 1) - 0.5 : 0;
    const matZ = makeSmokeMat(i * 1.7);
    const pZ = new THREE.Mesh(new THREE.PlaneGeometry(sx, sy), matZ);
    pZ.position.set(0, sy * 0.5, frac * sz * 0.85);
    pZ.userData = { isTranslucentVfx: true, vfxMaterial: matZ };
    holder.add(pZ);
  }
  const matCross = makeSmokeMat(9.4);
  const pX = new THREE.Mesh(new THREE.PlaneGeometry(sz, sy), matCross);
  pX.rotation.y = Math.PI / 2;
  pX.position.set(0, sy * 0.5, 0);
  pX.userData = { isTranslucentVfx: true, vfxMaterial: matCross };
  holder.add(pX);

  return holder;
}

export function buildPlanarMirrorPrimitive(
  sx: number,
  sy: number,
  sz: number,
  tint?: string
): THREE.Group {
  const holder = new THREE.Group();
  const w = Math.max(0.3, sx);
  const h = Math.max(0.3, sy);
  const d = Math.max(0.06, sz);

  // Dark stone / obsidian backing frame
  const frameMat = new THREE.MeshStandardMaterial({
    color: '#1e2128',
    roughness: 0.72,
    metalness: 0.18,
  });
  const backing = new THREE.Mesh(new THREE.BoxGeometry(w + 0.08, h + 0.08, d), frameMat);
  backing.position.set(0, h / 2, -d / 2);
  backing.castShadow = true;
  backing.receiveShadow = true;
  holder.add(backing);

  // Live Three.js Planar Reflector facing +Z (rotate prop via rotationY to face any direction!)
  const mirrorGeo = new THREE.PlaneGeometry(w, h);
  const reflector = new Reflector(mirrorGeo, {
    clipBias: 0.003,
    textureWidth: 1024,
    textureHeight: 1024,
    color: tint || '#cfd8e3',
  });
  reflector.position.set(0, h / 2, 0.012);
  reflector.userData = {
    isMirrorReflector: true,
    savedOnBeforeRender: reflector.onBeforeRender,
  };
  holder.add(reflector);

  return holder;
}

export function updateVfxAndMirrorsForPass(
  contentGroup: THREE.Group,
  timeSec: number,
  isClayPass: boolean
): void {
  contentGroup.traverse((obj) => {
    const ud = obj.userData;
    if (!ud) return;

    if (ud.isTranslucentVfx) {
      // Translucent fire tongues & smoke mist are see-through in Clay and invisible in Depth/LineArt/Skeleton/Normal!
      obj.visible = isClayPass;
    }

    if (ud.vfxMaterial && ud.vfxMaterial.uniforms?.uTime) {
      ud.vfxMaterial.uniforms.uTime.value = timeSec;
    }

    if (ud.isFireAutoLight && (obj as THREE.PointLight).isPointLight) {
      const pl = obj as THREE.PointLight;
      const base = Number(ud.baseIntensity ?? pl.intensity);
      const flick =
        1 +
        0.14 *
          (Math.sin(timeSec * 13.7) * 0.5 +
            Math.sin(timeSec * 27.9 + 1.2) * 0.35 +
            Math.cos(timeSec * 43.1) * 0.15);
      pl.intensity = base * flick;
    }

    if (ud.isMirrorReflector) {
      // Only run recursive mirror render during Clay pass; disable onBeforeRender during overrideMaterial passes!
      if (isClayPass && ud.savedOnBeforeRender) {
        obj.onBeforeRender = ud.savedOnBeforeRender;
      } else {
        obj.onBeforeRender = () => {};
      }
    }
  });
}

// ============================================================================
// 2. EPIC-SCALE (250m+) SHADOW/DEPTH BOUNDS & PLACEABLE FADING 3D LIGHTS
// ============================================================================

export function computeStageSpatialBounds(
  props: StagePropNode[],
  actors: StageActorNode[],
  cameraPos?: THREE.Vector3
): {
  center: THREE.Vector3;
  spanM: number;
  depthNearM: number;
  depthFarM: number;
} {
  const box = new THREE.Box3();
  let count = 0;

  for (const p of props) {
    if (p.visible === false) continue;
    const halfX = Math.max(0.5, (p.scale?.[0] ?? 1) * 0.55);
    const halfY = Math.max(0.5, p.scale?.[1] ?? 1);
    const halfZ = Math.max(0.5, (p.scale?.[2] ?? 1) * 0.55);
    box.expandByPoint(
      new THREE.Vector3(
        p.position[0] - halfX,
        p.position[1],
        p.position[2] - halfZ
      )
    );
    box.expandByPoint(
      new THREE.Vector3(
        p.position[0] + halfX,
        p.position[1] + halfY,
        p.position[2] + halfZ
      )
    );
    count++;
  }

  for (const a of actors) {
    if (a.visible === false) continue;
    const h = a.heightMeters ?? 1.85;
    box.expandByPoint(new THREE.Vector3(a.position[0] - 0.6, a.position[1], a.position[2] - 0.6));
    box.expandByPoint(new THREE.Vector3(a.position[0] + 0.6, a.position[1] + h, a.position[2] + 0.6));
    count++;
  }

  if (count === 0) {
    return {
      center: new THREE.Vector3(0, 1.5, 0),
      spanM: 24,
      depthNearM: 0.35,
      depthFarM: 28,
    };
  }

  const center = new THREE.Vector3();
  const size = new THREE.Vector3();
  box.getCenter(center);
  box.getSize(size);
  const spanM = Math.max(16, Math.hypot(size.x, size.z), size.y);

  let depthNearM = 0.35;
  let depthFarM = Math.max(24, spanM * 1.25);

  if (cameraPos) {
    // Measure actual min/max distance from camera to stage bounding box corners so a 118m hall uses full [0..1] depth range!
    const corners = [
      new THREE.Vector3(box.min.x, box.min.y, box.min.z),
      new THREE.Vector3(box.max.x, box.min.y, box.min.z),
      new THREE.Vector3(box.min.x, box.max.y, box.min.z),
      new THREE.Vector3(box.max.x, box.max.y, box.min.z),
      new THREE.Vector3(box.min.x, box.min.y, box.max.z),
      new THREE.Vector3(box.max.x, box.min.y, box.max.z),
      new THREE.Vector3(box.min.x, box.max.y, box.max.z),
      new THREE.Vector3(box.max.x, box.max.y, box.max.z),
    ];
    let maxD = 12;
    for (const c of corners) {
      const d = cameraPos.distanceTo(c);
      if (d > maxD) maxD = d;
    }
    depthFarM = THREE.MathUtils.clamp(maxD * 1.08, 18, 320);
  }

  return { center, spanM, depthNearM, depthFarM };
}

function evaluateLightAtTime(
  light: StageLightNode,
  timeSec: number
): {
  intensity: number;
  color: THREE.Color;
  position: [number, number, number];
  targetPosition: [number, number, number] | undefined;
  visible: boolean;
} {
  const baseColor = new THREE.Color(light.color || '#ffffff');
  let intensity = Number(light.intensity ?? 4);
  let color = baseColor.clone();
  let position: [number, number, number] = [...light.position];
  let targetPosition = light.targetPosition ? ([...light.targetPosition] as [number, number, number]) : undefined;
  let visible = light.visible !== false;

  const track = light.intensityTrack;
  if (Array.isArray(track) && track.length > 0) {
    const sorted = [...track].sort((a, b) => a.timeSec - b.timeSec);
    let curInt = intensity;
    let curCol = baseColor.clone();
    let curPos: [number, number, number] = [...position];
    let curTgt = targetPosition ? ([...targetPosition] as [number, number, number]) : undefined;
    let curVis = visible;

    const resolved = sorted.map((kf: LightKeyframe) => {
      if (kf.intensity !== undefined) curInt = Number(kf.intensity);
      if (kf.color) curCol = new THREE.Color(kf.color);
      if (Array.isArray(kf.position) && kf.position.length >= 3) {
        curPos = [kf.position[0], kf.position[1], kf.position[2]];
      }
      if (Array.isArray(kf.targetPosition) && kf.targetPosition.length >= 3) {
        curTgt = [kf.targetPosition[0], kf.targetPosition[1], kf.targetPosition[2]];
      }
      if (kf.visible !== undefined) curVis = Boolean(kf.visible);
      return {
        timeSec: Math.max(0, Number(kf.timeSec) || 0),
        intensity: curInt,
        color: curCol.clone(),
        position: [...curPos] as [number, number, number],
        targetPosition: curTgt ? ([...curTgt] as [number, number, number]) : undefined,
        visible: curVis,
        ease: kf.ease || 'easeInOut',
      };
    });

    if (timeSec <= resolved[0].timeSec) {
      if (resolved[0].timeSec > 1e-4 && timeSec < resolved[0].timeSec) {
        const u = applyEaseCurve(timeSec / resolved[0].timeSec, resolved[0].ease);
        intensity = THREE.MathUtils.lerp(intensity, resolved[0].intensity, u);
        color.lerp(resolved[0].color, u);
        position = [
          THREE.MathUtils.lerp(position[0], resolved[0].position[0], u),
          THREE.MathUtils.lerp(position[1], resolved[0].position[1], u),
          THREE.MathUtils.lerp(position[2], resolved[0].position[2], u),
        ];
      } else {
        intensity = resolved[0].intensity;
        color = resolved[0].color;
        position = resolved[0].position;
        targetPosition = resolved[0].targetPosition;
        visible = resolved[0].visible;
      }
    } else {
      let matched = false;
      for (let i = 0; i < resolved.length - 1; i++) {
        const a = resolved[i];
        const b = resolved[i + 1];
        if (timeSec <= b.timeSec) {
          const u = applyEaseCurve(
            (timeSec - a.timeSec) / Math.max(1e-5, b.timeSec - a.timeSec),
            b.ease
          );
          intensity = THREE.MathUtils.lerp(a.intensity, b.intensity, u);
          color = a.color.clone().lerp(b.color, u);
          position = [
            THREE.MathUtils.lerp(a.position[0], b.position[0], u),
            THREE.MathUtils.lerp(a.position[1], b.position[1], u),
            THREE.MathUtils.lerp(a.position[2], b.position[2], u),
          ];
          if (a.targetPosition && b.targetPosition) {
            targetPosition = [
              THREE.MathUtils.lerp(a.targetPosition[0], b.targetPosition[0], u),
              THREE.MathUtils.lerp(a.targetPosition[1], b.targetPosition[1], u),
              THREE.MathUtils.lerp(a.targetPosition[2], b.targetPosition[2], u),
            ];
          } else {
            targetPosition = b.targetPosition ?? a.targetPosition;
          }
          visible = timeSec >= b.timeSec - 1e-4 ? b.visible : a.visible;
          matched = true;
          break;
        }
      }
      if (!matched) {
        const last = resolved[resolved.length - 1];
        intensity = last.intensity;
        color = last.color;
        position = last.position;
        targetPosition = last.targetPosition;
        visible = last.visible;
      }
    }
  }

  // Deterministic fire / torch organic flicker (`0..1`)
  if (light.flicker && light.flicker > 0) {
    const fAmp = THREE.MathUtils.clamp(light.flicker, 0, 1) * 0.38;
    const wave =
      Math.sin(timeSec * 14.3 + light.position[0]) * 0.5 +
      Math.sin(timeSec * 29.7 + light.position[2] * 2.1) * 0.32 +
      Math.cos(timeSec * 46.9) * 0.18;
    intensity = Math.max(0, intensity * (1 + fAmp * wave));
  }

  return { intensity, color, position, targetPosition, visible };
}

export function buildAndSyncCustomLights(
  customLightsGroup: THREE.Group,
  contentGroup: THREE.Group | null,
  lights: StageLightNode[] | undefined,
  dynamicActors: StageActorNode[],
  timeSec: number
): void {
  const list = lights ?? [];
  const wantedIds = new Set(list.map((l) => l.id));

  // Remove stale lights and dispose their GPU shadow maps
  const disposeLightShadow = (node: THREE.Object3D) => {
    node.traverse((o) => {
      if ((o as THREE.Light).isLight) {
        const sm = (
          o as THREE.DirectionalLight | THREE.SpotLight | THREE.PointLight
        ).shadow?.map;
        if (sm) sm.dispose();
      }
    });
  };
  for (let i = customLightsGroup.children.length - 1; i >= 0; i--) {
    const ch = customLightsGroup.children[i];
    if (!wantedIds.has(ch.name)) {
      disposeLightShadow(ch);
      customLightsGroup.remove(ch);
    }
  }

  for (const spec of list) {
    let holder = customLightsGroup.getObjectByName(spec.id) as THREE.Group | undefined;
    const prevKind = holder?.userData?.lightKind;

    if (!holder || prevKind !== spec.kind) {
      if (holder) {
        disposeLightShadow(holder);
        customLightsGroup.remove(holder);
      }
      holder = new THREE.Group();
      holder.name = spec.id;
      holder.userData = { lightKind: spec.kind };

      let lightObj: THREE.Light;
      if (spec.kind === 'spot') {
        const sl = new THREE.SpotLight(
          spec.color || '#ffffff',
          spec.intensity ?? 8,
          spec.distance ?? 45,
          THREE.MathUtils.degToRad(spec.angleDeg ?? 35),
          spec.penumbra ?? 0.45,
          spec.decay ?? 1.4
        );
        if (spec.castShadow) {
          sl.castShadow = true;
          sl.shadow.mapSize.set(1024, 1024);
          sl.shadow.bias = -0.0004;
        }
        holder.add(sl.target);
        lightObj = sl;
      } else if (spec.kind === 'directional') {
        const dl = new THREE.DirectionalLight(
          spec.color || '#ffffff',
          spec.intensity ?? 2
        );
        if (spec.castShadow) {
          dl.castShadow = true;
          dl.shadow.mapSize.set(2048, 2048);
          dl.shadow.camera.left = -45;
          dl.shadow.camera.right = 45;
          dl.shadow.camera.top = 45;
          dl.shadow.camera.bottom = -45;
          dl.shadow.camera.far = 180;
          dl.shadow.bias = -0.0004;
        }
        holder.add(dl.target);
        lightObj = dl;
      } else {
        const pl = new THREE.PointLight(
          spec.color || '#ff8833',
          spec.intensity ?? 6,
          spec.distance ?? 35,
          spec.decay ?? 1.4
        );
        if (spec.castShadow) {
          pl.castShadow = true;
          pl.shadow.mapSize.set(1024, 1024);
          pl.shadow.camera.far = Math.max(25, spec.distance ?? 35);
          pl.shadow.bias = -0.0005;
        }
        lightObj = pl;
      }

      lightObj.name = `${spec.id}__light`;
      holder.add(lightObj);
      customLightsGroup.add(holder);
    }

    const ev = evaluateLightAtTime(spec, timeSec);
    holder.visible = ev.visible;
    const lightObj = holder.getObjectByName(`${spec.id}__light`) as
      | THREE.PointLight
      | THREE.SpotLight
      | THREE.DirectionalLight
      | undefined;
    if (!lightObj) continue;

    lightObj.color.copy(ev.color);
    lightObj.intensity = ev.intensity;

    if ((lightObj as THREE.PointLight).isPointLight) {
      (lightObj as THREE.PointLight).distance = spec.distance ?? 35;
      (lightObj as THREE.PointLight).decay = spec.decay ?? 1.4;
    } else if ((lightObj as THREE.SpotLight).isSpotLight) {
      const sl = lightObj as THREE.SpotLight;
      sl.distance = spec.distance ?? 45;
      sl.decay = spec.decay ?? 1.4;
      sl.angle = THREE.MathUtils.degToRad(spec.angleDeg ?? 35);
      sl.penumbra = spec.penumbra ?? 0.45;
    }

    // Position: either parented to an actor/prop bone (`attachTo`) or animated world position
    if (
      contentGroup &&
      isAttachmentActiveAtTime(spec.attachTo, timeSec) &&
      spec.attachTo
    ) {
      applyAttachmentToThreeObject(lightObj, contentGroup, spec.attachTo);
    } else {
      lightObj.position.set(...ev.position);
    }

    // Target aim for spot / directional lights
    if (
      (lightObj as THREE.SpotLight).isSpotLight ||
      (lightObj as THREE.DirectionalLight).isDirectionalLight
    ) {
      const targetNode = (lightObj as THREE.SpotLight).target;
      if (spec.targetActorId) {
        const act = dynamicActors.find((a) => a.id === spec.targetActorId);
        if (act) {
          targetNode.position.set(
            act.position[0],
            act.position[1] + (act.heightMeters ?? 1.8) * 0.72,
            act.position[2]
          );
        }
      } else if (ev.targetPosition) {
        targetNode.position.set(...ev.targetPosition);
      }
      targetNode.updateMatrixWorld();
    }
  }
}
