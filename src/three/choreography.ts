import * as THREE from 'three';
import type {
  AspectRatio,
  CameraDynamicsConfig,
  CameraKeyframe,
  EaseCurve,
  ShotTemplateId,
  StageActorNode,
} from '../types/stage';
import {
  focalLengthToVerticalFov,
  getRigLabel,
  type RigSettings,
} from './cameraPhysics';
import { getActorFocusPoint } from './clayBuilder';
import {
  computeMaxActorsMotionDurationSec,
  evaluateActorsAtTime,
} from './actorMotion';
import {
  evaluateCameraImpulsesAtTime,
  warpTimeWithSpeedRamps,
} from './cameraDynamics';
import {
  buildHonestCameraShotText,
  buildPerformanceSectionText,
  composeStructuredPromptTxt,
} from '../shared/promptWriter';
import { buildShotFromCatalog } from '../data/shotCatalog';

export interface TimelineSpan {
  kind: 'stay' | 'chain';
  startSec: number;
  endSec: number;
  durationSec: number;
  startIdx: number;
  endIdx: number;
  ease: EaseCurve;
}

export interface EvaluatedPose {
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  yaw: number;
  pitch: number;
  roll: number;
  focalLengthMm: number;
  apertureFStop?: number;
  focusDistanceM?: number;
  activeKeyframeId: string | null;
  phaseLabel: string;
  warpedTimeSec?: number;
}

/**
 * Cinema-grade ease curves with mandatory boundary feathering so transitions out of
 * a Hold (u = 0) and into a Stay (u = 1) NEVER suffer an instantaneous velocity step.
 */
export function applyEase(u: number, ease: EaseCurve): number {
  const t = THREE.MathUtils.clamp(u, 0, 1);
  // Minimum-jerk quintic (C2) & minimum-snap septic (C3) building blocks:
  // both guarantee f'(0)=f'(1)=0 AND f''(0)=f''(1)=0 (zero velocity step AND zero acceleration step!)
  const quintic = t * t * t * (t * (t * 6 - 15) + 10);
  const septic = t * t * t * t * (35 - 84 * t + 70 * t * t - 20 * t * t * t);

  switch (ease) {
    case 'linear': {
      // Constant-speed dolly body with C2 quintic acceleration/deceleration ramps (22% each end)
      const r = 0.22;
      if (t < r) {
        const s = t / r;
        const rampIntegral = s * s * s * s * (2.5 - 2 * s + 0.5 * s * s);
        return (0.5 * r * rampIntegral) / (1 - r);
      }
      if (t > 1 - r) {
        const s = (1 - t) / r;
        const rampIntegral = s * s * s * s * (2.5 - 2 * s + 0.5 * s * s);
        return 1 - (0.5 * r * rampIntegral) / (1 - r);
      }
      return (t - 0.5 * r) / (1 - r);
    }
    case 'easeIn': {
      // C2 asymmetric slow-build launch + zero-jerk cushion into Stay
      const warped = Math.pow(t, 1.45);
      return warped * warped * warped * (warped * (warped * 6 - 15) + 10);
    }
    case 'easeOut': {
      // C2 soft feather out of Hold + long gradual cushion settle into Stay
      const warped = 1 - Math.pow(1 - t, 1.45);
      return warped * warped * warped * (warped * (warped * 6 - 15) + 10);
    }
    case 'whip': {
      // High-velocity cinema whip center with C3 zero-snap launch & landing
      return septic * septic * (3 - 2 * septic);
    }
    case 'settle': {
      if (t <= 0) return 0;
      if (t >= 1) return 1;
      const peakU = 0.78;
      const peakVal = 1.036;
      if (t <= peakU) {
        const s = t / peakU;
        return peakVal * (s * s * s * (s * (s * 6 - 15) + 10));
      }
      const s = (t - peakU) / (1 - peakU);
      return peakVal - (peakVal - 1.0) * (s * s * s * (s * (s * 6 - 15) + 10));
    }
    case 'easeInOut':
    default: {
      // Blend C2 quintic + C3 septic + integrated sin^2 (t - sin(2*pi*t)/(2*pi)):
      // zero velocity, zero acceleration, and near-zero jerk at both Hold exit and Stay arrival
      const sin2Integral = t - Math.sin(2 * Math.PI * t) / (2 * Math.PI);
      return 0.45 * quintic + 0.35 * septic + 0.2 * sin2Integral;
    }
  }
}

