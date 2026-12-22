import * as THREE from 'three';
import type {
  AspectRatio,
  CameraDynamicsConfig,
  CameraKeyframe,
  CharacterPose,
  ShotGuidanceLevel,
  StageActorNode,
} from '../types/stage';
import {
  focalLengthToVerticalFov,
  getRigLabel,
  type RigSettings,
} from '../three/cameraPhysics';
import { getActorFocusPoint } from '../three/clayBuilder';
import { describeDynamicsForPrompt } from '../three/cameraDynamics';

const BANNED_POSE_ENUM_WORDS: CharacterPose[] = [
  'standing',
  'walking',
  'running',
  'seated',
  'action',
  'kneeling',
  'looking_up',
  'draw_weapon',
  'strike_lunge',
  'defend_block',
  'recoil_hit',
  'point_forward',
  'crouch_stealth',
  'hands_raised',
  'kick',
  'throw',
  'fall_back',
  'fall_prone',
  'leap_airborne',
  'roar_chant',
];

export function getControlUseDirective(guidance: ShotGuidanceLevel): string {
  if (guidance === 'camera') {
    return 'Take only the camera movement, lens and framing from the control video. The grey figures are stand-ins: ignore their poses, gestures and timing.';
  }
  if (guidance === 'blocking') {
    return "Take only the camera movement, lens and framing from the control video. The grey figures are stand-ins: ignore their poses, gestures and timing. Keep the characters' positions and paths.";
  }
  return 'Follow the body motion in the control video.';
}

function shortestSignedAngleDiffDeg(fromDeg: number, toDeg: number): number {
  return ((((toDeg - fromDeg) % 360) + 540) % 360) - 180;
}

function resolveKfAimEuler(
  kf: CameraKeyframe,
  actors: StageActorNode[]
): { yaw: number; pitch: number; roll: number } {
  const pos = new THREE.Vector3(...kf.position);
  let focus: THREE.Vector3 | null = null;
  if (kf.aimWorldPoint && kf.aimWorldPoint.length === 3) {
    focus = new THREE.Vector3(...kf.aimWorldPoint);
  } else if (kf.targetActorId) {
    const actor = actors.find((a) => a.id === kf.targetActorId);
    if (actor) {
      focus = getActorFocusPoint(actor, kf.aimBone ?? 'eyes');
    }
  }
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
    return { yaw, pitch, roll: kf.roll || 0 };
  }
  return { yaw: kf.yaw || 0, pitch: kf.pitch || 0, roll: kf.roll || 0 };
}

function classifyShotSizeAt(
  dist: number,
  focalMm: number,
  aspectRatio: AspectRatio
): string {
  const aspectVal =
    aspectRatio === '9:16' ? 9 / 16 : aspectRatio === '2.39:1' ? 2.39 : 16 / 9;
  const fov = focalLengthToVerticalFov(focalMm, aspectVal);
  const span = 2 * dist * Math.tan(THREE.MathUtils.degToRad(fov) / 2);
  if (span < 0.4) return 'extreme close-up';
  if (span < 0.65) return 'close-up';
  if (span < 1.05) return 'medium close-up';
  if (span < 1.6) return 'medium shot';
  if (span < 2.5) return 'medium-wide shot';
  if (span < 4.6) return 'wide shot';
  return 'extreme wide shot';
}

function classifyAngle(pitch: number, roll: number): string {
  if (Math.abs(roll) >= 5) return `Dutch tilt (${Math.round(roll)}°)`;
  if (pitch >= 11) return 'low angle looking up';
  if (pitch <= -45) return 'overhead high angle';
  if (pitch <= -12) return 'high angle looking down';
  return 'eye-level framing';
}

