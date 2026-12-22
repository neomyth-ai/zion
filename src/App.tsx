import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import {
  Aperture,
  ArrowLeft,
  Box,
  Camera,
  Compass,
  Crosshair,
  Eye,
  FolderOpen,
  GitBranch,
  Grid,
  ImagePlus,
  Layers,
  Lock,
  Maximize2,
  Plus,
  RotateCcw,
  Sliders,
  Sparkles,
  Sun,
  Trash2,
  Unlock,
  UserPlus,
  Users,
  Video,
} from 'lucide-react';
import type {
  ActorRenderMode,
  AspectRatio,
  CameraDynamicsConfig,
  CameraKeyframe,
  CameraState,
  CameraTelemetry,
  CharacterArchetype,
  CharacterPose,
  LightingPreset,
  PhotoStageConfig,
  PrimitiveKind,
  PropAttachment,
  RenderPassMode,
  StabilizationMode,
  StageActorNode,
  StageAtmosphereConfig,
  StageLightNode,
  StagePropNode,
  ViewportCameraMode,
  ZionProjectFile,
} from './types/stage';
import { EMPTY_CAMERA_DYNAMICS } from './three/cameraDynamics';
import { ACTOR_TINTS, STAGE_PRESETS } from './data/presets';
import {
  CinemaCameraController,
  getRigLabel,
  type RigSettings,
} from './three/cameraPhysics';
import { getActorFocusPoint } from './three/clayBuilder';
import {
  buildCameraPromptText,
  computeTimelineSpans,
} from './three/choreography';
import {
  buildShotFromCatalog,
  CINEMA_SHOT_CATALOG,
  type CinemaShotDefinition,
} from './data/shotCatalog';
import {
  analyzeCharacterImage,
  analyzeEnvironmentImage,
} from './three/imageToStage';
import {
  ZionViewport,
  type ZionViewportHandle,
} from './components/ZionViewport';
import { TimelineChoreographer } from './components/TimelineChoreographer';
import { ProjectImageBuilder } from './components/ProjectImageBuilder';
import { ProjectHubScreen } from './components/ProjectHubScreen';
import { ProjectExplorerModal } from './components/ProjectExplorerModal';
import { ActorMotionInspector } from './components/ActorMotionInspector';
import { computeMaxActorsMotionDurationSec } from './three/actorMotion';
import { useAgentBridge } from './three/useAgentBridge';
import {
  CURRENT_SCHEMA_VERSION,
  migrateZionDocument,
} from './shared/schemaMigrations';
import type {
  ProjectFolderNode,
  ProjectShelfCastAsset,
  ProjectShelfLocationAsset,
  ProjectSummary,
  ProjectTakeItem,
  ProjectTemplateKind,
  SavedShotSceneSidecar,
} from './types/project';

const PRIME_LENSES = [16, 24, 35, 50, 85, 135];

const RIG_MODES: { id: StabilizationMode; short: string }[] = [
  { id: 'gimbal', short: 'Gimbal' },
  { id: 'fluid', short: 'Fluid Head' },
  { id: 'tripod', short: 'Tripod' },
  { id: 'handheld', short: 'Handheld' },
  { id: 'crane', short: 'Crane / Jib' },
  { id: 'fpv', short: 'FPV Drone' },
];

const LIGHTING_OPTIONS: { id: LightingPreset; label: string }[] = [
  { id: 'golden', label: 'Golden' },
  { id: 'daylight', label: 'Daylight' },
  { id: 'moonlight', label: 'Moonlight' },
  { id: 'pitch_dark', label: 'P08 Dark' },
  { id: 'studio', label: 'Studio' },
];

type SpawnablePrimitive = Exclude<PrimitiveKind, 'glb'>;

const PRIMITIVE_DEFAULTS: Record<
  SpawnablePrimitive,
  { label: string; y: number; scale: [number, number, number] }
> = {
  wall: { label: 'Wall', y: 0, scale: [3.0, 3.0, 0.28] },
  pillar: { label: 'Pillar', y: 0, scale: [1.0, 3.6, 1.0] },
  stairs: { label: 'Stairs', y: 0, scale: [2.2, 0.8, 1.8] },
  arch: { label: 'Archway', y: 0, scale: [3.0, 3.6, 0.6] },
  box: { label: 'Block', y: 0.5, scale: [1.0, 1.0, 1.0] },
  cylinder: { label: 'Cylinder', y: 0, scale: [1.2, 2.2, 1.2] },
  cone: { label: 'Spire/Tree', y: 0, scale: [1.4, 2.8, 1.4] },
  sphere: { label: 'Dome/Sphere', y: 0.7, scale: [1.4, 1.4, 1.4] },
  ramp: { label: 'Ramp', y: 0, scale: [2.2, 0.9, 2.6] },
  table: { label: 'Table', y: 0, scale: [1.6, 0.76, 0.95] },
  chair: { label: 'Chair', y: 0, scale: [1.0, 1.0, 1.0] },
  rock: { label: 'Boulder', y: 0.6, scale: [1.3, 1.2, 1.2] },
  lamp: { label: 'Lamp Post', y: 0, scale: [1.0, 2.1, 1.0] },
  fire: { label: 'Fire VFX', y: 0, scale: [1.2, 1.8, 1.2] },
  lava: { label: 'Lava Pool', y: 0, scale: [3.6, 0.14, 3.6] },
  smoke_volume: { label: 'Smoke/Mist', y: 0, scale: [4.5, 2.6, 4.5] },
  mirror: { label: 'Mirror', y: 0, scale: [2.2, 3.0, 0.12] },
};

function synthesizeDemoImages(): { envUrl: string; charUrl: string } {
  // 1. Sample Golden Sanctum Environment Reference Card
  const envC = document.createElement('canvas');
  envC.width = 960;
  envC.height = 540;
  const ectx = envC.getContext('2d')!;
  const sky = ectx.createLinearGradient(0, 0, 0, 540);
  sky.addColorStop(0, '#3a2418');
  sky.addColorStop(0.52, '#d98a44');
  sky.addColorStop(0.54, '#5c4636');
  sky.addColorStop(1, '#2b211a');
  ectx.fillStyle = sky;
  ectx.fillRect(0, 0, 960, 540);

  // Distant mountain / gopuram arch silhouettes for 3D bas-relief depth
  ectx.fillStyle = '#241812';
  ectx.fillRect(110, 90, 95, 210);
  ectx.fillRect(755, 90, 95, 210);
  ectx.fillRect(350, 75, 260, 220);
  ectx.fillStyle = '#c87d3b';
  ectx.fillRect(415, 135, 130, 160);

  // 2. Sample Crowned Hero Silhouette Cutout (transparent PNG)
  const charC = document.createElement('canvas');
  charC.width = 320;
  charC.height = 520;
  const cctx = charC.getContext('2d')!;
  cctx.clearRect(0, 0, 320, 520);

  // Flowing cloak & armored warrior silhouette with tonal folds
  const bodyGrad = cctx.createLinearGradient(80, 60, 240, 480);
  bodyGrad.addColorStop(0, '#d97757');
  bodyGrad.addColorStop(0.5, '#a84d32');
  bodyGrad.addColorStop(1, '#6e2f1d');
  cctx.fillStyle = bodyGrad;

  // Crown & Head
  cctx.beginPath();
  cctx.moveTo(135, 78);
  cctx.lineTo(145, 38);
  cctx.lineTo(160, 56);
  cctx.lineTo(175, 34);
  cctx.lineTo(185, 78);
  cctx.closePath();
  cctx.fill();
  cctx.beginPath();
  cctx.arc(160, 98, 28, 0, Math.PI * 2);
  cctx.fill();

  // Broad Shoulders, Cape & Stance
  cctx.beginPath();
  cctx.moveTo(92, 146);
  cctx.lineTo(228, 146);
  cctx.lineTo(252, 355);
  cctx.lineTo(212, 495);
  cctx.lineTo(174, 495);
  cctx.lineTo(160, 330);
  cctx.lineTo(144, 495);
  cctx.lineTo(106, 495);
  cctx.lineTo(74, 345);
  cctx.closePath();
  cctx.fill();

  // Diagonal spear silhouette
  cctx.strokeStyle = '#e5c185';
  cctx.lineWidth = 10;
  cctx.beginPath();
  cctx.moveTo(246, 28);
  cctx.lineTo(84, 485);
  cctx.stroke();

  return {
    envUrl: envC.toDataURL('image/jpeg', 0.92),
    charUrl: charC.toDataURL('image/png'),
  };
}

function clonePresetData(presetId: string) {
  const found = STAGE_PRESETS.find((p) => p.id === presetId) ?? STAGE_PRESETS[0];
  const actors = found.actors.map((a) => ({
    ...a,
    position: [...a.position] as [number, number, number],
  }));
  return {
    preset: found,
    props: found.props.map((p) => ({
      ...p,
      position: [...p.position] as [number, number, number],
      scale: [...p.scale] as [number, number, number],
    })),
    actors,
    camera: {
      ...found.defaultCamera,
      position: [...found.defaultCamera.position] as [number, number, number],
    },
    starterKeyframes: buildShotFromCatalog(
      'push_in',
      actors,
      found.defaultCamera.targetActorId
    ).keyframes,
  };
}