export function computeTimelineSpans(keyframes: CameraKeyframe[]): {
  spans: TimelineSpan[];
  totalDurationSec: number;
  keyframeTimestamps: number[];
} {
  if (keyframes.length === 0) {
    return { spans: [], totalDurationSec: 0, keyframeTimestamps: [] };
  }

  const keyframeTimestamps = new Array<number>(keyframes.length).fill(0);

  if (keyframes.length === 1) {
    const dur = Math.max(0.5, keyframes[0].staySec || 2.0);
    return {
      spans: [
        {
          kind: 'stay',
          startSec: 0,
          endSec: dur,
          durationSec: dur,
          startIdx: 0,
          endIdx: 0,
          ease: 'linear',
        },
      ],
      totalDurationSec: dur,
      keyframeTimestamps: [0],
    };
  }

  const spans: TimelineSpan[] = [];
  let cursor = 0;
  let i = 0;

  while (i < keyframes.length) {
    keyframeTimestamps[i] = cursor;
    const kf = keyframes[i];
    const stay = Math.max(0, kf.staySec);

    if (stay > 0.001) {
      spans.push({
        kind: 'stay',
        startSec: cursor,
        endSec: cursor + stay,
        durationSec: stay,
        startIdx: i,
        endIdx: i,
        ease: 'linear',
      });
      cursor += stay;
    }

    if (i >= keyframes.length - 1) {
      break;
    }

    const chainStart = i;
    let chainEnd = i + 1;
    let chainDur = Math.max(0.15, keyframes[i].travelSec);

    while (
      chainEnd < keyframes.length - 1 &&
      Math.max(0, keyframes[chainEnd].staySec) <= 0.001
    ) {
      keyframeTimestamps[chainEnd] = cursor + chainDur;
      chainDur += Math.max(0.15, keyframes[chainEnd].travelSec);
      chainEnd++;
    }

    spans.push({
      kind: 'chain',
      startSec: cursor,
      endSec: cursor + chainDur,
      durationSec: chainDur,
      startIdx: chainStart,
      endIdx: chainEnd,
      ease: keyframes[chainStart].ease,
    });

    cursor += chainDur;
    i = chainEnd;
  }

  if (cursor < 0.1) cursor = 1.0;
  return { spans, totalDurationSec: cursor, keyframeTimestamps };
}

function resolveKeyframeWorldFocus(
  kf: CameraKeyframe,
  actors: StageActorNode[]
): THREE.Vector3 | null {
  if (kf.aimWorldPoint && kf.aimWorldPoint.length === 3) {
    return new THREE.Vector3(...kf.aimWorldPoint);
  }
  if (kf.targetActorId) {
    const actor = actors.find((a) => a.id === kf.targetActorId);
    if (actor) {
      return getActorFocusPoint(actor, kf.aimBone ?? 'eyes');
    }
  }
  return null;
}

export function resolveKeyframeEuler(
  kf: CameraKeyframe,
  pos: THREE.Vector3,
  actors: StageActorNode[]
): { yaw: number; pitch: number; roll: number } {
  const focus = resolveKeyframeWorldFocus(kf, actors);
  if (focus) {
    const diff = focus.sub(pos);
    const horiz = Math.max(0.001, Math.hypot(diff.x, diff.z));
    const yaw =
      THREE.MathUtils.radToDeg(Math.atan2(-diff.x, -diff.z)) +
      (kf.framingOffsetYaw || 0);
    const pitch = THREE.MathUtils.clamp(
      THREE.MathUtils.radToDeg(Math.atan2(diff.y, horiz)) +
        (kf.framingOffsetPitch || 0),
      -85,
      85
    );
    return { yaw, pitch, roll: kf.roll };
  }
  return { yaw: kf.yaw, pitch: kf.pitch, roll: kf.roll };
}

function eulerDegToQuat(yaw: number, pitch: number, roll: number): THREE.Quaternion {
  const e = new THREE.Euler(
    THREE.MathUtils.degToRad(pitch),
    THREE.MathUtils.degToRad(yaw),
    THREE.MathUtils.degToRad(roll),
    'YXZ'
  );
  return new THREE.Quaternion().setFromEuler(e);
}

function quatToEulerDeg(q: THREE.Quaternion): {
  yaw: number;
  pitch: number;
  roll: number;
} {
  const e = new THREE.Euler(0, 0, 0, 'YXZ').setFromQuaternion(q, 'YXZ');
  return {
    pitch: THREE.MathUtils.radToDeg(e.x),
    yaw: THREE.MathUtils.radToDeg(e.y),
    roll: THREE.MathUtils.radToDeg(e.z),
  };
}

