import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  Film,
  FolderOpen,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Repeat,
  Search,
  SkipBack,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import type {
  CameraKeyframe,
  EaseCurve,
  RenderPassMode,
} from '../types/stage';
import {
  CINEMA_SHOT_CATALOG,
  SHOT_CATEGORIES,
  type CinemaShotDefinition,
  type ShotCategoryId,
} from '../data/shotCatalog';
import { computeTimelineSpans } from '../three/choreography';

interface TimelineChoreographerProps {
  keyframes: CameraKeyframe[];
  actorMotionDurationSec?: number;
  selectedKeyframeId: string | null;
  activeShotId: string | null;
  autoMatchRig: boolean;
  isPlaying: boolean;
  loopPlayback: boolean;
  currentTimeSec: number;
  exportFps: 24 | 30;
  exportResolution: '720p' | '1080p';
  activePass: RenderPassMode;
  shotNameInput: string;
  activeFolderLabel: string | null;
  exportBusy: boolean;
  exportProgress: number;
  lastExportStatus: string | null;
  cameraPromptText: string;
  onChangeShotName: (val: string) => void;
  onOpenFolderPicker?: () => void;
  onAddMark: () => void;
  onSelectMark: (kf: CameraKeyframe, timestampSec: number) => void;
  onUpdateMarkFields: (id: string, patch: Partial<CameraKeyframe>) => void;
  onReframeMarkToCurrentCamera: (id: string) => void;
  onDeleteMark: (id: string) => void;
  onClearMarks: () => void;
  onApplyCatalogShot: (shot: CinemaShotDefinition) => void;
  onToggleAutoMatchRig: () => void;
  onTogglePlay: () => void;
  onToggleLoop: () => void;
  onSeek: (timeSec: number) => void;
  onSetExportFps: (fps: 24 | 30) => void;
  onSetExportResolution: (res: '720p' | '1080p') => void;
  onExportMp4: (pass: RenderPassMode) => void;
  onExportControlPack?: (
    mode?: 'camera_space_capsule' | 'camera_space_none' | 'full_pack'
  ) => void;
}

const EASE_LABELS: Record<EaseCurve, string> = {
  easeInOut: 'Smooth S',
  easeOut: 'Ease Out',
  easeIn: 'Ease In',
  linear: 'Linear',
  whip: 'Whip Snap',
  settle: 'Weighted Settle',
};

