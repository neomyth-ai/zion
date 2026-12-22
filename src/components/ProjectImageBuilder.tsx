import React, { useRef } from 'react';
import {
  Box,
  Check,
  Crosshair,
  Download,
  ExternalLink,
  FileUp,
  FolderHeart,
  ImagePlus,
  Lock,
  Sparkles,
  Trash2,
  Upload,
  UserPlus,
  Wand2,
  X,
} from 'lucide-react';
import type {
  ActorRenderMode,
  PhotoStageConfig,
  StageActorNode,
} from '../types/stage';
import type {
  ProjectShelfCastAsset,
  ProjectShelfLocationAsset,
} from '../types/project';
import { ActorMotionInspector } from './ActorMotionInspector';

interface ProjectImageBuilderProps {
  activeProjectName: string | null;
  shelfLocations: ProjectShelfLocationAsset[];
  shelfCast: ProjectShelfCastAsset[];
  onLoadShelfLocation: (asset: ProjectShelfLocationAsset) => void;
  onSpawnShelfCast: (asset: ProjectShelfCastAsset) => void;
  onRemoveShelfAsset: (relPath: string) => void;
  onOpenShelfInFinder?: () => void;
  envThumbUrl: string | null;
  photoStage: PhotoStageConfig | null;
  actorsList: StageActorNode[];
  selectedActor: StageActorNode | null;
  placementActorId: string | null;
  placementIntent: 'place' | 'waypoint';
  busyMessage: string | null;
  statusMessage: string | null;
  onUploadEnvironmentFile: (file: File) => void;
  onAddNewCharacterFile: (file: File) => void;
  onUploadGlbFile: (file: File, target: 'actor' | 'prop') => void;
  onUpdatePhotoStage: (patch: Partial<PhotoStageConfig>) => void;
  onSelectActorId: (id: string) => void;
  onTogglePlacementMode: (actorId: string) => void;
  onToggleWaypointMode: (actorId: string) => void;
  onPreviewWalk: () => void;
  onUpdateActor: (id: string, patch: Partial<StageActorNode>) => void;
  onDeleteActor: (id: string) => void;
  onLockStartMarkToReference: () => void;
  onLoadDemoReferencePair: () => void;
  onSaveProjectJson: () => void;
  onLoadProjectJson: (file: File) => void;
}

