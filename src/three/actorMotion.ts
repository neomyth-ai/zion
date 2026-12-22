import * as THREE from 'three';
import type {
  BrowPreset,
  CharacterPose,
  CrowdVarianceMap,
  EaseCurve,
  FacialExpression,
  HandIkTarget,
  StageActorNode,
} from '../types/stage';
import { applyCrowdVarianceToActors } from '../shared/crowdVariance.mjs';
import {
  applyEaseCurve,
  evaluateObjectTransformTrack,
  getBaseObjectRotationDeg,
} from './objectAnimation';
import {
  evaluateActorProceduralLifeAtTime,
  type EvaluatedProceduralLife,
} from './proceduralLife';

export interface EvaluatedFacialState {
  eyelids: number; // 0..1 (0 = wide open, 0.2 = neutral, 1 = closed)
  eyeYawDeg: number; // -35..+35
  eyePitchDeg: number; // -25..+25
  leftBrowAngleDeg: number; // + = inner brow raised (worried), - = inner brow lowered (angry)
  rightBrowAngleDeg: number;
  leftBrowLift: number; // -0.5..+1.0
  rightBrowLift: number;
  mouthOpen: number; // 0..1
  mouthCurve: number; // -1..+1
}

export interface EvaluatedActorMotion {
  position: [number, number, number];
  rotationY: number; // degrees (0 = facing +Z)
  rotationX: number; // degrees (pitch / tumble)
  rotationZ: number; // degrees (roll / tumble)
  scale: [number, number, number];
  visible: boolean;
  speedMps: number;
  walkBlend: number;
  isRunningGait: boolean;
  stridePhaseRad: number;
  isMoving: boolean;
  fromPose: CharacterPose;
  toPose: CharacterPose;
  poseBlendAlpha: number;
  lookAtActorId: string | null;
  headYawDegOffset: number;
  headPitchDegOffset: number;
  torsoTwistDegOffset: number;
  leftHandTarget: HandIkTarget | null;
  leftHandIkWeight: number;
  rightHandTarget: HandIkTarget | null;
  rightHandIkWeight: number;
  face: EvaluatedFacialState;
  life: EvaluatedProceduralLife;
  timeSec: number;
}

function lerpAngleDeg(fromDeg: number, toDeg: number, alpha: number): number {
  const diff = ((((toDeg - fromDeg) % 360) + 540) % 360) - 180;
  return fromDeg + diff * THREE.MathUtils.clamp(alpha, -0.08, 1.08);
}

function easeSegment(u: number, mode: EaseCurve = 'easeInOut'): number {
  return applyEaseCurve(u, mode);
}

function resolveBrowPreset(
  preset?: BrowPreset,
  explicitAngle?: number,
  explicitLift?: number
): {
  lAngle: number;
  rAngle: number;
  lLift: number;
  rLift: number;
} {
  let lAngle = 0;
  let rAngle = 0;
  let lLift = 0;
  let rLift = 0;

  switch (preset) {
    case 'angry':
      lAngle = -22;
      rAngle = -22;
      lLift = -0.32;
      rLift = -0.32;
      break;
    case 'determined':
      lAngle = -14;
      rAngle = -14;
      lLift = -0.18;
      rLift = -0.18;
      break;
    case 'sad_worried':
      lAngle = 20;
      rAngle = 20;
      lLift = 0.25;
      rLift = 0.25;
      break;
    case 'surprised':
      lAngle = 6;
      rAngle = 6;
      lLift = 0.78;
      rLift = 0.78;
      break;
    case 'raised_left':
      lAngle = 10;
      rAngle = -8;
      lLift = 0.68;
      rLift = -0.1;
      break;
    case 'neutral':
    default:
      break;
  }

  if (explicitAngle !== undefined) {
    lAngle = explicitAngle;
    rAngle = explicitAngle;
  }
  if (explicitLift !== undefined) {
    lLift = explicitLift;
    rLift = explicitLift;
  }
  return { lAngle, rAngle, lLift, rLift };
}

