import * as THREE from 'three';
import type {
  CameraKeyframe,
  EaseCurve,
  StabilizationMode,
  StageActorNode,
} from '../types/stage';
import { getActorFocusPoint } from '../three/clayBuilder';

export type ShotCategoryId =
  | 'dolly'
  | 'lateral'
  | 'orbit'
  | 'nodal'
  | 'crane'
  | 'coverage'
  | 'specialty';

export interface ShotCategoryMeta {
  id: ShotCategoryId;
  label: string;
  shortLabel: string;
}

export interface CinemaShotDefinition {
  id: string;
  name: string;
  category: ShotCategoryId;
  lensBadge: string;
  recommendedRig: StabilizationMode;
  summary: string;
  featured?: boolean;
  buildKeyframes: (ctx: ShotBuildContext) => CameraKeyframe[];
}

export interface ShotBuildContext {
  primary: StageActorNode;
  secondary: StageActorNode | null;
  focus: THREE.Vector3;
  front: THREE.Vector3; // unit vector actor faces (+Z in local actor space)
  right: THREE.Vector3; // unit vector actor's right side
  lockId: string | null;
  actorHeight: number;
}

export const SHOT_CATEGORIES: ShotCategoryMeta[] = [
  { id: 'dolly', label: 'Dolly & Push/Pull', shortLabel: 'Dolly / Push' },
  { id: 'lateral', label: 'Truck & Pedestal', shortLabel: 'Truck / Boom' },
  { id: 'orbit', label: 'Orbit & 3D Arc', shortLabel: 'Orbit / Arc' },
  { id: 'nodal', label: 'Pan, Tilt & Zoom', shortLabel: 'Pan / Tilt / Zoom' },
  { id: 'crane', label: 'Crane & Aerial', shortLabel: 'Crane / Drone' },
  { id: 'coverage', label: 'Dialogue & Angles', shortLabel: 'Dialogue / Angles' },
  { id: 'specialty', label: 'Specialty & FPV', shortLabel: 'Specialty / FPV' },
];

const ARCHETYPE_HEIGHTS: Record<StageActorNode['archetype'], number> = {
  hero: 1.8,
  costar: 1.7,
  guard: 1.96,
  youth: 1.32,
};

function makeMark(
  idx: number,
  label: string,
  posVec: THREE.Vector3,
  aimVec: THREE.Vector3,
  mm: number,
  staySec: number,
  travelSec: number,
  ease: EaseCurve = 'easeInOut',
  targetId: string | null = null,
  roll = 0,
  framingOffsetYaw = 0,
  framingOffsetPitch = 0
): CameraKeyframe {
  const diff = aimVec.clone().sub(posVec);
  const yaw = THREE.MathUtils.radToDeg(Math.atan2(-diff.x, -diff.z));
  const pitch = THREE.MathUtils.radToDeg(
    Math.atan2(diff.y, Math.max(0.001, Math.hypot(diff.x, diff.z)))
  );
  return {
    id: `kf-${Date.now()}-${idx}-${Math.floor(Math.random() * 999)}`,
    label,
    position: [
      Math.round(posVec.x * 10000) / 10000,
      Math.max(0.16, Math.round(posVec.y * 10000) / 10000),
      Math.round(posVec.z * 10000) / 10000,
    ],
    yaw: Math.round((yaw + framingOffsetYaw) * 100) / 100,
    pitch: Math.round(
      THREE.MathUtils.clamp(pitch + framingOffsetPitch, -85, 85) * 100
    ) / 100,
    roll,
    focalLengthMm: mm,
    targetActorId: targetId,
    framingOffsetYaw,
    framingOffsetPitch,
    staySec,
    travelSec,
    ease,
  };
}