/**
 * Evaluates a continuous keyframe-index coordinate `kfCursor` in `[0, N - 1]` at `timeSec`.
 * Mapping time -> continuous keyframe index lets ALL keyframes share ONE unified 3D
 * Centripetal Catmull-Rom spatial spline (so intermediate Stays never create sharp
 * straight-line spatial corners!).
 */
function mapTimeToContinuousKeyframeIndex(
  timeSec: number,
  keyframes: CameraKeyframe[],
  spans: TimelineSpan[],
  totalDurationSec: number
): {
  kfCursor: number; // continuous index in [0 .. keyframes.length - 1]
  activeKeyframeId: string | null;
  phaseLabel: string;
} {
  if (keyframes.length === 0 || spans.length === 0) {
    return { kfCursor: 0, activeKeyframeId: null, phaseLabel: 'NO MARKS' };
  }
  if (keyframes.length === 1) {
    return {
      kfCursor: 0,
      activeKeyframeId: keyframes[0].id,
      phaseLabel: `STAY @ ${keyframes[0].label}`,
    };
  }

  const clampedT = THREE.MathUtils.clamp(timeSec, 0, totalDurationSec);
  const span =
    spans.find((s, idx) =>
      idx === spans.length - 1 ? true : clampedT < s.endSec
    ) ?? spans[spans.length - 1];

  if (span.kind === 'stay') {
    const kf = keyframes[span.startIdx];
    return {
      kfCursor: span.startIdx,
      activeKeyframeId: kf.id,
      phaseLabel: `STAY @ ${kf.label}`,
    };
  }

  const rawU =
    span.durationSec > 1e-5 ? (clampedT - span.startSec) / span.durationSec : 1;
  const easedU = applyEase(rawU, span.ease);

  // Map easedU across sub-segments [startIdx .. endIdx] weighted by travelSec
  let totalChainDur = 0;
  const segDurations: number[] = [];
  for (let k = span.startIdx; k < span.endIdx; k++) {
    const d = Math.max(0.15, keyframes[k].travelSec);
    segDurations.push(d);
    totalChainDur += d;
  }

  const targetTime = easedU * totalChainDur;
  let acc = 0;
  let segOffset = 0;
  let localS = 0;

  for (let m = 0; m < segDurations.length; m++) {
    const d = segDurations[m];
    if (targetTime <= acc + d || m === segDurations.length - 1) {
      segOffset = m;
      localS = d > 1e-5 ? THREE.MathUtils.clamp((targetTime - acc) / d, 0, 1) : 1;
      break;
    }
    acc += d;
  }

  const idxA = span.startIdx + segOffset;
  const idxB = Math.min(keyframes.length - 1, idxA + 1);
  return {
    kfCursor: idxA + localS,
    activeKeyframeId: localS < 0.5 ? keyframes[idxA].id : keyframes[idxB].id,
    phaseLabel: `TRAVEL ${keyframes[idxA].label} → ${keyframes[idxB].label}`,
  };
}

/**
 * Evaluates spatial position along ONE unified 3D Centripetal Catmull-Rom curve spanning
 * all distinct keyframe positions, parameterized cleanly per segment `[idxA, idxB]`.
 */
