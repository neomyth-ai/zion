import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  Clapperboard,
  Clock,
  ExternalLink,
  Film,
  Folder,
  FolderGit2,
  FolderOpen,
  Layers,
  LayoutGrid,
  List,
  Pencil,
  Plus,
  Search,
  Settings,
  Smartphone,
  Trash2,
  Tv,
  Wand2,
  X,
} from 'lucide-react';
import type { AspectRatio } from '../types/stage';
import type { ProjectSummary, ProjectTemplateKind } from '../types/project';

interface WorkspaceMetaInfo {
  workspaceRoot: string;
  projectsRoot: string;
  source: string;
  missingSavedRoot: string | null;
}

interface ProjectHubScreenProps {
  projects: ProjectSummary[];
  loading: boolean;
  error: string | null;
  workspaceMeta?: WorkspaceMetaInfo | null;
  onPickWorkspaceFolder?: () => Promise<boolean>;
  onSaveWorkspaceFolder?: (nextPath: string) => Promise<void>;
  onRevealWorkspaceRoot?: () => Promise<void>;
  onCreateProject: (params: {
    name: string;
    description: string;
    aspectRatio: AspectRatio;
    template: ProjectTemplateKind;
  }) => Promise<void>;
  onUpdateProject: (params: {
    projectId: string;
    name: string;
    description: string;
    aspectRatio: AspectRatio;
    template: ProjectTemplateKind;
  }) => Promise<void>;
  onDeleteProject: (projectId: string) => Promise<void>;
  onOpenProject: (project: ProjectSummary) => void;
  onRevealProjectInFinder: (projectId: string) => void;
  onEnterQuickSandbox: () => void;
}

type NavFilter = 'all' | ProjectTemplateKind;
type SortMode = 'recent' | 'name' | 'shots';

const WORKFLOW_BLUEPRINTS: {
  id: ProjectTemplateKind;
  title: string;
  subtitle: string;
  defaultAspect: AspectRatio;
  dotColor: string;
  foldersPreview: string[];
  desc: string;
}[] = [
  {
    id: 'microdrama',
    title: 'Episodic Series',
    subtitle: '9:16 Vertical · Multi-Episode',
    defaultAspect: '9:16',
    dotColor: '#ff6224',
    foldersPreview: [
      'Locations & Cast',
      'Episode 01',
      'Episode 02',
      'Outtakes Bin',
    ],
    desc: 'Pre-configured for serialized vertical storytelling, reels, and episodic AI productions.',
  },
  {
    id: 'film',
    title: 'Film & Commercial',
    subtitle: '16:9 / 2.39:1 · Scene Coverage',
    defaultAspect: '16:9',
    dotColor: '#3b82f6',
    foldersPreview: ['Locations & Cast', 'Scene 01', 'Scene 02', 'Outtakes Bin'],
    desc: 'Scene-by-scene widescreen cinema structure for short films, trailers, and commercials.',
  },
  {
    id: 'blank',
    title: 'Custom Production',
    subtitle: 'Any Aspect · Freeform Tree',
    defaultAspect: '16:9',
    dotColor: '#10b981',
    foldersPreview: ['Custom Root', 'Unlimited Nested Subfolders', 'Outtakes Bin'],
    desc: 'Clean studio root to organize acts, sequences, scenes, and shot bins your own way.',
  },
];

function formatRelativeDate(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return 'Recently';
  const diffMin = Math.max(0, Math.floor((Date.now() - ts) / 60000));
  if (diffMin < 1) return 'Just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d ago`;
  return new Date(ts).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
  });
}

function cleanBinDisplayName(relPath: string): string {
  if (!relPath) return 'Project Root';
  const leaf = relPath.split('/').pop() || relPath;
  return leaf.replace(/^\d+_/, '').replace(/_/g, ' ');
}