export const CINEMA_SHOT_CATALOG: CinemaShotDefinition[] = [
  // ============================================================================
  // 1. DOLLY & PUSH / PULL (6 SHOTS)
  // ============================================================================
  {
    id: 'push_in',
    name: 'Slow Push-In',
    category: 'dolly',
    lensBadge: '35→50mm',
    recommendedRig: 'gimbal',
    summary: 'Classic emotional dolly from Medium-Wide into intimate MCU.',
    featured: true,
    buildKeyframes: ({ focus, front, right, lockId }) => {
      const p1 = focus.clone().addScaledVector(front, 4.3).addScaledVector(right, 0.4);
      p1.y += 0.1;
      const p2 = focus.clone().addScaledVector(front, 1.55).addScaledVector(right, 0.12);
      return [
        makeMark(1, 'Wide Hold', p1, focus, 35, 0.8, 2.8, 'easeInOut', lockId),
        makeMark(2, 'Intimate MCU', p2, focus, 50, 1.0, 0, 'easeInOut', lockId),
      ];
    },
  },
  {
    id: 'wide_to_ecu',
    name: 'Wide → ECU Realization',
    category: 'dolly',
    lensBadge: '28→65mm',
    recommendedRig: 'fluid',
    summary: 'Deep spatial push from full-body environment wide right into the eyes.',
    buildKeyframes: ({ focus, front, right, lockId }) => {
      const p1 = focus.clone().addScaledVector(front, 6.2).addScaledVector(right, -0.5);
      p1.y += 0.25;
      const p2 = focus.clone().addScaledVector(front, 1.05).addScaledVector(right, -0.05);
      return [
        makeMark(1, 'Establishing WS', p1, focus, 28, 0.9, 3.6, 'easeIn', lockId),
        makeMark(2, 'Eyes ECU', p2, focus, 65, 1.1, 0, 'easeOut', lockId),
      ];
    },
  },
  {
    id: 'pull_out_reveal',
    name: 'Slow Pull-Out Reveal',
    category: 'dolly',
    lensBadge: '50→28mm',
    recommendedRig: 'gimbal',
    summary: 'Starts tight on face, pulls backward to reveal isolation and full set scale.',
    buildKeyframes: ({ focus, front, right, lockId }) => {
      const p1 = focus.clone().addScaledVector(front, 1.45).addScaledVector(right, 0.1);
      const p2 = focus.clone().addScaledVector(front, 6.4).addScaledVector(right, 0.65);
      p2.y += 0.45;
      return [
        makeMark(1, 'Tight Face', p1, focus, 50, 0.9, 3.2, 'easeInOut', lockId),
        makeMark(2, 'Lonely Wide', p2, focus, 28, 1.2, 0, 'easeInOut', lockId),
      ];
    },
  },
  {
    id: 'punch_dolly',
    name: 'Kinetic Rush Push',
    category: 'dolly',
    lensBadge: '35mm',
    recommendedRig: 'gimbal',
    summary: 'Urgent high-energy forward rush stopping inches from a tight Close-Up.',
    buildKeyframes: ({ focus, front, lockId }) => {
      const p1 = focus.clone().addScaledVector(front, 4.6);
      const p2 = focus.clone().addScaledVector(front, 1.15);
      return [
        makeMark(1, 'Ready Wide', p1, focus, 35, 0.6, 0.95, 'whip', lockId),
        makeMark(2, 'Impact CU', p2, focus, 35, 1.2, 0, 'easeOut', lockId),
      ];
    },
  },
  {
    id: 'lead_backward',
    name: 'Lead Tracking (Walk & Talk)',
    category: 'dolly',
    lensBadge: '35mm',
    recommendedRig: 'gimbal',
    summary: 'Steadicam retreats ahead of the character along their forward path.',
    buildKeyframes: ({ focus, front, right, lockId }) => {
      const p1 = focus.clone().addScaledVector(front, 1.9).addScaledVector(right, 0.18);
      const p2 = focus.clone().addScaledVector(front, 4.8).addScaledVector(right, 0.22);
      return [
        makeMark(1, 'Lead Start', p1, focus, 35, 0.4, 3.4, 'linear', lockId),
        makeMark(2, 'Lead End', p2, focus, 35, 0.6, 0, 'easeOut', lockId),
      ];
    },
  },
  {
    id: 'follow_behind',
    name: 'Follow Behind (Over Back)',
    category: 'dolly',
    lensBadge: '24mm',
    recommendedRig: 'handheld',
    summary: 'Dardenne-style close follow behind the shoulders advancing into the set.',
    buildKeyframes: ({ focus, front, right }) => {
      const aimAhead = focus.clone().addScaledVector(front, 5.0);
      const p1 = focus.clone().addScaledVector(front, -2.6).addScaledVector(right, 0.28);
      const p2 = focus.clone().addScaledVector(front, -1.05).addScaledVector(right, 0.24);
      return [
        makeMark(1, 'Trail Wide', p1, aimAhead, 24, 0.4, 3.2, 'linear', null),
        makeMark(2, 'Close Shoulder', p2, aimAhead, 24, 0.8, 0, 'easeOut', null),
      ];
    },
  },

  // ============================================================================
  // 2. TRUCK, LATERAL & PEDESTAL (5 SHOTS)
  // ============================================================================
  {
    id: 'lateral_truck',
    name: 'Parallel Lateral Truck',
    category: 'lateral',
    lensBadge: '35mm',
    recommendedRig: 'fluid',
    summary: 'Pure sideways dolly track with fixed lens axis for strong depth parallax.',
    buildKeyframes: ({ focus, front, right }) => {
      const p1 = focus.clone().addScaledVector(front, 3.1).addScaledVector(right, -2.2);
      const p2 = focus.clone().addScaledVector(front, 3.1).addScaledVector(right, 2.2);
      const aim1 = focus.clone().addScaledVector(right, -2.2);
      const aim2 = focus.clone().addScaledVector(right, 2.2);
      return [
        makeMark(1, 'Track Left', p1, aim1, 35, 0.6, 3.2, 'linear', null),
        makeMark(2, 'Track Right', p2, aim2, 35, 0.8, 0, 'easeOut', null),
      ];
    },
  },
  {
    id: 'foreground_wipe',
    name: 'Foreground Wipe Reveal',
    category: 'lateral',
    lensBadge: '50mm',
    recommendedRig: 'fluid',
    summary: 'Slides out from an off-axis foreground occlusion to reveal the hero locked on thirds.',
    buildKeyframes: ({ focus, front, right, lockId }) => {
      const p1 = focus.clone().addScaledVector(front, 3.5).addScaledVector(right, -2.9);
      const p2 = focus.clone().addScaledVector(front, 2.7).addScaledVector(right, 0.6);
      return [
        makeMark(1, 'Off-Axis Edge', p1, focus, 50, 0.6, 2.6, 'easeInOut', lockId, 0, -6, 0),
        makeMark(2, 'Clean Reveal', p2, focus, 50, 1.1, 0, 'easeInOut', lockId, 0, 5, 0),
      ];
    },
  },
  {
    id: 'pedestal_rise',
    name: 'Pedestal Column Rise',
    category: 'lateral',
    lensBadge: '50mm',
    recommendedRig: 'fluid',
    summary: 'Vertical elevator rise from ground/boots up to eye-level with level horizon (no tilt).',
    buildKeyframes: ({ primary, front, right, actorHeight }) => {
      const baseY = primary.position[1];
      const p1 = new THREE.Vector3(primary.position[0], baseY + 0.32, primary.position[2])
        .addScaledVector(front, 2.15)
        .addScaledVector(right, 0.15);
      const p2 = p1.clone();
      p2.y = baseY + actorHeight * 0.84;
      const aim1 = new THREE.Vector3(primary.position[0], baseY + 0.32, primary.position[2]);
      const aim2 = new THREE.Vector3(
        primary.position[0],
        baseY + actorHeight * 0.84,
        primary.position[2]
      );
      return [
        makeMark(1, 'Boots Level', p1, aim1, 50, 0.7, 2.9, 'easeInOut', null),
        makeMark(2, 'Eyes Level', p2, aim2, 50, 1.0, 0, 'easeInOut', null),
      ];
    },
  },
  {
    id: 'pedestal_drop',
    name: 'Pedestal Column Drop',
    category: 'lateral',
    lensBadge: '50mm',
    recommendedRig: 'fluid',
    summary: 'Level-horizon vertical descent from face down to held weapon, hands, or stance.',
    buildKeyframes: ({ primary, front, right, actorHeight }) => {
      const baseY = primary.position[1];
      const p1 = new THREE.Vector3(
        primary.position[0],
        baseY + actorHeight * 0.84,
        primary.position[2]
      )
        .addScaledVector(front, 2.0)
        .addScaledVector(right, -0.15);
      const p2 = p1.clone();
      p2.y = baseY + actorHeight * 0.42;
      const aim1 = new THREE.Vector3(
        primary.position[0],
        baseY + actorHeight * 0.84,
        primary.position[2]
      );
      const aim2 = new THREE.Vector3(
        primary.position[0],
        baseY + actorHeight * 0.42,
        primary.position[2]
      );
      return [
        makeMark(1, 'Face Framing', p1, aim1, 50, 0.8, 2.5, 'easeInOut', null),
        makeMark(2, 'Hands / Prop', p2, aim2, 50, 1.0, 0, 'easeInOut', null),
      ];
    },
  },
  {
    id: 'diagonal_glide',
    name: '45° Parallax Push-Truck',
    category: 'lateral',
    lensBadge: '35mm',
    recommendedRig: 'gimbal',
    summary: 'Simultaneous lateral truck and push-in creating rich 3D architectural separation.',
    buildKeyframes: ({ focus, front, right, lockId }) => {
      const p1 = focus.clone().addScaledVector(front, 4.5).addScaledVector(right, -2.4);
      p1.y += 0.2;
      const p2 = focus.clone().addScaledVector(front, 1.75).addScaledVector(right, 0.55);
      return [
        makeMark(1, 'Wide Diagonal', p1, focus, 35, 0.7, 2.9, 'easeInOut', lockId),
        makeMark(2, '3/4 Tight', p2, focus, 35, 1.0, 0, 'easeInOut', lockId),
      ];
    },
  },

  // ============================================================================
  // 3. ORBIT & 3D ARC (5 SHOTS)
  // ============================================================================
  {
    id: 'quarter_arc',
    name: '90° Quarter Arc',
    category: 'orbit',
    lensBadge: '50mm',
    recommendedRig: 'gimbal',
    summary: 'Restrained 90° curved dolly wrapping from side profile into strong front MCU.',
    buildKeyframes: ({ focus, front, right, lockId }) => {
      const r = 2.25;
      const p1 = focus.clone().addScaledVector(right, -r);
      const pMid = focus
        .clone()
        .addScaledVector(right, -r * 0.707)
        .addScaledVector(front, r * 0.707);
      const p2 = focus.clone().addScaledVector(front, r);
      return [
        makeMark(1, 'Side Profile', p1, focus, 50, 0.7, 1.35, 'easeInOut', lockId),
        makeMark(2, '45° Arc', pMid, focus, 50, 0.0, 1.35, 'easeInOut', lockId),
        makeMark(3, 'Front Hero', p2, focus, 50, 0.9, 0, 'easeInOut', lockId),
      ];
    },
  },
  {
    id: 'orbit_180',
    name: '180° Hero Orbit',
    category: 'orbit',
    lensBadge: '35mm',
    recommendedRig: 'gimbal',
    summary: 'Full half-circle wrap around the subject while background sweeps past.',
    featured: true,
    buildKeyframes: ({ focus, front, right, lockId }) => {
      const r = 2.65;
      const p1 = focus.clone().addScaledVector(right, -r).addScaledVector(front, 0.35);
      const p2 = focus.clone().addScaledVector(front, r);
      p2.y += 0.14;
      const p3 = focus.clone().addScaledVector(right, r).addScaledVector(front, 0.35);
      return [
        makeMark(1, 'Left Profile', p1, focus, 35, 0.6, 1.9, 'easeInOut', lockId),
        makeMark(2, 'Front Apex', p2, focus, 35, 0.0, 1.9, 'easeInOut', lockId),
        makeMark(3, 'Right Profile', p3, focus, 35, 0.8, 0, 'easeInOut', lockId),
      ];
    },
  },
  {
    id: 'orbit_360',
    name: '360° Michael Bay / Matrix Orbit',
    category: 'orbit',
    lensBadge: '28mm',
    recommendedRig: 'gimbal',
    summary: 'Complete 360° circular revolution around the hero (ideal for climax or bullet-time).',
    buildKeyframes: ({ focus, front, right, lockId }) => {
      const r = 2.75;
      const p0 = focus.clone().addScaledVector(front, r);
      const p1 = focus.clone().addScaledVector(right, r);
      const p2 = focus.clone().addScaledVector(front, -r);
      p2.y += 0.22;
      const p3 = focus.clone().addScaledVector(right, -r);
      const p4 = focus.clone().addScaledVector(front, r).addScaledVector(right, 0.08);
      return [
        makeMark(1, '0° Front', p0, focus, 28, 0.5, 1.35, 'easeInOut', lockId),
        makeMark(2, '90° Right', p1, focus, 28, 0.0, 1.35, 'easeInOut', lockId),
        makeMark(3, '180° Back', p2, focus, 28, 0.0, 1.35, 'easeInOut', lockId),
        makeMark(4, '270° Left', p3, focus, 28, 0.0, 1.35, 'easeInOut', lockId),
        makeMark(5, '360° Return', p4, focus, 28, 0.7, 0, 'easeInOut', lockId),
      ];
    },
  },
  {
    id: 'low_hero_arc',
    name: 'Low-Angle Power Arc',
    category: 'orbit',
    lensBadge: '24mm',
    recommendedRig: 'gimbal',
    summary: 'Knee-height wide lens arcing 110° upward against pillars and sky.',
    buildKeyframes: ({ primary, focus, front, right, lockId }) => {
      const lowY = primary.position[1] + 0.58;
      const r = 2.05;
      const p1 = new THREE.Vector3(primary.position[0], lowY, primary.position[2])
        .addScaledVector(right, -r * 0.85)
        .addScaledVector(front, r * 0.5);
      const p2 = new THREE.Vector3(primary.position[0], lowY, primary.position[2]).addScaledVector(
        front,
        r
      );
      const p3 = new THREE.Vector3(primary.position[0], lowY + 0.15, primary.position[2])
        .addScaledVector(right, r * 0.85)
        .addScaledVector(front, r * 0.5);
      return [
        makeMark(1, 'Low Left', p1, focus, 24, 0.6, 1.6, 'easeInOut', lockId),
        makeMark(2, 'Low Center', p2, focus, 24, 0.0, 1.6, 'easeInOut', lockId),
        makeMark(3, 'Low Right', p3, focus, 24, 0.9, 0, 'easeInOut', lockId),
      ];
    },
  },
  {
    id: 'two_shot_orbit',
    name: 'Two-Person Standoff Orbit',
    category: 'orbit',
    lensBadge: '35mm',
    recommendedRig: 'gimbal',
    summary: 'Orbits the shared center between two characters, shifting visual power between them.',
    buildKeyframes: ({ focus, secondary, front, right }) => {
      const secFocus = secondary
        ? getActorFocusPoint(secondary)
        : focus.clone().addScaledVector(front, 2.2);
      const mid = focus.clone().add(secFocus).multiplyScalar(0.5);
      const axis = secFocus.clone().sub(focus);
      axis.y = 0;
      if (axis.lengthSq() < 0.01) axis.copy(front);
      axis.normalize();
      const perp = new THREE.Vector3(-axis.z, 0, axis.x);
      const r = Math.max(3.2, focus.distanceTo(secFocus) * 1.15);

      const p1 = mid.clone().addScaledVector(perp, r).addScaledVector(axis, -0.8);
      const p2 = mid.clone().addScaledVector(perp, r * 0.92).addScaledVector(axis, 0.8);
      const p3 = mid.clone().addScaledVector(axis, r * 0.85).addScaledVector(perp, 0.35);
      void right;
      return [
        makeMark(1, '2-Shot Side A', p1, mid, 35, 0.6, 1.8, 'easeInOut', null),
        makeMark(2, 'Mid Standoff', p2, mid, 35, 0.0, 1.8, 'easeInOut', null),
        makeMark(3, 'OTS Reversal', p3, focus, 35, 0.9, 0, 'easeInOut', null),
      ];
    },
  },

  // ============================================================================
  // 4. PAN, TILT & OPTICAL ZOOM — NODAL / TRIPOD (6 SHOTS)
  // ============================================================================
  {
    id: 'static_hold',
    name: 'Locked Tripod Composition',
    category: 'nodal',
    lensBadge: '50mm',
    recommendedRig: 'tripod',
    summary: 'Ozu/Kubrick zero-movement frame where staging and light do all the work.',
    buildKeyframes: ({ focus, front, right, lockId }) => {
      const p = focus.clone().addScaledVector(front, 2.8).addScaledVector(right, 0.3);
      return [makeMark(1, 'Locked Frame', p, focus, 50, 3.5, 0, 'linear', lockId)];
    },
  },
  {
    id: 'nodal_pan',
    name: 'Slow Nodal Survey Pan',
    category: 'nodal',
    lensBadge: '35mm',
    recommendedRig: 'fluid',
    summary: 'Fixed tripod position rotating horizontally across the room to land on the hero.',
    buildKeyframes: ({ focus, secondary, front, right, lockId }) => {
      const tripodPos = focus
        .clone()
        .addScaledVector(front, 3.4)
        .addScaledVector(right, 0.8);
      const startAim = secondary
        ? getActorFocusPoint(secondary)
        : focus.clone().addScaledVector(right, -3.2);
      return [
        makeMark(1, 'Pan Origin', tripodPos, startAim, 35, 0.8, 2.8, 'easeInOut', null),
        makeMark(2, 'Land on Subject', tripodPos, focus, 35, 1.1, 0, 'easeInOut', lockId),
      ];
    },
  },
  {
    id: 'whip_pan',
    name: 'Whip-Pan Snap (A → B)',
    category: 'nodal',
    lensBadge: '50mm',
    recommendedRig: 'fluid',
    summary: 'Holds on Subject A, then snaps violently across the room onto Subject B.',
    featured: true,
    buildKeyframes: ({ focus, secondary, front, right, lockId }) => {
      const camSpot = focus
        .clone()
        .addScaledVector(front, 2.4)
        .addScaledVector(right, 0.9);
      const secondFocus = secondary
        ? getActorFocusPoint(secondary)
        : focus.clone().addScaledVector(right, -3.2);
      return [
        makeMark(1, 'Hold Subject A', camSpot, focus, 50, 1.0, 0.42, 'whip', lockId),
        makeMark(
          2,
          secondary ? `Whip → ${secondary.name}` : 'Whip Reveal',
          camSpot,
          secondFocus,
          50,
          1.1,
          0,
          'easeOut',
          secondary?.id ?? null
        ),
      ];
    },
  },
  {
    id: 'tilt_up_reveal',
    name: 'Nodal Tilt-Up Hero Reveal',
    category: 'nodal',
    lensBadge: '35mm',
    recommendedRig: 'fluid',
    summary: 'Fixed low tripod tilting smoothly upward from grounded feet to the face & crown.',
    buildKeyframes: ({ primary, focus, front, right }) => {
      const baseY = primary.position[1];
      const tripod = new THREE.Vector3(primary.position[0], baseY + 0.95, primary.position[2])
        .addScaledVector(front, 2.2)
        .addScaledVector(right, 0.2);
      const feetAim = new THREE.Vector3(primary.position[0], baseY + 0.15, primary.position[2]);
      const headAim = focus.clone();
      headAim.y += 0.08;
      return [
        makeMark(1, 'Tilt Low Feet', tripod, feetAim, 35, 0.8, 2.7, 'easeInOut', null),
        makeMark(2, 'Tilt Up Face', tripod, headAim, 35, 1.1, 0, 'easeInOut', null),
      ];
    },
  },
  {
    id: 'slow_creep_zoom',
    name: '70s Thriller Optical Zoom',
    category: 'nodal',
    lensBadge: '28→90mm',
    recommendedRig: 'tripod',
    summary: 'Zero physical camera translation — pure optical zoom flattening space around the face.',
    buildKeyframes: ({ focus, front, right, lockId }) => {
      const tripod = focus
        .clone()
        .addScaledVector(front, 4.4)
        .addScaledVector(right, 0.25);
      return [
        makeMark(1, '28mm Wide Tripod', tripod, focus, 28, 0.7, 3.4, 'easeInOut', lockId),
        makeMark(2, '90mm Tele Flatten', tripod, focus, 90, 1.0, 0, 'easeInOut', lockId),
      ];
    },
  },
  {
    id: 'crash_zoom',
    name: 'Tarantino Crash Zoom',
    category: 'nodal',
    lensBadge: '24→120mm',
    recommendedRig: 'tripod',
    summary: 'Holds wide, then slams optically from 24mm to 120mm Extreme Close-Up in 0.38s.',
    buildKeyframes: ({ focus, front, right, lockId }) => {
      const tripod = focus
        .clone()
        .addScaledVector(front, 4.6)
        .addScaledVector(right, 0.15);
      return [
        makeMark(1, '24mm Wide Setup', tripod, focus, 24, 0.9, 0.38, 'whip', lockId),
        makeMark(2, '120mm Slam CU', tripod, focus, 120, 1.2, 0, 'easeOut', lockId),
      ];
    },
  },

  // ============================================================================
  // 5. CRANE, JIB & AERIAL (5 SHOTS)
  // ============================================================================
  {
    id: 'crane_reveal',
    name: 'Crane Up & Pull-Back Finale',
    category: 'crane',
    lensBadge: '24mm',
    recommendedRig: 'crane',
    summary: 'Starts low & intimate, sweeps high into a grand architectural wide.',
    featured: true,
    buildKeyframes: ({ primary, focus, front, right, lockId }) => {
      const pLow = new THREE.Vector3(
        primary.position[0],
        primary.position[1] + 0.55,
        primary.position[2]
      )
        .addScaledVector(front, 1.65)
        .addScaledVector(right, -0.35);
      const pHigh = focus
        .clone()
        .addScaledVector(front, 6.0)
        .addScaledVector(right, 1.9);
      pHigh.y += 2.65;
      return [
        makeMark(1, 'Low Intimate', pLow, focus, 24, 0.8, 3.5, 'easeInOut', lockId),
        makeMark(2, 'High Crane Wide', pHigh, focus, 24, 1.1, 0, 'easeInOut', lockId),
      ];
    },
  },
  {
    id: 'crane_landing',
    name: 'Crane Down Hero Introduction',
    category: 'crane',
    lensBadge: '28→40mm',
    recommendedRig: 'crane',
    summary: 'Descends from an elevated establishing master right into an eye-level single.',
    buildKeyframes: ({ focus, front, right, lockId }) => {
      const pHigh = focus
        .clone()
        .addScaledVector(front, 5.8)
        .addScaledVector(right, -1.8);
      pHigh.y += 2.8;
      const pLow = focus.clone().addScaledVector(front, 1.75).addScaledVector(right, -0.15);
      return [
        makeMark(1, 'High Master', pHigh, focus, 28, 0.8, 3.4, 'easeInOut', lockId),
        makeMark(2, 'Eye-Level Single', pLow, focus, 40, 1.1, 0, 'easeInOut', lockId),
      ];
    },
  },
  {
    id: 'top_down_gods_eye',
    name: "God's-Eye Overhead Rise",
    category: 'crane',
    lensBadge: '24mm',
    recommendedRig: 'crane',
    summary: 'Near-vertical bird’s-eye composition ascending to turn floor geometry into pattern.',
    buildKeyframes: ({ focus, front }) => {
      const p1 = focus.clone().addScaledVector(front, 0.45);
      p1.y += 2.1;
      const p2 = focus.clone().addScaledVector(front, 0.9);
      p2.y += 6.2;
      return [
        makeMark(1, 'Overhead Tight', p1, focus, 24, 0.7, 3.2, 'easeInOut', null),
        makeMark(2, 'High Tableau', p2, focus, 24, 1.0, 0, 'easeInOut', null),
      ];
    },
  },
  {
    id: 'drone_approach',
    name: 'Aerial Descending Approach',
    category: 'crane',
    lensBadge: '20→28mm',
    recommendedRig: 'gimbal',
    summary: 'Sweeping high-altitude drone glide descending across the stage to meet the hero.',
    buildKeyframes: ({ focus, front, right, lockId }) => {
      const p1 = focus.clone().addScaledVector(front, 9.2).addScaledVector(right, 3.2);
      p1.y += 5.2;
      const p2 = focus.clone().addScaledVector(front, 2.3).addScaledVector(right, 0.4);
      p2.y += 0.25;
      return [
        makeMark(1, 'High Drone Entry', p1, focus, 20, 0.5, 3.6, 'easeOut', lockId),
        makeMark(2, 'Hero Arrival', p2, focus, 28, 1.0, 0, 'easeInOut', lockId),
      ];
    },
  },
  {
    id: 'aerial_wide_orbit',
    name: 'Elevated Aerial Stage Orbit',
    category: 'crane',
    lensBadge: '24mm',
    recommendedRig: 'crane',
    summary: 'High 4.4m sweeping arc surveying the entire architectural set and blocking.',
    buildKeyframes: ({ focus, front, right, lockId }) => {
      const r = 6.4;
      const p1 = focus.clone().addScaledVector(right, -r * 0.85).addScaledVector(front, r * 0.5);
      p1.y += 3.0;
      const p2 = focus.clone().addScaledVector(front, r);
      p2.y += 3.2;
      const p3 = focus.clone().addScaledVector(right, r * 0.85).addScaledVector(front, r * 0.5);
      p3.y += 3.0;
      return [
        makeMark(1, 'High Arc L', p1, focus, 24, 0.5, 2.0, 'easeInOut', lockId),
        makeMark(2, 'High Apex', p2, focus, 24, 0.0, 2.0, 'easeInOut', lockId),
        makeMark(3, 'High Arc R', p3, focus, 24, 0.7, 0, 'easeInOut', lockId),
      ];
    },
  },

  // ============================================================================
  // 6. COVERAGE, DIALOGUE & ANGLES (5 SHOTS)
  // ============================================================================
  {
    id: 'ots_push_single',
    name: 'OTS → Clean Single Push',
    category: 'coverage',
    lensBadge: '35→50mm',
    recommendedRig: 'fluid',
    summary: 'Starts Over-The-Shoulder of Actor A, pushes past them into a clean single on Actor B.',
    buildKeyframes: ({ focus, secondary, front, right }) => {
      const targetFocus = secondary
        ? getActorFocusPoint(secondary)
        : focus.clone().addScaledVector(front, 3.0);
      const targetId = secondary?.id ?? null;
      const toTarget = targetFocus.clone().sub(focus).normalize();
      const sideRight = new THREE.Vector3(-toTarget.z, 0, toTarget.x);
      void right;

      const p1 = focus
        .clone()
        .addScaledVector(toTarget, -0.85)
        .addScaledVector(sideRight, 0.44);
      p1.y += 0.06;
      const distToTarget = focus.distanceTo(targetFocus);
      const p2 = focus
        .clone()
        .addScaledVector(toTarget, Math.max(0.9, distToTarget - 1.55))
        .addScaledVector(sideRight, 0.18);
      return [
        makeMark(1, 'OTS Dirty Frame', p1, targetFocus, 35, 1.0, 2.4, 'easeInOut', targetId),
        makeMark(2, 'Clean Single MCU', p2, targetFocus, 50, 1.1, 0, 'easeInOut', targetId),
      ];
    },
  },
  {
    id: 'two_shot_to_cu',
    name: 'Two-Shot → Reaction Push',
    category: 'coverage',
    lensBadge: '35→65mm',
    recommendedRig: 'fluid',
    summary: 'Opens on balanced profile Two-Shot, glides into a tight reaction Close-Up.',
    buildKeyframes: ({ focus, secondary, front, right, lockId }) => {
      const secFocus = secondary
        ? getActorFocusPoint(secondary)
        : focus.clone().addScaledVector(right, 1.6);
      const mid = focus.clone().add(secFocus).multiplyScalar(0.5);
      const axis = secFocus.clone().sub(focus);
      axis.y = 0;
      if (axis.lengthSq() < 0.01) axis.copy(right);
      axis.normalize();
      const perp = new THREE.Vector3(-axis.z, 0, axis.x);
      // Pick the perpendicular side facing front-ish
      if (perp.dot(front) < 0) perp.negate();

      const p1 = mid.clone().addScaledVector(perp, Math.max(3.2, focus.distanceTo(secFocus) * 1.3));
      const p2 = focus.clone().addScaledVector(perp, 1.35).addScaledVector(front, 0.65);
      return [
        makeMark(1, 'Balanced 2-Shot', p1, mid, 35, 1.0, 2.5, 'easeInOut', null),
        makeMark(2, 'Reaction CU', p2, focus, 65, 1.1, 0, 'easeInOut', lockId),
      ];
    },
  },
  {
    id: 'low_power_push',
    name: 'Heroic Low-Angle Push',
    category: 'coverage',
    lensBadge: '20→24mm',
    recommendedRig: 'gimbal',
    summary: 'Shin-level wide optical angle pushing forward to make the character monumentally tall.',
    buildKeyframes: ({ primary, focus, front, right, lockId }) => {
      const baseY = primary.position[1];
      const p1 = new THREE.Vector3(primary.position[0], baseY + 0.42, primary.position[2])
        .addScaledVector(front, 2.8)
        .addScaledVector(right, 0.25);
      const p2 = new THREE.Vector3(primary.position[0], baseY + 0.52, primary.position[2])
        .addScaledVector(front, 1.35)
        .addScaledVector(right, 0.12);
      return [
        makeMark(1, 'Low Wide', p1, focus, 20, 0.7, 2.6, 'easeInOut', lockId),
        makeMark(2, 'Towering Hero', p2, focus, 24, 1.1, 0, 'easeInOut', lockId),
      ];
    },
  },
  {
    id: 'dutch_creep',
    name: 'Dutch-Tilt Psychological Creep',
    category: 'coverage',
    lensBadge: '40→55mm',
    recommendedRig: 'handheld',
    summary: 'Canted 16° horizon with restrained handheld breathing creeping into uneasy closeness.',
    buildKeyframes: ({ focus, front, right, lockId }) => {
      const p1 = focus.clone().addScaledVector(front, 3.0).addScaledVector(right, -0.35);
      const p2 = focus.clone().addScaledVector(front, 1.45).addScaledVector(right, -0.1);
      return [
        makeMark(1, 'Dutch 12° Medium', p1, focus, 40, 0.8, 3.0, 'easeInOut', lockId, 12),
        makeMark(2, 'Dutch 18° Tight', p2, focus, 55, 1.1, 0, 'easeInOut', lockId, 18),
      ];
    },
  },
  {
    id: 'ground_worms_eye',
    name: "Ground-Skimming Worm's-Eye",
    category: 'coverage',
    lensBadge: '24mm',
    recommendedRig: 'fluid',
    summary: '18cm off the floor gliding laterally across ground texture while looking steeply up.',
    buildKeyframes: ({ primary, focus, front, right, lockId }) => {
      const floorY = primary.position[1] + 0.18;
      const p1 = new THREE.Vector3(primary.position[0], floorY, primary.position[2])
        .addScaledVector(front, 2.1)
        .addScaledVector(right, -0.9);
      const p2 = new THREE.Vector3(primary.position[0], floorY, primary.position[2])
        .addScaledVector(front, 1.75)
        .addScaledVector(right, 0.8);
      return [
        makeMark(1, 'Floor Left', p1, focus, 24, 0.6, 3.0, 'easeInOut', lockId),
        makeMark(2, 'Floor Right', p2, focus, 24, 0.9, 0, 'easeInOut', lockId),
      ];
    },
  },

  // ============================================================================
  // 7. SPECIALTY, FPV & PERSPECTIVE WARP (4 SHOTS)
  // ============================================================================
  {
    id: 'dolly_zoom',
    name: 'Vertigo Dolly-Zoom (Pull + Tele)',
    category: 'specialty',
    lensBadge: '24→88mm',
    recommendedRig: 'fluid',
    summary: 'Pulls physically back while zooming in so subject stays constant as walls crush inward.',
    featured: true,
    buildKeyframes: ({ focus, front, lockId }) => {
      const pNear = focus.clone().addScaledVector(front, 1.38);
      const pFar = focus.clone().addScaledVector(front, 5.05);
      return [
        makeMark(1, '24mm Close', pNear, focus, 24, 0.7, 3.0, 'easeInOut', lockId),
        makeMark(2, '88mm Compressed', pFar, focus, 88, 1.0, 0, 'easeInOut', lockId),
      ];
    },
  },
  {
    id: 'reverse_vertigo',
    name: 'Reverse Vertigo (Push + Wide)',
    category: 'specialty',
    lensBadge: '88→20mm',
    recommendedRig: 'fluid',
    summary: 'Pushes physically forward while zooming wide so background stretches away into abyss.',
    buildKeyframes: ({ focus, front, lockId }) => {
      const pFar = focus.clone().addScaledVector(front, 5.1);
      const pNear = focus.clone().addScaledVector(front, 1.18);
      return [
        makeMark(1, '88mm Distant', pFar, focus, 88, 0.7, 3.0, 'easeInOut', lockId),
        makeMark(2, '20mm Expanded', pNear, focus, 20, 1.0, 0, 'easeInOut', lockId),
      ];
    },
  },
  {
    id: 'fpv_dive_skim',
    name: 'FPV Dive & Ground Skim',
    category: 'specialty',
    lensBadge: '18mm',
    recommendedRig: 'fpv',
    summary: 'High entry dive dropping to knee-height fast lateral skim with automatic FPV banking.',
    buildKeyframes: ({ primary, focus, front, right, lockId }) => {
      const p1 = focus.clone().addScaledVector(front, 7.2).addScaledVector(right, -2.6);
      p1.y += 3.8;
      const pMid = new THREE.Vector3(
        primary.position[0],
        primary.position[1] + 0.85,
        primary.position[2]
      )
        .addScaledVector(front, 2.2)
        .addScaledVector(right, 0.9);
      const p3 = focus.clone().addScaledVector(front, 0.9).addScaledVector(right, 1.4);
      return [
        makeMark(1, 'FPV High Entry', p1, focus, 18, 0.3, 1.35, 'easeIn', lockId),
        makeMark(2, 'Low Banking Skim', pMid, focus, 18, 0.0, 1.15, 'easeOut', lockId),
        makeMark(3, 'Tight Pull-Up', p3, focus, 20, 0.7, 0, 'easeOut', lockId),
      ];
    },
  },
  {
    id: 'barrel_roll_180',
    name: '180° Optical Barrel Roll',
    category: 'specialty',
    lensBadge: '28mm',
    recommendedRig: 'gimbal',
    summary: 'Continuous Z-axis optical inversion rotating the entire world upside-down while pushing in.',
    buildKeyframes: ({ focus, front, lockId }) => {
      const p1 = focus.clone().addScaledVector(front, 4.2);
      const p2 = focus.clone().addScaledVector(front, 2.7);
      const p3 = focus.clone().addScaledVector(front, 1.65);
      return [
        makeMark(1, '0° Level', p1, focus, 28, 0.6, 1.6, 'easeInOut', lockId, 0),
        makeMark(2, '90° Vertical Roll', p2, focus, 28, 0.0, 1.6, 'easeInOut', lockId, 90),
        makeMark(3, '180° Inverted', p3, focus, 28, 0.9, 0, 'easeInOut', lockId, 179),
      ];
    },
  },
];