export const ProjectImageBuilder: React.FC<ProjectImageBuilderProps> = ({
  activeProjectName,
  shelfLocations,
  shelfCast,
  onLoadShelfLocation,
  onSpawnShelfCast,
  onRemoveShelfAsset,
  onOpenShelfInFinder,
  envThumbUrl,
  photoStage,
  actorsList,
  selectedActor,
  placementActorId,
  placementIntent,
  busyMessage,
  statusMessage,
  onUploadEnvironmentFile,
  onAddNewCharacterFile,
  onUploadGlbFile,
  onUpdatePhotoStage,
  onSelectActorId,
  onTogglePlacementMode,
  onToggleWaypointMode,
  onPreviewWalk,
  onUpdateActor,
  onDeleteActor,
  onLockStartMarkToReference,
  onLoadDemoReferencePair,
  onSaveProjectJson,
  onLoadProjectJson,
}) => {
  const envInputRef = useRef<HTMLInputElement | null>(null);
  const charInputRef = useRef<HTMLInputElement | null>(null);
  const glbActorInputRef = useRef<HTMLInputElement | null>(null);
  const glbPropInputRef = useRef<HTMLInputElement | null>(null);
  const projLoadInputRef = useRef<HTMLInputElement | null>(null);

  const activeActor = selectedActor ?? actorsList[0] ?? null;
  const isPlacingActive =
    Boolean(activeActor) &&
    placementActorId === activeActor?.id &&
    placementIntent === 'place';
  const isPickingWalkActive =
    Boolean(activeActor) &&
    placementActorId === activeActor?.id &&
    placementIntent === 'waypoint';

  return (
    <div className="project-builder-stack">
      {/* STATUS / QUICK DEMO */}
      <div className="panel-card highlight-card">
        <div className="card-header">
          <span>
            <Sparkles size={13} /> CUSTOM SET &amp; CAST
          </span>
          <button
            type="button"
            className="mini-pill"
            onClick={onLoadDemoReferencePair}
            disabled={Boolean(busyMessage)}
            title="Load a sample location + hero character pair"
          >
            <Wand2 size={11} /> Try Sample
          </button>
        </div>
        <p className="micro-help">
          <strong>1.</strong> Upload Location → turns 3D stage into your photo.{' '}
          <strong>2.</strong> Upload Character → spawns actor inside it.{' '}
          <strong>3.</strong> Click anywhere on the 3D ground to place them.
        </p>

        {busyMessage && <div className="builder-status busy">{busyMessage}</div>}
        {!busyMessage && statusMessage && (
          <div className="builder-status ok">
            <Check size={12} /> {statusMessage}
          </div>
        )}
      </div>

      {/* v2 PROJECT ASSET SHELF: 01_Locations_&_Cast REUSE ACROSS EPISODES */}
      {activeProjectName && (
        <div className="panel-card shelf-card">
          <div className="card-header">
            <span>
              <FolderHeart size={12} /> CAST &amp; LOCATION VAULT
            </span>
            {onOpenShelfInFinder && (
              <button
                type="button"
                className="mini-pill"
                onClick={onOpenShelfInFinder}
                title="Reveal Cast & Location Vault folder in Finder"
              >
                <ExternalLink size={10} /> Finder
              </button>
            )}
          </div>

          {shelfLocations.length === 0 && shelfCast.length === 0 ? (
            <p className="micro-help">
              Locations and characters uploaded below are automatically saved to{' '}
              <strong>{activeProjectName}</strong> for 1-click reuse across every
              episode and scene.
            </p>
          ) : (
            <div className="shelf-sections">
              {shelfLocations.length > 0 && (
                <div className="shelf-group">
                  <span className="shelf-group-label">
                    SAVED LOCATIONS ({shelfLocations.length})
                  </span>
                  <div className="shelf-grid">
                    {shelfLocations.map((loc) => (
                      <div key={loc.id} className="shelf-tile">
                        <button
                          type="button"
                          className="shelf-tile-main"
                          onClick={() => onLoadShelfLocation(loc)}
                          title={`Load 3D location "${loc.name}"`}
                        >
                          <img src={loc.mediaUrl} alt={loc.name} />
                          <span>{loc.name}</span>
                        </button>
                        <button
                          type="button"
                          className="shelf-tile-remove"
                          onClick={() => onRemoveShelfAsset(loc.relPath)}
                          title="Move asset to NOT GOOD"
                        >
                          <X size={10} />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {shelfCast.length > 0 && (
                <div className="shelf-group">
                  <span className="shelf-group-label">
                    SAVED CAST ({shelfCast.length})
                  </span>
                  <div className="shelf-grid cast">
                    {shelfCast.map((c) => (
                      <div key={c.id} className="shelf-tile cast">
                        <button
                          type="button"
                          className="shelf-tile-main"
                          onClick={() => onSpawnShelfCast(c)}
                          title={`Spawn "${c.name}" into current 3D scene`}
                        >
                          {c.kind === 'glb' ? (
                            <div className="shelf-glb-badge">
                              <Box size={16} />
                              <small>.GLB</small>
                            </div>
                          ) : (
                            <img src={c.mediaUrl} alt={c.name} />
                          )}
                          <span>+ {c.name}</span>
                        </button>
                        <button
                          type="button"
                          className="shelf-tile-remove"
                          onClick={() => onRemoveShelfAsset(c.relPath)}
                          title="Move asset to NOT GOOD"
                        >
                          <X size={10} />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* STEP 1: UPLOAD LOCATION PHOTO -> BECOMES 3D STAGE */}
      <div className="panel-card">
        <div className="card-header">
          <span>STEP 1 · LOCATION PHOTO</span>
          {envThumbUrl && (
            <button
              type="button"
              className="mini-action-btn"
              onClick={() => envInputRef.current?.click()}
            >
              Replace
            </button>
          )}
        </div>

        <input
          ref={envInputRef}
          type="file"
          accept="image/*"
          style={{ display: 'none' }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onUploadEnvironmentFile(f);
            e.target.value = '';
          }}
        />

        <div
          className="drop-tile"
          onClick={() => envInputRef.current?.click()}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') envInputRef.current?.click();
          }}
        >
          {envThumbUrl ? (
            <img
              src={envThumbUrl}
              alt="Uploaded location"
              className="drop-thumb"
            />
          ) : (
            <div className="drop-placeholder">
              <ImagePlus size={19} />
              <span>Click to Upload Location Photo</span>
              <small>Reconstructs your photo into a walkable 3D stage</small>
            </div>
          )}
        </div>

        {photoStage && (
          <div className="sub-controls-box">
            <div className="segmented-row two-col">
              <button
                type="button"
                className={`seg-btn ${
                  photoStage.lookMode === 'photo' ? 'active' : ''
                }`}
                onClick={() => onUpdatePhotoStage({ lookMode: 'photo' })}
              >
                Photo 3D
              </button>
              <button
                type="button"
                className={`seg-btn ${
                  photoStage.lookMode === 'clay' ? 'active' : ''
                }`}
                onClick={() => onUpdatePhotoStage({ lookMode: 'clay' })}
              >
                Clay 3D
              </button>
            </div>

            <div className="slider-field">
              <label>
                <span>3D Depth &amp; Parallax</span>
                <span>{photoStage.depthStrength.toFixed(2)}x</span>
              </label>
              <input
                type="range"
                min={0.2}
                max={2.4}
                step={0.1}
                value={photoStage.depthStrength}
                onChange={(e) =>
                  onUpdatePhotoStage({ depthStrength: Number(e.target.value) })
                }
              />
            </div>

            <button
              type="button"
              className="secondary-full-btn"
              onClick={onLockStartMarkToReference}
              title="Locks Keyframe 1 (K1) to current framing for 1:1 Seedance/HappyWan first_frame match"
            >
              <Lock size={12} /> Lock Start Keyframe (K1) Here
            </button>
          </div>
        )}
      </div>

      {/* STEP 2: ADD CHARACTER(S) INTO UPLOADED ENVIRONMENT */}
      <div className="panel-card">
        <div className="card-header">
          <span>STEP 2 · ADD CHARACTER TO SCENE</span>
        </div>

        <input
          ref={charInputRef}
          type="file"
          accept="image/*"
          style={{ display: 'none' }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onAddNewCharacterFile(f);
            e.target.value = '';
          }}
        />
        <input
          ref={glbActorInputRef}
          type="file"
          accept=".glb,.gltf"
          style={{ display: 'none' }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onUploadGlbFile(f, 'actor');
            e.target.value = '';
          }}
        />
        <input
          ref={glbPropInputRef}
          type="file"
          accept=".glb,.gltf"
          style={{ display: 'none' }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onUploadGlbFile(f, 'prop');
            e.target.value = '';
          }}
        />

        <button
          type="button"
          className="fly-engage-btn"
          onClick={() => charInputRef.current?.click()}
        >
          <UserPlus size={14} /> + Upload Character Image
        </button>

        <div className="glb-btn-row">
          <button
            type="button"
            className="spawn-btn"
            onClick={() => glbActorInputRef.current?.click()}
          >
            <Upload size={11} /> + Actor .GLB
          </button>
          <button
            type="button"
            className="spawn-btn"
            onClick={() => glbPropInputRef.current?.click()}
          >
            <Box size={11} /> + Set .GLB
          </button>
        </div>

        {/* LIST OF CHARACTERS IN SCENE */}
        {actorsList.length > 0 && (
          <div className="entity-list">
            {actorsList.map((actor) => {
              const isSel = activeActor?.id === actor.id;
              return (
                <div
                  key={actor.id}
                  className={`entity-row ${isSel ? 'selected' : ''}`}
                  onClick={() => onSelectActorId(actor.id)}
                >
                  {actor.referenceThumbUrl ? (
                    <img
                      src={actor.referenceThumbUrl}
                      alt={actor.name}
                      className="actor-mini-thumb"
                    />
                  ) : (
                    <span
                      className="tint-dot"
                      style={{ backgroundColor: actor.tint }}
                    />
                  )}
                  <div className="entity-meta">
                    <strong>{actor.name}</strong>
                    <small>
                      {actor.renderMode === 'cutout'
                        ? 'Photo Cutout'
                        : actor.renderMode === 'silhouette'
                        ? 'Clay Figurine'
                        : actor.renderMode === 'glb'
                        ? '3D .GLB'
                        : '3D Posable Clay'}
                    </small>
                  </div>
                  <button
                    type="button"
                    className="danger-icon-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      onDeleteActor(actor.id);
                    }}
                    title="Remove character from scene"
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* STEP 3: PLACE & POSITION SELECTED CHARACTER IN THE 3D LOCATION */}
      {activeActor && (
        <div className="panel-card">
          <div className="card-header">
            <span>STEP 3 · PLACE &ldquo;{activeActor.name}&rdquo;</span>
          </div>

          <button
            type="button"
            className={`place-stage-btn ${isPlacingActive ? 'active' : ''}`}
            onClick={() => onTogglePlacementMode(activeActor.id)}
          >
            <Crosshair size={14} />
            {isPlacingActive
              ? 'Click Stage Spot... (Done)'
              : 'Click 3D Stage to Place Here'}
          </button>

          {/* Character Visual Style Switch */}
          <div className="segmented-row">
            {activeActor.photoCutoutUrl && (
              <button
                type="button"
                className={`seg-btn ${
                  activeActor.renderMode === 'cutout' ? 'active' : ''
                }`}
                onClick={() =>
                  onUpdateActor(activeActor.id, {
                    renderMode: 'cutout' as ActorRenderMode,
                  })
                }
              >
                Photo Cutout
              </button>
            )}
            {activeActor.silhouetteCutoutUrl && (
              <button
                type="button"
                className={`seg-btn ${
                  activeActor.renderMode === 'silhouette' ? 'active' : ''
                }`}
                onClick={() =>
                  onUpdateActor(activeActor.id, {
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
                (activeActor.renderMode ?? 'mannequin') === 'mannequin'
                  ? 'active'
                  : ''
              }`}
              onClick={() =>
                onUpdateActor(activeActor.id, {
                  renderMode: 'mannequin' as ActorRenderMode,
                })
              }
            >
              3D Rig
            </button>
          </div>

          <div className="slider-field">
            <label>
              <span>Character Size / Height</span>
              <span>{(activeActor.heightMeters ?? 1.78).toFixed(2)}m</span>
            </label>
            <input
              type="range"
              min={0.7}
              max={3.0}
              step={0.02}
              value={activeActor.heightMeters ?? 1.78}
              onChange={(e) =>
                onUpdateActor(activeActor.id, {
                  heightMeters: Number(e.target.value),
                })
              }
            />
          </div>

          <div className="slider-field">
            <label>
              <span>Left ↔ Right (X)</span>
              <span>{activeActor.position[0].toFixed(2)}m</span>
            </label>
            <input
              type="range"
              min={-7}
              max={7}
              step={0.05}
              value={activeActor.position[0]}
              onChange={(e) =>
                onUpdateActor(activeActor.id, {
                  position: [
                    Number(e.target.value),
                    activeActor.position[1],
                    activeActor.position[2],
                  ],
                })
              }
            />
          </div>

          <div className="slider-field">
            <label>
              <span>Depth Near ↔ Far (Z)</span>
              <span>{activeActor.position[2].toFixed(2)}m</span>
            </label>
            <input
              type="range"
              min={-9}
              max={3.5}
              step={0.05}
              value={activeActor.position[2]}
              onChange={(e) =>
                onUpdateActor(activeActor.id, {
                  position: [
                    activeActor.position[0],
                    activeActor.position[1],
                    Number(e.target.value),
                  ],
                })
              }
            />
          </div>

          <div className="slider-field">
            <label>
              <span>Ground Height (Y)</span>
              <span>{activeActor.position[1].toFixed(2)}m</span>
            </label>
            <input
              type="range"
              min={0}
              max={3.5}
              step={0.02}
              value={activeActor.position[1]}
              onChange={(e) =>
                onUpdateActor(activeActor.id, {
                  position: [
                    activeActor.position[0],
                    Number(e.target.value),
                    activeActor.position[2],
                  ],
                })
              }
            />
          </div>

          {activeActor.renderMode === 'cutout' ? (
            <label className="auto-rig-toggle">
              <input
                type="checkbox"
                checked={activeActor.billboardToCamera ?? true}
                onChange={(e) =>
                  onUpdateActor(activeActor.id, {
                    billboardToCamera: e.target.checked,
                  })
                }
              />
              <span>Auto-Face Camera Lens During Orbits</span>
            </label>
          ) : (
            <div className="slider-field">
              <label>
                <span>Turn Angle</span>
                <span>{activeActor.rotationY}°</span>
              </label>
              <input
                type="range"
                min={-180}
                max={180}
                step={2}
                value={activeActor.rotationY}
                onChange={(e) =>
                  onUpdateActor(activeActor.id, {
                    rotationY: Number(e.target.value),
                  })
                }
              />
            </div>
          )}

          <ActorMotionInspector
            actor={activeActor}
            isPickingWaypoint={isPickingWalkActive}
            onTogglePickWaypoint={onToggleWaypointMode}
            onUpdateActor={onUpdateActor}
            onPreviewWalk={onPreviewWalk}
          />
        </div>
      )}

      {/* SAVE / LOAD PROJECT */}
      <div className="panel-card">
        <input
          ref={projLoadInputRef}
          type="file"
          accept=".json"
          style={{ display: 'none' }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onLoadProjectJson(f);
            e.target.value = '';
          }}
        />
        <div className="glb-btn-row">
          <button
            type="button"
            className="spawn-btn"
            onClick={onSaveProjectJson}
          >
            <Download size={11} /> Save .zion.json
          </button>
          <button
            type="button"
            className="spawn-btn"
            onClick={() => projLoadInputRef.current?.click()}
          >
            <FileUp size={11} /> Load .zion.json
          </button>
        </div>
      </div>
    </div>
  );
};