export function deduplicatePromptSentences(text: string): string {
  const lines = text.split('\n');
  const seenSentences = new Set<string>();
  const outLines: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      if (outLines.length > 0 && outLines[outLines.length - 1] !== '') {
        outLines.push('');
      }
      continue;
    }
    // Preserve top-level section headers (`CONTROL USE:`, `SHOT:`, etc.) while deduplicating sentences inside
    const headerMatch = trimmed.match(
      /^(CONTROL USE:|SHOT:|PERFORMANCE:|SCENE:|NEGATIVE:)(\s*)(.*)$/
    );
    if (headerMatch) {
      const [, hdr, sp, body] = headerMatch;
      if (!body) {
        outLines.push(hdr);
        continue;
      }
      const uniqueBody = deduplicateSentencesInParagraph(body, seenSentences);
      outLines.push(`${hdr}${sp || ' '}${uniqueBody}`);
    } else {
      const uniqueLine = deduplicateSentencesInParagraph(trimmed, seenSentences);
      if (uniqueLine) outLines.push(uniqueLine);
    }
  }

  return outLines.join('\n').trim();
}

function deduplicateSentencesInParagraph(
  paragraph: string,
  seen: Set<string>
): string {
  const parts = paragraph.split(/(?<=[.!?])\s+(?=[A-Z[\]])/);
  const kept: string[] = [];
  for (const p of parts) {
    const clean = p.trim();
    if (!clean) continue;
    const norm = clean.toLowerCase().replace(/\s+/g, ' ');
    if (seen.has(norm)) continue;
    seen.add(norm);
    kept.push(clean);
  }
  return kept.join(' ');
}

/**
 * Builds an honest camera telemetry description (`SHOT:` section).
 * - Never trusts `shotId` labels.
 * - If all camera keyframes share position within 1 cm (0.01 m) and focal length within 1 mm (and <1° rotation),
 *   describes the camera as "locked-off", never a move.
 * - Derives translation directions (lateral left/right, push-in/pull-out, vertical rise/drop) strictly from
 *   measured 3D camera-local vectors.
 */
