import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import type {
  ActorActionKeyframe,
  ActorAimBone,
  ActorLifeConfig,
  ActorMorphologyConfig,
  ActorMotionPath,
  ActorMotionWaypoint,
  ActorPerformanceConfig,
  ActorProxyMode,
  ActorRenderMode,
  AspectRatio,
  BoneAttachment,
  BrowPreset,
  CameraDynamicsConfig,
  CameraImpulse,
  CameraKeyframe,
  CameraState,
  CharacterArchetype,
  CharacterPose,
  CrowdGroupVarianceConfig,
  CrowdVarianceMap,
  EaseCurve,
  FacialExpression,
  GlbClipKeyframe,
  HandIkTarget,
  LightingPreset,
  LightKeyframe,
  ObjectTransformKeyframe,
  PhotoStageConfig,
  PrimitiveKind,
  PropAttachment,
  RenderPassMode,
  SpeedRampPresetId,
  SpeedRampSegment,
  StabilizationMode,
  StageActorNode,
  StageAtmosphereConfig,
  StageLightNode,
  StagePropNode,
  StuntSplineParams,
  StuntSplinePresetId,
  ViewportCameraMode,
} from '../types/stage';
import { ACTOR_TINTS, STAGE_PRESETS } from '../data/presets';
import { buildShotFromCatalog, CINEMA_SHOT_CATALOG } from '../data/shotCatalog';
import {
  analyzeCharacterImage,
  analyzeEnvironmentImage,
} from './imageToStage';
import { buildCameraPromptText, computeTimelineSpans } from './choreography';
import {
  buildHonestCameraShotText,
  buildPerformanceSectionText,
} from '../shared/promptWriter';
import {
  buildSpeedRampPreset,
  EMPTY_CAMERA_DYNAMICS,
} from './cameraDynamics';
import { buildParametricStuntSpline } from './stuntSplines';
import type { CinemaCameraController, RigSettings } from './cameraPhysics';
import type { ZionViewportHandle } from '../components/ZionViewport';

export interface AgentBridgeBindings {
  activePresetId: string;
  aspectRatio: AspectRatio;
  lighting: LightingPreset;
  atmosphere: StageAtmosphereConfig | null;
  lightsList: StageLightNode[];
  renderPass: RenderPassMode;
  viewMode: ViewportCameraMode;
  rig: RigSettings;
  photoStage: PhotoStageConfig | null;
  propsList: StagePropNode[];
  actorsList: StageActorNode[];
  crowdVariance: CrowdVarianceMap | null;
  keyframes: CameraKeyframe[];
  dynamics: CameraDynamicsConfig;
  activeShotId: string | null;
  targetActorId: string | null;
  activeProjectId: string | null;
  activeProjectName: string | null;
  activeFolderRelPath: string;
  activeOutputDirAbs: string | null;
  onAgentOpenProject: (projectId: string, folderRelPath?: string) => Promise<void>;
  onAgentExportComplete: (mp4AbsPath: string | null, shotName: string) => Promise<void>;
  onAgentRefreshProjectTree?: () => Promise<void> | void;
  onAgentLoadSavedScene?: (scene: Record<string, unknown>) => void;
  onAgentRefreshShelf?: (projectId: string) => Promise<void>;
  onAgentEnterStudio?: () => void;
  viewportRef: React.MutableRefObject<ZionViewportHandle | null>;
  controllerRef: React.MutableRefObject<CinemaCameraController | null>;
  loadPreset: (presetId: string) => void;
  setActivePresetId: React.Dispatch<React.SetStateAction<string>>;
  setAspectRatio: React.Dispatch<React.SetStateAction<AspectRatio>>;
  setLighting: React.Dispatch<React.SetStateAction<LightingPreset>>;
  setAtmosphere: React.Dispatch<React.SetStateAction<StageAtmosphereConfig | null>>;
  setLightsList: React.Dispatch<React.SetStateAction<StageLightNode[]>>;
  setRenderPass: React.Dispatch<React.SetStateAction<RenderPassMode>>;
  setViewMode: React.Dispatch<React.SetStateAction<ViewportCameraMode>>;
  setRig: React.Dispatch<React.SetStateAction<RigSettings>>;
  setPhotoStage: React.Dispatch<React.SetStateAction<PhotoStageConfig | null>>;
  setPropsList: React.Dispatch<React.SetStateAction<StagePropNode[]>>;
  setActorsList: React.Dispatch<React.SetStateAction<StageActorNode[]>>;
  setCrowdVariance: React.Dispatch<React.SetStateAction<CrowdVarianceMap | null>>;
  setKeyframes: React.Dispatch<React.SetStateAction<CameraKeyframe[]>>;
  setDynamics: React.Dispatch<React.SetStateAction<CameraDynamicsConfig>>;
  setActiveShotId: React.Dispatch<React.SetStateAction<string | null>>;
  setSelectedKeyframeId: React.Dispatch<React.SetStateAction<string | null>>;
  setTargetActorId: React.Dispatch<React.SetStateAction<string | null>>;
  setFocalMm: React.Dispatch<React.SetStateAction<number>>;
  setPlacementActorId: React.Dispatch<React.SetStateAction<string | null>>;
  setIsPlaying: React.Dispatch<React.SetStateAction<boolean>>;
  setTimelineActive: React.Dispatch<React.SetStateAction<boolean>>;
  setCurrentTimeSec: React.Dispatch<React.SetStateAction<number>>;
  setLastExportStatus: React.Dispatch<React.SetStateAction<string | null>>;
}

function lookAtToYawPitch(
  pos: [number, number, number],
  lookAt: [number, number, number]
): { yaw: number; pitch: number } {
  const dx = lookAt[0] - pos[0];
  const dy = lookAt[1] - pos[1];
  const dz = lookAt[2] - pos[2];
  const horiz = Math.max(0.001, Math.hypot(dx, dz));
  return {
    yaw: Math.round(THREE.MathUtils.radToDeg(Math.atan2(-dx, -dz)) * 100) / 100,
    pitch:
      Math.round(
        THREE.MathUtils.clamp(
          THREE.MathUtils.radToDeg(Math.atan2(dy, horiz)),
          -85,
          85
        ) * 100
      ) / 100,
  };
}

function normalizeTransformTrack(
  rawTrack: unknown
): ObjectTransformKeyframe[] | undefined {
  if (!Array.isArray(rawTrack) || rawTrack.length === 0) return undefined;
  return rawTrack.map((item, idx) => {
    const k = (item || {}) as Record<string, unknown>;
    return {
      id: String(k.id || `tf-${Date.now()}-${idx}`),
      timeSec: Math.max(0, Number(k.timeSec ?? 0)),
      position:
        Array.isArray(k.position) && k.position.length >= 3
          ? [
              Number(k.position[0]) || 0,
              Number(k.position[1]) || 0,
              Number(k.position[2]) || 0,
            ]
          : undefined,
      rotation:
        Array.isArray(k.rotation) && k.rotation.length >= 3
          ? [
              Number(k.rotation[0]) || 0,
              Number(k.rotation[1]) || 0,
              Number(k.rotation[2]) || 0,
            ]
          : undefined,
      scale:
        Array.isArray(k.scale) && k.scale.length >= 3
          ? [
              Math.max(0.01, Number(k.scale[0]) ?? 1),
              Math.max(0.01, Number(k.scale[1]) ?? 1),
              Math.max(0.01, Number(k.scale[2]) ?? 1),
            ]
          : undefined,
      visible: k.visible !== undefined ? Boolean(k.visible) : undefined,
      ease: (k.ease as EaseCurve) || 'easeInOut',
    };
  });
}

function normalizeBoneAttachment(rawAtt: unknown): BoneAttachment | null | undefined {
  if (rawAtt === null) return null;
  if (!rawAtt || typeof rawAtt !== 'object') return undefined;
  const a = rawAtt as Record<string, unknown>;
  if (!a.targetId) return undefined;
  return {
    targetType: a.targetType === 'prop' ? 'prop' : 'actor',
    targetId: String(a.targetId),
    bone: typeof a.bone === 'string' ? a.bone : undefined,
    offsetPosition:
      Array.isArray(a.offsetPosition) && a.offsetPosition.length >= 3
        ? [
            Number(a.offsetPosition[0]) || 0,
            Number(a.offsetPosition[1]) || 0,
            Number(a.offsetPosition[2]) || 0,
          ]
        : undefined,
    offsetRotation:
      Array.isArray(a.offsetRotation) && a.offsetRotation.length >= 3
        ? [
            Number(a.offsetRotation[0]) || 0,
            Number(a.offsetRotation[1]) || 0,
            Number(a.offsetRotation[2]) || 0,
          ]
        : undefined,
    attachAtSec:
      a.attachAtSec !== undefined ? Math.max(0, Number(a.attachAtSec)) : undefined,
    detachAtSec:
      a.detachAtSec !== undefined ? Math.max(0, Number(a.detachAtSec)) : undefined,
  };
}

function normalizeClipTrack(rawTrack: unknown): GlbClipKeyframe[] | undefined {
  if (!Array.isArray(rawTrack) || rawTrack.length === 0) return undefined;
  return rawTrack.map((item) => {
    const c = (item || {}) as Record<string, unknown>;
    return {
      timeSec: Math.max(0, Number(c.timeSec ?? 0)),
      clip: String(c.clip || '*'),
      speed: c.speed !== undefined ? Number(c.speed) : undefined,
      loop: c.loop !== undefined ? Boolean(c.loop) : undefined,
      clipOffsetSec:
        c.clipOffsetSec !== undefined ? Number(c.clipOffsetSec) : undefined,
      crossfadeSec:
        c.crossfadeSec !== undefined ? Number(c.crossfadeSec) : undefined,
    };
  });
}

function normalizeHandIkTarget(rawT: unknown): HandIkTarget | null | undefined {
  if (rawT === null) return null;
  if (!rawT || typeof rawT !== 'object') return undefined;
  const t = rawT as Record<string, unknown>;
  // Also accept shorthand [x, y, z] array directly!
  if (Array.isArray(rawT) && rawT.length >= 3) {
    return {
      worldPoint: [
        Number(rawT[0]) || 0,
        Number(rawT[1]) || 0,
        Number(rawT[2]) || 0,
      ],
      weight: 1,
    };
  }
  return {
    worldPoint:
      Array.isArray(t.worldPoint) && t.worldPoint.length >= 3
        ? [
            Number(t.worldPoint[0]) || 0,
            Number(t.worldPoint[1]) || 0,
            Number(t.worldPoint[2]) || 0,
          ]
        : undefined,
    targetActorId:
      typeof t.targetActorId === 'string' ? t.targetActorId : undefined,
    targetBone: typeof t.targetBone === 'string' ? t.targetBone : undefined,
    targetPropId:
      typeof t.targetPropId === 'string' ? t.targetPropId : undefined,
    offset:
      Array.isArray(t.offset) && t.offset.length >= 3
        ? [
            Number(t.offset[0]) || 0,
            Number(t.offset[1]) || 0,
            Number(t.offset[2]) || 0,
          ]
        : undefined,
    weight: t.weight !== undefined ? Number(t.weight) : 1,
  };
}

