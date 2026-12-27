import type {
  ActorProxyMode,
  AspectRatio,
  ControlPackId,
  PhotoStageConfig,
  ShotGuidanceLevel,
  StabilizationMode,
  ZionProjectFile,
} from './stage';

export type ProjectTemplateKind = 'microdrama' | 'film' | 'blank';

export type TakeApprovalStatus = 'unreviewed' | 'approved' | 'not_good';

export type ShotAuthorKind = 'agent' | 'human';

export interface ProjectSummary {
  id: string; // folder slug under projects/
  name: string;
  description: string;
  aspectRatio: AspectRatio;
  template: ProjectTemplateKind;
  rootAbsPath: string;
  defaultFolderRelPath: string;
  createdAt: string;
  updatedAt: string;
  folderCount: number;
  takeCount: number;
  approvedCount?: number;
  outtakeCount?: number;
  latestTakeMediaUrl?: string | null;
  latestTakeName?: string | null;
  schemaVersion?: string;
  readOnly?: boolean;
  readOnlyReason?: string | null;
}

export interface ProjectFolderNode {
  name: string;
  relPath: string; // "" for project root, e.g. "02_Episodes/Episode 01"
  absPath: string;
  isNotGood: boolean;
  directTakeCount: number;
  totalTakeCount: number;
  looseLegacyFileCount?: number;
  children: ProjectFolderNode[];
}

export interface ProjectShotPassVideo {
  pass: 'clay' | 'depth' | 'normal' | 'lineart' | 'skeleton' | 'unknown';
  mp4RelPath: string;
  mediaUrl: string;
  sizeBytes: number;
}

export interface ProjectTakeItem {
  id: string; // mp4RelPath or sceneRelPath for 3D-only drafts
  baseName: string; // filename without .mp4 or shot slug
  displayName: string;
  shotName?: string;
  isShotPackage?: boolean;
  shotPackageRelPath?: string | null;
  hasVideo?: boolean;
  pass: 'clay' | 'depth' | 'normal' | 'lineart' | 'skeleton' | 'unknown';
  availablePasses?: ProjectShotPassVideo[];
  fps: number | null;
  folderRelPath: string;
  mp4RelPath: string;
  mp4AbsPath: string;
  mediaUrl: string;
  promptRelPath: string | null;
  promptText: string | null;
  sceneRelPath: string | null;
  hasSceneSidecar: boolean;
  revision?: number;
  revisionsCount?: number;
  lastEditedBy?: ShotAuthorKind;
  guidance?: ShotGuidanceLevel;
  actorProxy?: ActorProxyMode;
  controlPack?: string | null;
  lensSummary?: string | null;
  lightsCount?: number;
  durationSec?: number | null;
  status: TakeApprovalStatus;
  sizeBytes: number;
  createdAt: string;
  updatedAt?: string;
}

export interface ProjectShotRevisionSummary {
  revisionId: string;
  revision: number;
  author: ShotAuthorKind;
  savedAt: string;
  hasArchivedVideos: boolean;
}

export interface ProjectTreeResponse {
  project: ProjectSummary;
  rootTree: ProjectFolderNode;
  takes: ProjectTakeItem[];
}

export interface SavedShotRigSettings {
  mode: StabilizationMode;
  moveSpeed: number;
  lookSensitivity: number;
  damping: number;
  handheldIntensity: number;
}

export interface SavedShotSceneSidecar extends ZionProjectFile {
  savedAt: string;
  shotName: string;
  activeShotId: string | null;
  activePresetId?: string;
  photoStage?: PhotoStageConfig | null;
  rig?: SavedShotRigSettings;
  actorProxy?: ActorProxyMode;
  controlPack?: ControlPackId | string;
  generationPrompt?: string;
  negativePrompt?: string;
  referenceImages?: string[];
  exportFps?: 24 | 30;
  exportResolution?: '720p' | '1080p';
  revision?: number;
  lastEditedBy?: ShotAuthorKind;
}

export interface ProjectShelfLocationAsset {
  id: string; // relPath
  name: string;
  relPath: string;
  mediaUrl: string;
  lookMode?: 'photo' | 'clay';
  depthStrength?: number;
  createdAt: string;
}

export interface ProjectShelfCastAsset {
  id: string; // relPath
  name: string;
  relPath: string;
  mediaUrl: string;
  kind: 'image' | 'glb';
  heightMeters?: number;
  renderMode?: 'cutout' | 'silhouette' | 'mannequin' | 'glb';
  createdAt: string;
}
