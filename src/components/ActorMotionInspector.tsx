import React from 'react';
import { Footprints, Navigation, Play, Trash2 } from 'lucide-react';
import type {
  ActorMotionPath,
  ActorMotionWaypoint,
  StageActorNode,
} from '../types/stage';
import { computeActorMotionDurationSec } from '../three/actorMotion';

interface ActorMotionInspectorProps {
  actor: StageActorNode;
  isPickingWaypoint: boolean;
  onTogglePickWaypoint: (actorId: string) => void;
  onUpdateActor: (id: string, patch: Partial<StageActorNode>) => void;
  onPreviewWalk: () => void;
}

function ensureMotionPath(actor: StageActorNode): ActorMotionPath {
  return (
    actor.motionPath ?? {
      startDelaySec: 0,
      ease: 'easeInOut',
      autoFaceDirection: true,
      waypoints: [],
    }
  );
}

export const ActorMotionInspector: React.FC<ActorMotionInspectorProps> = ({
  actor,
  isPickingWaypoint,
  onTogglePickWaypoint,
  onUpdateActor,
  onPreviewWalk,
}) => {
  const mp = ensureMotionPath(actor);
  const waypoints = mp.waypoints;
  const totalDur = computeActorMotionDurationSec(actor);
  const nextLetter = String.fromCharCode(66 + Math.min(20, waypoints.length)); // B, C, D...

  const patchPath = (patch: Partial<ActorMotionPath>) => {
    onUpdateActor(actor.id, {
      motionPath: {
        ...mp,
        ...patch,
      },
    });
  };

  const applyQuickPreset = (kind: 'forward' | 'cross' | 'approach') => {
    const rad = (actor.rotationY * Math.PI) / 180;
    const [ax, ay, az] = actor.position;
    let target: [number, number, number] = [ax, ay, az + 2.2];
    if (kind === 'forward') {
      target = [
        Math.round((ax + Math.sin(rad) * 2.4) * 100) / 100,
        ay,
        Math.round((az + Math.cos(rad) * 2.4) * 100) / 100,
      ];
    } else if (kind === 'cross') {
      target = [Math.round((ax + 2.2) * 100) / 100, ay, az];
    } else {
      target = [ax, ay, Math.round((az + 2.2) * 100) / 100];
    }

    const wp: ActorMotionWaypoint = {
      id: `wp-${Date.now()}`,
      label: 'Mark B',
      position: target,
      travelSec: 2.2,
      staySec: 0,
    };
    patchPath({ waypoints: [wp] });
    onPreviewWalk();
  };

  const updateWaypoint = (wpId: string, patch: Partial<ActorMotionWaypoint>) => {
    patchPath({
      waypoints: waypoints.map((w) => (w.id === wpId ? { ...w, ...patch } : w)),
    });
  };

  const removeWaypoint = (wpId: string) => {
    const next = waypoints
      .filter((w) => w.id !== wpId)
      .map((w, idx) => ({
        ...w,
        label: `Mark ${String.fromCharCode(66 + idx)}`,
      }));
    patchPath({ waypoints: next });
  };

  return (
    <div className="actor-motion-box">
      <div className="motion-box-header">
        <span>
          <Footprints size={12} /> WALK PATH (A → B)
        </span>
        {waypoints.length > 0 && (
          <div className="motion-box-actions">
            <span className="motion-dur-pill">{totalDur.toFixed(1)}s</span>
            <button
              type="button"
              className="mini-clear-btn"
              onClick={() => {
                if (isPickingWaypoint) onTogglePickWaypoint(actor.id);
                onUpdateActor(actor.id, { motionPath: undefined });
              }}
              title="Clear walk path"
            >
              Clear
            </button>
          </div>
        )}
      </div>

      <button
        type="button"
        className={`place-stage-btn walk-pick-btn ${
          isPickingWaypoint ? 'active' : ''
        }`}
        onClick={() => onTogglePickWaypoint(actor.id)}
      >
        <Navigation size={12} />
        {isPickingWaypoint
          ? `Click Stage for Mark ${nextLetter}... (Done)`
          : `+ Click Stage to Add Walk Mark ${nextLetter}`}
      </button>

      <div className="quick-walk-row">
        <button
          type="button"
          className="mini-pill"
          onClick={() => applyQuickPreset('forward')}
          title="Walk 2.4m forward in actor's facing direction"
        >
          Forward
        </button>
        <button
          type="button"
          className="mini-pill"
          onClick={() => applyQuickPreset('cross')}
          title="Walk 2.2m laterally across frame"
        >
          Cross L→R
        </button>
        <button
          type="button"
          className="mini-pill"
          onClick={() => applyQuickPreset('approach')}
          title="Walk 2.2m toward +Z camera"
        >
          To Camera
        </button>
      </div>

      {waypoints.length > 0 && (
        <div className="motion-waypoints-stack">
          <div className="motion-top-toggles">
            <label className="mini-check">
              <input
                type="checkbox"
                checked={mp.autoFaceDirection !== false}
                onChange={(e) =>
                  patchPath({ autoFaceDirection: e.target.checked })
                }
              />
              <span>Auto-Face Walk</span>
            </label>

            <div className="mini-ease-toggle">
              <button
                type="button"
                className={mp.ease === 'linear' ? 'active' : ''}
                onClick={() => patchPath({ ease: 'linear' })}
              >
                Steady
              </button>
              <button
                type="button"
                className={mp.ease !== 'linear' ? 'active' : ''}
                onClick={() => patchPath({ ease: 'easeInOut' })}
              >
                Smooth
              </button>
            </div>
          </div>

          <div className="slider-field compact">
            <label>
              <span>Start Delay at A</span>
              <span>{(mp.startDelaySec || 0).toFixed(1)}s</span>
            </label>
            <input
              type="range"
              min={0}
              max={6}
              step={0.1}
              value={mp.startDelaySec || 0}
              onChange={(e) =>
                patchPath({ startDelaySec: Number(e.target.value) })
              }
            />
          </div>

          {waypoints.map((wp, idx) => {
            const fromLabel =
              idx === 0 ? 'A' : String.fromCharCode(65 + idx);
            const toLabel = String.fromCharCode(66 + idx);
            return (
              <div key={wp.id} className="waypoint-card">
                <div className="waypoint-card-top">
                  <strong>
                    {fromLabel} → {toLabel}
                  </strong>
                  <small>
                    ({wp.position[0].toFixed(1)}m, {wp.position[2].toFixed(1)}m)
                  </small>
                  <button
                    type="button"
                    className="danger-icon-btn"
                    onClick={() => removeWaypoint(wp.id)}
                    title={`Remove ${wp.label}`}
                  >
                    <Trash2 size={11} />
                  </button>
                </div>
                <div className="waypoint-timings">
                  <label>
                    <span>Walk (s)</span>
                    <input
                      type="number"
                      min={0.3}
                      max={20}
                      step={0.2}
                      value={wp.travelSec}
                      onChange={(e) =>
                        updateWaypoint(wp.id, {
                          travelSec: Math.max(0.2, Number(e.target.value) || 1.5),
                        })
                      }
                    />
                  </label>
                  <label>
                    <span>Hold (s)</span>
                    <input
                      type="number"
                      min={0}
                      max={15}
                      step={0.2}
                      value={wp.staySec}
                      onChange={(e) =>
                        updateWaypoint(wp.id, {
                          staySec: Math.max(0, Number(e.target.value) || 0),
                        })
                      }
                    />
                  </label>
                </div>
              </div>
            );
          })}

          <button
            type="button"
            className="secondary-full-btn preview-walk-btn"
            onClick={onPreviewWalk}
          >
            <Play size={11} /> Play Walk + Camera Blocking
          </button>
        </div>
      )}
    </div>
  );
};
