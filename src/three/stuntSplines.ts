import * as THREE from 'three';
import type {
  ActorAimBone,
  CameraDynamicsConfig,
  CameraKeyframe,
  EaseCurve,
  StabilizationMode,
  StageActorNode,
  StagePropNode,
  StuntSplineParams,
} from '../types/stage';
import { buildSpeedRampPreset } from './cameraDynamics';

export interface GeneratedStuntChoreography {
  name: string;
  summary: string;
  recommendedRig: StabilizationMode;
  keyframes: CameraKeyframe[];
  dynamics: CameraDynamicsConfig;
}

/**
 * Pushes a candidate camera point horizontally clear of solid architectural prop bounding boxes
 * by at least `clearanceM` meters (and keeps camera above `y >= 0.16m`), EXCEPT when intentionally
 * threading through an `arch` opening!
 */
function nudgeClearOfSolidProps(
  pt: THREE.Vector3,
  props: StagePropNode[],
  clearanceM: number,
  exemptPropId?: string | null
): [number, number, number] {
  const out = pt.clone();
  out.y = Math.max(0.16, out.y);

  for (const prop of props) {
    if (prop.id === exemptPropId) continue;
    // Arches have an open center portal — only collide against solid pillars/walls/boxes/rocks
    if (prop.kind === 'arch') continue;

    const halfW = prop.scale[0] * 0.5 + clearanceM;
    const halfH = prop.scale[1] + 0.2;
    const halfD = prop.scale[2] * 0.5 + clearanceM;

    // Transform candidate point into prop's local yaw frame
    const dx = out.x - prop.position[0];
    const dz = out.z - prop.position[2];
    const rad = -THREE.MathUtils.degToRad(prop.rotationY || 0);
    const lx = dx * Math.cos(rad) - dz * Math.sin(rad);
    const lz = dx * Math.sin(rad) + dz * Math.cos(rad);
    const minY =
      prop.kind === 'box' || prop.kind === 'rock' || prop.kind === 'sphere'
        ? prop.position[1] - prop.scale[1] * 0.5
        : prop.position[1];
    const maxY = minY + halfH;

    if (
      out.y >= minY &&
      out.y <= maxY &&
      Math.abs(lx) < halfW &&
      Math.abs(lz) < halfD
    ) {
      // Push outward along nearest local face
      const pushX = halfW - Math.abs(lx);
      const pushZ = halfD - Math.abs(lz);
      let nlx = lx;
      let nlz = lz;
      if (pushX < pushZ) {
        nlx = (lx >= 0 ? 1 : -1) * halfW;
      } else {
        nlz = (lz >= 0 ? 1 : -1) * halfD;
      }
      const inv = THREE.MathUtils.degToRad(prop.rotationY || 0);
      out.x = prop.position[0] + nlx * Math.cos(inv) - nlz * Math.sin(inv);
      out.z = prop.position[2] + nlx * Math.sin(inv) + nlz * Math.cos(inv);
    }
  }

  return [
    Math.round(out.x * 100) / 100,
    Math.round(out.y * 100) / 100,
    Math.round(out.z * 100) / 100,
  ];
}

function makeKf(params: {
  idx: number;
  label: string;
  position: [number, number, number];
  aimWorld: [number, number, number];
  roll?: number;
  focalLengthMm: number;
  targetActorId: string | null;
  aimBone?: ActorAimBone;
  staySec: number;
  travelSec: number;
  ease?: EaseCurve;
  framingOffsetYaw?: number;
  framingOffsetPitch?: number;
}): CameraKeyframe {
  const dx = params.aimWorld[0] - params.position[0];
  const dy = params.aimWorld[1] - params.position[1];
  const dz = params.aimWorld[2] - params.position[2];
  const horiz = Math.max(0.001, Math.hypot(dx, dz));
  const yaw =
    Math.round(THREE.MathUtils.radToDeg(Math.atan2(-dx, -dz)) * 100) / 100;
  const pitch =
    Math.round(
      THREE.MathUtils.clamp(THREE.MathUtils.radToDeg(Math.atan2(dy, horiz)), -85, 85) *
        100
    ) / 100;

  return {
    id: `kf-stunt-${Date.now()}-${params.idx}`,
    label: params.label,
    position: params.position,
    yaw,
    pitch,
    roll: Math.round((params.roll ?? 0) * 10) / 10,
    focalLengthMm: Math.round(
      THREE.MathUtils.clamp(params.focalLengthMm, 14, 200) * 10
    ) / 10,
    targetActorId: params.targetActorId,
    aimBone: params.aimBone ?? 'eyes',
    framingOffsetYaw: params.framingOffsetYaw ?? 0,
    framingOffsetPitch: params.framingOffsetPitch ?? 0,
    staySec: Math.round(Math.max(0, params.staySec) * 100) / 100,
    travelSec: Math.round(Math.max(0.15, params.travelSec) * 100) / 100,
    ease: params.ease ?? 'easeInOut',
  };
}

