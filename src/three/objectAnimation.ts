import * as THREE from 'three';
import type {
  BoneAttachment,
  EaseCurve,
  GlbClipKeyframe,
  HandIkTarget,
  ObjectTransformKeyframe,
  StageActorNode,
  StageLightNode,
  StagePropNode,
} from '../types/stage';

export interface EvaluatedObjectTransform {
  position: [number, number, number];
  rotationDeg: [number, number, number]; // [rx, ry, rz] continuous degrees
  scale: [number, number, number];
  visible: boolean;
}

export function applyEaseCurve(u: number, ease: EaseCurve = 'easeInOut'): number {
  const x = THREE.MathUtils.clamp(u, 0, 1);
  switch (ease) {
    case 'linear':
      return x;
    case 'easeIn':
      return x * x * x;
    case 'easeOut': {
      const inv = 1 - x;
      return 1 - inv * inv * inv;
    }
    case 'whip': {
      return x < 0.5
        ? 8 * x * x * x * x
        : 1 - Math.pow(-2 * x + 2, 4) / 2;
    }
    case 'settle': {
      // M0.4: Piecewise C2 quintic with exact 3.6% (<= 5%) weighted overshoot at u=0.78 and smooth settle to 1.0
      if (x <= 0) return 0;
      if (x >= 1) return 1;
      const peakU = 0.78;
      const peakVal = 1.036;
      if (x <= peakU) {
        const s = x / peakU;
        const q = s * s * s * (s * (s * 6 - 15) + 10);
        return peakVal * q;
      }
      const s = (x - peakU) / (1 - peakU);
      const q = s * s * s * (s * (s * 6 - 15) + 10);
      return peakVal - (peakVal - 1.0) * q;
    }
    case 'easeInOut':
    default:
      return x * x * x * (x * (x * 6 - 15) + 10);
  }
}

export function getBaseObjectRotationDeg(node: {
  rotation?: [number, number, number];
  rotationX?: number;
  rotationY?: number;
  rotationZ?: number;
}): [number, number, number] {
  if (Array.isArray(node.rotation) && node.rotation.length >= 3) {
    return [
      Number(node.rotation[0]) || 0,
      Number(node.rotation[1]) || 0,
      Number(node.rotation[2]) || 0,
    ];
  }
  return [
    Number(node.rotationX) || 0,
    Number(node.rotationY) || 0,
    Number(node.rotationZ) || 0,
  ];
}

/**
 * Evaluates full 6-DOF position, continuous 3-axis rotation (allowing 360/720+ degree rolling slabs & tumbling bodies),
 * 3-axis scale, and step show/hide visibility for ANY prop or actor at `timeSec`.
 */