export function resolveFacialExpression(
  expr?: FacialExpression
): EvaluatedFacialState {
  const brows = resolveBrowPreset(
    expr?.brows,
    expr?.browAngleDeg,
    expr?.browLift
  );
  return {
    eyelids: THREE.MathUtils.clamp(expr?.eyelids ?? 0.18, 0, 1),
    eyeYawDeg: THREE.MathUtils.clamp(expr?.eyeYawDeg ?? 0, -38, 38),
    eyePitchDeg: THREE.MathUtils.clamp(expr?.eyePitchDeg ?? 0, -28, 28),
    leftBrowAngleDeg: brows.lAngle,
    rightBrowAngleDeg: brows.rAngle,
    leftBrowLift: brows.lLift,
    rightBrowLift: brows.rLift,
    mouthOpen: THREE.MathUtils.clamp(expr?.mouthOpen ?? 0, 0, 1),
    mouthCurve: THREE.MathUtils.clamp(expr?.mouthCurve ?? 0, -1, 1),
  };
}

function blendFacialState(
  a: EvaluatedFacialState,
  b: EvaluatedFacialState,
  t: number
): EvaluatedFacialState {
  const L = THREE.MathUtils.lerp;
  return {
    eyelids: L(a.eyelids, b.eyelids, t),
    eyeYawDeg: L(a.eyeYawDeg, b.eyeYawDeg, t),
    eyePitchDeg: L(a.eyePitchDeg, b.eyePitchDeg, t),
    leftBrowAngleDeg: L(a.leftBrowAngleDeg, b.leftBrowAngleDeg, t),
    rightBrowAngleDeg: L(a.rightBrowAngleDeg, b.rightBrowAngleDeg, t),
    leftBrowLift: L(a.leftBrowLift, b.leftBrowLift, t),
    rightBrowLift: L(a.rightBrowLift, b.rightBrowLift, t),
    mouthOpen: L(a.mouthOpen, b.mouthOpen, t),
    mouthCurve: L(a.mouthCurve, b.mouthCurve, t),
  };
}

export function computeActorMotionDurationSec(actor: StageActorNode): number {
  let walkTotal = 0;
  const mp = actor.motionPath;
  if (mp && Array.isArray(mp.waypoints) && mp.waypoints.length > 0) {
    walkTotal = Math.max(0, mp.startDelaySec || 0);
    for (const wp of mp.waypoints) {
      walkTotal +=
        Math.max(0.15, wp.travelSec || 1.8) + Math.max(0, wp.staySec || 0);
    }
  }

  let actionTotal = 0;
  if (Array.isArray(actor.actionTrack) && actor.actionTrack.length > 0) {
    for (const beat of actor.actionTrack) {
      const endT = Math.max(0, Number(beat.timeSec) || 0) + 0.6;
      if (endT > actionTotal) actionTotal = endT;
    }
  }

  let transformTotal = 0;
  if (Array.isArray(actor.transformTrack) && actor.transformTrack.length > 0) {
    for (const kf of actor.transformTrack) {
      const endT = Math.max(0, Number(kf.timeSec) || 0);
      if (endT > transformTotal) transformTotal = endT;
    }
  }

  let clipTotal = 0;
  if (Array.isArray(actor.clipTrack) && actor.clipTrack.length > 0) {
    for (const ck of actor.clipTrack) {
      const endT = Math.max(0, Number(ck.timeSec) || 0) + 0.8;
      if (endT > clipTotal) clipTotal = endT;
    }
  }

  return (
    Math.round(
      Math.max(walkTotal, actionTotal, transformTotal, clipTotal) * 100
    ) / 100
  );
}