function normalizeFacialExpression(rawF: unknown): FacialExpression | undefined {
  if (!rawF || typeof rawF !== 'object') return undefined;
  const f = rawF as Record<string, unknown>;
  return {
    eyelids: f.eyelids !== undefined ? Number(f.eyelids) : undefined,
    eyeYawDeg: f.eyeYawDeg !== undefined ? Number(f.eyeYawDeg) : undefined,
    eyePitchDeg: f.eyePitchDeg !== undefined ? Number(f.eyePitchDeg) : undefined,
    brows: typeof f.brows === 'string' ? (f.brows as BrowPreset) : undefined,
    browAngleDeg:
      f.browAngleDeg !== undefined ? Number(f.browAngleDeg) : undefined,
    browLift: f.browLift !== undefined ? Number(f.browLift) : undefined,
    mouthOpen: f.mouthOpen !== undefined ? Number(f.mouthOpen) : undefined,
    mouthCurve: f.mouthCurve !== undefined ? Number(f.mouthCurve) : undefined,
  };
}

function normalizeLightNode(
  raw: Record<string, unknown>,
  idx: number
): StageLightNode {
  const pos = Array.isArray(raw.position) ? raw.position : [0, 3.2, 0];
  const tgt =
    Array.isArray(raw.targetPosition) && raw.targetPosition.length >= 3
      ? ([
          Number(raw.targetPosition[0]) || 0,
          Number(raw.targetPosition[1]) || 0,
          Number(raw.targetPosition[2]) || 0,
        ] as [number, number, number])
      : undefined;
  let intensityTrack: LightKeyframe[] | undefined;
  if (Array.isArray(raw.intensityTrack) && raw.intensityTrack.length > 0) {
    intensityTrack = raw.intensityTrack.map((item) => {
      const k = (item || {}) as Record<string, unknown>;
      return {
        timeSec: Math.max(0, Number(k.timeSec ?? 0)),
        intensity: k.intensity !== undefined ? Number(k.intensity) : undefined,
        color: typeof k.color === 'string' ? k.color : undefined,
        position:
          Array.isArray(k.position) && k.position.length >= 3
            ? [
                Number(k.position[0]) || 0,
                Number(k.position[1]) || 0,
                Number(k.position[2]) || 0,
              ]
            : undefined,
        targetPosition:
          Array.isArray(k.targetPosition) && k.targetPosition.length >= 3
            ? [
                Number(k.targetPosition[0]) || 0,
                Number(k.targetPosition[1]) || 0,
                Number(k.targetPosition[2]) || 0,
              ]
            : undefined,
        visible: k.visible !== undefined ? Boolean(k.visible) : undefined,
        ease: (k.ease as EaseCurve) || 'easeInOut',
      };
    });
  }
  const kind =
    raw.kind === 'spot' || raw.kind === 'directional' ? raw.kind : 'point';
  return {
    id: String(raw.id || `light-ai-${Date.now()}-${idx}`),
    name: String(raw.name || `${kind} light ${idx + 1}`),
    kind,
    position: [Number(pos[0]) || 0, Number(pos[1]) || 0, Number(pos[2]) || 0],
    targetPosition: tgt,
    targetActorId:
      typeof raw.targetActorId === 'string' ? raw.targetActorId : null,
    attachTo: normalizeBoneAttachment(raw.attachTo),
    color: typeof raw.color === 'string' ? raw.color : '#ff8833',
    intensity: raw.intensity !== undefined ? Number(raw.intensity) : 8,
    distance: raw.distance !== undefined ? Number(raw.distance) : undefined,
    decay: raw.decay !== undefined ? Number(raw.decay) : undefined,
    angleDeg: raw.angleDeg !== undefined ? Number(raw.angleDeg) : undefined,
    penumbra: raw.penumbra !== undefined ? Number(raw.penumbra) : undefined,
    castShadow: raw.castShadow !== undefined ? Boolean(raw.castShadow) : false,
    flicker: raw.flicker !== undefined ? Number(raw.flicker) : undefined,
    visible: raw.visible !== undefined ? Boolean(raw.visible) : true,
    intensityTrack,
  };
}

function normalizeProp(raw: Record<string, unknown>, idx: number): StagePropNode {
  const pos = Array.isArray(raw.position) ? raw.position : [0, 0, 0];
  const sc = Array.isArray(raw.scale) ? raw.scale : [1, 1, 1];
  const hasGlbRef = Boolean(raw.resolvedUrl || raw.glbUrl);
  const rawKind = String(
    raw.kind || (hasGlbRef ? 'glb' : 'box')
  ).toLowerCase();
  const kind: PrimitiveKind =
    rawKind === 'smoke' || rawKind === 'fog' || rawKind === 'mist'
      ? 'smoke_volume'
      : rawKind === 'flame'
      ? 'fire'
      : rawKind === 'magma'
      ? 'lava'
      : rawKind === 'reflector'
      ? 'mirror'
      : (rawKind as PrimitiveKind);
  const rotArr =
    Array.isArray(raw.rotation) && raw.rotation.length >= 3
      ? ([
          Number(raw.rotation[0]) || 0,
          Number(raw.rotation[1]) || 0,
          Number(raw.rotation[2]) || 0,
        ] as [number, number, number])
      : undefined;
  return {
    id: String(raw.id || `prop-ai-${Date.now()}-${idx}`),
    name: String(raw.name || `${kind} ${idx + 1}`),
    kind,
    position: [Number(pos[0]) || 0, Number(pos[1]) || 0, Number(pos[2]) || 0],
    rotationY: rotArr ? rotArr[1] : Number(raw.rotationY) || 0,
    rotationX: rotArr
      ? rotArr[0]
      : raw.rotationX !== undefined
      ? Number(raw.rotationX)
      : undefined,
    rotationZ: rotArr
      ? rotArr[2]
      : raw.rotationZ !== undefined
      ? Number(raw.rotationZ)
      : undefined,
    rotation: rotArr,
    scale: [
      Math.max(0.02, Number(sc[0]) || 1),
      Math.max(0.02, Number(sc[1]) || 1),
      Math.max(0.02, Number(sc[2]) || 1),
    ],
    visible: raw.visible !== undefined ? Boolean(raw.visible) : true,
    tint: typeof raw.tint === 'string' ? raw.tint : '#c8c2b6',
    emissiveColor:
      typeof raw.emissiveColor === 'string' ? raw.emissiveColor : undefined,
    emissiveIntensity:
      raw.emissiveIntensity !== undefined
        ? Number(raw.emissiveIntensity)
        : undefined,
    opacity: raw.opacity !== undefined ? Number(raw.opacity) : undefined,
    materialMode:
      raw.materialMode === 'original' ||
      raw.materialMode === 'emissive' ||
      raw.materialMode === 'clay'
        ? raw.materialMode
        : undefined,
    preserveMetricScale:
      raw.preserveMetricScale !== undefined
        ? Boolean(raw.preserveMetricScale)
        : undefined,
    glbUrl:
      typeof raw.resolvedUrl === 'string'
        ? raw.resolvedUrl
        : typeof raw.glbUrl === 'string'
        ? raw.glbUrl
        : undefined,
    transformTrack: normalizeTransformTrack(raw.transformTrack),
    attachTo: normalizeBoneAttachment(raw.attachTo),
    animationClip:
      typeof raw.animationClip === 'string' ? raw.animationClip : undefined,
    animationSpeed:
      raw.animationSpeed !== undefined ? Number(raw.animationSpeed) : undefined,
    animationLoop:
      raw.animationLoop !== undefined ? Boolean(raw.animationLoop) : undefined,
    clipTrack: normalizeClipTrack(raw.clipTrack),
  };
}

function normalizeMotionPath(rawMp: unknown): ActorMotionPath | undefined {
  if (!rawMp || typeof rawMp !== 'object') return undefined;
  const mp = rawMp as Record<string, unknown>;
  if (!Array.isArray(mp.waypoints) || mp.waypoints.length === 0) {
    return undefined;
  }
  const waypoints: ActorMotionWaypoint[] = mp.waypoints.map((w, idx) => {
    const wp = (w || {}) as Record<string, unknown>;
    const p = Array.isArray(wp.position) ? wp.position : [0, 0, 0];
    return {
      id: String(wp.id || `wp-ai-${Date.now()}-${idx}`),
      label: String(wp.label || `Mark ${String.fromCharCode(66 + idx)}`),
      position: [Number(p[0]) || 0, Number(p[1]) || 0, Number(p[2]) || 0],
      travelSec: Math.max(0.2, Number(wp.travelSec ?? 2.2)),
      staySec: Math.max(0, Number(wp.staySec ?? 0)),
    };
  });
  const validEases = new Set<EaseCurve>([
    'easeInOut',
    'easeOut',
    'easeIn',
    'linear',
    'whip',
    'settle',
  ]);
  const rawEase = typeof mp.ease === 'string' ? (mp.ease as EaseCurve) : undefined;
  return {
    startDelaySec: Math.max(0, Number(mp.startDelaySec ?? 0)),
    ease: rawEase && validEases.has(rawEase) ? rawEase : 'easeInOut',
    autoFaceDirection: mp.autoFaceDirection !== false,
    gait: mp.gait === 'run' ? 'run' : 'walk',
    waypoints,
  };
}