export function evaluateObjectTransformTrack(
  basePosition: [number, number, number],
  baseRotationDeg: [number, number, number],
  baseScale: [number, number, number],
  baseVisible: boolean,
  track: ObjectTransformKeyframe[] | undefined,
  timeSec: number
): EvaluatedObjectTransform {
  if (!Array.isArray(track) || track.length === 0) {
    return {
      position: [...basePosition],
      rotationDeg: [...baseRotationDeg],
      scale: [...baseScale],
      visible: baseVisible,
    };
  }

  const sorted = [...track].sort((a, b) => a.timeSec - b.timeSec);

  // Build component-wise resolved keyframe arrays so partial keyframes (e.g. only `visible` or only `rotation`) work seamlessly!
  let curPos: [number, number, number] = [...basePosition];
  let curRot: [number, number, number] = [...baseRotationDeg];
  let curScale: [number, number, number] = [...baseScale];
  let curVis = baseVisible;

  const resolved = sorted.map((kf) => {
    if (Array.isArray(kf.position) && kf.position.length >= 3) {
      curPos = [
        Number(kf.position[0]) || 0,
        Number(kf.position[1]) || 0,
        Number(kf.position[2]) || 0,
      ];
    }
    if (Array.isArray(kf.rotation) && kf.rotation.length >= 3) {
      curRot = [
        Number(kf.rotation[0]) || 0,
        Number(kf.rotation[1]) || 0,
        Number(kf.rotation[2]) || 0,
      ];
    }
    if (Array.isArray(kf.scale) && kf.scale.length >= 3) {
      curScale = [
        Number(kf.scale[0]) ?? 1,
        Number(kf.scale[1]) ?? 1,
        Number(kf.scale[2]) ?? 1,
      ];
    }
    if (kf.visible !== undefined) {
      curVis = Boolean(kf.visible);
    }
    return {
      timeSec: Math.max(0, Number(kf.timeSec) || 0),
      position: [...curPos] as [number, number, number],
      rotationDeg: [...curRot] as [number, number, number],
      scale: [...curScale] as [number, number, number],
      visible: curVis,
      ease: kf.ease || 'easeInOut',
    };
  });

  if (timeSec <= resolved[0].timeSec) {
    if (resolved[0].timeSec > 1e-4 && timeSec < resolved[0].timeSec) {
      // Interpolate smoothly from base state at t=0 to first keyframe at resolved[0].timeSec
      const u = applyEaseCurve(timeSec / resolved[0].timeSec, resolved[0].ease);
      return {
        position: [
          THREE.MathUtils.lerp(basePosition[0], resolved[0].position[0], u),
          THREE.MathUtils.lerp(basePosition[1], resolved[0].position[1], u),
          THREE.MathUtils.lerp(basePosition[2], resolved[0].position[2], u),
        ],
        rotationDeg: [
          THREE.MathUtils.lerp(baseRotationDeg[0], resolved[0].rotationDeg[0], u),
          THREE.MathUtils.lerp(baseRotationDeg[1], resolved[0].rotationDeg[1], u),
          THREE.MathUtils.lerp(baseRotationDeg[2], resolved[0].rotationDeg[2], u),
        ],
        scale: [
          THREE.MathUtils.lerp(baseScale[0], resolved[0].scale[0], u),
          THREE.MathUtils.lerp(baseScale[1], resolved[0].scale[1], u),
          THREE.MathUtils.lerp(baseScale[2], resolved[0].scale[2], u),
        ],
        visible: baseVisible,
      };
    }
    return {
      position: resolved[0].position,
      rotationDeg: resolved[0].rotationDeg,
      scale: resolved[0].scale,
      visible: resolved[0].visible,
    };
  }

  for (let i = 0; i < resolved.length - 1; i++) {
    const a = resolved[i];
    const b = resolved[i + 1];
    if (timeSec <= b.timeSec) {
      const span = Math.max(1e-5, b.timeSec - a.timeSec);
      const u = applyEaseCurve((timeSec - a.timeSec) / span, b.ease);
      return {
        position: [
          THREE.MathUtils.lerp(a.position[0], b.position[0], u),
          THREE.MathUtils.lerp(a.position[1], b.position[1], u),
          THREE.MathUtils.lerp(a.position[2], b.position[2], u),
        ],
        rotationDeg: [
          THREE.MathUtils.lerp(a.rotationDeg[0], b.rotationDeg[0], u),
          THREE.MathUtils.lerp(a.rotationDeg[1], b.rotationDeg[1], u),
          THREE.MathUtils.lerp(a.rotationDeg[2], b.rotationDeg[2], u),
        ],
        scale: [
          THREE.MathUtils.lerp(a.scale[0], b.scale[0], u),
          THREE.MathUtils.lerp(a.scale[1], b.scale[1], u),
          THREE.MathUtils.lerp(a.scale[2], b.scale[2], u),
        ],
        // Visibility is a discrete step toggle (holds `a.visible` until reaching `b.timeSec`)
        visible: timeSec >= b.timeSec - 1e-4 ? b.visible : a.visible,
      };
    }
  }

  const last = resolved[resolved.length - 1];
  return {
    position: last.position,
    rotationDeg: last.rotationDeg,
    scale: last.scale,
    visible: last.visible,
  };
}

