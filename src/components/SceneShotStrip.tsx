import React, { useState } from 'react';
import {
  Bot,
  Check,
  CopyPlus,
  Film,
  FolderOpen,
  History,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  UserCheck,
  X,
} from 'lucide-react';
import type {
  ProjectShotRevisionSummary,
  ProjectTakeItem,
} from '../types/project';

interface SceneShotStripProps {
  activeBinLabel: string;
  binShots: ProjectTakeItem[];
  editingShotName: string | null;
  hasUnsavedShotEdits: boolean;
  savingBusy: boolean;
  exportBusy: boolean;
  revisions: ProjectShotRevisionSummary[];
  onOpenBinBrowser: () => void;
  onSelectShot: (shot: ProjectTakeItem) => void;
  onStartNewShot: () => void;
  onSaveShot3DEdit: () => Promise<void>;
  onUpdateAndRerenderShot: () => Promise<void>;
  onSaveShotAsCopy: (newShotName: string) => Promise<void>;
  onLoadRevisions: () => Promise<void>;
  onRestoreRevision: (revisionId: string) => Promise<void>;
}

export const SceneShotStrip: React.FC<SceneShotStripProps> = ({
  activeBinLabel,
  binShots,
  editingShotName,
  hasUnsavedShotEdits,
  savingBusy,
  exportBusy,
  revisions,
  onOpenBinBrowser,
  onSelectShot,
  onStartNewShot,
  onSaveShot3DEdit,
  onUpdateAndRerenderShot,
  onSaveShotAsCopy,
  onLoadRevisions,
  onRestoreRevision,
}) => {
  const [copyOpen, setCopyOpen] = useState(false);
  const [copyName, setCopyName] = useState('');
  const [historyOpen, setHistoryOpen] = useState(false);

  const activeShotItem =
    binShots.find(
      (s) => (s.shotName || s.displayName) === editingShotName
    ) ?? null;

  return (
    <div
      className="scene-shot-strip"
      role="region"
      aria-label="Scene Shot Switcher and Shot Editor Bar"
    >
      <div className="shot-strip-left">
        <button
          type="button"
          className="shot-bin-chip"
          onClick={onOpenBinBrowser}
          title="Open organized Production Bins & Media Browser"
        >
          <FolderOpen size={12} />
          <span>{activeBinLabel}</span>
        </button>

        <div className="shot-pills-scroll">
          {binShots.length === 0 ? (
            <span className="shot-strip-empty">
              No shots in this bin yet — block a move or let Claude/MCP build a
              sequence, then click any shot here to edit!
            </span>
          ) : (
            binShots.map((sh) => {
              const name = sh.shotName || sh.displayName;
              const isCurrent = editingShotName === name;
              const isEditable = sh.hasSceneSidecar;
              const rev = sh.revision ?? 1;
              const isHuman = sh.lastEditedBy === 'human';
              return (
                <button
                  key={sh.id}
                  type="button"
                  className={`shot-switch-pill ${isCurrent ? 'active' : ''} ${
                    !isEditable ? 'readonly-take' : ''
                  }`}
                  onClick={() => onSelectShot(sh)}
                  title={
                    isEditable
                      ? `Click to open "${name}" in 3D Stage (change camera angles, lenses, lighting, props & cast)`
                      : `Legacy video without 3D scene sidecar (${name})`
                  }
                >
                  <Film size={11} />
                  <span className="shot-pill-title">{name}</span>
                  {sh.lensSummary && (
                    <span className="shot-pill-lens">{sh.lensSummary}</span>
                  )}
                  <span
                    className={`shot-pill-author ${isHuman ? 'human' : 'agent'}`}
                  >
                    {isHuman ? <UserCheck size={10} /> : <Bot size={10} />}v
                    {rev}
                  </span>
                  {isCurrent && hasUnsavedShotEdits && (
                    <span
                      className="shot-dirty-dot"
                      title="Unsaved 3D edits on this shot"
                    />
                  )}
                </button>
              );
            })
          )}

          <button
            type="button"
            className="shot-new-pill"
            onClick={onStartNewShot}
            title="Start a fresh shot in this bin"
          >
            <Plus size={12} /> New Shot
          </button>
        </div>
      </div>

      {/* RIGHT SIDE: CLEAN IN-PLACE SAVE, RE-RENDER, COPY & REVISION HISTORY */}
      <div className="shot-strip-actions">
        <button
          type="button"
          className={`shot-save-btn ${hasUnsavedShotEdits ? 'dirty' : ''}`}
          disabled={savingBusy || exportBusy}
          onClick={() => void onSaveShot3DEdit()}
          title="Save updated 3D camera angles, lenses, lighting, cast & prompt cleanly to this shot (Cmd+S)"
        >
          {savingBusy ? <RefreshCw size={12} className="spin-slow" /> : <Save size={12} />}
          <span>
            {editingShotName ? `Save ${editingShotName}` : 'Save 3D Shot'}
          </span>
        </button>

        {editingShotName && (
          <>
            <button
              type="button"
              className="shot-rerender-btn"
              disabled={savingBusy || exportBusy}
              onClick={() => void onUpdateAndRerenderShot()}
              title="Archive previous version to _revisions/ and re-render this shot's video passes cleanly in place"
            >
              <RefreshCw size={12} className={exportBusy ? 'spin-slow' : ''} />
              <span>
                {exportBusy ? 'Re-Rendering...' : 'Update & Re-Render'}
              </span>
            </button>

            <button
              type="button"
              className="shot-icon-btn"
              title="Branch your edits into a new separate shot folder"
              onClick={() => {
                setCopyName(`${editingShotName}_Alt`);
                setCopyOpen((v) => !v);
                setHistoryOpen(false);
              }}
            >
              <CopyPlus size={13} />
            </button>

            <div className="shot-history-anchor">
              <button
                type="button"
                className={`shot-icon-btn ${historyOpen ? 'active' : ''}`}
                title="View or restore earlier AI / Human revisions of this shot"
                onClick={async () => {
                  const next = !historyOpen;
                  setHistoryOpen(next);
                  setCopyOpen(false);
                  if (next) await onLoadRevisions();
                }}
              >
                <History size={13} />
                {(activeShotItem?.revisionsCount ?? 0) > 0 && (
                  <small>{activeShotItem?.revisionsCount}</small>
                )}
              </button>

              {historyOpen && (
                <div className="shot-popover-card">
                  <div className="shot-popover-head">
                    <span>
                      REVISION HISTORY · {editingShotName} (Current v
                      {activeShotItem?.revision ?? 1})
                    </span>
                    <button
                      type="button"
                      className="mark-icon-btn"
                      onClick={() => setHistoryOpen(false)}
                    >
                      <X size={11} />
                    </button>
                  </div>
                  {revisions.length === 0 ? (
                    <p className="micro-help" style={{ margin: 0 }}>
                      No prior archived revisions yet. Every time you Save or
                      Re-Render an AI shot, the previous version is safely
                      backed up here.
                    </p>
                  ) : (
                    <div className="shot-rev-list">
                      {revisions.map((r) => (
                        <div key={r.revisionId} className="shot-rev-row">
                          <div>
                            <strong>
                              v{r.revision} ·{' '}
                              {r.author === 'human'
                                ? 'Director Edit'
                                : 'AI Built'}
                            </strong>
                            <small>
                              {r.savedAt.replace('T', ' ').slice(0, 16)}
                              {r.hasArchivedVideos ? ' · +Video' : ' · 3D Scene'}
                            </small>
                          </div>
                          <button
                            type="button"
                            className="mini-action-btn"
                            onClick={async () => {
                              await onRestoreRevision(r.revisionId);
                              setHistoryOpen(false);
                            }}
                          >
                            <RotateCcw size={11} /> Restore
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </>
        )}

        {copyOpen && (
          <form
            className="shot-copy-inline"
            onSubmit={async (e) => {
              e.preventDefault();
              if (!copyName.trim()) return;
              await onSaveShotAsCopy(copyName.trim());
              setCopyOpen(false);
            }}
          >
            <input
              type="text"
              value={copyName}
              onChange={(e) => setCopyName(e.target.value)}
              placeholder="New shot name..."
              autoFocus
            />
            <button type="submit" className="mini-confirm-btn" title="Save copy">
              <Check size={11} />
            </button>
            <button
              type="button"
              className="mini-cancel-btn"
              onClick={() => setCopyOpen(false)}
            >
              <X size={11} />
            </button>
          </form>
        )}
      </div>
    </div>
  );
};