function evaluateGlobalSplinePosition(
  kfCursor: number,
  keyframes: CameraKeyframe[]
): THREE.Vector3 {
  const n = keyframes.length;
  if (n === 0) return new THREE.Vector3(0, 1.6, 5);
  if (n === 1) return new THREE.Vector3(...keyframes[0].position);

  const clamped = THREE.MathUtils.clamp(kfCursor, 0, n - 1);
  if (n === 2) {
    const p0 = new THREE.Vector3(...keyframes[0].position);
    const p1 = new THREE.Vector3(...keyframes[1].position);
    return p0.lerp(p1, clamped);
  }

  const idx = Math.min(n - 2, Math.floor(clamped));
  const u = clamped - idx;

  // Centripetal Catmull-Rom 4-point local evaluation with phantom mirrored endpoints:
  // passes EXACTLY through keyframes[idx] at u=0 and keyframes[idx+1] at u=1 with C1 tangent continuity!
  const p1 = new THREE.Vector3(...keyframes[idx].position);
  const p2 = new THREE.Vector3(...keyframes[idx + 1].position);
  const p0 =
    idx > 0
      ? new THREE.Vector3(...keyframes[idx - 1].position)
      : p1.clone().multiplyScalar(2).sub(p2);
  const p3 =
    idx + 2 < n
      ? new THREE.Vector3(...keyframes[idx + 2].position)
      : p2.clone().multiplyScalar(2).sub(p1);

  const segLen = p1.distanceTo(p2);
  if (segLen < 1e-4) return p1.clone();

  // Centripetal knot spacing (alpha = 0.5) prevents cusps and overshoot loops
  const d01 = Math.max(1e-3, Math.sqrt(p0.distanceTo(p1)));
  const d12 = Math.max(1e-3, Math.sqrt(segLen));
  const d23 = Math.max(1e-3, Math.sqrt(p2.distanceTo(p3)));

  const t0 = 0;
  const t1 = t0 + d01;
  const t2 = t1 + d12;
  const t3 = t2 + d23;
  const t = THREE.MathUtils.lerp(t1, t2, u);

  const A1 = p0
    .clone()
    .multiplyScalar((t1 - t) / (t1 - t0))
    .addScaledVector(p1, (t - t0) / (t1 - t0));
  const A2 = p1
    .clone()
    .multiplyScalar((t2 - t) / (t2 - t1))
    .addScaledVector(p2, (t - t1) / (t2 - t1));
  const A3 = p2
    .clone()
    .multiplyScalar((t3 - t) / (t3 - t2))
    .addScaledVector(p3, (t - t2) / (t3 - t2));

  const B1 = A1.clone()
    .multiplyScalar((t2 - t) / (t2 - t0))
    .addScaledVector(A2, (t - t0) / (t2 - t0));
  const B2 = A2.clone()
    .multiplyScalar((t3 - t) / (t3 - t1))
    .addScaledVector(A3, (t - t1) / (t3 - t1));

  return B1.multiplyScalar((t2 - t) / (t2 - t1)).addScaledVector(
    B2,
    (t - t1) / (t2 - t1)
  );
}

function evaluatePoseAtKeyframeCursor(
  kfCursor: number,
  keyframes: CameraKeyframe[],
  actors: StageActorNode[],
  activeKeyframeId: string | null,
  phaseLabel: string
): EvaluatedPose {
  const n = keyframes.length;
  if (n === 0) {
    return {
      position: new THREE.Vector3(0, 1.6, 5),
      quaternion: new THREE.Quaternion(),
      yaw: 0,
      pitch: 0,
      roll: 0,
      focalLengthMm: 35,
      activeKeyframeId: null,
      phaseLabel: 'NO MARKS',
    };
  }

  const clamped = THREE.MathUtils.clamp(kfCursor, 0, n - 1);
  const pos = evaluateGlobalSplinePosition(clamped, keyframes);

  if (n === 1) {
    const kf = keyframes[0];
    const { yaw, pitch, roll } = resolveKeyframeEuler(kf, pos, actors);
    return {
      position: pos,
      quaternion: eulerDegToQuat(yaw, pitch, roll),
      yaw,
      pitch,
      roll,
      focalLengthMm: kf.focalLengthMm,
      activeKeyframeId: kf.id,
      phaseLabel,
    };
  }

  const idxA = Math.min(n - 2, Math.floor(clamped));
  const idxB = idxA + 1;
  const localS = clamped - idxA;
  const kfA = keyframes[idxA];
  const kfB = keyframes[idxB];

  const focalLengthMm = Math.exp(
    THREE.MathUtils.lerp(
      Math.log(Math.max(12, kfA.focalLengthMm)),
      Math.log(Math.max(12, kfB.focalLengthMm)),
      localS
    )
  );

  let quat: THREE.Quaternion;
  const focusA = resolveKeyframeWorldFocus(kfA, actors);
  const focusB = resolveKeyframeWorldFocus(kfB, actors);

  // Smooth 3D world-space focus transfer across bone landmarks (e.g. feet -> weapon_tip -> eyes)
  // AND across two tracked actors (e.g. Hero -> Villain) with zero angular discontinuity!
  if (focusA && focusB) {
    const focus = focusA.lerp(focusB, localS);
    const diff = focus.sub(pos);
    const horiz = Math.max(0.001, Math.hypot(diff.x, diff.z));
    const offsetYaw = THREE.MathUtils.lerp(
      kfA.framingOffsetYaw || 0,
      kfB.framingOffsetYaw || 0,
      localS
    );
    const offsetPitch = THREE.MathUtils.lerp(
      kfA.framingOffsetPitch || 0,
      kfB.framingOffsetPitch || 0,
      localS
    );
    const roll = THREE.MathUtils.lerp(kfA.roll, kfB.roll, localS);
    const yaw = THREE.MathUtils.radToDeg(Math.atan2(-diff.x, -diff.z)) + offsetYaw;
    const pitch = THREE.MathUtils.clamp(
      THREE.MathUtils.radToDeg(Math.atan2(diff.y, horiz)) + offsetPitch,
      -85,
      85
    );
    quat = eulerDegToQuat(yaw, pitch, roll);
  } else {
    quat = evaluateGlobalSplineQuaternion(clamped, keyframes, actors);
  }

  const extracted = quatToEulerDeg(quat);
  return {
    position: pos,
    quaternion: quat,
    yaw: extracted.yaw,
    pitch: extracted.pitch,
    roll: extracted.roll,
    focalLengthMm,
    activeKeyframeId,
    phaseLabel,
  };
}

