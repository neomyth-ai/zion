import React, {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import * as THREE from 'three';
import type {
  ActorProxyMode,
  AspectRatio,
  CameraDynamicsConfig,
  CameraKeyframe,
  CameraState,
  CameraTelemetry,
  CrowdVarianceMap,
  EaseCurve,
  LightingPreset,
  PhotoStageConfig,
  RenderPassMode,
  StageActorNode,
  StageAtmosphereConfig,
  StageLightNode,
  StagePropNode,
  ViewportCameraMode,
} from '../types/stage';
import {
  applyEvaluatedActorMotionToGroup,
  applyStageLighting,
  buildClayActor,
  buildClayPrimitive,
  buildPhotoEnvironmentStage,
  createParallaxFloor,
  disposeThreeGroupChildren,
  getActorFocusPoint,
  onAsyncStageAssetLoaded,
} from '../three/clayBuilder';
import {
  computeMaxActorsMotionDurationSec,
  evaluateActorMotionAtTime,
  evaluateActorsAtTime,
} from '../three/actorMotion';
import { applyCrowdVarianceToActors } from '../shared/crowdVariance.mjs';
import {
  applyAttachmentToThreeObject,
  computeMaxPropsAndLightsDurationSec,
  evaluateGlbAnimationAtTime,
  evaluateObjectTransformTrack,
  getBaseObjectRotationDeg,
  isAttachmentActiveAtTime,
} from '../three/objectAnimation';
import {
  buildAndSyncCustomLights,
  computeStageSpatialBounds,
  updateVfxAndMirrorsForPass,
} from '../three/vfxAndLighting';
import { OpticalDofBokehRenderer } from '../three/dofBokehPass';
import {
  CinemaCameraController,
  focalLengthToVerticalFov,
  type RigSettings,
} from '../three/cameraPhysics';
import {
  computeTimelineSpans,
  evaluateChoreographyAtTime,
  resolveKeyframeEuler,
} from '../three/choreography';
import {
  buildChoreographyPathGroup,
  buildLiveShotCameraAvatar,
  createNormalizedDepthMaterial,
} from '../three/pathGizmos';
import {
  buildOpenPoseOverlayGroup,
  captureCameraFrameExtrinsics,
  createBlackOccluderMaterial,
  createLineArtPassMaterial,
  createViewNormalMaterial,
  disposeOpenPoseOverlayGroup,
  type CameraFrameExtrinsicsRecord,
} from '../three/controlPasses';
import {
  verifyShotTelemetry,
  type ShotTelemetryReport,
} from '../three/shotTelemetryVerifier';

export interface ExportVideoOptions {
  fps: 24 | 30;
  pass: RenderPassMode;
  resolution: '720p' | '1080p';
  shotName: string;
  promptText: string;
  outputDir?: string;
  actorProxy?: ActorProxyMode;
  suppressDownload?: boolean;
  onProgress?: (pct: number, frameIdx: number, totalFrames: number) => void;
}

export interface ExportVideoResult {
  savedRelativePath: string | null;
  absMp4Path: string | null;
  absPromptPath: string | null;
  filename: string;
  totalFrames: number;
  durationSec: number;
  width: number;
  height: number;
}

export interface SnapshotOptions {
  timeSec: number;
  pass: RenderPassMode;
  shotName: string;
  outputDir?: string;
  actorProxy?: ActorProxyMode;
}

export interface SnapshotResult {
  imagePath: string;
  bytes: number;
  width: number;
  height: number;
  jpegBase64?: string;
}

export interface ContactSheetOptions {
  shotName: string;
  pass?: RenderPassMode;
  frameCount?: number;
  columns?: number;
  outputDir?: string;
  customCells?: Array<{ label: string; subLabel?: string; jpegBase64: string }>;
}

export interface ContactSheetResult {
  imagePath: string;
  bytes: number;
  width: number;
  height: number;
  frameCount: number;
  jpegBase64: string;
}

export interface ControlPackOptions {
  fps: 24 | 30;
  passes: RenderPassMode[];
  resolution: '720p' | '1080p';
  shotName: string;
  promptText: string;
  outputDir?: string;
  exportFirstLastFrames?: boolean;
  exportCameraJson?: boolean;
  actorProxy?: ActorProxyMode;
  passActorProxy?: Partial<Record<RenderPassMode, ActorProxyMode>>;
}

export interface ControlPackResult {
  shotName: string;
  totalFrames: number;
  durationSec: number;
  fps: 24 | 30;
  width: number;
  height: number;
  videos: Record<string, string | null>;
  firstFramePngPath: string | null;
  lastFramePngPath: string | null;
  cameraJsonPath: string | null;
  promptPath: string | null;
}

export interface ZionViewportHandle {
  captureCurrentKeyframe: (
    label: string,
    staySec: number,
    travelSec: number,
    ease: EaseCurve
  ) => CameraKeyframe;
  snapCameraToKeyframe: (kf: CameraKeyframe) => void;
  seekTimeline: (timeSec: number) => void;
  captureSnapshot: (opts: SnapshotOptions) => Promise<SnapshotResult>;
  captureContactSheet: (opts: ContactSheetOptions) => Promise<ContactSheetResult>;
  captureInlineFrameBase64: (
    timeSec: number,
    pass?: RenderPassMode
  ) => { jpegBase64: string; label: string; subLabel: string };
  exportMp4: (opts: ExportVideoOptions) => Promise<ExportVideoResult>;
  exportControlPack: (opts: ControlPackOptions) => Promise<ControlPackResult>;
  verifyShot: (opts?: {
    sampleCount?: number;
    previousShotAxisSign?: number | null;
    guidance?: 'camera' | 'blocking' | 'full';
  }) => ShotTelemetryReport;
}

interface ZionViewportProps {
  aspectRatio: AspectRatio;
  lighting: LightingPreset;
  atmosphere?: StageAtmosphereConfig | null;
  lightsList?: StageLightNode[];
  renderPass: RenderPassMode;
  viewMode: ViewportCameraMode;
  showPathInShotView: boolean;
  photoStage: PhotoStageConfig | null;
  placementActorId: string | null;
  placementIntent?: 'place' | 'waypoint';
  onPlaceActorAtPoint: (actorId: string, point: [number, number, number]) => void;
  onExitPlacementMode: () => void;
  propsList: StagePropNode[];
  actorsList: StageActorNode[];
  crowdVariance?: CrowdVarianceMap | null;
  keyframes: CameraKeyframe[];
  dynamics?: CameraDynamicsConfig | null;
  selectedKeyframeId: string | null;
  timelineActive: boolean; // true while playing or scrubbing timeline
  isPlaying: boolean;
  loopPlayback: boolean;
  timelineTimeSec: number;
  onTimelineTimeSync: (tSec: number) => void;
  onPlaybackComplete: () => void;
  selectedNode: { type: 'actor' | 'prop'; id: string } | null;
  onSelectNode: (node: { type: 'actor' | 'prop'; id: string } | null) => void;
  rig: RigSettings;
  showGrid: boolean;
  showThirds: boolean;
  showSafeZone: boolean;
  showEyelines: boolean;
  ghostImageUrl: string | null;
  ghostOpacity: number;
  ghostVisible: boolean;
  controllerRef: React.MutableRefObject<CinemaCameraController | null>;
  initialCamera: CameraState;
  onTelemetry: (t: CameraTelemetry) => void;
  onFocalChangeSync: (mm: number) => void;
  onToggleTargetLock: () => void;
  onQuickAddMarkHotkey: () => void;
  onTogglePlayHotkey: () => void;
  onToggleViewModeHotkey: () => void;
  onBreakTimelineToManualFly: () => void;
  dragToolMode?: 'look' | 'move' | 'orbit';
  isSuspended?: boolean;
}

const DEPTH_BG_COLOR = new THREE.Color('#050505');
const NORMAL_BG_COLOR = new THREE.Color('#8080ff');
const BLACK_BG_COLOR = new THREE.Color('#000000');

function isSameTelemetry(
  a: CameraTelemetry | null,
  b: CameraTelemetry
): boolean {
  if (!a) return false;
  return (
    a.position[0] === b.position[0] &&
    a.position[1] === b.position[1] &&
    a.position[2] === b.position[2] &&
    a.yaw === b.yaw &&
    a.pitch === b.pitch &&
    a.roll === b.roll &&
    a.focalLengthMm === b.focalLengthMm &&
    a.fovDeg === b.fovDeg &&
    a.shotSize === b.shotSize &&
    a.angleLabel === b.angleLabel &&
    a.distanceToSubject === b.distanceToSubject &&
    a.speedGear === b.speedGear &&
    a.pointerLocked === b.pointerLocked
  );
}

const ASPECT_VALUES: Record<AspectRatio, number> = {
  '9:16': 9 / 16,
  '16:9': 16 / 9,
  '2.39:1': 2.39,
};

const PRIME_HOTKEYS: Record<string, number> = {
  Digit1: 16,
  Digit2: 24,
  Digit3: 35,
  Digit4: 50,
  Digit5: 85,
  Digit6: 135,
};

function getExportPixelDimensions(
  aspectRatio: AspectRatio,
  resolution: '720p' | '1080p'
): { width: number; height: number } {
  const base = resolution === '1080p' ? 1920 : 1280;
  const short = resolution === '1080p' ? 1080 : 720;
  if (aspectRatio === '9:16') {
    return { width: short, height: base };
  }
  if (aspectRatio === '2.39:1') {
    const h = Math.floor(base / 2.39 / 2) * 2;
    return { width: base, height: h };
  }
  return { width: base, height: short };
}

export const ZionViewport = forwardRef<ZionViewportHandle, ZionViewportProps>(
  (
    {
      isSuspended = false,
      aspectRatio,
      lighting,
      atmosphere = null,
      lightsList = [],
      renderPass,
      viewMode,
      showPathInShotView,
      photoStage,
      placementActorId,
      placementIntent = 'place',
      onPlaceActorAtPoint,
      onExitPlacementMode,
      propsList,
      actorsList,
      crowdVariance = null,
      keyframes,
      dynamics = null,
      selectedKeyframeId,
      timelineActive,
      isPlaying,
      loopPlayback,
      timelineTimeSec,
      onTimelineTimeSync,
      onPlaybackComplete,
      selectedNode,
      onSelectNode,
      rig,
      showGrid,
      showThirds,
      showSafeZone,
      showEyelines,
      ghostImageUrl,
      ghostOpacity,
      ghostVisible,
      controllerRef,
      initialCamera,
      onTelemetry,
      onFocalChangeSync,
      onToggleTargetLock,
      onQuickAddMarkHotkey,
      onTogglePlayHotkey,
      onToggleViewModeHotkey,
      onBreakTimelineToManualFly,
      dragToolMode = 'look',
    },
    ref
  ) => {
    const bayRef = useRef<HTMLDivElement | null>(null);
    const canvasHostRef = useRef<HTMLDivElement | null>(null);

    const [frameSize, setFrameSize] = useState<{ width: number; height: number }>({
      width: 960,
      height: 540,
    });

    const sceneRef = useRef<THREE.Scene | null>(null);
    const shotCameraRef = useRef<THREE.PerspectiveCamera | null>(null);
    const directorCameraRef = useRef<THREE.PerspectiveCamera | null>(null);
    const directorCtrlRef = useRef<CinemaCameraController | null>(null);
    const rendererRef = useRef<THREE.WebGLRenderer | null>(null);

    const lightGroupRef = useRef<THREE.Group | null>(null);
    const customLightsGroupRef = useRef<THREE.Group | null>(null);
    const floorGroupRef = useRef<THREE.Group | null>(null);
    const contentGroupRef = useRef<THREE.Group | null>(null);
    const pathGroupRef = useRef<THREE.Group | null>(null);
    const camAvatarRef = useRef<THREE.Group | null>(null);
    const depthMatRef = useRef<THREE.ShaderMaterial | null>(null);
    const normalMatRef = useRef<THREE.ShaderMaterial | null>(null);
    const lineArtMatRef = useRef<THREE.ShaderMaterial | null>(null);
    const blackOccluderMatRef = useRef<THREE.MeshBasicMaterial | null>(null);
    const dofRendererRef = useRef<OpticalDofBokehRenderer | null>(null);
    const skelSceneRef = useRef<THREE.Scene | null>(null);
    const isExportingRef = useRef<boolean>(false);
    const isSuspendedRef = useRef<boolean>(isSuspended);
    isSuspendedRef.current = isSuspended;
    const wakeLoopFnRef = useRef<((frames?: number) => void) | null>(null);
    const lastSyncedStageTimeRef = useRef<number | null>(null);
    const lastPushedTelemetryRef = useRef<CameraTelemetry | null>(null);

    // Synced refs for animation loop
    const rigRef = useRef(rig);
    rigRef.current = rig;
    const propsRef = useRef(propsList);
    propsRef.current = propsList;
    const actorsRef = useRef(actorsList);
    actorsRef.current = actorsList;
    const crowdVarianceRef = useRef(crowdVariance);
    crowdVarianceRef.current = crowdVariance;
    const lightsRef = useRef(lightsList);
    lightsRef.current = lightsList;
    const atmosphereRef = useRef(atmosphere);
    atmosphereRef.current = atmosphere;
    const keyframesRef = useRef(keyframes);
    keyframesRef.current = keyframes;
    const dynamicsRef = useRef(dynamics);
    dynamicsRef.current = dynamics;
    const timelineActiveRef = useRef(timelineActive);
    timelineActiveRef.current = timelineActive;
    const isPlayingRef = useRef(isPlaying);
    isPlayingRef.current = isPlaying;
    const loopPlaybackRef = useRef(loopPlayback);
    loopPlaybackRef.current = loopPlayback;
    // Native WebGL-owned playback clock — zero React setState jitter during 60-120fps playback
    const liveTimeRef = useRef(timelineTimeSec);
    if (!isPlaying) {
      liveTimeRef.current = timelineTimeSec;
    }
    const onTimeSyncRef = useRef(onTimelineTimeSync);
    onTimeSyncRef.current = onTimelineTimeSync;
    const onPlayCompleteRef = useRef(onPlaybackComplete);
    onPlayCompleteRef.current = onPlaybackComplete;
    const viewModeRef = useRef(viewMode);
    viewModeRef.current = viewMode;
    const renderPassRef = useRef(renderPass);
    renderPassRef.current = renderPass;
    const showPathInShotRef = useRef(showPathInShotView);
    showPathInShotRef.current = showPathInShotView;
    const lightingRef = useRef(lighting);
    lightingRef.current = lighting;
    const aspectRatioRef = useRef(aspectRatio);
    aspectRatioRef.current = aspectRatio;
    const aspectValRef = useRef(ASPECT_VALUES[aspectRatio]);
    aspectValRef.current = ASPECT_VALUES[aspectRatio];
    const frameSizeRef = useRef(frameSize);
    frameSizeRef.current = frameSize;

    const onTelemetryRef = useRef(onTelemetry);
    onTelemetryRef.current = onTelemetry;
    const onFocalSyncRef = useRef(onFocalChangeSync);
    onFocalSyncRef.current = onFocalChangeSync;
    const onSelectRef = useRef(onSelectNode);
    onSelectRef.current = onSelectNode;
    const placementActorIdRef = useRef(placementActorId);
    placementActorIdRef.current = placementActorId;
    const placementIntentRef = useRef(placementIntent);
    placementIntentRef.current = placementIntent;
    const onPlaceActorRef = useRef(onPlaceActorAtPoint);
    onPlaceActorRef.current = onPlaceActorAtPoint;
    const onExitPlacementRef = useRef(onExitPlacementMode);
    onExitPlacementRef.current = onExitPlacementMode;
    const onToggleLockRef = useRef(onToggleTargetLock);
    onToggleLockRef.current = onToggleTargetLock;
    const onAddMarkRef = useRef(onQuickAddMarkHotkey);
    onAddMarkRef.current = onQuickAddMarkHotkey;
    const onTogglePlayRef = useRef(onTogglePlayHotkey);
    onTogglePlayRef.current = onTogglePlayHotkey;
    const onToggleViewRef = useRef(onToggleViewModeHotkey);
    onToggleViewRef.current = onToggleViewModeHotkey;
    const onBreakManualRef = useRef(onBreakTimelineToManualFly);
    onBreakManualRef.current = onBreakTimelineToManualFly;
    const dragToolModeRef = useRef(dragToolMode);
    dragToolModeRef.current = dragToolMode;

    const setStageHelperGizmosVisible = (visible: boolean) => {
      const contentGroup = contentGroupRef.current;
      if (!contentGroup) return;
      contentGroup.traverse((obj) => {
        if (obj.userData?.isHelperGizmo) {
          obj.visible = visible;
        }
      });
    };

    const setDepthPassSilhouetteSwap = (inDepth: boolean) => {
      const contentGroup = contentGroupRef.current;
      if (!contentGroup) return;
      contentGroup.traverse((obj) => {
        if (obj.userData?.isAlphaCutoutCard) {
          obj.visible = !inDepth;
        } else if (obj.userData?.isDepthOnlyProxy) {
          obj.visible = inDepth;
        }
      });
    };

    const applyActorProxyVisibility = (
      proxyMode: ActorProxyMode,
      tSec: number
    ): (() => void) => {
      const contentGroup = contentGroupRef.current;
      if (!contentGroup || proxyMode === 'full') {
        if (contentGroup) {
          contentGroup.traverse((obj) => {
            if (obj.userData?.isActorCapsuleProxy) {
              obj.visible = false;
            }
          });
        }
        return () => {};
      }

      const savedStates: Array<{ obj: THREE.Object3D; visible: boolean }> = [];
      const remember = (obj: THREE.Object3D, nextVis: boolean) => {
        savedStates.push({ obj, visible: obj.visible });
        obj.visible = nextVis;
      };

      // Hide any prop attached to an actor so attached weapons/crowns never leak pose into capsule/none passes
      for (const prop of propsRef.current) {
        if (
          prop.attachTo &&
          (prop.attachTo.targetType ?? 'actor') === 'actor' &&
          isAttachmentActiveAtTime(prop.attachTo, tSec)
        ) {
          const propObj = contentGroup.getObjectByName(prop.id);
          if (propObj) remember(propObj, false);
        }
      }

      for (const child of contentGroup.children) {
        if (child.userData?.nodeType !== 'actor' || !child.visible) continue;
        if (proxyMode === 'none') {
          remember(child, false);
        } else if (proxyMode === 'capsule') {
          for (const sub of child.children) {
            if (sub.userData?.isActorCapsuleProxy) {
              remember(sub, true);
            } else {
              remember(sub, false);
            }
          }
        }
      }

      return () => {
        for (let i = savedStates.length - 1; i >= 0; i--) {
          savedStates[i].obj.visible = savedStates[i].visible;
        }
      };
    };

    const updateBillboardCutouts = (camWorldPos: THREE.Vector3) => {
      const contentGroup = contentGroupRef.current;
      if (!contentGroup) return;
      const worldPos = new THREE.Vector3();
      contentGroup.traverse((obj) => {
        if (obj.userData?.isBillboardPivot && obj.parent) {
          obj.parent.getWorldPosition(worldPos);
          const dx = camWorldPos.x - worldPos.x;
          const dz = camWorldPos.z - worldPos.z;
          const worldYaw = Math.atan2(dx, dz);
          obj.rotation.y = worldYaw - obj.parent.rotation.y;
        }
      });
    };

    const computeEffectiveShotDurationSec = () => {
      const kfs = keyframesRef.current;
      const { totalDurationSec: camDur } = computeTimelineSpans(kfs);
      const actorDur = computeMaxActorsMotionDurationSec(
        actorsRef.current,
        crowdVarianceRef.current
      );
      const propLightDur = computeMaxPropsAndLightsDurationSec(
        propsRef.current,
        lightsRef.current
      );
      const animDur = Math.max(actorDur, propLightDur);
      const raw = kfs.length >= 2 ? Math.max(camDur, animDur) : animDur || camDur;
      return Math.max(1.0, raw || 3.0);
    };

    /**
     * Deterministically evaluates ALL 3D objects at `tSec`:
     * 1) Props (`transformTrack` 6-DOF rolling/tumbling/scaling/visibility + `.glb` clips)
     * 2) Actors (`motionPath`, `actionTrack` 20 poses, on-the-spot turns, 3D faces, tails, 2-bone arm IK, `.glb` clips)
     * 3) Bone & Object Socket Attachments (`attachTo` with `attachAtSec` / `detachAtSec`)
     * 4) Custom Placeable & Fading 3D Lights (`intensityTrack`, `flicker`, `attachTo`)
     */
    const syncActorsAtTime = (tSec: number, force = false) => {
      const contentGroup = contentGroupRef.current;
      if (!contentGroup) return;
      if (!force && lastSyncedStageTimeRef.current === tSec) {
        return;
      }
      lastSyncedStageTimeRef.current = tSec;
      if (rendererRef.current) {
        rendererRef.current.shadowMap.needsUpdate = true;
      }
      const d2r = THREE.MathUtils.degToRad;

      // 1. Evaluate 6-DOF moving props (doors, rolling slabs, flying darts, rigged GLB props)
      for (const prop of propsRef.current) {
        const propObj = contentGroup.getObjectByName(prop.id);
        if (!propObj) continue;

        const baseRot = getBaseObjectRotationDeg(prop);
        const ev = evaluateObjectTransformTrack(
          prop.position,
          baseRot,
          prop.scale,
          prop.visible !== false,
          prop.transformTrack,
          tSec
        );
        propObj.visible = ev.visible;

        const baseScale = (propObj.userData?.baseScale as
          | [number, number, number]
          | undefined) ?? [
          Math.max(1e-3, prop.scale[0] || 1),
          Math.max(1e-3, prop.scale[1] || 1),
          Math.max(1e-3, prop.scale[2] || 1),
        ];
        propObj.scale.set(
          ev.scale[0] / baseScale[0],
          ev.scale[1] / baseScale[1],
          ev.scale[2] / baseScale[2]
        );

        if (!isAttachmentActiveAtTime(prop.attachTo, tSec)) {
          propObj.position.set(...ev.position);
          propObj.rotation.set(
            d2r(ev.rotationDeg[0]),
            d2r(ev.rotationDeg[1]),
            d2r(ev.rotationDeg[2]),
            'YXZ'
          );
        }

        if (propObj.userData?.glbMixer) {
          evaluateGlbAnimationAtTime(
            propObj,
            prop.animationClip,
            prop.animationSpeed,
            prop.animationLoop,
            prop.clipTrack,
            tSec
          );
        }
      }

      // 2. Evaluate Actors (poses, gait, crowd variance, on-the-spot turning, 3D faces, procedural life, tails, GLB clips, and 2-bone Arm IK)
      const variedActors = applyCrowdVarianceToActors(
        actorsRef.current,
        crowdVarianceRef.current
      );
      const dynActors = evaluateActorsAtTime(
        variedActors,
        tSec,
        crowdVarianceRef.current
      );
      for (const actor of variedActors) {
        const obj = contentGroup.getObjectByName(actor.id);
        if (!obj) continue;
        const ev = evaluateActorMotionAtTime(actor, tSec, dynActors);
        applyEvaluatedActorMotionToGroup(obj, ev, dynActors, contentGroup);
      }

      // 3. Apply Socket / Bone Parenting (`attachTo` — 2 passes so chained attachments e.g. actor->slab->gada resolve!)
      contentGroup.updateMatrixWorld(true);
      for (let passIdx = 0; passIdx < 2; passIdx++) {
        for (const actor of actorsRef.current) {
          if (isAttachmentActiveAtTime(actor.attachTo, tSec) && actor.attachTo) {
            const actorObj = contentGroup.getObjectByName(actor.id);
            if (actorObj) {
              applyAttachmentToThreeObject(actorObj, contentGroup, actor.attachTo);
            }
          }
        }
        for (const prop of propsRef.current) {
          if (isAttachmentActiveAtTime(prop.attachTo, tSec) && prop.attachTo) {
            const propObj = contentGroup.getObjectByName(prop.id);
            if (propObj) {
              applyAttachmentToThreeObject(propObj, contentGroup, prop.attachTo);
            }
          }
        }
      }

      // 4. Sync Custom Placeable & Fading 3D Scene Lights
      if (customLightsGroupRef.current) {
        buildAndSyncCustomLights(
          customLightsGroupRef.current,
          contentGroup,
          lightsRef.current,
          dynActors,
          tSec
        );
      }
    };

    const renderPassFrame = (
      pass: RenderPassMode,
      activeCam: THREE.PerspectiveCamera,
      showGizmosInClay: boolean,
      tSec = 0,
      dofParams?: {
        focalLengthMm: number;
        apertureFStop?: number;
        focusDistanceM?: number;
        width: number;
        height: number;
      },
      actorProxy: ActorProxyMode = 'full'
    ) => {
      const renderer = rendererRef.current;
      const scene = sceneRef.current;
      const contentGroup = contentGroupRef.current;
      if (!renderer || !scene || !contentGroup) return;

      updateVfxAndMirrorsForPass(contentGroup, tSec, pass === 'clay');
      const restoreActorProxy = applyActorProxyVisibility(actorProxy, tSec);

      try {
        if (pass === 'clay') {
          setStageHelperGizmosVisible(showGizmosInClay);
          setDepthPassSilhouetteSwap(false);
          scene.overrideMaterial = null;
          renderer.toneMapping = THREE.ACESFilmicToneMapping;
          renderer.toneMappingExposure = atmosphereRef.current?.exposure ?? 1.05;

          if (
            dofParams &&
            dofParams.apertureFStop !== undefined &&
            dofParams.apertureFStop < 11 &&
            dofRendererRef.current
          ) {
            dofRendererRef.current.renderWithBokeh(renderer, scene, activeCam, {
              width: dofParams.width,
              height: dofParams.height,
              focalLengthMm: dofParams.focalLengthMm,
              apertureFStop: dofParams.apertureFStop,
              focusDistanceM: dofParams.focusDistanceM ?? 4.5,
            });
          } else {
            dofRendererRef.current?.releaseTarget();
            renderer.render(scene, activeCam);
          }
          return;
        }

        const prevBg = scene.background;
        const prevFog = scene.fog;
        const prevOverride = scene.overrideMaterial;
        setStageHelperGizmosVisible(false);

        if (pass === 'depth' && depthMatRef.current) {
          if (actorProxy === 'full') setDepthPassSilhouetteSwap(true);
          const bounds = computeStageSpatialBounds(
            propsRef.current,
            actorsRef.current,
            activeCam.position
          );
          depthMatRef.current.uniforms.uNear.value =
            atmosphereRef.current?.depthNearM ?? bounds.depthNearM;
          depthMatRef.current.uniforms.uFar.value =
            atmosphereRef.current?.depthFarM ?? bounds.depthFarM;
          scene.overrideMaterial = depthMatRef.current;
          scene.background = DEPTH_BG_COLOR;
          scene.fog = null;
          renderer.toneMapping = THREE.NoToneMapping;
          renderer.render(scene, activeCam);
        } else if (pass === 'normal' && normalMatRef.current) {
          if (actorProxy === 'full') setDepthPassSilhouetteSwap(true);
          scene.overrideMaterial = normalMatRef.current;
          scene.background = NORMAL_BG_COLOR;
          scene.fog = null;
          renderer.toneMapping = THREE.NoToneMapping;
          renderer.render(scene, activeCam);
        } else if (pass === 'lineart' && lineArtMatRef.current) {
          if (actorProxy === 'full') setDepthPassSilhouetteSwap(true);
          scene.overrideMaterial = lineArtMatRef.current;
          scene.background = BLACK_BG_COLOR;
          scene.fog = null;
          renderer.toneMapping = THREE.NoToneMapping;
          renderer.render(scene, activeCam);
        } else if (pass === 'skeleton' && blackOccluderMatRef.current) {
          // 1. Render solid 3D architecture in pure #000000 writing Z-depth (hiding actor clay meshes)
          const hiddenActors: THREE.Object3D[] = [];
          for (const child of contentGroup.children) {
            if (child.userData?.nodeType === 'actor' && child.visible) {
              child.visible = false;
              hiddenActors.push(child);
            }
          }
          scene.overrideMaterial = blackOccluderMatRef.current;
          scene.background = BLACK_BG_COLOR;
          scene.fog = null;
          renderer.toneMapping = THREE.NoToneMapping;
          renderer.render(scene, activeCam);

          // Restore actor visibility so world matrices remain valid for OpenPose joint extraction
          for (const a of hiddenActors) a.visible = true;
          scene.overrideMaterial = null;

          // 2. Render 18-keypoint COCO/OpenPose 3D RGB skeleton against the architecture depth buffer!
          if (actorProxy !== 'none') {
            const poseOverlay = buildOpenPoseOverlayGroup(
              contentGroup,
              actorsRef.current
            );
            const skelScene =
              skelSceneRef.current ?? (skelSceneRef.current = new THREE.Scene());
            skelScene.clear();
            skelScene.add(poseOverlay);
            const prevAutoClear = renderer.autoClear;
            renderer.autoClear = false;
            renderer.render(skelScene, activeCam);
            renderer.autoClear = prevAutoClear;
            skelScene.clear();
            disposeOpenPoseOverlayGroup(poseOverlay);
          }
        }

        scene.overrideMaterial = prevOverride;
        scene.background = prevBg;
        scene.fog = prevFog;
        renderer.toneMapping = THREE.ACESFilmicToneMapping;
        setDepthPassSilhouetteSwap(false);
      } finally {
        restoreActorProxy();
      }
    };

    useImperativeHandle(ref, () => ({
      captureCurrentKeyframe: (label, staySec, travelSec, ease) => {
        const ctrl = controllerRef.current;
        if (!ctrl) {
          return {
            id: `kf-${Date.now()}`,
            label,
            position: [0, 1.6, 5],
            yaw: 0,
            pitch: 0,
            roll: 0,
            focalLengthMm: 35,
            targetActorId: null,
            framingOffsetYaw: 0,
            framingOffsetPitch: 0,
            staySec,
            travelSec,
            ease,
          };
        }

        // If timeline is currently scrubbed/active, capture the evaluated shot pose or live flight pose
        if (timelineActiveRef.current && keyframesRef.current.length > 0) {
          const pose = evaluateChoreographyAtTime(
            liveTimeRef.current,
            keyframesRef.current,
            actorsRef.current,
            rigRef.current,
            dynamicsRef.current
          );
          return {
            id: `kf-${Date.now()}`,
            label,
            position: [
              Math.round(pose.position.x * 10000) / 10000,
              Math.round(pose.position.y * 10000) / 10000,
              Math.round(pose.position.z * 10000) / 10000,
            ],
            yaw: Math.round(pose.yaw * 100) / 100,
            pitch: Math.round(pose.pitch * 100) / 100,
            roll: Math.round(pose.roll * 100) / 100,
            focalLengthMm: Math.round(pose.focalLengthMm * 10) / 10,
            targetActorId: ctrl.desired.targetActorId,
            aimWorldPoint: null,
            framingOffsetYaw: Math.round(ctrl.framingOffsetYaw * 100) / 100,
            framingOffsetPitch: Math.round(ctrl.framingOffsetPitch * 100) / 100,
            staySec,
            travelSec,
            ease,
          };
        }

        return {
          id: `kf-${Date.now()}`,
          label,
          position: [
            Math.round(ctrl.currentPos.x * 10000) / 10000,
            Math.round(ctrl.currentPos.y * 10000) / 10000,
            Math.round(ctrl.currentPos.z * 10000) / 10000,
          ],
          yaw: Math.round(ctrl.currentYaw * 100) / 100,
          pitch: Math.round(ctrl.currentPitch * 100) / 100,
          // Capture intentional Dutch roll (desired.roll), never temporary lateral movement banking!
          roll: Math.round(ctrl.desired.roll * 100) / 100,
          focalLengthMm: Math.round(ctrl.currentFocalMm * 10) / 10,
          targetActorId: ctrl.desired.targetActorId,
          aimWorldPoint: null,
          framingOffsetYaw: Math.round(ctrl.framingOffsetYaw * 100) / 100,
          framingOffsetPitch: Math.round(ctrl.framingOffsetPitch * 100) / 100,
          staySec,
          travelSec,
          ease,
        };
      },

      seekTimeline: (timeSec: number) => {
        liveTimeRef.current = Math.max(0, timeSec);
        wakeLoopFnRef.current?.(2);
      },

      captureInlineFrameBase64: (timeSec: number, pass: RenderPassMode = 'clay') => {
        const renderer = rendererRef.current;
        const scene = sceneRef.current;
        const shotCam = shotCameraRef.current;
        const pathGroup = pathGroupRef.current;
        const camAvatar = camAvatarRef.current;
        if (!renderer || !scene || !shotCam) {
          throw new Error('WebGL renderer not ready');
        }

        const dims = getExportPixelDimensions(aspectRatioRef.current, '720p');
        // Downscale cell render slightly for fast multi-frame contact-sheet assembly
        const cellW = Math.max(240, Math.round(dims.width * 0.55));
        const cellH = Math.max(240, Math.round(dims.height * 0.55));
        const exportAspect = dims.width / dims.height;
        const kfs = keyframesRef.current;

        const prevPixelRatio = renderer.getPixelRatio();
        isExportingRef.current = true;
        try {
          if (pathGroup) pathGroup.visible = false;
          if (camAvatar) camAvatar.visible = false;
          setStageHelperGizmosVisible(false);
          renderer.setPixelRatio(1);
          renderer.setSize(cellW, cellH, false);

          let warpedT = timeSec;
          let focalMm = controllerRef.current?.currentFocalMm ?? 35;
          let fStop: number | undefined;
          let focusDistM: number | undefined;

          if (kfs.length > 0) {
            const pose = evaluateChoreographyAtTime(
              timeSec,
              kfs,
              actorsRef.current,
              rigRef.current,
              dynamicsRef.current
            );
            warpedT = pose.warpedTimeSec ?? timeSec;
            focalMm = pose.focalLengthMm;
            fStop = pose.apertureFStop;
            focusDistM = pose.focusDistanceM;
            shotCam.position.copy(pose.position);
            shotCam.quaternion.copy(pose.quaternion);
            shotCam.fov = focalLengthToVerticalFov(focalMm, exportAspect);
          } else if (controllerRef.current) {
            shotCam.position.copy(controllerRef.current.currentPos);
            shotCam.fov = focalLengthToVerticalFov(focalMm, exportAspect);
          }

          syncActorsAtTime(warpedT);
          shotCam.aspect = exportAspect;
          shotCam.updateProjectionMatrix();
          updateBillboardCutouts(shotCam.position);
          renderPassFrame(pass, shotCam, false, warpedT, {
            focalLengthMm: focalMm,
            apertureFStop: fStop,
            focusDistanceM: focusDistM,
            width: cellW,
            height: cellH,
          });

          const jpegBase64 = renderer.domElement
            .toDataURL('image/jpeg', 0.88)
            .replace(/^data:image\/jpeg;base64,/, '');

          const dofTag =
            fStop !== undefined && fStop < 11
              ? ` f/${fStop.toFixed(1)} @${(focusDistM ?? 4).toFixed(1)}m`
              : '';
          return {
            jpegBase64,
            label: `t=${timeSec.toFixed(2)}s`,
            subLabel: `${Math.round(focalMm)}mm${dofTag}`,
          };
        } finally {
          renderer.setPixelRatio(prevPixelRatio);
          renderer.setSize(
            frameSizeRef.current.width,
            frameSizeRef.current.height,
            true
          );
          setStageHelperGizmosVisible(true);
          syncActorsAtTime(timelineActiveRef.current ? liveTimeRef.current : 0, true);
          isExportingRef.current = false;
          wakeLoopFnRef.current?.(2);
        }
      },

      captureSnapshot: async (opts) => {
        const renderer = rendererRef.current;
        const scene = sceneRef.current;
        const shotCam = shotCameraRef.current;
        const pathGroup = pathGroupRef.current;
        const camAvatar = camAvatarRef.current;
        const depthMat = depthMatRef.current;

        if (!renderer || !scene || !shotCam || !depthMat) {
          throw new Error('WebGL renderer not ready');
        }

        await new Promise((r) => setTimeout(r, 60));

        const dims = getExportPixelDimensions(aspectRatioRef.current, '720p');
        const exportAspect = dims.width / dims.height;
        const kfs = keyframesRef.current;

        isExportingRef.current = true;
        const prevBg = scene.background;
        const prevFog = scene.fog;
        const prevOverride = scene.overrideMaterial;
        const prevPixelRatio = renderer.getPixelRatio();

        try {
          if (pathGroup) pathGroup.visible = false;
          if (camAvatar) camAvatar.visible = false;
          setStageHelperGizmosVisible(false);

          renderer.setPixelRatio(1);
          renderer.setSize(dims.width, dims.height, false);

          let warpedT = opts.timeSec;
          let focalMm = controllerRef.current?.currentFocalMm ?? 35;
          let fStop: number | undefined;
          let focusDistM: number | undefined;

          if (kfs.length > 0) {
            const pose = evaluateChoreographyAtTime(
              opts.timeSec,
              kfs,
              actorsRef.current,
              rigRef.current,
              dynamicsRef.current
            );
            warpedT = pose.warpedTimeSec ?? opts.timeSec;
            focalMm = pose.focalLengthMm;
            fStop = pose.apertureFStop;
            focusDistM = pose.focusDistanceM;
            shotCam.position.copy(pose.position);
            shotCam.quaternion.copy(pose.quaternion);
            shotCam.fov = focalLengthToVerticalFov(pose.focalLengthMm, exportAspect);
          } else if (controllerRef.current) {
            shotCam.position.copy(controllerRef.current.currentPos);
            shotCam.fov = focalLengthToVerticalFov(
              controllerRef.current.currentFocalMm,
              exportAspect
            );
          }
          syncActorsAtTime(warpedT);
          shotCam.aspect = exportAspect;
          shotCam.updateProjectionMatrix();

          updateBillboardCutouts(shotCam.position);
          renderPassFrame(
            opts.pass,
            shotCam,
            false,
            warpedT,
            {
              focalLengthMm: focalMm,
              apertureFStop: fStop,
              focusDistanceM: focusDistM,
              width: dims.width,
              height: dims.height,
            },
            opts.actorProxy ?? 'full'
          );

          const jpegBase64 = renderer.domElement
            .toDataURL('image/jpeg', 0.9)
            .replace(/^data:image\/jpeg;base64,/, '');

          const blob = await new Promise<Blob>((resolve, reject) => {
            renderer.domElement.toBlob(
              (b) => (b ? resolve(b) : reject(new Error('Snapshot JPEG failed'))),
              'image/jpeg',
              0.92
            );
          });

          const q = new URLSearchParams({
            pass: opts.pass,
            name: opts.shotName,
          });
          if (opts.outputDir) q.set('outputDir', opts.outputDir);

          const resp = await fetch(`/api/export-snapshot?${q.toString()}`, {
            method: 'POST',
            headers: { 'Content-Type': 'image/jpeg' },
            body: blob,
          });
          if (!resp.ok) {
            throw new Error(await resp.text());
          }
          const json = await resp.json();
          return {
            imagePath: String(json.imagePath),
            bytes: Number(json.bytes ?? blob.size),
            width: dims.width,
            height: dims.height,
            jpegBase64,
          };
        } finally {
          setDepthPassSilhouetteSwap(false);
          scene.overrideMaterial = prevOverride;
          scene.background = prevBg;
          scene.fog = prevFog;
          renderer.toneMapping = THREE.ACESFilmicToneMapping;
          renderer.setPixelRatio(prevPixelRatio);
          renderer.setSize(
            frameSizeRef.current.width,
            frameSizeRef.current.height,
            true
          );
          setStageHelperGizmosVisible(true);
          syncActorsAtTime(timelineActiveRef.current ? liveTimeRef.current : 0);
          if (lightGroupRef.current) {
            const bounds = computeStageSpatialBounds(
              propsRef.current,
              actorsRef.current
            );
            applyStageLighting(
              scene,
              lightGroupRef.current,
              lightingRef.current,
              atmosphereRef.current,
              bounds.center,
              bounds.spanM
            );
          }
          isExportingRef.current = false;
          wakeLoopFnRef.current?.(2);
        }
      },

      captureContactSheet: async (opts) => {
        const pass = opts.pass || 'clay';
        const cells: Array<{
          label: string;
          subLabel?: string;
          jpegBase64: string;
        }> = [];

        if (Array.isArray(opts.customCells) && opts.customCells.length > 0) {
          cells.push(...opts.customCells);
        } else {
          await new Promise((r) => setTimeout(r, 50));
          const count = THREE.MathUtils.clamp(opts.frameCount ?? 6, 2, 16);
          const dur = computeEffectiveShotDurationSec();
          for (let i = 0; i < count; i++) {
            const tSec = count === 1 ? 0 : (i / (count - 1)) * dur;
            const c = (ref as React.MutableRefObject<ZionViewportHandle | null>)
              ?.current
              ? (
                  ref as React.MutableRefObject<ZionViewportHandle | null>
                ).current!.captureInlineFrameBase64(tSec, pass)
              : null;
            if (c) {
              cells.push({
                label: `#${String(i + 1).padStart(2, '0')} · ${c.label}`,
                subLabel: c.subLabel,
                jpegBase64: c.jpegBase64,
              });
            }
          }
        }

        if (cells.length === 0) {
          throw new Error('No frames captured for contact sheet');
        }

        // Load all base64 cells into Image elements and draw high-craft cinema contact sheet
        const imgs = await Promise.all(
          cells.map(
            (c) =>
              new Promise<HTMLImageElement>((resolve, reject) => {
                const im = new Image();
                im.onload = () => resolve(im);
                im.onerror = () => reject(new Error('Failed to decode cell JPEG'));
                im.src = `data:image/jpeg;base64,${c.jpegBase64}`;
              })
          )
        );

        const cols =
          opts.columns ||
          (aspectRatioRef.current === '9:16'
            ? Math.min(cells.length, cells.length <= 4 ? cells.length : 4)
            : Math.min(cells.length, 3));
        const rows = Math.ceil(cells.length / cols);
        const srcW = imgs[0].naturalWidth || 360;
        const srcH = imgs[0].naturalHeight || 640;
        const targetSheetW = 1440;
        const pad = 16;
        const headerH = 54;
        const cellW = Math.floor((targetSheetW - pad * (cols + 1)) / cols);
        const cellH = Math.round(cellW * (srcH / srcW));
        const sheetH = headerH + pad + rows * (cellH + pad);

        const sheetCanvas = document.createElement('canvas');
        sheetCanvas.width = targetSheetW;
        sheetCanvas.height = sheetH;
        const ctx = sheetCanvas.getContext('2d')!;

        ctx.fillStyle = '#0b0d12';
        ctx.fillRect(0, 0, targetSheetW, sheetH);

        // Header bar
        ctx.fillStyle = '#141821';
        ctx.fillRect(0, 0, targetSheetW, headerH);
        ctx.fillStyle = '#f8fafc';
        ctx.font = '700 18px -apple-system, BlinkMacSystemFont, sans-serif';
        ctx.fillText(
          `ZION CONTACT SHEET — ${opts.shotName}`,
          pad,
          33
        );
        ctx.fillStyle = '#94a3b8';
        ctx.font = '600 13px ui-monospace, SFMono-Regular, monospace';
        const rightMeta = `${aspectRatioRef.current} · ${pass.toUpperCase()} PASS · ${cells.length} FRAMES`;
        const metaW = ctx.measureText(rightMeta).width;
        ctx.fillText(rightMeta, targetSheetW - pad - metaW, 33);

        for (let idx = 0; idx < imgs.length; idx++) {
          const col = idx % cols;
          const row = Math.floor(idx / cols);
          const x = pad + col * (cellW + pad);
          const y = headerH + pad + row * (cellH + pad);

          ctx.drawImage(imgs[idx], x, y, cellW, cellH);

          // Border
          ctx.strokeStyle = 'rgba(255,255,255,0.18)';
          ctx.lineWidth = 1.5;
          ctx.strokeRect(x, y, cellW, cellH);

          // Bottom gradient label strip
          const stripH = 28;
          ctx.fillStyle = 'rgba(7, 9, 13, 0.78)';
          ctx.fillRect(x, y + cellH - stripH, cellW, stripH);

          ctx.fillStyle = '#f8fafc';
          ctx.font = '700 12px ui-monospace, SFMono-Regular, monospace';
          ctx.fillText(cells[idx].label, x + 8, y + cellH - 9);

          if (cells[idx].subLabel) {
            ctx.fillStyle = '#fbbf24';
            const sub = cells[idx].subLabel!;
            const sw = ctx.measureText(sub).width;
            ctx.fillText(sub, x + cellW - 8 - sw, y + cellH - 9);
          }
        }

        const jpegBase64 = sheetCanvas
          .toDataURL('image/jpeg', 0.88)
          .replace(/^data:image\/jpeg;base64,/, '');

        const blob = await new Promise<Blob>((resolve, reject) => {
          sheetCanvas.toBlob(
            (b) => (b ? resolve(b) : reject(new Error('Contact sheet encode failed'))),
            'image/jpeg',
            0.88
          );
        });

        const q = new URLSearchParams({
          pass: 'contact',
          name: `${opts.shotName}_CONTACT_SHEET`,
        });
        if (opts.outputDir) q.set('outputDir', opts.outputDir);

        const resp = await fetch(`/api/export-snapshot?${q.toString()}`, {
          method: 'POST',
          headers: { 'Content-Type': 'image/jpeg' },
          body: blob,
        });
        if (!resp.ok) throw new Error(await resp.text());
        const json = await resp.json();

        return {
          imagePath: String(json.imagePath),
          bytes: Number(json.bytes ?? blob.size),
          width: targetSheetW,
          height: sheetH,
          frameCount: cells.length,
          jpegBase64,
        };
      },

      snapCameraToKeyframe: (kf) => {
        const ctrl = controllerRef.current;
        if (!ctrl) return;
        const resolvedEuler = resolveKeyframeEuler(
          kf,
          new THREE.Vector3(...kf.position),
          actorsRef.current
        );
        ctrl.snapTo({
          position: [...kf.position],
          yaw: resolvedEuler.yaw,
          pitch: resolvedEuler.pitch,
          roll: resolvedEuler.roll,
          focalLengthMm: kf.focalLengthMm,
          targetActorId: kf.targetActorId,
        });
        ctrl.framingOffsetYaw = kf.framingOffsetYaw || 0;
        ctrl.framingOffsetPitch = kf.framingOffsetPitch || 0;
        wakeLoopFnRef.current?.(2);
      },

      exportMp4: async (opts) => {
        const renderer = rendererRef.current;
        const scene = sceneRef.current;
        const shotCam = shotCameraRef.current;
        const pathGroup = pathGroupRef.current;
        const camAvatar = camAvatarRef.current;
        const depthMat = depthMatRef.current;

        if (!renderer || !scene || !shotCam || !depthMat) {
          throw new Error('WebGL renderer not ready');
        }

        await new Promise((r) => setTimeout(r, 90));

        const kfs = keyframesRef.current;
        const durationSec = computeEffectiveShotDurationSec();
        const totalFrames = Math.max(1, Math.round(durationSec * opts.fps));
        const dims = getExportPixelDimensions(aspectRatioRef.current, opts.resolution);
        const exportAspect = dims.width / dims.height;

        isExportingRef.current = true;
        const prevBg = scene.background;
        const prevFog = scene.fog;
        const prevOverride = scene.overrideMaterial;
        const prevPixelRatio = renderer.getPixelRatio();

        try {
          // Configure pure export render state (zero gizmos, exact pixel dimensions)
          if (pathGroup) pathGroup.visible = false;
          if (camAvatar) camAvatar.visible = false;
          setStageHelperGizmosVisible(false);

          renderer.setPixelRatio(1);
          renderer.setSize(dims.width, dims.height, false);

          const jpegBuffers: Uint8Array[] = [];
          const canvas = renderer.domElement;

          for (let f = 0; f < totalFrames; f++) {
            const tSec = f / opts.fps;
            let warpedT = tSec;
            let focalMm = controllerRef.current?.currentFocalMm ?? 35;
            let fStop: number | undefined;
            let focusDistM: number | undefined;
            if (kfs.length > 0) {
              const pose = evaluateChoreographyAtTime(
                tSec,
                kfs,
                actorsRef.current,
                rigRef.current,
                dynamicsRef.current
              );
              warpedT = pose.warpedTimeSec ?? tSec;
              focalMm = pose.focalLengthMm;
              fStop = pose.apertureFStop;
              focusDistM = pose.focusDistanceM;
              shotCam.position.copy(pose.position);
              shotCam.quaternion.copy(pose.quaternion);
              shotCam.fov = focalLengthToVerticalFov(pose.focalLengthMm, exportAspect);
            } else if (controllerRef.current) {
              shotCam.position.copy(controllerRef.current.currentPos);
              shotCam.fov = focalLengthToVerticalFov(
                controllerRef.current.currentFocalMm,
                exportAspect
              );
            }
            syncActorsAtTime(warpedT);
            shotCam.aspect = exportAspect;
            shotCam.updateProjectionMatrix();

            updateBillboardCutouts(shotCam.position);
            renderPassFrame(
              opts.pass,
              shotCam,
              false,
              warpedT,
              {
                focalLengthMm: focalMm,
                apertureFStop: fStop,
                focusDistanceM: focusDistM,
                width: dims.width,
                height: dims.height,
              },
              opts.actorProxy ?? 'full'
            );

            const blob = await new Promise<Blob>((resolve, reject) => {
              canvas.toBlob(
                (b) => (b ? resolve(b) : reject(new Error('Canvas JPEG encode failed'))),
                'image/jpeg',
                0.94
              );
            });
            const arr = new Uint8Array(await blob.arrayBuffer());
            jpegBuffers.push(arr);

            opts.onProgress?.(
              Math.round(((f + 1) / totalFrames) * 88),
              f + 1,
              totalFrames
            );

            // Yield every 10 frames so UI progress bar paints smoothly
            if (f % 10 === 0) {
              await new Promise((r) => setTimeout(r, 0));
            }
          }

          // Concatenate MJPEG stream and send to local FFmpeg endpoint
          let totalBytes = 0;
          for (const b of jpegBuffers) totalBytes += b.byteLength;
          const payload = new Uint8Array(totalBytes);
          let offset = 0;
          for (const b of jpegBuffers) {
            payload.set(b, offset);
            offset += b.byteLength;
          }

          opts.onProgress?.(94, totalFrames, totalFrames);

          const promptB64 = btoa(unescape(encodeURIComponent(opts.promptText)));
          const query = new URLSearchParams({
            fps: String(opts.fps),
            pass: opts.pass,
            name: opts.shotName,
          });
          if (opts.outputDir) {
            query.set('outputDir', opts.outputDir);
          }

          const resp = await fetch(`/api/export-mp4?${query.toString()}`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/octet-stream',
              'X-Zion-Prompt': promptB64,
            },
            body: payload,
          });

          if (!resp.ok) {
            const msg = await resp.text();
            throw new Error(msg || `Export failed (${resp.status})`);
          }

          const decodeHdr = (val: string | null) => {
            if (!val) return null;
            try {
              return decodeURIComponent(val);
            } catch {
              return val;
            }
          };
          const savedRelativePath = decodeHdr(resp.headers.get('X-Zion-Saved-Path'));
          const absMp4Path = decodeHdr(resp.headers.get('X-Zion-Abs-Mp4-Path'));
          const absPromptPath = decodeHdr(resp.headers.get('X-Zion-Abs-Prompt-Path'));
          const mp4Blob = await resp.blob();
          const filename = `${opts.shotName}_${opts.pass}_${opts.fps}fps.mp4`;

          if (!opts.suppressDownload) {
            const dlUrl = URL.createObjectURL(mp4Blob);
            const a = document.createElement('a');
            a.href = dlUrl;
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(dlUrl), 4000);
          }

          opts.onProgress?.(100, totalFrames, totalFrames);

          return {
            savedRelativePath,
            absMp4Path,
            absPromptPath,
            filename,
            totalFrames,
            durationSec,
            width: dims.width,
            height: dims.height,
          };
        } finally {
          // Restore live viewport state
          setDepthPassSilhouetteSwap(false);
          scene.overrideMaterial = prevOverride;
          scene.background = prevBg;
          scene.fog = prevFog;
          renderer.toneMapping = THREE.ACESFilmicToneMapping;
          renderer.setPixelRatio(prevPixelRatio);
          renderer.setSize(frameSizeRef.current.width, frameSizeRef.current.height, true);
          setStageHelperGizmosVisible(true);
          syncActorsAtTime(timelineActiveRef.current ? liveTimeRef.current : 0, true);
          if (lightGroupRef.current) {
            const bounds = computeStageSpatialBounds(
              propsRef.current,
              actorsRef.current
            );
            applyStageLighting(
              scene,
              lightGroupRef.current,
              lightingRef.current,
              atmosphereRef.current,
              bounds.center,
              bounds.spanM
            );
          }
          isExportingRef.current = false;
          wakeLoopFnRef.current?.(2);
        }
      },

      verifyShot: (opts) => {
        const contentGroup = contentGroupRef.current;
        if (!contentGroup) {
          throw new Error('3D content group not mounted');
        }
        const report = verifyShotTelemetry({
          aspectRatio: aspectRatioRef.current,
          keyframes: keyframesRef.current,
          actors: applyCrowdVarianceToActors(
            actorsRef.current,
            crowdVarianceRef.current
          ),
          props: propsRef.current,
          rig: rigRef.current,
          dynamics: dynamicsRef.current,
          contentGroup,
          syncActorsAtTime,
          sampleCount: opts?.sampleCount,
          previousShotAxisSign: opts?.previousShotAxisSign ?? null,
          guidance: opts?.guidance,
        });
        syncActorsAtTime(timelineActiveRef.current ? liveTimeRef.current : 0);
        return report;
      },

      exportControlPack: async (opts) => {
        const renderer = rendererRef.current;
        const scene = sceneRef.current;
        const shotCam = shotCameraRef.current;
        const contentGroup = contentGroupRef.current;
        const pathGroup = pathGroupRef.current;
        const camAvatar = camAvatarRef.current;

        if (!renderer || !scene || !shotCam || !contentGroup) {
          throw new Error('WebGL renderer not ready');
        }

        const uniquePasses: RenderPassMode[] =
          opts.passes.length > 0 ? [...new Set(opts.passes)] : ['clay', 'depth'];

        const videos: Record<string, string | null> = {};
        let promptPath: string | null = null;
        let totalFrames = 1;
        let durationSec = 3.0;
        const dims = getExportPixelDimensions(aspectRatioRef.current, opts.resolution);
        const exportAspect = dims.width / dims.height;

        // 1. Export each requested MP4 pass synchronously with identical timing
        const selfHandle = {
          exportMp4: async (pass: RenderPassMode) => {
            const kfs = keyframesRef.current;
            durationSec = computeEffectiveShotDurationSec();
            totalFrames = Math.max(1, Math.round(durationSec * opts.fps));

            isExportingRef.current = true;
            const prevPixelRatio = renderer.getPixelRatio();
            try {
              if (pathGroup) pathGroup.visible = false;
              if (camAvatar) camAvatar.visible = false;
              setStageHelperGizmosVisible(false);
              renderer.setPixelRatio(1);
              renderer.setSize(dims.width, dims.height, false);

              const jpegBuffers: Uint8Array[] = [];
              const canvas = renderer.domElement;

              for (let f = 0; f < totalFrames; f++) {
                const tSec = f / opts.fps;
                let warpedT = tSec;
                let focalMm = controllerRef.current?.currentFocalMm ?? 35;
                let fStop: number | undefined;
                let focusDistM: number | undefined;
                if (kfs.length > 0) {
                  const pose = evaluateChoreographyAtTime(
                    tSec,
                    kfs,
                    actorsRef.current,
                    rigRef.current,
                    dynamicsRef.current
                  );
                  warpedT = pose.warpedTimeSec ?? tSec;
                  focalMm = pose.focalLengthMm;
                  fStop = pose.apertureFStop;
                  focusDistM = pose.focusDistanceM;
                  shotCam.position.copy(pose.position);
                  shotCam.quaternion.copy(pose.quaternion);
                  shotCam.fov = focalLengthToVerticalFov(
                    pose.focalLengthMm,
                    exportAspect
                  );
                } else if (controllerRef.current) {
                  shotCam.position.copy(controllerRef.current.currentPos);
                  shotCam.fov = focalLengthToVerticalFov(
                    controllerRef.current.currentFocalMm,
                    exportAspect
                  );
                }
                syncActorsAtTime(warpedT);
                shotCam.aspect = exportAspect;
                shotCam.updateProjectionMatrix();
                updateBillboardCutouts(shotCam.position);
                const passProxy: ActorProxyMode =
                  opts.passActorProxy?.[pass] ?? opts.actorProxy ?? 'full';
                renderPassFrame(
                  pass,
                  shotCam,
                  false,
                  warpedT,
                  {
                    focalLengthMm: focalMm,
                    apertureFStop: fStop,
                    focusDistanceM: focusDistM,
                    width: dims.width,
                    height: dims.height,
                  },
                  passProxy
                );

                const blob = await new Promise<Blob>((resolve, reject) => {
                  canvas.toBlob(
                    (b) => (b ? resolve(b) : reject(new Error('JPEG encode failed'))),
                    'image/jpeg',
                    0.94
                  );
                });
                jpegBuffers.push(new Uint8Array(await blob.arrayBuffer()));
                if (f % 12 === 0) await new Promise((r) => setTimeout(r, 0));
              }

              let totalBytes = 0;
              for (const b of jpegBuffers) totalBytes += b.byteLength;
              const payload = new Uint8Array(totalBytes);
              let off = 0;
              for (const b of jpegBuffers) {
                payload.set(b, off);
                off += b.byteLength;
              }

              const promptB64 = btoa(unescape(encodeURIComponent(opts.promptText)));
              const query = new URLSearchParams({
                fps: String(opts.fps),
                pass,
                name: opts.shotName,
              });
              if (opts.outputDir) query.set('outputDir', opts.outputDir);

              const resp = await fetch(`/api/export-mp4?${query.toString()}`, {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/octet-stream',
                  'X-Zion-Prompt': promptB64,
                },
                body: payload,
              });
              if (!resp.ok) throw new Error(await resp.text());
              const dec = (v: string | null) => {
                if (!v) return null;
                try {
                  return decodeURIComponent(v);
                } catch {
                  return v;
                }
              };
              const mp4Abs = dec(resp.headers.get('X-Zion-Abs-Mp4-Path'));
              const txtAbs = dec(resp.headers.get('X-Zion-Abs-Prompt-Path'));
              await resp.arrayBuffer(); // drain response body
              return { mp4Abs, txtAbs };
            } finally {
              renderer.setPixelRatio(prevPixelRatio);
              renderer.setSize(
                frameSizeRef.current.width,
                frameSizeRef.current.height,
                true
              );
              setStageHelperGizmosVisible(true);
              syncActorsAtTime(timelineActiveRef.current ? liveTimeRef.current : 0);
              isExportingRef.current = false;
            }
          },
        };

        for (const p of uniquePasses) {
          const r = await selfHandle.exportMp4(p);
          videos[p] = r.mp4Abs;
          if (r.txtAbs) promptPath = r.txtAbs;
        }

        // 2. Capture First/Last Guide PNGs + Per-Frame Camera Extrinsics & 2D Point Tracks JSON
        let firstPngB64: string | null = null;
        let lastPngB64: string | null = null;
        const extrinsicsFrames: CameraFrameExtrinsicsRecord[] = [];

        if (opts.exportFirstLastFrames !== false || opts.exportCameraJson !== false) {
          isExportingRef.current = true;
          const prevPixelRatio = renderer.getPixelRatio();
          try {
            if (pathGroup) pathGroup.visible = false;
            if (camAvatar) camAvatar.visible = false;
            setStageHelperGizmosVisible(false);
            renderer.setPixelRatio(1);
            renderer.setSize(dims.width, dims.height, false);

            const kfs = keyframesRef.current;
            const capturePngDataUrlAt = (tSec: number) => {
              let warpedT = tSec;
              let focalMm = controllerRef.current?.currentFocalMm ?? 35;
              let fStop: number | undefined;
              let focusDistM: number | undefined;
              if (kfs.length > 0) {
                const pose = evaluateChoreographyAtTime(
                  tSec,
                  kfs,
                  actorsRef.current,
                  rigRef.current,
                  dynamicsRef.current
                );
                warpedT = pose.warpedTimeSec ?? tSec;
                focalMm = pose.focalLengthMm;
                fStop = pose.apertureFStop;
                focusDistM = pose.focusDistanceM;
                shotCam.position.copy(pose.position);
                shotCam.quaternion.copy(pose.quaternion);
                shotCam.fov = focalLengthToVerticalFov(
                  pose.focalLengthMm,
                  exportAspect
                );
              }
              syncActorsAtTime(warpedT);
              shotCam.aspect = exportAspect;
              shotCam.updateProjectionMatrix();
              updateBillboardCutouts(shotCam.position);
              renderPassFrame('clay', shotCam, false, warpedT, {
                focalLengthMm: focalMm,
                apertureFStop: fStop,
                focusDistanceM: focusDistM,
                width: dims.width,
                height: dims.height,
              });
              return renderer.domElement
                .toDataURL('image/png')
                .replace(/^data:image\/png;base64,/, '');
            };

            if (opts.exportFirstLastFrames !== false) {
              firstPngB64 = capturePngDataUrlAt(0);
              lastPngB64 = capturePngDataUrlAt(
                Math.max(0, (totalFrames - 1) / opts.fps)
              );
            }

            if (opts.exportCameraJson !== false) {
              for (let f = 0; f < totalFrames; f++) {
                const tSec = f / opts.fps;
                let warpedT = tSec;
                let focalMm = controllerRef.current?.currentFocalMm ?? 35;
                if (kfs.length > 0) {
                  const pose = evaluateChoreographyAtTime(
                    tSec,
                    kfs,
                    actorsRef.current,
                    rigRef.current,
                    dynamicsRef.current
                  );
                  warpedT = pose.warpedTimeSec ?? tSec;
                  focalMm = pose.focalLengthMm;
                  shotCam.position.copy(pose.position);
                  shotCam.quaternion.copy(pose.quaternion);
                  shotCam.fov = focalLengthToVerticalFov(focalMm, exportAspect);
                }
                syncActorsAtTime(warpedT);
                shotCam.aspect = exportAspect;
                shotCam.updateProjectionMatrix();
                contentGroup.updateMatrixWorld(true);

                extrinsicsFrames.push(
                  captureCameraFrameExtrinsics({
                    frameIndex: f,
                    timeSec: tSec,
                    warpedTimeSec: warpedT,
                    camera: shotCam,
                    focalLengthMm: focalMm,
                    width: dims.width,
                    height: dims.height,
                    contentGroup,
                    actors: actorsRef.current,
                  })
                );
              }
            }
          } finally {
            renderer.setPixelRatio(prevPixelRatio);
            renderer.setSize(
              frameSizeRef.current.width,
              frameSizeRef.current.height,
              true
            );
            setStageHelperGizmosVisible(true);
            syncActorsAtTime(timelineActiveRef.current ? liveTimeRef.current : 0, true);
            isExportingRef.current = false;
            wakeLoopFnRef.current?.(2);
          }
        }

        let firstFramePngPath: string | null = null;
        let lastFramePngPath: string | null = null;
        let cameraJsonPath: string | null = null;

        if (firstPngB64 || lastPngB64 || extrinsicsFrames.length > 0) {
          const sidecarResp = await fetch('/api/export-control-files', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              shotName: opts.shotName,
              outputDir: opts.outputDir,
              firstFramePngB64: firstPngB64,
              lastFramePngB64: lastPngB64,
              cameraData:
                extrinsicsFrames.length > 0
                  ? {
                      schema: 'zion.camera_control.v3',
                      compatibleWith: [
                        'HappyWan-CameraCtrl',
                        'HappyWan-VACE',
                        'Wan-Move-PointTracks',
                        'Seedance-OmniReference',
                      ],
                      shotName: opts.shotName,
                      aspectRatio: aspectRatioRef.current,
                      width: dims.width,
                      height: dims.height,
                      fps: opts.fps,
                      totalFrames,
                      durationSec: Math.round(durationSec * 1000) / 1000,
                      dynamics: dynamicsRef.current,
                      frames: extrinsicsFrames,
                    }
                  : null,
            }),
          });
          if (sidecarResp.ok) {
            const sj = await sidecarResp.json();
            firstFramePngPath = sj.firstFramePngPath ?? null;
            lastFramePngPath = sj.lastFramePngPath ?? null;
            cameraJsonPath = sj.cameraJsonPath ?? null;
          }
        }

        return {
          shotName: opts.shotName,
          totalFrames,
          durationSec,
          fps: opts.fps,
          width: dims.width,
          height: dims.height,
          videos,
          firstFramePngPath,
          lastFramePngPath,
          cameraJsonPath,
          promptPath,
        };
      },
    }));

    // Fit cinema frame to aspect ratio
    useEffect(() => {
      const bay = bayRef.current;
      if (!bay) return;

      const computeFit = () => {
        const pad = 20;
        const availW = Math.max(220, bay.clientWidth - pad);
        const availH = Math.max(200, bay.clientHeight - pad);
        const targetAspect = ASPECT_VALUES[aspectRatio];

        let w = availW;
        let h = w / targetAspect;
        if (h > availH) {
          h = availH;
          w = h * targetAspect;
        }
        setFrameSize({ width: Math.floor(w), height: Math.floor(h) });
      };

      computeFit();
      const ro = new ResizeObserver(computeFit);
      ro.observe(bay);
      return () => ro.disconnect();
    }, [aspectRatio]);

    // Initialize WebGL scene & dual-camera (Shot Cam + Director Overlook Cam) loop
    useEffect(() => {
      const host = canvasHostRef.current;
      if (!host) return;

      THREE.ColorManagement.enabled = true;
      const scene = new THREE.Scene();
      const shotCamera = new THREE.PerspectiveCamera(45, 16 / 9, 0.08, 850);
      const directorCamera = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 950);

      const isHeadless =
        typeof window !== 'undefined' &&
        window.location.search.includes('headless=1');

      const renderer = new THREE.WebGLRenderer({
        antialias: true,
        powerPreference: isHeadless ? 'default' : 'high-performance',
        preserveDrawingBuffer: true,
      });
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.05;
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = THREE.PCFShadowMap;
      // On-demand shadow updates: avoids re-rendering 4096x4096 shadow maps when scene geometry is stationary!
      renderer.shadowMap.autoUpdate = false;
      renderer.shadowMap.needsUpdate = true;
      renderer.setPixelRatio(
        isHeadless ? 1 : Math.min(window.devicePixelRatio || 1, 2)
      );
      renderer.setSize(host.clientWidth || 800, host.clientHeight || 450);

      host.innerHTML = '';
      host.appendChild(renderer.domElement);

      const lightGroup = new THREE.Group();
      const customLightsGroup = new THREE.Group();
      const floorGroup = new THREE.Group();
      const contentGroup = new THREE.Group();
      const pathGroup = new THREE.Group();
      const camAvatar = buildLiveShotCameraAvatar();
      scene.add(
        lightGroup,
        customLightsGroup,
        floorGroup,
        contentGroup,
        pathGroup,
        camAvatar
      );

      sceneRef.current = scene;
      shotCameraRef.current = shotCamera;
      directorCameraRef.current = directorCamera;
      rendererRef.current = renderer;
      lightGroupRef.current = lightGroup;
      customLightsGroupRef.current = customLightsGroup;
      floorGroupRef.current = floorGroup;
      contentGroupRef.current = contentGroup;
      pathGroupRef.current = pathGroup;
      camAvatarRef.current = camAvatar;
      depthMatRef.current = createNormalizedDepthMaterial(0.35, 65.0);
      normalMatRef.current = createViewNormalMaterial();
      lineArtMatRef.current = createLineArtPassMaterial();
      blackOccluderMatRef.current = createBlackOccluderMaterial();
      dofRendererRef.current = new OpticalDofBokehRenderer();

      const shotCtrl = new CinemaCameraController(initialCamera);
      controllerRef.current = shotCtrl;

      const directorCtrl = new CinemaCameraController({
        position: [7.5, 6.2, 9.2],
        yaw: 38,
        pitch: -26,
        roll: 0,
        focalLengthMm: 24,
        targetActorId: null,
      });
      directorCtrlRef.current = directorCtrl;

      let rafId = 0;
      let loopRunning = false;
      let dirtyFrames = 2;
      let isDragging = false;
      let lastTime = performance.now();
      let lastHudPush = 0;

      const wakeRenderLoop = (minFrames = 2) => {
        if (isHeadless) return;
        dirtyFrames = Math.max(dirtyFrames, minFrames);
        if (loopRunning || document.hidden || isSuspendedRef.current) return;
        loopRunning = true;
        lastTime = performance.now();
        rafId = requestAnimationFrame(animate);
      };
      wakeLoopFnRef.current = wakeRenderLoop;
      shotCtrl.onWake = () => wakeRenderLoop(2);
      directorCtrl.onWake = () => wakeRenderLoop(2);

      const unsubAsyncAssets = onAsyncStageAssetLoaded(() => {
        lastSyncedStageTimeRef.current = null;
        renderer.shadowMap.needsUpdate = true;
        wakeRenderLoop(2);
      });

      const handleVisibilityChange = () => {
        if (document.hidden) {
          shotCtrl.clearKeys();
          directorCtrl.clearKeys();
          if (loopRunning) {
            cancelAnimationFrame(rafId);
            loopRunning = false;
            rafId = 0;
          }
        } else {
          wakeRenderLoop(2);
        }
      };

      const animate = (now: number) => {
        if (document.hidden || isSuspendedRef.current || isExportingRef.current) {
          loopRunning = false;
          rafId = 0;
          return;
        }

        const dt = Math.min((now - lastTime) / 1000, 0.05);
        lastTime = now;

        const isLocked = document.pointerLockElement === renderer.domElement;
        const aspect = aspectValRef.current;
        const kfs = keyframesRef.current;
        const inDirector = viewModeRef.current === 'director';
        const isNonClayPass = renderPassRef.current !== 'clay';

        let telemetry: CameraTelemetry;
        const actorMotionDur = Math.max(
          computeMaxActorsMotionDurationSec(actorsRef.current),
          computeMaxPropsAndLightsDurationSec(propsRef.current, lightsRef.current)
        );

        if (timelineActiveRef.current && (kfs.length > 0 || actorMotionDur > 0)) {
          // Advance high-resolution WebGL playback clock synchronously on the GPU frame tick
          if (isPlayingRef.current) {
            const { totalDurationSec: camDur } = computeTimelineSpans(kfs);
            const totalDurationSec =
              kfs.length >= 2
                ? Math.max(camDur, actorMotionDur)
                : actorMotionDur || camDur;
            if (totalDurationSec > 0.01) {
              const nextT = liveTimeRef.current + dt;
              if (nextT >= totalDurationSec) {
                if (loopPlaybackRef.current) {
                  liveTimeRef.current = nextT % totalDurationSec;
                } else {
                  liveTimeRef.current = totalDurationSec;
                  isPlayingRef.current = false;
                  onTimeSyncRef.current(totalDurationSec);
                  onPlayCompleteRef.current();
                }
              } else {
                liveTimeRef.current = nextT;
              }
            }
          }

          if (kfs.length > 0) {
            const pose = evaluateChoreographyAtTime(
              liveTimeRef.current,
              kfs,
              actorsRef.current,
              rigRef.current,
              dynamicsRef.current
            );
            const warpedT = pose.warpedTimeSec ?? liveTimeRef.current;
            syncActorsAtTime(warpedT);
            const dynamicActors = evaluateActorsAtTime(
              actorsRef.current,
              warpedT
            );
            shotCamera.position.copy(pose.position);
            shotCamera.quaternion.copy(pose.quaternion);
            const fovDeg = focalLengthToVerticalFov(pose.focalLengthMm, aspect);
            shotCamera.fov = fovDeg;
            shotCamera.aspect = aspect;
            shotCamera.updateProjectionMatrix();

            shotCtrl.currentPos.copy(pose.position);
            shotCtrl.desired.position = [pose.position.x, pose.position.y, pose.position.z];
            shotCtrl.currentYaw = pose.yaw;
            shotCtrl.desired.yaw = pose.yaw;
            shotCtrl.currentPitch = pose.pitch;
            shotCtrl.desired.pitch = pose.pitch;
            shotCtrl.currentRoll = pose.roll;
            shotCtrl.desired.roll = pose.roll;
            shotCtrl.currentFocalMm = pose.focalLengthMm;
            shotCtrl.desired.focalLengthMm = pose.focalLengthMm;
            // Sync active keyframe aim lock so breaking into manual camera move holds this exact framing!
            const activeKf =
              kfs.find((x) => x.id === pose.activeKeyframeId) ?? kfs[0] ?? null;
            shotCtrl.desired.targetActorId = activeKf?.targetActorId ?? null;
            shotCtrl.framingOffsetYaw = activeKf?.framingOffsetYaw ?? 0;
            shotCtrl.framingOffsetPitch = activeKf?.framingOffsetPitch ?? 0;

            const refActor = dynamicActors[0] ?? null;
            const dist = refActor
              ? Math.round(
                  pose.position.distanceTo(getActorFocusPoint(refActor)) * 100
                ) / 100
              : null;

            telemetry = {
              position: [
                Math.round(pose.position.x * 100) / 100,
                Math.round(pose.position.y * 100) / 100,
                Math.round(pose.position.z * 100) / 100,
              ],
              yaw: Math.round(pose.yaw * 10) / 10,
              pitch: Math.round(pose.pitch * 10) / 10,
              roll: Math.round(pose.roll * 10) / 10,
              focalLengthMm: Math.round(pose.focalLengthMm),
              fovDeg: Math.round(fovDeg * 10) / 10,
              shotSize: pose.phaseLabel,
              angleLabel:
                Math.abs(pose.roll) >= 4.5
                  ? `Dutch (${Math.round(pose.roll)}°)`
                  : pose.pitch >= 11
                  ? 'Low Angle'
                  : pose.pitch <= -13
                  ? 'High Angle'
                  : 'Eye Level',
              distanceToSubject: dist,
              speedGear: 'NORMAL',
              pointerLocked: isLocked,
            };
          } else {
            syncActorsAtTime(liveTimeRef.current);
            const dynamicActors = evaluateActorsAtTime(
              actorsRef.current,
              liveTimeRef.current
            );
            telemetry = shotCtrl.update(
              dt,
              shotCamera,
              aspect,
              rigRef.current,
              dynamicActors,
              isLocked
            );
          }
        } else {
          // Live AAA keyboard/mouse flight (actors rest at Start Mark A; cached in 0ms when stationary)
          syncActorsAtTime(0);
          telemetry = shotCtrl.update(
            dt,
            shotCamera,
            aspect,
            rigRef.current,
            actorsRef.current,
            isLocked
          );
        }

        if (inDirector) {
          directorCtrl.update(
            dt,
            directorCamera,
            aspect,
            {
              mode: 'fluid',
              moveSpeed: 5.0,
              lookSensitivity: 1.0,
              damping: 0.8,
              handheldIntensity: 0,
            },
            [],
            isLocked
          );
          camAvatar.position.copy(shotCamera.position);
          camAvatar.quaternion.copy(shotCamera.quaternion);
          camAvatar.visible = !isNonClayPass;
          pathGroup.visible = !isNonClayPass;
        } else {
          camAvatar.visible = false;
          const settingWalk =
            Boolean(placementActorIdRef.current) &&
            placementIntentRef.current === 'waypoint';
          pathGroup.visible =
            !isNonClayPass &&
            (settingWalk ||
              (!timelineActiveRef.current && showPathInShotRef.current));
        }

        const activeRenderCam = inDirector ? directorCamera : shotCamera;
        updateBillboardCutouts(activeRenderCam.position);
        const liveClock = timelineActiveRef.current
          ? liveTimeRef.current
          : 0;
        let liveDof:
          | {
              focalLengthMm: number;
              apertureFStop?: number;
              focusDistanceM?: number;
              width: number;
              height: number;
            }
          | undefined;
        if (!inDirector && timelineActiveRef.current && kfs.length > 0) {
          const pNow = evaluateChoreographyAtTime(
            liveTimeRef.current,
            kfs,
            actorsRef.current,
            rigRef.current,
            dynamicsRef.current
          );
          liveDof = {
            focalLengthMm: pNow.focalLengthMm,
            apertureFStop: pNow.apertureFStop,
            focusDistanceM: pNow.focusDistanceM,
            width: frameSizeRef.current.width,
            height: frameSizeRef.current.height,
          };
        }
        renderPassFrame(
          renderPassRef.current,
          activeRenderCam,
          true,
          liveClock,
          liveDof
        );

        if (now - lastHudPush > 45) {
          lastHudPush = now;
          if (!isSameTelemetry(lastPushedTelemetryRef.current, telemetry)) {
            lastPushedTelemetryRef.current = telemetry;
            onTelemetryRef.current(telemetry);
          }
          if (timelineActiveRef.current && isPlayingRef.current) {
            onTimeSyncRef.current(liveTimeRef.current);
          }
        }

        dirtyFrames = Math.max(0, dirtyFrames - 1);
        const activeCtrlSettled = inDirector
          ? directorCtrl.isSettled()
          : shotCtrl.isSettled();
        const shouldContinue =
          isPlayingRef.current ||
          dirtyFrames > 0 ||
          !activeCtrlSettled ||
          isLocked ||
          isDragging;

        if (shouldContinue) {
          rafId = requestAnimationFrame(animate);
        } else {
          loopRunning = false;
          rafId = 0;
        }
      };

      if (!isHeadless && !isSuspendedRef.current) {
        wakeRenderLoop(2);
      }

      const isTypingTarget = (el: EventTarget | null) => {
        if (!(el instanceof HTMLElement)) return false;
        if (el.isContentEditable) return true;
        const tag = el.tagName;
        if (tag === 'TEXTAREA') return true;
        if (tag === 'INPUT') {
          // NEVER block WASD/QE camera flight when focus is on a range slider, checkbox, radio, color swatch, or button!
          const inputType = ((el as HTMLInputElement).type || 'text').toLowerCase();
          return (
            inputType === 'text' ||
            inputType === 'search' ||
            inputType === 'number' ||
            inputType === 'email' ||
            inputType === 'password' ||
            inputType === 'url' ||
            inputType === 'tel'
          );
        }
        return false;
      };

      const breakTimelineNowIfNeeded = () => {
        if (viewModeRef.current === 'shot' && timelineActiveRef.current) {
          timelineActiveRef.current = false;
          isPlayingRef.current = false;
          onBreakManualRef.current();
        }
      };

      const activeController = () =>
        viewModeRef.current === 'director' ? directorCtrl : shotCtrl;

      const flightKeys = new Set([
        'KeyW',
        'KeyA',
        'KeyS',
        'KeyD',
        'KeyQ',
        'KeyE',
        'KeyC',
        'KeyZ',
        'KeyX',
        'ArrowUp',
        'ArrowDown',
        'ArrowLeft',
        'ArrowRight',
      ]);

      const handleKeyDown = (e: KeyboardEvent) => {
        if (isTypingTarget(e.target)) return;
        if (document.querySelector('.hub-backdrop, .explorer-modal-overlay')) {
          return;
        }

        if (e.code === 'Escape' && placementActorIdRef.current) {
          onExitPlacementRef.current();
          return;
        }

        // K drops a Stay+Travel camera mark immediately!
        if (e.code === 'KeyK') {
          e.preventDefault();
          onAddMarkRef.current();
          return;
        }

        // V toggles Shot Cam <-> Director Overlook 3rd-person spline view!
        if (e.code === 'KeyV') {
          e.preventDefault();
          onToggleViewRef.current();
          return;
        }

        // Space plays/pauses choreography when not holding movement keys & marks exist
        if (
          e.code === 'Space' &&
          !e.repeat &&
          (keyframesRef.current.length >= 2 ||
            computeMaxActorsMotionDurationSec(actorsRef.current) > 0) &&
          document.pointerLockElement !== renderer.domElement
        ) {
          e.preventDefault();
          onTogglePlayRef.current();
          return;
        }

        if (e.code in PRIME_HOTKEYS && viewModeRef.current === 'shot') {
          const mm = PRIME_HOTKEYS[e.code];
          onBreakManualRef.current();
          shotCtrl.setFocalLength(mm);
          onFocalSyncRef.current(mm);
          return;
        }

        if (e.code === 'KeyF') {
          if (document.pointerLockElement === renderer.domElement) {
            document.exitPointerLock();
          } else {
            try {
              Promise.resolve(renderer.domElement.requestPointerLock?.()).catch(
                () => {}
              );
            } catch {
              // drag look remains active
            }
          }
          return;
        }

        if (e.code === 'KeyR') {
          activeController().resetHorizon();
          return;
        }

        if (e.code === 'KeyT' && viewModeRef.current === 'shot') {
          onToggleLockRef.current();
          return;
        }

        if (
          e.code === 'Space' ||
          e.code === 'ArrowUp' ||
          e.code === 'ArrowDown' ||
          e.code === 'ArrowLeft' ||
          e.code === 'ArrowRight'
        ) {
          e.preventDefault();
        }

        if (flightKeys.has(e.code)) {
          if (
            document.activeElement instanceof HTMLElement &&
            !isTypingTarget(document.activeElement)
          ) {
            document.activeElement.blur();
          }
          breakTimelineNowIfNeeded();
        }

        activeController().setKey(e.code, true);
      };

      const handleKeyUp = (e: KeyboardEvent) => {
        shotCtrl.setKey(e.code, false);
        directorCtrl.setKey(e.code, false);
      };

      const handleBlur = () => {
        shotCtrl.clearKeys();
        directorCtrl.clearKeys();
      };

      let dragDist = 0;
      let dragButton = 0;
      let lastMouseX = 0;
      let lastMouseY = 0;
      const raycaster = new THREE.Raycaster();
      const ndc = new THREE.Vector2();

      const onMouseDown = (e: MouseEvent) => {
        if (
          document.activeElement instanceof HTMLElement &&
          document.activeElement !== document.body
        ) {
          document.activeElement.blur();
        }
        if (document.pointerLockElement === renderer.domElement) return;
        if (e.button === 0 || e.button === 1 || e.button === 2) {
          isDragging = true;
          dragButton = e.button;
          dragDist = 0;
          lastMouseX = e.clientX;
          lastMouseY = e.clientY;
          wakeRenderLoop(2);
        }
      };

      const onMouseMove = (e: MouseEvent) => {
        const ctrl = activeController();
        if (document.pointerLockElement === renderer.domElement) {
          breakTimelineNowIfNeeded();
          ctrl.addLookDelta(e.movementX, e.movementY, rigRef.current.lookSensitivity);
          return;
        }
        if (!isDragging) return;
        const dx = e.clientX - lastMouseX;
        const dy = e.clientY - lastMouseY;
        lastMouseX = e.clientX;
        lastMouseY = e.clientY;
        dragDist += Math.hypot(dx, dy);
        if (dragDist > 2) {
          breakTimelineNowIfNeeded();
        }

        const mode = dragToolModeRef.current;
        const wantTruckMove =
          dragButton === 1 ||
          dragButton === 2 ||
          e.shiftKey ||
          (dragButton === 0 && mode === 'move');
        const wantOrbit =
          !wantTruckMove &&
          (e.altKey || (dragButton === 0 && mode === 'orbit'));

        if (wantTruckMove) {
          ctrl.addPanTruckDelta(dx, dy, rigRef.current.moveSpeed);
        } else if (wantOrbit) {
          ctrl.addOrbitDelta(
            dx,
            dy,
            actorsRef.current,
            rigRef.current.lookSensitivity
          );
        } else {
          ctrl.addLookDelta(dx, dy, rigRef.current.lookSensitivity);
        }
      };

      const onMouseUp = (e: MouseEvent) => {
        if (!isDragging) return;
        isDragging = false;

        if (
          e.button === 0 &&
          dragDist < 6 &&
          document.pointerLockElement !== renderer.domElement &&
          !(e.target instanceof HTMLElement && e.target.closest('button'))
        ) {
          const rect = renderer.domElement.getBoundingClientRect();
          ndc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
          ndc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
          if (Math.abs(ndc.x) > 1 || Math.abs(ndc.y) > 1) return;
          const activeCam =
            viewModeRef.current === 'director' ? directorCamera : shotCamera;
          raycaster.setFromCamera(ndc, activeCam);

          // 3D Stage Placement Mode: clicking any ground/photo-stage/prop point places the active character there!
          if (placementActorIdRef.current) {
            const stageTargets = [
              ...contentGroup.children,
              ...floorGroup.children,
            ];
            const surfaceHits = raycaster.intersectObjects(stageTargets, true);
            const validHit = surfaceHits.find(
              (h) =>
                !h.object.userData?.isHelperGizmo &&
                !h.object.userData?.isDepthOnlyProxy &&
                h.object.userData?.nodeId !== placementActorIdRef.current
            );
            if (validHit) {
              const p = validHit.point;
              onPlaceActorRef.current(placementActorIdRef.current, [
                Math.round(p.x * 100) / 100,
                Math.round(Math.min(3.2, Math.max(0, p.y)) * 100) / 100,
                Math.round(p.z * 100) / 100,
              ]);
              return;
            }
          }

          const hits = raycaster.intersectObjects(contentGroup.children, true);
          const hit = hits.find((h) => h.object.userData?.nodeId);
          if (hit) {
            onSelectRef.current({
              type: hit.object.userData.nodeType,
              id: hit.object.userData.nodeId,
            });
          } else {
            onSelectRef.current(null);
          }
        }
      };

      const onDoubleClick = () => {
        if (document.pointerLockElement === renderer.domElement) {
          document.exitPointerLock();
        } else {
          try {
            Promise.resolve(renderer.domElement.requestPointerLock?.()).catch(
              () => {}
            );
          } catch {
            // drag look remains active
          }
        }
      };

      const onWheel = (e: WheelEvent) => {
        e.preventDefault();
        const ctrl = activeController();
        if (e.altKey || e.metaKey || e.ctrlKey) {
          if (viewModeRef.current === 'shot') {
            breakTimelineNowIfNeeded();
            const step = e.deltaY > 0 ? -2 : 2;
            const nextMm = shotCtrl.adjustFocalLength(step);
            onFocalSyncRef.current(Math.round(nextMm));
          } else {
            directorCtrl.adjustFocalLength(e.deltaY > 0 ? -2 : 2);
          }
          return;
        }

        breakTimelineNowIfNeeded();
        const speedMult = e.shiftKey ? 2.4 : 1.0;
        if (Math.abs(e.deltaX) > Math.abs(e.deltaY) * 1.15) {
          ctrl.addPanTruckDelta(
            -e.deltaX * 0.55 * speedMult,
            0,
            rigRef.current.moveSpeed
          );
        } else {
          const dollyMeters =
            THREE.MathUtils.clamp(-e.deltaY * 0.012, -1.6, 1.6) *
            Math.max(0.7, rigRef.current.moveSpeed * 0.32) *
            speedMult;
          ctrl.addDollyDelta(dollyMeters);
        }
      };

      const onContextMenu = (e: MouseEvent) => e.preventDefault();

      const dom = renderer.domElement;
      const bayEl: HTMLElement = bayRef.current ?? dom;
      const onPointerLockChange = () => wakeRenderLoop(2);
      document.addEventListener('visibilitychange', handleVisibilityChange);
      document.addEventListener('pointerlockchange', onPointerLockChange);
      window.addEventListener('keydown', handleKeyDown);
      window.addEventListener('keyup', handleKeyUp);
      window.addEventListener('blur', handleBlur);
      window.addEventListener('mousemove', onMouseMove);
      window.addEventListener('mouseup', onMouseUp);
      bayEl.addEventListener('mousedown', onMouseDown);
      bayEl.addEventListener('dblclick', onDoubleClick);
      bayEl.addEventListener('wheel', onWheel, { passive: false });
      bayEl.addEventListener('contextmenu', onContextMenu);

      return () => {
        cancelAnimationFrame(rafId);
        loopRunning = false;
        wakeLoopFnRef.current = null;
        unsubAsyncAssets();
        document.removeEventListener('visibilitychange', handleVisibilityChange);
        document.removeEventListener('pointerlockchange', onPointerLockChange);
        window.removeEventListener('keydown', handleKeyDown);
        window.removeEventListener('keyup', handleKeyUp);
        window.removeEventListener('blur', handleBlur);
        window.removeEventListener('mousemove', onMouseMove);
        window.removeEventListener('mouseup', onMouseUp);
        bayEl.removeEventListener('mousedown', onMouseDown);
        bayEl.removeEventListener('dblclick', onDoubleClick);
        bayEl.removeEventListener('wheel', onWheel);
        bayEl.removeEventListener('contextmenu', onContextMenu);
        disposeThreeGroupChildren(lightGroup);
        disposeThreeGroupChildren(customLightsGroup);
        disposeThreeGroupChildren(floorGroup);
        disposeThreeGroupChildren(contentGroup);
        disposeThreeGroupChildren(pathGroup);
        disposeThreeGroupChildren(camAvatar);
        depthMatRef.current?.dispose();
        normalMatRef.current?.dispose();
        lineArtMatRef.current?.dispose();
        blackOccluderMatRef.current?.dispose();
        dofRendererRef.current?.dispose();
        renderer.dispose();
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
      const renderer = rendererRef.current;
      const shotCam = shotCameraRef.current;
      const dirCam = directorCameraRef.current;
      if (!renderer || !shotCam || !dirCam || isExportingRef.current) return;
      renderer.setSize(frameSize.width, frameSize.height);
      const aspect = frameSize.width / Math.max(1, frameSize.height);
      shotCam.aspect = aspect;
      shotCam.updateProjectionMatrix();
      dirCam.aspect = aspect;
      dirCam.updateProjectionMatrix();
      wakeLoopFnRef.current?.(2);
    }, [frameSize]);

    useEffect(() => {
      if (!sceneRef.current || !lightGroupRef.current) return;
      const bounds = computeStageSpatialBounds(propsList, actorsList);
      applyStageLighting(
        sceneRef.current,
        lightGroupRef.current,
        lighting,
        atmosphere,
        bounds.center,
        bounds.spanM
      );
      if (rendererRef.current) rendererRef.current.shadowMap.needsUpdate = true;
      wakeLoopFnRef.current?.(2);
    }, [lighting, atmosphere, propsList, actorsList]);

    useEffect(() => {
      const floorGroup = floorGroupRef.current;
      if (!floorGroup) return;
      disposeThreeGroupChildren(floorGroup);
      // Hide default studio floor when a 3D Photo-Depth Stage is active so studio grey never pokes through!
      if (!photoStage || !photoStage.visible) {
        floorGroup.add(createParallaxFloor(showGrid));
      }
      if (rendererRef.current) rendererRef.current.shadowMap.needsUpdate = true;
      wakeLoopFnRef.current?.(2);
    }, [showGrid, photoStage]);

    useEffect(() => {
      const contentGroup = contentGroupRef.current;
      if (!contentGroup) return;
      disposeThreeGroupChildren(contentGroup);

      if (photoStage && photoStage.visible) {
        contentGroup.add(buildPhotoEnvironmentStage(photoStage));
      }
      for (const prop of propsList) {
        const isSelected = selectedNode?.type === 'prop' && selectedNode.id === prop.id;
        contentGroup.add(buildClayPrimitive(prop, isSelected));
      }
      for (const actor of actorsList) {
        const isSelected = selectedNode?.type === 'actor' && selectedNode.id === actor.id;
        contentGroup.add(buildClayActor(actor, isSelected, showEyelines));
      }
      syncActorsAtTime(timelineActiveRef.current ? liveTimeRef.current : 0, true);
      wakeLoopFnRef.current?.(2);
    }, [photoStage, propsList, actorsList, lightsList, selectedNode, showEyelines]);

    // Rebuild 3D Spline Path & Keyframe Frustums whenever keyframes change
    useEffect(() => {
      const pathGroup = pathGroupRef.current;
      if (!pathGroup) return;
      disposeThreeGroupChildren(pathGroup);
      pathGroup.add(
        buildChoreographyPathGroup(keyframes, actorsList, selectedKeyframeId)
      );
      wakeLoopFnRef.current?.(2);
    }, [keyframes, actorsList, selectedKeyframeId]);

    // Wake demand-driven WebGL renderer whenever playback, scrub time, pass, view mode, rig, or modal suspension state changes!
    useEffect(() => {
      if (!isSuspended) {
        wakeLoopFnRef.current?.(2);
      }
    }, [
      isSuspended,
      isPlaying,
      timelineActive,
      timelineTimeSec,
      renderPass,
      viewMode,
      showPathInShotView,
      rig,
      dynamics,
      aspectRatio,
      placementActorId,
      placementIntent,
    ]);

    return (
      <div ref={bayRef} className="viewport-bay">
        <div
          className="cinema-frame"
          style={{ width: `${frameSize.width}px`, height: `${frameSize.height}px` }}
        >
          <div
            ref={canvasHostRef}
            className={`canvas-host ${placementActorId ? 'placing-cursor' : ''}`}
          />

          {/* Interactive 3D Character Placement / Walk Path Banner */}
          {placementActorId && (
            <div className="placement-banner">
              <span>
                {placementIntent === 'waypoint'
                  ? 'CLICK ON THE 3D STAGE TO ADD WALK TARGET (A → B → C) FOR '
                  : 'CLICK ANYWHERE ON THE 3D LOCATION TO PLACE '}
                <strong>
                  {actorsList.find((a) => a.id === placementActorId)?.name ??
                    'CHARACTER'}
                </strong>
              </span>
              <button
                type="button"
                onClick={onExitPlacementMode}
                className="placement-done-btn"
              >
                {placementIntent === 'waypoint' ? 'Done Walk Path' : 'Done Placing'}
              </button>
            </div>
          )}

          {/* Mode Badge in Top-Right of Cinema Frame */}
          {viewMode === 'director' && (
            <div className="frame-mode-pill director">
              3D DIRECTOR OVERLOOK — Watching Shot Camera &amp; Spline [V to Return]
            </div>
          )}
          {renderPass !== 'clay' && (
            <div className="frame-mode-pill depth">
              {renderPass === 'depth'
                ? 'NORMALIZED DEPTH PASS (HappyWan VACE / Seedance Ready)'
                : renderPass === 'normal'
                ? 'VIEW-SPACE NORMAL MAP PASS (HappyWan VACE / ControlNet Ready)'
                : renderPass === 'lineart'
                ? 'HIGH-CONTRAST LINE-ART EDGE PASS (Zero Texture Bleed)'
                : '3D DEPTH-OCCLUDED OPENPOSE 18-KEYPOINT SKELETON PASS'}
            </div>
          )}

          {ghostImageUrl && ghostVisible && viewMode === 'shot' && (
            <img
              src={ghostImageUrl}
              alt="Reference Ghost Overlay"
              className="ghost-overlay"
              style={{ opacity: ghostOpacity }}
            />
          )}

          {showThirds && viewMode === 'shot' && (
            <div className="guide-overlay" aria-hidden="true">
              <div className="thirds-line v1" />
              <div className="thirds-line v2" />
              <div className="thirds-line h1" />
              <div className="thirds-line h2" />
              <div className="center-crosshair" />
              <div className="vf-corner tl" />
              <div className="vf-corner tr" />
              <div className="vf-corner bl" />
              <div className="vf-corner br" />
            </div>
          )}

          {showSafeZone && viewMode === 'shot' && (
            <div
              className={`safe-zone-box ${
                aspectRatio === '9:16' ? 'vertical-ott' : 'widescreen'
              }`}
              aria-hidden="true"
            >
              <span className="safe-zone-tag">
                {aspectRatio === '9:16' ? 'OTT SAFE (16%–76%)' : 'ACTION / TITLE SAFE'}
              </span>
            </div>
          )}
        </div>
      </div>
    );
  }
);
