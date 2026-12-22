import * as THREE from 'three';
import type {
  AspectRatio,
  CameraDynamicsConfig,
  CameraKeyframe,
  ShotGuidanceLevel,
  StageActorNode,
  StagePropNode,
} from '../types/stage';
import { actorHasPerformanceDirection } from '../shared/promptWriter';
import { focalLengthToVerticalFov, type RigSettings } from './cameraPhysics';
import { computeTimelineSpans, evaluateChoreographyAtTime } from './choreography';
import { computeMaxActorsMotionDurationSec, evaluateActorsAtTime } from './actorMotion';
import { computeMaxPropsAndLightsDurationSec } from './objectAnimation';
import { extractActorWorldKeypoints } from './controlPasses';

export interface ActorSampleTelemetry {
  actorId: string;
  actorName: string;
  inFrame: boolean;
  insideSafeZone: boolean;
  headClippedTop: boolean;
  feetVisible: boolean;
  headHeightPct: number; // Anatomical cranium-to-chin % of frame height (0..100+)
  screenEyesUV: [number, number]; // [u, v] in 0..1 (0,0 = top-left)
  screenHeadTopV: number;
  distanceM: number;
  visibilityPct: number; // 0..100% unoccluded across 5 body rays (architecture + other characters)
  occludedByProps: string[];
  occludedByActors: string[]; // v4: detects one character blocking another!
}

export interface TimestampTelemetrySample {
  timeSec: number;
  cameraPosition: [number, number, number];
  focalLengthMm: number;
  apertureFStop?: number;
  focusDistanceM?: number;
  cameraCollisionProp: string | null;
  floorClearanceOk: boolean;
  axisScreenSign: number | null;
  actors: ActorSampleTelemetry[];
}

export interface ShotTelemetryReport {
  status: 'CLEAN' | 'WARNINGS';
  aspectRatio: AspectRatio;
  durationSec: number;
  sampleCount: number;
  midFrameMaxHeadHeightPct: number;
  recommendedGuidance: 'camera' | 'blocking';
  warningCodes: string[];
  axisSignSummary: number | null;
  axis180ConsistentIntraShot: boolean;
  axis180ConsistentWithPrevShot: boolean;
  lineCrossingStatus:
    | 'OK'
    | 'CROSSED_WITHIN_SHOT'
    | 'CROSSED_FROM_PREVIOUS_SHOT';
  warnings: string[];
  autoFixSuggestions: string[];
  samples: TimestampTelemetrySample[];
}