export function computeMaxActorsMotionDurationSec(
  actors: StageActorNode[],
  crowdVariance?: CrowdVarianceMap | null
): number {
  const varied = applyCrowdVarianceToActors(actors, crowdVariance);
  let maxDur = 0;
  for (const a of varied) {
    const d = computeActorMotionDurationSec(a);
    if (d > maxDur) maxDur = d;
  }
  return maxDur;
}

function evaluatePathPointsSpline(
  points: [number, number, number][],
  segIdx: number,
  u: number
): THREE.Vector3 {
  const n = points.length;
  if (n === 0) return new THREE.Vector3();
  if (n === 1) return new THREE.Vector3(...points[0]);
  const i = THREE.MathUtils.clamp(segIdx, 0, n - 2);
  const tLocal = THREE.MathUtils.clamp(u, -0.08, 1.08);

  if (n === 2) {
    return new THREE.Vector3(...points[0]).lerp(
      new THREE.Vector3(...points[1]),
      tLocal
    );
  }

  const p1 = new THREE.Vector3(...points[i]);
  const p2 = new THREE.Vector3(...points[i + 1]);
  const p0 =
    i > 0
      ? new THREE.Vector3(...points[i - 1])
      : p1.clone().multiplyScalar(2).sub(p2);
  const p3 =
    i + 2 < n
      ? new THREE.Vector3(...points[i + 2])
      : p2.clone().multiplyScalar(2).sub(p1);

  const segLen = p1.distanceTo(p2);
  if (segLen < 1e-4) return p1;

  const d01 = Math.max(1e-3, Math.sqrt(p0.distanceTo(p1)));
  const d12 = Math.max(1e-3, Math.sqrt(segLen));
  const d23 = Math.max(1e-3, Math.sqrt(p2.distanceTo(p3)));

  const t0 = 0;
  const t1 = t0 + d01;
  const t2 = t1 + d12;
  const t3 = t2 + d23;
  const t = THREE.MathUtils.lerp(t1, t2, tLocal);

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

function rawPositionAndDistanceAtTime(
  actor: StageActorNode,
  timeSec: number,
  points: [number, number, number][],
  segLengths: number[]
): { pos: THREE.Vector3; distWalked: number; activeSegIdx: number } {
  const mp = actor.motionPath!;
  const delay = Math.max(0, mp.startDelaySec || 0);
  if (timeSec <= delay) {
    return {
      pos: new THREE.Vector3(...points[0]),
      distWalked: 0,
      activeSegIdx: 0,
    };
  }

  let cursor = delay;
  let distAcc = 0;

  for (let i = 0; i < mp.waypoints.length; i++) {
    const wp = mp.waypoints[i];
    const trav = Math.max(0.15, wp.travelSec || 1.8);
    const stay = Math.max(0, wp.staySec || 0);
    const segLen = segLengths[i] ?? 0;

    if (timeSec <= cursor + trav) {
      const rawU = (timeSec - cursor) / trav;
      const easedU = easeSegment(rawU, mp.ease || 'easeInOut');
      const pos = evaluatePathPointsSpline(points, i, easedU);
      return {
        pos,
        distWalked: distAcc + segLen * easedU,
        activeSegIdx: i,
      };
    }
    cursor += trav;
    distAcc += segLen;

    if (stay > 0 && timeSec <= cursor + stay) {
      return {
        pos: new THREE.Vector3(...points[i + 1]),
        distWalked: distAcc,
        activeSegIdx: i,
      };
    }
    cursor += stay;
  }

  return {
    pos: new THREE.Vector3(...points[points.length - 1]),
    distWalked: distAcc,
    activeSegIdx: Math.max(0, mp.waypoints.length - 1),
  };
}

function resolveTurnToActorYawDeg(
  selfPos: [number, number, number],
  targetActorId: string | null | undefined,
  allActors?: StageActorNode[]
): number | undefined {
  if (!targetActorId || !allActors) return undefined;
  const other = allActors.find((a) => a.id === targetActorId);
  if (!other) return undefined;
  const dx = other.position[0] - selfPos[0];
  const dz = other.position[2] - selfPos[2];
  if (Math.hypot(dx, dz) < 0.05) return undefined;
  return THREE.MathUtils.radToDeg(Math.atan2(dx, dz));
}

function evaluateActionTrackAtTime(
  actor: StageActorNode,
  timeSec: number,
  currentPos: [number, number, number],
  allActors?: StageActorNode[]
): {
  fromPose: CharacterPose;
  toPose: CharacterPose;
  poseBlendAlpha: number;
  facingYawOverrideDeg: number | null;
  turnInPlaceFootShuffle: number;
  lookAtActorId: string | null;
  headYawDegOffset: number;
  headPitchDegOffset: number;
  torsoTwistDegOffset: number;
  leftHandTarget: HandIkTarget | null;
  leftHandIkWeight: number;
  rightHandTarget: HandIkTarget | null;
  rightHandIkWeight: number;
  face: EvaluatedFacialState;
} {
  const defaultLook = actor.lookAtActorId ?? null;
  const baseFace = resolveFacialExpression(actor.face);
  const baseLeftIk = actor.leftHandTarget ?? null;
  const baseRightIk = actor.rightHandTarget ?? null;
  const track = actor.actionTrack;

  if (!track || track.length === 0) {
    return {
      fromPose: actor.pose,
      toPose: actor.pose,
      poseBlendAlpha: 1,
      facingYawOverrideDeg: null,
      turnInPlaceFootShuffle: 0,
      lookAtActorId: defaultLook,
      headYawDegOffset: 0,
      headPitchDegOffset: 0,
      torsoTwistDegOffset: 0,
      leftHandTarget: baseLeftIk,
      leftHandIkWeight: baseLeftIk ? baseLeftIk.weight ?? 1 : 0,
      rightHandTarget: baseRightIk,
      rightHandIkWeight: baseRightIk ? baseRightIk.weight ?? 1 : 0,
      face: baseFace,
    };
  }

  const sorted = [...track].sort((a, b) => a.timeSec - b.timeSec);
  let prevPose: CharacterPose = actor.pose;
  let prevLook: string | null = defaultLook;
  let prevHeadYaw = 0;
  let prevHeadPitch = 0;
  let prevTorso = 0;
  let prevFacingYaw: number = actor.rotationY;
  let hasAnyFacingOverride = false;
  let prevLeftIk: HandIkTarget | null = baseLeftIk;
  let prevLeftWeight = baseLeftIk ? baseLeftIk.weight ?? 1 : 0;
  let prevRightIk: HandIkTarget | null = baseRightIk;
  let prevRightWeight = baseRightIk ? baseRightIk.weight ?? 1 : 0;
  let prevFaceObj: FacialExpression = { ...(actor.face || {}) };
  let prevFace = baseFace;

  for (let i = 0; i < sorted.length; i++) {
    const beat = sorted[i];
    const tBeat = Math.max(0, beat.timeSec);
    const trans = Math.max(0.06, beat.transitionSec ?? 0.34);
    const tStart = Math.max(0, tBeat - trans);

    const nextPose: CharacterPose = beat.pose ?? prevPose;
    const nextLook =
      beat.lookAtActorId !== undefined ? beat.lookAtActorId : prevLook;
    const nextYaw = beat.headYawDeg ?? prevHeadYaw;
    const nextPitch = beat.headPitchDeg ?? prevHeadPitch;
    const nextTorso = beat.torsoTwistDeg ?? prevTorso;

    const autoTurnYaw = resolveTurnToActorYawDeg(
      currentPos,
      beat.turnToActorId,
      allActors
    );
    const beatHasTurn =
      beat.facingYawDeg !== undefined || autoTurnYaw !== undefined;
    const nextFacingYaw =
      beat.facingYawDeg !== undefined
        ? beat.facingYawDeg
        : autoTurnYaw !== undefined
        ? autoTurnYaw
        : prevFacingYaw;

    const nextLeftIk =
      beat.leftHandTarget !== undefined ? beat.leftHandTarget : prevLeftIk;
    const nextLeftWeight = nextLeftIk ? nextLeftIk.weight ?? 1 : 0;
    const nextRightIk =
      beat.rightHandTarget !== undefined ? beat.rightHandTarget : prevRightIk;
    const nextRightWeight = nextRightIk ? nextRightIk.weight ?? 1 : 0;

    const mergedFaceObj: FacialExpression = beat.face
      ? { ...prevFaceObj, ...beat.face }
      : prevFaceObj;
    const nextFace = resolveFacialExpression(mergedFaceObj);

    if (timeSec < tStart) {
      return {
        fromPose: prevPose,
        toPose: prevPose,
        poseBlendAlpha: 1,
        facingYawOverrideDeg: hasAnyFacingOverride ? prevFacingYaw : null,
        turnInPlaceFootShuffle: 0,
        lookAtActorId: prevLook,
        headYawDegOffset: prevHeadYaw,
        headPitchDegOffset: prevHeadPitch,
        torsoTwistDegOffset: prevTorso,
        leftHandTarget: prevLeftIk,
        leftHandIkWeight: prevLeftWeight,
        rightHandTarget: prevRightIk,
        rightHandIkWeight: prevRightWeight,
        face: prevFace,
      };
    }

    if (timeSec <= tBeat) {
      const u = trans > 1e-4 ? (timeSec - tStart) / trans : 1;
      const alpha = applyEaseCurve(u, beat.ease || 'easeInOut');
      const yawDelta = Math.abs(
        ((((nextFacingYaw - prevFacingYaw) % 360) + 540) % 360) - 180
      );
      const turnShuffle =
        beatHasTurn && yawDelta > 15
          ? Math.sin(u * Math.PI) * THREE.MathUtils.clamp(yawDelta / 180, 0.12, 0.35)
          : 0;

      return {
        fromPose: prevPose,
        toPose: nextPose,
        poseBlendAlpha: alpha,
        facingYawOverrideDeg:
          hasAnyFacingOverride || beatHasTurn
            ? lerpAngleDeg(prevFacingYaw, nextFacingYaw, alpha)
            : null,
        turnInPlaceFootShuffle: turnShuffle,
        lookAtActorId: alpha >= 0.5 ? nextLook : prevLook,
        headYawDegOffset: THREE.MathUtils.lerp(prevHeadYaw, nextYaw, alpha),
        headPitchDegOffset: THREE.MathUtils.lerp(prevHeadPitch, nextPitch, alpha),
        torsoTwistDegOffset: THREE.MathUtils.lerp(prevTorso, nextTorso, alpha),
        leftHandTarget: nextLeftIk ?? prevLeftIk,
        leftHandIkWeight: THREE.MathUtils.lerp(prevLeftWeight, nextLeftWeight, alpha),
        rightHandTarget: nextRightIk ?? prevRightIk,
        rightHandIkWeight: THREE.MathUtils.lerp(
          prevRightWeight,
          nextRightWeight,
          alpha
        ),
        face: blendFacialState(prevFace, nextFace, alpha),
      };
    }

    prevPose = nextPose;
    prevLook = nextLook;
    prevHeadYaw = nextYaw;
    prevHeadPitch = nextPitch;
    prevTorso = nextTorso;
    if (beatHasTurn) {
      hasAnyFacingOverride = true;
      prevFacingYaw = nextFacingYaw;
    }
    prevLeftIk = nextLeftIk;
    prevLeftWeight = nextLeftWeight;
    prevRightIk = nextRightIk;
    prevRightWeight = nextRightWeight;
    prevFaceObj = mergedFaceObj;
    prevFace = nextFace;
  }

  return {
    fromPose: prevPose,
    toPose: prevPose,
    poseBlendAlpha: 1,
    facingYawOverrideDeg: hasAnyFacingOverride ? prevFacingYaw : null,
    turnInPlaceFootShuffle: 0,
    lookAtActorId: prevLook,
    headYawDegOffset: prevHeadYaw,
    headPitchDegOffset: prevHeadPitch,
    torsoTwistDegOffset: prevTorso,
    leftHandTarget: prevLeftIk,
    leftHandIkWeight: prevLeftWeight,
    rightHandTarget: prevRightIk,
    rightHandIkWeight: prevRightWeight,
    face: prevFace,
  };
}

export function evaluateActorMotionAtTime(
  actor: StageActorNode,
  timeSec: number,
  allActors?: StageActorNode[]
): EvaluatedActorMotion {
  const clampedT = Math.max(0, timeSec);
  const baseRot = getBaseObjectRotationDeg(actor);
  const baseScale: [number, number, number] =
    Array.isArray(actor.scale) && actor.scale.length >= 3
      ? [actor.scale[0], actor.scale[1], actor.scale[2]]
      : [1, 1, 1];
  const baseVis = actor.visible !== false;

  const hasTransformTrack =
    Array.isArray(actor.transformTrack) && actor.transformTrack.length > 0;
  const tfEval = hasTransformTrack
    ? evaluateObjectTransformTrack(
        actor.position,
        baseRot,
        baseScale,
        baseVis,
        actor.transformTrack,
        clampedT
      )
    : null;

  let pos: [number, number, number] = tfEval
    ? [...tfEval.position]
    : [...actor.position];
  let rotX = tfEval ? tfEval.rotationDeg[0] : baseRot[0];
  let rotY = tfEval ? tfEval.rotationDeg[1] : actor.rotationY;
  let rotZ = tfEval ? tfEval.rotationDeg[2] : baseRot[2];
  const scale: [number, number, number] = tfEval ? tfEval.scale : baseScale;
  const visible = tfEval ? tfEval.visible : baseVis;

  let horizSpeed = 0;
  let walkBlend = 0;
  let isRunningGait = false;
  let stridePhaseRad = 0;

  const mp = actor.motionPath;
  if (mp && Array.isArray(mp.waypoints) && mp.waypoints.length > 0) {
    const points: [number, number, number][] = [
      actor.position,
      ...mp.waypoints.map((w) => w.position),
    ];
    const segLengths: number[] = [];
    for (let i = 0; i < points.length - 1; i++) {
      segLengths.push(
        Math.hypot(
          points[i + 1][0] - points[i][0],
          points[i + 1][1] - points[i][1],
          points[i + 1][2] - points[i][2]
        )
      );
    }

    const totalDur = computeActorMotionDurationSec(actor);
    const curr = rawPositionAndDistanceAtTime(actor, clampedT, points, segLengths);
    if (!tfEval) {
      pos = [curr.pos.x, curr.pos.y, curr.pos.z];
    }

    const dt = 0.04;
    const tA = Math.max(0, clampedT - dt);
    const tB = Math.min(Math.max(totalDur, clampedT + dt), clampedT + dt);
    const pA = rawPositionAndDistanceAtTime(actor, tA, points, segLengths).pos;
    const pB = rawPositionAndDistanceAtTime(actor, tB, points, segLengths).pos;
    const span = Math.max(1e-3, tB - tA);

    const vx = (pB.x - pA.x) / span;
    const vz = (pB.z - pA.z) / span;
    horizSpeed = Math.hypot(vx, vz);

    if (mp.autoFaceDirection !== false && !tfEval) {
      const segStart = points[curr.activeSegIdx];
      const segEnd = points[curr.activeSegIdx + 1] ?? segStart;
      const chordDx = segEnd[0] - segStart[0];
      const chordDz = segEnd[2] - segStart[2];
      const chordLen = Math.hypot(chordDx, chordDz);

      let targetHeadingDeg = actor.rotationY;
      if (horizSpeed > 0.04) {
        targetHeadingDeg = THREE.MathUtils.radToDeg(Math.atan2(vx, vz));
      } else if (chordLen > 0.05) {
        targetHeadingDeg = THREE.MathUtils.radToDeg(Math.atan2(chordDx, chordDz));
      }

      const delay = Math.max(0, mp.startDelaySec || 0);
      if (clampedT <= delay && delay > 0.05) {
        const preTurn = THREE.MathUtils.smoothstep(
          clampedT,
          Math.max(0, delay - 0.35),
          delay
        );
        rotY = lerpAngleDeg(actor.rotationY, targetHeadingDeg, preTurn);
      } else {
        const turnBlend = THREE.MathUtils.clamp(curr.distWalked / 0.28, 0.35, 1);
        rotY = lerpAngleDeg(actor.rotationY, targetHeadingDeg, turnBlend);
      }
    }

    isRunningGait = mp.gait === 'run' || horizSpeed >= 2.35;
    walkBlend = THREE.MathUtils.smoothstep(horizSpeed, 0.03, 0.48);
    stridePhaseRad = curr.distWalked * (isRunningGait ? 2.65 : 3.4);
  }

  const actionState = evaluateActionTrackAtTime(
    actor,
    clampedT,
    pos,
    allActors
  );

  // On-the-spot turn override (`facingYawDeg` / `turnToActorId`) when stationary or explicitly directed!
  if (actionState.facingYawOverrideDeg !== null && horizSpeed < 0.12 && !tfEval) {
    rotY = actionState.facingYawOverrideDeg;
    if (actionState.turnInPlaceFootShuffle > walkBlend) {
      walkBlend = actionState.turnInPlaceFootShuffle;
      stridePhaseRad = clampedT * 9.5;
    }
  }

  if (actionState.toPose === 'running') {
    isRunningGait = true;
  }

  return {
    position: pos,
    rotationY: rotY,
    rotationX: rotX,
    rotationZ: rotZ,
    scale,
    visible,
    speedMps: horizSpeed,
    walkBlend,
    isRunningGait,
    stridePhaseRad,
    isMoving: walkBlend > 0.02,
    fromPose: actionState.fromPose,
    toPose: actionState.toPose,
    poseBlendAlpha: actionState.poseBlendAlpha,
    lookAtActorId: actionState.lookAtActorId,
    headYawDegOffset: actionState.headYawDegOffset,
    headPitchDegOffset: actionState.headPitchDegOffset,
    torsoTwistDegOffset: actionState.torsoTwistDegOffset,
    leftHandTarget: actionState.leftHandTarget,
    leftHandIkWeight: actionState.leftHandIkWeight,
    rightHandTarget: actionState.rightHandTarget,
    rightHandIkWeight: actionState.rightHandIkWeight,
    face: actionState.face,
    life: evaluateActorProceduralLifeAtTime(actor, clampedT, walkBlend),
    timeSec: clampedT,
  };
}

export function evaluateActorsAtTime(
  actors: StageActorNode[],
  timeSec: number,
  crowdVariance?: CrowdVarianceMap | null
): StageActorNode[] {
  const variedActors = applyCrowdVarianceToActors(actors, crowdVariance);
  let anyAnimated = false;
  for (const a of variedActors) {
    if (
      a.motionPath?.waypoints?.length ||
      a.actionTrack?.length ||
      a.transformTrack?.length
    ) {
      anyAnimated = true;
      break;
    }
  }
  if (!anyAnimated) return variedActors;

  // Two-pass evaluation so `turnToActorId` sees other moving actors at `timeSec`!
  const pass1 = variedActors.map((a) => {
    if (!a.motionPath?.waypoints?.length && !a.transformTrack?.length) return a;
    const ev = evaluateActorMotionAtTime(a, timeSec);
    return {
      ...a,
      position: ev.position,
      rotationY: ev.rotationY,
    };
  });

  return variedActors.map((a) => {
    if (
      !a.motionPath?.waypoints?.length &&
      !a.actionTrack?.length &&
      !a.transformTrack?.length
    ) {
      return a;
    }
    const ev = evaluateActorMotionAtTime(a, timeSec, pass1);
    return {
      ...a,
      position: ev.position,
      rotationY: ev.rotationY,
      rotation: [ev.rotationX, ev.rotationY, ev.rotationZ],
      scale: ev.scale,
      visible: ev.visible,
      pose: ev.poseBlendAlpha >= 0.5 ? ev.toPose : ev.fromPose,
      lookAtActorId: ev.lookAtActorId,
    };
  });
}

export function sampleActorMotionCurvePoints(
  actor: StageActorNode,
  samplesPerSegment = 24
): THREE.Vector3[] {
  const mp = actor.motionPath;
  if (!mp || !mp.waypoints || mp.waypoints.length === 0) return [];
  const points: [number, number, number][] = [
    actor.position,
    ...mp.waypoints.map((w) => w.position),
  ];
  const out: THREE.Vector3[] = [];
  for (let seg = 0; seg < points.length - 1; seg++) {
    for (let s = 0; s < samplesPerSegment; s++) {
      out.push(evaluatePathPointsSpline(points, seg, s / samplesPerSegment));
    }
  }
  out.push(new THREE.Vector3(...points[points.length - 1]));
  return out;
}

export function describeActorsMotionForPrompt(
  actors: StageActorNode[]
): string[] {
  const notes: string[] = [];
  for (const a of actors) {
    const mp = a.motionPath;
    if (mp && mp.waypoints && mp.waypoints.length > 0) {
      const tStart = Math.max(0, mp.startDelaySec || 0);
      const tEnd = computeActorMotionDurationSec(a);
      const lastWp = mp.waypoints[mp.waypoints.length - 1];
      let totalDist = 0;
      let prev = a.position;
      for (const w of mp.waypoints) {
        totalDist += Math.hypot(
          w.position[0] - prev[0],
          w.position[1] - prev[1],
          w.position[2] - prev[2]
        );
        prev = w.position;
      }
      if (totalDist >= 0.08) {
        const viaCount = mp.waypoints.length;
        const verb = mp.gait === 'run' ? 'runs' : 'walks';
        notes.push(
          `Subject blocking: ${a.name} ${verb} ${totalDist.toFixed(1)}m${
            viaCount > 1 ? ` across ${viaCount} marks` : ''
          } from (${a.position[0].toFixed(1)}m, ${a.position[2].toFixed(1)}m) to (${lastWp.position[0].toFixed(1)}m, ${lastWp.position[2].toFixed(1)}m) between ${tStart.toFixed(1)}s–${tEnd.toFixed(1)}s.`
        );
      }
    }

    if (a.actionTrack && a.actionTrack.length > 0) {
      const beats = [...a.actionTrack]
        .sort((x, y) => x.timeSec - y.timeSec)
        .map((b) => {
          const parts: string[] = [];
          if (b.pose) parts.push(b.pose.replace(/_/g, ' '));
          if (b.facingYawDeg !== undefined || b.turnToActorId) {
            parts.push(
              b.turnToActorId ? `turns to ${b.turnToActorId}` : `turns to ${b.facingYawDeg}°`
            );
          }
          if (b.face?.brows) parts.push(`${b.face.brows} expression`);
          if ((b.face?.mouthOpen ?? 0) > 0.5) parts.push('open-mouth roar/gasp');
          if (b.lookAtActorId) parts.push(`looks at ${b.lookAtActorId}`);
          return `t=${b.timeSec.toFixed(1)}s → ${parts.join(', ') || 'beat'}`;
        })
        .join('; ');
      notes.push(`Action performance (${a.name}): ${beats}.`);
    }
  }
  return notes;
}