export const App: React.FC = () => {
  const initial = useMemo(() => clonePresetData('courtyard'), []);

  const [activePresetId, setActivePresetId] = useState<string>(initial.preset.id);
  const [lighting, setLighting] = useState<LightingPreset>(initial.preset.lighting);
  const [aspectRatio, setAspectRatio] = useState<AspectRatio>('16:9');
  const [renderPass, setRenderPass] = useState<RenderPassMode>('clay');
  const [viewMode, setViewMode] = useState<ViewportCameraMode>('shot');
  const [showPathInShotView, setShowPathInShotView] = useState<boolean>(false);

  const [propsList, setPropsList] = useState<StagePropNode[]>(initial.props);
  const [actorsList, setActorsList] = useState<StageActorNode[]>(initial.actors);
  const [crowdVariance, setCrowdVariance] = useState<
    import('./types/stage').CrowdVarianceMap | null
  >(null);
  const [photoStage, setPhotoStage] = useState<PhotoStageConfig | null>(null);
  const [placementActorId, setPlacementActorId] = useState<string | null>(null);
  const [placementIntent, setPlacementIntent] = useState<'place' | 'waypoint'>(
    'place'
  );
  const [selectedNode, setSelectedNode] = useState<{
    type: 'actor' | 'prop';
    id: string;
  } | null>(initial.actors[0] ? { type: 'actor', id: initial.actors[0].id } : null);

  // Phase 4: Project Image-to-Stage state
  const [envThumbUrl, setEnvThumbUrl] = useState<string | null>(null);
  const [customWallTint, setCustomWallTint] = useState<string>('#c8c2b6');
  const [builderBusy, setBuilderBusy] = useState<string | null>(null);
  const [builderStatus, setBuilderStatus] = useState<string | null>(null);

  // Stay & Travel Keyframe Choreography state
  const [keyframes, setKeyframes] = useState<CameraKeyframe[]>(
    initial.starterKeyframes
  );
  const [selectedKeyframeId, setSelectedKeyframeId] = useState<string | null>(
    initial.starterKeyframes[0]?.id ?? null
  );
  const [activeShotId, setActiveShotId] = useState<string | null>('push_in');
  const [autoMatchRig, setAutoMatchRig] = useState<boolean>(true);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [loopPlayback, setLoopPlayback] = useState<boolean>(true);
  const [timelineActive, setTimelineActive] = useState<boolean>(false);
  const [currentTimeSec, setCurrentTimeSec] = useState<number>(0);

  // MP4 Exporter & Project Management state
  const [projectsList, setProjectsList] = useState<ProjectSummary[]>([]);
  const [projectsLoading, setProjectsLoading] = useState<boolean>(true);
  const [projectsError, setProjectsError] = useState<string | null>(null);
  const [showProjectHub, setShowProjectHub] = useState<boolean>(
    () => !window.location.search.includes('headless=1')
  );
  const [showExplorerModal, setShowExplorerModal] = useState<boolean>(false);

  const [activeProject, setActiveProject] = useState<ProjectSummary | null>(null);
  const [projectTree, setProjectTree] = useState<ProjectFolderNode | null>(null);
  const [projectTakes, setProjectTakes] = useState<ProjectTakeItem[]>([]);
  const [shelfLocations, setShelfLocations] = useState<
    ProjectShelfLocationAsset[]
  >([]);
  const [shelfCast, setShelfCast] = useState<ProjectShelfCastAsset[]>([]);
  const [activeFolderRelPath, setActiveFolderRelPath] = useState<string>('');
  const [shotNameInput, setShotNameInput] = useState<string>('SH01_Take01');

  const [exportFps, setExportFps] = useState<24 | 30>(24);
  const [exportResolution, setExportResolution] = useState<'720p' | '1080p'>('720p');
  const [exportBusy, setExportBusy] = useState<boolean>(false);
  const [exportProgress, setExportProgress] = useState<number>(0);

  useEffect(() => {
    fetch('/api/agent/export-lock', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ active: exportBusy }),
    }).catch(() => {});
  }, [exportBusy]);
  const [lastExportStatus, setLastExportStatus] = useState<string | null>(null);
  const [dynamics, setDynamics] = useState<CameraDynamicsConfig>(
    EMPTY_CAMERA_DYNAMICS
  );
  const [lightsList, setLightsList] = useState<StageLightNode[]>([]);
  const [atmosphere, setAtmosphere] = useState<StageAtmosphereConfig | null>(null);

  const [focalMm, setFocalMm] = useState<number>(initial.camera.focalLengthMm);
  const [targetActorId, setTargetActorId] = useState<string | null>(
    initial.camera.targetActorId
  );

  const [rig, setRig] = useState<RigSettings>({
    mode: 'gimbal',
    moveSpeed: 3.4,
    lookSensitivity: 1.0,
    damping: 1.0,
    handheldIntensity: 1.0,
  });

  const [showGrid, setShowGrid] = useState(true);
  const [showThirds, setShowThirds] = useState(true);
  const [showSafeZone, setShowSafeZone] = useState(false);
  const [showEyelines, setShowEyelines] = useState(true);
  const [rightTab, setRightTab] = useState<'cast' | 'stage' | 'project'>('cast');

  const [ghostImageUrl, setGhostImageUrl] = useState<string | null>(null);
  const [ghostOpacity, setGhostOpacity] = useState<number>(0.34);
  const [ghostVisible, setGhostVisible] = useState<boolean>(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const controllerRef = useRef<CinemaCameraController | null>(null);
  const viewportRef = useRef<ZionViewportHandle | null>(null);

  const [telemetry, setTelemetry] = useState<CameraTelemetry>({
    position: initial.camera.position,
    yaw: initial.camera.yaw,
    pitch: initial.camera.pitch,
    roll: initial.camera.roll,
    focalLengthMm: initial.camera.focalLengthMm,
    fovDeg: 37.8,
    shotSize: 'MS (Medium Shot)',
    angleLabel: 'Eye Level',
    distanceToSubject: 4.5,
    speedGear: 'NORMAL',
    pointerLocked: false,
  });

  const { totalDurationSec: camOnlyDurationSec } = useMemo(
    () => computeTimelineSpans(keyframes),
    [keyframes]
  );
  const actorMotionDurationSec = useMemo(
    () => computeMaxActorsMotionDurationSec(actorsList),
    [actorsList]
  );
  const totalDurationSec =
    keyframes.length >= 2
      ? Math.max(camOnlyDurationSec, actorMotionDurationSec)
      : actorMotionDurationSec > 0
      ? actorMotionDurationSec
      : camOnlyDurationSec;

  const activeShotMeta = useMemo(() => {
    if (!activeShotId) return null;
    const s = CINEMA_SHOT_CATALOG.find((x) => x.id === activeShotId);
    return s ? { name: s.name, summary: s.summary } : null;
  }, [activeShotId]);

  const cameraPromptText = useMemo(
    () =>
      buildCameraPromptText(
        keyframes,
        actorsList,
        rig,
        aspectRatio,
        activeShotMeta,
        dynamics
      ),
    [keyframes, actorsList, rig, aspectRatio, activeShotMeta, dynamics]
  );

  const breakTimelineToManualFly = useCallback(() => {
    setIsPlaying(false);
    setTimelineActive(false);
  }, []);

  // ==========================================================================
  // PROJECT HUB & HIERARCHICAL FOLDER / TAKE MANAGEMENT
  // ==========================================================================
  const [workspaceMeta, setWorkspaceMeta] = useState<{
    workspaceRoot: string;
    projectsRoot: string;
    source: string;
    missingSavedRoot: string | null;
  } | null>(null);

  const refreshProjectsList = useCallback(async () => {
    setProjectsLoading(true);
    try {
      const resp = await fetch('/api/projects/list');
      const data = await resp.json();
      if (data.ok && Array.isArray(data.projects)) {
        setProjectsList(data.projects);
        setWorkspaceMeta({
          workspaceRoot: String(data.workspaceRoot ?? data.projectsRoot ?? ''),
          projectsRoot: String(data.projectsRoot ?? ''),
          source: String(data.source ?? 'default'),
          missingSavedRoot:
            typeof data.missingSavedRoot === 'string' && data.missingSavedRoot
              ? data.missingSavedRoot
              : null,
        });
      }
      setProjectsError(null);
    } catch (err) {
      setProjectsError(err instanceof Error ? err.message : String(err));
    } finally {
      setProjectsLoading(false);
    }
  }, []);

  const handlePickWorkspaceFolder = useCallback(async () => {
    const resp = await fetch('/api/settings/pick-folder', { method: 'POST' });
    const data = await resp.json();
    if (data?.cancelled) return false;
    if (!resp.ok || !data?.ok) {
      throw new Error(data?.error || 'Could not select folder');
    }
    await refreshProjectsList();
    return true;
  }, [refreshProjectsList]);

  const handleSaveWorkspaceFolder = useCallback(
    async (nextPath: string) => {
      const resp = await fetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspaceRoot: nextPath }),
      });
      const data = await resp.json();
      if (!resp.ok || !data?.ok) {
        throw new Error(data?.error || 'Failed to update workspace folder');
      }
      await refreshProjectsList();
    },
    [refreshProjectsList]
  );

  const handleRevealWorkspaceRoot = useCallback(async () => {
    await fetch('/api/settings/reveal-root', { method: 'POST' });
  }, []);

  useEffect(() => {
    void refreshProjectsList();
  }, [refreshProjectsList]);

  // Sync browser favicon & document title: White icon for Production, Black icon for Test Environment
  useEffect(() => {
    const isTestEnvironment =
      import.meta.env.DEV || (!showProjectHub && activeProject === null);
    const iconHref = isTestEnvironment
      ? '/icons/zion-icon-test-black.svg'
      : '/icons/zion-icon-production-white.svg';
    const link = document.querySelector<HTMLLinkElement>('#zion-favicon');
    if (link && link.getAttribute('href') !== iconHref) {
      link.setAttribute('href', iconHref);
    }
  }, [showProjectHub, activeProject]);

  const refreshProjectShelf = useCallback(async (projectId: string) => {
    try {
      const resp = await fetch(
        `/api/projects/assets?projectId=${encodeURIComponent(projectId)}`
      );
      const data = await resp.json();
      if (resp.ok && data.ok) {
        setShelfLocations(Array.isArray(data.locations) ? data.locations : []);
        setShelfCast(Array.isArray(data.cast) ? data.cast : []);
      }
    } catch {
      // optional shelf refresh
    }
  }, []);

  const refreshActiveProjectTree = useCallback(async (projectId: string) => {
    const resp = await fetch(
      `/api/projects/tree?projectId=${encodeURIComponent(projectId)}`
    );
    const data = await resp.json();
    if (!resp.ok || !data.ok) {
      throw new Error(data.error || 'Failed to load project tree');
    }
    setActiveProject(data.project);
    setProjectTree(data.rootTree);
    setProjectTakes(data.takes);
    void refreshProjectShelf(projectId);
    return data as {
      project: ProjectSummary;
      rootTree: ProjectFolderNode;
      takes: ProjectTakeItem[];
    };
  }, [refreshProjectShelf]);

  const handleOpenProject = useCallback(
    async (proj: ProjectSummary, folderOverride?: string) => {
      const loaded = await refreshActiveProjectTree(proj.id);
      const targetFolder =
        folderOverride !== undefined
          ? folderOverride
          : loaded.project.defaultFolderRelPath;
      setActiveFolderRelPath(targetFolder);
      setAspectRatio(loaded.project.aspectRatio);
      if (loaded.project.aspectRatio === '9:16') {
        setShowSafeZone(true);
      }
      const nextTakeNum = String(loaded.takes.length + 1).padStart(2, '0');
      const leaf = (targetFolder.split('/').pop() || 'SH').replace(
        /\s+/g,
        ''
      );
      setShotNameInput(`${leaf}_SH${nextTakeNum}`);
      setShowProjectHub(false);
    },
    [refreshActiveProjectTree]
  );

  const handleCreateProject = useCallback(
    async (params: {
      name: string;
      description: string;
      aspectRatio: AspectRatio;
      template: ProjectTemplateKind;
    }) => {
      const resp = await fetch('/api/projects/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || 'Failed to create project');
      }
      await refreshProjectsList();
      setActiveProject(data.project);
      setProjectTree(data.rootTree);
      setProjectTakes(data.takes);
      setShelfLocations([]);
      setShelfCast([]);
      setActiveFolderRelPath(data.project.defaultFolderRelPath);
      setAspectRatio(data.project.aspectRatio);
      if (data.project.aspectRatio === '9:16') {
        setShowSafeZone(true);
      }
      setShotNameInput('EP01_SH01');
      setShowProjectHub(false);
    },
    [refreshProjectsList]
  );

  const handleUpdateProject = useCallback(
    async (params: {
      projectId: string;
      name: string;
      description: string;
      aspectRatio: AspectRatio;
      template: ProjectTemplateKind;
    }) => {
      const resp = await fetch('/api/projects/update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || 'Failed to update project details');
      }
      await refreshProjectsList();
      if (activeProject && activeProject.id === params.projectId) {
        setActiveProject(data.project);
        setAspectRatio(data.project.aspectRatio);
      }
    },
    [activeProject, refreshProjectsList]
  );

  const handleDeleteProject = useCallback(
    async (projectId: string) => {
      const resp = await fetch('/api/projects/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || 'Failed to delete project');
      }
      await refreshProjectsList();
      if (activeProject && activeProject.id === projectId) {
        setActiveProject(null);
        setProjectTree(null);
        setProjectTakes([]);
        setActiveFolderRelPath('');
      }
    },
    [activeProject, refreshProjectsList]
  );

  const handleCreateSubfolder = useCallback(
    async (parentRelPath: string, folderName: string, addNotGood: boolean) => {
      if (!activeProject) return;
      const resp = await fetch('/api/projects/mkdir', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId: activeProject.id,
          parentRelPath,
          folderName,
          addNotGoodSubfolder: addNotGood,
        }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || 'Failed to create folder');
      }
      setActiveProject(data.project);
      setProjectTree(data.rootTree);
      setProjectTakes(data.takes);
      void refreshProjectsList();
    },
    [activeProject, refreshProjectsList]
  );

  const handleRenameFolder = useCallback(
    async (folderRelPath: string, newName: string) => {
      if (!activeProject) return;
      const resp = await fetch('/api/projects/rename-folder', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId: activeProject.id,
          folderRelPath,
          newName,
        }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || 'Failed to rename folder');
      }
      setActiveProject(data.project);
      setProjectTree(data.rootTree);
      setProjectTakes(data.takes);
      if (activeFolderRelPath === folderRelPath) {
        setActiveFolderRelPath(data.newRelPath);
      }
    },
    [activeFolderRelPath, activeProject]
  );

  const handleTakeAction = useCallback(
    async (params: {
      mp4RelPath: string;
      action: 'approve' | 'unapprove_to_not_good' | 'move' | 'rename';
      targetFolderRelPath?: string;
      newShotName?: string;
    }) => {
      if (!activeProject) return;
      const resp = await fetch('/api/projects/take-action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId: activeProject.id,
          ...params,
        }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || 'Take action failed');
      }
      setActiveProject(data.project);
      setProjectTree(data.rootTree);
      setProjectTakes(data.takes);
      void refreshProjectsList();
    },
    [activeProject, refreshProjectsList]
  );

  const [sceneReadOnlyNotice, setSceneReadOnlyNotice] = useState<string | null>(
    null
  );

  const handleLoadTakeSceneInto3D = useCallback(
    async (take: ProjectTakeItem) => {
      if (!activeProject || !take.sceneRelPath) return;
      const resp = await fetch(
        `/api/projects/media?projectId=${encodeURIComponent(
          activeProject.id
        )}&relPath=${encodeURIComponent(take.sceneRelPath)}`
      );
      if (!resp.ok) return;
      const rawJson = await resp.json();
      const mig = migrateZionDocument<SavedShotSceneSidecar>(rawJson, 'scene');
      const sidecar = mig.data;
      setSceneReadOnlyNotice(mig.readOnly ? mig.readOnlyReason : null);
      if (mig.readOnly && mig.readOnlyReason) {
        setLastExportStatus(`READ-ONLY: ${mig.readOnlyReason}`);
      }
      setIsPlaying(false);
      if (Array.isArray(sidecar.props)) setPropsList(sidecar.props);
      if (Array.isArray(sidecar.actors)) setActorsList(sidecar.actors);
      if (Array.isArray(sidecar.keyframes)) {
        setKeyframes(sidecar.keyframes);
        setSelectedKeyframeId(sidecar.keyframes[0]?.id ?? null);
      }
      if (sidecar.aspectRatio) setAspectRatio(sidecar.aspectRatio);
      if (sidecar.lighting) setLighting(sidecar.lighting);
      setLightsList(Array.isArray(sidecar.lights) ? sidecar.lights : []);
      setAtmosphere(sidecar.atmosphere ?? null);
      setCrowdVariance(sidecar.crowdVariance ?? null);
      if (sidecar.dynamics) setDynamics(sidecar.dynamics);
      setActiveShotId(sidecar.activeShotId ?? null);
      setShotNameInput(`${take.displayName}_v2`);
      setCurrentTimeSec(0);
      viewportRef.current?.seekTimeline(0);
      setTimelineActive(true);
    },
    [activeProject]
  );

  const handleRevealInFinder = useCallback(
    async (projectId: string, relPath = '') => {
      await fetch('/api/projects/reveal-finder', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId, relPath }),
      });
    },
    []
  );

  const activeOutputDirAbs = useMemo(() => {
    if (!activeProject) return null;
    return activeFolderRelPath
      ? `${activeProject.rootAbsPath}/${activeFolderRelPath}`
      : activeProject.rootAbsPath;
  }, [activeFolderRelPath, activeProject]);

  const saveSceneSidecarForMp4 = useCallback(
    async (mp4AbsPath: string | null, usedShotName: string) => {
      if (!mp4AbsPath) return;
      if (sceneReadOnlyNotice) {
        setLastExportStatus(`Skipped overwriting read-only scene: ${sceneReadOnlyNotice}`);
        return;
      }
      const sidecar: SavedShotSceneSidecar = {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        version: CURRENT_SCHEMA_VERSION,
        name: activeProject?.name ?? activePresetId,
        shotName: usedShotName,
        activeShotId,
        savedAt: new Date().toISOString(),
        aspectRatio,
        lighting,
        props: propsList,
        actors: actorsList,
        crowdVariance: crowdVariance ?? undefined,
        lights: lightsList,
        atmosphere: atmosphere ?? undefined,
        keyframes,
        dynamics,
      };
      await fetch('/api/projects/save-sidecar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mp4AbsPath, sceneData: sidecar }),
      }).catch(() => {
        // optional sidecar
      });

      if (activeProject) {
        await refreshActiveProjectTree(activeProject.id);
        void refreshProjectsList();
      }
    },
    [
      activePresetId,
      activeProject,
      activeShotId,
      actorsList,
      crowdVariance,
      aspectRatio,
      atmosphere,
      dynamics,
      keyframes,
      lighting,
      lightsList,
      propsList,
      refreshActiveProjectTree,
      refreshProjectsList,
    ]
  );

  const loadPreset = useCallback((presetId: string) => {
    const next = clonePresetData(presetId);
    setIsPlaying(false);
    setTimelineActive(false);
    setCurrentTimeSec(0);
    setActivePresetId(next.preset.id);
    setLighting(next.preset.lighting);
    setPhotoStage(null);
    setPlacementActorId(null);
    setGhostVisible(false);
    setPropsList(next.props);
    setActorsList(next.actors);
    setCrowdVariance(null);
    setLightsList(next.preset.lights ?? []);
    setAtmosphere(next.preset.atmosphere ?? null);
    setKeyframes(next.starterKeyframes);
    setActiveShotId('push_in');
    setSelectedKeyframeId(next.starterKeyframes[0]?.id ?? null);
    setFocalMm(next.camera.focalLengthMm);
    setTargetActorId(next.camera.targetActorId);
    setSelectedNode(
      next.actors[0] ? { type: 'actor', id: next.actors[0].id } : null
    );
    controllerRef.current?.snapTo(next.camera);
    setLastExportStatus(null);
  }, []);

  // ==========================================================================
  // PHASE 4: IMAGE & .GLB -> WALKABLE 3D PHOTO STAGE & CHARACTER PLACEMENT
  // ==========================================================================
  const applyEnvironmentFromUrl = useCallback(
    async (url: string) => {
      setBuilderBusy('Reconstructing uploaded photo into walkable 3D stage...');
      try {
        const res = await analyzeEnvironmentImage(url);
        const wasAlreadyCustom = activePresetId === 'custom_project';

        setActivePresetId('custom_project');
        setEnvThumbUrl(url);
        setAspectRatio(res.detectedAspect);
        setLighting(res.detectedLighting);
        setCustomWallTint(res.clayWallTint);

        // Clear preset temple blocks so the user immediately sees THEIR actual 3D location!
        setPropsList([]);
        setPhotoStage(res.photoStage);
        setGhostImageUrl(url);
        setGhostVisible(false);

        setActorsList((prev) => {
          const customActors = wasAlreadyCustom
            ? prev
            : prev.filter((a) => Boolean(a.photoCutoutUrl || a.glbUrl));

          const primaryId = customActors[0]?.id ?? null;
          const cam: CameraState = {
            ...res.matchedCamera,
            targetActorId: primaryId,
          };
          setFocalMm(cam.focalLengthMm);
          setTargetActorId(primaryId);
          controllerRef.current?.snapTo(cam);

          const builtShot = buildShotFromCatalog(
            'push_in',
            customActors,
            primaryId
          );
          setKeyframes(builtShot.keyframes);
          setActiveShotId('push_in');
          setSelectedKeyframeId(builtShot.keyframes[0]?.id ?? null);
          setIsPlaying(false);
          setTimelineActive(false);
          return customActors;
        });

        setBuilderStatus(
          `3D Location active (${res.detectedAspect}) — now upload & place a character in Step 2`
        );
      } catch (err) {
        setBuilderStatus(
          `Location error: ${err instanceof Error ? err.message : String(err)}`
        );
      } finally {
        setBuilderBusy(null);
      }
    },
    [activePresetId]
  );

  const addCharacterFromUrl = useCallback(
    async (url: string, fileName: string, autoEnterPlacement = true) => {
      setBuilderBusy('Cutting out character & placing into 3D scene...');
      try {
        const res = await analyzeCharacterImage(url, fileName);

        setActorsList((prev) => {
          const slotOffset =
            prev.length === 0
              ? 0
              : (prev.length % 2 === 1 ? 1 : -1) *
                0.75 *
                Math.ceil(prev.length / 2);

          const newActor: StageActorNode = {
            id: `actor-custom-${Date.now()}`,
            name: res.suggestedName,
            archetype: res.archetype,
            pose: res.pose,
            prop: 'none',
            position: [slotOffset, 0, -0.4],
            rotationY: 0,
            tint: res.clayTint,
            heightMeters: res.heightMeters,
            widthScaleOverride: res.widthScale,
            renderMode: 'cutout',
            billboardToCamera: true,
            referenceThumbUrl: res.thumbUrl,
            photoCutoutUrl: res.photoCutoutUrl,
            silhouetteCutoutUrl: res.silhouetteCutoutUrl,
            cutoutAspect: res.cutoutAspect,
          };

          const nextCast = [...prev, newActor];
          setSelectedNode({ type: 'actor', id: newActor.id });
          setTargetActorId(newActor.id);
          controllerRef.current?.setTargetActor(newActor.id);
          if (autoEnterPlacement) {
            setPlacementActorId(newActor.id);
          }

          const builtShot = buildShotFromCatalog(
            'push_in',
            nextCast,
            newActor.id
          );
          setKeyframes(builtShot.keyframes);
          setActiveShotId('push_in');
          setSelectedKeyframeId(builtShot.keyframes[0]?.id ?? null);
          setIsPlaying(false);
          setTimelineActive(false);

          return nextCast;
        });

        setBuilderStatus(
          `Added "${res.suggestedName}" — click any spot on the 3D stage to place them!`
        );
      } catch (err) {
        setBuilderStatus(
          `Character error: ${err instanceof Error ? err.message : String(err)}`
        );
      } finally {
        setBuilderBusy(null);
      }
    },
    []
  );

  const saveFileToActiveProjectShelf = useCallback(
    (file: File, category: 'location' | 'cast', meta: Record<string, unknown> = {}) => {
      if (!activeProject) return;
      const pid = activeProject.id;
      const reader = new FileReader();
      reader.onload = async () => {
        if (typeof reader.result !== 'string') return;
        try {
          const resp = await fetch('/api/projects/assets-upload', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              projectId: pid,
              category,
              fileName: file.name,
              dataUrl: reader.result,
              meta,
            }),
          });
          const data = await resp.json();
          if (resp.ok && data.ok) {
            setShelfLocations(Array.isArray(data.locations) ? data.locations : []);
            setShelfCast(Array.isArray(data.cast) ? data.cast : []);
          }
        } catch {
          // non-blocking shelf sync
        }
      };
      reader.readAsDataURL(file);
    },
    [activeProject]
  );

  const handleLoadShelfLocation = useCallback(
    async (asset: ProjectShelfLocationAsset) => {
      await applyEnvironmentFromUrl(asset.mediaUrl);
      if (asset.lookMode || asset.depthStrength !== undefined) {
        setPhotoStage((prev) =>
          prev
            ? {
                ...prev,
                ...(asset.lookMode ? { lookMode: asset.lookMode } : {}),
                ...(asset.depthStrength !== undefined
                  ? { depthStrength: asset.depthStrength }
                  : {}),
              }
            : prev
        );
      }
      setBuilderStatus(`Loaded project location "${asset.name}"`);
    },
    [applyEnvironmentFromUrl]
  );

  const handleSpawnShelfCast = useCallback(
    async (asset: ProjectShelfCastAsset) => {
      if (asset.kind === 'glb') {
        const newActor: StageActorNode = {
          id: `actor-glb-${Date.now()}`,
          name: asset.name,
          archetype: 'hero',
          pose: 'standing',
          prop: 'none',
          position: [0, 0, -0.6],
          rotationY: 0,
          tint: ACTOR_TINTS.terracotta,
          heightMeters: asset.heightMeters ?? 1.8,
          renderMode: 'glb',
          glbUrl: asset.mediaUrl,
        };
        setActorsList((prev) => [...prev, newActor]);
        setSelectedNode({ type: 'actor', id: newActor.id });
        setTargetActorId(newActor.id);
        setPlacementIntent('place');
        setPlacementActorId(newActor.id);
        controllerRef.current?.setTargetActor(newActor.id);
        setBuilderStatus(`Spawned "${asset.name}" — click 3D stage to place`);
        return;
      }
      await addCharacterFromUrl(asset.mediaUrl, asset.name, true);
    },
    [addCharacterFromUrl]
  );

  const handleRemoveShelfAsset = useCallback(
    async (relPath: string) => {
      if (!activeProject) return;
      const resp = await fetch('/api/projects/assets-remove', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId: activeProject.id, relPath }),
      });
      const data = await resp.json();
      if (resp.ok && data.ok) {
        setShelfLocations(Array.isArray(data.locations) ? data.locations : []);
        setShelfCast(Array.isArray(data.cast) ? data.cast : []);
      }
    },
    [activeProject]
  );

  const handleUploadEnvironmentFile = useCallback(
    (file: File) => {
      const url = URL.createObjectURL(file);
      void applyEnvironmentFromUrl(url);
      saveFileToActiveProjectShelf(file, 'location');
    },
    [applyEnvironmentFromUrl, saveFileToActiveProjectShelf]
  );

  const handleAddNewCharacterFile = useCallback(
    (file: File) => {
      setPlacementIntent('place');
      const url = URL.createObjectURL(file);
      void addCharacterFromUrl(url, file.name, true);
      saveFileToActiveProjectShelf(file, 'cast');
    },
    [addCharacterFromUrl, saveFileToActiveProjectShelf]
  );

  const handlePlaceActorAtPoint = useCallback(
    (actorId: string, point: [number, number, number]) => {
      breakTimelineToManualFly();
      if (placementIntent === 'waypoint') {
        setActorsList((prev) =>
          prev.map((a) => {
            if (a.id !== actorId) return a;
            const existingMp = a.motionPath ?? {
              startDelaySec: 0,
              ease: 'easeInOut' as const,
              autoFaceDirection: true,
              waypoints: [],
            };
            const prevPt =
              existingMp.waypoints.length > 0
                ? existingMp.waypoints[existingMp.waypoints.length - 1].position
                : a.position;
            const dist = Math.hypot(
              point[0] - prevPt[0],
              point[1] - prevPt[1],
              point[2] - prevPt[2]
            );
            const walkSec = Math.max(0.6, Math.round((dist / 1.35) * 10) / 10);
            const label = `Mark ${String.fromCharCode(
              66 + Math.min(20, existingMp.waypoints.length)
            )}`;
            return {
              ...a,
              motionPath: {
                ...existingMp,
                waypoints: [
                  ...existingMp.waypoints,
                  {
                    id: `wp-${Date.now()}`,
                    label,
                    position: point,
                    travelSec: walkSec,
                    staySec: 0,
                  },
                ],
              },
            };
          })
        );
        setBuilderStatus(
          `Added walk target (${point[0].toFixed(2)}m, ${point[2].toFixed(2)}m) — click another mark or press Space to preview!`
        );
        return;
      }

      setActorsList((prev) =>
        prev.map((a) => (a.id === actorId ? { ...a, position: point } : a))
      );
      setBuilderStatus(
        `Placed at (${point[0].toFixed(2)}m, ${point[1].toFixed(2)}m, ${point[2].toFixed(2)}m)`
      );
    },
    [breakTimelineToManualFly, placementIntent]
  );

  const handleUploadGlbFile = useCallback(
    (file: File, target: 'actor' | 'prop') => {
      const url = URL.createObjectURL(file);
      const label = file.name.replace(/\.[^.]+$/, '').slice(0, 24) || 'Custom 3D';
      if (target === 'actor') {
        const newActor: StageActorNode = {
          id: `actor-glb-${Date.now()}`,
          name: label,
          archetype: 'hero',
          pose: 'standing',
          prop: 'none',
          position: [0, 0, -0.6],
          rotationY: 0,
          tint: ACTOR_TINTS.terracotta,
          heightMeters: 1.8,
          renderMode: 'glb',
          glbUrl: url,
        };
        setActorsList((prev) => [...prev, newActor]);
        setSelectedNode({ type: 'actor', id: newActor.id });
        setTargetActorId(newActor.id);
        setPlacementIntent('place');
        setPlacementActorId(newActor.id);
        controllerRef.current?.setTargetActor(newActor.id);
        saveFileToActiveProjectShelf(file, 'cast', {
          name: label,
          renderMode: 'glb',
        });
        setBuilderStatus(`Added 3D .GLB "${label}" — click 3D stage to place`);
      } else {
        const newProp: StagePropNode = {
          id: `prop-glb-${Date.now()}`,
          name: label,
          kind: 'glb',
          position: [0, 0, -2.0],
          rotationY: 0,
          scale: [1, 3.0, 1],
          tint: customWallTint,
          glbUrl: url,
        };
        setPropsList((prev) => [...prev, newProp]);
        setSelectedNode({ type: 'prop', id: newProp.id });
        setBuilderStatus(`Imported 3D .GLB set piece "${label}"`);
      }
    },
    [customWallTint]
  );

  const handleLockStartMarkToReference = useCallback(() => {
    if (!viewportRef.current) return;
    const snapped = viewportRef.current.captureCurrentKeyframe(
      'K1 Reference Match',
      0.8,
      2.6,
      'easeInOut'
    );
    setKeyframes((prev) => {
      if (prev.length === 0) return [snapped];
      return [{ ...snapped, id: prev[0].id }, ...prev.slice(1)];
    });
    setGhostVisible(false);
    setBuilderStatus('Locked Keyframe 1 (K1) to current camera framing');
  }, []);

  const handleLoadDemoReferencePair = useCallback(async () => {
    const demo = synthesizeDemoImages();
    setActorsList([]);
    await applyEnvironmentFromUrl(demo.envUrl);
    await addCharacterFromUrl(demo.charUrl, 'Crowned_Hero.png', true);
  }, [addCharacterFromUrl, applyEnvironmentFromUrl]);

  const handleSaveProjectJson = useCallback(() => {
    const proj: ZionProjectFile = {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      version: CURRENT_SCHEMA_VERSION,
      name: activePresetId,
      aspectRatio,
      lighting,
      props: propsList,
      actors: actorsList,
      crowdVariance: crowdVariance ?? undefined,
      lights: lightsList,
      atmosphere: atmosphere ?? undefined,
      keyframes,
      dynamics,
    };
    const blob = new Blob([JSON.stringify(proj, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `zion_project_${Date.now()}.zion.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
    setBuilderStatus('Saved .zion.json project file');
  }, [activePresetId, actorsList, aspectRatio, keyframes, lighting, propsList]);

  const handleLoadProjectJson = useCallback(async (file: File) => {
    try {
      const txt = await file.text();
      const rawParsed = JSON.parse(txt);
      const mig = migrateZionDocument<ZionProjectFile>(rawParsed, 'scene');
      const parsed = mig.data;
      setSceneReadOnlyNotice(mig.readOnly ? mig.readOnlyReason : null);
      if (Array.isArray(parsed.props)) setPropsList(parsed.props);
      if (Array.isArray(parsed.actors)) setActorsList(parsed.actors);
      if (Array.isArray(parsed.keyframes)) setKeyframes(parsed.keyframes);
      if (Array.isArray(parsed.lights)) setLightsList(parsed.lights);
      setAtmosphere(parsed.atmosphere ?? null);
      setCrowdVariance(parsed.crowdVariance ?? null);
      if (parsed.dynamics) setDynamics(parsed.dynamics);
      if (parsed.aspectRatio) setAspectRatio(parsed.aspectRatio);
      if (parsed.lighting) setLighting(parsed.lighting);
      setActivePresetId('custom_project');
      setBuilderStatus(
        mig.readOnly
          ? `READ-ONLY (${parsed.schemaVersion}): ${mig.readOnlyReason}`
          : mig.migrated
          ? `Migrated "${file.name}" (${mig.originalVersion} → ${mig.currentVersion})`
          : `Loaded project "${file.name}"`
      );
    } catch (err) {
      setBuilderStatus(
        `JSON load error: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }, []);

  // ==========================================================================
  // CAMERA, TIMELINE & STAGE CONTROLS
  // ==========================================================================
  const handleSetFocal = useCallback(
    (mm: number) => {
      breakTimelineToManualFly();
      setFocalMm(mm);
      controllerRef.current?.setFocalLength(mm);
    },
    [breakTimelineToManualFly]
  );

  const handleSetTargetLock = useCallback(
    (actorId: string | null) => {
      breakTimelineToManualFly();
      setTargetActorId(actorId);
      controllerRef.current?.setTargetActor(actorId);
    },
    [breakTimelineToManualFly]
  );

  const handleToggleTargetLock = useCallback(() => {
    breakTimelineToManualFly();
    setTargetActorId((prev) => {
      if (prev) {
        controllerRef.current?.setTargetActor(null);
        return null;
      }
      const candidate =
        (selectedNode?.type === 'actor' ? selectedNode.id : null) ??
        actorsList[0]?.id ??
        null;
      controllerRef.current?.setTargetActor(candidate);
      return candidate;
    });
  }, [actorsList, breakTimelineToManualFly, selectedNode]);

  const handleAddMark = useCallback(() => {
    if (!viewportRef.current) return;
    setIsPlaying(false);
    const nextNum = keyframes.length + 1;
    const kf = viewportRef.current.captureCurrentKeyframe(
      `Mark ${nextNum}`,
      0.8,
      2.2,
      'easeInOut'
    );
    setKeyframes((prev) => [...prev, kf]);
    setActiveShotId(null);
    setSelectedKeyframeId(kf.id);
    setTimelineActive(false);
  }, [keyframes.length]);

  const handleSelectMark = useCallback(
    (kf: CameraKeyframe, timestampSec: number) => {
      setIsPlaying(false);
      setSelectedKeyframeId(kf.id);
      setCurrentTimeSec(timestampSec);
      setTimelineActive(false);
      setFocalMm(Math.round(kf.focalLengthMm));
      setTargetActorId(kf.targetActorId);
      viewportRef.current?.snapCameraToKeyframe(kf);
    },
    []
  );

  const handleUpdateMarkFields = useCallback(
    (id: string, patch: Partial<CameraKeyframe>) => {
      setKeyframes((prev) => prev.map((k) => (k.id === id ? { ...k, ...patch } : k)));
    },
    []
  );

  const handleReframeMarkToCurrentCamera = useCallback(
    (id: string) => {
      if (!viewportRef.current) return;
      const existing = keyframes.find((k) => k.id === id);
      if (!existing) return;
      const snapped = viewportRef.current.captureCurrentKeyframe(
        existing.label,
        existing.staySec,
        existing.travelSec,
        existing.ease
      );
      setKeyframes((prev) =>
        prev.map((k) => (k.id === id ? { ...snapped, id: existing.id } : k))
      );
      setTimelineActive(false);
    },
    [keyframes]
  );

  const handleDeleteMark = useCallback((id: string) => {
    setIsPlaying(false);
    setKeyframes((prev) => prev.filter((k) => k.id !== id));
    setSelectedKeyframeId((prev) => (prev === id ? null : prev));
  }, []);

  const handleClearMarks = useCallback(() => {
    setIsPlaying(false);
    setTimelineActive(false);
    setCurrentTimeSec(0);
    setKeyframes([]);
    setActiveShotId(null);
    setSelectedKeyframeId(null);
  }, []);

  const handleApplyCatalogShot = useCallback(
    (shotDef: CinemaShotDefinition) => {
      const subjectId =
        targetActorId ??
        (selectedNode?.type === 'actor' ? selectedNode.id : null) ??
        actorsList[0]?.id ??
        null;
      const built = buildShotFromCatalog(shotDef.id, actorsList, subjectId);
      setKeyframes(built.keyframes);
      setActiveShotId(shotDef.id);
      setSelectedKeyframeId(built.keyframes[0]?.id ?? null);
      if (autoMatchRig) {
        setRig((prev) => ({ ...prev, mode: built.recommendedRig }));
      }
      setCurrentTimeSec(0);
      viewportRef.current?.seekTimeline(0);
      setTimelineActive(true);
      setIsPlaying(true);
    },
    [actorsList, autoMatchRig, selectedNode, targetActorId]
  );

  const handleTogglePlay = useCallback(() => {
    if (keyframes.length === 0 && actorMotionDurationSec <= 0) return;
    setPlacementActorId(null);
    setIsPlaying((prev) => {
      const next = !prev;
      if (next) {
        setTimelineActive(true);
        if (currentTimeSec >= totalDurationSec - 0.02) {
          setCurrentTimeSec(0);
          viewportRef.current?.seekTimeline(0);
        }
      }
      return next;
    });
  }, [actorMotionDurationSec, currentTimeSec, keyframes.length, totalDurationSec]);

  const handlePreviewActorWalk = useCallback(() => {
    setPlacementActorId(null);
    setCurrentTimeSec(0);
    viewportRef.current?.seekTimeline(0);
    setTimelineActive(true);
    setIsPlaying(true);
  }, []);

  const handleTogglePlaceActorMode = useCallback(
    (actorId: string) => {
      if (placementActorId === actorId && placementIntent === 'place') {
        setPlacementActorId(null);
      } else {
        setPlacementIntent('place');
        setPlacementActorId(actorId);
      }
    },
    [placementActorId, placementIntent]
  );

  const handleToggleWaypointActorMode = useCallback(
    (actorId: string) => {
      if (placementActorId === actorId && placementIntent === 'waypoint') {
        setPlacementActorId(null);
      } else {
        setPlacementIntent('waypoint');
        setPlacementActorId(actorId);
      }
    },
    [placementActorId, placementIntent]
  );

  const handleSeek = useCallback((timeSec: number) => {
    setIsPlaying(false);
    setTimelineActive(true);
    setCurrentTimeSec(timeSec);
    viewportRef.current?.seekTimeline(timeSec);
  }, []);

  const handleExportMp4 = useCallback(
    async (passToRender: RenderPassMode) => {
      if (!viewportRef.current || exportBusy) return;
      setIsPlaying(false);
      setExportBusy(true);
      setExportProgress(0);
      setLastExportStatus(null);

      try {
        const cleanShotName =
          shotNameInput.trim() || `zion_${activePresetId}`;
        const result = await viewportRef.current.exportMp4({
          fps: exportFps,
          pass: passToRender,
          resolution: exportResolution,
          shotName: cleanShotName,
          promptText: cameraPromptText,
          outputDir: activeOutputDirAbs ?? undefined,
          suppressDownload: Boolean(activeProject),
          onProgress: (pct) => setExportProgress(pct),
        });

        await saveSceneSidecarForMp4(result.absMp4Path, cleanShotName);

        const destLabel = activeProject
          ? `${activeProject.name}/${activeFolderRelPath || 'Root'}`
          : 'exports';
        setLastExportStatus(
          `Saved to ${destLabel} (${result.totalFrames}f @ ${exportFps}fps)`
        );
      } catch (err) {
        setLastExportStatus(
          `Export error: ${err instanceof Error ? err.message : String(err)}`
        );
      } finally {
        setExportBusy(false);
      }
    },
    [
      activeFolderRelPath,
      activeOutputDirAbs,
      activePresetId,
      activeProject,
      cameraPromptText,
      exportBusy,
      exportFps,
      exportResolution,
      saveSceneSidecarForMp4,
      shotNameInput,
    ]
  );

  const handleExportControlPack = useCallback(
    async (
      mode: 'camera_space_capsule' | 'camera_space_none' | 'full_pack' = 'camera_space_capsule'
    ) => {
      if (!viewportRef.current || exportBusy) return;
      setIsPlaying(false);
      setExportBusy(true);
      setExportProgress(10);
      setLastExportStatus(null);
      try {
        const cleanShotName =
          shotNameInput.trim() || `zion_${activePresetId}`;
        if (mode === 'camera_space_capsule' || mode === 'camera_space_none') {
          const proxy = mode === 'camera_space_none' ? 'none' : 'capsule';
          const res = await viewportRef.current.exportControlPack({
            fps: exportFps,
            passes: ['depth'],
            resolution: exportResolution,
            shotName: cleanShotName,
            promptText: cameraPromptText,
            outputDir: activeOutputDirAbs ?? undefined,
            exportFirstLastFrames: false,
            exportCameraJson: true,
            actorProxy: proxy,
          });
          await fetch('/api/agent/package-happywan-clip', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              shotName: cleanShotName,
              outputDir: activeOutputDirAbs ?? undefined,
              packMode: 'camera_space',
              controlPack: 'camera_space',
              actorProxy: proxy,
              videos: res.videos,
              cameraJsonPath: res.cameraJsonPath,
              promptText: cameraPromptText,
            }),
          });
          setLastExportStatus(
            `Camera & Space Pack exported (Depth [${proxy}] + CameraJSON + zion_clip.json · ${res.totalFrames}f)`
          );
        } else {
          const res = await viewportRef.current.exportControlPack({
            fps: exportFps,
            passes: ['clay', 'depth', 'skeleton', 'lineart'],
            resolution: exportResolution,
            shotName: cleanShotName,
            promptText: cameraPromptText,
            outputDir: activeOutputDirAbs ?? undefined,
            exportFirstLastFrames: true,
            exportCameraJson: true,
          });
          await saveSceneSidecarForMp4(res.videos.clay ?? null, cleanShotName);
          setLastExportStatus(
            `AI Control Pack exported (Clay+Depth+OpenPose+LineArt+PNGs+CameraJSON · ${res.totalFrames}f)`
          );
        }
      } catch (err) {
        setLastExportStatus(
          `Control Pack error: ${err instanceof Error ? err.message : String(err)}`
        );
      } finally {
        setExportBusy(false);
      }
    },
    [
      activeOutputDirAbs,
      activePresetId,
      cameraPromptText,
      exportBusy,
      exportFps,
      exportResolution,
      saveSceneSidecarForMp4,
      shotNameInput,
    ]
  );

  const applyQuickShot = useCallback(
    (preset: 'cu' | 'mcu' | 'low_hero' | 'ots' | 'wide') => {
      breakTimelineToManualFly();
      const subjectId =
        targetActorId ??
        (selectedNode?.type === 'actor' ? selectedNode.id : null) ??
        actorsList[0]?.id;
      const actor = actorsList.find((a) => a.id === subjectId);
      if (!actor || !controllerRef.current) return;

      const rotRad = THREE.MathUtils.degToRad(actor.rotationY);
      const front = new THREE.Vector3(Math.sin(rotRad), 0, Math.cos(rotRad));
      const actorRight = new THREE.Vector3(-Math.cos(rotRad), 0, Math.sin(rotRad));
      const focus = getActorFocusPoint(actor);

      const camPos = new THREE.Vector3();
      let mm = 50;
      let lockId: string | null = actor.id;

      if (preset === 'cu') {
        mm = 85;
        camPos.copy(focus).addScaledVector(front, 1.55).addScaledVector(actorRight, 0.14);
      } else if (preset === 'mcu') {
        mm = 50;
        camPos.copy(focus).addScaledVector(front, 1.85).addScaledVector(actorRight, -0.22);
      } else if (preset === 'low_hero') {
        mm = 24;
        camPos
          .set(actor.position[0], actor.position[1] + 0.62, actor.position[2])
          .addScaledVector(front, 1.65)
          .addScaledVector(actorRight, 0.35);
      } else if (preset === 'ots') {
        mm = 35;
        const other = actorsList.find((a) => a.id !== actor.id);
        camPos
          .copy(focus)
          .addScaledVector(front, -0.82)
          .addScaledVector(actorRight, 0.42);
        camPos.y += 0.06;
        lockId = other ? other.id : null;
      } else {
        mm = 24;
        camPos
          .copy(focus)
          .addScaledVector(front, 4.8)
          .addScaledVector(actorRight, 1.6);
        camPos.y += 0.65;
      }

      const aimPoint =
        lockId && actorsList.find((a) => a.id === lockId)
          ? getActorFocusPoint(actorsList.find((a) => a.id === lockId)!)
          : focus.clone().addScaledVector(front, 3.0);

      const diff = aimPoint.clone().sub(camPos);
      const yaw = THREE.MathUtils.radToDeg(Math.atan2(-diff.x, -diff.z));
      const pitch = THREE.MathUtils.radToDeg(
        Math.atan2(diff.y, Math.max(0.001, Math.hypot(diff.x, diff.z)))
      );

      const nextCam: CameraState = {
        position: [camPos.x, Math.max(0.2, camPos.y), camPos.z],
        yaw,
        pitch,
        roll: 0,
        focalLengthMm: mm,
        targetActorId: lockId,
      };
      setFocalMm(mm);
      setTargetActorId(lockId);
      controllerRef.current.snapTo(nextCam);
    },
    [actorsList, breakTimelineToManualFly, selectedNode, targetActorId]
  );

  const engagePointerLock = () => {
    const canvas = document.querySelector(
      '.canvas-host canvas'
    ) as HTMLCanvasElement | null;
    try {
      Promise.resolve(canvas?.requestPointerLock?.()).catch(() => {});
    } catch {
      // Fallback: Left-Drag / Right-Drag mouse-look works natively without pointer lock
    }
  };

  const selectedActor =
    selectedNode?.type === 'actor'
      ? actorsList.find((a) => a.id === selectedNode.id) ?? null
      : null;

  const selectedProp =
    selectedNode?.type === 'prop'
      ? propsList.find((p) => p.id === selectedNode.id) ?? null
      : null;

  const updateActor = (id: string, patch: Partial<StageActorNode>) => {
    setActorsList((prev) => prev.map((a) => (a.id === id ? { ...a, ...patch } : a)));
  };

  const addActor = () => {
    const idx = actorsList.length + 1;
    const tintValues = Object.values(ACTOR_TINTS);
    const newActor: StageActorNode = {
      id: `actor-${Date.now()}`,
      name: `Actor ${String.fromCharCode(64 + idx)}`,
      archetype: 'hero',
      pose: 'standing',
      prop: 'none',
      position: [(idx % 2 === 0 ? 1 : -1) * 0.9, 0, 0.8],
      rotationY: 0,
      tint: tintValues[(idx - 1) % tintValues.length],
    };
    setActorsList((prev) => [...prev, newActor]);
    setSelectedNode({ type: 'actor', id: newActor.id });
    setRightTab('cast');
  };

  const removeActor = (id: string) => {
    setActorsList((prev) => prev.filter((a) => a.id !== id));
    if (targetActorId === id) handleSetTargetLock(null);
    if (selectedNode?.id === id) setSelectedNode(null);
  };

  const addPrimitive = (kind: SpawnablePrimitive) => {
    const def = PRIMITIVE_DEFAULTS[kind];
    const newProp: StagePropNode = {
      id: `prop-${Date.now()}`,
      name: `${def.label} ${propsList.length + 1}`,
      kind,
      position: [0, def.y, -1.2],
      rotationY: 0,
      scale: [...def.scale],
      tint: customWallTint,
    };
    setPropsList((prev) => [...prev, newProp]);
    setSelectedNode({ type: 'prop', id: newProp.id });
    setRightTab('stage');
  };

  const updateProp = (id: string, patch: Partial<StagePropNode>) => {
    setPropsList((prev) => prev.map((p) => (p.id === id ? { ...p, ...patch } : p)));
  };

  const removeProp = (id: string) => {
    setPropsList((prev) => prev.filter((p) => p.id !== id));
    if (selectedNode?.id === id) setSelectedNode(null);
  };

  const handleGhostUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const url = URL.createObjectURL(file);
    setGhostImageUrl(url);
    setGhostVisible(true);
  };

  const lockedActorObj = targetActorId
    ? actorsList.find((a) => a.id === targetActorId) ?? null
    : null;

  const handleAgentOpenProject = useCallback(
    async (projectId: string, folderRelPath?: string) => {
      const loaded = await refreshActiveProjectTree(projectId);
      setActiveFolderRelPath(
        folderRelPath !== undefined
          ? folderRelPath
          : loaded.project.defaultFolderRelPath
      );
      setAspectRatio(loaded.project.aspectRatio);
      setShowProjectHub(false);
    },
    [refreshActiveProjectTree]
  );

  const { agentConnected, agentNote } = useAgentBridge({
    activePresetId,
    aspectRatio,
    lighting,
    atmosphere,
    lightsList,
    renderPass,
    viewMode,
    rig,
    photoStage,
    propsList,
    actorsList,
    crowdVariance,
    keyframes,
    dynamics,
    activeShotId,
    targetActorId,
    activeProjectId: activeProject?.id ?? null,
    activeProjectName: activeProject?.name ?? null,
    activeFolderRelPath,
    activeOutputDirAbs,
    onAgentOpenProject: handleAgentOpenProject,
    onAgentExportComplete: saveSceneSidecarForMp4,
    onAgentRefreshShelf: refreshProjectShelf,
    onAgentEnterStudio: () => setShowProjectHub(false),
    viewportRef,
    controllerRef,
    loadPreset,
    setActivePresetId,
    setAspectRatio,
    setLighting,
    setAtmosphere,
    setLightsList,
    setRenderPass,
    setViewMode,
    setRig,
    setPhotoStage,
    setPropsList,
    setActorsList,
    setCrowdVariance,
    setKeyframes,
    setDynamics,
    setActiveShotId,
    setSelectedKeyframeId,
    setTargetActorId,
    setFocalMm,
    setPlacementActorId,
    setIsPlaying,
    setTimelineActive,
    setCurrentTimeSec,
    setLastExportStatus,
  });

  const activeFolderLeaf = activeProject
    ? activeFolderRelPath
      ? activeFolderRelPath.split('/').pop() || activeFolderRelPath
      : 'Root'
    : null;

  const activeFolderTakesCount = useMemo(() => {
    if (!activeProject) return 0;
    return projectTakes.filter((t) => t.folderRelPath === activeFolderRelPath)
      .length;
  }, [activeFolderRelPath, activeProject, projectTakes]);

  return (
    <div className="zion-shell">
      {/* STARTUP PROJECT HUB OVERLAY */}
      {showProjectHub && (
        <ProjectHubScreen
          projects={projectsList}
          loading={projectsLoading}
          error={projectsError}
          workspaceMeta={workspaceMeta}
          onPickWorkspaceFolder={handlePickWorkspaceFolder}
          onSaveWorkspaceFolder={handleSaveWorkspaceFolder}
          onRevealWorkspaceRoot={handleRevealWorkspaceRoot}
          onCreateProject={handleCreateProject}
          onUpdateProject={handleUpdateProject}
          onDeleteProject={handleDeleteProject}
          onOpenProject={(proj) => void handleOpenProject(proj)}
          onRevealProjectInFinder={(id) => void handleRevealInFinder(id, '')}
          onEnterQuickSandbox={() => {
            setActiveProject(null);
            setProjectTree(null);
            setProjectTakes([]);
            setActiveFolderRelPath('');
            setShowProjectHub(false);
          }}
        />
      )}

      {/* NESTED FOLDER & VISUAL TAKE APPROVAL MANAGER MODAL */}
      {showExplorerModal && activeProject && projectTree && (
        <ProjectExplorerModal
          project={activeProject}
          rootTree={projectTree}
          takes={projectTakes}
          activeFolderRelPath={activeFolderRelPath}
          onSelectActiveFolder={(rel) => {
            setActiveFolderRelPath(rel);
            const leaf = (rel.split('/').pop() || 'SH').replace(/\s+/g, '');
            const countInFolder = projectTakes.filter(
              (t) => t.folderRelPath === rel
            ).length;
            setShotNameInput(
              `${leaf}_SH${String(countInFolder + 1).padStart(2, '0')}`
            );
          }}
          onCreateSubfolder={handleCreateSubfolder}
          onRenameFolder={handleRenameFolder}
          onTakeAction={handleTakeAction}
          onLoadTakeSceneInto3D={handleLoadTakeSceneInto3D}
          onRevealInFinder={(rel) =>
            void handleRevealInFinder(activeProject.id, rel)
          }
          onClose={() => setShowExplorerModal(false)}
        />
      )}

      {/* TOP BAR */}
      <header className="zion-topbar">
        <div className="brand-cluster">
          <button
            type="button"
            className="projects-back-btn"
            onClick={() => {
              void refreshProjectsList();
              setShowProjectHub(true);
            }}
            title="Switch or Create New Project"
          >
            <ArrowLeft size={13} /> Projects
          </button>

          <div
            className="brand-mark"
            title={
              activeProject
                ? 'Production Workspace (White App Icon)'
                : 'Test Environment / Quick 3D Sandbox (Black App Icon)'
            }
          >
            <img
              src={
                activeProject
                  ? '/icons/zion-icon-production-white.svg'
                  : '/icons/zion-icon-test-black.svg'
              }
              alt={activeProject ? 'Zion Production' : 'Zion Test Environment'}
              className="zion-brand-svg"
            />
          </div>
          <div>
            <div className="brand-title">
              ZION <span className="brand-tag">4.1.0</span>
              {agentConnected && (
                <span
                  className="agent-bridge-pill"
                  title="Claude / MCP / CLI Live Agent Bridge Ready on /api/agent/*"
                >
                  MCP LIVE
                </span>
              )}
            </div>
            <div className="brand-sub">
              {activeProject
                ? `${activeProject.name} (${activeProject.aspectRatio})`
                : 'Test Environment · 3D Sandbox'}
            </div>
          </div>

          {activeProject && (
            <button
              type="button"
              className="project-explorer-trigger"
              onClick={() => setShowExplorerModal(true)}
              title="Manage nested Episode / NOT GOOD folders & review generated takes"
            >
              <FolderOpen size={14} />
              <span>
                {activeFolderLeaf} ({activeFolderTakesCount} Takes)
              </span>
            </button>
          )}
        </div>

        {/* Standard Test Environment Switcher + Custom Image -> Clay Launcher */}
        <div className="topbar-presets" role="group" aria-label="Test Environments">
          <span className="section-micro-label">
            <Compass size={13} /> STAGE
          </span>
          <select
            className="stage-topbar-select"
            aria-label="Select 3D test stage"
            value={
              STAGE_PRESETS.some((p) => p.id === activePresetId)
                ? activePresetId
                : '__custom__'
            }
            onChange={(e) => {
              if (e.target.value !== '__custom__') {
                loadPreset(e.target.value);
              }
            }}
          >
            {STAGE_PRESETS.map((preset) => (
              <option key={preset.id} value={preset.id}>
                {preset.name}
              </option>
            ))}
            {!STAGE_PRESETS.some((p) => p.id === activePresetId) && (
              <option value="__custom__">Custom 3D Stage</option>
            )}
          </select>

          <button
            type="button"
            className={`pill-btn custom-stage-pill ${
              rightTab === 'project' || activePresetId === 'custom_project'
                ? 'active'
                : ''
            }`}
            onClick={() => setRightTab('project')}
            title="Upload your own Location Photo & Character Image/.GLB into a walkable 3D Stage"
          >
            <Sparkles size={12} /> Custom Location
          </button>
        </div>

        {/* Lighting & Ghost Match Reference */}
        <div className="topbar-actions">
          <div className="lighting-pills">
            <Sun size={13} className="muted-icon" />
            {LIGHTING_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={`mini-pill ${lighting === opt.id ? 'active' : ''}`}
                onClick={() => setLighting(opt.id)}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            style={{ display: 'none' }}
            onChange={handleGhostUpload}
          />
          {ghostImageUrl ? (
            <div className="ghost-controls">
              <button
                type="button"
                className="mini-pill"
                onClick={() => fileInputRef.current?.click()}
                title="Replace Ghost-Match reference image"
              >
                <ImagePlus size={12} /> Ghost
              </button>
              <button
                type="button"
                className={`mini-pill ${ghostVisible ? 'active' : ''}`}
                onClick={() => setGhostVisible((v) => !v)}
                title="Toggle Ghost Reference Overlay"
              >
                <Eye size={12} />
              </button>
              <input
                type="range"
                min={0.1}
                max={0.85}
                step={0.05}
                value={ghostOpacity}
                onChange={(e) => setGhostOpacity(parseFloat(e.target.value))}
                aria-label="Ghost overlay opacity"
                className="compact-slider"
              />
            </div>
          ) : (
            <button
              type="button"
              className="ghost-btn"
              onClick={() => fileInputRef.current?.click()}
              title="Load a still image as a viewfinder Ghost-Match overlay"
            >
              <ImagePlus size={14} />
              Ghost
            </button>
          )}

          <button
            type="button"
            className="icon-action-btn"
            onClick={() =>
              loadPreset(
                activePresetId === 'custom_project' ? 'courtyard' : activePresetId
              )
            }
            title="Reset stage & camera"
          >
            <RotateCcw size={14} />
            Reset
          </button>
        </div>
      </header>

      {/* MAIN 3-COLUMN WORKSPACE */}
      <div className="zion-body">
        {/* LEFT PANEL: CAMERA, LENS & RIG PHYSICS */}
        <aside className="zion-sidebar left-sidebar">
          <div className="panel-card highlight-card">
            <div className="card-header">
              <span>
                <Camera size={13} /> AAA FLIGHT OPERATOR
              </span>
              <span className={`live-dot ${telemetry.pointerLocked ? 'locked' : ''}`}>
                {telemetry.pointerLocked ? 'MOUSE LOCKED' : 'FREE CURSOR'}
              </span>
            </div>
            <button
              type="button"
              className={`fly-engage-btn ${telemetry.pointerLocked ? 'engaged' : ''}`}
              onClick={engagePointerLock}
            >
              <Maximize2 size={14} />
              {telemetry.pointerLocked
                ? 'Flying (Press ESC for UI)'
                : 'Engage AAA Mouse Flight (F)'}
            </button>
            <p className="micro-help">
              Fly with <strong>WASD / QE + Drag</strong>, press <strong>K</strong> to
              drop camera marks, and hit <strong>Play</strong>.
            </p>
          </div>

          {/* Aspect Ratio Gate */}
          <div className="panel-card">
            <div className="card-header">
              <span>
                <Layers size={13} /> SENSOR GATE &amp; GUIDES
              </span>
            </div>
            <div className="segmented-row">
              {(['9:16', '16:9', '2.39:1'] as AspectRatio[]).map((ratio) => (
                <button
                  key={ratio}
                  type="button"
                  className={`seg-btn ${aspectRatio === ratio ? 'active' : ''}`}
                  onClick={() => {
                    setAspectRatio(ratio);
                    if (ratio === '9:16') setShowSafeZone(true);
                  }}
                >
                  {ratio}
                </button>
              ))}
            </div>
            <div className="toggle-grid">
              <button
                type="button"
                className={`toggle-chip ${showThirds ? 'on' : ''}`}
                onClick={() => setShowThirds((v) => !v)}
              >
                <Crosshair size={12} /> Thirds
              </button>
              <button
                type="button"
                className={`toggle-chip ${showSafeZone ? 'on' : ''}`}
                onClick={() => setShowSafeZone((v) => !v)}
              >
                <Maximize2 size={12} /> Safe Zone
              </button>
              <button
                type="button"
                className={`toggle-chip ${showGrid ? 'on' : ''}`}
                onClick={() => setShowGrid((v) => !v)}
              >
                <Grid size={12} /> 1m Grid
              </button>
              <button
                type="button"
                className={`toggle-chip ${showEyelines ? 'on' : ''}`}
                onClick={() => setShowEyelines((v) => !v)}
              >
                <Eye size={12} /> Eyelines
              </button>
              <button
                type="button"
                className={`toggle-chip span-2 ${showPathInShotView ? 'on' : ''}`}
                onClick={() => setShowPathInShotView((v) => !v)}
                title="Show 3D spline & camera frustums inside Shot Cam while paused"
              >
                <GitBranch size={12} /> Show 3D Path in Shot View
              </button>
            </div>
          </div>

          {/* 35mm Prime Lenses */}
          <div className="panel-card">
            <div className="card-header">
              <span>
                <Aperture size={13} /> 35MM FULL-FRAME OPTICS
              </span>
              <span className="amber-readout">{telemetry.focalLengthMm}mm</span>
            </div>
            <div className="prime-grid">
              {PRIME_LENSES.map((mm, idx) => (
                <button
                  key={mm}
                  type="button"
                  className={`prime-btn ${Math.abs(focalMm - mm) <= 1 ? 'active' : ''}`}
                  onClick={() => handleSetFocal(mm)}
                  title={`Hotkey ${idx + 1}`}
                >
                  <span>{mm}mm</span>
                  <small>[{idx + 1}]</small>
                </button>
              ))}
            </div>
            <div className="slider-field">
              <label htmlFor="focal-slider">
                <span>Zoom Focal Length</span>
                <span>FOV {telemetry.fovDeg}°</span>
              </label>
              <input
                id="focal-slider"
                type="range"
                min={14}
                max={200}
                step={1}
                value={focalMm}
                onChange={(e) => handleSetFocal(Number(e.target.value))}
              />
            </div>
          </div>

          {/* Stabilization & Rig Physics */}
          <div className="panel-card">
            <div className="card-header">
              <span>
                <Sliders size={13} /> STABILIZATION &amp; RIG FEEL
              </span>
            </div>
            <div className="rig-grid">
              {RIG_MODES.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  className={`rig-btn ${rig.mode === m.id ? 'active' : ''}`}
                  onClick={() => setRig((prev) => ({ ...prev, mode: m.id }))}
                >
                  {m.short}
                </button>
              ))}
            </div>
            <div className="rig-caption">{getRigLabel(rig.mode)}</div>

            <div className="slider-field">
              <label htmlFor="speed-slider">
                <span>Operator Speed</span>
                <span>{rig.moveSpeed.toFixed(1)} m/s</span>
              </label>
              <input
                id="speed-slider"
                type="range"
                min={0.8}
                max={10}
                step={0.2}
                value={rig.moveSpeed}
                onChange={(e) =>
                  setRig((prev) => ({ ...prev, moveSpeed: Number(e.target.value) }))
                }
              />
            </div>

            <div className="slider-field">
              <label htmlFor="damping-slider">
                <span>Rig Mass / Inertia</span>
                <span>{rig.damping.toFixed(2)}x</span>
              </label>
              <input
                id="damping-slider"
                type="range"
                min={0.4}
                max={2.4}
                step={0.1}
                value={rig.damping}
                onChange={(e) =>
                  setRig((prev) => ({ ...prev, damping: Number(e.target.value) }))
                }
              />
            </div>

            <div className="slider-field">
              <label htmlFor="shake-slider">
                <span>Breath &amp; Handheld Drift</span>
                <span>{Math.round(rig.handheldIntensity * 100)}%</span>
              </label>
              <input
                id="shake-slider"
                type="range"
                min={0}
                max={2}
                step={0.1}
                value={rig.handheldIntensity}
                onChange={(e) =>
                  setRig((prev) => ({
                    ...prev,
                    handheldIntensity: Number(e.target.value),
                  }))
                }
              />
            </div>
          </div>

          {/* Subject Target Lock & 1-Click Shot Setups */}
          <div className="panel-card">
            <div className="card-header">
              <span>
                {targetActorId ? <Lock size={13} /> : <Unlock size={13} />} SUBJECT LOCK
                &amp; FRAMING
              </span>
              <span className="kbd-hint">[T]</span>
            </div>

            <select
              className="studio-select"
              value={targetActorId ?? ''}
              onChange={(e) => handleSetTargetLock(e.target.value || null)}
              aria-label="Subject Target Lock"
            >
              <option value="">Free Camera Aim (Unlocked)</option>
              {actorsList.map((a) => (
                <option key={a.id} value={a.id}>
                  Lock Aim → {a.name}
                </option>
              ))}
            </select>

            <div className="shot-preset-grid">
              <button type="button" onClick={() => applyQuickShot('cu')}>
                CU 85mm
              </button>
              <button type="button" onClick={() => applyQuickShot('mcu')}>
                MCU 50mm
              </button>
              <button type="button" onClick={() => applyQuickShot('low_hero')}>
                Hero Low 24
              </button>
              <button type="button" onClick={() => applyQuickShot('ots')}>
                OTS 35mm
              </button>
              <button
                type="button"
                className="span-2"
                onClick={() => applyQuickShot('wide')}
              >
                Master Wide 24mm
              </button>
            </div>
          </div>
        </aside>

        {/* CENTER MONITOR BAY */}
        <main className="zion-center">
          <div className="telemetry-bar">
            <div className="tele-group">
              <span className="tele-chip accent">
                {telemetry.focalLengthMm}mm · {aspectRatio}
              </span>
              <span className="tele-chip">{telemetry.shotSize}</span>
              <span className="tele-chip">{telemetry.angleLabel}</span>
              {telemetry.distanceToSubject !== null && (
                <span className="tele-chip muted">
                  DIST {telemetry.distanceToSubject.toFixed(2)}m
                </span>
              )}
            </div>

            <div className="tele-group">
              <div className="view-switch-pills">
                <button
                  type="button"
                  className={`view-pill ${viewMode === 'shot' ? 'active' : ''}`}
                  onClick={() => setViewMode('shot')}
                >
                  Shot Cam
                </button>
                <button
                  type="button"
                  className={`view-pill ${viewMode === 'director' ? 'active' : ''}`}
                  onClick={() => setViewMode('director')}
                >
                  3D Path [V]
                </button>
              </div>

              <div className="view-switch-pills">
                {(
                  [
                    ['clay', 'Clay'],
                    ['depth', 'Depth'],
                    ['skeleton', 'OpenPose'],
                    ['lineart', 'LineArt'],
                    ['normal', 'Normal'],
                  ] as const
                ).map(([passId, passLabel]) => (
                  <button
                    key={passId}
                    type="button"
                    className={`view-pill ${renderPass === passId ? 'active' : ''}`}
                    onClick={() => setRenderPass(passId)}
                    title={`Switch live viewfinder & export to ${passLabel} pass`}
                  >
                    {passLabel}
                  </button>
                ))}
              </div>

              {lockedActorObj && !timelineActive && (
                <button
                  type="button"
                  className="tele-lock-pill"
                  onClick={() => handleSetTargetLock(null)}
                  title="Click or press T to release Target Lock"
                >
                  <Lock size={11} /> {lockedActorObj.name}
                </button>
              )}
              <span className="tele-coords">
                ({telemetry.position[0].toFixed(1)}, {telemetry.position[1].toFixed(1)},{' '}
                {telemetry.position[2].toFixed(1)})
              </span>
            </div>
          </div>

          {/* Live AI Director Toast Banner */}
          {agentNote && (
            <div className="agent-director-toast" role="status">
              <Sparkles size={13} />
              <span>{agentNote}</span>
            </div>
          )}

          <ZionViewport
            ref={viewportRef}
            isSuspended={showProjectHub || showExplorerModal}
            aspectRatio={aspectRatio}
            lighting={lighting}
            atmosphere={atmosphere}
            lightsList={lightsList}
            renderPass={renderPass}
            viewMode={viewMode}
            showPathInShotView={showPathInShotView}
            photoStage={photoStage}
            placementActorId={placementActorId}
            placementIntent={placementIntent}
            onPlaceActorAtPoint={handlePlaceActorAtPoint}
            onExitPlacementMode={() => setPlacementActorId(null)}
            propsList={propsList}
            actorsList={actorsList}
            crowdVariance={crowdVariance}
            keyframes={keyframes}
            dynamics={dynamics}
            selectedKeyframeId={selectedKeyframeId}
            timelineActive={timelineActive}
            isPlaying={isPlaying}
            loopPlayback={loopPlayback}
            timelineTimeSec={currentTimeSec}
            onTimelineTimeSync={setCurrentTimeSec}
            onPlaybackComplete={() => setIsPlaying(false)}
            selectedNode={selectedNode}
            onSelectNode={(node) => {
              setSelectedNode(node);
              if (node?.type === 'actor' && rightTab !== 'project') setRightTab('cast');
              if (node?.type === 'prop' && rightTab !== 'project') setRightTab('stage');
            }}
            rig={rig}
            showGrid={showGrid}
            showThirds={showThirds}
            showSafeZone={showSafeZone}
            showEyelines={showEyelines}
            ghostImageUrl={ghostImageUrl}
            ghostOpacity={ghostOpacity}
            ghostVisible={ghostVisible}
            controllerRef={controllerRef}
            initialCamera={initial.camera}
            onTelemetry={setTelemetry}
            onFocalChangeSync={setFocalMm}
            onToggleTargetLock={handleToggleTargetLock}
            onQuickAddMarkHotkey={handleAddMark}
            onTogglePlayHotkey={handleTogglePlay}
            onToggleViewModeHotkey={() =>
              setViewMode((m) => (m === 'shot' ? 'director' : 'shot'))
            }
            onBreakTimelineToManualFly={breakTimelineToManualFly}
          />

          <TimelineChoreographer
            keyframes={keyframes}
            actorMotionDurationSec={actorMotionDurationSec}
            selectedKeyframeId={selectedKeyframeId}
            activeShotId={activeShotId}
            autoMatchRig={autoMatchRig}
            isPlaying={isPlaying}
            loopPlayback={loopPlayback}
            currentTimeSec={currentTimeSec}
            exportFps={exportFps}
            exportResolution={exportResolution}
            activePass={renderPass}
            shotNameInput={shotNameInput}
            activeFolderLabel={
              activeProject
                ? `${activeFolderLeaf} (${projectTakes.length})`
                : null
            }
            exportBusy={exportBusy}
            exportProgress={exportProgress}
            lastExportStatus={lastExportStatus}
            cameraPromptText={cameraPromptText}
            onChangeShotName={setShotNameInput}
            onOpenFolderPicker={
              activeProject ? () => setShowExplorerModal(true) : undefined
            }
            onAddMark={handleAddMark}
            onSelectMark={handleSelectMark}
            onUpdateMarkFields={handleUpdateMarkFields}
            onReframeMarkToCurrentCamera={handleReframeMarkToCurrentCamera}
            onDeleteMark={handleDeleteMark}
            onClearMarks={handleClearMarks}
            onApplyCatalogShot={handleApplyCatalogShot}
            onToggleAutoMatchRig={() => setAutoMatchRig((v) => !v)}
            onTogglePlay={handleTogglePlay}
            onToggleLoop={() => setLoopPlayback((v) => !v)}
            onSeek={handleSeek}
            onSetExportFps={setExportFps}
            onSetExportResolution={setExportResolution}
            onExportMp4={handleExportMp4}
            onExportControlPack={handleExportControlPack}
          />

          <footer className="shortcut-dock">
            <div className="key-group">
              <kbd>W A S D</kbd> <span>Move</span>
            </div>
            <div className="key-group">
              <kbd>E</kbd> <kbd>Q</kbd> <span>Boom</span>
            </div>
            <div className="key-group">
              <kbd>Drag</kbd> / <kbd>F</kbd> <span>Look</span>
            </div>
            <div className="key-group">
              <kbd>K</kbd> <span>Drop Mark</span>
            </div>
            <div className="key-group">
              <kbd>Space</kbd> <span>Play Shot</span>
            </div>
            <div className="key-group">
              <kbd>V</kbd> <span>3D Path View</span>
            </div>
            <div className="key-group">
              <kbd>1–6</kbd> <span>Primes</span>
            </div>
            <div className="key-group">
              <kbd>Z</kbd> <kbd>X</kbd> <kbd>R</kbd> <span>Dutch / Level</span>
            </div>
            <div className="key-group">
              <kbd>T</kbd> <span>Subject Lock</span>
            </div>
          </footer>
        </main>

        {/* RIGHT PANEL: CAST, MODULAR SET & PROJECT IMAGE->CLAY STUDIO */}
        <aside className="zion-sidebar right-sidebar">
          <div className="tab-header three-tabs">
            <button
              type="button"
              className={`tab-btn ${rightTab === 'cast' ? 'active' : ''}`}
              onClick={() => setRightTab('cast')}
            >
              <Users size={12} /> Cast ({actorsList.length})
            </button>
            <button
              type="button"
              className={`tab-btn ${rightTab === 'stage' ? 'active' : ''}`}
              onClick={() => setRightTab('stage')}
            >
              <Box size={12} /> Set ({propsList.length})
            </button>
            <button
              type="button"
              className={`tab-btn ${rightTab === 'project' ? 'active' : ''}`}
              onClick={() => setRightTab('project')}
            >
              <Sparkles size={12} /> Custom
            </button>
          </div>

          {rightTab === 'project' ? (
            <ProjectImageBuilder
              activeProjectName={activeProject?.name ?? null}
              shelfLocations={shelfLocations}
              shelfCast={shelfCast}
              onLoadShelfLocation={handleLoadShelfLocation}
              onSpawnShelfCast={handleSpawnShelfCast}
              onRemoveShelfAsset={handleRemoveShelfAsset}
              onOpenShelfInFinder={
                activeProject
                  ? () =>
                      void handleRevealInFinder(
                        activeProject.id,
                        '01_Locations_&_Cast'
                      )
                  : undefined
              }
              envThumbUrl={envThumbUrl}
              photoStage={photoStage}
              actorsList={actorsList}
              selectedActor={selectedActor}
              placementActorId={placementActorId}
              placementIntent={placementIntent}
              busyMessage={builderBusy}
              statusMessage={builderStatus}
              onUploadEnvironmentFile={handleUploadEnvironmentFile}
              onAddNewCharacterFile={handleAddNewCharacterFile}
              onUploadGlbFile={handleUploadGlbFile}
              onUpdatePhotoStage={(patch) =>
                setPhotoStage((prev) => (prev ? { ...prev, ...patch } : prev))
              }
              onSelectActorId={(id) => {
                setSelectedNode({ type: 'actor', id });
              }}
              onTogglePlacementMode={handleTogglePlaceActorMode}
              onToggleWaypointMode={handleToggleWaypointActorMode}
              onPreviewWalk={handlePreviewActorWalk}
              onUpdateActor={updateActor}
              onDeleteActor={(id) => {
                if (placementActorId === id) setPlacementActorId(null);
                removeActor(id);
              }}
              onLockStartMarkToReference={handleLockStartMarkToReference}
              onLoadDemoReferencePair={handleLoadDemoReferencePair}
              onSaveProjectJson={handleSaveProjectJson}
              onLoadProjectJson={handleLoadProjectJson}
            />
          ) : rightTab === 'cast' ? (
            <>
              <div className="panel-card">
                <div className="card-header">
                  <span>CLAY CAST</span>
                  <button type="button" className="mini-action-btn" onClick={addActor}>
                    <UserPlus size={12} /> Add Actor
                  </button>
                </div>
                <div className="entity-list">
                  {actorsList.map((actor) => {
                    const isSel =
                      selectedNode?.type === 'actor' && selectedNode.id === actor.id;
                    const isLocked = targetActorId === actor.id;
                    return (
                      <div
                        key={actor.id}
                        className={`entity-row ${isSel ? 'selected' : ''}`}
                        onClick={() => setSelectedNode({ type: 'actor', id: actor.id })}
                      >
                        <span
                          className="tint-dot"
                          style={{ backgroundColor: actor.tint }}
                        />
                        <div className="entity-meta">
                          <strong>{actor.name}</strong>
                          <small>
                            {actor.renderMode === 'silhouette'
                              ? '3D Image Figurine'
                              : actor.renderMode === 'glb'
                              ? '3D .GLB Clay'
                              : `${actor.archetype} · ${actor.pose.replace('_', ' ')}`}
                          </small>
                        </div>
                        <button
                          type="button"
                          className={`lock-icon-btn ${isLocked ? 'locked' : ''}`}
                          title={
                            isLocked ? 'Unlock camera aim' : 'Lock camera aim to actor'
                          }
                          onClick={(e) => {
                            e.stopPropagation();
                            handleSetTargetLock(isLocked ? null : actor.id);
                          }}
                        >
                          {isLocked ? <Lock size={12} /> : <Crosshair size={12} />}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>

              {selectedActor ? (
                <div className="panel-card">
                  <div className="card-header">
                    <span>ACTOR INSPECTOR</span>
                    <button
                      type="button"
                      className="danger-icon-btn"
                      onClick={() => removeActor(selectedActor.id)}
                      title="Remove actor"
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>

                  <button
                    type="button"
                    className={`place-stage-btn ${
                      placementActorId === selectedActor.id &&
                      placementIntent === 'place'
                        ? 'active'
                        : ''
                    }`}
                    onClick={() => handleTogglePlaceActorMode(selectedActor.id)}
                  >
                    <Crosshair size={13} />
                    {placementActorId === selectedActor.id &&
                    placementIntent === 'place'
                      ? 'Click Stage Spot... (Done)'
                      : 'Click 3D Stage to Place Here'}
                  </button>

                  {/* Render Mode Switch when Actor has Custom Image or .GLB */}
                  {(selectedActor.photoCutoutUrl ||
                    selectedActor.silhouetteCutoutUrl ||
                    selectedActor.glbUrl) && (
                    <div className="segmented-row">
                      {selectedActor.photoCutoutUrl && (
                        <button
                          type="button"
                          className={`seg-btn ${
                            selectedActor.renderMode === 'cutout' ? 'active' : ''
                          }`}
                          onClick={() =>
                            updateActor(selectedActor.id, {
                              renderMode: 'cutout' as ActorRenderMode,
                            })
                          }
                        >
                          Photo Cutout
                        </button>
                      )}
                      {selectedActor.silhouetteCutoutUrl && (
                        <button
                          type="button"
                          className={`seg-btn ${
                            selectedActor.renderMode === 'silhouette' ? 'active' : ''
                          }`}
                          onClick={() =>
                            updateActor(selectedActor.id, {
                              renderMode: 'silhouette' as ActorRenderMode,
                            })
                          }
                        >
                          Clay Cutout
                        </button>
                      )}
                      <button
                        type="button"
                        className={`seg-btn ${
                          (selectedActor.renderMode ?? 'mannequin') === 'mannequin'
                            ? 'active'
                            : ''
                        }`}
                        onClick={() =>
                          updateActor(selectedActor.id, {
                            renderMode: 'mannequin' as ActorRenderMode,
                          })
                        }
                      >
                        3D Rig
                      </button>
                      {selectedActor.glbUrl && (
                        <button
                          type="button"
                          className={`seg-btn ${
                            selectedActor.renderMode === 'glb' ? 'active' : ''
                          }`}
                          onClick={() =>
                            updateActor(selectedActor.id, {
                              renderMode: 'glb' as ActorRenderMode,
                            })
                          }
                        >
                          .GLB Mesh
                        </button>
                      )}
                    </div>
                  )}

                  <div className="form-row">
                    <label htmlFor="actor-name">Label</label>
                    <input
                      id="actor-name"
                      type="text"
                      className="studio-input"
                      value={selectedActor.name}
                      onChange={(e) =>
                        updateActor(selectedActor.id, { name: e.target.value })
                      }
                    />
                  </div>

                  <div className="slider-field">
                    <label>
                      <span>Exact Height</span>
                      <span>
                        {(selectedActor.heightMeters ?? 1.8).toFixed(2)}m
                      </span>
                    </label>
                    <input
                      type="range"
                      min={1.1}
                      max={2.45}
                      step={0.02}
                      value={selectedActor.heightMeters ?? 1.8}
                      onChange={(e) =>
                        updateActor(selectedActor.id, {
                          heightMeters: Number(e.target.value),
                        })
                      }
                    />
                  </div>

                  {(selectedActor.renderMode ?? 'mannequin') === 'mannequin' && (
                    <>
                      <div className="form-row">
                        <label htmlFor="actor-arch">Archetype Build</label>
                        <select
                          id="actor-arch"
                          className="studio-select"
                          value={selectedActor.archetype}
                          onChange={(e) =>
                            updateActor(selectedActor.id, {
                              archetype: e.target.value as CharacterArchetype,
                            })
                          }
                        >
                          <option value="hero">Hero Adult</option>
                          <option value="costar">Co-Star Adult</option>
                          <option value="guard">Heavy / Guard</option>
                          <option value="youth">Youth / Child</option>
                        </select>
                      </div>

                      <div className="form-row">
                        <label htmlFor="actor-pose">Pose Preset</label>
                        <select
                          id="actor-pose"
                          className="studio-select"
                          value={selectedActor.pose}
                          onChange={(e) =>
                            updateActor(selectedActor.id, {
                              pose: e.target.value as CharacterPose,
                            })
                          }
                        >
                          <option value="standing">Standing Neutral</option>
                          <option value="walking">Walking Stride</option>
                          <option value="running">Running Sprint</option>
                          <option value="seated">Seated Conversation</option>
                          <option value="action">Action / Combat Stance</option>
                          <option value="draw_weapon">Draw Weapon</option>
                          <option value="strike_lunge">Strike / Lunge</option>
                          <option value="defend_block">Defend / Block</option>
                          <option value="recoil_hit">Recoil / Impact Hit</option>
                          <option value="point_forward">Point / Command</option>
                          <option value="crouch_stealth">Crouch / Stealth</option>
                          <option value="hands_raised">Hands Raised</option>
                          <option value="kick">Martial Kick</option>
                          <option value="throw">Hurl / Throw Weapon</option>
                          <option value="leap_airborne">Airborne Leap</option>
                          <option value="roar_chant">Power Roar / Chant</option>
                          <option value="fall_back">Knockdown (Fall Back)</option>
                          <option value="fall_prone">Collapsed Prone</option>
                          <option value="kneeling">Kneeling Dramatic</option>
                          <option value="looking_up">Looking Up (Scale)</option>
                        </select>
                      </div>

                      <div className="form-row">
                        <label htmlFor="actor-prop">Held Prop</label>
                        <select
                          id="actor-prop"
                          className="studio-select"
                          value={selectedActor.prop}
                          onChange={(e) =>
                            updateActor(selectedActor.id, {
                              prop: e.target.value as PropAttachment,
                            })
                          }
                        >
                          <option value="none">None</option>
                          <option value="staff">Staff / Spear</option>
                          <option value="sword">Sword Blade</option>
                          <option value="shield">Round Shield</option>
                          <option value="torch">Lit Torch</option>
                        </select>
                      </div>
                    </>
                  )}

                  <div className="swatch-row">
                    <span>Clay ID Tint</span>
                    <div className="swatches">
                      {Object.entries(ACTOR_TINTS).map(([key, hex]) => (
                        <button
                          key={key}
                          type="button"
                          className={`swatch-btn ${selectedActor.tint === hex ? 'active' : ''}`}
                          style={{ backgroundColor: hex }}
                          onClick={() => updateActor(selectedActor.id, { tint: hex })}
                          aria-label={`Set tint ${key}`}
                        />
                      ))}
                    </div>
                  </div>

                  <div className="slider-field">
                    <label>
                      <span>Stage X</span>
                      <span>{selectedActor.position[0].toFixed(2)}m</span>
                    </label>
                    <input
                      type="range"
                      min={-10}
                      max={10}
                      step={0.05}
                      value={selectedActor.position[0]}
                      onChange={(e) =>
                        updateActor(selectedActor.id, {
                          position: [
                            Number(e.target.value),
                            selectedActor.position[1],
                            selectedActor.position[2],
                          ],
                        })
                      }
                    />
                  </div>

                  <div className="slider-field">
                    <label>
                      <span>Elevation Y</span>
                      <span>{selectedActor.position[1].toFixed(2)}m</span>
                    </label>
                    <input
                      type="range"
                      min={0}
                      max={4}
                      step={0.05}
                      value={selectedActor.position[1]}
                      onChange={(e) =>
                        updateActor(selectedActor.id, {
                          position: [
                            selectedActor.position[0],
                            Number(e.target.value),
                            selectedActor.position[2],
                          ],
                        })
                      }
                    />
                  </div>

                  <div className="slider-field">
                    <label>
                      <span>Stage Z</span>
                      <span>{selectedActor.position[2].toFixed(2)}m</span>
                    </label>
                    <input
                      type="range"
                      min={-14}
                      max={10}
                      step={0.05}
                      value={selectedActor.position[2]}
                      onChange={(e) =>
                        updateActor(selectedActor.id, {
                          position: [
                            selectedActor.position[0],
                            selectedActor.position[1],
                            Number(e.target.value),
                          ],
                        })
                      }
                    />
                  </div>

                  <div className="slider-field">
                    <label>
                      <span>Facing Yaw</span>
                      <span>{selectedActor.rotationY}°</span>
                    </label>
                    <input
                      type="range"
                      min={-180}
                      max={180}
                      step={1}
                      value={selectedActor.rotationY}
                      onChange={(e) =>
                        updateActor(selectedActor.id, {
                          rotationY: Number(e.target.value),
                        })
                      }
                    />
                  </div>

                  <ActorMotionInspector
                    actor={selectedActor}
                    isPickingWaypoint={
                      placementActorId === selectedActor.id &&
                      placementIntent === 'waypoint'
                    }
                    onTogglePickWaypoint={handleToggleWaypointActorMode}
                    onUpdateActor={updateActor}
                    onPreviewWalk={handlePreviewActorWalk}
                  />
                </div>
              ) : (
                <div className="panel-card empty-hint">
                  Click any character in the 3D viewport or list above to pose, re-scale,
                  or equip props.
                </div>
              )}
            </>
          ) : (
            <>
              <div className="panel-card">
                <div className="card-header">
                  <span>SPAWN MODULAR CLAY PROP</span>
                </div>
                <div className="spawn-grid">
                  {(Object.keys(PRIMITIVE_DEFAULTS) as SpawnablePrimitive[]).map(
                    (kind) => (
                      <button
                        key={kind}
                        type="button"
                        className="spawn-btn"
                        onClick={() => addPrimitive(kind)}
                      >
                        <Plus size={11} /> {PRIMITIVE_DEFAULTS[kind].label}
                      </button>
                    )
                  )}
                </div>
              </div>

              <div className="panel-card">
                <div className="card-header">
                  <span>SET ARCHITECTURE ({propsList.length})</span>
                </div>
                <div className="entity-list compact-list">
                  {propsList.map((prop) => {
                    const isSel =
                      selectedNode?.type === 'prop' && selectedNode.id === prop.id;
                    return (
                      <div
                        key={prop.id}
                        className={`entity-row ${isSel ? 'selected' : ''}`}
                        onClick={() => setSelectedNode({ type: 'prop', id: prop.id })}
                      >
                        <Box size={12} className="muted-icon" />
                        <div className="entity-meta">
                          <strong>{prop.name}</strong>
                          <small>{prop.kind}</small>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {selectedProp && (
                <div className="panel-card">
                  <div className="card-header">
                    <span>PROP: {selectedProp.name}</span>
                    <button
                      type="button"
                      className="danger-icon-btn"
                      onClick={() => removeProp(selectedProp.id)}
                      title="Delete prop"
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>

                  <div className="slider-field">
                    <label>
                      <span>Position X / Y / Z</span>
                      <span>
                        {selectedProp.position.map((n) => n.toFixed(1)).join(', ')}m
                      </span>
                    </label>
                    <input
                      type="range"
                      min={-12}
                      max={12}
                      step={0.1}
                      value={selectedProp.position[0]}
                      onChange={(e) =>
                        updateProp(selectedProp.id, {
                          position: [
                            Number(e.target.value),
                            selectedProp.position[1],
                            selectedProp.position[2],
                          ],
                        })
                      }
                    />
                    <input
                      type="range"
                      min={0}
                      max={8}
                      step={0.05}
                      value={selectedProp.position[1]}
                      onChange={(e) =>
                        updateProp(selectedProp.id, {
                          position: [
                            selectedProp.position[0],
                            Number(e.target.value),
                            selectedProp.position[2],
                          ],
                        })
                      }
                    />
                    <input
                      type="range"
                      min={-18}
                      max={12}
                      step={0.1}
                      value={selectedProp.position[2]}
                      onChange={(e) =>
                        updateProp(selectedProp.id, {
                          position: [
                            selectedProp.position[0],
                            selectedProp.position[1],
                            Number(e.target.value),
                          ],
                        })
                      }
                    />
                  </div>

                  <div className="slider-field">
                    <label>
                      <span>Rotation Yaw</span>
                      <span>{selectedProp.rotationY}°</span>
                    </label>
                    <input
                      type="range"
                      min={-180}
                      max={180}
                      step={5}
                      value={selectedProp.rotationY}
                      onChange={(e) =>
                        updateProp(selectedProp.id, {
                          rotationY: Number(e.target.value),
                        })
                      }
                    />
                  </div>

                  <div className="slider-field">
                    <label>
                      <span>Scale W / H / D</span>
                      <span>
                        {selectedProp.scale.map((n) => n.toFixed(1)).join(' × ')}
                      </span>
                    </label>
                    <input
                      type="range"
                      min={0.3}
                      max={12}
                      step={0.1}
                      value={selectedProp.scale[0]}
                      onChange={(e) =>
                        updateProp(selectedProp.id, {
                          scale: [
                            Number(e.target.value),
                            selectedProp.scale[1],
                            selectedProp.scale[2],
                          ],
                        })
                      }
                    />
                    <input
                      type="range"
                      min={0.3}
                      max={14}
                      step={0.1}
                      value={selectedProp.scale[1]}
                      onChange={(e) =>
                        updateProp(selectedProp.id, {
                          scale: [
                            selectedProp.scale[0],
                            Number(e.target.value),
                            selectedProp.scale[2],
                          ],
                        })
                      }
                    />
                    <input
                      type="range"
                      min={0.2}
                      max={12}
                      step={0.1}
                      value={selectedProp.scale[2]}
                      onChange={(e) =>
                        updateProp(selectedProp.id, {
                          scale: [
                            selectedProp.scale[0],
                            selectedProp.scale[1],
                            Number(e.target.value),
                          ],
                        })
                      }
                    />
                  </div>
                </div>
              )}
            </>
          )}
        </aside>
      </div>
    </div>
  );
};