function normalizeActionTrack(
  rawTrack: unknown
): ActorActionKeyframe[] | undefined {
  if (!Array.isArray(rawTrack) || rawTrack.length === 0) return undefined;
  return rawTrack.map((item, idx) => {
    const b = (item || {}) as Record<string, unknown>;
    return {
      id: String(b.id || `act-ai-${Date.now()}-${idx}`),
      timeSec: Math.max(0, Number(b.timeSec ?? 0)),
      pose: b.pose !== undefined ? coercePose(b.pose) : undefined,
      transitionSec:
        b.transitionSec !== undefined
          ? Math.max(0.05, Number(b.transitionSec))
          : 0.34,
      facingYawDeg:
        b.facingYawDeg !== undefined ? Number(b.facingYawDeg) : undefined,
      turnToActorId:
        b.turnToActorId === null
          ? null
          : typeof b.turnToActorId === 'string' && b.turnToActorId
          ? b.turnToActorId
          : undefined,
      lookAtActorId:
        b.lookAtActorId === null
          ? null
          : typeof b.lookAtActorId === 'string' && b.lookAtActorId
          ? b.lookAtActorId
          : undefined,
      headYawDeg: b.headYawDeg !== undefined ? Number(b.headYawDeg) : undefined,
      headPitchDeg:
        b.headPitchDeg !== undefined ? Number(b.headPitchDeg) : undefined,
      torsoTwistDeg:
        b.torsoTwistDeg !== undefined ? Number(b.torsoTwistDeg) : undefined,
      leftHandTarget: normalizeHandIkTarget(b.leftHandTarget),
      rightHandTarget: normalizeHandIkTarget(b.rightHandTarget),
      face: normalizeFacialExpression(b.face),
      ease: (b.ease as EaseCurve) || 'easeInOut',
      performanceNote:
        typeof b.performanceNote === 'string' ? b.performanceNote : undefined,
    };
  });
}