export function buildShotFromCatalog(
  shotId: string,
  actors: StageActorNode[],
  preferredActorId: string | null
): { keyframes: CameraKeyframe[]; recommendedRig: StabilizationMode; shot: CinemaShotDefinition } {
  const shot =
    CINEMA_SHOT_CATALOG.find((s) => s.id === shotId) ?? CINEMA_SHOT_CATALOG[0];

  const primary: StageActorNode =
    actors.find((a) => a.id === preferredActorId) ??
    actors[0] ?? {
      id: 'virtual',
      name: 'Center Mark',
      archetype: 'hero',
      pose: 'standing',
      prop: 'none',
      position: [0, 0, 0],
      rotationY: 0,
      tint: '#c96f53',
    };

  const secondary = actors.find((a) => a.id !== primary.id) ?? null;
  const focus = getActorFocusPoint(primary);
  const rotRad = THREE.MathUtils.degToRad(primary.rotationY);
  const front = new THREE.Vector3(Math.sin(rotRad), 0, Math.cos(rotRad));
  const right = new THREE.Vector3(-Math.cos(rotRad), 0, Math.sin(rotRad));
  const lockId = primary.id === 'virtual' ? null : primary.id;
  const actorHeight = ARCHETYPE_HEIGHTS[primary.archetype] ?? 1.8;

  const keyframes = shot.buildKeyframes({
    primary,
    secondary,
    focus,
    front,
    right,
    lockId,
    actorHeight,
  });

  return {
    keyframes,
    recommendedRig: shot.recommendedRig,
    shot,
  };
}