export function computeMaxPropsAndLightsDurationSec(
  props: StagePropNode[],
  lights?: StageLightNode[]
): number {
  let maxT = 0;
  for (const p of props) {
    if (Array.isArray(p.transformTrack)) {
      for (const kf of p.transformTrack) {
        if ((kf.timeSec || 0) > maxT) maxT = kf.timeSec;
      }
    }
    if (Array.isArray(p.clipTrack)) {
      for (const ck of p.clipTrack) {
        if ((ck.timeSec || 0) + 0.5 > maxT) maxT = (ck.timeSec || 0) + 0.5;
      }
    }
  }
  if (Array.isArray(lights)) {
    for (const l of lights) {
      if (Array.isArray(l.intensityTrack)) {
        for (const kf of l.intensityTrack) {
          if ((kf.timeSec || 0) > maxT) maxT = kf.timeSec;
        }
      }
    }
  }
  return Math.round(maxT * 100) / 100;
}

// ============================================================================
// BONE & SOCKET RESOLUTION + PARENTING ENGINE (`attachTo`)
// ============================================================================

const BONE_SYNONYM_PATTERNS: Record<string, RegExp> = {
  right_hand: /right.?hand|hand.?r\b|hand_r|wrist.?r|r_hand|mixamorig:?righthand/i,
  left_hand: /left.?hand|hand.?l\b|hand_l|wrist.?l|l_hand|mixamorig:?lefthand/i,
  head: /\bhead\b|mixamorig:?head|cranium|skull/i,
  crown: /crown|headtop|head_end|mixamorig:?headtop_end|\bhead\b/i,
  eyes: /eye|gaze|\bhead\b/i,
  mouth: /jaw|mouth|chin|\bhead\b/i,
  chest: /chest|spine2|spine1|upper_?body|thorax|torso/i,
  spine: /spine|waist|abdomen/i,
  pelvis: /hips|pelvis|root/i,
  right_foot: /right.?foot|foot.?r\b|foot_r|ankle.?r|mixamorig:?rightfoot/i,
  left_foot: /left.?foot|foot.?l\b|foot_l|ankle.?l|mixamorig:?leftfoot/i,
  tail_tip: /tail.*(tip|end|0[3-9])|tail/i,
  weapon_tip: /weapon|sword|blade|staff|gada|club|tip/i,
};