function evaluateGlobalSplineQuaternion(
  kfCursor: number,
  keyframes: CameraKeyframe[],
  actors: StageActorNode[]
): THREE.Quaternion {
  const n = keyframes.length;
  const idx = Math.min(n - 2, Math.floor(kfCursor));
  const u = kfCursor - idx;

  const quatAt = (i: number) => {
    const clampedIdx = THREE.MathUtils.clamp(i, 0, n - 1);
    const kf = keyframes[clampedIdx];
    const e = resolveKeyframeEuler(kf, new THREE.Vector3(...kf.position), actors);
    return eulerDegToQuat(e.yaw, e.pitch, e.roll);
  };

  const q1 = quatAt(idx);
  const q2 = quatAt(idx + 1);
  if (q1.dot(q2) < 0) q2.set(-q2.x, -q2.y, -q2.z, -q2.w);

  if (n === 2) {
    return q1.clone().slerp(q2, u);
  }

  const q0 = idx > 0 ? quatAt(idx - 1) : q1.clone();
  if (q0.dot(q1) < 0) q0.set(-q0.x, -q0.y, -q0.z, -q0.w);

  const q3 = idx + 2 < n ? quatAt(idx + 2) : q2.clone();
  if (q3.dot(q2) < 0) q3.set(-q3.x, -q3.y, -q3.z, -q3.w);

  const v0 = new THREE.Vector4(q0.x, q0.y, q0.z, q0.w);
  const v1 = new THREE.Vector4(q1.x, q1.y, q1.z, q1.w);
  const v2 = new THREE.Vector4(q2.x, q2.y, q2.z, q2.w);
  const v3 = new THREE.Vector4(q3.x, q3.y, q3.z, q3.w);

  const u2 = u * u;
  const u3 = u2 * u;
  const out = new THREE.Vector4(0, 0, 0, 0)
    .addScaledVector(v1, 2)
    .addScaledVector(v2.clone().sub(v0), u)
    .addScaledVector(
      v0
        .clone()
        .multiplyScalar(2)
        .sub(v1.clone().multiplyScalar(5))
        .addScaledVector(v2, 4)
        .sub(v3),
      u2
    )
    .addScaledVector(
      v1
        .clone()
        .multiplyScalar(3)
        .sub(v0)
        .sub(v2.clone().multiplyScalar(3))
        .add(v3),
      u3
    )
    .multiplyScalar(0.5);

  return new THREE.Quaternion(out.x, out.y, out.z, out.w).normalize();
}

// 25-tap dense normalized Gaussian fluid-damping weights (<18ms tap spacing = zero sub-frame stepping!)
const GAUSS_OFFSETS = Array.from({ length: 25 }, (_, i) => -1 + (2 * i) / 24);
const GAUSS_WEIGHTS = GAUSS_OFFSETS.map((x) => Math.exp(-2.4 * x * x));
const GAUSS_SUM = GAUSS_WEIGHTS.reduce((a, b) => a + b, 0);
const NORM_GAUSS_WEIGHTS = GAUSS_WEIGHTS.map((w) => w / GAUSS_SUM);

/**
 * Evaluates the deterministic camera pose at `timeSec`.
 * Convolves the timeline trajectory with a deterministic Gaussian fluid-head mass kernel
 * so Hold -> Travel -> Stay transitions feather seamlessly with C-infinity continuity
 * (zero velocity step, zero acceleration jerk, zero overshoot), then layers local-quaternion
 * Rig Stabilization physics on top.
 */
