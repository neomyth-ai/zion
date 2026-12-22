import * as THREE from 'three';
import type { ActorActionKeyframe, ActorLifeConfig, StageActorNode } from '../types/stage';

export interface EvaluatedProceduralLife {
  enabled: boolean;
  chestBreathExpansion: number; // additive scale fraction (0..0.06)
  shoulderRiseM: number; // meters
  spinePitchRad: number;
  spineRollRad: number;
  hipSwayXM: number; // meters
  headYawRad: number;
  headPitchRad: number;
  headRollRad: number;
  eyeYawDeg: number;
  eyePitchDeg: number;
  blinkCloseAmount: number; // 0..1 additive eyelid closure
  leftArmGate: number; // 0..1 (0 when suppressed by IK)
  rightArmGate: number; // 0..1
}

export const ZERO_PROCEDURAL_LIFE: EvaluatedProceduralLife = {
  enabled: false,
  chestBreathExpansion: 0,
  shoulderRiseM: 0,
  spinePitchRad: 0,
  spineRollRad: 0,
  hipSwayXM: 0,
  headYawRad: 0,
  headPitchRad: 0,
  headRollRad: 0,
  eyeYawDeg: 0,
  eyePitchDeg: 0,
  blinkCloseAmount: 0,
  leftArmGate: 1,
  rightArmGate: 1,
};

export function hashStringToSeed(str: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return (h % 2147483647) || 1337;
}