export function normalizeCanonicalBoneKey(rawBone?: string): string {
  const b = String(rawBone || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (!b) return 'root';
  if (b === 'r_hand' || b === 'hand_r' || b === 'righthand') return 'right_hand';
  if (b === 'l_hand' || b === 'hand_l' || b === 'lefthand') return 'left_hand';
  if (b === 'r_foot' || b === 'foot_r' || b === 'rightfoot') return 'right_foot';
  if (b === 'l_foot' || b === 'foot_l' || b === 'leftfoot') return 'left_foot';
  if (b === 'top_of_head' || b === 'helmet' || b === 'head_top') return 'crown';
  if (b === 'tail') return 'tail_tip';
  if (b === 'weapon' || b === 'gada' || b === 'sword') return 'weapon_tip';
  return b;
}

export function resolveSocketObject(
  contentGroup: THREE.Group,
  targetId: string,
  boneName?: string
): THREE.Object3D | null {
  const targetObj = contentGroup.getObjectByName(targetId);
  if (!targetObj) return null;

  if (!boneName || boneName === 'root' || boneName === 'origin') {
    return targetObj;
  }

  const canonical = normalizeCanonicalBoneKey(boneName);

  // 1. Check built-in Zion character / GLB indexed sockets map (`userData.sockets`)
  const sockets = targetObj.userData?.sockets as
    | Record<string, THREE.Object3D | undefined>
    | undefined;
  if (sockets && sockets[canonical]) {
    return sockets[canonical]!;
  }
  if (sockets && boneName && sockets[boneName]) {
    return sockets[boneName]!;
  }

  // 2. Direct exact/substring search across rigged GLB bones & named child nodes
  const rawLower = boneName.toLowerCase();
  const regex = BONE_SYNONYM_PATTERNS[canonical];
  let exactMatch: THREE.Object3D | null = null;
  let regexMatch: THREE.Object3D | null = null;
  let substringMatch: THREE.Object3D | null = null;

  targetObj.traverse((child) => {
    if (exactMatch) return;
    const nm = (child.name || '').trim();
    if (!nm) return;
    const lower = nm.toLowerCase();
    if (lower === rawLower || lower === canonical) {
      exactMatch = child;
      return;
    }
    if (!regexMatch && regex && regex.test(nm)) {
      regexMatch = child;
    }
    if (!substringMatch && lower.includes(rawLower)) {
      substringMatch = child;
    }
  });

  return exactMatch || regexMatch || substringMatch || targetObj;
}

export function isAttachmentActiveAtTime(
  att: BoneAttachment | null | undefined,
  timeSec: number
): boolean {
  if (!att || !att.targetId) return false;
  if (att.attachAtSec !== undefined && timeSec < att.attachAtSec) return false;
  if (att.detachAtSec !== undefined && timeSec >= att.detachAtSec) return false;
  return true;
}

const _tmpSocketWorldMat = new THREE.Matrix4();
const _tmpOffsetMat = new THREE.Matrix4();
const _tmpCombinedMat = new THREE.Matrix4();
const _tmpParentInvMat = new THREE.Matrix4();
const _tmpLocalMat = new THREE.Matrix4();
const _tmpPos = new THREE.Vector3();
const _tmpQuat = new THREE.Quaternion();
const _tmpScale = new THREE.Vector3();
const _tmpEuler = new THREE.Euler();

export function applyAttachmentToThreeObject(
  childObj: THREE.Object3D,
  contentGroup: THREE.Group,
  att: BoneAttachment
): boolean {
  const socket = resolveSocketObject(contentGroup, att.targetId, att.bone);
  if (!socket) return false;

  socket.updateWorldMatrix(true, false);

  // Extract pure rigid (translation + rotation, unit scale) world frame from socket so parent bone scaling never warps the attached gada/crown!
  socket.matrixWorld.decompose(_tmpPos, _tmpQuat, _tmpScale);
  _tmpSocketWorldMat.compose(_tmpPos, _tmpQuat, new THREE.Vector3(1, 1, 1));

  const offP = att.offsetPosition ?? [0, 0, 0];
  const offR = att.offsetRotation ?? [0, 0, 0];
  _tmpEuler.set(
    THREE.MathUtils.degToRad(offR[0] || 0),
    THREE.MathUtils.degToRad(offR[1] || 0),
    THREE.MathUtils.degToRad(offR[2] || 0),
    'YXZ'
  );
  _tmpOffsetMat.compose(
    new THREE.Vector3(offP[0] || 0, offP[1] || 0, offP[2] || 0),
    new THREE.Quaternion().setFromEuler(_tmpEuler),
    new THREE.Vector3(1, 1, 1)
  );

  _tmpCombinedMat.multiplyMatrices(_tmpSocketWorldMat, _tmpOffsetMat);

  if (childObj.parent) {
    childObj.parent.updateWorldMatrix(true, false);
    _tmpParentInvMat.copy(childObj.parent.matrixWorld).invert();
    _tmpLocalMat.multiplyMatrices(_tmpParentInvMat, _tmpCombinedMat);
  } else {
    _tmpLocalMat.copy(_tmpCombinedMat);
  }

  _tmpLocalMat.decompose(_tmpPos, _tmpQuat, _tmpScale);
  childObj.position.copy(_tmpPos);
  childObj.quaternion.copy(_tmpQuat);
  childObj.updateMatrixWorld(true);
  return true;
}

// ============================================================================
// DETERMINISTIC RIGGED .GLB ANIMATION MIXER EVALUATOR (`animationClip` & `clipTrack`)
// ============================================================================

function findMatchingAnimationClip(
  clips: THREE.AnimationClip[],
  query: string
): THREE.AnimationClip | null {
  if (!clips || clips.length === 0) return null;
  const q = String(query || '').trim();
  if (!q || q === '*' || q.toLowerCase() === 'default') return clips[0];
  const lower = q.toLowerCase();
  return (
    clips.find((c) => c.name.toLowerCase() === lower) ??
    clips.find((c) => c.name.toLowerCase().includes(lower)) ??
    clips[0]
  );
}

/**
 * Evaluates `THREE.AnimationMixer` deterministically at `timeSec` so both interactive timeline scrubbing
 * AND offline 24fps/30fps MP4 frame capture produce frame-accurate rigged character animations!
 */
export function evaluateGlbAnimationAtTime(
  obj: THREE.Object3D,
  defaultClip: string | undefined,
  defaultSpeed: number | undefined,
  defaultLoop: boolean | undefined,
  clipTrack: GlbClipKeyframe[] | undefined,
  timeSec: number
): void {
  const mixer = obj.userData?.glbMixer as THREE.AnimationMixer | undefined;
  const clips = obj.userData?.glbClips as THREE.AnimationClip[] | undefined;
  if (!mixer || !clips || clips.length === 0) return;

  mixer.stopAllAction();
  const t = Math.max(0, timeSec);

  const applySingleClip = (
    clipQuery: string,
    localElapsedSec: number,
    speed = 1.0,
    loop = true,
    offsetSec = 0,
    weight = 1.0
  ) => {
    const found = findMatchingAnimationClip(clips, clipQuery);
    if (!found) return;
    const action = mixer.clipAction(found);
    action.reset();
    action.enabled = true;
    action.setEffectiveWeight(weight);
    action.setEffectiveTimeScale(1);
    const dur = Math.max(1e-4, found.duration);
    const rawClipT = Math.max(0, localElapsedSec * speed + offsetSec);
    action.time = loop ? rawClipT % dur : Math.min(dur - 1e-4, rawClipT);
    action.play();
  };

  if (Array.isArray(clipTrack) && clipTrack.length > 0) {
    const sorted = [...clipTrack].sort((a, b) => a.timeSec - b.timeSec);
    let activeIdx = 0;
    for (let i = 0; i < sorted.length; i++) {
      if (t >= sorted[i].timeSec) activeIdx = i;
    }
    const curr = sorted[activeIdx];
    const fade = Math.max(0.01, curr.crossfadeSec ?? 0.22);

    if (activeIdx > 0 && t - curr.timeSec < fade) {
      const prev = sorted[activeIdx - 1];
      const alpha = applyEaseCurve((t - curr.timeSec) / fade, 'easeInOut');
      applySingleClip(
        prev.clip,
        t - prev.timeSec,
        prev.speed ?? 1,
        prev.loop !== false,
        prev.clipOffsetSec ?? 0,
        1 - alpha
      );
      applySingleClip(
        curr.clip,
        t - curr.timeSec,
        curr.speed ?? 1,
        curr.loop !== false,
        curr.clipOffsetSec ?? 0,
        alpha
      );
    } else {
      applySingleClip(
        curr.clip,
        Math.max(0, t - curr.timeSec),
        curr.speed ?? 1,
        curr.loop !== false,
        curr.clipOffsetSec ?? 0,
        1.0
      );
    }
  } else {
    applySingleClip(
      defaultClip || '*',
      t,
      defaultSpeed ?? 1.0,
      defaultLoop !== false,
      0,
      1.0
    );
  }

  mixer.update(0);
}

// ============================================================================
// 2-BONE ANALYTICAL ARM IK SOLVER (`leftHandTarget` / `rightHandTarget`)
// ============================================================================

const _ikShoulderWorld = new THREE.Vector3();
const _ikSpineInv = new THREE.Matrix4();
const _ikTargetLocal = new THREE.Vector3();
const _ikShoulderLocal = new THREE.Vector3();
const _ikDir = new THREE.Vector3();
const _ikDown = new THREE.Vector3(0, -1, 0);
const _ikAimQuat = new THREE.Quaternion();
const _ikBendQuat = new THREE.Quaternion();
const _ikFinalQuat = new THREE.Quaternion();
const _ikFkQuat = new THREE.Quaternion();

export function resolveHandTargetWorldPoint(
  contentGroup: THREE.Group,
  target: HandIkTarget | null | undefined
): THREE.Vector3 | null {
  if (!target) return null;
  const off = target.offset ?? [0, 0, 0];

  if (Array.isArray(target.worldPoint) && target.worldPoint.length >= 3) {
    return new THREE.Vector3(
      (Number(target.worldPoint[0]) || 0) + (off[0] || 0),
      (Number(target.worldPoint[1]) || 0) + (off[1] || 0),
      (Number(target.worldPoint[2]) || 0) + (off[2] || 0)
    );
  }

  if (target.targetActorId) {
    const sock = resolveSocketObject(
      contentGroup,
      target.targetActorId,
      target.targetBone || 'chest'
    );
    if (sock) {
      sock.updateWorldMatrix(true, false);
      const wp = new THREE.Vector3();
      sock.getWorldPosition(wp);
      wp.x += off[0] || 0;
      wp.y += off[1] || 0;
      wp.z += off[2] || 0;
      return wp;
    }
  }

  if (target.targetPropId) {
    const propObj = contentGroup.getObjectByName(target.targetPropId);
    if (propObj) {
      propObj.updateWorldMatrix(true, false);
      const wp = new THREE.Vector3();
      propObj.getWorldPosition(wp);
      wp.x += off[0] || 0;
      wp.y += off[1] || 0;
      wp.z += off[2] || 0;
      return wp;
    }
  }

  return null;
}

/**
 * Solves 2-bone analytical arm IK on Zion's articulated arm hierarchy (`shoulder` -> `elbow` -> `hand`,
 * where upper arm extends along `-Y` of length `upperLen` and forearm extends along `-Y` of length `foreLen`,
 * and `elbow.rotation.x < 0` bends the forearm forward toward `+Z`).
 */
export function applyTwoBoneArmIK(
  spinePivot: THREE.Group,
  arm: { shoulder: THREE.Group; elbow: THREE.Group },
  upperLen: number,
  foreLen: number,
  targetWorld: THREE.Vector3,
  weight = 1.0
): void {
  const w = THREE.MathUtils.clamp(weight, 0, 1);
  if (w <= 1e-3) return;

  spinePivot.updateWorldMatrix(true, false);
  arm.shoulder.updateWorldMatrix(true, false);
  arm.shoulder.getWorldPosition(_ikShoulderWorld);

  _ikSpineInv.copy(spinePivot.matrixWorld).invert();
  _ikShoulderLocal.copy(_ikShoulderWorld).applyMatrix4(_ikSpineInv);
  _ikTargetLocal.copy(targetWorld).applyMatrix4(_ikSpineInv);

  _ikDir.subVectors(_ikTargetLocal, _ikShoulderLocal);
  const rawDist = _ikDir.length();
  if (rawDist < 1e-4) return;

  const minReach = Math.abs(upperLen - foreLen) + 0.015;
  const maxReach = (upperLen + foreLen) * 0.992;
  const d = THREE.MathUtils.clamp(rawDist, minReach, maxReach);
  _ikDir.normalize();

  // Law of cosines for shoulder pitch offset alpha and interior elbow angle gamma
  const cosAlpha = THREE.MathUtils.clamp(
    (upperLen * upperLen + d * d - foreLen * foreLen) / (2 * upperLen * d),
    -1,
    1
  );
  const alpha = Math.acos(cosAlpha);

  const cosGamma = THREE.MathUtils.clamp(
    (upperLen * upperLen + foreLen * foreLen - d * d) / (2 * upperLen * foreLen),
    -1,
    1
  );
  const elbowBendAngle = -(Math.PI - Math.acos(cosGamma)); // negative X bends forearm forward (+Z)

  // Rotate local -Y arm rest axis onto target direction, then pitch upper arm back by +alpha so elbow bends naturally backward/downward!
  _ikAimQuat.setFromUnitVectors(_ikDown, _ikDir);
  _ikBendQuat.setFromAxisAngle(new THREE.Vector3(1, 0, 0), alpha);
  _ikFinalQuat.multiplyQuaternions(_ikAimQuat, _ikBendQuat);

  if (w >= 0.999) {
    arm.shoulder.quaternion.copy(_ikFinalQuat);
    arm.elbow.rotation.set(elbowBendAngle, 0, 0);
  } else {
    _ikFkQuat.copy(arm.shoulder.quaternion);
    arm.shoulder.quaternion.copy(_ikFkQuat.slerp(_ikFinalQuat, w));
    arm.elbow.rotation.x = THREE.MathUtils.lerp(
      arm.elbow.rotation.x,
      elbowBendAngle,
      w
    );
  }
}