export function verifyShotTelemetry(params: {
  aspectRatio: AspectRatio;
  keyframes: CameraKeyframe[];
  actors: StageActorNode[];
  props: StagePropNode[];
  rig: RigSettings;
  dynamics?: CameraDynamicsConfig | null;
  contentGroup: THREE.Group;
  syncActorsAtTime: (tSec: number) => void;
  sampleCount?: number;
  previousShotAxisSign?: number | null;
  guidance?: ShotGuidanceLevel;
}): ShotTelemetryReport {
  const {
    aspectRatio,
    keyframes,
    actors,
    props,
    rig,
    dynamics,
    contentGroup,
    syncActorsAtTime,
    sampleCount = 9,
    previousShotAxisSign = null,
    guidance,
  } = params;

  const aspectVal =
    aspectRatio === '9:16' ? 9 / 16 : aspectRatio === '2.39:1' ? 2.39 : 16 / 9;

  const safeBox =
    aspectRatio === '9:16'
      ? { uMin: 0.08, uMax: 0.92, vMin: 0.12, vMax: 0.78 }
      : { uMin: 0.06, uMax: 0.94, vMin: 0.08, vMax: 0.9 };

  const { totalDurationSec: camDur } = computeTimelineSpans(keyframes);
  const animDur = Math.max(
    computeMaxActorsMotionDurationSec(actors),
    computeMaxPropsAndLightsDurationSec(props)
  );
  const durationSec = Math.max(
    1.0,
    (keyframes.length >= 2 ? Math.max(camDur, animDur) : animDur || camDur) || 3.0
  );

  const testCam = new THREE.PerspectiveCamera(45, aspectVal, 0.08, 850);
  const raycaster = new THREE.Raycaster();

  // Collect solid architectural meshes (exclude translucent fire/smoke VFX & helper gizmos)
  const propMeshes: THREE.Object3D[] = [];
  const actorMeshesById = new Map<string, THREE.Object3D[]>();

  contentGroup.traverse((obj) => {
    if (
      !(obj instanceof THREE.Mesh) ||
      obj.userData?.isHelperGizmo ||
      obj.userData?.isTranslucentVfx
    ) {
      return;
    }
    if (obj.userData?.nodeType === 'prop') {
      propMeshes.push(obj);
    } else if (obj.userData?.nodeType === 'actor' && obj.userData?.nodeId) {
      const aid = String(obj.userData.nodeId);
      const arr = actorMeshesById.get(aid) ?? [];
      arr.push(obj);
      actorMeshesById.set(aid, arr);
    }
  });

  const nSamples = Math.max(3, Math.min(25, sampleCount));
  const samples: TimestampTelemetrySample[] = [];
  const warningsSet = new Set<string>();
  const suggestionsSet = new Set<string>();
  const observedAxisSigns: number[] = [];

  for (let s = 0; s < nSamples; s++) {
    const uTime = nSamples === 1 ? 0 : s / (nSamples - 1);
    const tSec = Math.round(uTime * durationSec * 1000) / 1000;

    syncActorsAtTime(tSec);
    contentGroup.updateMatrixWorld(true);
    const dynActors = evaluateActorsAtTime(actors, tSec);

    const pose = evaluateChoreographyAtTime(
      tSec,
      keyframes,
      actors,
      rig,
      dynamics
    );

    testCam.position.copy(pose.position);
    testCam.quaternion.copy(pose.quaternion);
    testCam.fov = focalLengthToVerticalFov(pose.focalLengthMm, aspectVal);
    testCam.aspect = aspectVal;
    testCam.updateProjectionMatrix();
    testCam.updateMatrixWorld(true);

    const floorClearanceOk = pose.position.y >= 0.14;
    if (!floorClearanceOk) {
      warningsSet.add(
        `Camera clips near/below floor (y=${pose.position.y.toFixed(2)}m) at t=${tSec.toFixed(2)}s.`
      );
      suggestionsSet.add('Raise camera keyframe Y position to at least 0.22m.');
    }

    let cameraCollisionProp: string | null = null;
    for (const p of props) {
      if (
        p.visible === false ||
        p.kind === 'arch' ||
        p.kind === 'fire' ||
        p.kind === 'smoke_volume' ||
        p.kind === 'lava'
      ) {
        continue;
      }
      const pObj = contentGroup.getObjectByName(p.id);
      if (pObj && !pObj.visible) continue;
      const posArr = pObj
        ? [pObj.position.x, pObj.position.y, pObj.position.z]
        : p.position;
      const dx = pose.position.x - posArr[0];
      const dz = pose.position.z - posArr[2];
      const rad = -THREE.MathUtils.degToRad(p.rotationY || 0);
      const lx = dx * Math.cos(rad) - dz * Math.sin(rad);
      const lz = dx * Math.sin(rad) + dz * Math.cos(rad);
      const minY =
        p.kind === 'box' || p.kind === 'rock' || p.kind === 'sphere'
          ? posArr[1] - p.scale[1] * 0.5
          : posArr[1];
      const maxY = minY + p.scale[1];
      if (
        pose.position.y >= minY &&
        pose.position.y <= maxY &&
        Math.abs(lx) < p.scale[0] * 0.5 + 0.12 &&
        Math.abs(lz) < p.scale[2] * 0.5 + 0.12
      ) {
        cameraCollisionProp = p.name;
        warningsSet.add(
          `Camera collides inside prop "${p.name}" at t=${tSec.toFixed(2)}s.`
        );
        suggestionsSet.add(
          `Move camera spline at t=${tSec.toFixed(2)}s at least 0.5m clear of "${p.name}".`
        );
        break;
      }
    }

    const actorSamples: ActorSampleTelemetry[] = [];

    for (const actor of dynActors) {
      if (actor.visible === false) continue;
      const actorObj = contentGroup.children.find(
        (c) => c.userData?.nodeType === 'actor' && c.userData?.nodeId === actor.id
      );
      if (!actorObj || !actorObj.visible) continue;

      const kp = extractActorWorldKeypoints(actorObj, actor);
      const h = actor.heightMeters ?? 1.8;
      const eyesWorld =
        kp.joints.l_eye && kp.joints.r_eye
          ? kp.joints.l_eye.clone().add(kp.joints.r_eye).multiplyScalar(0.5)
          : kp.joints.nose ??
            new THREE.Vector3(
              actor.position[0],
              actor.position[1] + h * 0.82,
              actor.position[2]
            );

      // Compute exact top of head INCLUDING built-in morphology crown/horns AND any prop attached to head/crown!
      const extraHeadgearM =
        actor.morphology?.crown || actor.morphology?.horns ? h * 0.14 : h * 0.085;
      let headTopWorld = eyesWorld.clone().add(new THREE.Vector3(0, extraHeadgearM, 0));
      const crownSock = actorObj.userData?.sockets?.crown as
        | THREE.Object3D
        | undefined;
      if (crownSock) {
        const cw = new THREE.Vector3();
        crownSock.getWorldPosition(cw);
        const topEstY =
          cw.y + (actor.morphology?.crown ? h * 0.075 : h * 0.025);
        if (topEstY > headTopWorld.y) {
          headTopWorld = new THREE.Vector3(cw.x, topEstY, cw.z);
        }
      }
      for (const pr of props) {
        if (
          pr.attachTo?.targetId === actor.id &&
          /crown|head|helmet/i.test(pr.attachTo.bone || '')
        ) {
          const prObj = contentGroup.getObjectByName(pr.id);
          if (prObj && prObj.visible) {
            const prBox = new THREE.Box3().setFromObject(prObj);
            if (!prBox.isEmpty() && prBox.max.y > headTopWorld.y) {
              headTopWorld = new THREE.Vector3(
                eyesWorld.x,
                prBox.max.y,
                eyesWorld.z
              );
            }
          }
        }
      }

      const feetWorld =
        kp.joints.l_ankle && kp.joints.r_ankle
          ? kp.joints.l_ankle.clone().add(kp.joints.r_ankle).multiplyScalar(0.5)
          : new THREE.Vector3(...actor.position);

      const projectUV = (pt: THREE.Vector3) => {
        const view = pt.clone().applyMatrix4(testCam.matrixWorldInverse);
        const ndc = pt.clone().project(testCam);
        return {
          u: (ndc.x + 1) * 0.5,
          v: (1 - ndc.y) * 0.5,
          inFront: -view.z > 0.08,
          dist: pose.position.distanceTo(pt),
        };
      };

      const pEyes = projectUV(eyesWorld);
      const pTop = projectUV(headTopWorld);
      const pFeet = projectUV(feetWorld);

      // Anatomical cranium-to-chin height (2 * headRadius = 0.144 * heightMeters, excluding tall crown spires)
      const headRadiusM = h * 0.072;
      const pCranium = projectUV(
        eyesWorld.clone().add(new THREE.Vector3(0, headRadiusM, 0))
      );
      const pChin = projectUV(
        eyesWorld.clone().add(new THREE.Vector3(0, -headRadiusM, 0))
      );

      const inFrame =
        pEyes.inFront &&
        pEyes.u >= 0 &&
        pEyes.u <= 1 &&
        pEyes.v >= 0 &&
        pEyes.v <= 1;

      const headMinV = Math.min(pCranium.v, pChin.v);
      const headMaxV = Math.max(pCranium.v, pChin.v);
      const headOverlapsFrame =
        pEyes.inFront &&
        pCranium.inFront &&
        pChin.inFront &&
        pEyes.u >= -0.15 &&
        pEyes.u <= 1.15 &&
        headMaxV >= 0.05 &&
        headMinV <= 0.95;

      const headHeightPct = headOverlapsFrame
        ? Math.round(Math.abs(pChin.v - pCranium.v) * 10000) / 100
        : 0;

      const insideSafeZone =
        inFrame &&
        pEyes.u >= safeBox.uMin &&
        pEyes.u <= safeBox.uMax &&
        pEyes.v >= safeBox.vMin &&
        pEyes.v <= safeBox.vMax;

      // Cropped head/crown check: v <= 0.03 means <3% headroom or sliced off top edge (v < 0)!
      const headClippedTop = pEyes.inFront && pEyes.v > 0 && pTop.v < 0.032;
      const feetVisible =
        pFeet.inFront &&
        pFeet.u >= 0 &&
        pFeet.u <= 1 &&
        pFeet.v >= 0 &&
        pFeet.v <= 0.99;

      // Exclude props attached directly to THIS actor (his own gada, sword, or crown) from occluding him!
      const ownAttachedPropIds = new Set(
        props
          .filter((pr) => pr.attachTo?.targetId === actor.id)
          .map((pr) => pr.id)
      );
      const activePropMeshes = propMeshes.filter(
        (m) =>
          m.visible &&
          m.parent?.visible !== false &&
          !ownAttachedPropIds.has(String(m.userData?.nodeId || ''))
      );

      // Collect all OTHER visible actors' meshes to detect Character-Blocking-Character!
      const otherActorMeshes: THREE.Object3D[] = [];
      for (const [otherId, mList] of actorMeshesById.entries()) {
        if (otherId === actor.id) continue;
        const otherRoot = contentGroup.getObjectByName(otherId);
        if (otherRoot && !otherRoot.visible) continue;
        for (const m of mList) {
          if (m.visible) otherActorMeshes.push(m);
        }
      }

      const rayTargets = [
        eyesWorld,
        kp.joints.neck ?? eyesWorld,
        kp.joints.l_shoulder ?? eyesWorld,
        kp.joints.r_shoulder ?? eyesWorld,
        kp.joints.l_hip && kp.joints.r_hip
          ? kp.joints.l_hip.clone().add(kp.joints.r_hip).multiplyScalar(0.5)
          : eyesWorld,
      ];

      let unoccludedRays = 0;
      const propBlockers = new Set<string>();
      const actorBlockers = new Set<string>();
      let eyesBlockedByActor: string | null = null;

      for (let rIdx = 0; rIdx < rayTargets.length; rIdx++) {
        const targetPt = rayTargets[rIdx];
        const dir = targetPt.clone().sub(pose.position);
        const dist = dir.length();
        if (dist < 0.05) {
          unoccludedRays++;
          continue;
        }
        raycaster.set(pose.position, dir.normalize());
        raycaster.near = 0.05;
        raycaster.far = Math.max(0.06, dist - 0.14);

        const propHits = raycaster.intersectObjects(activePropMeshes, true);
        const actorHits =
          otherActorMeshes.length > 0
            ? raycaster.intersectObjects(otherActorMeshes, true)
            : [];

        if (propHits.length === 0 && actorHits.length === 0) {
          unoccludedRays++;
        } else {
          if (propHits.length > 0) {
            const hitId = propHits[0].object.userData?.nodeId;
            const propNode = props.find((pr) => pr.id === hitId);
            propBlockers.add(propNode?.name ?? 'Architecture Prop');
          }
          if (actorHits.length > 0) {
            const blockerId = String(actorHits[0].object.userData?.nodeId || '');
            const blockerActor = actors.find((a) => a.id === blockerId);
            const blockerName = blockerActor?.name ?? blockerId;
            actorBlockers.add(blockerName);
            if (rIdx === 0) {
              eyesBlockedByActor = blockerName;
            }
          }
        }
      }

      const visibilityPct = Math.round((unoccludedRays / rayTargets.length) * 100);
      const occludedByProps = [...propBlockers];
      const occludedByActors = [...actorBlockers];

      const isTrackedSubject =
        keyframes.some((k) => k.targetActorId === actor.id) || actors.length <= 3;

      if (isTrackedSubject) {
        if (!inFrame) {
          warningsSet.add(
            `Out of Frame: "${actor.name}" eyes leave frame (u=${pEyes.u.toFixed(2)}, v=${pEyes.v.toFixed(2)}) at t=${tSec.toFixed(2)}s.`
          );
          suggestionsSet.add(
            `Set targetActorId="${actor.id}" on keyframes or widen focalLengthMm so "${actor.name}" stays in frame.`
          );
        } else if (headClippedTop) {
          warningsSet.add(
            `Cropped Head/Crown: "${actor.name}" top of head/crown clips upper frame edge (topV=${pTop.v.toFixed(2)}) at t=${tSec.toFixed(2)}s.`
          );
          suggestionsSet.add(
            `Tilt up (+3° to +6° pitch), raise camera Y by +0.25m, or pull back / widen focalLengthMm by 6–10mm so "${actor.name}"'s head/crown has clean headroom.`
          );
        } else if (!insideSafeZone && aspectRatio === '9:16') {
          warningsSet.add(
            `Safe-Zone Drift: "${actor.name}" eyes sit outside 9:16 OTT safe zone (u=${pEyes.u.toFixed(2)}, v=${pEyes.v.toFixed(2)}) at t=${tSec.toFixed(2)}s.`
          );
          suggestionsSet.add(
            `Keep subject eyes within u=[0.08..0.92], v=[0.12..0.78] so vertical UI overlays do not cover their face.`
          );
        }

        if (inFrame && (eyesBlockedByActor || (occludedByActors.length > 0 && visibilityPct <= 60))) {
          const who = eyesBlockedByActor ?? occludedByActors.join(', ');
          warningsSet.add(
            `Character Blocking Character: "${who}" blocks "${actor.name}"${
              eyesBlockedByActor ? "'s face/eyes" : ` (${100 - visibilityPct}% body)`
            } at t=${tSec.toFixed(2)}s.`
          );
          suggestionsSet.add(
            `Truck camera laterally by 0.5–1.0m or raise camera elevation (+0.35m) to open a clean gap between foreground "${who}" and "${actor.name}".`
          );
        }

        if (inFrame && visibilityPct <= 40 && occludedByProps.length > 0) {
          warningsSet.add(
            `Prop Occlusion: "${actor.name}" is ${100 - visibilityPct}% blocked by ${occludedByProps.join(', ')} at t=${tSec.toFixed(2)}s.`
          );
          suggestionsSet.add(
            `Shift camera arc laterally or raise elevation to clear line-of-sight past ${occludedByProps.join(', ')}.`
          );
        }
      }

      actorSamples.push({
        actorId: actor.id,
        actorName: actor.name,
        inFrame,
        insideSafeZone,
        headClippedTop,
        feetVisible,
        headHeightPct,
        screenEyesUV: [
          Math.round(pEyes.u * 1000) / 1000,
          Math.round(pEyes.v * 1000) / 1000,
        ],
        screenHeadTopV: Math.round(pTop.v * 1000) / 1000,
        distanceM: Math.round(pEyes.dist * 100) / 100,
        visibilityPct,
        occludedByProps,
        occludedByActors,
      });
    }

    let axisScreenSign: number | null = null;
    if (actorSamples.length >= 2) {
      const a0 = actorSamples[0];
      const a1 = actorSamples[1];
      const du = a1.screenEyesUV[0] - a0.screenEyesUV[0];
      if (Math.abs(du) > 0.03) {
        axisScreenSign = du > 0 ? 1 : -1;
        observedAxisSigns.push(axisScreenSign);
      }
    }

    samples.push({
      timeSec: tSec,
      cameraPosition: [
        Math.round(pose.position.x * 100) / 100,
        Math.round(pose.position.y * 100) / 100,
        Math.round(pose.position.z * 100) / 100,
      ],
      focalLengthMm: Math.round(pose.focalLengthMm * 10) / 10,
      apertureFStop: pose.apertureFStop,
      focusDistanceM: pose.focusDistanceM,
      cameraCollisionProp,
      floorClearanceOk,
      axisScreenSign,
      actors: actorSamples,
    });
  }

  let axis180ConsistentIntraShot = true;
  let lineCrossingStatus: ShotTelemetryReport['lineCrossingStatus'] = 'OK';

  if (observedAxisSigns.length >= 2) {
    const first = observedAxisSigns[0];
    if (observedAxisSigns.some((sgn) => sgn !== first)) {
      axis180ConsistentIntraShot = false;
      lineCrossingStatus = 'CROSSED_WITHIN_SHOT';
      warningsSet.add(
        `Crossing the 180° Line (Intra-Shot): camera crosses the axis between "${actors[0]?.name}" and "${actors[1]?.name}" mid-shot, flipping their left/right screen sides.`
      );
      suggestionsSet.add(
        'Keep all camera keyframes on the same side of the line connecting the two actors unless an intentional 180° wraparound is motivated on screen.'
      );
    }
  }

  const posCount = observedAxisSigns.filter((x) => x > 0).length;
  const negCount = observedAxisSigns.filter((x) => x < 0).length;
  const axisSignSummary =
    observedAxisSigns.length === 0 ? null : posCount >= negCount ? 1 : -1;

  let axis180ConsistentWithPrevShot = true;
  if (
    previousShotAxisSign !== null &&
    axisSignSummary !== null &&
    previousShotAxisSign !== axisSignSummary
  ) {
    axis180ConsistentWithPrevShot = false;
    lineCrossingStatus = 'CROSSED_FROM_PREVIOUS_SHOT';
    warningsSet.add(
      `Crossing the 180° Line (Cut Violation): screen left/right order between "${actors[0]?.name}" and "${actors[1]?.name}" reversed from the previous shot!`
    );

    // Compute exact mirrored camera position across the Actor0 -> Actor1 XZ line!
    if (actors.length >= 2 && samples.length > 0) {
      const a0 = actors[0].position;
      const a1 = actors[1].position;
      const cam0 = samples[0].cameraPosition;
      const ax = a1[0] - a0[0];
      const az = a1[2] - a0[2];
      const lenSq = Math.max(1e-4, ax * ax + az * az);
      const tProj = ((cam0[0] - a0[0]) * ax + (cam0[2] - a0[2]) * az) / lenSq;
      const footX = a0[0] + tProj * ax;
      const footZ = a0[2] + tProj * az;
      const mirX = Math.round((2 * footX - cam0[0]) * 100) / 100;
      const mirZ = Math.round((2 * footZ - cam0[2]) * 100) / 100;
      suggestionsSet.add(
        `Mirror camera across the ${actors[0].name}–${actors[1].name} axis to approximately [${mirX}, ${cam0[1]}, ${mirZ}] to stay on the established 180° side.`
      );
    } else {
      suggestionsSet.add(
        'Mirror camera X/Z onto the same side of the dialogue axis as the previous shot.'
      );
    }
  }

  const midSampleIdx = Math.floor(samples.length / 2);
  const midSample = samples[midSampleIdx];
  let midFrameMaxHeadHeightPct = 0;
  if (midSample) {
    for (const actSample of midSample.actors) {
      if (actSample.headHeightPct > midFrameMaxHeadHeightPct) {
        midFrameMaxHeadHeightPct = actSample.headHeightPct;
      }
    }
  }
  const recommendedGuidance: 'camera' | 'blocking' =
    midFrameMaxHeadHeightPct > 20 ? 'camera' : 'blocking';
  const effectiveGuidance: ShotGuidanceLevel = guidance ?? recommendedGuidance;

  const warningCodesSet = new Set<string>();
  if (effectiveGuidance === 'camera' || effectiveGuidance === 'blocking') {
    for (const actor of actors) {
      if (actor.visible === false) continue;
      if (actor.id.toLowerCase().endsWith('_tail')) continue;
      if (!actorHasPerformanceDirection(actor)) {
        warningCodesSet.add('NO_PERFORMANCE_DIRECTION');
        warningsSet.add(
          `NO_PERFORMANCE_DIRECTION: Actor "${actor.name}" in a ${effectiveGuidance}-guided shot has no performance (want/thought/physicality) and no actionTrack performanceNote.`
        );
        suggestionsSet.add(
          `Add performance: { want, thought, physicality } or actionTrack[].performanceNote on "${actor.name}" so prompt.txt carries the acting.`
        );
      }
    }
  }

  // M0.4: Detect mechanical body timing (explicit linear actor tracks or >360° constant-velocity turntable spins)
  for (const actor of actors) {
    if (actor.visible === false) continue;

    if (
      actor.motionPath &&
      Array.isArray(actor.motionPath.waypoints) &&
      actor.motionPath.waypoints.length > 0 &&
      actor.motionPath.ease === 'linear'
    ) {
      warningCodesSet.add('MECHANICAL_TIMING');
      warningsSet.add(
        `MECHANICAL_TIMING: Actor "${actor.name}" motionPath uses linear easing (starts and stops abruptly like a rig).`
      );
      suggestionsSet.add(
        `Omit ease on "${actor.name}".motionPath (defaults to "easeInOut") or set "settle" for weighted stops.`
      );
    }

    if (
      Array.isArray(actor.transformTrack) &&
      actor.transformTrack.length >= 2 &&
      actor.transformTrack.some((kf, idx) => idx > 0 && kf.ease === 'linear')
    ) {
      warningCodesSet.add('MECHANICAL_TIMING');
      warningsSet.add(
        `MECHANICAL_TIMING: Actor "${actor.name}" transformTrack uses linear easing.`
      );
      suggestionsSet.add(
        `Use "easeInOut" or "settle" on "${actor.name}".transformTrack keyframes.`
      );
    }

    if (
      Array.isArray(actor.actionTrack) &&
      actor.actionTrack.some((b) => b.ease === 'linear')
    ) {
      warningCodesSet.add('MECHANICAL_TIMING');
      warningsSet.add(
        `MECHANICAL_TIMING: Actor "${actor.name}" actionTrack uses linear transition easing.`
      );
      suggestionsSet.add(
        `Omit ease on "${actor.name}".actionTrack beats (defaults to "easeInOut") or use "settle".`
      );
    }

    // Check >360° constant-angular-velocity turntable spins on actionTrack.facingYawDeg
    if (Array.isArray(actor.actionTrack) && actor.actionTrack.length >= 2) {
      const yawBeats = [...actor.actionTrack]
        .filter((b) => typeof b.facingYawDeg === 'number')
        .sort((a, b) => a.timeSec - b.timeSec);

      let totalSpinDeg = 0;
      const angularSpeeds: number[] = [];
      let prevTime = 0;
      let prevYaw = actor.rotationY || 0;

      if (yawBeats.length > 0) {
        prevTime = yawBeats[0].timeSec;
        prevYaw = yawBeats[0].facingYawDeg!;
        // Include initial transition from actor.rotationY if first beat is at t > 0
        if (prevTime > 0.02 && Math.abs(prevYaw - (actor.rotationY || 0)) > 1) {
          const d0 = Math.abs(prevYaw - (actor.rotationY || 0));
          totalSpinDeg += d0;
          angularSpeeds.push(d0 / prevTime);
        }
        for (let bi = 1; bi < yawBeats.length; bi++) {
          const dt = yawBeats[bi].timeSec - prevTime;
          const dy = Math.abs(yawBeats[bi].facingYawDeg! - prevYaw);
          if (dt > 1e-4 && dy > 0.5) {
            totalSpinDeg += dy;
            angularSpeeds.push(dy / dt);
          }
          prevTime = yawBeats[bi].timeSec;
          prevYaw = yawBeats[bi].facingYawDeg!;
        }
      }

      if (totalSpinDeg > 360 && angularSpeeds.length >= 2) {
        const meanOmega =
          angularSpeeds.reduce((a, b) => a + b, 0) / angularSpeeds.length;
        const variance =
          angularSpeeds.reduce((acc, w) => acc + (w - meanOmega) ** 2, 0) /
          angularSpeeds.length;
        const cv = meanOmega > 1e-3 ? Math.sqrt(variance) / meanOmega : 0;
        if (cv < 0.25) {
          warningCodesSet.add('MECHANICAL_TIMING');
          warningsSet.add(
            `MECHANICAL_TIMING: Actor "${actor.name}" rotates ${Math.round(
              totalSpinDeg
            )}° (>360°) at constant angular velocity (~${Math.round(
              meanOmega
            )}°/s turntable spin).`
          );
          suggestionsSet.add(
            `Replace constant-speed >360° facingYawDeg spin on "${actor.name}" with a wind-up beat, accelerated release, and "settle" follow-through (or use guidance: "blocking" so the model acts the swing freely).`
          );
        }
      }
    }

    // Also check >360° constant-velocity spin on actor.transformTrack rotation
    if (Array.isArray(actor.transformTrack) && actor.transformTrack.length >= 2) {
      const rotKfs = [...actor.transformTrack]
        .filter((k) => Array.isArray(k.rotation) && k.rotation.length >= 3)
        .sort((a, b) => a.timeSec - b.timeSec);
      for (const axis of [0, 1, 2] as const) {
        let spinDeg = 0;
        const omegas: number[] = [];
        for (let ki = 1; ki < rotKfs.length; ki++) {
          const dt = rotKfs[ki].timeSec - rotKfs[ki - 1].timeSec;
          const dr = Math.abs(
            rotKfs[ki].rotation![axis] - rotKfs[ki - 1].rotation![axis]
          );
          if (dt > 1e-4 && dr > 0.5) {
            spinDeg += dr;
            omegas.push(dr / dt);
          }
        }
        if (spinDeg > 360) {
          const hasExplicitLinear = rotKfs.some(
            (k, idx) => idx > 0 && k.ease === 'linear'
          );
          const meanW =
            omegas.length > 0
              ? omegas.reduce((a, b) => a + b, 0) / omegas.length
              : 0;
          const cv =
            omegas.length >= 2 && meanW > 1e-3
              ? Math.sqrt(
                  omegas.reduce((acc, w) => acc + (w - meanW) ** 2, 0) /
                    omegas.length
                ) / meanW
              : 0;
          if (hasExplicitLinear || (omegas.length >= 2 && cv < 0.25)) {
            warningCodesSet.add('MECHANICAL_TIMING');
            warningsSet.add(
              `MECHANICAL_TIMING: Actor "${actor.name}" transformTrack rotates ${Math.round(
                spinDeg
              )}° (>360°) at constant angular velocity.`
            );
            suggestionsSet.add(
              `Break >360° spins into anticipation, whip/easeInOut release, and "settle" follow-through.`
            );
            break;
          }
        }
      }
    }
  }

  const warnings = [...warningsSet];
  return {
    status: warnings.length === 0 ? 'CLEAN' : 'WARNINGS',
    aspectRatio,
    durationSec: Math.round(durationSec * 100) / 100,
    sampleCount: nSamples,
    midFrameMaxHeadHeightPct: Math.round(midFrameMaxHeadHeightPct * 100) / 100,
    recommendedGuidance,
    warningCodes: [...warningCodesSet],
    axisSignSummary,
    axis180ConsistentIntraShot,
    axis180ConsistentWithPrevShot,
    lineCrossingStatus,
    warnings,
    autoFixSuggestions: [...suggestionsSet],
    samples,
  };
}