function hashLattice(idx: number, seed: number): number {
  let h = (Math.imul(idx | 0, 374761393) + Math.imul(seed | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) | 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return (h / 2147483647.5) - 1.0; // [-1, +1]
}

export function seededValueNoise1D(x: number, seed: number): number {
  const i0 = Math.floor(x);
  const f = x - i0;
  const u = f * f * f * (f * (f * 6 - 15) + 10); // C2 quintic
  const a = hashLattice(i0, seed);
  const b = hashLattice(i0 + 1, seed);
  return a + (b - a) * u;
}

function multiOctaveNoise(t: number, freqHz: number, seed: number): number {
  return (
    0.72 * seededValueNoise1D(t * freqHz * 2.0, seed) +
    0.28 * seededValueNoise1D(t * freqHz * 4.37 + 17.3, seed ^ 0x9e3779b9)
  );
}

/**
 * Evaluates deterministic randomized blink pulse every ~blinkEveryS (randomized 0.72x..1.38x per cycle,
 * e.g. 3–6 s when blinkEveryS=4.2).
 */
function evaluateSeededBlink(tSec: number, blinkEveryS: number, seed: number): number {
  if (blinkEveryS <= 0.2) return 0;
  const basePeriod = Math.max(1.2, blinkEveryS);
  // Walk deterministic blink timestamps up to tSec + basePeriod (fast O(tSec/4) <= ~15 steps for 60s shot)
  let cursor = 0.65 + (hashLattice(0, seed ^ 0x517cc1b7) + 1) * 0.5 * basePeriod * 0.6;
  let idx = 1;
  const blinkDur = 0.16;
  while (cursor < tSec - blinkDur && idx < 500) {
    const jitter = 0.72 + ((hashLattice(idx, seed ^ 0x517cc1b7) + 1) * 0.5) * 0.66; // [0.72 .. 1.38] -> ~3.0..5.8s for 4.2s
    cursor += basePeriod * jitter;
    idx++;
  }
  const dt = tSec - cursor;
  if (dt >= 0 && dt <= blinkDur) {
    const u = dt / blinkDur;
    return Math.sin(u * Math.PI);
  }
  return 0;
}

function computeActionTrackSuppressionGates(
  track: ActorActionKeyframe[] | undefined,
  baseLeftIk: boolean,
  baseRightIk: boolean,
  tSec: number
): {
  bodyGate: number;
  headGate: number;
  faceGate: number;
  leftArmGate: number;
  rightArmGate: number;
} {
  let bodySupp = 0;
  let headSupp = 0;
  let faceSupp = 0;
  let leftArmSupp = baseLeftIk ? 1 : 0;
  let rightArmSupp = baseRightIk ? 1 : 0;

  if (Array.isArray(track) && track.length > 0) {
    const fadeOutSec = 0.3;
    let activeLeftIk = baseLeftIk;
    let activeRightIk = baseRightIk;
    const sorted = [...track].sort((a, b) => a.timeSec - b.timeSec);

    for (const beat of sorted) {
      const tBeat = Math.max(0, beat.timeSec);
      const trans = Math.max(0.06, beat.transitionSec ?? 0.34);
      const tStart = Math.max(0, tBeat - trans);

      let windowWeight = 0;
      if (tSec >= tStart && tSec <= tBeat) {
        windowWeight = 1.0;
      } else if (tSec > tBeat && tSec < tBeat + fadeOutSec) {
        const u = (tSec - tBeat) / fadeOutSec;
        windowWeight = 1.0 - u * u * (3 - 2 * u);
      }

      if (windowWeight > 0) {
        if (
          beat.pose !== undefined ||
          beat.torsoTwistDeg !== undefined ||
          beat.facingYawDeg !== undefined ||
          beat.turnToActorId !== undefined
        ) {
          bodySupp = Math.max(bodySupp, windowWeight);
        }
        if (
          beat.pose !== undefined ||
          beat.headYawDeg !== undefined ||
          beat.headPitchDeg !== undefined ||
          beat.lookAtActorId !== undefined
        ) {
          headSupp = Math.max(headSupp, windowWeight);
        }
        if (beat.face !== undefined) {
          faceSupp = Math.max(faceSupp, windowWeight);
        }
      }

      if (beat.leftHandTarget !== undefined) {
        if (beat.leftHandTarget !== null && tSec >= tStart) {
          activeLeftIk = true;
        } else if (beat.leftHandTarget === null) {
          if (tSec >= tBeat + fadeOutSec) {
            activeLeftIk = false;
          } else if (tSec > tBeat) {
            const u = (tSec - tBeat) / fadeOutSec;
            leftArmSupp = Math.max(leftArmSupp, 1.0 - u * u * (3 - 2 * u));
            activeLeftIk = false;
          }
        }
      }
      if (beat.rightHandTarget !== undefined) {
        if (beat.rightHandTarget !== null && tSec >= tStart) {
          activeRightIk = true;
        } else if (beat.rightHandTarget === null) {
          if (tSec >= tBeat + fadeOutSec) {
            activeRightIk = false;
          } else if (tSec > tBeat) {
            const u = (tSec - tBeat) / fadeOutSec;
            rightArmSupp = Math.max(rightArmSupp, 1.0 - u * u * (3 - 2 * u));
            activeRightIk = false;
          }
        }
      }
    }

    if (activeLeftIk) leftArmSupp = 1;
    if (activeRightIk) rightArmSupp = 1;
  }

  return {
    bodyGate: THREE.MathUtils.clamp(1 - bodySupp, 0, 1),
    headGate: THREE.MathUtils.clamp(1 - headSupp, 0, 1),
    faceGate: THREE.MathUtils.clamp(1 - faceSupp, 0, 1),
    leftArmGate: THREE.MathUtils.clamp(1 - leftArmSupp, 0, 1),
    rightArmGate: THREE.MathUtils.clamp(1 - rightArmSupp, 0, 1),
  };
}

export function resolveActorLifeDefaults(actor: StageActorNode): Required<ActorLifeConfig> {
  const isGlb = actor.renderMode === 'glb' || Boolean(actor.glbUrl);
  const raw = actor.life || {};
  return {
    enabled: raw.enabled !== undefined ? Boolean(raw.enabled) : !isGlb,
    breathAmp: THREE.MathUtils.clamp(raw.breathAmp ?? 0.42, 0, 1),
    breathRateHz: THREE.MathUtils.clamp(raw.breathRateHz ?? 0.32, 0.08, 2.0),
    weightShiftAmp: THREE.MathUtils.clamp(raw.weightShiftAmp ?? 0.35, 0, 1),
    headDriftDeg: THREE.MathUtils.clamp(raw.headDriftDeg ?? 1.75, 0, 8),
    eyeDriftDeg: THREE.MathUtils.clamp(raw.eyeDriftDeg ?? 2.2, 0, 12),
    blinkEveryS: Math.max(0, raw.blinkEveryS ?? 4.2),
    seed:
      raw.seed !== undefined && Number.isFinite(Number(raw.seed))
        ? Math.trunc(Number(raw.seed))
        : hashStringToSeed(actor.id || actor.name || 'actor'),
  };
}

export function evaluateActorProceduralLifeAtTime(
  actor: StageActorNode,
  tSec: number,
  walkBlend: number
): EvaluatedProceduralLife {
  const cfg = resolveActorLifeDefaults(actor);
  if (!cfg.enabled) {
    return ZERO_PROCEDURAL_LIFE;
  }

  const gates = computeActionTrackSuppressionGates(
    actor.actionTrack,
    Boolean(actor.leftHandTarget),
    Boolean(actor.rightHandTarget),
    tSec
  );

  const h = actor.heightMeters ?? 1.8;
  const seed = cfg.seed;
  const phaseOffset = ((seed % 997) / 997) * Math.PI * 2;
  const d2r = THREE.MathUtils.degToRad;

  // Respiratory wave: asymmetric inhale/exhale + subtle seeded rate drift so it never locks static
  const omega = cfg.breathRateHz * Math.PI * 2;
  const rawSin = Math.sin(tSec * omega + phaseOffset);
  const breathMod = 0.85 + 0.15 * seededValueNoise1D(tSec * 0.45, seed ^ 0x13579bdf);
  const breathWave = (0.5 + 0.5 * rawSin + 0.14 * Math.sin(tSec * omega * 2 + phaseOffset)) * breathMod;

  const standWeight = THREE.MathUtils.clamp(1 - walkBlend * 0.85, 0.15, 1);
  const bodyGate = gates.bodyGate;
  const headGate = gates.headGate;
  const faceGate = gates.faceGate;

  const chestBreathExpansion = 0.085 * cfg.breathAmp * breathWave * bodyGate;
  const shoulderRiseM = h * 0.0085 * cfg.breathAmp * (breathWave - 0.5) * bodyGate;
  const spinePitchRad =
    d2r(-1.6 * cfg.breathAmp * (breathWave - 0.5)) * bodyGate +
    d2r(0.75 * cfg.weightShiftAmp * multiOctaveNoise(tSec, 0.38, seed + 11)) *
      bodyGate *
      standWeight;

  // Weight shift across stance (hip lateral sway + contrapposto spine roll)
  const weightNoise = multiOctaveNoise(tSec, 0.34, seed + 29);
  const hipSwayXM = h * 0.011 * cfg.weightShiftAmp * weightNoise * bodyGate * standWeight;
  const spineRollRad = d2r(-1.8 * cfg.weightShiftAmp * weightNoise) * bodyGate * standWeight;

  // Head idle drift (<= 2° default, organic multi-octave seeded value noise on yaw, pitch, roll)
  const headYawDeg =
    cfg.headDriftDeg * multiOctaveNoise(tSec, 0.52, seed + 53) * headGate;
  const headPitchDeg =
    cfg.headDriftDeg * 0.78 * multiOctaveNoise(tSec, 0.61, seed + 79) * headGate;
  const headRollDeg =
    cfg.headDriftDeg * 0.45 * multiOctaveNoise(tSec, 0.44, seed + 103) * headGate;

  // Eye micro-drift & seeded 3–6s blink
  const eyeYawDeg =
    cfg.eyeDriftDeg * multiOctaveNoise(tSec, 0.85, seed + 131) * faceGate;
  const eyePitchDeg =
    cfg.eyeDriftDeg * 0.65 * multiOctaveNoise(tSec, 0.74, seed + 157) * faceGate;
  const blinkCloseAmount =
    evaluateSeededBlink(tSec, cfg.blinkEveryS, seed + 193) * faceGate;

  return {
    enabled: true,
    chestBreathExpansion,
    shoulderRiseM,
    spinePitchRad,
    spineRollRad,
    hipSwayXM,
    headYawRad: d2r(headYawDeg),
    headPitchRad: d2r(headPitchDeg),
    headRollRad: d2r(headRollDeg),
    eyeYawDeg,
    eyePitchDeg,
    blinkCloseAmount,
    leftArmGate: gates.leftArmGate,
    rightArmGate: gates.rightArmGate,
  };
}