export const ProjectHubScreen: React.FC<ProjectHubScreenProps> = ({
  projects,
  loading,
  error,
  workspaceMeta,
  onPickWorkspaceFolder,
  onSaveWorkspaceFolder,
  onRevealWorkspaceRoot,
  onCreateProject,
  onUpdateProject,
  onDeleteProject,
  onOpenProject,
  onRevealProjectInFinder,
  onEnterQuickSandbox,
}) => {
  const [navFilter, setNavFilter] = useState<NavFilter>('all');
  const [viewLayout, setViewLayout] = useState<'grid' | 'list'>('grid');
  const [sortMode, setSortMode] = useState<SortMode>('recent');
  const [query, setQuery] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [manualRootInput, setManualRootInput] = useState('');
  const [settingsBusy, setSettingsBusy] = useState(false);
  const [settingsErr, setSettingsErr] = useState<string | null>(null);

  useEffect(() => {
    if (workspaceMeta?.workspaceRoot) {
      setManualRootInput(workspaceMeta.workspaceRoot);
    }
  }, [workspaceMeta?.workspaceRoot]);

  const triggerNativeChooseFolder = async () => {
    if (!onPickWorkspaceFolder) {
      setSettingsOpen(true);
      return;
    }
    setSettingsErr(null);
    setSettingsBusy(true);
    try {
      await onPickWorkspaceFolder();
    } catch (err) {
      setSettingsErr(err instanceof Error ? err.message : String(err));
      setSettingsOpen(true);
    } finally {
      setSettingsBusy(false);
    }
  };

  const handleManualRootSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onSaveWorkspaceFolder || !manualRootInput.trim()) return;
    setSettingsErr(null);
    setSettingsBusy(true);
    try {
      await onSaveWorkspaceFolder(manualRootInput.trim());
      setSettingsOpen(false);
    } catch (err) {
      setSettingsErr(err instanceof Error ? err.message : String(err));
    } finally {
      setSettingsBusy(false);
    }
  };

  // Guided New Production Modal state
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [template, setTemplate] = useState<ProjectTemplateKind>('microdrama');
  const [aspectRatio, setAspectRatio] = useState<AspectRatio>('9:16');
  const [creating, setCreating] = useState(false);
  const [localErr, setLocalErr] = useState<string | null>(null);

  // Edit Production Details Modal state
  const [editingProject, setEditingProject] = useState<ProjectSummary | null>(
    null
  );
  const [editName, setEditName] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editTemplate, setEditTemplate] =
    useState<ProjectTemplateKind>('microdrama');
  const [editAspectRatio, setEditAspectRatio] = useState<AspectRatio>('9:16');
  const [savingEdit, setSavingEdit] = useState(false);
  const [editErr, setEditErr] = useState<string | null>(null);

  // Delete Production Confirmation Modal state
  const [deletingProject, setDeletingProject] = useState<ProjectSummary | null>(
    null
  );
  const [deletingBusy, setDeletingBusy] = useState(false);
  const [deleteErr, setDeleteErr] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (deletingProject && !deletingBusy) {
        setDeletingProject(null);
      } else if (editingProject && !savingEdit) {
        setEditingProject(null);
      } else if (createModalOpen && !creating) {
        setCreateModalOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    createModalOpen,
    creating,
    deletingBusy,
    deletingProject,
    editingProject,
    savingEdit,
  ]);

  const openEditModal = (proj: ProjectSummary) => {
    setEditingProject(proj);
    setEditName(proj.name);
    setEditDescription(proj.description || '');
    setEditTemplate(proj.template);
    setEditAspectRatio(proj.aspectRatio);
    setEditErr(null);
  };

  const openDeleteModal = (proj: ProjectSummary) => {
    setDeletingProject(proj);
    setDeleteErr(null);
  };

  const handleEditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingProject) return;
    const trimmed = editName.trim();
    if (!trimmed) {
      setEditErr('Production title cannot be empty.');
      return;
    }
    setEditErr(null);
    setSavingEdit(true);
    try {
      await onUpdateProject({
        projectId: editingProject.id,
        name: trimmed,
        description: editDescription.trim(),
        aspectRatio: editAspectRatio,
        template: editTemplate,
      });
      setEditingProject(null);
    } catch (err) {
      setEditErr(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingEdit(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingProject) return;
    setDeleteErr(null);
    setDeletingBusy(true);
    try {
      await onDeleteProject(deletingProject.id);
      setDeletingProject(null);
    } catch (err) {
      setDeleteErr(err instanceof Error ? err.message : String(err));
    } finally {
      setDeletingBusy(false);
    }
  };

  const openCreateModalWithBlueprint = (tplId: ProjectTemplateKind) => {
    const found =
      WORKFLOW_BLUEPRINTS.find((b) => b.id === tplId) ?? WORKFLOW_BLUEPRINTS[0];
    setTemplate(found.id);
    setAspectRatio(found.defaultAspect);
    setLocalErr(null);
    setCreateModalOpen(true);
  };

  const counts = useMemo(() => {
    return {
      all: projects.length,
      microdrama: projects.filter((p) => p.template === 'microdrama').length,
      film: projects.filter((p) => p.template === 'film').length,
      blank: projects.filter((p) => p.template === 'blank').length,
      totalShots: projects.reduce((s, p) => s + (p.takeCount || 0), 0),
      totalApproved: projects.reduce((s, p) => s + (p.approvedCount || 0), 0),
    };
  }, [projects]);

  const displayedProjects = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = projects.filter((p) => {
      if (navFilter !== 'all' && p.template !== navFilter) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q) ||
        p.defaultFolderRelPath.toLowerCase().includes(q)
      );
    });

    return [...list].sort((a, b) => {
      if (sortMode === 'name') return a.name.localeCompare(b.name);
      if (sortMode === 'shots') return (b.takeCount || 0) - (a.takeCount || 0);
      return b.updatedAt.localeCompare(a.updatedAt);
    });
  }, [navFilter, projects, query, sortMode]);

  const activeBlueprint =
    WORKFLOW_BLUEPRINTS.find((b) => b.id === template) ?? WORKFLOW_BLUEPRINTS[0];

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setLocalErr('Please enter a production title to continue.');
      return;
    }
    setLocalErr(null);
    setCreating(true);
    try {
      await onCreateProject({
        name: trimmed,
        description: description.trim(),
        aspectRatio,
        template,
      });
      setCreateModalOpen(false);
      setName('');
      setDescription('');
    } catch (err) {
      setLocalErr(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  };

  const sectionHeading =
    navFilter === 'all'
      ? 'All Productions'
      : navFilter === 'microdrama'
      ? 'Episodic Series'
      : navFilter === 'film'
      ? 'Film & Commercial'
      : 'Custom Productions';

  return (
    <div className="hub-backdrop">
      <div className="hub-grid-pattern" aria-hidden="true" />

      <div className="hub-app-shell">
        {/* ================================================================
            LEFT WORKSPACE NAVIGATION RAIL (ADOBE / SPLINE / FRAME.IO STYLE)
            ================================================================ */}
        <aside className="hub-sidebar-rail">
          <div className="hub-brand-block">
            <div className="brand-mark hub-logo-mark">
              <img
                src="/icons/zion-icon-production-white.svg"
                alt="Zion Production Icon"
                className="zion-brand-svg"
              />
            </div>
            <div className="hub-brand-copy">
              <div className="hub-brand-row">
                <strong>ZION</strong>
                <span className="hub-version-tag">4.2.0</span>
              </div>
              <span>3D Cinema Previz Suite</span>
            </div>
          </div>

          <div className="hub-primary-actions">
            <button
              type="button"
              className="hub-new-prod-btn"
              onClick={() => openCreateModalWithBlueprint('microdrama')}
            >
              <Plus size={15} strokeWidth={2.6} />
              <span>New Production</span>
            </button>

            <button
              type="button"
              className="hub-sandbox-btn"
              onClick={onEnterQuickSandbox}
              title="Enter the 3D Test Environment directly without creating a production folder"
            >
              <img
                src="/icons/zion-icon-test-black.svg"
                alt=""
                aria-hidden="true"
                className="sandbox-test-icon"
              />
              <span>Quick 3D Sandbox</span>
            </button>
          </div>

          <nav className="hub-nav-group" aria-label="Production categories">
            <span className="hub-nav-label">WORKSPACE</span>
            <button
              type="button"
              className={`hub-nav-item ${navFilter === 'all' ? 'active' : ''}`}
              onClick={() => setNavFilter('all')}
            >
              <span className="nav-dot all" />
              <span className="nav-text">All Productions</span>
              <span className="nav-count">{counts.all}</span>
            </button>
            <button
              type="button"
              className={`hub-nav-item ${
                navFilter === 'microdrama' ? 'active' : ''
              }`}
              onClick={() => setNavFilter('microdrama')}
            >
              <span className="nav-dot orange" />
              <span className="nav-text">Episodic Series</span>
              <span className="nav-count">{counts.microdrama}</span>
            </button>
            <button
              type="button"
              className={`hub-nav-item ${navFilter === 'film' ? 'active' : ''}`}
              onClick={() => setNavFilter('film')}
            >
              <span className="nav-dot blue" />
              <span className="nav-text">Film &amp; Commercial</span>
              <span className="nav-count">{counts.film}</span>
            </button>
            <button
              type="button"
              className={`hub-nav-item ${navFilter === 'blank' ? 'active' : ''}`}
              onClick={() => setNavFilter('blank')}
            >
              <span className="nav-dot mint" />
              <span className="nav-text">Custom Productions</span>
              <span className="nav-count">{counts.blank}</span>
            </button>
          </nav>

          {/* Built-in AI Filmmaking Pipeline Summary */}
          <div className="hub-workflow-card">
            <div className="hub-workflow-title">STUDIO PIPELINE</div>
            <div className="hub-workflow-steps">
              <div className="wf-step">
                <span className="wf-num">01</span>
                <div>
                  <strong>Cast &amp; Set Vault</strong>
                  <small>Reusable 3D locations &amp; actors</small>
                </div>
              </div>
              <div className="wf-step">
                <span className="wf-num">02</span>
                <div>
                  <strong>Nested Episode Bins</strong>
                  <small>Scenes, shots &amp; depth passes</small>
                </div>
              </div>
              <div className="wf-step">
                <span className="wf-num">03</span>
                <div>
                  <strong>Selects &amp; Outtakes</strong>
                  <small>Non-destructive shot review</small>
                </div>
              </div>
            </div>
            <div className="hub-mcp-ready">
              <span className="mcp-pulse-dot" />
              <span>AI Agent &amp; MCP Bridge Ready</span>
            </div>
            <button
              type="button"
              className="hub-settings-rail-btn"
              onClick={() => {
                setSettingsErr(null);
                setSettingsOpen(true);
              }}
            >
              <Settings size={13} />
              <span>About &amp; Workspace Settings</span>
            </button>
          </div>
        </aside>

        {/* ================================================================
            MAIN PRODUCTION WORKSPACE STAGE
            ================================================================ */}
        <main className="hub-main-stage">
          {/* TOP BAR: HEADING, SEARCH, SORT & GRID/LIST TOGGLE */}
          <header className="hub-main-topbar">
            <div className="hub-heading-block">
              <h1>{sectionHeading}</h1>
              <p>
                {counts.all} {counts.all === 1 ? 'production' : 'productions'}{' '}
                &middot; {counts.totalShots} rendered{' '}
                {counts.totalShots === 1 ? 'shot' : 'shots'}
                {counts.totalApproved > 0
                  ? ` · ${counts.totalApproved} approved selects`
                  : ''}
              </p>
            </div>

            <div className="hub-toolbar-controls">
              <div className="hub-search-field">
                <Search size={14} />
                <input
                  type="text"
                  placeholder="Search productions..."
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  aria-label="Search productions"
                />
                {query && (
                  <button
                    type="button"
                    className="hub-clear-q"
                    onClick={() => setQuery('')}
                    aria-label="Clear search"
                  >
                    <X size={12} />
                  </button>
                )}
              </div>

              <select
                className="hub-sort-select"
                value={sortMode}
                onChange={(e) => setSortMode(e.target.value as SortMode)}
                aria-label="Sort productions"
              >
                <option value="recent">Last Modified</option>
                <option value="name">Name (A–Z)</option>
                <option value="shots">Most Shots</option>
              </select>

              <div className="hub-view-toggle" role="group" aria-label="View mode">
                <button
                  type="button"
                  className={viewLayout === 'grid' ? 'active' : ''}
                  onClick={() => setViewLayout('grid')}
                  title="Poster Grid View"
                  aria-label="Poster Grid View"
                >
                  <LayoutGrid size={14} />
                </button>
                <button
                  type="button"
                  className={viewLayout === 'list' ? 'active' : ''}
                  onClick={() => setViewLayout('list')}
                  title="Production List View"
                  aria-label="Production List View"
                >
                  <List size={14} />
                </button>
              </div>

              <button
                type="button"
                className="hub-settings-top-btn"
                onClick={() => {
                  setSettingsErr(null);
                  setSettingsOpen(true);
                }}
                title="About Zion & Workspace Folder Settings"
              >
                <Settings size={14} />
                <span>Settings</span>
              </button>
            </div>
          </header>

          {workspaceMeta?.missingSavedRoot && (
            <div className="hub-missing-root-banner" role="alert">
              <div className="missing-root-copy">
                <AlertTriangle size={18} />
                <div>
                  <strong>Saved workspace folder not found</strong>
                  <p>
                    <code>{workspaceMeta.missingSavedRoot}</code> is missing on
                    disk. Zion paused rather than silently switching folders so
                    your productions never appear lost.
                  </p>
                </div>
              </div>
              <button
                type="button"
                className="missing-root-choose-btn"
                onClick={() => void triggerNativeChooseFolder()}
                disabled={settingsBusy}
              >
                <FolderOpen size={14} />
                <span>{settingsBusy ? 'Choosing…' : 'Choose Folder'}</span>
              </button>
            </div>
          )}

          {error && (
            <div className="hub-error-banner" role="alert">
              {error}
            </div>
          )}

          <div className="hub-scroll-canvas">
            {/* QUICK-START WORKFLOW BLUEPRINTS STRIP (ADOBE PREMIERE HOME STYLE) */}
            <section className="hub-blueprints-section" aria-label="Start from template">
              <div className="hub-subhead-row">
                <span>START FROM A PRODUCTION WORKFLOW</span>
              </div>
              <div className="hub-blueprints-grid">
                {WORKFLOW_BLUEPRINTS.map((bp) => (
                  <button
                    key={bp.id}
                    type="button"
                    className="hub-blueprint-card"
                    onClick={() => openCreateModalWithBlueprint(bp.id)}
                  >
                    <div className="bp-icon-box">
                      {bp.id === 'microdrama' ? (
                        <Smartphone size={17} />
                      ) : bp.id === 'film' ? (
                        <Tv size={17} />
                      ) : (
                        <FolderGit2 size={17} />
                      )}
                    </div>
                    <div className="bp-copy">
                      <div className="bp-title-line">
                        <strong>{bp.title}</strong>
                        <Plus size={14} className="bp-plus" />
                      </div>
                      <span>{bp.subtitle}</span>
                    </div>
                  </button>
                ))}
              </div>
            </section>

            {/* RECENT PRODUCTIONS GALLERY OR TABLE */}
            <section className="hub-productions-section">
              <div className="hub-subhead-row">
                <span>RECENT PRODUCTIONS</span>
              </div>

              {loading ? (
                <div className="hub-empty-panel">
                  <Wand2 size={24} className="spin-slow" />
                  <strong>Scanning studio workspace...</strong>
                </div>
              ) : displayedProjects.length === 0 ? (
                <div className="hub-empty-panel">
                  <div className="empty-emblem">
                    <Clapperboard size={24} />
                  </div>
                  <strong>
                    {projects.length === 0
                      ? 'Create Your First AI Film Production'
                      : `No productions match "${query}"`}
                  </strong>
                  <p>
                    {projects.length === 0
                      ? 'Start with an Episodic Series, Narrative Film, or Custom hierarchy. Zion keeps every episode, 3D scene sidecar, camera prompt, and outtake organized automatically.'
                      : 'Try clearing the search bar or switching workspace categories on the left.'}
                  </p>
                  {projects.length === 0 && (
                    <div className="empty-cta-row">
                      <button
                        type="button"
                        className="hub-new-prod-btn"
                        onClick={() => openCreateModalWithBlueprint('microdrama')}
                      >
                        <Plus size={15} /> Create Production
                      </button>
                      <button
                        type="button"
                        className="hub-sandbox-btn"
                        onClick={onEnterQuickSandbox}
                      >
                        Open 3D Sandbox
                      </button>
                    </div>
                  )}
                </div>
              ) : viewLayout === 'grid' ? (
                <div className="hub-poster-grid">
                  {displayedProjects.map((proj, idx) => (
                    <article
                      key={proj.id}
                      className="hub-poster-card"
                      style={{ animationDelay: `${Math.min(idx * 40, 240)}ms` }}
                      onClick={() => onOpenProject(proj)}
                      onMouseEnter={(e) => {
                        const vid = e.currentTarget.querySelector('video');
                        if (vid) void vid.play().catch(() => {});
                      }}
                      onMouseLeave={(e) => {
                        const vid = e.currentTarget.querySelector('video');
                        if (vid) {
                          vid.pause();
                          vid.currentTime = 0;
                        }
                      }}
                    >
                      <div className="poster-stage-preview">
                        {proj.latestTakeMediaUrl ? (
                          <video
                            src={proj.latestTakeMediaUrl}
                            muted
                            loop
                            playsInline
                            preload="metadata"
                          />
                        ) : (
                          <div className="poster-wireframe-stage" aria-hidden="true">
                            <div
                              className={`wireframe-gate ${
                                proj.aspectRatio === '9:16'
                                  ? 'vertical'
                                  : proj.aspectRatio === '2.39:1'
                                  ? 'scope'
                                  : 'wide'
                              }`}
                            >
                              <Film size={18} />
                            </div>
                          </div>
                        )}

                        <div className="poster-badges-top">
                          <span className="poster-aspect-pill">
                            {proj.aspectRatio}
                          </span>
                          {(proj.approvedCount ?? 0) > 0 ? (
                            <span className="poster-selects-pill">
                              <CheckCircle2 size={10} /> {proj.approvedCount}{' '}
                              {proj.approvedCount === 1 ? 'Select' : 'Selects'}
                            </span>
                          ) : (
                            <span className="poster-shots-pill">
                              {proj.takeCount}{' '}
                              {proj.takeCount === 1 ? 'Shot' : 'Shots'}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="poster-card-body">
                        <div className="poster-title-row">
                          <strong title={proj.name}>{proj.name}</strong>
                          <div className="poster-card-actions">
                            <button
                              type="button"
                              className="poster-action-btn"
                              title="Edit production details"
                              aria-label={`Edit ${proj.name}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                openEditModal(proj);
                              }}
                            >
                              <Pencil size={12.5} />
                            </button>
                            <button
                              type="button"
                              className="poster-finder-btn"
                              title="Reveal production folder in Finder"
                              aria-label={`Reveal ${proj.name} in Finder`}
                              onClick={(e) => {
                                e.stopPropagation();
                                onRevealProjectInFinder(proj.id);
                              }}
                            >
                              <ExternalLink size={12.5} />
                            </button>
                            <button
                              type="button"
                              className="poster-action-btn danger"
                              title="Delete production"
                              aria-label={`Delete ${proj.name}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                openDeleteModal(proj);
                              }}
                            >
                              <Trash2 size={12.5} />
                            </button>
                          </div>
                        </div>

                        {proj.description ? (
                          <p className="poster-desc">{proj.description}</p>
                        ) : (
                          <p className="poster-desc muted">
                            Active bin:{' '}
                            <span>
                              {cleanBinDisplayName(proj.defaultFolderRelPath)}
                            </span>
                          </p>
                        )}

                        <div className="poster-footer-row">
                          <div className="poster-meta-tags">
                            <span>
                              <Layers size={11} /> {proj.folderCount} Bins
                            </span>
                            <span>
                              <Clock size={11} />{' '}
                              {formatRelativeDate(proj.updatedAt)}
                            </span>
                          </div>

                          <span className="poster-open-cta">
                            Open <ArrowRight size={12} className="cta-arrow" />
                          </span>
                        </div>
                      </div>
                    </article>
                  ))}
                </div>
              ) : (
                <div className="hub-table-wrap">
                  <table className="hub-prod-table">
                    <thead>
                      <tr>
                        <th>Production</th>
                        <th>Workflow</th>
                        <th>Aspect</th>
                        <th>Active Bin</th>
                        <th>Shots</th>
                        <th>Modified</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {displayedProjects.map((proj) => (
                        <tr
                          key={proj.id}
                          onClick={() => onOpenProject(proj)}
                        >
                          <td className="td-title">
                            <strong>{proj.name}</strong>
                            {proj.description && <small>{proj.description}</small>}
                          </td>
                          <td>
                            <span className="table-pill">
                              {proj.template === 'microdrama'
                                ? 'Episodic Series'
                                : proj.template === 'film'
                                ? 'Film & Commercial'
                                : 'Custom'}
                            </span>
                          </td>
                          <td>
                            <span className="table-aspect">{proj.aspectRatio}</span>
                          </td>
                          <td>
                            <span className="td-bin-inner">
                              <FolderOpen size={12} />
                              <span>
                                {cleanBinDisplayName(proj.defaultFolderRelPath)}
                              </span>
                            </span>
                          </td>
                          <td className="td-num">
                            {proj.takeCount}
                            {(proj.approvedCount ?? 0) > 0 && (
                              <span className="td-approved">
                                ({proj.approvedCount}✓)
                              </span>
                            )}
                          </td>
                          <td className="td-date">
                            {formatRelativeDate(proj.updatedAt)}
                          </td>
                          <td>
                            <div className="td-actions-inner">
                              <button
                                type="button"
                                className="poster-action-btn"
                                title="Edit production details"
                                aria-label={`Edit ${proj.name}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  openEditModal(proj);
                                }}
                              >
                                <Pencil size={12.5} />
                              </button>
                              <button
                                type="button"
                                className="poster-finder-btn"
                                title="Reveal in Finder"
                                aria-label={`Reveal ${proj.name} in Finder`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onRevealProjectInFinder(proj.id);
                                }}
                              >
                                <ExternalLink size={12.5} />
                              </button>
                              <button
                                type="button"
                                className="poster-action-btn danger"
                                title="Delete production"
                                aria-label={`Delete ${proj.name}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  openDeleteModal(proj);
                                }}
                              >
                                <Trash2 size={12.5} />
                              </button>
                              <button
                                type="button"
                                className="table-open-btn"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onOpenProject(proj);
                                }}
                              >
                                Open <ArrowRight size={12} />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>
        </main>
      </div>

      {/* ==================================================================
          GUIDED NEW PRODUCTION CREATION MODAL (ADOBE PREMIERE / FRAME.IO UX)
          ================================================================== */}
      {createModalOpen && (
        <div
          className="hub-modal-overlay"
          onClick={() => !creating && setCreateModalOpen(false)}
        >
          <form
            className="hub-create-modal"
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleSubmit}
            role="dialog"
            aria-label="Create New Production"
          >
            <div className="create-modal-header">
              <div>
                <h2>New Production</h2>
                <p>
                  Configure your sensor format and automated studio folder structure
                </p>
              </div>
              <button
                type="button"
                className="modal-close-x"
                onClick={() => setCreateModalOpen(false)}
                aria-label="Close modal"
              >
                <X size={16} />
              </button>
            </div>

            {localErr && (
              <div className="hub-error-banner" role="alert">
                {localErr}
              </div>
            )}

            <div className="create-modal-body">
              <div className="hub-field">
                <label htmlFor="prod-title-input">Production Title</label>
                <input
                  id="prod-title-input"
                  type="text"
                  className="hub-input"
                  placeholder="Untitled Production"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  autoFocus
                />
              </div>

              <div className="hub-field">
                <label htmlFor="prod-notes-input">
                  Director Brief <span className="opt-tag">Optional</span>
                </label>
                <input
                  id="prod-notes-input"
                  type="text"
                  className="hub-input"
                  placeholder="Visual tone, lens package, or target AI video generator"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </div>

              <div className="hub-field">
                <label>Workflow Structure</label>
                <div className="modal-workflow-grid">
                  {WORKFLOW_BLUEPRINTS.map((bp) => {
                    const active = template === bp.id;
                    return (
                      <button
                        key={bp.id}
                        type="button"
                        className={`modal-wf-option ${active ? 'active' : ''}`}
                        onClick={() => {
                          setTemplate(bp.id);
                          setAspectRatio(bp.defaultAspect);
                        }}
                      >
                        <div className="modal-wf-top">
                          <strong>{bp.title}</strong>
                          <span className={`wf-check ${active ? 'on' : ''}`}>
                            {active && <Check size={10} strokeWidth={3} />}
                          </span>
                        </div>
                        <p>{bp.desc}</p>
                      </button>
                    );
                  })}
                </div>

                {/* Clean Visual Folder Architecture Diagram (No Raw Code Paths!) */}
                <div className="visual-tree-preview">
                  <span className="vtree-label">GENERATED STUDIO BINS:</span>
                  <div className="vtree-chips">
                    {activeBlueprint.foldersPreview.map((folderLabel) => (
                      <span key={folderLabel} className="vtree-chip">
                        <Folder size={11} /> {folderLabel}
                      </span>
                    ))}
                  </div>
                </div>
              </div>

              <div className="hub-field">
                <label>Camera Sensor Aspect Gate</label>
                <div className="modal-aspect-grid">
                  {(
                    [
                      ['9:16', '9:16 Vertical', 'Reels · Episodic Mobile'],
                      ['16:9', '16:9 Widescreen', 'Film · Broadcast · Web'],
                      ['2.39:1', '2.39:1 Anamorphic', 'Theatrical Cinema Scope'],
                    ] as const
                  ).map(([ar, title, hint]) => (
                    <button
                      key={ar}
                      type="button"
                      className={`modal-aspect-card ${
                        aspectRatio === ar ? 'active' : ''
                      }`}
                      onClick={() => setAspectRatio(ar)}
                    >
                      <div
                        className={`aspect-frame-icon ${
                          ar === '9:16'
                            ? 'vertical'
                            : ar === '2.39:1'
                            ? 'scope'
                            : 'wide'
                        }`}
                      />
                      <div>
                        <strong>{title}</strong>
                        <small>{hint}</small>
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="create-modal-footer">
              <button
                type="button"
                className="modal-cancel-btn"
                onClick={() => setCreateModalOpen(false)}
                disabled={creating}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="hub-new-prod-btn modal-submit-cta"
                disabled={creating}
              >
                <Clapperboard size={15} />
                <span>
                  {creating ? 'Creating Production...' : 'Create & Open Studio'}
                </span>
                <ArrowRight size={14} className="cta-arrow" />
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ==================================================================
          EDIT PRODUCTION DETAILS MODAL
          ================================================================== */}
      {editingProject && (
        <div
          className="hub-modal-overlay"
          onClick={() => !savingEdit && setEditingProject(null)}
        >
          <form
            className="hub-create-modal"
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleEditSubmit}
            role="dialog"
            aria-label="Edit Production Details"
          >
            <div className="create-modal-header">
              <div>
                <h2>Edit Production Details</h2>
                <p>
                  Update title, director brief, workflow category, or sensor aspect gate
                </p>
              </div>
              <button
                type="button"
                className="modal-close-x"
                onClick={() => setEditingProject(null)}
                aria-label="Close modal"
                disabled={savingEdit}
              >
                <X size={16} />
              </button>
            </div>

            {editErr && (
              <div className="hub-error-banner" role="alert">
                {editErr}
              </div>
            )}

            <div className="create-modal-body">
              <div className="hub-field">
                <label htmlFor="edit-prod-title-input">Production Title</label>
                <input
                  id="edit-prod-title-input"
                  type="text"
                  className="hub-input"
                  placeholder="Production Title"
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  autoFocus
                />
              </div>

              <div className="hub-field">
                <label htmlFor="edit-prod-notes-input">
                  Director Brief <span className="opt-tag">Optional</span>
                </label>
                <input
                  id="edit-prod-notes-input"
                  type="text"
                  className="hub-input"
                  placeholder="Visual tone, lens package, or target AI video generator"
                  value={editDescription}
                  onChange={(e) => setEditDescription(e.target.value)}
                />
              </div>

              <div className="hub-field">
                <label>Workflow Category</label>
                <div className="modal-workflow-grid">
                  {WORKFLOW_BLUEPRINTS.map((bp) => {
                    const active = editTemplate === bp.id;
                    return (
                      <button
                        key={bp.id}
                        type="button"
                        className={`modal-wf-option ${active ? 'active' : ''}`}
                        onClick={() => setEditTemplate(bp.id)}
                      >
                        <div className="modal-wf-top">
                          <strong>{bp.title}</strong>
                          <span className={`wf-check ${active ? 'on' : ''}`}>
                            {active && <Check size={10} strokeWidth={3} />}
                          </span>
                        </div>
                        <p>{bp.subtitle}</p>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="hub-field">
                <label>Camera Sensor Aspect Gate</label>
                <div className="modal-aspect-grid">
                  {(
                    [
                      ['9:16', '9:16 Vertical', 'Reels · Episodic Mobile'],
                      ['16:9', '16:9 Widescreen', 'Film · Broadcast · Web'],
                      ['2.39:1', '2.39:1 Anamorphic', 'Theatrical Cinema Scope'],
                    ] as const
                  ).map(([ar, title, hint]) => (
                    <button
                      key={ar}
                      type="button"
                      className={`modal-aspect-card ${
                        editAspectRatio === ar ? 'active' : ''
                      }`}
                      onClick={() => setEditAspectRatio(ar)}
                    >
                      <div
                        className={`aspect-frame-icon ${
                          ar === '9:16'
                            ? 'vertical'
                            : ar === '2.39:1'
                            ? 'scope'
                            : 'wide'
                        }`}
                      />
                      <div>
                        <strong>{title}</strong>
                        <small>{hint}</small>
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="create-modal-footer">
              <button
                type="button"
                className="modal-delete-link-btn"
                disabled={savingEdit}
                onClick={() => {
                  const target = editingProject;
                  setEditingProject(null);
                  openDeleteModal(target);
                }}
              >
                <Trash2 size={13.5} />
                <span>Move to Trash...</span>
              </button>
              <button
                type="button"
                className="modal-cancel-btn"
                onClick={() => setEditingProject(null)}
                disabled={savingEdit}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="hub-new-prod-btn modal-submit-cta"
                disabled={savingEdit}
              >
                <Check size={15} />
                <span>{savingEdit ? 'Saving...' : 'Save Changes'}</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ==================================================================
          DELETE PRODUCTION CONFIRMATION MODAL
          ================================================================== */}
      {deletingProject && (
        <div
          className="hub-modal-overlay"
          onClick={() => !deletingBusy && setDeletingProject(null)}
        >
          <div
            className="hub-delete-modal"
            onClick={(e) => e.stopPropagation()}
            role="alertdialog"
            aria-label={`Move ${deletingProject.name} to Trash`}
          >
            <div className="delete-modal-body">
              <div className="delete-warn-badge">
                <Trash2 size={18} />
              </div>
              <h3>Move &ldquo;{deletingProject.name}&rdquo; to Trash?</h3>
              <p>
                This moves the production folder, its bins, and any rendered
                shots to the{' '}
                {typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent)
                  ? 'Windows Recycle Bin'
                  : 'macOS Trash'}
                . You can restore it from the Trash at any time.
              </p>
              <div className="delete-stats-chip">
                <span>{deletingProject.folderCount} Bins</span>
                <span>&middot;</span>
                <span>
                  {deletingProject.takeCount} Rendered{' '}
                  {deletingProject.takeCount === 1 ? 'Shot' : 'Shots'}
                </span>
              </div>
              {deleteErr && (
                <div className="hub-error-banner" role="alert">
                  {deleteErr}
                </div>
              )}
            </div>

            <div className="create-modal-footer">
              <button
                type="button"
                className="modal-cancel-btn"
                onClick={() => setDeletingProject(null)}
                disabled={deletingBusy}
              >
                Cancel
              </button>
              <button
                type="button"
                className="modal-danger-btn"
                onClick={() => void handleConfirmDelete()}
                disabled={deletingBusy}
              >
                <Trash2 size={14} />
                <span>
                  {deletingBusy ? 'Moving to Trash...' : 'Move to Trash'}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================================================================
          ABOUT ZION & WORKSPACE ROOT SETTINGS MODAL
          ================================================================== */}
      {settingsOpen && (
        <div
          className="hub-modal-overlay"
          onClick={() => !settingsBusy && setSettingsOpen(false)}
        >
          <form
            className="hub-create-modal hub-settings-modal"
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleManualRootSave}
            role="dialog"
            aria-label="About Zion and Workspace Settings"
          >
            <div className="create-modal-header">
              <div>
                <span className="modal-eyebrow">ABOUT &amp; STUDIO STORAGE</span>
                <h2>Zion 4.2.0 — Workspace Settings</h2>
              </div>
              <button
                type="button"
                className="modal-close-x"
                onClick={() => setSettingsOpen(false)}
                aria-label="Close settings"
              >
                <X size={16} />
              </button>
            </div>

            <div className="create-modal-body">
              <div className="settings-meta-card">
                <div className="settings-meta-row">
                  <span>Version</span>
                  <strong>
                    Zion 4.2.0 (
                    {typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent)
                      ? 'Media Foundation DXGI · Direct3D11'
                      : 'AVFoundation · Metal'}{' '}
                    · MCP + Sculta-Pipe Ready)
                  </strong>
                </div>
                <div className="settings-meta-row">
                  <span>Resolution Source</span>
                  <code>{workspaceMeta?.source ?? 'default'}</code>
                </div>
                <div className="settings-meta-row">
                  <span>Active Workspace Root</span>
                  <code>{workspaceMeta?.workspaceRoot ?? 'Resolving…'}</code>
                </div>
                <div className="settings-meta-row">
                  <span>Active Projects Folder</span>
                  <code>{workspaceMeta?.projectsRoot ?? 'Resolving…'}</code>
                </div>
              </div>

              <div className="modal-field-group">
                <label htmlFor="zion-workspace-root-input">
                  Workspace or Projects Folder Path (saved in{' '}
                  <code>
                    {typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent)
                      ? '%LOCALAPPDATA%\\Zion\\config.json'
                      : '~/Library/Application Support/Zion/config.json'}
                  </code>
                  )
                </label>
                <div className="settings-folder-input-row">
                  <input
                    id="zion-workspace-root-input"
                    type="text"
                    value={manualRootInput}
                    onChange={(e) => setManualRootInput(e.target.value)}
                    placeholder={
                      typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent)
                        ? 'C:\\Users\\Director\\Videos\\Zion Camera Lab'
                        : '~/Movies/Zion Camera Lab'
                    }
                  />
                  <button
                    type="button"
                    className="modal-cancel-btn"
                    onClick={() => void triggerNativeChooseFolder()}
                    disabled={settingsBusy}
                  >
                    <FolderOpen size={14} />
                    <span>Choose Folder…</span>
                  </button>
                </div>
              </div>

              {settingsErr && (
                <div className="hub-error-banner" role="alert">
                  {settingsErr}
                </div>
              )}
            </div>

            <div className="create-modal-footer">
              {onRevealWorkspaceRoot && !workspaceMeta?.missingSavedRoot && (
                <button
                  type="button"
                  className="modal-cancel-btn"
                  onClick={() => void onRevealWorkspaceRoot()}
                >
                  <ExternalLink size={13} />
                  <span>Reveal in Finder</span>
                </button>
              )}
              <button
                type="button"
                className="modal-cancel-btn"
                onClick={() => setSettingsOpen(false)}
                disabled={settingsBusy}
              >
                Close
              </button>
              <button
                type="submit"
                className="modal-submit-btn"
                disabled={settingsBusy || !manualRootInput.trim()}
              >
                <Check size={14} />
                <span>{settingsBusy ? 'Saving…' : 'Save Workspace Path'}</span>
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