export function buildHonestCameraShotText(params: {
  keyframes: CameraKeyframe[];
  spans: Array<{
    kind: 'stay' | 'chain';
    startSec: number;
    endSec: number;
    startIdx: number;
    endIdx: number;
    ease: string;
  }>;
  totalDurationSec: number;
  actors: StageActorNode[];
  rig: RigSettings;
  aspectRatio: AspectRatio;
  dynamics?: CameraDynamicsConfig | null;
}): string {
  const {
    keyframes,
    spans,
    totalDurationSec,
    actors,
    rig,
    aspectRatio,
    dynamics,
  } = params;

  if (keyframes.length === 0) {
    return `${aspectRatio} frame, locked-off camera.`;
  }

  const findRefActor = (kf: CameraKeyframe) =>
    (kf.targetActorId && actors.find((a) => a.id === kf.targetActorId)) ||
    actors.find((a) => !a.id.toLowerCase().includes('tail')) ||
    actors[0] ||
    null;

  // Measure global translation, focal range, and angular range across ALL keyframes
  let maxPairwisePosM = 0;
  let minFocal = Infinity;
  let maxFocal = -Infinity;
  let maxYawDiff = 0;
  let maxPitchDiff = 0;
  let maxRollDiff = 0;

  const resolvedEulers = keyframes.map((k) => resolveKfAimEuler(k, actors));
  for (let i = 0; i < keyframes.length; i++) {
    const pi = new THREE.Vector3(...keyframes[i].position);
    minFocal = Math.min(minFocal, keyframes[i].focalLengthMm);
    maxFocal = Math.max(maxFocal, keyframes[i].focalLengthMm);
    for (let j = i + 1; j < keyframes.length; j++) {
      const pj = new THREE.Vector3(...keyframes[j].position);
      maxPairwisePosM = Math.max(maxPairwisePosM, pi.distanceTo(pj));
      maxYawDiff = Math.max(
        maxYawDiff,
        Math.abs(shortestSignedAngleDiffDeg(resolvedEulers[i].yaw, resolvedEulers[j].yaw))
      );
      maxPitchDiff = Math.max(
        maxPitchDiff,
        Math.abs(resolvedEulers[j].pitch - resolvedEulers[i].pitch)
      );
      maxRollDiff = Math.max(
        maxRollDiff,
        Math.abs(resolvedEulers[j].roll - resolvedEulers[i].roll)
      );
    }
  }
  const globalFocalSpanMm = keyframes.length >= 2 ? maxFocal - minFocal : 0;

  // Global locked-off check: <= 1 cm translation AND <= 1 mm focal change AND < 1° rotation
  if (
    maxPairwisePosM <= 0.01 &&
    globalFocalSpanMm <= 1.0 &&
    maxYawDiff < 1.0 &&
    maxPitchDiff < 1.0 &&
    maxRollDiff < 1.0
  ) {
    const kf0 = keyframes[0];
    const e0 = resolvedEulers[0];
    const refActor = findRefActor(kf0);
    const p0 = new THREE.Vector3(...kf0.position);
    const dist = refActor ? p0.distanceTo(getActorFocusPoint(refActor)) : 3.0;
    const size = classifyShotSizeAt(dist, kf0.focalLengthMm, aspectRatio);
    const angle = classifyAngle(e0.pitch, e0.roll);
    const focusNote =
      kf0.apertureFStop !== undefined && kf0.apertureFStop < 11
        ? `, f/${kf0.apertureFStop.toFixed(1)} shallow depth of field`
        : '';
    return `Locked-off ${size} on ${Math.round(kf0.focalLengthMm)}mm lens${focusNote}, ${angle}${
      refActor ? ` on ${refActor.name}` : ''
    } (${aspectRatio}, ${totalDurationSec.toFixed(2)}s).`;
  }

  const rigDesc = getRigLabel(rig.mode);
  const sentences: string[] = [
    `${aspectRatio} frame, ${totalDurationSec.toFixed(2)}s duration, ${rigDesc}.`,
  ];

  for (const span of spans) {
    const t0 = span.startSec.toFixed(1);
    const t1 = span.endSec.toFixed(1);
    const kfStart = keyframes[span.startIdx];
    const kfEnd = keyframes[span.endIdx];
    const eStart = resolvedEulers[span.startIdx];
    const eEnd = resolvedEulers[span.endIdx];
    const pStart = new THREE.Vector3(...kfStart.position);
    const pEnd = new THREE.Vector3(...kfEnd.position);
    const delta = pEnd.clone().sub(pStart);
    const moveDist = delta.length();
    const focalDelta = kfEnd.focalLengthMm - kfStart.focalLengthMm;
    const absFocalDelta = Math.abs(focalDelta);
    const yawDelta = shortestSignedAngleDiffDeg(eStart.yaw, eEnd.yaw);
    const pitchDelta = eEnd.pitch - eStart.pitch;
    const rollDelta = eEnd.roll - eStart.roll;

    const refActor = findRefActor(kfEnd);
    const dStart = refActor ? pStart.distanceTo(getActorFocusPoint(refActor)) : 3.2;
    const dEnd = refActor ? pEnd.distanceTo(getActorFocusPoint(refActor)) : 2.6;
    const sizeStart = classifyShotSizeAt(dStart, kfStart.focalLengthMm, aspectRatio);
    const sizeEnd = classifyShotSizeAt(dEnd, kfEnd.focalLengthMm, aspectRatio);
    const angleEnd = classifyAngle(eEnd.pitch, eEnd.roll);

    // Per-span honesty check: if this span neither translates (>1cm), zooms (>1mm), nor rotates (>1°), it is a locked-off hold!
    if (
      span.kind === 'stay' ||
      (moveDist <= 0.01 &&
        absFocalDelta <= 1.0 &&
        Math.abs(yawDelta) < 1.0 &&
        Math.abs(pitchDelta) < 1.0 &&
        Math.abs(rollDelta) < 1.0)
    ) {
      sentences.push(
        `[${t0}s–${t1}s] Locked-off hold in ${sizeStart} on ${Math.round(
          kfStart.focalLengthMm
        )}mm lens, ${angleEnd}${refActor ? ` on ${refActor.name}` : ''}.`
      );
      continue;
    }

    // Transform world translation delta into camera-local axes at start orientation
    const startQuat = new THREE.Quaternion().setFromEuler(
      new THREE.Euler(
        THREE.MathUtils.degToRad(eStart.pitch),
        THREE.MathUtils.degToRad(eStart.yaw),
        THREE.MathUtils.degToRad(eStart.roll),
        'YXZ'
      )
    );
    const camRight = new THREE.Vector3(1, 0, 0).applyQuaternion(startQuat);
    camRight.y = 0;
    if (camRight.lengthSq() > 1e-5) camRight.normalize();
    const camForward = new THREE.Vector3(0, 0, -1).applyQuaternion(startQuat);
    camForward.y = 0;
    if (camForward.lengthSq() > 1e-5) camForward.normalize();

    const rightM = delta.dot(camRight);
    const forwardM = delta.dot(camForward);
    const upM = delta.y;

    let moveDesc = '';
    if (Math.abs(rollDelta) >= 35 && moveDist <= 0.15) {
      moveDesc = `${Math.round(Math.abs(rollDelta))}° barrel roll ${
        rollDelta > 0 ? 'counter-clockwise' : 'clockwise'
      }`;
    } else if (moveDist <= 0.01 && absFocalDelta > 1.0) {
      const dir = focalDelta > 0 ? 'zoom in' : 'zoom out';
      moveDesc = `locked-off optical ${dir} (${Math.round(
        kfStart.focalLengthMm
      )}mm→${Math.round(kfEnd.focalLengthMm)}mm)`;
    } else if (moveDist <= 0.05 && (Math.abs(yawDelta) >= 1.0 || Math.abs(pitchDelta) >= 1.0)) {
      const parts: string[] = [];
      if (Math.abs(yawDelta) >= 1.0) {
        // In Three.js right-handed Y-up (-Z forward), positive yaw rotates counter-clockwise (pan left)
        parts.push(
          `${span.ease === 'whip' ? 'whip-pan' : 'nodal pan'} ${
            yawDelta > 0 ? 'left' : 'right'
          } ${Math.round(Math.abs(yawDelta))}°`
        );
      }
      if (Math.abs(pitchDelta) >= 1.0) {
        parts.push(
          `nodal tilt ${pitchDelta > 0 ? 'up' : 'down'} ${Math.round(
            Math.abs(pitchDelta)
          )}°`
        );
      }
      moveDesc = parts.join(' and ');
    } else if (absFocalDelta >= 18 && Math.abs(forwardM) >= 0.5 && forwardM * focalDelta < 0) {
      moveDesc =
        forwardM < 0
          ? `contra-zoom (dolly pull-out ${Math.abs(forwardM).toFixed(
              1
            )}m while zooming ${Math.round(kfStart.focalLengthMm)}mm→${Math.round(
              kfEnd.focalLengthMm
            )}mm)`
          : `reverse contra-zoom (dolly push-in ${forwardM.toFixed(
              1
            )}m while widening ${Math.round(kfStart.focalLengthMm)}mm→${Math.round(
              kfEnd.focalLengthMm
            )}mm)`;
    } else {
      const components: string[] = [];
      const absR = Math.abs(rightM);
      const absF = Math.abs(forwardM);
      const absU = Math.abs(upM);

      if (absR >= 0.05 && absR >= absF * 0.45) {
        components.push(
          `lateral truck to the ${rightM > 0 ? 'right' : 'left'} (${absR.toFixed(2)}m)`
        );
      }
      if (absF >= 0.05 && absF >= absR * 0.45) {
        components.push(
          `dolly ${forwardM > 0 ? 'push-in' : 'pull-out'} (${absF.toFixed(2)}m)`
        );
      }
      if (absU >= 0.08 && absU >= moveDist * 0.25) {
        components.push(
          `vertical ${upM > 0 ? 'boom up' : 'boom down'} (${absU.toFixed(2)}m)`
        );
      }
      if (components.length === 0) {
        components.push(`camera shift (${moveDist.toFixed(2)}m)`);
      }
      if (Math.abs(yawDelta) >= 12 && span.endIdx - span.startIdx >= 1 && absR >= 0.2) {
        components.push(
          `arcing ${yawDelta > 0 ? 'pan-left' : 'pan-right'} (${Math.round(
            Math.abs(yawDelta)
          )}°)`
        );
      }
      moveDesc = components.join(' with ');
    }

    const lensLabel =
      absFocalDelta > 1.0
        ? `${Math.round(kfStart.focalLengthMm)}mm→${Math.round(kfEnd.focalLengthMm)}mm`
        : `${Math.round(kfEnd.focalLengthMm)}mm lens`;
    const sizeClause =
      sizeStart === sizeEnd ? `in ${sizeEnd}` : `from ${sizeStart} to ${sizeEnd}`;

    // Rack-focus check
    let focusClause = '';
    const fA = kfStart.apertureFStop;
    const fB = kfEnd.apertureFStop;
    if ((fA !== undefined && fA < 11) || (fB !== undefined && fB < 11)) {
      if (
        kfStart.focusTargetActorId &&
        kfEnd.focusTargetActorId &&
        kfStart.focusTargetActorId !== kfEnd.focusTargetActorId
      ) {
        focusClause = `, rack-focusing from ${kfStart.focusTargetActorId} to ${kfEnd.focusTargetActorId}`;
      } else if (
        kfStart.focusDistanceM !== undefined &&
        kfEnd.focusDistanceM !== undefined &&
        Math.abs(kfEnd.focusDistanceM - kfStart.focusDistanceM) >= 0.3
      ) {
        focusClause = `, pulling focus ${kfStart.focusDistanceM.toFixed(
          1
        )}m→${kfEnd.focusDistanceM.toFixed(1)}m`;
      }
    }

    sentences.push(
      `[${t0}s–${t1}s] ${moveDesc} (${lensLabel}) ${sizeClause}, ${angleEnd}${focusClause}${
        refActor ? ` on ${refActor.name}` : ''
      }.`
    );
  }

  for (const dynNote of describeDynamicsForPrompt(dynamics)) {
    sentences.push(dynNote);
  }

  return deduplicatePromptSentences(sentences.join(' '));
}

