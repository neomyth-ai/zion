import React from 'react';
import {
  Crosshair,
  Eye,
  EyeOff,
  Flame,
  Lightbulb,
  Navigation,
  Plus,
  RotateCcw,
  Sun,
  Trash2,
} from 'lucide-react';
import type {
  LightingPreset,
  StageActorNode,
  StageAtmosphereConfig,
  StageLightNode,
} from '../types/stage';

const GEL_SWATCHES: Array<{ label: string; hex: string }> = [
  { label: 'Fire', hex: '#ff6224' },
  { label: 'Tungsten', hex: '#ff9e44' },
  { label: 'Gold', hex: '#fbbf24' },
  { label: 'Daylight', hex: '#fff5e6' },
  { label: 'Moon', hex: '#6ea8ff' },
  { label: 'Cyan', hex: '#38bdf8' },
  { label: 'Mint', hex: '#10b981' },
  { label: 'Crimson', hex: '#f43f5e' },
];

const LIGHTING_MOODS: Array<{ id: LightingPreset; label: string }> = [
  { id: 'golden', label: 'Golden' },
  { id: 'daylight', label: 'Daylight' },
  { id: 'moonlight', label: 'Moonlight' },
  { id: 'pitch_dark', label: 'Pitch Dark' },
  { id: 'studio', label: 'Studio' },
  { id: 'custom', label: 'Custom Rig' },
];

interface LightingStudioPanelProps {
  lighting: LightingPreset;
  lightsList: StageLightNode[];
  selectedLightId: string | null;
  atmosphere: StageAtmosphereConfig | null;
  actorsList: StageActorNode[];
  cameraPosition: [number, number, number];
  selectedActorId: string | null;
  onChangeLightingPreset: (preset: LightingPreset) => void;
  onSelectLight: (id: string | null) => void;
  onAddLight: (kind: 'point' | 'spot' | 'directional') => void;
  onUpdateLight: (id: string, patch: Partial<StageLightNode>) => void;
  onDeleteLight: (id: string) => void;
  onUpdateAtmosphere: (patch: Partial<StageAtmosphereConfig> | null) => void;
}