export function evaluateChoreographyAtTime(
  timeSec: number,
  keyframes: CameraKeyframe[],
  actors: StageActorNode[],
  rig: RigSettings,
  dynamics?: CameraDynamicsConfig | null
): EvaluatedPose {
  const { spans, totalDurationSec } = computeTimelineSpans(keyframes);
  const maxDur = Math.max(
    totalDurationSec,
    computeMaxActorsMotionDurationSec(actors)
  );
  if (keyframes.length === 0 || spans.length === 0) {
    return evaluatePoseAtKeyframeCursor(0, keyframes, actors, null, 'NO MARKS');
  }

  // v3 Feature #3: Non-linear Speed-Ramp / Time-Warp integration
  const warpedTimeSec = warpTimeWithSpeedRamps(
    timeSec,
    Math.max(0.1, maxDur || totalDurationSec),
    dynamics
  );

  const centerMap = mapTimeToContinuousKeyframeIndex(
    warpedTimeSec,
    keyframes,
    spans,
    totalDurationSec
  );

  // Fluid cushion window half-width (seconds) scaled by physical rig mass & operator damping
  let baseWindowSec = 0.22;
  if (rig.mode === 'crane') baseWindowSec = 0.34;
  else if (rig.mode === 'gimbal' || rig.mode === 'fluid') baseWindowSec = 0.24;
  else if (rig.mode === 'handheld') baseWindowSec = 0.18;
  else if (rig.mode === 'fpv') baseWindowSec = 0.14;
  else if (rig.mode === 'tripod') baseWindowSec = 0.12;

  const cushionHalfWindow =
    baseWindowSec * THREE.MathUtils.clamp(rig.damping, 0.45, 2.2);

  // Convolve continuous keyframe cursor + 3D pose across the Gaussian fluid cushion window
  const accPos = new THREE.Vector3(0, 0, 0);
  let accQx = 0;
  let accQy = 0;
  let accQz = 0;
  let accQw = 0;
  let accLogFocal = 0;

  const centerActors = evaluateActorsAtTime(actors, warpedTimeSec);
  const centerPose = evaluatePoseAtKeyframeCursor(
    centerMap.kfCursor,
    keyframes,
    centerActors,
    centerMap.activeKeyframeId,
    centerMap.phaseLabel
  );
  const refQuat = centerPose.quaternion;

  for (let i = 0; i < GAUSS_OFFSETS.length; i++) {
    const w = NORM_GAUSS_WEIGHTS[i];
    const sampleT = THREE.MathUtils.clamp(
      warpedTimeSec + GAUSS_OFFSETS[i] * cushionHalfWindow,
      0,
      Math.max(0.1, maxDur)
    );
    const mapped = mapTimeToContinuousKeyframeIndex(
      sampleT,
      keyframes,
      spans,
      totalDurationSec
    );
    const sampleActors = evaluateActorsAtTime(actors, sampleT);
    const samplePose = evaluatePoseAtKeyframeCursor(
      mapped.kfCursor,
      keyframes,
      sampleActors,
      null,
      ''
    );

    accPos.addScaledVector(samplePose.position, w);
    accLogFocal += Math.log(Math.max(12, samplePose.focalLengthMm)) * w;

    let qx = samplePose.quaternion.x;
    let qy = samplePose.quaternion.y;
    let qz = samplePose.quaternion.z;
    let qw = samplePose.quaternion.w;
    if (
      qx * refQuat.x + qy * refQuat.y + qz * refQuat.z + qw * refQuat.w <
      0
    ) {
      qx = -qx;
      qy = -qy;
      qz = -qz;
      qw = -qw;
    }
    accQx += qx * w;
    accQy += qy * w;
    accQz += qz * w;
    accQw += qw * w;
  }

  const smoothQuat = new THREE.Quaternion(accQx, accQy, accQz, accQw).normalize();
  let smoothFocalMm = Math.exp(accLogFocal);

  // Smooth C-infinity velocity estimate for subtle lateral banking & footstep coupling
  const eps = 0.04;
  const tPrev = THREE.MathUtils.clamp(warpedTimeSec - eps, 0, totalDurationSec);
  const tNext = THREE.MathUtils.clamp(warpedTimeSec + eps, 0, totalDurationSec);
  const dt = Math.max(1e-3, tNext - tPrev);
  const posPrev = evaluateGlobalSplinePosition(
    mapTimeToContinuousKeyframeIndex(tPrev, keyframes, spans, totalDurationSec)
      .kfCursor,
    keyframes
  );
  const posNext = evaluateGlobalSplinePosition(
    mapTimeToContinuousKeyframeIndex(tNext, keyframes, spans, totalDurationSec)
      .kfCursor,
    keyframes
  );
  const vel =
    tNext > tPrev + 1e-4
      ? posNext.sub(posPrev).divideScalar(dt)
      : new THREE.Vector3(0, 0, 0);
  const speed = vel.length();

  const rightDir = new THREE.Vector3(1, 0, 0).applyQuaternion(smoothQuat);
  rightDir.y = 0;
  if (rightDir.lengthSq() > 1e-5) rightDir.normalize();
  const lateralVel = vel.dot(rightDir);

  let shakeAmp = 0;
  let bankFactor = 0;
  if (rig.mode === 'handheld') {
    shakeAmp = 1.0 * rig.handheldIntensity;
    bankFactor = 0.1;
  } else if (rig.mode === 'gimbal') {
    shakeAmp = 0.08 * rig.handheldIntensity;
    bankFactor = 0.05;
  } else if (rig.mode === 'fpv') {
    shakeAmp = 0.14 * rig.handheldIntensity;
    bankFactor = 1.05;
  } else if (rig.mode === 'crane') {
    shakeAmp = 0.025 * rig.handheldIntensity;
  }

  let localPitchDeg = 0;
  let localYawDeg = 0;
  let localRollDeg = -lateralVel * 2.6 * bankFactor;

  if (shakeAmp > 0.001) {
    const t = timeSec;
    const smoothSpeedRatio = THREE.MathUtils.smoothstep(speed, 0, 3.5);
    const stepBoost = 1 + 0.85 * smoothSpeedRatio;
    const lensBoost = THREE.MathUtils.clamp(smoothFocalMm / 45, 0.55, 2.0);

    accPos.y +=
      (Math.sin(t * 2.1) * 0.009 +
        Math.sin(t * 5.2) * 0.0035 * smoothSpeedRatio) *
      shakeAmp *
      stepBoost;
    accPos.x += Math.cos(t * 1.6) * 0.005 * shakeAmp * stepBoost;

    localPitchDeg +=
      (Math.sin(t * 2.25) * 0.36 +
        Math.sin(t * 7.4) * 0.11 +
        Math.cos(t * 12.6) * 0.04) *
      shakeAmp *
      stepBoost *
      lensBoost;

    localYawDeg +=
      (Math.cos(t * 1.7) * 0.3 + Math.sin(t * 5.8) * 0.1) *
      shakeAmp *
      stepBoost *
      lensBoost;

    localRollDeg += Math.sin(t * 1.4 + 0.6) * 0.45 * shakeAmp * stepBoost;
  }

  // v3 Feature #3: Timed Physical Camera Impact Impulses / Shockwaves
  if (dynamics?.impulses && dynamics.impulses.length > 0) {
    const imp = evaluateCameraImpulsesAtTime(timeSec, dynamics.impulses);
    const worldImpulseOffset = imp.localOffset.applyQuaternion(smoothQuat);
    accPos.add(worldImpulseOffset);
    localPitchDeg += imp.deltaPitchDeg;
    localYawDeg += imp.deltaYawDeg;
    localRollDeg += imp.deltaRollDeg;
    smoothFocalMm = THREE.MathUtils.clamp(
      smoothFocalMm + imp.deltaFocalMm,
      12,
      210
    );
  }

  accPos.y = Math.max(0.12, accPos.y);

  const localDeltaQuat = new THREE.Quaternion().setFromEuler(
    new THREE.Euler(
      THREE.MathUtils.degToRad(localPitchDeg),
      THREE.MathUtils.degToRad(localYawDeg),
      THREE.MathUtils.degToRad(localRollDeg),
      'YXZ'
    )
  );
  const finalQuat = smoothQuat.multiply(localDeltaQuat).normalize();
  const finalEuler = quatToEulerDeg(finalQuat);

  // v4 Feature #7: Optical Aperture & Rack-Focus Pull Interpolation
  const dynamicActorsAtWarp = evaluateActorsAtTime(actors, warpedTimeSec);
  const resolveKfFocus = (kf: CameraKeyframe) => {
    const fStop = kf.apertureFStop ?? 16;
    if (kf.focusDistanceM !== undefined && kf.focusDistanceM > 0) {
      return { fStop, distM: kf.focusDistanceM };
    }
    const focusActorId = kf.focusTargetActorId ?? kf.targetActorId;
    if (focusActorId) {
      const act = dynamicActorsAtWarp.find((a) => a.id === focusActorId);
      if (act) {
        const pt = getActorFocusPoint(
          act,
          kf.focusAimBone ?? kf.aimBone ?? 'eyes'
        );
        return { fStop, distM: Math.max(0.2, accPos.distanceTo(pt)) };
      }
    }
    if (kf.aimWorldPoint && kf.aimWorldPoint.length === 3) {
      return {
        fStop,
        distM: Math.max(
          0.2,
          accPos.distanceTo(new THREE.Vector3(...kf.aimWorldPoint))
        ),
      };
    }
    return { fStop, distM: 4.5 };
  };

  let apertureFStop = 16;
  let focusDistanceM = 4.5;
  if (keyframes.length === 1) {
    const f0 = resolveKfFocus(keyframes[0]);
    apertureFStop = f0.fStop;
    focusDistanceM = f0.distM;
  } else if (keyframes.length >= 2) {
    const clampedCur = THREE.MathUtils.clamp(
      centerMap.kfCursor,
      0,
      keyframes.length - 1
    );
    const iA = Math.min(keyframes.length - 2, Math.floor(clampedCur));
    const sLocal = clampedCur - iA;
    const fA = resolveKfFocus(keyframes[iA]);
    const fB = resolveKfFocus(keyframes[iA + 1]);
    apertureFStop = Math.exp(
      THREE.MathUtils.lerp(
        Math.log(Math.max(0.95, fA.fStop)),
        Math.log(Math.max(0.95, fB.fStop)),
        sLocal
      )
    );
    focusDistanceM = THREE.MathUtils.lerp(fA.distM, fB.distM, sLocal);
  }

  return {
    position: accPos,
    quaternion: finalQuat,
    yaw: finalEuler.yaw,
    pitch: finalEuler.pitch,
    roll: finalEuler.roll,
    focalLengthMm: smoothFocalMm,
    apertureFStop: Math.round(apertureFStop * 100) / 100,
    focusDistanceM: Math.round(focusDistanceM * 1000) / 1000,
    activeKeyframeId: centerMap.activeKeyframeId,
    phaseLabel: centerMap.phaseLabel,
    warpedTimeSec,
  };
}

