import React, { useEffect, useMemo, useState } from 'react';
import {
  Archive,
  ArrowLeft,
  Bot,
  Box,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Edit3,
  ExternalLink,
  Film,
  Folder,
  FolderOpen,
  FolderPlus,
  Layers,
  PlaySquare,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  UserCheck,
  Wand2,
  X,
} from 'lucide-react';
import type {
  ProjectFolderNode,
  ProjectSummary,
  ProjectTakeItem,
} from '../types/project';

interface ProjectExplorerModalProps {
  project: ProjectSummary;
  rootTree: ProjectFolderNode;
  takes: ProjectTakeItem[];
  activeFolderRelPath: string;
  onSelectActiveFolder: (relPath: string) => void;
  onCreateSubfolder: (
    parentRelPath: string,
    folderName: string,
    addNotGood: boolean
  ) => Promise<void>;
  onRenameFolder: (folderRelPath: string, newName: string) => Promise<void>;
  onTakeAction: (params: {
    mp4RelPath: string;
    action: 'approve' | 'unapprove_to_not_good' | 'move' | 'rename';
    targetFolderRelPath?: string;
    newShotName?: string;
  }) => Promise<void>;
  onTidyFolder?: (folderRelPath: string) => Promise<void>;
  onLoadTakeSceneInto3D: (take: ProjectTakeItem) => Promise<void>;
  onRevealInFinder: (relPath: string) => void;
  onClose: () => void;
}