export const LightingStudioPanel: React.FC<LightingStudioPanelProps> = ({
  lighting,
  lightsList,
  selectedLightId,
  atmosphere,
  actorsList,
  cameraPosition,
  selectedActorId,
  onChangeLightingPreset,
  onSelectLight,
  onAddLight,
  onUpdateLight,
  onDeleteLight,
  onUpdateAtmosphere,
}) => {
  const selectedLight =
    lightsList.find((l) => l.id === selectedLightId) ?? lightsList[0] ?? null;

  const snapSelectedLightToCamera = () => {
    if (!selectedLight) return;
    onUpdateLight(selectedLight.id, {
      position: [
        Math.round(cameraPosition[0] * 100) / 100,
        Math.round(Math.max(0.2, cameraPosition[1]) * 100) / 100,
        Math.round(cameraPosition[2] * 100) / 100,
      ],
    });
  };

  const aimSelectedLightAtActor = () => {
    if (!selectedLight) return;
    const targetActor =
      actorsList.find((a) => a.id === selectedActorId) ?? actorsList[0] ?? null;
    if (!targetActor) return;
    const headY = (targetActor.heightMeters ?? 1.8) * 0.78;
    onUpdateLight(selectedLight.id, {
      targetActorId: targetActor.id,
      targetPosition: [
        targetActor.position[0],
        targetActor.position[1] + headY,
        targetActor.position[2],
      ],
    });
  };

  return (
    <>
      {/* 1. BASE ENVIRONMENT MOOD */}
      <div className="panel-card">
        <div className="card-header">
          <span>
            <Sun size={13} /> BASE LIGHTING MOOD
          </span>
        </div>
        <div className="rig-grid">
          {LIGHTING_MOODS.map((m) => (
            <button
              key={m.id}
              type="button"
              className={`rig-btn ${lighting === m.id ? 'active' : ''}`}
              onClick={() => onChangeLightingPreset(m.id)}
            >
              {m.label}
            </button>
          ))}
        </div>
      </div>

      {/* 2. PLACED 3D LIGHTS MANAGER */}
      <div className="panel-card">
        <div className="card-header">
          <span>
            <Lightbulb size={13} /> 3D SCENE LIGHTS ({lightsList.length})
          </span>
        </div>

        <div className="segmented-row" style={{ marginBottom: 8 }}>
          <button
            type="button"
            className="seg-btn"
            onClick={() => onAddLight('point')}
            title="Spawn 360° omni point light near current camera"
          >
            <Plus size={11} /> Point
          </button>
          <button
            type="button"
            className="seg-btn"
            onClick={() => onAddLight('spot')}
            title="Spawn focused cinema spotlight near current camera"
          >
            <Plus size={11} /> Spot
          </button>
          <button
            type="button"
            className="seg-btn"
            onClick={() => onAddLight('directional')}
            title="Spawn directional sun/rim key light"
          >
            <Plus size={11} /> Rim/Sun
          </button>
        </div>

        {lightsList.length === 0 ? (
          <p className="micro-help" style={{ margin: 0 }}>
            No custom 3D lights placed yet. Add a <strong>Point</strong> or{' '}
            <strong>Spot</strong> light above (or edit any light placed by an AI
            agent right here).
          </p>
        ) : (
          <div className="entity-list compact-list">
            {lightsList.map((lt) => {
              const isSel = selectedLight?.id === lt.id;
              const isVis = lt.visible !== false;
              return (
                <div
                  key={lt.id}
                  className={`entity-row ${isSel ? 'selected' : ''}`}
                  onClick={() => onSelectLight(lt.id)}
                >
                  <span
                    className="tint-dot"
                    style={{
                      backgroundColor: lt.color,
                      boxShadow: isVis ? `0 0 8px ${lt.color}` : 'none',
                      opacity: isVis ? 1 : 0.35,
                    }}
                  />
                  <div className="entity-meta">
                    <strong>{lt.name}</strong>
                    <small>
                      {lt.kind.toUpperCase()} · {lt.intensity.toFixed(1)}x
                      {lt.flicker ? ` · Flicker` : ''}
                    </small>
                  </div>
                  <button
                    type="button"
                    className="lock-icon-btn"
                    title={isVis ? 'Mute light' : 'Enable light'}
                    onClick={(e) => {
                      e.stopPropagation();
                      onUpdateLight(lt.id, { visible: !isVis });
                    }}
                  >
                    {isVis ? <Eye size={12} /> : <EyeOff size={12} />}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 3. SELECTED 3D LIGHT INSPECTOR */}
      {selectedLight && (
        <div className="panel-card">
          <div className="card-header">
            <span>LIGHT INSPECTOR</span>
            <button
              type="button"
              className="danger-icon-btn"
              onClick={() => onDeleteLight(selectedLight.id)}
              title="Delete 3D light"
            >
              <Trash2 size={13} />
            </button>
          </div>

          <div className="form-row">
            <label htmlFor="light-name-in">Label</label>
            <input
              id="light-name-in"
              type="text"
              className="studio-input"
              value={selectedLight.name}
              onChange={(e) =>
                onUpdateLight(selectedLight.id, { name: e.target.value })
              }
            />
          </div>

          <div className="segmented-row">
            {(['point', 'spot', 'directional'] as const).map((k) => (
              <button
                key={k}
                type="button"
                className={`seg-btn ${selectedLight.kind === k ? 'active' : ''}`}
                onClick={() => onUpdateLight(selectedLight.id, { kind: k })}
              >
                {k === 'directional' ? 'Rim / Sun' : k.toUpperCase()}
              </button>
            ))}
          </div>

          <div className="light-dp-actions">
            <button
              type="button"
              className="mini-action-btn"
              onClick={snapSelectedLightToCamera}
              title="Move this light to your current 3D camera viewpoint"
            >
              <Navigation size={11} /> Snap to Camera
            </button>
            {selectedLight.kind !== 'point' && actorsList.length > 0 && (
              <button
                type="button"
                className="mini-action-btn"
                onClick={aimSelectedLightAtActor}
                title="Point spotlight or directional light at selected actor"
              >
                <Crosshair size={11} /> Aim at Actor
              </button>
            )}
          </div>

          <div className="swatch-row">
            <span>Gel / Color</span>
            <div className="swatches" style={{ alignItems: 'center' }}>
              {GEL_SWATCHES.map((g) => (
                <button
                  key={g.hex}
                  type="button"
                  className={`swatch-btn ${
                    selectedLight.color.toLowerCase() === g.hex ? 'active' : ''
                  }`}
                  style={{ backgroundColor: g.hex }}
                  title={g.label}
                  onClick={() =>
                    onUpdateLight(selectedLight.id, { color: g.hex })
                  }
                />
              ))}
              <input
                type="color"
                value={
                  /^#[0-9a-f]{6}$/i.test(selectedLight.color)
                    ? selectedLight.color
                    : '#ff8833'
                }
                onChange={(e) =>
                  onUpdateLight(selectedLight.id, { color: e.target.value })
                }
                aria-label="Custom light color"
                className="native-color-chip"
              />
            </div>
          </div>

          <div className="slider-field">
            <label>
              <span>Intensity</span>
              <span>{selectedLight.intensity.toFixed(1)}</span>
            </label>
            <input
              type="range"
              min={0}
              max={80}
              step={0.5}
              value={selectedLight.intensity}
              onChange={(e) =>
                onUpdateLight(selectedLight.id, {
                  intensity: Number(e.target.value),
                })
              }
            />
          </div>

          {selectedLight.kind !== 'directional' && (
            <div className="slider-field">
              <label>
                <span>Falloff Range</span>
                <span>{(selectedLight.distance ?? 35).toFixed(0)}m</span>
              </label>
              <input
                type="range"
                min={2}
                max={120}
                step={1}
                value={selectedLight.distance ?? 35}
                onChange={(e) =>
                  onUpdateLight(selectedLight.id, {
                    distance: Number(e.target.value),
                  })
                }
              />
            </div>
          )}

          {selectedLight.kind === 'spot' && (
            <>
              <div className="slider-field">
                <label>
                  <span>Spot Cone Angle</span>
                  <span>{Math.round(selectedLight.angleDeg ?? 35)}°</span>
                </label>
                <input
                  type="range"
                  min={8}
                  max={75}
                  step={1}
                  value={selectedLight.angleDeg ?? 35}
                  onChange={(e) =>
                    onUpdateLight(selectedLight.id, {
                      angleDeg: Number(e.target.value),
                    })
                  }
                />
              </div>

              <div className="slider-field">
                <label>
                  <span>Edge Softness (Penumbra)</span>
                  <span>{Math.round((selectedLight.penumbra ?? 0.45) * 100)}%</span>
                </label>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={selectedLight.penumbra ?? 0.45}
                  onChange={(e) =>
                    onUpdateLight(selectedLight.id, {
                      penumbra: Number(e.target.value),
                    })
                  }
                />
              </div>
            </>
          )}

          <div className="slider-field">
            <label>
              <span>
                <Flame size={11} /> Torch / Fire Flicker
              </span>
              <span>{Math.round((selectedLight.flicker ?? 0) * 100)}%</span>
            </label>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={selectedLight.flicker ?? 0}
              onChange={(e) =>
                onUpdateLight(selectedLight.id, {
                  flicker: Number(e.target.value),
                })
              }
            />
          </div>

          <div className="slider-field">
            <label>
              <span>Position X / Y / Z</span>
              <span>
                {selectedLight.position.map((v) => v.toFixed(1)).join(', ')}m
              </span>
            </label>
            <input
              type="range"
              min={-25}
              max={25}
              step={0.1}
              value={selectedLight.position[0]}
              onChange={(e) =>
                onUpdateLight(selectedLight.id, {
                  position: [
                    Number(e.target.value),
                    selectedLight.position[1],
                    selectedLight.position[2],
                  ],
                })
              }
            />
            <input
              type="range"
              min={0.1}
              max={20}
              step={0.1}
              value={selectedLight.position[1]}
              onChange={(e) =>
                onUpdateLight(selectedLight.id, {
                  position: [
                    selectedLight.position[0],
                    Number(e.target.value),
                    selectedLight.position[2],
                  ],
                })
              }
            />
            <input
              type="range"
              min={-30}
              max={25}
              step={0.1}
              value={selectedLight.position[2]}
              onChange={(e) =>
                onUpdateLight(selectedLight.id, {
                  position: [
                    selectedLight.position[0],
                    selectedLight.position[1],
                    Number(e.target.value),
                  ],
                })
              }
            />
          </div>

          <label className="auto-rig-toggle" style={{ marginTop: 4 }}>
            <input
              type="checkbox"
              checked={Boolean(selectedLight.castShadow)}
              onChange={(e) =>
                onUpdateLight(selectedLight.id, {
                  castShadow: e.target.checked,
                })
              }
            />
            <span>Cast Dynamic 3D Shadows</span>
          </label>
        </div>
      )}

      {/* 4. ATMOSPHERE, EXPOSURE & VOLUMETRIC FOG */}
      <div className="panel-card">
        <div className="card-header">
          <span>EXPOSURE &amp; ATMOSPHERE</span>
          {atmosphere && (
            <button
              type="button"
              className="mark-icon-btn"
              title="Reset atmosphere overrides to preset defaults"
              onClick={() => onUpdateAtmosphere(null)}
            >
              <RotateCcw size={11} />
            </button>
          )}
        </div>

        <div className="slider-field">
          <label>
            <span>Sensor Exposure</span>
            <span>{(atmosphere?.exposure ?? 1.05).toFixed(2)}x</span>
          </label>
          <input
            type="range"
            min={0.2}
            max={2.5}
            step={0.05}
            value={atmosphere?.exposure ?? 1.05}
            onChange={(e) =>
              onUpdateAtmosphere({ exposure: Number(e.target.value) })
            }
          />
        </div>

        <div className="slider-field">
          <label>
            <span>Ambient Fill</span>
            <span>
              {atmosphere?.ambientIntensity !== undefined
                ? atmosphere.ambientIntensity.toFixed(2)
                : 'Preset'}
            </span>
          </label>
          <input
            type="range"
            min={0}
            max={2.0}
            step={0.05}
            value={atmosphere?.ambientIntensity ?? 0.65}
            onChange={(e) =>
              onUpdateAtmosphere({ ambientIntensity: Number(e.target.value) })
            }
          />
        </div>

        <div className="slider-field">
          <label>
            <span>Key Sun / Moon Override</span>
            <span>
              {atmosphere?.keyLightIntensity !== undefined
                ? atmosphere.keyLightIntensity.toFixed(2)
                : 'Preset'}
            </span>
          </label>
          <input
            type="range"
            min={0}
            max={3.5}
            step={0.05}
            value={atmosphere?.keyLightIntensity ?? 1.2}
            onChange={(e) =>
              onUpdateAtmosphere({ keyLightIntensity: Number(e.target.value) })
            }
          />
        </div>

        <div className="form-row">
          <label htmlFor="fog-mode-sel">Atmospheric Mist</label>
          <select
            id="fog-mode-sel"
            className="studio-select"
            value={atmosphere?.fogMode ?? 'preset'}
            onChange={(e) =>
              onUpdateAtmosphere({
                fogMode: e.target.value as StageAtmosphereConfig['fogMode'],
                ...(e.target.value === 'exp2' &&
                atmosphere?.fogDensity === undefined
                  ? { fogDensity: 0.018 }
                  : {}),
              })
            }
          >
            <option value="preset">Stage Default</option>
            <option value="none">Crystal Clear (No Fog)</option>
            <option value="exp2">Volumetric Depth Mist</option>
            <option value="linear">Linear Distance Haze</option>
          </select>
        </div>

        {atmosphere?.fogMode === 'exp2' && (
          <div className="slider-field">
            <label>
              <span>Mist Density</span>
              <span>{(atmosphere.fogDensity ?? 0.018).toFixed(3)}</span>
            </label>
            <input
              type="range"
              min={0.002}
              max={0.08}
              step={0.002}
              value={atmosphere.fogDensity ?? 0.018}
              onChange={(e) =>
                onUpdateAtmosphere({ fogDensity: Number(e.target.value) })
              }
            />
          </div>
        )}

        <div className="swatch-row">
          <span>Sky / Fog Tint</span>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <input
              type="color"
              value={
                atmosphere?.fogColor && /^#[0-9a-f]{6}$/i.test(atmosphere.fogColor)
                  ? atmosphere.fogColor
                  : '#141923'
              }
              onChange={(e) =>
                onUpdateAtmosphere({
                  fogColor: e.target.value,
                  backgroundColor: e.target.value,
                })
              }
              title="Fog & sky background tint"
              className="native-color-chip"
            />
          </div>
        </div>
      </div>
    </>
  );
};