function scrubPoseEnumNamesFromPerformance(text: string): string {
  let out = text;
  for (const pose of BANNED_POSE_ENUM_WORDS) {
    // Strip exact underscore enum names & auto-generated "<pose> pose" tokens if accidentally passed
    const reUnderscore = new RegExp(`\\b${pose}\\b`, 'gi');
    out = out.replace(reUnderscore, '');
  }
  return out.replace(/\s{2,}/g, ' ').trim();
}

export function actorHasPerformanceDirection(actor: StageActorNode): boolean {
  const perf = actor.performance;
  if (
    perf &&
    ((typeof perf.want === 'string' && perf.want.trim().length > 0) ||
      (typeof perf.thought === 'string' && perf.thought.trim().length > 0) ||
      (typeof perf.physicality === 'string' && perf.physicality.trim().length > 0))
  ) {
    return true;
  }
  if (Array.isArray(actor.actionTrack)) {
    for (const beat of actor.actionTrack) {
      if (
        typeof beat.performanceNote === 'string' &&
        beat.performanceNote.trim().length > 0
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Builds the `PERFORMANCE:` section per actor:
 * `want` and `thought` first -> beat `performanceNote`s in time order -> `physicality`.
 * Never outputs pose enum names (`standing`, `crouch_stealth`, etc.).
 */
export function buildPerformanceSectionText(actors: StageActorNode[]): string {
  const actorBlocks: string[] = [];

  for (const actor of actors) {
    if (actor.visible === false) continue;
    // Skip detached helper sub-rigs (e.g. legacy separate tail rigs) unless they carry performance notes
    if (
      actor.id.toLowerCase().endsWith('_tail') &&
      !actorHasPerformanceDirection(actor)
    ) {
      continue;
    }

    const pieces: string[] = [];
    const perf = actor.performance;

    if (perf?.want && perf.want.trim()) {
      pieces.push(`Want: ${scrubPoseEnumNamesFromPerformance(perf.want.trim())}`);
    }
    if (perf?.thought && perf.thought.trim()) {
      pieces.push(
        `Thought: ${scrubPoseEnumNamesFromPerformance(perf.thought.trim())}`
      );
    }

    if (Array.isArray(actor.actionTrack) && actor.actionTrack.length > 0) {
      const sortedBeats = [...actor.actionTrack]
        .filter(
          (b) =>
            typeof b.performanceNote === 'string' &&
            b.performanceNote.trim().length > 0
        )
        .sort((a, b) => a.timeSec - b.timeSec);

      for (const beat of sortedBeats) {
        const cleanNote = scrubPoseEnumNamesFromPerformance(
          beat.performanceNote!.trim()
        );
        if (cleanNote) {
          pieces.push(`[${beat.timeSec.toFixed(1)}s] ${cleanNote}`);
        }
      }
    }

    if (perf?.physicality && perf.physicality.trim()) {
      pieces.push(
        `Physicality: ${scrubPoseEnumNamesFromPerformance(
          perf.physicality.trim()
        )}`
      );
    }

    // Include pure spatial travel path distance/coordinates without naming pose/gait enums
    const mp = actor.motionPath;
    if (mp && Array.isArray(mp.waypoints) && mp.waypoints.length > 0) {
      let dist = 0;
      let prev = actor.position;
      for (const w of mp.waypoints) {
        dist += Math.hypot(
          w.position[0] - prev[0],
          w.position[1] - prev[1],
          w.position[2] - prev[2]
        );
        prev = w.position;
      }
      if (dist >= 0.1) {
        const lastWp = mp.waypoints[mp.waypoints.length - 1];
        pieces.push(
          `Path: travels ${dist.toFixed(1)}m from (${actor.position[0].toFixed(
            1
          )}m, ${actor.position[2].toFixed(1)}m) to (${lastWp.position[0].toFixed(
            1
          )}m, ${lastWp.position[2].toFixed(1)}m).`
        );
      }
    }

    if (pieces.length > 0) {
      actorBlocks.push(`${actor.name} — ${pieces.join(' | ')}`);
    }
  }

  return actorBlocks.length > 0
    ? actorBlocks.join('\n')
    : 'Direct acting through subtext, eye focus, and breath rather than static poses.';
}

/**
 * Composes the 5-section M0.3 `prompt.txt`:
 * 1. CONTROL USE:
 * 2. SHOT:
 * 3. PERFORMANCE:
 * 4. SCENE:
 * 5. NEGATIVE:
 */
export function composeStructuredPromptTxt(params: {
  guidance: ShotGuidanceLevel;
  shotText: string;
  performanceText?: string;
  actors?: StageActorNode[];
  generationPrompt?: string;
  negativePrompt?: string;
}): string {
  const {
    guidance,
    shotText,
    performanceText,
    actors = [],
    generationPrompt = '',
    negativePrompt = '',
  } = params;

  const controlUse = getControlUseDirective(guidance);
  const cleanShot = deduplicatePromptSentences(shotText.trim());
  const perfBody =
    performanceText !== undefined && performanceText.trim()
      ? performanceText.trim()
      : buildPerformanceSectionText(actors);
  // Note: generationPrompt is NEVER rewritten — kept verbatim in SCENE:!
  const sceneBody = generationPrompt.trim();
  const negBody = negativePrompt.trim();

  const headerAndControlled = deduplicatePromptSentences(
    [
      `CONTROL USE: ${controlUse}`,
      `SHOT: ${cleanShot}`,
      `PERFORMANCE: ${perfBody}`,
    ].join('\n\n')
  );

  return [
    headerAndControlled,
    `SCENE: ${sceneBody}`,
    `NEGATIVE: ${negBody}`,
  ].join('\n\n');
}
