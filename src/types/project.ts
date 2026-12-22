import type { AspectRatio, ZionProjectFile } from './stage';

export type ProjectTemplateKind = 'microdrama' | 'film' | 'blank';

export type TakeApprovalStatus = 'unreviewed' | 'approved' | 'not_good';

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
  children: ProjectFolderNode[];
}

export interface ProjectTakeItem {
  id: string; // mp4RelPath
  baseName: string; // filename without .mp4
  displayName: string;
  pass: 'clay' | 'depth' | 'normal' | 'lineart' | 'skeleton' | 'unknown';
  fps: number | null;
  folderRelPath: string;
  mp4RelPath: string;
  mp4AbsPath: string;
  mediaUrl: string;
  promptRelPath: string | null;
  promptText: string | null;
  sceneRelPath: string | null;
  hasSceneSidecar: boolean;
  status: TakeApprovalStatus;
  sizeBytes: number;
  createdAt: string;
}

export interface ProjectTreeResponse {
  project: ProjectSummary;
  rootTree: ProjectFolderNode;
  takes: ProjectTakeItem[];
}

export interface SavedShotSceneSidecar extends ZionProjectFile {
  savedAt: string;
  shotName: string;
  activeShotId: string | null;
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