export const TimelineChoreographer: React.FC<TimelineChoreographerProps> = ({
  keyframes,
  actorMotionDurationSec = 0,
  selectedKeyframeId,
  activeShotId,
  autoMatchRig,
  isPlaying,
  loopPlayback,
  currentTimeSec,
  exportFps,
  exportResolution,
  activePass,
  shotNameInput,
  activeFolderLabel,
  exportBusy,
  exportProgress,
  lastExportStatus,
  cameraPromptText,
  onChangeShotName,
  onOpenFolderPicker,
  onAddMark,
  onSelectMark,
  onUpdateMarkFields,
  onReframeMarkToCurrentCamera,
  onDeleteMark,
  onClearMarks,
  onApplyCatalogShot,
  onToggleAutoMatchRig,
  onTogglePlay,
  onToggleLoop,
  onSeek,
  onSetExportFps,
  onSetExportResolution,
  onExportMp4,
  onExportControlPack,
}) => {
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [showPromptDrawer, setShowPromptDrawer] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState<ShotCategoryId | 'all'>(
    'all'
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedPackMode, setSelectedPackMode] = useState<
    'camera_space_capsule' | 'camera_space_none' | 'full_pack'
  >('camera_space_capsule');

  const { spans, totalDurationSec: camDurationSec, keyframeTimestamps } = useMemo(
    () => computeTimelineSpans(keyframes),
    [keyframes]
  );
  const totalDurationSec =
    keyframes.length >= 2
      ? Math.max(camDurationSec, actorMotionDurationSec)
      : actorMotionDurationSec > 0
      ? actorMotionDurationSec
      : camDurationSec;

  const activeShotObj = useMemo(
    () => CINEMA_SHOT_CATALOG.find((s) => s.id === activeShotId) ?? null,
    [activeShotId]
  );

  const filteredShots = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return CINEMA_SHOT_CATALOG.filter((shot) => {
      if (selectedCategory !== 'all' && shot.category !== selectedCategory) {
        return false;
      }
      if (!q) return true;
      return (
        shot.name.toLowerCase().includes(q) ||
        shot.summary.toLowerCase().includes(q) ||
        shot.lensBadge.toLowerCase().includes(q) ||
        shot.recommendedRig.toLowerCase().includes(q)
      );
    });
  }, [searchQuery, selectedCategory]);

  const currentFrame = Math.round(currentTimeSec * exportFps);
  const totalFrames = Math.max(1, Math.round(totalDurationSec * exportFps));
  const playheadPct =
    totalDurationSec > 0.001
      ? Math.min(100, Math.max(0, (currentTimeSec / totalDurationSec) * 100))
      : 0;

  const handleCopyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(cameraPromptText);
      setCopiedPrompt(true);
      setTimeout(() => setCopiedPrompt(false), 1800);
    } catch {
      setShowPromptDrawer(true);
    }
  };

  return (
    <section className="timeline-dock" aria-label="Stay and Travel Camera Choreographer">
      {/* ROW 1: TRANSPORT, CATEGORIZED AUTO-SHOT BAR & AI EXPORT */}
      <div className="timeline-toolbar">
        <div className="transport-cluster">
          <button
            type="button"
            className="add-mark-btn"
            onClick={onAddMark}
            title="Capture current camera position, lens & framing as a keyframe mark (Hotkey K)"
          >
            <Plus size={14} /> Add Mark <kbd>K</kbd>
          </button>

          <button
            type="button"
            className="transport-btn"
            onClick={() => onSeek(0)}
            disabled={keyframes.length === 0 && actorMotionDurationSec <= 0}
            title="Return to start (0.00s)"
          >
            <SkipBack size={13} />
          </button>

          <button
            type="button"
            className={`transport-play-btn ${isPlaying ? 'playing' : ''}`}
            onClick={onTogglePlay}
            disabled={keyframes.length === 0 && actorMotionDurationSec <= 0}
            title="Play / Pause choreographed shot (Space)"
          >
            {isPlaying ? <Pause size={13} /> : <Play size={13} />}
            {isPlaying ? 'Pause' : 'Play'}
          </button>

          <button
            type="button"
            className={`transport-btn ${loopPlayback ? 'active' : ''}`}
            onClick={onToggleLoop}
            title="Loop playback"
          >
            <Repeat size={13} />
          </button>

          <div className="timecode-box">
            <span className="tc-main">
              {currentTimeSec.toFixed(2)}s / {totalDurationSec.toFixed(2)}s
            </span>
            <span className="tc-sub">
              F{currentFrame}/{totalFrames}
            </span>
          </div>
        </div>

        {/* CATEGORIZED SHOT LIBRARY LAUNCHER + DIRECT CATEGORY PILLS */}
        <div className="template-cluster">
          <button
            type="button"
            className={`shot-lib-trigger ${libraryOpen ? 'open' : ''}`}
            onClick={() => setLibraryOpen((v) => !v)}
            title="Browse all 36 categorized cinema camera shots"
          >
            <Wand2 size={13} />
            <span>
              Shot Library ({CINEMA_SHOT_CATALOG.length})
              {activeShotObj ? ` · ${activeShotObj.name}` : ''}
            </span>
            {libraryOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
          </button>

          {keyframes.length > 0 && (
            <button
              type="button"
              className="tpl-chip clear-chip"
              onClick={onClearMarks}
              title="Clear all marks"
            >
              Clear
            </button>
          )}
        </div>

        {/* AI Video Reference Export Cluster */}
        <div className="export-cluster">
          {activeFolderLabel && onOpenFolderPicker && (
            <button
              type="button"
              className="folder-target-chip"
              onClick={onOpenFolderPicker}
              title="Click to switch active Episode / Subfolder or review generated takes"
            >
              <FolderOpen size={12} />
              <span>{activeFolderLabel}</span>
            </button>
          )}

          <input
            type="text"
            className="shot-name-input"
            value={shotNameInput}
            onChange={(e) => onChangeShotName(e.target.value)}
            placeholder="Shot name (e.g. EP01_SH01)"
            aria-label="Export shot name"
          />

          <button
            type="button"
            className={`prompt-btn ${showPromptDrawer ? 'active' : ''}`}
            onClick={() => setShowPromptDrawer((v) => !v)}
            title="View beat-timed AI video camera prompt"
          >
            <Film size={12} /> Prompt
          </button>

          <button
            type="button"
            className="prompt-btn"
            onClick={handleCopyPrompt}
            title="Copy timestamped camera direction prompt for Seedance / HappyWan"
          >
            {copiedPrompt ? <Check size={12} /> : <Copy size={12} />}
            {copiedPrompt ? 'Copied' : 'Copy'}
          </button>

          <select
            className="compact-select"
            value={exportFps}
            onChange={(e) => onSetExportFps(Number(e.target.value) as 24 | 30)}
            aria-label="Export frame rate"
          >
            <option value={24}>24 fps</option>
            <option value={30}>30 fps</option>
          </select>

          <select
            className="compact-select"
            value={exportResolution}
            onChange={(e) =>
              onSetExportResolution(e.target.value as '720p' | '1080p')
            }
            aria-label="Export resolution"
          >
            <option value="720p">720p</option>
            <option value="1080p">1080p</option>
          </select>

          {onExportControlPack && (
            <>
              <select
                className="compact-select"
                value={selectedPackMode}
                onChange={(e) =>
                  setSelectedPackMode(
                    e.target.value as
                      | 'camera_space_capsule'
                      | 'camera_space_none'
                      | 'full_pack'
                  )
                }
                aria-label="AI Control Pack Mode"
                title="Choose AI control pack guidance level"
              >
                <option value="camera_space_capsule">Cam+Space (Capsule)</option>
                <option value="camera_space_none">Cam+Space (Set Only)</option>
                <option value="full_pack">Full Body Pack</option>
              </select>
              <button
                type="button"
                className="prompt-btn"
                disabled={exportBusy || keyframes.length === 0}
                onClick={() => onExportControlPack(selectedPackMode)}
                title="Export AI Control Pack bundle (Camera & Space depth/extrinsics or Full Multi-Pass)"
              >
                <Download size={12} /> AI Pack
              </button>
            </>
          )}

          <button
            type="button"
            className="export-mp4-btn"
            disabled={exportBusy || keyframes.length === 0}
            onClick={() => onExportMp4(activePass)}
            title="Render frame-exact H.264 MP4 + prompt file"
          >
            <Download size={13} />
            {exportBusy
              ? `Rendering ${exportProgress}%`
              : `Export ${
                  activePass === 'depth'
                    ? 'Depth'
                    : activePass === 'skeleton'
                    ? 'OpenPose'
                    : activePass === 'lineart'
                    ? 'LineArt'
                    : activePass === 'normal'
                    ? 'Normal'
                    : 'Clay'
                } MP4`}
          </button>
        </div>
      </div>

      {/* EXPANDABLE CATEGORIZED CINEMA SHOT LIBRARY DECK (UNOBSTRUCTED 3D LIVE AUDITIONING) */}
      {libraryOpen && (
        <div className="shot-library-deck" role="region" aria-label="Cinema Shot Library">
          <div className="shot-lib-header">
            <div className="shot-cat-tabs">
              <button
                type="button"
                className={`cat-tab ${selectedCategory === 'all' ? 'active' : ''}`}
                onClick={() => setSelectedCategory('all')}
              >
                All ({CINEMA_SHOT_CATALOG.length})
              </button>
              {SHOT_CATEGORIES.map((cat) => {
                const count = CINEMA_SHOT_CATALOG.filter(
                  (s) => s.category === cat.id
                ).length;
                return (
                  <button
                    key={cat.id}
                    type="button"
                    className={`cat-tab ${selectedCategory === cat.id ? 'active' : ''}`}
                    onClick={() => setSelectedCategory(cat.id)}
                  >
                    {cat.label} ({count})
                  </button>
                );
              })}
            </div>

            <div className="shot-lib-tools">
              <label className="auto-rig-toggle" title="Automatically switch camera stabilization rig to match the chosen shot">
                <input
                  type="checkbox"
                  checked={autoMatchRig}
                  onChange={onToggleAutoMatchRig}
                />
                <span>Auto-Match Rig</span>
              </label>

              <div className="shot-search-box">
                <Search size={12} />
                <input
                  type="text"
                  placeholder="Search 36 moves (ots, vertigo, crash, 360...)"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  aria-label="Search cinema shots"
                />
                {searchQuery && (
                  <button
                    type="button"
                    className="clear-search-btn"
                    onClick={() => setSearchQuery('')}
                    aria-label="Clear search"
                  >
                    <X size={11} />
                  </button>
                )}
              </div>

              <button
                type="button"
                className="close-lib-btn"
                onClick={() => setLibraryOpen(false)}
                title="Collapse Shot Library"
              >
                <X size={14} />
              </button>
            </div>
          </div>

          <div className="shot-cards-grid">
            {filteredShots.length === 0 ? (
              <div className="no-shots-msg">
                No shots match &ldquo;{searchQuery}&rdquo;. Try clearing the search filter.
              </div>
            ) : (
              filteredShots.map((shot) => {
                const isActive = shot.id === activeShotId;
                return (
                  <button
                    key={shot.id}
                    type="button"
                    className={`shot-card ${isActive ? 'active' : ''}`}
                    onClick={() => onApplyCatalogShot(shot)}
                  >
                    <div className="shot-card-top">
                      <strong className="shot-card-title">{shot.name}</strong>
                      <div className="shot-card-badges">
                        <span className="lens-pill">{shot.lensBadge}</span>
                        <span className="rig-pill">{shot.recommendedRig}</span>
                      </div>
                    </div>
                    <p className="shot-card-desc">{shot.summary}</p>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* ROW 2: VISUAL STAY + TRAVEL SCRUBBER BAR */}
      {keyframes.length > 0 && (
        <div className="scrubber-row">
          <div
            className="span-track"
            onClick={(e) => {
              if (totalDurationSec <= 0) return;
              const rect = e.currentTarget.getBoundingClientRect();
              const ratio = Math.max(
                0,
                Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width))
              );
              onSeek(ratio * totalDurationSec);
            }}
          >
            {spans.map((sp, i) => {
              const widthPct =
                totalDurationSec > 0 ? (sp.durationSec / totalDurationSec) * 100 : 0;
              return (
                <div
                  key={`${sp.kind}-${i}`}
                  className={`span-segment ${sp.kind}`}
                  style={{ width: `${widthPct}%` }}
                  title={
                    sp.kind === 'stay'
                      ? `Stay @ ${keyframes[sp.startIdx]?.label} (${sp.durationSec.toFixed(1)}s)`
                      : `Travel ${keyframes[sp.startIdx]?.label} → ${
                          keyframes[sp.endIdx]?.label
                        } (${sp.durationSec.toFixed(1)}s)`
                  }
                >
                  <span>
                    {sp.kind === 'stay'
                      ? `STAY ${sp.durationSec.toFixed(1)}s`
                      : `TRAVEL ${sp.durationSec.toFixed(1)}s`}
                  </span>
                </div>
              );
            })}
            <div className="playhead-needle" style={{ left: `${playheadPct}%` }} />
          </div>

          {lastExportStatus && (
            <div className="export-toast" role="status">
              {lastExportStatus}
            </div>
          )}
        </div>
      )}

      {/* OPTIONAL COLLAPSIBLE BEAT-TIMED AI CAMERA PROMPT DRAWER */}
      {showPromptDrawer && (
        <div className="prompt-drawer">
          <pre>{cameraPromptText}</pre>
        </div>
      )}

      {/* ROW 3: HORIZONTAL KEYFRAME NODE CARDS (STAY) + TRAVEL CONNECTORS */}
      <div className="marks-strip">
        {keyframes.length === 0 ? (
          <div className="empty-timeline-msg">
            Open <strong>Shot Library ({CINEMA_SHOT_CATALOG.length})</strong> above to
            audition any classic cinema move in 1 click — or fly with{' '}
            <strong>WASD / QE + Drag</strong> and press <kbd>K</kbd> to build your own.
          </div>
        ) : (
          keyframes.map((kf, idx) => {
            const isSel = kf.id === selectedKeyframeId;
            const isLast = idx === keyframes.length - 1;
            const arriveSec = keyframeTimestamps[idx] ?? 0;

            return (
              <React.Fragment key={kf.id}>
                <div
                  className={`mark-card ${isSel ? 'selected' : ''}`}
                  onClick={() => onSelectMark(kf, arriveSec)}
                >
                  <div className="mark-card-top">
                    <span className="mark-badge">
                      {idx + 1}. {kf.label}
                    </span>
                    <span className="mark-lens">{Math.round(kf.focalLengthMm)}mm</span>
                    <button
                      type="button"
                      className="mark-icon-btn"
                      title="Update this mark to current camera position & lens"
                      onClick={(e) => {
                        e.stopPropagation();
                        onReframeMarkToCurrentCamera(kf.id);
                      }}
                    >
                      <RefreshCw size={11} />
                    </button>
                    <button
                      type="button"
                      className="mark-icon-btn danger"
                      title="Delete mark"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteMark(kf.id);
                      }}
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>

                  <div
                    className="mark-stay-row"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <label>
                      Stay (s)
                      {kf.staySec <= 0.001 && !isLast && (
                        <em className="passthru-tag">ARC</em>
                      )}
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={15}
                      step={0.1}
                      className="mark-num-input"
                      value={kf.staySec}
                      onChange={(e) =>
                        onUpdateMarkFields(kf.id, {
                          staySec: Math.max(0, Number(e.target.value) || 0),
                        })
                      }
                    />
                  </div>
                </div>

                {!isLast && (
                  <div className="travel-connector">
                    <div className="travel-top">
                      <span>Travel</span>
                      <ArrowRight size={11} />
                    </div>
                    <input
                      type="number"
                      min={0.15}
                      max={20}
                      step={0.1}
                      className="mark-num-input travel-num"
                      value={kf.travelSec}
                      aria-label={`Travel seconds from ${kf.label}`}
                      onChange={(e) =>
                        onUpdateMarkFields(kf.id, {
                          travelSec: Math.max(0.15, Number(e.target.value) || 0.15),
                        })
                      }
                    />
                    <select
                      className="ease-select"
                      value={kf.ease}
                      aria-label={`Ease curve from ${kf.label}`}
                      onChange={(e) =>
                        onUpdateMarkFields(kf.id, {
                          ease: e.target.value as EaseCurve,
                        })
                      }
                    >
                      {(Object.keys(EASE_LABELS) as EaseCurve[]).map((ec) => (
                        <option key={ec} value={ec}>
                          {EASE_LABELS[ec]}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </React.Fragment>
            );
          })
        )}
      </div>
    </section>
  );
};