/**
 * Generates collision-checked multi-point 3D stunt splines + synchronized speed-ramps & camera impulses.
 */
export function buildParametricStuntSpline(
  params: StuntSplineParams,
  actors: StageActorNode[],
  props: StagePropNode[]
): GeneratedStuntChoreography {
  const primary =
    (params.targetActorId
      ? actors.find((a) => a.id === params.targetActorId)
      : null) ??
    actors[0] ??
    null;

  const secondary =
    (params.secondActorId
      ? actors.find((a) => a.id === params.secondActorId)
      : null) ??
    actors.find((a) => a.id !== primary?.id) ??
    primary;

  const subPos = new THREE.Vector3(...(primary?.position ?? [0, 0, 0]));
  const subH = primary?.heightMeters ?? 1.8;
  const subEyes: [number, number, number] = [
    subPos.x,
    subPos.y + subH * 0.82,
    subPos.z,
  ];
  const subFacingRad = THREE.MathUtils.degToRad(primary?.rotationY ?? 0);
  const clearance = params.clearanceM ?? 0.45;
  const dirSign = params.direction === 'cw' ? -1 : 1;
  const dur = Math.max(1.6, params.durationSec ?? 3.6);

  switch (params.preset) {
    case 'helix_spiral_rise': {
      const r0 = params.startRadiusM ?? 1.75;
      const r1 = params.endRadiusM ?? 3.8;
      const y0 = subPos.y + (params.startHeightM ?? 0.42);
      const y1 = subPos.y + (params.endHeightM ?? 3.4);
      const arcDeg = params.arcDegrees ?? 270;
      const bank = params.bankRollDeg ?? 12;
      const mm0 = params.focalLengthMm ?? 35;
      const mm1 = params.endFocalLengthMm ?? 24;
      const steps = 7;
      const segDur = (dur - 0.55) / (steps - 1);

      const keyframes: CameraKeyframe[] = [];
      for (let i = 0; i < steps; i++) {
        const u = i / (steps - 1);
        const ang = subFacingRad + dirSign * THREE.MathUtils.degToRad(u * arcDeg);
        const r = THREE.MathUtils.lerp(r0, r1, u);
        const y = THREE.MathUtils.lerp(y0, y1, u);
        const rawPt = new THREE.Vector3(
          subPos.x + Math.sin(ang) * r,
          y,
          subPos.z + Math.cos(ang) * r
        );
        const pos = nudgeClearOfSolidProps(rawPt, props, clearance);
        const rollWave = Math.sin(u * Math.PI) * bank * dirSign;

        keyframes.push(
          makeKf({
            idx: i,
            label: i === 0 ? 'Helix Low' : i === steps - 1 ? 'Helix Crest' : `Arc ${i}`,
            position: pos,
            aimWorld: subEyes,
            roll: rollWave,
            focalLengthMm: THREE.MathUtils.lerp(mm0, mm1, u),
            targetActorId: primary?.id ?? null,
            aimBone: i === 0 ? 'chest' : 'eyes',
            staySec: i === 0 ? 0.25 : i === steps - 1 ? 0.3 : 0,
            travelSec: segDur,
            ease: 'easeInOut',
          })
        );
      }

      return {
        name: 'Helix Spiral Rise',
        summary: `${arcDeg}° ascending corkscrew helix (${r0}m → ${r1}m radius, ${y0.toFixed(1)}m → ${y1.toFixed(1)}m elevation) with ${bank}° banking.`,
        recommendedRig: 'crane',
        keyframes,
        dynamics: {
          speedRamps: buildSpeedRampPreset('ramp_in_out', dur),
          normalizeDuration: true,
          impulses: [],
        },
      };
    }

    case 'fpv_gap_thread': {
      // Find target arch or gap prop if specified, otherwise pick nearest arch or synthesize portal point ahead of hero
      const gapProp =
        (params.throughPropId
          ? props.find((p) => p.id === params.throughPropId)
          : null) ??
        props.find((p) => p.kind === 'arch') ??
        null;

      const bank = params.bankRollDeg ?? 22;
      const mm = params.focalLengthMm ?? 18;

      const portalCenter = gapProp
        ? new THREE.Vector3(
            gapProp.position[0],
            gapProp.position[1] + Math.min(2.1, gapProp.scale[1] * 0.52),
            gapProp.position[2]
          )
        : new THREE.Vector3(
            subPos.x + Math.sin(subFacingRad) * 3.4,
            subPos.y + 1.55,
            subPos.z + Math.cos(subFacingRad) * 3.4
          );

      // Thread vector from behind portal -> through portal -> skimming right up to hero eyes!
      const toHero = subPos.clone().sub(portalCenter);
      if (toHero.lengthSq() < 0.25) toHero.set(0, 0, 3.0);
      const fwdDir = toHero.clone().setY(0).normalize();
      const sideDir = new THREE.Vector3(-fwdDir.z, 0, fwdDir.x);

      const pStart = portalCenter
        .clone()
        .addScaledVector(fwdDir, -4.5)
        .addScaledVector(sideDir, 1.4 * dirSign)
        .setY(portalCenter.y + 1.8);
      const pEntry = portalCenter
        .clone()
        .addScaledVector(fwdDir, -1.1)
        .addScaledVector(sideDir, 0.25 * dirSign);
      const pThread = portalCenter.clone();
      const pSkim = subPos
        .clone()
        .addScaledVector(fwdDir, -1.35)
        .addScaledVector(sideDir, -0.35 * dirSign)
        .setY(subPos.y + subH * 0.78);

      const pts = [pStart, pEntry, pThread, pSkim].map((p) =>
        nudgeClearOfSolidProps(p, props, 0.3, gapProp?.id)
      );
      const seg = (dur - 0.35) / 3;

      const keyframes: CameraKeyframe[] = [
        makeKf({
          idx: 0,
          label: 'FPV High Dive',
          position: pts[0],
          aimWorld: [portalCenter.x, portalCenter.y, portalCenter.z],
          roll: -bank * 0.5 * dirSign,
          focalLengthMm: mm,
          targetActorId: primary?.id ?? null,
          aimBone: 'chest',
          staySec: 0.1,
          travelSec: seg * 0.9,
          ease: 'whip',
        }),
        makeKf({
          idx: 1,
          label: 'Portal Align',
          position: pts[1],
          aimWorld: subEyes,
          roll: bank * dirSign,
          focalLengthMm: mm,
          targetActorId: primary?.id ?? null,
          aimBone: 'eyes',
          staySec: 0,
          travelSec: seg * 0.75,
          ease: 'whip',
        }),
        makeKf({
          idx: 2,
          label: 'Gap Thread',
          position: pts[2],
          aimWorld: subEyes,
          roll: -bank * 0.65 * dirSign,
          focalLengthMm: mm + 4,
          targetActorId: primary?.id ?? null,
          aimBone: 'eyes',
          staySec: 0,
          travelSec: seg * 1.35,
          ease: 'easeOut',
        }),
        makeKf({
          idx: 3,
          label: 'Hero Lock Pullout',
          position: pts[3],
          aimWorld: subEyes,
          roll: 0,
          focalLengthMm: params.endFocalLengthMm ?? 28,
          targetActorId: primary?.id ?? null,
          aimBone: 'eyes',
          staySec: 0.25,
          travelSec: 0.5,
          ease: 'easeOut',
        }),
      ];

      return {
        name: 'FPV Gap Thread & Hero Lock',
        summary: `High-velocity ${mm}mm FPV dive threading through ${gapProp ? `"${gapProp.name}"` : 'portal gap'} with ${bank}° Dutch banking into tight hero lock.`,
        recommendedRig: 'fpv',
        keyframes,
        dynamics: {
          speedRamps: buildSpeedRampPreset('whip_snap_hitstop', dur),
          normalizeDuration: true,
          impulses: [
            {
              timeSec: Math.round(dur * 0.78 * 100) / 100,
              intensity: 0.65,
              durationSec: 0.35,
              direction: 'axial_punch',
              focalPunchMm: 4,
            },
          ],
        },
      };
    }

    case 'pendulum_swoop': {
      const rStart = params.startRadiusM ?? 4.6;
      const rEnd = params.endRadiusM ?? 1.45;
      const yHigh = subPos.y + (params.startHeightM ?? 3.8);
      const yLow = subPos.y + 0.26;
      const yHero = subPos.y + subH * 0.62;
      const bank = params.bankRollDeg ?? 14;

      const fwd = new THREE.Vector3(Math.sin(subFacingRad), 0, Math.cos(subFacingRad));
      const side = new THREE.Vector3(fwd.z, 0, -fwd.x);

      const p0 = nudgeClearOfSolidProps(
        subPos.clone().addScaledVector(fwd, rStart).addScaledVector(side, -1.6 * dirSign).setY(yHigh),
        props,
        clearance
      );
      const p1 = nudgeClearOfSolidProps(
        subPos.clone().addScaledVector(fwd, (rStart + rEnd) * 0.45).addScaledVector(side, 0.4 * dirSign).setY(yLow),
        props,
        clearance
      );
      const p2 = nudgeClearOfSolidProps(
        subPos.clone().addScaledVector(fwd, rEnd).addScaledVector(side, 0.55 * dirSign).setY(yHero),
        props,
        clearance
      );

      const seg = (dur - 0.5) / 2;
      return {
        name: 'Pendulum Crane Swoop',
        summary: `Drops from ${yHigh.toFixed(1)}m high crane through a 0.26m ground-skim valley and swings up into a heroic low-angle close-up.`,
        recommendedRig: 'crane',
        keyframes: [
          makeKf({
            idx: 0,
            label: 'High Release',
            position: p0,
            aimWorld: [subPos.x, subPos.y + subH * 0.5, subPos.z],
            roll: 0,
            focalLengthMm: params.focalLengthMm ?? 24,
            targetActorId: primary?.id ?? null,
            aimBone: 'pelvis',
            staySec: 0.2,
            travelSec: seg,
            ease: 'whip',
          }),
          makeKf({
            idx: 1,
            label: 'Floor Skim Apex',
            position: p1,
            aimWorld: subEyes,
            roll: bank * dirSign,
            focalLengthMm: 28,
            targetActorId: primary?.id ?? null,
            aimBone: 'chest',
            staySec: 0,
            travelSec: seg,
            ease: 'easeOut',
          }),
          makeKf({
            idx: 2,
            label: 'Low Hero Rise',
            position: p2,
            aimWorld: subEyes,
            roll: 0,
            focalLengthMm: params.endFocalLengthMm ?? 40,
            targetActorId: primary?.id ?? null,
            aimBone: 'eyes',
            staySec: 0.3,
            travelSec: 0.5,
            ease: 'easeOut',
          }),
        ],
        dynamics: {
          speedRamps: buildSpeedRampPreset('ramp_in_out', dur),
          normalizeDuration: true,
          impulses: [],
        },
      };
    }

    case 'whip_pan_two_subject': {
      const posA = new THREE.Vector3(...(primary?.position ?? [-1, 0, 0]));
      const posB = new THREE.Vector3(...(secondary?.position ?? [1.5, 0, -1]));
      const hA = primary?.heightMeters ?? 1.8;
      const hB = secondary?.heightMeters ?? 1.8;
      const mid = posA.clone().add(posB).multiplyScalar(0.5);
      const axis = posB.clone().sub(posA);
      if (axis.lengthSq() < 0.05) axis.set(2, 0, 0);
      // Place camera strictly on ONE side of the 180-degree dialogue line!
      const perp = new THREE.Vector3(-axis.z, 0, axis.x).normalize();
      const dist = params.startRadiusM ?? Math.max(1.8, axis.length() * 0.65);

      const camA = nudgeClearOfSolidProps(
        posA.clone().lerp(mid, 0.35).addScaledVector(perp, dist).setY(posA.y + hA * 0.8),
        props,
        clearance
      );
      const camMid = nudgeClearOfSolidProps(
        mid.clone().addScaledVector(perp, dist * 0.88).setY((posA.y + posB.y) * 0.5 + hA * 0.78),
        props,
        clearance
      );
      const camB = nudgeClearOfSolidProps(
        posB.clone().lerp(mid, 0.35).addScaledVector(perp, dist * 0.92).setY(posB.y + hB * 0.8),
        props,
        clearance
      );

      const whipStart = Math.round(dur * 0.34 * 100) / 100;
      const whipDur = Math.max(0.38, dur * 0.28);
      const holdEnd = Math.max(0.35, dur - whipStart - whipDur);

      return {
        name: '180°-Safe Two-Subject Whip Pan',
        summary: `Holds on ${primary?.name ?? 'Subject A'}, executes a high-velocity whip-arc across to ${secondary?.name ?? 'Subject B'} while strictly preserving the 180° axis.`,
        recommendedRig: 'handheld',
        keyframes: [
          makeKf({
            idx: 0,
            label: `Hold ${primary?.name ?? 'A'}`,
            position: camA,
            aimWorld: [posA.x, posA.y + hA * 0.82, posA.z],
            roll: 0,
            focalLengthMm: params.focalLengthMm ?? 50,
            targetActorId: primary?.id ?? null,
            aimBone: 'eyes',
            staySec: whipStart,
            travelSec: whipDur * 0.5,
            ease: 'whip',
          }),
          makeKf({
            idx: 1,
            label: 'Whip Blur Blur-Arc',
            position: camMid,
            aimWorld: [mid.x, mid.y + hA * 0.8, mid.z],
            roll: (params.bankRollDeg ?? 9) * dirSign,
            focalLengthMm: 38,
            targetActorId: null,
            staySec: 0,
            travelSec: whipDur * 0.5,
            ease: 'whip',
          }),
          makeKf({
            idx: 2,
            label: `Snap ${secondary?.name ?? 'B'}`,
            position: camB,
            aimWorld: [posB.x, posB.y + hB * 0.82, posB.z],
            roll: 0,
            focalLengthMm: params.endFocalLengthMm ?? 55,
            targetActorId: secondary?.id ?? null,
            aimBone: 'eyes',
            staySec: holdEnd,
            travelSec: 0.4,
            ease: 'easeOut',
          }),
        ],
        dynamics: {
          speedRamps: [],
          normalizeDuration: true,
          impulses: [
            {
              timeSec: Math.round((whipStart + whipDur) * 100) / 100,
              intensity: 0.55,
              durationSec: 0.28,
              direction: 'lateral',
            },
          ],
        },
      };
    }

    case 'bullet_time_orbit_ramps': {
      const r = params.startRadiusM ?? 2.15;
      const arcDeg = params.arcDegrees ?? 220;
      const bank = params.bankRollDeg ?? 10;
      const steps = 6;
      const segDur = (dur - 0.4) / (steps - 1);

      const keyframes: CameraKeyframe[] = [];
      for (let i = 0; i < steps; i++) {
        const u = i / (steps - 1);
        const ang =
          subFacingRad -
          dirSign * THREE.MathUtils.degToRad(arcDeg * 0.35) +
          dirSign * THREE.MathUtils.degToRad(u * arcDeg);
        const y = subPos.y + subH * (0.76 - 0.16 * Math.sin(u * Math.PI));
        const pos = nudgeClearOfSolidProps(
          new THREE.Vector3(
            subPos.x + Math.sin(ang) * r,
            y,
            subPos.z + Math.cos(ang) * r
          ),
          props,
          clearance
        );
        keyframes.push(
          makeKf({
            idx: i,
            label: i === 0 ? 'Bullet Entry' : i === steps - 1 ? 'Hero Freeze' : `Orbit ${i}`,
            position: pos,
            aimWorld: subEyes,
            roll: Math.sin(u * Math.PI) * bank * dirSign,
            focalLengthMm: params.focalLengthMm ?? 35,
            targetActorId: primary?.id ?? null,
            aimBone: 'eyes',
            staySec: i === 0 ? 0.15 : i === steps - 1 ? 0.25 : 0,
            travelSec: segDur,
            ease: 'linear',
          })
        );
      }

      return {
        name: 'Bullet-Time Speed-Ramp Orbit',
        summary: `${arcDeg}° hero orbit paired with a 0.35x → 4.6x → 0.22x bullet-time speed ramp and impact punch.`,
        recommendedRig: 'gimbal',
        keyframes,
        dynamics: {
          speedRamps: buildSpeedRampPreset('bullet_time_whip', dur),
          normalizeDuration: true,
          impulses: [
            {
              timeSec: Math.round(dur * 0.63 * 100) / 100,
              intensity: 0.75,
              durationSec: 0.36,
              direction: 'axial_punch',
              focalPunchMm: 6,
            },
          ],
        },
      };
    }

    case 'ankle_to_eyes_pedestal_reveal': {
      const r0 = params.startRadiusM ?? 1.55;
      const r1 = params.endRadiusM ?? 1.25;
      const fwd = new THREE.Vector3(Math.sin(subFacingRad), 0, Math.cos(subFacingRad));
      const side = new THREE.Vector3(fwd.z, 0, -fwd.x);

      const pFeet = nudgeClearOfSolidProps(
        subPos.clone().addScaledVector(fwd, r0).addScaledVector(side, -0.32 * dirSign).setY(subPos.y + 0.24),
        props,
        clearance
      );
      const pWaist = nudgeClearOfSolidProps(
        subPos.clone().addScaledVector(fwd, (r0 + r1) * 0.5).addScaledVector(side, 0.18 * dirSign).setY(subPos.y + subH * 0.52),
        props,
        clearance
      );
      const pEyes = nudgeClearOfSolidProps(
        subPos.clone().addScaledVector(fwd, r1).addScaledVector(side, 0.22 * dirSign).setY(subPos.y + subH * 0.81),
        props,
        clearance
      );

      const seg = (dur - 0.65) / 2;
      return {
        name: 'Boots-to-Eyes Pedestal Reveal',
        summary: `Starts low at 0.24m locked onto actor's feet, rises along weapon/torso, and settles on an 85mm close-up of actor's eyes.`,
        recommendedRig: 'fluid',
        keyframes: [
          makeKf({
            idx: 0,
            label: 'Boots Lock',
            position: pFeet,
            aimWorld: [subPos.x, subPos.y + 0.12, subPos.z],
            focalLengthMm: params.focalLengthMm ?? 50,
            targetActorId: primary?.id ?? null,
            aimBone: 'feet',
            staySec: 0.25,
            travelSec: seg,
            ease: 'easeInOut',
          }),
          makeKf({
            idx: 1,
            label: 'Weapon / Waist Sweep',
            position: pWaist,
            aimWorld: [subPos.x, subPos.y + subH * 0.55, subPos.z],
            focalLengthMm: 65,
            targetActorId: primary?.id ?? null,
            aimBone: primary?.prop && primary.prop !== 'none' ? 'weapon_tip' : 'pelvis',
            staySec: 0,
            travelSec: seg,
            ease: 'easeInOut',
          }),
          makeKf({
            idx: 2,
            label: 'Eyes ECU',
            position: pEyes,
            aimWorld: subEyes,
            focalLengthMm: params.endFocalLengthMm ?? 85,
            targetActorId: primary?.id ?? null,
            aimBone: 'eyes',
            staySec: 0.4,
            travelSec: 0.4,
            ease: 'easeOut',
          }),
        ],
        dynamics: {
          speedRamps: [],
          normalizeDuration: true,
          impulses: [],
        },
      };
    }

    case 'weapon_follow_slash': {
      const fwd = new THREE.Vector3(Math.sin(subFacingRad), 0, Math.cos(subFacingRad));
      const side = new THREE.Vector3(fwd.z, 0, -fwd.x);
      const r = params.startRadiusM ?? 1.65;

      const p0 = nudgeClearOfSolidProps(
        subPos.clone().addScaledVector(fwd, r * 0.95).addScaledVector(side, -0.85 * dirSign).setY(subPos.y + subH * 0.68),
        props,
        clearance
      );
      const p1 = nudgeClearOfSolidProps(
        subPos.clone().addScaledVector(fwd, r * 0.78).addScaledVector(side, 0.3 * dirSign).setY(subPos.y + subH * 0.85),
        props,
        clearance
      );
      const p2 = nudgeClearOfSolidProps(
        subPos.clone().addScaledVector(fwd, r * 1.05).addScaledVector(side, 0.95 * dirSign).setY(subPos.y + subH * 0.74),
        props,
        clearance
      );

      const seg = (dur - 0.45) / 2;
      return {
        name: 'Weapon-Tip Slash Follow & Impact',
        summary: `Tracks right_hand / weapon_tip through a fast combat arc with Dutch roll and a frame-exact clash shockwave.`,
        recommendedRig: 'fpv',
        keyframes: [
          makeKf({
            idx: 0,
            label: 'Draw Ready',
            position: p0,
            aimWorld: [subPos.x, subPos.y + subH * 0.6, subPos.z],
            roll: -8 * dirSign,
            focalLengthMm: params.focalLengthMm ?? 28,
            targetActorId: primary?.id ?? null,
            aimBone: 'weapon_tip',
            staySec: 0.2,
            travelSec: seg * 0.7,
            ease: 'whip',
          }),
          makeKf({
            idx: 1,
            label: 'Slash Apex',
            position: p1,
            aimWorld: subEyes,
            roll: (params.bankRollDeg ?? 18) * dirSign,
            focalLengthMm: 24,
            targetActorId: primary?.id ?? null,
            aimBone: 'weapon_tip',
            staySec: 0,
            travelSec: seg * 1.3,
            ease: 'easeOut',
          }),
          makeKf({
            idx: 2,
            label: 'Impact Eyes Lock',
            position: p2,
            aimWorld: subEyes,
            roll: -3 * dirSign,
            focalLengthMm: params.endFocalLengthMm ?? 45,
            targetActorId: primary?.id ?? null,
            aimBone: 'eyes',
            staySec: 0.25,
            travelSec: 0.4,
            ease: 'easeOut',
          }),
        ],
        dynamics: {
          speedRamps: buildSpeedRampPreset('whip_snap_hitstop', dur),
          normalizeDuration: true,
          impulses: [
            {
              timeSec: Math.round(dur * 0.54 * 100) / 100,
              intensity: 1.35,
              durationSec: 0.46,
              frequencyHz: 22,
              direction: 'omni',
              focalPunchMm: 8,
            },
          ],
        },
      };
    }

    case 'vertigo_dolly_counter_zoom':
    default: {
      // Exact optical Vertigo match: subject width ~ focalMm / distanceM = constant!
      const mm0 = params.focalLengthMm ?? 20;
      const mm1 = params.endFocalLengthMm ?? 105;
      const d0 = params.startRadiusM ?? 1.45;
      const d1 = d0 * (mm1 / mm0); // analytically preserves subject screen size!
      const fwd = new THREE.Vector3(Math.sin(subFacingRad), 0, Math.cos(subFacingRad));

      const steps = 5;
      const seg = (dur - 0.5) / (steps - 1);
      const keyframes: CameraKeyframe[] = [];

      for (let i = 0; i < steps; i++) {
        const u = i / (steps - 1);
        // Exponential focal interpolation matched strictly with exponential distance!
        const mm = mm0 * Math.pow(mm1 / mm0, u);
        const dist = d0 * (mm / mm0);
        const pos = nudgeClearOfSolidProps(
          subPos.clone().addScaledVector(fwd, dist).setY(subPos.y + subH * 0.81),
          props,
          clearance
        );
        keyframes.push(
          makeKf({
            idx: i,
            label: i === 0 ? `Vertigo ${Math.round(mm0)}mm` : i === steps - 1 ? `Vertigo ${Math.round(mm1)}mm` : `Warp ${i}`,
            position: pos,
            aimWorld: subEyes,
            focalLengthMm: mm,
            targetActorId: primary?.id ?? null,
            aimBone: 'eyes',
            staySec: i === 0 ? 0.25 : i === steps - 1 ? 0.25 : 0,
            travelSec: seg,
            ease: 'easeInOut',
          })
        );
      }

      return {
        name: 'Precision Optical Vertigo Counter-Zoom',
        summary: `Analytically locked constant-subject-size Hitchcock dolly-zoom (${mm0}mm @ ${d0.toFixed(2)}m → ${mm1}mm @ ${d1.toFixed(2)}m) warping background space.`,
        recommendedRig: 'gimbal',
        keyframes,
        dynamics: {
          speedRamps: [],
          normalizeDuration: true,
          impulses: [],
        },
      };
    }
  }
}