function formatFriendlyBinLabel(rawName: string, isRoot = false): string {
  if (isRoot) return rawName;
  if (rawName.toUpperCase() === 'NOT GOOD') return 'Outtakes';
  return rawName.replace(/^0\d_/, '').replace(/_/g, ' ');
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function findFolderNode(
  node: ProjectFolderNode,
  relPath: string
): ProjectFolderNode | null {
  if (node.relPath === relPath) return node;
  for (const c of node.children) {
    const found = findFolderNode(c, relPath);
    if (found) return found;
  }
  return null;
}

function flattenFolders(
  node: ProjectFolderNode,
  out: { relPath: string; label: string; isNotGood: boolean }[] = [],
  depth = 0
) {
  const prefix = depth === 0 ? '' : `${'— '.repeat(depth)}`;
  const friendly = formatFriendlyBinLabel(node.name, depth === 0);
  out.push({
    relPath: node.relPath,
    label: `${prefix}${depth === 0 ? `${friendly} (Root)` : friendly}`,
    isNotGood: node.isNotGood,
  });
  for (const c of node.children) {
    flattenFolders(c, out, depth + 1);
  }
  return out;
}

export const ProjectExplorerModal: React.FC<ProjectExplorerModalProps> = ({
  project,
  rootTree,
  takes,
  activeFolderRelPath,
  onSelectActiveFolder,
  onCreateSubfolder,
  onRenameFolder,
  onTakeAction,
  onTidyFolder,
  onLoadTakeSceneInto3D,
  onRevealInFinder,
  onClose,
}) => {
  const [viewingFolderRel, setViewingFolderRel] =
    useState<string>(activeFolderRelPath);
  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(() => {
    const init = new Set<string>(['']);
    const parts = activeFolderRelPath.split('/');
    let acc = '';
    for (const p of parts) {
      if (!p) continue;
      acc = acc ? `${acc}/${p}` : p;
      init.add(acc);
    }
    init.add('02_Episodes');
    init.add('02_Scenes');
    return init;
  });

  const [newSubParent, setNewSubParent] = useState<string | null>(null);
  const [newSubName, setNewSubName] = useState('');
  const [newSubWithNotGood, setNewSubWithNotGood] = useState(true);

  const [renamingFolderRel, setRenamingFolderRel] = useState<string | null>(
    null
  );
  const [renameFolderVal, setRenameFolderVal] = useState('');

  const [renamingTakeId, setRenamingTakeId] = useState<string | null>(null);
  const [renameTakeVal, setRenameTakeVal] = useState('');

  const [selectedTakeId, setSelectedTakeId] = useState<string | null>(null);
  const [activePreviewPass, setActivePreviewPass] = useState<string | null>(
    null
  );
  const [shotQuery, setShotQuery] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [filterMode, setFilterMode] = useState<
    'all' | 'approved' | 'unreviewed' | 'clay' | 'depth'
  >('all');
  const [busyMsg, setBusyMsg] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const allFlatFolders = useMemo(() => flattenFolders(rootTree), [rootTree]);
  const viewingFolderNode = useMemo(
    () => findFolderNode(rootTree, viewingFolderRel),
    [rootTree, viewingFolderRel]
  );

  const folderTakes = useMemo(() => {
    const q = shotQuery.trim().toLowerCase();
    return takes
      .filter((t) => {
        if (t.folderRelPath !== viewingFolderRel) return false;
        if (filterMode === 'approved' && t.status !== 'approved') return false;
        if (filterMode === 'unreviewed' && t.status !== 'unreviewed')
          return false;
        if (filterMode === 'clay') {
          const hasClay =
            t.pass === 'clay' ||
            t.availablePasses?.some((p) => p.pass === 'clay');
          if (!hasClay) return false;
        }
        if (filterMode === 'depth') {
          const hasDepth =
            t.pass === 'depth' ||
            t.availablePasses?.some((p) => p.pass === 'depth');
          if (!hasDepth) return false;
        }
        if (q) {
          const hay =
            `${t.displayName} ${t.baseName} ${t.lensSummary || ''} ${t.promptText || ''}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) =>
        a.displayName.localeCompare(b.displayName, undefined, { numeric: true })
      );
  }, [filterMode, shotQuery, takes, viewingFolderRel]);

  const inspectedTake = useMemo(() => {
    if (folderTakes.length === 0) return null;
    return (
      folderTakes.find((t) => t.id === selectedTakeId) ?? folderTakes[0] ?? null
    );
  }, [folderTakes, selectedTakeId]);

  useEffect(() => {
    setActivePreviewPass(null);
  }, [inspectedTake?.id]);

  const activeMonitorVideoUrl = useMemo(() => {
    if (!inspectedTake) return '';
    if (
      activePreviewPass &&
      inspectedTake.availablePasses &&
      inspectedTake.availablePasses.length > 0
    ) {
      const found = inspectedTake.availablePasses.find(
        (p) => p.pass === activePreviewPass
      );
      if (found) return found.mediaUrl;
    }
    return inspectedTake.mediaUrl;
  }, [activePreviewPass, inspectedTake]);

  const toggleExpand = (relPath: string) => {
    setExpandedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(relPath)) next.delete(relPath);
      else next.add(relPath);
      return next;
    });
  };

  const handleSelectFolder = (relPath: string) => {
    setViewingFolderRel(relPath);
    if (!relPath.toUpperCase().includes('NOT GOOD')) {
      onSelectActiveFolder(relPath);
    }
  };

  const handleQuickNewEpisode = async () => {
    const epContainer = rootTree.children.find(
      (c) => c.name === '02_Episodes' || c.name === '02_Scenes'
    );
    const isScenes = epContainer?.name === '02_Scenes';
    const parentRel = epContainer ? epContainer.name : '';
    const siblings = epContainer ? epContainer.children : rootTree.children;
    const prefixWord = isScenes ? 'Scene' : 'Episode';

    let maxNum = 0;
    const rx = new RegExp(`${prefixWord}\\s*(\\d+)`, 'i');
    for (const s of siblings) {
      const m = s.name.match(rx);
      if (m) maxNum = Math.max(maxNum, Number(m[1]));
    }
    const nextNum = String(maxNum + 1).padStart(2, '0');
    const folderTitle = `${prefixWord} ${nextNum}`;

    setBusyMsg(`Creating ${folderTitle}...`);
    try {
      await onCreateSubfolder(parentRel, folderTitle, true);
      const createdRel = parentRel ? `${parentRel}/${folderTitle}` : folderTitle;
      setExpandedPaths((prev) => new Set([...prev, parentRel, createdRel]));
      setViewingFolderRel(createdRel);
      onSelectActiveFolder(createdRel);
    } finally {
      setBusyMsg(null);
    }
  };

  const submitNewSubfolder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newSubParent === null || !newSubName.trim()) return;
    setBusyMsg(`Creating "${newSubName.trim()}"...`);
    try {
      const clean = newSubName.trim();
      await onCreateSubfolder(newSubParent, clean, newSubWithNotGood);
      const createdRel = newSubParent ? `${newSubParent}/${clean}` : clean;
      setExpandedPaths((prev) => new Set([...prev, newSubParent, createdRel]));
      setViewingFolderRel(createdRel);
      if (!clean.toUpperCase().includes('NOT GOOD')) {
        onSelectActiveFolder(createdRel);
      }
      setNewSubParent(null);
      setNewSubName('');
    } finally {
      setBusyMsg(null);
    }
  };

  const submitRenameFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renamingFolderRel || !renameFolderVal.trim()) return;
    setBusyMsg('Renaming bin...');
    try {
      await onRenameFolder(renamingFolderRel, renameFolderVal.trim());
      setRenamingFolderRel(null);
      setRenameFolderVal('');
    } finally {
      setBusyMsg(null);
    }
  };

  const renderFolderNode = (node: ProjectFolderNode, depth = 0) => {
    const isExpanded = expandedPaths.has(node.relPath);
    const isViewing = viewingFolderRel === node.relPath;
    const isTarget = activeFolderRelPath === node.relPath;
    const hasChildren = node.children.length > 0;
    const label = formatFriendlyBinLabel(node.name, depth === 0);

    return (
      <div key={node.relPath || '__root__'} className="tree-node-group">
        <div
          className={`tree-row ${isViewing ? 'viewing' : ''} ${
            node.isNotGood ? 'not-good-row' : ''
          }`}
          style={{ paddingLeft: `${8 + depth * 14}px` }}
          onClick={() => handleSelectFolder(node.relPath)}
          title={node.relPath || project.name}
        >
          <button
            type="button"
            className="tree-chevron"
            onClick={(e) => {
              e.stopPropagation();
              toggleExpand(node.relPath);
            }}
            aria-label="Toggle folder"
          >
            {hasChildren ? (
              isExpanded ? (
                <ChevronDown size={13} />
              ) : (
                <ChevronRight size={13} />
              )
            ) : (
              <span style={{ width: 13, display: 'inline-block' }} />
            )}
          </button>

          {node.isNotGood ? (
            <Archive size={13} className="not-good-icon" />
          ) : isViewing || isExpanded ? (
            <FolderOpen size={14} className="folder-icon" />
          ) : (
            <Folder size={14} className="folder-icon" />
          )}

          <span className="tree-name">{label}</span>

          {isTarget && <span className="target-badge">ACTIVE</span>}

          <span className="tree-count">{node.totalTakeCount}</span>

          <div
            className="tree-hover-actions"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              title={`New subfolder inside "${label}"`}
              onClick={() => {
                setNewSubParent(node.relPath);
                setNewSubName('');
                setNewSubWithNotGood(!node.isNotGood);
                setExpandedPaths((prev) => new Set([...prev, node.relPath]));
              }}
            >
              <FolderPlus size={12} />
            </button>
            {node.relPath !== '' && (
              <button
                type="button"
                title={`Rename "${label}"`}
                onClick={() => {
                  setRenamingFolderRel(node.relPath);
                  setRenameFolderVal(node.name);
                }}
              >
                <Edit3 size={11} />
              </button>
            )}
          </div>
        </div>

        {renamingFolderRel === node.relPath && (
          <form
            className="inline-folder-form"
            style={{ marginLeft: `${20 + depth * 14}px` }}
            onSubmit={submitRenameFolder}
          >
            <input
              type="text"
              value={renameFolderVal}
              onChange={(e) => setRenameFolderVal(e.target.value)}
              autoFocus
            />
            <button type="submit" className="mini-confirm-btn">
              Save
            </button>
            <button
              type="button"
              className="mini-cancel-btn"
              onClick={() => setRenamingFolderRel(null)}
            >
              ✕
            </button>
          </form>
        )}

        {newSubParent === node.relPath && (
          <form
            className="inline-folder-subcard"
            style={{ marginLeft: `${20 + depth * 14}px` }}
            onSubmit={submitNewSubfolder}
          >
            <input
              type="text"
              placeholder="Folder name (e.g. Scene 02, Closeups)"
              value={newSubName}
              onChange={(e) => setNewSubName(e.target.value)}
              autoFocus
            />
            <div className="inline-subcard-row">
              <label className="mini-check">
                <input
                  type="checkbox"
                  checked={newSubWithNotGood}
                  onChange={(e) => setNewSubWithNotGood(e.target.checked)}
                />
                <span>Include Outtakes bin</span>
              </label>
              <div className="inline-subcard-btns">
                <button
                  type="button"
                  className="mini-cancel-btn"
                  onClick={() => setNewSubParent(null)}
                >
                  Cancel
                </button>
                <button type="submit" className="mini-confirm-btn">
                  Create
                </button>
              </div>
            </div>
          </form>
        )}

        {isExpanded &&
          node.children.map((child) => renderFolderNode(child, depth + 1))}
      </div>
    );
  };

  const isViewingNotGood = viewingFolderRel
    .toUpperCase()
    .includes('NOT GOOD');

  const viewingBinFriendly = viewingFolderRel
    ? viewingFolderRel
        .split('/')
        .map((seg) => formatFriendlyBinLabel(seg))
        .join(' / ')
    : 'Production Root';

  const looseCount = viewingFolderNode?.looseLegacyFileCount ?? 0;

  return (
    <div className="explorer-modal-overlay" onClick={onClose}>
      <div
        className="explorer-modal"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="Production Media & Bin Manager"
      >
        {/* TOP MEDIA WORKSPACE BAR */}
        <header className="explorer-header">
          <div className="explorer-title-group">
            <button
              type="button"
              className="projects-back-btn"
              onClick={onClose}
              title="Return to 3D Camera Stage"
            >
              <ArrowLeft size={13} /> 3D Stage
            </button>
            <div className="explorer-divider" />
            <div>
              <div className="explorer-prod-line">
                <strong>{project.name}</strong>
                <span className="table-aspect">{project.aspectRatio}</span>
              </div>
              <span className="explorer-sub">
                Render Target:{' '}
                <code>
                  {activeFolderRelPath
                    ? activeFolderRelPath
                        .split('/')
                        .map((s) => formatFriendlyBinLabel(s))
                        .join(' / ')
                    : 'Production Root'}
                </code>
              </span>
            </div>
          </div>

          <div className="explorer-header-actions">
            {busyMsg && <span className="busy-pill">{busyMsg}</span>}
            {looseCount > 0 && onTidyFolder && (
              <button
                type="button"
                className="mini-action-btn"
                title="Organize loose legacy MP4/JSON/TXT files in this bin into clean one-folder-per-shot packages"
                onClick={async () => {
                  setBusyMsg(`Organizing ${looseCount} loose file(s)...`);
                  try {
                    await onTidyFolder(viewingFolderRel);
                  } finally {
                    setBusyMsg(null);
                  }
                }}
              >
                <Wand2 size={13} /> Tidy {looseCount} Loose File
                {looseCount === 1 ? '' : 's'}
              </button>
            )}
            <button
              type="button"
              className="mini-action-btn"
              onClick={handleQuickNewEpisode}
            >
              <Plus size={13} />{' '}
              {project.template === 'film' ? 'New Scene Bin' : 'New Episode Bin'}
            </button>
            <button
              type="button"
              className="ghost-btn"
              onClick={() => onRevealInFinder(viewingFolderRel)}
            >
              <ExternalLink size={13} /> Finder
            </button>
            <button
              type="button"
              className="modal-close-x"
              onClick={onClose}
              title="Close Media Browser (Esc)"
            >
              <X size={16} />
            </button>
          </div>
        </header>

        {/* 3-PANE ADOBE BRIDGE / FRAME.IO BODY */}
        <div
          className={`explorer-body ${
            inspectedTake ? 'three-col' : 'two-col'
          }`}
        >
          {/* PANE 1: INFINITE NESTED PRODUCTION BINS */}
          <aside className="explorer-tree-pane">
            <div className="tree-pane-toolbar">
              <span>PRODUCTION BINS</span>
              <button
                type="button"
                className="mini-pill"
                onClick={() => {
                  setNewSubParent(viewingFolderRel);
                  setNewSubName('');
                  setNewSubWithNotGood(!isViewingNotGood);
                }}
              >
                <FolderPlus size={12} /> + Subfolder
              </button>
            </div>

            <div className="tree-scroll-area">{renderFolderNode(rootTree, 0)}</div>
          </aside>

          {/* PANE 2: VISUAL SHOT & TAKE GALLERY (1 CLEAN CARD PER SHOT!) */}
          <section className="explorer-takes-pane">
            <div className="takes-pane-header">
              <div className="breadcrumb-group">
                <code>{viewingBinFriendly}</code>
                {!isViewingNotGood &&
                  activeFolderRelPath !== viewingFolderRel && (
                    <button
                      type="button"
                      className="mini-action-btn"
                      onClick={() => onSelectActiveFolder(viewingFolderRel)}
                    >
                      Set as Render Target
                    </button>
                  )}
                {activeFolderRelPath === viewingFolderRel && (
                  <span className="target-badge">RENDER TARGET</span>
                )}
              </div>

              <div className="takes-filter-bar">
                <div className="takes-search-mini">
                  <Search size={12} />
                  <input
                    type="text"
                    placeholder="Filter shots..."
                    value={shotQuery}
                    onChange={(e) => setShotQuery(e.target.value)}
                    aria-label="Filter shots in bin"
                  />
                </div>

                <div className="filter-pills">
                  {(
                    [
                      ['all', 'All'],
                      ['approved', 'Selects'],
                      ['unreviewed', 'Review'],
                      ['clay', 'Clay'],
                      ['depth', 'Depth'],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      className={`mini-pill ${filterMode === id ? 'active' : ''}`}
                      onClick={() => setFilterMode(id)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {folderTakes.length === 0 ? (
              <div className="takes-empty-state">
                <div className="empty-emblem">
                  <Film size={24} />
                </div>
                <strong>
                  {isViewingNotGood
                    ? 'No Outtakes in This Bin'
                    : 'No Shots in This Bin Yet'}
                </strong>
                <p>
                  {isViewingNotGood
                    ? 'Unapproved shots moved to Outtakes stay safely archived here without cluttering your active episode selects.'
                    : 'Block a shot in the 3D Stage (or let Claude/MCP build a sequence) — every shot is neatly packaged into its own clean folder with an editable 3D scene.'}
                </p>
                <div className="empty-cta-row">
                  {!isViewingNotGood && (
                    <button
                      type="button"
                      className="hub-new-prod-btn"
                      onClick={() => {
                        onSelectActiveFolder(viewingFolderRel);
                        onClose();
                      }}
                    >
                      <Sparkles size={14} /> Block Shot in 3D Stage
                    </button>
                  )}
                  <button
                    type="button"
                    className="ghost-btn"
                    onClick={() => {
                      setNewSubParent(viewingFolderRel);
                      setNewSubName('');
                      setNewSubWithNotGood(!isViewingNotGood);
                    }}
                  >
                    <FolderPlus size={13} /> New Subfolder
                  </button>
                </div>
              </div>
            ) : (
              <div className="takes-grid">
                {folderTakes.map((take) => {
                  const isSelected = inspectedTake?.id === take.id;
                  const passCount = take.availablePasses?.length ?? 1;
                  const isHuman = take.lastEditedBy === 'human';
                  return (
                    <article
                      key={take.id}
                      className={`take-card status-${take.status} ${
                        isSelected ? 'inspected' : ''
                      }`}
                      onClick={() => setSelectedTakeId(take.id)}
                      onMouseEnter={(e) => {
                        const v = e.currentTarget.querySelector('video');
                        if (v) void v.play().catch(() => {});
                      }}
                      onMouseLeave={(e) => {
                        const v = e.currentTarget.querySelector('video');
                        if (v) {
                          v.pause();
                          v.currentTime = 0;
                        }
                      }}
                    >
                      <div className="take-video-wrap">
                        {take.hasVideo !== false && take.mediaUrl ? (
                          <video
                            src={take.mediaUrl}
                            muted
                            loop
                            playsInline
                            preload="metadata"
                          />
                        ) : (
                          <div className="draft-3d-placeholder">
                            <Box size={22} />
                            <span>3D Shot Scene Ready</span>
                            <small>
                              {take.lensSummary || '35mm'} · Click Edit 3D to
                              preview or render
                            </small>
                          </div>
                        )}
                        <div className="take-overlay-badges">
                          <span className={`status-pill ${take.status}`}>
                            {take.status === 'approved'
                              ? 'SELECT'
                              : take.status === 'not_good'
                              ? 'OUTTAKE'
                              : 'REVIEW'}
                          </span>
                          <span className="pass-pill">
                            {take.isShotPackage && passCount > 1
                              ? `${passCount} PASSES`
                              : take.hasVideo === false
                              ? '3D DRAFT'
                              : `${take.pass.toUpperCase()}${
                                  take.fps ? ` · ${take.fps}FPS` : ''
                                }`}
                          </span>
                        </div>
                      </div>

                      <div className="take-card-body">
                        <div className="take-title-row">
                          <strong title={take.baseName}>
                            {take.displayName}
                          </strong>
                          {take.isShotPackage ? (
                            <span
                              className={`shot-author-badge ${
                                isHuman ? 'human' : 'agent'
                              }`}
                            >
                              {isHuman ? (
                                <UserCheck size={10} />
                              ) : (
                                <Bot size={10} />
                              )}
                              v{take.revision ?? 1}{' '}
                              {isHuman ? 'Edited' : 'AI'}
                            </span>
                          ) : (
                            <span className="take-size-meta">
                              {formatBytes(take.sizeBytes)}
                            </span>
                          )}
                        </div>

                        {(take.lensSummary || take.guidance) && (
                          <div className="take-submeta-row">
                            {take.lensSummary && (
                              <span>{take.lensSummary}</span>
                            )}
                            {take.durationSec && (
                              <span>{take.durationSec.toFixed(1)}s</span>
                            )}
                            {take.guidance && (
                              <span>{take.guidance.toUpperCase()}</span>
                            )}
                          </div>
                        )}

                        <div
                          className="take-actions-row"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {take.hasSceneSidecar && (
                            <button
                              type="button"
                              className="reopen-3d-btn"
                              title="Open this shot in the 3D Stage to edit camera angles, lenses, lighting & blocking"
                              onClick={async () => {
                                await onLoadTakeSceneInto3D(take);
                                onClose();
                              }}
                            >
                              <PlaySquare size={11} /> Edit 3D
                            </button>
                          )}

                          <button
                            type="button"
                            className={`approve-btn ${
                              take.status === 'approved' ? 'is-approved' : ''
                            }`}
                            onClick={() =>
                              onTakeAction({
                                mp4RelPath: take.mp4RelPath,
                                action: 'approve',
                              })
                            }
                          >
                            {take.status === 'not_good' ? (
                              <>
                                <RotateCcw size={11} /> Restore
                              </>
                            ) : (
                              <>
                                <CheckCircle2 size={11} /> Select
                              </>
                            )}
                          </button>

                          {take.status !== 'not_good' && (
                            <button
                              type="button"
                              className="reject-ng-btn"
                              onClick={() =>
                                onTakeAction({
                                  mp4RelPath: take.mp4RelPath,
                                  action: 'unapprove_to_not_good',
                                })
                              }
                              title="Move shot package to Outtakes bin"
                            >
                              <Archive size={11} />
                            </button>
                          )}
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>

          {/* PANE 3: FRAME.IO SELECTED SHOT SCREENING & PROMPT INSPECTOR */}
          {inspectedTake && (
            <aside className="explorer-detail-pane">
              <div className="detail-video-monitor">
                {inspectedTake.hasVideo !== false && activeMonitorVideoUrl ? (
                  <video
                    key={activeMonitorVideoUrl}
                    src={activeMonitorVideoUrl}
                    controls
                    loop
                    playsInline
                    preload="metadata"
                  />
                ) : (
                  <div className="draft-3d-placeholder" style={{ height: 180 }}>
                    <Box size={26} />
                    <span>3D Shot Draft ({inspectedTake.displayName})</span>
                    <small>Open in 3D Stage to tweak or render video passes</small>
                  </div>
                )}
              </div>

              {/* MULTI-PASS SWITCHER FOR GROUPED SHOT PACKAGES */}
              {inspectedTake.availablePasses &&
                inspectedTake.availablePasses.length > 1 && (
                  <div className="detail-pass-switcher">
                    <span>
                      <Layers size={11} /> PASSES:
                    </span>
                    {inspectedTake.availablePasses.map((p) => {
                      const isCur =
                        (activePreviewPass || inspectedTake.pass) === p.pass;
                      return (
                        <button
                          key={p.mp4RelPath}
                          type="button"
                          className={`mini-pill ${isCur ? 'active' : ''}`}
                          onClick={() => setActivePreviewPass(p.pass)}
                        >
                          {p.pass.toUpperCase()}
                        </button>
                      );
                    })}
                  </div>
                )}

              <div className="detail-meta-block">
                {renamingTakeId === inspectedTake.id ? (
                  <form
                    className="inline-folder-form"
                    onSubmit={async (e) => {
                      e.preventDefault();
                      if (!renameTakeVal.trim()) return;
                      await onTakeAction({
                        mp4RelPath: inspectedTake.mp4RelPath,
                        action: 'rename',
                        newShotName: renameTakeVal.trim(),
                      });
                      setRenamingTakeId(null);
                    }}
                  >
                    <input
                      type="text"
                      value={renameTakeVal}
                      onChange={(e) => setRenameTakeVal(e.target.value)}
                      autoFocus
                    />
                    <button type="submit" className="mini-confirm-btn">
                      Save
                    </button>
                    <button
                      type="button"
                      className="mini-cancel-btn"
                      onClick={() => setRenamingTakeId(null)}
                    >
                      ✕
                    </button>
                  </form>
                ) : (
                  <div className="detail-title-row">
                    <h3>{inspectedTake.displayName}</h3>
                    <button
                      type="button"
                      className="mark-icon-btn"
                      title="Rename shot folder & 3D scene"
                      onClick={() => {
                        setRenamingTakeId(inspectedTake.id);
                        setRenameTakeVal(
                          inspectedTake.shotName || inspectedTake.baseName
                        );
                      }}
                    >
                      <Edit3 size={13} />
                    </button>
                  </div>
                )}

                <div className="detail-specs-pills">
                  {inspectedTake.isShotPackage && (
                    <span className="table-pill">
                      v{inspectedTake.revision ?? 1} ·{' '}
                      {inspectedTake.lastEditedBy === 'human'
                        ? 'DIRECTOR EDIT'
                        : 'AI BUILT'}
                    </span>
                  )}
                  {inspectedTake.lensSummary && (
                    <span className="table-pill">
                      {inspectedTake.lensSummary}
                    </span>
                  )}
                  {inspectedTake.guidance && (
                    <span className="table-pill">
                      {inspectedTake.guidance.toUpperCase()}
                    </span>
                  )}
                  {inspectedTake.fps && (
                    <span className="table-pill">{inspectedTake.fps} FPS</span>
                  )}
                  <span className="table-pill">
                    {formatBytes(inspectedTake.sizeBytes)}
                  </span>
                </div>

                {inspectedTake.hasSceneSidecar && (
                  <button
                    type="button"
                    className="hub-new-prod-btn detail-3d-cta"
                    onClick={async () => {
                      await onLoadTakeSceneInto3D(inspectedTake);
                      onClose();
                    }}
                  >
                    <PlaySquare size={14} />
                    <span>Edit Shot in 3D Stage (Angles, Lens, Lights)</span>
                  </button>
                )}

                <div className="detail-review-row">
                  <button
                    type="button"
                    className={`approve-btn ${
                      inspectedTake.status === 'approved' ? 'is-approved' : ''
                    }`}
                    onClick={() =>
                      onTakeAction({
                        mp4RelPath: inspectedTake.mp4RelPath,
                        action: 'approve',
                      })
                    }
                  >
                    <CheckCircle2 size={12} />{' '}
                    {inspectedTake.status === 'not_good'
                      ? 'Restore Select'
                      : 'Mark Select'}
                  </button>

                  {inspectedTake.status !== 'not_good' && (
                    <button
                      type="button"
                      className="reject-ng-btn"
                      onClick={() =>
                        onTakeAction({
                          mp4RelPath: inspectedTake.mp4RelPath,
                          action: 'unapprove_to_not_good',
                        })
                      }
                    >
                      <Archive size={12} /> Move to Outtakes
                    </button>
                  )}
                </div>

                <div className="detail-move-row">
                  <select
                    className="move-folder-select"
                    value="__noop__"
                    aria-label="Move shot to another bin"
                    onChange={(e) => {
                      const dest = e.target.value;
                      if (dest === '__noop__') return;
                      void onTakeAction({
                        mp4RelPath: inspectedTake.mp4RelPath,
                        action: 'move',
                        targetFolderRelPath: dest,
                      });
                    }}
                  >
                    <option value="__noop__">Move shot to bin...</option>
                    {allFlatFolders
                      .filter((f) => f.relPath !== inspectedTake.folderRelPath)
                      .map((f) => (
                        <option
                          key={f.relPath || '__root__'}
                          value={f.relPath}
                        >
                          {f.label}
                        </option>
                      ))}
                  </select>

                  <button
                    type="button"
                    className="icon-action-btn"
                    title="Reveal organized shot folder in Finder"
                    onClick={() =>
                      onRevealInFinder(
                        inspectedTake.shotPackageRelPath ||
                          inspectedTake.mp4RelPath
                      )
                    }
                  >
                    <ExternalLink size={13} />
                  </button>
                </div>

                {inspectedTake.shotPackageRelPath && (
                  <div className="organized-path-hint">
                    <code>{inspectedTake.shotPackageRelPath}/</code> +{' '}
                    <code>
                      00_3D_Shots/{inspectedTake.shotName || inspectedTake.displayName}
                      .zion.json
                    </code>
                  </div>
                )}

                {inspectedTake.promptText && (
                  <div className="detail-prompt-box">
                    <div className="detail-prompt-head">
                      <span>AI VIDEO CAMERA &amp; SCENE PROMPT</span>
                      <button
                        type="button"
                        className="mini-pill"
                        onClick={async () => {
                          await navigator.clipboard.writeText(
                            inspectedTake.promptText || ''
                          );
                          setCopiedId(inspectedTake.id);
                          setTimeout(() => setCopiedId(null), 1500);
                        }}
                      >
                        {copiedId === inspectedTake.id ? (
                          <>
                            <Check size={11} /> Copied
                          </>
                        ) : (
                          <>
                            <Copy size={11} /> Copy
                          </>
                        )}
                      </button>
                    </div>
                    <pre>{inspectedTake.promptText}</pre>
                  </div>
                )}
              </div>
            </aside>
          )}
        </div>
      </div>
    </div>
  );
};
