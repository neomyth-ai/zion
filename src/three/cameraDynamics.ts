import * as THREE from 'three';
import type {
  CameraDynamicsConfig,
  CameraImpulse,
  SpeedRampPresetId,
  SpeedRampSegment,
} from '../types/stage';

export const EMPTY_CAMERA_DYNAMICS: CameraDynamicsConfig = {
  speedRamps: [],
  normalizeDuration: true,
  impulses: [],
};

/**
 * Generates ready-to-shoot speed-ramp curves scaled proportionally to `totalDurationSec`.
 */
export function buildSpeedRampPreset(
  preset: SpeedRampPresetId,
  totalDurationSec: number
): SpeedRampSegment[] {
  const d = Math.max(1.0, totalDurationSec || 3.0);
  switch (preset) {
    case 'bullet_time_whip':
      // Slow-mo tension -> 4.6x whip acceleration -> hero bullet-time freeze
      return [
        { startSec: 0, endSec: round2(d * 0.32), speedMultiplier: 0.35 },
        { startSec: round2(d * 0.32), endSec: round2(d * 0.62), speedMultiplier: 4.6 },
        { startSec: round2(d * 0.62), endSec: round2(d), speedMultiplier: 0.22 },
      ];
    case 'whip_snap_hitstop':
      // Normal lead-in -> violent 5.5x whip -> razor hit-stop settle
      return [
        { startSec: 0, endSec: round2(d * 0.25), speedMultiplier: 0.9 },
        { startSec: round2(d * 0.25), endSec: round2(d * 0.52), speedMultiplier: 5.5 },
        { startSec: round2(d * 0.52), endSec: round2(d * 0.72), speedMultiplier: 0.14 },
        { startSec: round2(d * 0.72), endSec: round2(d), speedMultiplier: 0.85 },
      ];
    case 'slow_mo_impact':
      // Fast charge-in -> ultra-slow 0.18x impact crest -> normal follow-through
      return [
        { startSec: 0, endSec: round2(d * 0.38), speedMultiplier: 2.6 },
        { startSec: round2(d * 0.38), endSec: round2(d * 0.75), speedMultiplier: 0.18 },
        { startSec: round2(d * 0.75), endSec: round2(d), speedMultiplier: 1.1 },
      ];
    case 'ramp_in_out':
      // Smooth slow-fast-slow action arc
      return [
        { startSec: 0, endSec: round2(d * 0.28), speedMultiplier: 0.45 },
        { startSec: round2(d * 0.28), endSec: round2(d * 0.72), speedMultiplier: 2.4 },
        { startSec: round2(d * 0.72), endSec: round2(d), speedMultiplier: 0.45 },
      ];
    case 'none':
    default:
      return [];
  }
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Evaluates smoothed instantaneous speed multiplier `s(t)` at `t` with C1 feathering
 * (`featherSec = 0.12s`) across segment boundaries so speed-ramps NEVER cause instantaneous
 * acceleration spikes in 24fps optical flow.
 */
function sampleSmoothedSpeedMultiplier(
  t: number,
  segments: SpeedRampSegment[]
): number {
  if (segments.length === 0) return 1.0;

  // Base piecewise speed
  const feather = 0.11;
  let weightedSum = 0;
  let weightTotal = 0;

  // Sample 7 taps across [-feather .. +feather] for smooth C1 ramp transitions
  for (let k = -3; k <= 3; k++) {
    const sampleT = t + (k / 3) * feather;
    const w = Math.exp(-0.5 * (k * k) * 0.45);
    let mult = 1.0;
    for (const seg of segments) {
      if (sampleT >= seg.startSec && sampleT <= seg.endSec) {
        mult = THREE.MathUtils.clamp(seg.speedMultiplier, 0.05, 8.0);
        break;
      }
    }
    weightedSum += mult * w;
    weightTotal += w;
  }

  return weightTotal > 0 ? weightedSum / weightTotal : 1.0;
}

/**
 * Integrates `s(t)` from `0` to `timeSec` via 128-step trapezoidal integration.
 * When `normalizeDuration !== false`, normalizes the integral so `t = 0 -> 0` and
 * `t = totalDurationSec -> totalDurationSec`, ensuring every keyframe mark is still reached
 * inside the exact shot duration while redistributing velocity non-linearly!
 */
export function warpTimeWithSpeedRamps(
  timeSec: number,
  totalDurationSec: number,
  dynamics?: CameraDynamicsConfig | null
): number {
  const dur = Math.max(0.05, totalDurationSec);
  const clampedT = THREE.MathUtils.clamp(timeSec, 0, dur);
  const ramps = dynamics?.speedRamps;
  if (!ramps || ramps.length === 0) {
    return clampedT;
  }

  const steps = 128;
  const dt = dur / steps;
  let integralAtT = 0;
  let totalIntegral = 0;

  let prevSpeed = sampleSmoothedSpeedMultiplier(0, ramps);
  for (let i = 1; i <= steps; i++) {
    const tCurr = i * dt;
    const currSpeed = sampleSmoothedSpeedMultiplier(tCurr, ramps);
    const area = 0.5 * (prevSpeed + currSpeed) * dt;

    if (tCurr <= clampedT) {
      integralAtT += area;
    } else if (tCurr - dt < clampedT) {
      const frac = (clampedT - (tCurr - dt)) / dt;
      const midSpeed = THREE.MathUtils.lerp(prevSpeed, currSpeed, frac);
      integralAtT += 0.5 * (prevSpeed + midSpeed) * (frac * dt);
    }

    totalIntegral += area;
    prevSpeed = currSpeed;
  }

  if (totalIntegral < 1e-5) return clampedT;

  if (dynamics?.normalizeDuration !== false) {
    return THREE.MathUtils.clamp((integralAtT / totalIntegral) * dur, 0, dur);
  }
  return THREE.MathUtils.clamp(integralAtT, 0, dur);
}

export interface EvaluatedImpulseOffset {
  localOffset: THREE.Vector3; // camera-local [right, up, back] meters
  deltaPitchDeg: number;
  deltaYawDeg: number;
  deltaRollDeg: number;
  deltaFocalMm: number;
}

/**
 * Evaluates all active physical Camera Impact Impulses at `timeSec` (using real unwarped
 * wall-clock `timeSec` so impacts land on exact editorial frame numbers!).
 */
export function evaluateCameraImpulsesAtTime(
  timeSec: number,
  impulses?: CameraImpulse[] | null
): EvaluatedImpulseOffset {
  const out: EvaluatedImpulseOffset = {
    localOffset: new THREE.Vector3(0, 0, 0),
    deltaPitchDeg: 0,
    deltaYawDeg: 0,
    deltaRollDeg: 0,
    deltaFocalMm: 0,
  };
  if (!impulses || impulses.length === 0) return out;

  for (let idx = 0; idx < impulses.length; idx++) {
    const imp = impulses[idx];
    const dt = timeSec - imp.timeSec;
    const dur = Math.max(0.12, imp.durationSec ?? 0.44);
    if (dt < -0.01 || dt > dur) continue;

    // Sharp attack (15ms rise) + exponential physical spring decay
    const attack = dt < 0 ? 0 : THREE.MathUtils.smoothstep(dt, 0, 0.018);
    const u = Math.max(0, dt) / dur;
    const decay = Math.exp(-4.2 * u) * (1 - u);
    const amp = THREE.MathUtils.clamp(imp.intensity, 0.05, 3.5) * attack * decay;

    const freq = THREE.MathUtils.clamp(imp.frequencyHz ?? 18.5, 4, 42);
    const phase = Math.max(0, dt) * freq * Math.PI * 2 + idx * 1.37;
    const waveA = Math.sin(phase);
    const waveB = Math.cos(phase * 1.31 + 0.6);
    const waveC = Math.sin(phase * 0.77 + 1.1);

    const dir = imp.direction ?? 'omni';

    if (dir === 'vertical') {
      out.localOffset.y += waveA * 0.065 * amp;
      out.deltaPitchDeg += waveA * 2.4 * amp;
      out.deltaRollDeg += waveC * 0.9 * amp;
    } else if (dir === 'lateral') {
      out.localOffset.x += waveA * 0.07 * amp;
      out.deltaYawDeg += waveA * 2.5 * amp;
      out.deltaRollDeg += waveB * 1.8 * amp;
    } else if (dir === 'axial_punch') {
      // Forward Z punch toward subject (-Z in Three.js camera-local space)
      const punchEnv = Math.sin(Math.min(1, u * 2.4) * Math.PI) * Math.exp(-2.5 * u);
      const rawAmp = THREE.MathUtils.clamp(imp.intensity, 0.05, 3.5) * attack;
      out.localOffset.z -= 0.14 * punchEnv * rawAmp;
      out.localOffset.y += waveA * 0.025 * amp;
      out.deltaRollDeg += waveB * 1.5 * amp;
      out.deltaFocalMm += (imp.focalPunchMm ?? 6.5) * punchEnv * Math.min(1.6, rawAmp);
    } else if (dir === 'rotational_roll') {
      out.deltaRollDeg += waveA * 5.2 * amp;
      out.deltaPitchDeg += waveB * 1.1 * amp;
    } else {
      // 'omni' full-spectrum cinema impact shockwave
      out.localOffset.x += waveB * 0.048 * amp;
      out.localOffset.y += waveA * 0.058 * amp;
      out.localOffset.z -= Math.abs(waveC) * 0.045 * amp;
      out.deltaPitchDeg += waveA * 2.1 * amp;
      out.deltaYawDeg += waveB * 1.6 * amp;
      out.deltaRollDeg += waveC * 2.8 * amp;
      if (imp.focalPunchMm) {
        out.deltaFocalMm += imp.focalPunchMm * decay * attack;
      }
    }
  }

  return out;
}

export function describeDynamicsForPrompt(
  dynamics?: CameraDynamicsConfig | null
): string[] {
  if (!dynamics) return [];
  const lines: string[] = [];
  if (dynamics.speedRamps && dynamics.speedRamps.length > 0) {
    const desc = dynamics.speedRamps
      .map(
        (r) =>
          `${r.startSec.toFixed(1)}s–${r.endSec.toFixed(1)}s @ ${r.speedMultiplier.toFixed(2)}x`
      )
      .join(' → ');
    lines.push(`Speed-Ramp Curve: ${desc}.`);
  }
  if (dynamics.impulses && dynamics.impulses.length > 0) {
    const desc = dynamics.impulses
      .map(
        (imp) =>
          `t=${imp.timeSec.toFixed(2)}s (${imp.direction ?? 'omni'} shockwave, ${imp.intensity.toFixed(1)}x)`
      )
      .join(', ');
    lines.push(`Impact Camera Impulses: ${desc}.`);
  }
  return lines;
}