function normalizeLifeConfig(rawL: unknown): ActorLifeConfig | undefined {
  if (!rawL || typeof rawL !== 'object') return undefined;
  const l = rawL as Record<string, unknown>;
  const out: ActorLifeConfig = {};
  if (l.enabled !== undefined) out.enabled = Boolean(l.enabled);
  if (l.breathAmp !== undefined) out.breathAmp = Number(l.breathAmp);
  if (l.breathRateHz !== undefined) out.breathRateHz = Number(l.breathRateHz);
  if (l.weightShiftAmp !== undefined) out.weightShiftAmp = Number(l.weightShiftAmp);
  if (l.headDriftDeg !== undefined) out.headDriftDeg = Number(l.headDriftDeg);
  if (l.eyeDriftDeg !== undefined) out.eyeDriftDeg = Number(l.eyeDriftDeg);
  if (l.blinkEveryS !== undefined) out.blinkEveryS = Number(l.blinkEveryS);
  if (l.seed !== undefined && Number.isFinite(Number(l.seed))) {
    out.seed = Math.trunc(Number(l.seed));
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function normalizePerformanceConfig(
  rawP: unknown
): ActorPerformanceConfig | undefined {
  if (!rawP || typeof rawP !== 'object') return undefined;
  const p = rawP as Record<string, unknown>;
  const want = typeof p.want === 'string' ? p.want : undefined;
  const thought = typeof p.thought === 'string' ? p.thought : undefined;
  const physicality =
    typeof p.physicality === 'string' ? p.physicality : undefined;
  if (!want && !thought && !physicality) return undefined;
  return { want, thought, physicality };
}

function normalizeCrowdVarianceMap(
  rawCv: unknown
): CrowdVarianceMap | null | undefined {
  if (rawCv === null) return null;
  if (!rawCv || typeof rawCv !== 'object' || Array.isArray(rawCv)) {
    return undefined;
  }
  const out: CrowdVarianceMap = {};
  for (const [rawKey, rawVal] of Object.entries(
    rawCv as Record<string, unknown>
  )) {
    const key = rawKey.trim();
    if (!key || !rawVal || typeof rawVal !== 'object') continue;
    const v = rawVal as Record<string, unknown>;
    const cfg: CrowdGroupVarianceConfig = {};
    if (Array.isArray(v.offsetSec) && v.offsetSec.length >= 2) {
      const a0 = Number(v.offsetSec[0]);
      const a1 = Number(v.offsetSec[1]);
      if (Number.isFinite(a0) && Number.isFinite(a1)) {
        cfg.offsetSec = [a0, Math.max(a0, a1)];
      }
    }
    if (v.speedPct !== undefined && Number.isFinite(Number(v.speedPct))) {
      cfg.speedPct = Math.max(0, Number(v.speedPct));
    }
    if (v.seed !== undefined && Number.isFinite(Number(v.seed))) {
      cfg.seed = Math.trunc(Number(v.seed));
    }
    out[key] = cfg;
  }
  return out;
}

function normalizeDynamics(
  raw: Record<string, unknown>,
  totalDurationSec: number,
  prev: CameraDynamicsConfig
): CameraDynamicsConfig {
  let speedRamps: SpeedRampSegment[] = prev.speedRamps;
  if (typeof raw.speedRampPreset === 'string') {
    speedRamps = buildSpeedRampPreset(
      raw.speedRampPreset as SpeedRampPresetId,
      totalDurationSec
    );
  }
  if (Array.isArray(raw.speedRamps)) {
    speedRamps = raw.speedRamps.map((r) => {
      const seg = (r || {}) as Record<string, unknown>;
      return {
        startSec: Math.max(0, Number(seg.startSec ?? 0)),
        endSec: Math.max(0.05, Number(seg.endSec ?? totalDurationSec)),
        speedMultiplier: Math.min(
          8.0,
          Math.max(0.05, Number(seg.speedMultiplier ?? 1.0))
        ),
      };
    });
  }

  let impulses: CameraImpulse[] = prev.impulses;
  if (Array.isArray(raw.impulses)) {
    impulses = raw.impulses.map((imp, idx) => {
      const x = (imp || {}) as Record<string, unknown>;
      return {
        id: String(x.id || `imp-${Date.now()}-${idx}`),
        timeSec: Math.max(0, Number(x.timeSec ?? 0)),
        intensity: Math.min(3.5, Math.max(0.05, Number(x.intensity ?? 1.0))),
        durationSec:
          x.durationSec !== undefined ? Math.max(0.1, Number(x.durationSec)) : 0.42,
        frequencyHz:
          x.frequencyHz !== undefined ? Math.max(4, Number(x.frequencyHz)) : 19,
        direction:
          (x.direction as CameraImpulse['direction']) || 'omni',
        focalPunchMm:
          x.focalPunchMm !== undefined ? Number(x.focalPunchMm) : undefined,
      };
    });
  }

  return {
    speedRamps,
    normalizeDuration: raw.normalizeDuration !== false,
    impulses,
  };
}

const VALID_POSES = new Set<CharacterPose>([
  'standing',
  'walking',
  'running',
  'seated',
  'action',
  'kneeling',
  'looking_up',
  'draw_weapon',
  'strike_lunge',
  'defend_block',
  'recoil_hit',
  'point_forward',
  'crouch_stealth',
  'hands_raised',
  'kick',
  'throw',
  'fall_back',
  'fall_prone',
  'leap_airborne',
  'roar_chant',
]);

const VALID_PROPS = new Set<PropAttachment>([
  'none',
  'staff',
  'sword',
  'shield',
  'torch',
]);

function coerceArchetype(val: unknown): CharacterArchetype {
  const s = String(val || 'hero').toLowerCase().trim();
  if (s === 'hero' || s === 'costar' || s === 'guard' || s === 'youth') {
    return s;
  }
  if (
    s.includes('guard') ||
    s.includes('warrior') ||
    s.includes('soldier') ||
    s.includes('brute') ||
    s.includes('villain')
  ) {
    return 'guard';
  }
  if (s.includes('youth') || s.includes('child') || s.includes('kid') || s.includes('teen')) {
    return 'youth';
  }
  if (
    s.includes('costar') ||
    s.includes('elder') ||
    s.includes('female') ||
    s.includes('companion')
  ) {
    return 'costar';
  }
  return 'hero';
}

function coercePose(val: unknown): CharacterPose {
  const s = String(val || 'standing').toLowerCase().trim() as CharacterPose;
  if (VALID_POSES.has(s)) return s;
  if (s.includes('kick')) return 'kick';
  if (s.includes('throw') || s.includes('hurl') || s.includes('toss')) return 'throw';
  if (s.includes('prone') || s.includes('collapse') || s.includes('dead')) return 'fall_prone';
  if (s.includes('fall') || s.includes('knock')) return 'fall_back';
  if (s.includes('leap') || s.includes('jump') || s.includes('fly') || s.includes('air')) return 'leap_airborne';
  if (s.includes('roar') || s.includes('scream') || s.includes('chant')) return 'roar_chant';
  if (s.includes('run') || s.includes('sprint')) return 'running';
  if (s.includes('walk')) return 'walking';
  if (s.includes('strike') || s.includes('lunge') || s.includes('attack')) return 'strike_lunge';
  if (s.includes('block') || s.includes('defend')) return 'defend_block';
  if (s.includes('draw')) return 'draw_weapon';
  if (s.includes('hit') || s.includes('recoil')) return 'recoil_hit';
  if (s.includes('crouch') || s.includes('stealth')) return 'crouch_stealth';
  if (s.includes('kneel')) return 'kneeling';
  if (s.includes('sit') || s.includes('seat')) return 'seated';
  if (s.includes('point')) return 'point_forward';
  if (s.includes('raise') || s.includes('surrender')) return 'hands_raised';
  if (s.includes('up')) return 'looking_up';
  if (s.includes('combat') || s.includes('fight') || s.includes('action')) return 'action';
  return 'standing';
}

function coercePropAttachment(val: unknown): PropAttachment {
  const s = String(val || 'none').toLowerCase().trim() as PropAttachment;
  if (VALID_PROPS.has(s)) return s;
  if (s.includes('blade') || s.includes('dagger') || s.includes('katana') || s.includes('knife')) {
    return 'sword';
  }
  if (s.includes('spear') || s.includes('pole') || s.includes('wand') || s.includes('rod')) {
    return 'staff';
  }
  if (s.includes('lantern') || s.includes('fire') || s.includes('flame')) {
    return 'torch';
  }
  return 'none';
}

function normalizeActor(
  raw: Record<string, unknown>,
  idx: number
): StageActorNode {
  const pos = Array.isArray(raw.position) ? raw.position : [0, 0, -1];
  const tints = Object.values(ACTOR_TINTS);
  const rawTrack = normalizeActionTrack(raw.actionTrack);
  const rotArr =
    Array.isArray(raw.rotation) && raw.rotation.length >= 3
      ? ([
          Number(raw.rotation[0]) || 0,
          Number(raw.rotation[1]) || 0,
          Number(raw.rotation[2]) || 0,
        ] as [number, number, number])
      : undefined;
  return {
    id: String(raw.id || `actor-ai-${Date.now()}-${idx}`),
    name: String(raw.name || `Actor ${idx + 1}`),
    archetype: coerceArchetype(raw.archetype),
    pose: coercePose(raw.pose),
    prop: coercePropAttachment(raw.prop),
    position: [Number(pos[0]) || 0, Number(pos[1]) || 0, Number(pos[2]) || 0],
    rotationY: rotArr ? rotArr[1] : Number(raw.rotationY) || 0,
    rotation: rotArr,
    scale:
      Array.isArray(raw.scale) && raw.scale.length >= 3
        ? [
            Number(raw.scale[0]) ?? 1,
            Number(raw.scale[1]) ?? 1,
            Number(raw.scale[2]) ?? 1,
          ]
        : undefined,
    visible: raw.visible !== undefined ? Boolean(raw.visible) : true,
    tint:
      typeof raw.tint === 'string' ? raw.tint : tints[idx % tints.length],
    heightMeters:
      raw.heightMeters !== undefined ? Number(raw.heightMeters) : undefined,
    widthScaleOverride:
      raw.widthScaleOverride !== undefined
        ? Number(raw.widthScaleOverride)
        : undefined,
    renderMode: (raw.renderMode as ActorRenderMode) || 'mannequin',
    materialMode:
      raw.materialMode === 'clay'
        ? 'clay'
        : raw.materialMode === 'original'
        ? 'original'
        : undefined,
    billboardToCamera:
      raw.billboardToCamera !== undefined
        ? Boolean(raw.billboardToCamera)
        : true,
    glbUrl:
      typeof raw.resolvedUrl === 'string'
        ? raw.resolvedUrl
        : typeof raw.glbUrl === 'string'
        ? raw.glbUrl
        : undefined,
    animationClip:
      typeof raw.animationClip === 'string' ? raw.animationClip : undefined,
    animationSpeed:
      raw.animationSpeed !== undefined ? Number(raw.animationSpeed) : undefined,
    animationLoop:
      raw.animationLoop !== undefined ? Boolean(raw.animationLoop) : undefined,
    clipTrack: normalizeClipTrack(raw.clipTrack),
    morphology:
      raw.morphology && typeof raw.morphology === 'object'
        ? (raw.morphology as ActorMorphologyConfig)
        : undefined,
    face: normalizeFacialExpression(raw.face),
    life: normalizeLifeConfig(raw.life),
    performance: normalizePerformanceConfig(raw.performance),
    group:
      typeof raw.group === 'string' && raw.group.trim()
        ? raw.group.trim()
        : undefined,
    leftHandTarget: normalizeHandIkTarget(raw.leftHandTarget),
    rightHandTarget: normalizeHandIkTarget(raw.rightHandTarget),
    motionPath: normalizeMotionPath(raw.motionPath),
    lookAtActorId:
      typeof raw.lookAtActorId === 'string' && raw.lookAtActorId
        ? raw.lookAtActorId
        : null,
    actionTrack: rawTrack,
    transformTrack: normalizeTransformTrack(raw.transformTrack),
    attachTo: normalizeBoneAttachment(raw.attachTo),
  };
}

function normalizeKeyframe(
  raw: Record<string, unknown>,
  idx: number
): CameraKeyframe {
  const posArr = Array.isArray(raw.position) ? raw.position : [0, 1.6, 5];
  const position: [number, number, number] = [
    Number(posArr[0]) || 0,
    Math.max(0.14, Number(posArr[1]) ?? 1.6),
    Number(posArr[2]) || 0,
  ];

  let yaw = Number(raw.yaw) || 0;
  let pitch = Number(raw.pitch) || 0;
  if (Array.isArray(raw.lookAt) && raw.lookAt.length >= 3) {
    const computed = lookAtToYawPitch(position, [
      Number(raw.lookAt[0]) || 0,
      Number(raw.lookAt[1]) || 0,
      Number(raw.lookAt[2]) || 0,
    ]);
    yaw = computed.yaw;
    pitch = computed.pitch;
  }

  return {
    id: String(raw.id || `kf-ai-${Date.now()}-${idx}`),
    label: String(raw.label || `Mark ${idx + 1}`),
    position,
    yaw,
    pitch,
    roll: Number(raw.roll) || 0,
    focalLengthMm: Math.min(200, Math.max(14, Number(raw.focalLengthMm) || 35)),
    targetActorId:
      typeof raw.targetActorId === 'string' && raw.targetActorId
        ? raw.targetActorId
        : null,
    aimBone:
      typeof raw.aimBone === 'string'
        ? (raw.aimBone as ActorAimBone)
        : undefined,
    aimWorldPoint:
      Array.isArray(raw.aimWorldPoint) && raw.aimWorldPoint.length >= 3
        ? [
            Number(raw.aimWorldPoint[0]) || 0,
            Number(raw.aimWorldPoint[1]) || 0,
            Number(raw.aimWorldPoint[2]) || 0,
          ]
        : null,
    framingOffsetYaw: Number(raw.framingOffsetYaw) || 0,
    framingOffsetPitch: Number(raw.framingOffsetPitch) || 0,
    staySec: Math.max(0, Number(raw.staySec ?? 0.8)),
    travelSec: Math.max(0.15, Number(raw.travelSec ?? 2.4)),
    ease: ((raw.ease as EaseCurve) || 'easeInOut'),
    apertureFStop:
      raw.apertureFStop !== undefined ? Number(raw.apertureFStop) : undefined,
    focusDistanceM:
      raw.focusDistanceM !== undefined ? Number(raw.focusDistanceM) : undefined,
    focusTargetActorId:
      typeof raw.focusTargetActorId === 'string' && raw.focusTargetActorId
        ? raw.focusTargetActorId
        : undefined,
    focusAimBone:
      typeof raw.focusAimBone === 'string'
        ? (raw.focusAimBone as ActorAimBone)
        : undefined,
  };
}

function buildCompactStateSummary(b: {
  activeProjectId: string | null;
  activeProjectName: string | null;
  activeFolderRelPath: string;
  activeOutputDirAbs: string | null;
  activePresetId: string;
  aspectRatio: AspectRatio;
  lighting: LightingPreset;
  atmosphere: StageAtmosphereConfig | null;
  lightsList: StageLightNode[];
  renderPass: RenderPassMode;
  rig: RigSettings;
  photoStage: PhotoStageConfig | null;
  propsList: StagePropNode[];
  actorsList: StageActorNode[];
  crowdVariance?: CrowdVarianceMap | null;
  keyframes: CameraKeyframe[];
  dynamics?: CameraDynamicsConfig;
  activeShotId: string | null;
}) {
  const { totalDurationSec } = computeTimelineSpans(b.keyframes);
  const activeShot = b.activeShotId
    ? CINEMA_SHOT_CATALOG.find((s) => s.id === b.activeShotId) ?? null
    : null;
  const promptText = buildCameraPromptText(
    b.keyframes,
    b.actorsList,
    b.rig,
    b.aspectRatio,
    activeShot ? { name: activeShot.name, summary: activeShot.summary } : null,
    b.dynamics
  );

  const safePhotoStage =
    b.photoStage &&
    (!b.photoStage.sourceImageUrl.startsWith('data:') ||
      b.photoStage.sourceImageUrl.length < 350_000)
      ? {
          ...b.photoStage,
          heightMapUrl:
            b.photoStage.heightMapUrl.startsWith('data:') &&
            b.photoStage.heightMapUrl.length > 350_000
              ? ''
              : b.photoStage.heightMapUrl,
        }
      : null;

  return {
    activeProject: b.activeProjectId
      ? {
          id: b.activeProjectId,
          name: b.activeProjectName,
          activeFolderRelPath: b.activeFolderRelPath,
          activeOutputDirAbs: b.activeOutputDirAbs,
        }
      : null,
    activePresetId: b.activePresetId,
    aspectRatio: b.aspectRatio,
    lighting: b.lighting,
    renderPass: b.renderPass,
    rig: b.rig,
    hasPhotoStage: Boolean(b.photoStage?.visible),
    photoStageLookMode: b.photoStage?.lookMode ?? null,
    totalDurationSec: Math.round(totalDurationSec * 100) / 100,
    activeShotId: b.activeShotId,
    fullEditableScene: {
      activePresetId: b.activePresetId,
      aspectRatio: b.aspectRatio,
      lighting: b.lighting,
      atmosphere: b.atmosphere ?? undefined,
      lights: b.lightsList ?? [],
      photoStage: safePhotoStage,
      props: b.propsList,
      actors: b.actorsList.map((a) => ({
        ...a,
        photoCutoutUrl:
          a.photoCutoutUrl &&
          a.photoCutoutUrl.startsWith('data:') &&
          a.photoCutoutUrl.length > 350_000
            ? undefined
            : a.photoCutoutUrl,
        silhouetteCutoutUrl:
          a.silhouetteCutoutUrl &&
          a.silhouetteCutoutUrl.startsWith('data:') &&
          a.silhouetteCutoutUrl.length > 350_000
            ? undefined
            : a.silhouetteCutoutUrl,
      })),
      crowdVariance: b.crowdVariance ?? undefined,
      rig: b.rig,
      keyframes: b.keyframes,
      dynamics: b.dynamics ?? EMPTY_CAMERA_DYNAMICS,
      activeShotId: b.activeShotId,
    },
    propsCount: b.propsList.length,
    props: b.propsList.map((p) => ({
      id: p.id,
      name: p.name,
      kind: p.kind,
      position: p.position,
      rotationY: p.rotationY,
      rotation: p.rotation ?? null,
      scale: p.scale,
      visible: p.visible !== false,
      tint: p.tint,
      attachTo: p.attachTo ?? null,
      hasTransformTrack: Boolean(p.transformTrack?.length),
    })),
    lights: (b.lightsList ?? []).map((l) => ({
      id: l.id,
      name: l.name,
      kind: l.kind,
      position: l.position,
      color: l.color,
      intensity: l.intensity,
      flicker: l.flicker ?? 0,
      attachTo: l.attachTo ?? null,
      hasIntensityTrack: Boolean(l.intensityTrack?.length),
    })),
    atmosphere: b.atmosphere ?? null,
    crowdVariance: b.crowdVariance ?? null,
    actors: b.actorsList.map((a) => ({
      id: a.id,
      name: a.name,
      archetype: a.archetype,
      pose: a.pose,
      prop: a.prop,
      renderMode: a.renderMode ?? 'mannequin',
      materialMode: a.materialMode ?? 'original',
      heightMeters: a.heightMeters ?? 1.8,
      position: a.position,
      rotationY: a.rotationY,
      hasCustomImage: Boolean(a.photoCutoutUrl),
      hasGlb: Boolean(a.glbUrl),
      animationClip: a.animationClip ?? null,
      morphology: a.morphology ?? null,
      face: a.face ?? null,
      performance: a.performance ?? null,
      life: a.life ?? null,
      group: a.group ?? null,
      motionPath: a.motionPath ?? null,
      lookAtActorId: a.lookAtActorId ?? null,
      actionTrack: a.actionTrack ?? null,
      attachTo: a.attachTo ?? null,
    })),
    keyframes: b.keyframes,
    dynamics: b.dynamics ?? EMPTY_CAMERA_DYNAMICS,
    promptText,
  };
}

export function useAgentBridge(bindings: AgentBridgeBindings): {
  agentConnected: boolean;
  agentNote: string | null;
} {
  const [agentConnected, setAgentConnected] = useState(false);
  const [agentNote, setAgentNote] = useState<string | null>(null);

  const bindingsRef = useRef(bindings);
  bindingsRef.current = bindings;
  const noteTimerRef = useRef<number | null>(null);

  const showNote = (msg: string) => {
    setAgentNote(msg);
    if (noteTimerRef.current) window.clearTimeout(noteTimerRef.current);
    noteTimerRef.current = window.setTimeout(() => setAgentNote(null), 5500);
  };

  // Push compact state snapshots to /api/agent/sync whenever scene changes
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const summary = buildCompactStateSummary(bindingsRef.current);
      fetch('/api/agent/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(summary),
      }).catch(() => {
        // ignore offline static preview
      });
    }, 120);
    return () => window.clearTimeout(timer);
  }, [
    bindings.activePresetId,
    bindings.aspectRatio,
    bindings.lighting,
    bindings.atmosphere,
    bindings.lightsList,
    bindings.renderPass,
    bindings.rig,
    bindings.photoStage,
    bindings.propsList,
    bindings.actorsList,
    bindings.crowdVariance,
    bindings.keyframes,
    bindings.dynamics,
    bindings.activeShotId,
    bindings.activeProjectId,
    bindings.activeFolderRelPath,
  ]);

  // Connect live SSE channel to /api/agent/events
  useEffect(() => {
    const isHeadless = window.location.search.includes('headless=1');
    const qs = new URLSearchParams();
    if (isHeadless) qs.set('headless', '1');
    const tok = (window as unknown as { __ZION_API_TOKEN__?: string }).__ZION_API_TOKEN__;
    if (tok) qs.set('token', tok);
    const qsStr = qs.toString();
    const es = new EventSource(
      `/api/agent/events${qsStr ? `?${qsStr}` : ''}`
    );

    es.onopen = () => setAgentConnected(true);
    es.onerror = () => setAgentConnected(false);

    es.addEventListener('agent_op', async (ev: MessageEvent) => {
      const payload = JSON.parse(ev.data) as {
        jobId: string | null;
        ops: Array<Record<string, unknown>>;
      };

      const b = bindingsRef.current;
      // Local shadow copies across a multi-op batch so op[k+1] sees actors/props created by op[k]!
      let shadowPresetId = b.activePresetId;
      let shadowAspect = b.aspectRatio;
      let shadowLighting = b.lighting;
      let shadowAtmosphere = b.atmosphere;
      let shadowLights = [...(b.lightsList ?? [])];
      let shadowPass = b.renderPass;
      let shadowRig = { ...b.rig };
      let shadowPhotoStage = b.photoStage;
      let shadowProps = [...b.propsList];
      let shadowActors = [...b.actorsList];
      let shadowCrowdVariance: CrowdVarianceMap | null = b.crowdVariance ?? null;
      let shadowKeyframes = [...b.keyframes];
      let shadowDynamics: CameraDynamicsConfig = b.dynamics ?? EMPTY_CAMERA_DYNAMICS;
      let shadowShotId = b.activeShotId;

      try {
        if (
          payload.ops.some((o) => String(o.type || '') !== 'say') &&
          b.onAgentEnterStudio
        ) {
          b.onAgentEnterStudio();
        }
        for (const op of payload.ops) {
          const type = String(op.type || '');

          if (type === 'say' && typeof op.text === 'string') {
            showNote(op.text);
          } else if (type === 'set_active_project' && typeof op.projectId === 'string') {
            await b.onAgentOpenProject(
              String(op.projectId),
              typeof op.folderRelPath === 'string' ? op.folderRelPath : undefined
            );
            showNote(`AI Director switched to project "${op.projectId}"`);
          } else if (
            type === 'load_saved_shot_scene' &&
            op.scene &&
            typeof op.scene === 'object'
          ) {
            const sc = op.scene as Record<string, unknown>;
            b.setIsPlaying(false);
            b.setPlacementActorId(null);
            if (typeof sc.activePresetId === 'string' && sc.activePresetId) {
              shadowPresetId = sc.activePresetId;
              b.setActivePresetId(shadowPresetId);
            }
            if (sc.aspectRatio) {
              shadowAspect = sc.aspectRatio as AspectRatio;
              b.setAspectRatio(shadowAspect);
            }
            if (sc.lighting) {
              shadowLighting = sc.lighting as LightingPreset;
              b.setLighting(shadowLighting);
            }
            shadowAtmosphere =
              sc.atmosphere && typeof sc.atmosphere === 'object'
                ? (sc.atmosphere as StageAtmosphereConfig)
                : null;
            b.setAtmosphere(shadowAtmosphere);
            shadowPhotoStage =
              sc.photoStage && typeof sc.photoStage === 'object'
                ? (sc.photoStage as PhotoStageConfig)
                : null;
            b.setPhotoStage(shadowPhotoStage);
            shadowLights = Array.isArray(sc.lights)
              ? sc.lights.map((l, i) =>
                  normalizeLightNode(l as Record<string, unknown>, i)
                )
              : [];
            b.setLightsList(shadowLights);
            shadowProps = Array.isArray(sc.props)
              ? sc.props.map((p, i) =>
                  normalizeProp(p as Record<string, unknown>, i)
                )
              : [];
            b.setPropsList(shadowProps);
            shadowActors = Array.isArray(sc.actors)
              ? sc.actors.map((a, i) =>
                  normalizeActor(a as Record<string, unknown>, i)
                )
              : [];
            b.setActorsList(shadowActors);
            shadowCrowdVariance =
              normalizeCrowdVarianceMap(sc.crowdVariance) ?? null;
            b.setCrowdVariance(shadowCrowdVariance);
            if (sc.rig && typeof sc.rig === 'object') {
              shadowRig = { ...shadowRig, ...(sc.rig as Partial<RigSettings>) };
              b.setRig(shadowRig);
            }
            if (Array.isArray(sc.keyframes)) {
              shadowKeyframes = sc.keyframes.map((k, i) =>
                normalizeKeyframe(k as Record<string, unknown>, i)
              );
              b.setKeyframes(shadowKeyframes);
              if (shadowKeyframes[0]) {
                b.setSelectedKeyframeId(shadowKeyframes[0].id);
                b.setFocalMm(Math.round(shadowKeyframes[0].focalLengthMm));
                b.setTargetActorId(shadowKeyframes[0].targetActorId);
                b.viewportRef.current?.snapCameraToKeyframe(shadowKeyframes[0]);
              }
            }
            if (sc.dynamics && typeof sc.dynamics === 'object') {
              shadowDynamics = sc.dynamics as CameraDynamicsConfig;
              b.setDynamics(shadowDynamics);
            }
            shadowShotId =
              typeof sc.activeShotId === 'string' ? sc.activeShotId : null;
            b.setActiveShotId(shadowShotId);
            b.setCurrentTimeSec(0);
            b.viewportRef.current?.seekTimeline(0);
            b.setTimelineActive(true);
            b.onAgentLoadSavedScene?.(sc);
            showNote(
              `Loaded saved 3D shot "${String(sc.shotName || 'Shot')}" (v${Number(sc.revision) || 1})`
            );
          } else if (type === 'load_preset') {
            const presetId = String(op.presetId || 'courtyard');
            b.loadPreset(presetId);
            shadowPresetId = presetId;
            shadowPhotoStage = null;
            shadowCrowdVariance = null;
            b.setCrowdVariance(null);
            const foundPreset = STAGE_PRESETS.find((p) => p.id === presetId);
            if (foundPreset) {
              shadowLighting = foundPreset.lighting;
              shadowAtmosphere = foundPreset.atmosphere ?? null;
              shadowLights = (foundPreset.lights ?? []).map((l) => ({ ...l }));
              shadowProps = foundPreset.props.map((p) => ({ ...p }));
              shadowActors = foundPreset.actors.map((a) => ({ ...a }));
            }
            showNote(`AI Director loaded stage "${presetId}"`);
          } else if (type === 'set_stage') {
            b.setIsPlaying(false);
            b.setPlacementActorId(null);
            if (typeof op.name === 'string' && op.name) {
              shadowPresetId = op.name;
              b.setActivePresetId(shadowPresetId);
            } else if (op.replaceStage !== false) {
              shadowPresetId = 'ai_custom_stage';
              b.setActivePresetId(shadowPresetId);
            }

            if (op.aspectRatio) {
              shadowAspect = op.aspectRatio as AspectRatio;
              b.setAspectRatio(shadowAspect);
            }
            if (op.lighting) {
              shadowLighting = op.lighting as LightingPreset;
              b.setLighting(shadowLighting);
            }
            if (op.atmosphere !== undefined) {
              shadowAtmosphere =
                op.atmosphere && typeof op.atmosphere === 'object'
                  ? {
                      ...(op.replaceStage === false ? shadowAtmosphere || {} : {}),
                      ...(op.atmosphere as StageAtmosphereConfig),
                    }
                  : null;
              b.setAtmosphere(shadowAtmosphere);
            }
            if (op.crowdVariance !== undefined) {
              const normCv = normalizeCrowdVarianceMap(op.crowdVariance);
              shadowCrowdVariance =
                normCv === null
                  ? null
                  : normCv !== undefined
                  ? op.replaceStage === false && shadowCrowdVariance
                    ? { ...shadowCrowdVariance, ...normCv }
                    : normCv
                  : shadowCrowdVariance;
              b.setCrowdVariance(shadowCrowdVariance);
            } else if (op.replaceStage !== false) {
              shadowCrowdVariance = null;
              b.setCrowdVariance(null);
            }
            if (Array.isArray(op.lights)) {
              const incomingLights = op.lights.map((l, i) =>
                normalizeLightNode(l as Record<string, unknown>, i)
              );
              if (op.replaceStage === false && shadowLights.length > 0) {
                const map = new Map(shadowLights.map((l) => [l.id, l]));
                for (const l of incomingLights) map.set(l.id, l);
                shadowLights = Array.from(map.values());
              } else {
                shadowLights = incomingLights;
              }
              b.setLightsList(shadowLights);
            } else if (op.replaceStage !== false && !op.lights) {
              shadowLights = [];
              b.setLightsList([]);
            }
            if (op.renderPass) {
              shadowPass = op.renderPass as RenderPassMode;
              b.setRenderPass(shadowPass);
            }
            if (op.replaceStage !== false || op.clearPhotoStage) {
              shadowPhotoStage = null;
              b.setPhotoStage(null);
            }
            if (Array.isArray(op.props)) {
              const incomingProps = op.props.map((p, i) =>
                normalizeProp(p as Record<string, unknown>, i)
              );
              if (op.replaceStage === false && shadowProps.length > 0) {
                const map = new Map(shadowProps.map((p) => [p.id, p]));
                for (const p of incomingProps) map.set(p.id, p);
                shadowProps = Array.from(map.values());
              } else {
                shadowProps = incomingProps;
              }
              b.setPropsList(shadowProps);
            }
            if (Array.isArray(op.actors)) {
              shadowActors = op.actors.map((a, i) =>
                normalizeActor(a as Record<string, unknown>, i)
              );
              b.setActorsList(shadowActors);
              if (shadowActors[0]) {
                b.setTargetActorId(shadowActors[0].id);
                b.controllerRef.current?.setTargetActor(shadowActors[0].id);
              }
            }
            if (op.rig && typeof op.rig === 'object') {
              shadowRig = { ...shadowRig, ...(op.rig as Partial<RigSettings>) };
              b.setRig(shadowRig);
            }
            showNote(`AI Director built 3D stage "${shadowPresetId}"`);
          } else if (type === 'upsert_props') {
            const incoming = Array.isArray(op.props)
              ? op.props.map((p, i) =>
                  normalizeProp(p as Record<string, unknown>, i)
                )
              : [];
            if (op.replaceAll) {
              shadowProps = incoming;
            } else {
              const map = new Map(shadowProps.map((p) => [p.id, p]));
              for (const p of incoming) map.set(p.id, p);
              shadowProps = Array.from(map.values());
            }
            b.setPropsList(shadowProps);
          } else if (type === 'delete_props') {
            const ids = new Set(
              Array.isArray(op.ids) ? op.ids.map(String) : []
            );
            shadowProps = shadowProps.filter((p) => !ids.has(p.id));
            b.setPropsList(shadowProps);
          } else if (type === 'upsert_actors') {
            const incoming = Array.isArray(op.actors)
              ? op.actors.map((a, i) =>
                  normalizeActor(a as Record<string, unknown>, i)
                )
              : [];
            if (op.replaceAll) {
              shadowActors = incoming;
            } else if (incoming.length > 0) {
              const map = new Map(shadowActors.map((a) => [a.id, a]));
              for (const a of incoming) map.set(a.id, a);
              shadowActors = Array.from(map.values());
            }
            b.setActorsList(shadowActors);
            if (op.crowdVariance !== undefined) {
              const normCv = normalizeCrowdVarianceMap(op.crowdVariance);
              if (normCv === null) {
                shadowCrowdVariance = null;
              } else if (normCv !== undefined) {
                shadowCrowdVariance = op.replaceAll
                  ? normCv
                  : { ...(shadowCrowdVariance || {}), ...normCv };
              }
              b.setCrowdVariance(shadowCrowdVariance);
            }
          } else if (type === 'delete_actors') {
            const ids = new Set(
              Array.isArray(op.ids) ? op.ids.map(String) : []
            );
            shadowActors = shadowActors.filter((a) => !ids.has(a.id));
            b.setActorsList(shadowActors);
          } else if (type === 'load_location_image') {
            const mediaUrl = String(op.resolvedUrl || op.url || '');
            if (!mediaUrl) throw new Error('load_location_image missing filePath/url');
            const analyzed = await analyzeEnvironmentImage(mediaUrl);
            const nextPhotoStage: PhotoStageConfig = {
              ...analyzed.photoStage,
              lookMode:
                op.lookMode === 'clay'
                  ? 'clay'
                  : op.lookMode === 'photo'
                  ? 'photo'
                  : analyzed.photoStage.lookMode,
              depthStrength:
                op.depthStrength !== undefined
                  ? Number(op.depthStrength)
                  : analyzed.photoStage.depthStrength,
            };

            shadowPresetId = 'custom_project';
            shadowAspect = (op.aspectRatio as AspectRatio) || analyzed.detectedAspect;
            shadowLighting =
              (op.lighting as LightingPreset) || analyzed.detectedLighting;
            shadowPhotoStage = nextPhotoStage;
            if (!op.keepProps) {
              shadowProps = [];
              b.setPropsList([]);
            }
            if (!op.keepActors) {
              shadowActors = [];
              b.setActorsList([]);
            }

            b.setActivePresetId(shadowPresetId);
            b.setAspectRatio(shadowAspect);
            b.setLighting(shadowLighting);
            b.setPhotoStage(nextPhotoStage);
            b.setPlacementActorId(null);
            b.setFocalMm(analyzed.matchedCamera.focalLengthMm);
            b.controllerRef.current?.snapTo(analyzed.matchedCamera);
            if (b.activeProjectId && typeof op.filePath === 'string') {
              await fetch('/api/projects/assets-upload', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  projectId: b.activeProjectId,
                  category: 'location',
                  sourceAbsPath: op.filePath,
                  overwrite: true,
                  meta: {
                    lookMode: nextPhotoStage.lookMode,
                    depthStrength: nextPhotoStage.depthStrength,
                  },
                }),
              }).catch(() => {});
              await b.onAgentRefreshShelf?.(b.activeProjectId);
            }
            showNote('AI Director reconstructed 3D location from reference image');
          } else if (type === 'add_character_image') {
            const mediaUrl = String(op.resolvedUrl || op.url || '');
            if (!mediaUrl) throw new Error('add_character_image missing filePath/url');
            const fileName = String(op.name || op.fileName || 'Character');
            const analyzed = await analyzeCharacterImage(mediaUrl, fileName);

            const posArr = Array.isArray(op.position)
              ? op.position
              : [0, 0, -0.5];
            const newActor: StageActorNode = {
              id: String(op.id || `actor-img-${Date.now()}-${shadowActors.length}`),
              name: String(op.name || analyzed.suggestedName),
              archetype:
                (op.archetype as CharacterArchetype) || analyzed.archetype,
              pose: (op.pose as CharacterPose) || analyzed.pose,
              prop: (op.prop as PropAttachment) || 'none',
              position: [
                Number(posArr[0]) || 0,
                Number(posArr[1]) || 0,
                Number(posArr[2]) ?? -0.5,
              ],
              rotationY: Number(op.rotationY) || 0,
              tint:
                typeof op.tint === 'string' ? op.tint : analyzed.clayTint,
              heightMeters:
                op.heightMeters !== undefined
                  ? Number(op.heightMeters)
                  : analyzed.heightMeters,
              widthScaleOverride: analyzed.widthScale,
              renderMode: (op.renderMode as ActorRenderMode) || 'cutout',
              billboardToCamera:
                op.billboardToCamera !== undefined
                  ? Boolean(op.billboardToCamera)
                  : true,
              referenceThumbUrl: analyzed.thumbUrl,
              photoCutoutUrl: analyzed.photoCutoutUrl,
              silhouetteCutoutUrl: analyzed.silhouetteCutoutUrl,
              cutoutAspect: analyzed.cutoutAspect,
              life: normalizeLifeConfig(op.life),
              performance: normalizePerformanceConfig(op.performance),
              group:
                typeof op.group === 'string' && op.group.trim()
                  ? op.group.trim()
                  : undefined,
              motionPath: normalizeMotionPath(op.motionPath),
              lookAtActorId:
                typeof op.lookAtActorId === 'string' ? op.lookAtActorId : null,
              actionTrack: normalizeActionTrack(op.actionTrack),
            };

            shadowActors = op.clearExistingActors
              ? [newActor]
              : [...shadowActors, newActor];
            b.setActorsList(shadowActors);
            b.setPlacementActorId(null);
            b.setTargetActorId(newActor.id);
            b.controllerRef.current?.setTargetActor(newActor.id);
            if (b.activeProjectId && typeof op.filePath === 'string') {
              await fetch('/api/projects/assets-upload', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  projectId: b.activeProjectId,
                  category: 'cast',
                  sourceAbsPath: op.filePath,
                  overwrite: true,
                  meta: {
                    name: newActor.name,
                    heightMeters: newActor.heightMeters,
                    renderMode: newActor.renderMode,
                  },
                }),
              }).catch(() => {});
              await b.onAgentRefreshShelf?.(b.activeProjectId);
            }
            showNote(`AI Director placed character "${newActor.name}" into 3D scene`);
          } else if (type === 'load_glb') {
            const mediaUrl = String(op.resolvedUrl || op.url || '');
            if (!mediaUrl) throw new Error('load_glb missing filePath/url');
            const label = String(op.name || op.fileName || 'Model_3D').replace(
              /\.[^.]+$/,
              ''
            );
            const posArr = Array.isArray(op.position) ? op.position : [0, 0, -1];

            if (op.target === 'prop') {
              const defaultPropScale = op.preserveMetricScale
                ? [1, 1, 1]
                : [1, 2.5, 1];
              const newProp = normalizeProp(
                {
                  ...op,
                  name: label,
                  kind: 'glb',
                  scale: Array.isArray(op.scale) ? op.scale : defaultPropScale,
                  position: posArr,
                  glbUrl: mediaUrl,
                },
                shadowProps.length
              );
              shadowProps = [...shadowProps.filter((p) => p.id !== newProp.id), newProp];
              b.setPropsList(shadowProps);
            } else {
              const newActor = normalizeActor(
                {
                  ...op,
                  name: label,
                  position: posArr,
                  heightMeters: Number(op.heightMeters) || 1.8,
                  renderMode: 'glb',
                  materialMode: op.materialMode ?? 'original',
                  glbUrl: mediaUrl,
                },
                shadowActors.length
              );
              shadowActors = [...shadowActors.filter((a) => a.id !== newActor.id), newActor];
              b.setActorsList(shadowActors);
              b.setTargetActorId(newActor.id);
            }
          } else if (type === 'upsert_lights') {
            const incoming = Array.isArray(op.lights)
              ? op.lights.map((l, i) =>
                  normalizeLightNode(l as Record<string, unknown>, i)
                )
              : [];
            if (op.replaceAll) {
              shadowLights = incoming;
            } else {
              const map = new Map(shadowLights.map((l) => [l.id, l]));
              for (const l of incoming) map.set(l.id, l);
              shadowLights = Array.from(map.values());
            }
            b.setLightsList(shadowLights);
            showNote(`AI Director configured ${shadowLights.length} 3D scene lights`);
          } else if (type === 'delete_lights') {
            const ids = new Set(Array.isArray(op.ids) ? op.ids.map(String) : []);
            shadowLights = shadowLights.filter((l) => !ids.has(l.id));
            b.setLightsList(shadowLights);
          } else if (type === 'set_atmosphere') {
            if (op.lighting) {
              shadowLighting = op.lighting as LightingPreset;
              b.setLighting(shadowLighting);
            }
            shadowAtmosphere =
              op.atmosphere === null
                ? null
                : {
                    ...(op.merge !== false ? shadowAtmosphere || {} : {}),
                    ...((op.atmosphere || op) as StageAtmosphereConfig),
                  };
            b.setAtmosphere(shadowAtmosphere);
            showNote('AI Director updated atmosphere, fog & exposure');
          } else if (type === 'attach_to_bone') {
            const objectId = String(op.objectId || op.propId || '');
            const att =
              op.detach === true ? null : normalizeBoneAttachment(op.attachTo ?? op);
            let matched = false;
            shadowProps = shadowProps.map((p) => {
              if (p.id === objectId || p.name.toLowerCase() === objectId.toLowerCase()) {
                matched = true;
                return { ...p, attachTo: att ?? null };
              }
              return p;
            });
            if (matched) b.setPropsList(shadowProps);
            shadowActors = shadowActors.map((a) => {
              if (a.id === objectId || a.name.toLowerCase() === objectId.toLowerCase()) {
                matched = true;
                return { ...a, attachTo: att ?? null };
              }
              return a;
            });
            if (matched) b.setActorsList(shadowActors);
            shadowLights = shadowLights.map((l) => {
              if (l.id === objectId || l.name.toLowerCase() === objectId.toLowerCase()) {
                matched = true;
                return { ...l, attachTo: att ?? null };
              }
              return l;
            });
            if (matched) b.setLightsList(shadowLights);
            showNote(
              att
                ? `Attached "${objectId}" to ${att.targetId}.${att.bone || 'root'}`
                : `Detached "${objectId}"`
            );
          } else if (type === 'animate_objects') {
            const animations = Array.isArray(op.animations) ? op.animations : [];
            let propsTouched = false;
            let actorsTouched = false;
            for (const rawAnim of animations) {
              const an = (rawAnim || {}) as Record<string, unknown>;
              const objId = String(an.objectId || an.id || '');
              const tfTrack = normalizeTransformTrack(an.transformTrack ?? an.keyframes);
              const att =
                an.attachTo !== undefined
                  ? normalizeBoneAttachment(an.attachTo)
                  : undefined;
              const vis =
                an.visible !== undefined ? Boolean(an.visible) : undefined;

              shadowProps = shadowProps.map((p) => {
                if (p.id === objId || p.name.toLowerCase() === objId.toLowerCase()) {
                  propsTouched = true;
                  return {
                    ...p,
                    ...(tfTrack !== undefined ? { transformTrack: tfTrack } : {}),
                    ...(att !== undefined ? { attachTo: att } : {}),
                    ...(vis !== undefined ? { visible: vis } : {}),
                  };
                }
                return p;
              });

              shadowActors = shadowActors.map((a) => {
                if (a.id === objId || a.name.toLowerCase() === objId.toLowerCase()) {
                  actorsTouched = true;
                  return {
                    ...a,
                    ...(tfTrack !== undefined ? { transformTrack: tfTrack } : {}),
                    ...(att !== undefined ? { attachTo: att } : {}),
                    ...(vis !== undefined ? { visible: vis } : {}),
                  };
                }
                return a;
              });
            }
            if (propsTouched) b.setPropsList(shadowProps);
            if (actorsTouched) b.setActorsList(shadowActors);
            b.setTimelineActive(true);
            showNote(`AI Director animated ${animations.length} 3D objects`);
          } else if (type === 'apply_shot') {
            const shotId = String(op.shotId || 'push_in');
            const subjectId =
              typeof op.targetActorId === 'string'
                ? op.targetActorId
                : shadowActors[0]?.id ?? null;
            const built = buildShotFromCatalog(shotId, shadowActors, subjectId);
            shadowKeyframes = built.keyframes;
            shadowShotId = shotId;
            const nextMode =
              (op.rigMode as StabilizationMode) || built.recommendedRig;
            shadowRig = { ...shadowRig, mode: nextMode };
            const { totalDurationSec: dSec } = computeTimelineSpans(shadowKeyframes);
            shadowDynamics = normalizeDynamics(
              op,
              dSec,
              EMPTY_CAMERA_DYNAMICS
            );

            b.setKeyframes(shadowKeyframes);
            b.setDynamics(shadowDynamics);
            b.setActiveShotId(shotId);
            b.setSelectedKeyframeId(shadowKeyframes[0]?.id ?? null);
            b.setRig(shadowRig);
            b.setCurrentTimeSec(0);
            b.viewportRef.current?.seekTimeline(0);
            b.setTimelineActive(true);
            b.setIsPlaying(op.autoPlay !== false);
            showNote(`AI Director choreographed "${built.shot.name}"`);
          } else if (type === 'apply_stunt_spline') {
            const stuntParams: StuntSplineParams = {
              preset:
                (op.preset as StuntSplinePresetId) || 'helix_spiral_rise',
              targetActorId:
                typeof op.targetActorId === 'string'
                  ? op.targetActorId
                  : shadowActors[0]?.id ?? null,
              secondActorId:
                typeof op.secondActorId === 'string' ? op.secondActorId : null,
              throughPropId:
                typeof op.throughPropId === 'string' ? op.throughPropId : null,
              durationSec:
                op.durationSec !== undefined ? Number(op.durationSec) : undefined,
              startRadiusM:
                op.startRadiusM !== undefined ? Number(op.startRadiusM) : undefined,
              endRadiusM:
                op.endRadiusM !== undefined ? Number(op.endRadiusM) : undefined,
              startHeightM:
                op.startHeightM !== undefined ? Number(op.startHeightM) : undefined,
              endHeightM:
                op.endHeightM !== undefined ? Number(op.endHeightM) : undefined,
              arcDegrees:
                op.arcDegrees !== undefined ? Number(op.arcDegrees) : undefined,
              bankRollDeg:
                op.bankRollDeg !== undefined ? Number(op.bankRollDeg) : undefined,
              focalLengthMm:
                op.focalLengthMm !== undefined ? Number(op.focalLengthMm) : undefined,
              endFocalLengthMm:
                op.endFocalLengthMm !== undefined
                  ? Number(op.endFocalLengthMm)
                  : undefined,
              clearanceM:
                op.clearanceM !== undefined ? Number(op.clearanceM) : undefined,
              direction: op.direction === 'cw' ? 'cw' : 'ccw',
            };
            const built = buildParametricStuntSpline(
              stuntParams,
              shadowActors,
              shadowProps
            );
            shadowKeyframes = built.keyframes;
            shadowShotId = null;
            const nextMode =
              (op.rigMode as StabilizationMode) || built.recommendedRig;
            shadowRig = { ...shadowRig, mode: nextMode };
            const { totalDurationSec: dSec } = computeTimelineSpans(shadowKeyframes);
            shadowDynamics = normalizeDynamics(op, dSec, built.dynamics);

            b.setKeyframes(shadowKeyframes);
            b.setDynamics(shadowDynamics);
            b.setActiveShotId(null);
            b.setSelectedKeyframeId(shadowKeyframes[0]?.id ?? null);
            b.setRig(shadowRig);
            b.setCurrentTimeSec(0);
            b.viewportRef.current?.seekTimeline(0);
            b.setTimelineActive(true);
            b.setIsPlaying(op.autoPlay !== false);
            showNote(`AI Director choreographed stunt spline "${built.name}"`);
          } else if (type === 'set_keyframes') {
            const kfs = Array.isArray(op.keyframes)
              ? op.keyframes.map((k, i) =>
                  normalizeKeyframe(k as Record<string, unknown>, i)
                )
              : [];
            shadowKeyframes = kfs;
            shadowShotId = null;
            if (op.rigMode) {
              shadowRig = {
                ...shadowRig,
                mode: op.rigMode as StabilizationMode,
              };
              b.setRig(shadowRig);
            }
            if (op.rig && typeof op.rig === 'object') {
              shadowRig = { ...shadowRig, ...(op.rig as Partial<RigSettings>) };
              b.setRig(shadowRig);
            }
            const { totalDurationSec: dSec } = computeTimelineSpans(kfs);
            shadowDynamics = normalizeDynamics(
              op,
              dSec,
              EMPTY_CAMERA_DYNAMICS
            );
            b.setKeyframes(kfs);
            b.setDynamics(shadowDynamics);
            b.setActiveShotId(null);
            b.setSelectedKeyframeId(kfs[0]?.id ?? null);
            b.setCurrentTimeSec(0);
            b.viewportRef.current?.seekTimeline(0);
            b.setTimelineActive(true);
            b.setIsPlaying(Boolean(op.autoPlay));
            showNote(`AI Director set ${kfs.length}-mark custom camera move`);
          } else if (type === 'set_dynamics') {
            const { totalDurationSec: dSec } = computeTimelineSpans(shadowKeyframes);
            shadowDynamics = normalizeDynamics(op, dSec, shadowDynamics);
            b.setDynamics(shadowDynamics);
            showNote('AI Director updated Speed-Ramp & Camera Impulse physics');
          } else if (type === 'set_camera') {
            b.setIsPlaying(false);
            b.setTimelineActive(false);
            const ctrl = b.controllerRef.current;
            if (ctrl) {
              const posArr = Array.isArray(op.position)
                ? op.position
                : ctrl.desired.position;
              const position: [number, number, number] = [
                Number(posArr[0]) || 0,
                Math.max(0.15, Number(posArr[1]) ?? 1.6),
                Number(posArr[2]) || 0,
              ];
              let yaw =
                op.yaw !== undefined ? Number(op.yaw) : ctrl.currentYaw;
              let pitch =
                op.pitch !== undefined ? Number(op.pitch) : ctrl.currentPitch;
              if (Array.isArray(op.lookAt) && op.lookAt.length >= 3) {
                const aim = lookAtToYawPitch(position, [
                  Number(op.lookAt[0]) || 0,
                  Number(op.lookAt[1]) || 0,
                  Number(op.lookAt[2]) || 0,
                ]);
                yaw = aim.yaw;
                pitch = aim.pitch;
              }
              const mm =
                op.focalLengthMm !== undefined
                  ? Number(op.focalLengthMm)
                  : ctrl.currentFocalMm;
              const lockId =
                op.targetActorId !== undefined
                  ? (op.targetActorId as string | null)
                  : ctrl.desired.targetActorId;
              const nextCam: CameraState = {
                position,
                yaw,
                pitch,
                roll: op.roll !== undefined ? Number(op.roll) : 0,
                focalLengthMm: mm,
                targetActorId: lockId,
              };
              b.setFocalMm(mm);
              b.setTargetActorId(lockId);
              ctrl.snapTo(nextCam);
            }
          } else if (type === 'play') {
            if (op.viewMode) b.setViewMode(op.viewMode as ViewportCameraMode);
            if (op.renderPass) b.setRenderPass(op.renderPass as RenderPassMode);
            if (typeof op.timeSec === 'number') {
              b.setCurrentTimeSec(op.timeSec);
              b.viewportRef.current?.seekTimeline(op.timeSec);
              b.setTimelineActive(true);
            }
            if (typeof op.playing === 'boolean') {
              if (op.playing) b.setTimelineActive(true);
              b.setIsPlaying(op.playing);
            }
          }
        }

        // Let React commit & Three.js upload fresh textures/geometries before reporting job-done
        await new Promise((r) => setTimeout(r, 140));

        if (payload.jobId) {
          const latest = bindingsRef.current;
          const summary = buildCompactStateSummary({
            activeProjectId: latest.activeProjectId,
            activeProjectName: latest.activeProjectName,
            activeFolderRelPath: latest.activeFolderRelPath,
            activeOutputDirAbs: latest.activeOutputDirAbs,
            activePresetId: shadowPresetId,
            aspectRatio: shadowAspect,
            lighting: shadowLighting,
            atmosphere: shadowAtmosphere,
            lightsList: shadowLights,
            renderPass: shadowPass,
            rig: shadowRig,
            photoStage: shadowPhotoStage,
            propsList: shadowProps,
            actorsList: shadowActors,
            crowdVariance: shadowCrowdVariance,
            keyframes: shadowKeyframes,
            dynamics: shadowDynamics,
            activeShotId: shadowShotId,
          });

          await fetch('/api/agent/job-done', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              jobId: payload.jobId,
              ok: true,
              state: summary,
            }),
          });
        }
      } catch (err) {
        if (payload.jobId) {
          await fetch('/api/agent/job-done', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              jobId: payload.jobId,
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            }),
          });
        }
      }
    });

    // Autonomous Snapshot or MP4 Render Request from Claude / MCP / CLI
    es.addEventListener('agent_render', async (ev: MessageEvent) => {
      const job = JSON.parse(ev.data) as {
        jobId: string;
        kind:
          | 'snapshot'
          | 'mp4'
          | 'verify'
          | 'control_pack'
          | 'contact_sheet'
          | 'inline_frame';
        timeSec?: number;
        fps?: 24 | 30;
        pass?: RenderPassMode;
        passes?: RenderPassMode[];
        resolution?: '720p' | '1080p';
        shotName?: string;
        outputDir?: string;
        suppressDownload?: boolean;
        exportFirstLastFrames?: boolean;
        exportCameraJson?: boolean;
        sampleCount?: number;
        previousShotAxisSign?: number | null;
        guidance?: 'camera' | 'blocking' | 'full';
        frameCount?: number;
        columns?: number;
        customCells?: Array<{ label: string; subLabel?: string; jpegBase64: string }>;
        customPromptPrefix?: string;
        actorProxy?: ActorProxyMode;
        passActorProxy?: Partial<Record<RenderPassMode, ActorProxyMode>>;
        skipSidecar?: boolean;
      };

      const b = bindingsRef.current;
      const vp = b.viewportRef.current;
      if (!vp) {
        await fetch('/api/agent/job-done', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jobId: job.jobId,
            ok: false,
            error: 'Viewport handle not mounted',
          }),
        });
        return;
      }

      try {
        b.setIsPlaying(false);
        const validPasses: RenderPassMode[] = [
          'clay',
          'depth',
          'normal',
          'lineart',
          'skeleton',
        ];
        const pass: RenderPassMode = validPasses.includes(
          job.pass as RenderPassMode
        )
          ? (job.pass as RenderPassMode)
          : 'clay';
        const shotName = job.shotName || `zion_${b.activePresetId}`;
        const effectiveOutputDir =
          job.outputDir || b.activeOutputDirAbs || undefined;

        if (job.kind === 'verify') {
          const report = vp.verifyShot({
            sampleCount: job.sampleCount,
            previousShotAxisSign: job.previousShotAxisSign ?? null,
            guidance: job.guidance,
          });
          await fetch('/api/agent/job-done', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              jobId: job.jobId,
              ok: true,
              result: report,
            }),
          });
        } else if (job.kind === 'inline_frame') {
          const cell = vp.captureInlineFrameBase64(
            Number(job.timeSec ?? 0),
            pass
          );
          await fetch('/api/agent/job-done', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              jobId: job.jobId,
              ok: true,
              result: cell,
            }),
          });
        } else if (job.kind === 'contact_sheet') {
          showNote(`AI Director rendering Contact Sheet for ${shotName}...`);
          const sheet = await vp.captureContactSheet({
            shotName,
            pass,
            frameCount: job.frameCount,
            columns: job.columns,
            outputDir: effectiveOutputDir,
            customCells: job.customCells,
          });
          await fetch('/api/agent/job-done', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              jobId: job.jobId,
              ok: true,
              result: sheet,
            }),
          });
        } else if (job.kind === 'snapshot') {
          const snap = await vp.captureSnapshot({
            timeSec: Number(job.timeSec ?? 0),
            pass,
            shotName,
            outputDir: effectiveOutputDir,
            actorProxy: job.actorProxy,
          });
          await fetch('/api/agent/job-done', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              jobId: job.jobId,
              ok: true,
              result: snap,
            }),
          });
        } else if (job.kind === 'control_pack') {
          const fps = job.fps === 30 ? 30 : 24;
          const { spans, totalDurationSec } = computeTimelineSpans(b.keyframes);
          const shotText = buildHonestCameraShotText({
            keyframes: b.keyframes,
            spans,
            totalDurationSec,
            actors: b.actorsList,
            rig: b.rig,
            aspectRatio: b.aspectRatio,
            dynamics: b.dynamics,
          });
          const performanceText = buildPerformanceSectionText(b.actorsList);
          const promptText = buildCameraPromptText(
            b.keyframes,
            b.actorsList,
            b.rig,
            b.aspectRatio,
            null,
            b.dynamics,
            {
              structured: true,
              guidance:
                job.guidance === 'camera' ||
                job.guidance === 'blocking' ||
                job.guidance === 'full'
                  ? job.guidance
                  : job.actorProxy === 'none'
                    ? 'camera'
                    : job.actorProxy === 'capsule'
                      ? 'blocking'
                      : 'full',
              generationPrompt: job.customPromptPrefix ?? '',
            }
          );
          const passes: RenderPassMode[] =
            Array.isArray(job.passes) && job.passes.length > 0
              ? job.passes
              : ['clay', 'depth', 'skeleton'];

          showNote(
            `AI Director exporting Control Pack (${passes.join('+').toUpperCase()}) for ${shotName}...`
          );
          const packRes = await vp.exportControlPack({
            fps,
            passes,
            resolution: job.resolution === '1080p' ? '1080p' : '720p',
            shotName,
            promptText,
            outputDir: effectiveOutputDir,
            exportFirstLastFrames: job.exportFirstLastFrames !== false,
            exportCameraJson: job.exportCameraJson !== false,
            actorProxy: job.actorProxy,
            passActorProxy: job.passActorProxy,
          });

          const primaryMp4 =
            packRes.videos.clay ??
            packRes.videos.depth ??
            Object.values(packRes.videos)[0] ??
            null;
          if (!job.skipSidecar) {
            await b.onAgentExportComplete(primaryMp4, shotName);
          } else {
            await b.onAgentRefreshProjectTree?.();
          }
          showNote(`AI Director exported Control Pack for ${shotName}`);

          await fetch('/api/agent/job-done', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              jobId: job.jobId,
              ok: true,
              result: {
                ...packRes,
                promptText,
                shotText,
                performanceText,
              },
            }),
          });
        } else {
          const fps = job.fps === 30 ? 30 : 24;
          const activeShot = b.activeShotId
            ? CINEMA_SHOT_CATALOG.find((s) => s.id === b.activeShotId) ?? null
            : null;
          const basePrompt = buildCameraPromptText(
            b.keyframes,
            b.actorsList,
            b.rig,
            b.aspectRatio,
            activeShot
              ? { name: activeShot.name, summary: activeShot.summary }
              : null,
            b.dynamics
          );
          const promptText = job.customPromptPrefix
            ? `${job.customPromptPrefix.trim()}\n\n${basePrompt}`
            : basePrompt;

          showNote(`AI Director rendering ${shotName} (${pass.toUpperCase()} ${fps}fps)...`);
          const res = await vp.exportMp4({
            fps,
            pass,
            resolution: job.resolution === '1080p' ? '1080p' : '720p',
            shotName,
            promptText,
            outputDir: effectiveOutputDir,
            actorProxy: job.actorProxy,
            suppressDownload: job.suppressDownload ?? true,
          });

          if (!job.skipSidecar) {
            await b.onAgentExportComplete(res.absMp4Path, shotName);
          }

          if (res.savedRelativePath) {
            b.setLastExportStatus(
              `AI Exported ${res.savedRelativePath} (${res.totalFrames}f @ ${fps}fps)`
            );
          }
          showNote(`AI Director exported ${res.filename}`);

          await fetch('/api/agent/job-done', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              jobId: job.jobId,
              ok: true,
              result: {
                mp4Path: res.absMp4Path,
                promptPath: res.absPromptPath,
                savedRelativePath: res.savedRelativePath,
                promptText,
                totalFrames: res.totalFrames,
                durationSec: Math.round(res.durationSec * 100) / 100,
                fps,
                pass,
                width: res.width,
                height: res.height,
              },
            }),
          });
        }
      } catch (err) {
        await fetch('/api/agent/job-done', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jobId: job.jobId,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          }),
        });
      }
    });

    return () => {
      es.close();
    };
  }, []);

  return { agentConnected, agentNote };
}