/**
 * Samples 3D points along the unified global spline for the 3D Spline Visualizer.
 */
export function sampleChoreographyCurvePoints(
  keyframes: CameraKeyframe[],
  samples = 96
): THREE.Vector3[] {
  if (keyframes.length < 2) {
    return keyframes.map((k) => new THREE.Vector3(...k.position));
  }
  const maxCursor = keyframes.length - 1;
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i <= samples; i++) {
    const cursor = (i / samples) * maxCursor;
    pts.push(evaluateGlobalSplinePosition(cursor, keyframes));
  }
  return pts;
}

/**
 * 1-Click Cinema Shot Choreography Templates — delegates to the 36-shot catalog.
 */
export function generateShotTemplate(
  template: ShotTemplateId,
  actors: StageActorNode[],
  preferredActorId: string | null
): CameraKeyframe[] {
  return buildShotFromCatalog(template, actors, preferredActorId).keyframes;
}

export function buildCameraPromptText(
  keyframes: CameraKeyframe[],
  actors: StageActorNode[],
  rig: RigSettings,
  aspectRatio: AspectRatio,
  _activeShotMeta?: { name: string; summary: string } | null,
  dynamics?: CameraDynamicsConfig | null,
  options?: {
    guidance?: 'camera' | 'blocking' | 'full';
    generationPrompt?: string;
    negativePrompt?: string;
    structured?: boolean;
  }
): string {
  if (keyframes.length === 0 && !options?.structured) {
    return 'Add at least 2 camera marks (K) or choose a shot from the Cinema Shot Library to generate beat-timed camera motion notes.';
  }

  const { spans, totalDurationSec } = computeTimelineSpans(keyframes);
  const shotText = buildHonestCameraShotText({
    keyframes,
    spans,
    totalDurationSec,
    actors,
    rig,
    aspectRatio,
    dynamics,
  });

  if (options?.structured) {
    return composeStructuredPromptTxt({
      guidance: options.guidance ?? 'blocking',
      shotText,
      actors,
      generationPrompt: options.generationPrompt ?? '',
      negativePrompt: options.negativePrompt ?? '',
    });
  }

  const perfText = buildPerformanceSectionText(actors);
  return `SHOT: ${shotText}\n\nPERFORMANCE: ${perfText}`;
}
