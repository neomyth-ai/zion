import * as THREE from 'three';
import type {
  CameraState,
  CameraTelemetry,
  StabilizationMode,
  StageActorNode,
} from '../types/stage';
import { getActorFocusPoint } from './clayBuilder';

export interface RigSettings {
  mode: StabilizationMode;
  moveSpeed: number; // base m/s
  lookSensitivity: number;
  damping: number; // override multiplier 0.4..2.0
  handheldIntensity: number; // 0..2
}

const RIG_PROFILES: Record<
  StabilizationMode,
  {
    posSmooth: number;
    rotSmooth: number;
    rollReturn: number;
    bankFactor: number;
    shakeAmp: number;
    speedScale: number;
    label: string;
  }
> = {
  tripod: {
    posSmooth: 18,
    rotSmooth: 14,
    rollReturn: 16,
    bankFactor: 0,
    shakeAmp: 0,
    speedScale: 0.35,
    label: 'Locked Tripod (Nodal Pan/Tilt)',
  },
  fluid: {
    posSmooth: 10,
    rotSmooth: 6.5,
    rollReturn: 12,
    bankFactor: 0,
    shakeAmp: 0,
    speedScale: 0.85,
    label: 'Fluid Head Dolly',
  },
  gimbal: {
    posSmooth: 5.5,
    rotSmooth: 7.5,
    rollReturn: 8,
    bankFactor: 0.04,
    shakeAmp: 0.08,
    speedScale: 1.0,
    label: '3-Axis Gimbal / Steadicam',
  },
  handheld: {
    posSmooth: 11,
    rotSmooth: 11,
    rollReturn: 3,
    bankFactor: 0.08,
    shakeAmp: 1.0,
    speedScale: 0.95,
    label: 'Organic Handheld Operator',
  },
  crane: {
    posSmooth: 2.4,
    rotSmooth: 3.2,
    rollReturn: 10,
    bankFactor: 0,
    shakeAmp: 0.03,
    speedScale: 1.1,
    label: 'Heavy Technocrane / Jib',
  },
  fpv: {
    posSmooth: 9.5,
    rotSmooth: 16,
    rollReturn: 5.5,
    bankFactor: 1.0,
    shakeAmp: 0.14,
    speedScale: 1.85,
    label: 'Cinema FPV Drone',
  },
};

export function focalLengthToVerticalFov(
  focalLengthMm: number,
  viewportAspect: number
): number {
  // 35mm Full-Frame sensor: 36mm horizontal x 24mm vertical
  const clampedMm = THREE.MathUtils.clamp(focalLengthMm, 12, 200);
  // Keep horizontal field of view faithful on narrow 9:16 gates and vertical faithful on 16:9+
  const sensorHeightMm = viewportAspect < 1 ? 36 / Math.max(0.5, viewportAspect) * 0.5625 : 24;
  const fovRad = 2 * Math.atan(sensorHeightMm / (2 * clampedMm));
  return THREE.MathUtils.radToDeg(fovRad);
}

export class CinemaCameraController {
  public desired: CameraState;
  public currentPos = new THREE.Vector3();
  public velocity = new THREE.Vector3();
  public currentYaw = 0;
  public currentPitch = 0;
  public currentRoll = 0;
  public currentFocalMm = 35;
  public framingOffsetYaw = 0;
  public framingOffsetPitch = 0;
  public onWake: (() => void) | null = null;

  private elapsed = 0;
  private idleSec = 10;
  private keys = new Set<string>();
  private tempEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  private tempQuat = new THREE.Quaternion();
  private targetQuat = new THREE.Quaternion();
  private lookMatrix = new THREE.Matrix4();
  private forwardDir = new THREE.Vector3();
  private rightDir = new THREE.Vector3();
  private moveVec = new THREE.Vector3();
  private toTarget = new THREE.Vector3();

  constructor(initial: CameraState) {
    this.desired = {
      ...initial,
      position: [...initial.position],
    };
    this.snapTo(initial);
  }

  public snapTo(state: CameraState): void {
    this.desired = {
      ...state,
      position: [...state.position],
    };
    this.currentPos.set(...state.position);
    this.velocity.set(0, 0, 0);
    this.currentYaw = state.yaw;
    this.currentPitch = state.pitch;
    this.currentRoll = state.roll;
    this.currentFocalMm = state.focalLengthMm;
    this.framingOffsetYaw = 0;
    this.framingOffsetPitch = 0;
    this.idleSec = 10;
    this.onWake?.();
  }

  public setKey(code: string, down: boolean): void {
    if (down) {
      this.keys.add(code);
      this.idleSec = 0;
      this.onWake?.();
    } else {
      this.keys.delete(code);
    }
  }

  public clearKeys(): void {
    this.keys.clear();
  }

  public markActiveInput(): void {
    this.idleSec = 0;
  }

  public isSettled(): boolean {
    if (this.keys.size > 0) return false;
    if (this.idleSec < 1.0) return false;
    if (this.velocity.lengthSq() > 1e-6) return false;
    let yawDiff = ((this.desired.yaw - this.currentYaw + 540) % 360) - 180;
    if (yawDiff < -180) yawDiff += 360;
    if (Math.abs(yawDiff) > 0.015) return false;
    if (Math.abs(this.desired.pitch - this.currentPitch) > 0.015) return false;
    if (Math.abs(this.desired.roll - this.currentRoll) > 0.015) return false;
    if (Math.abs(this.desired.focalLengthMm - this.currentFocalMm) > 0.02) {
      return false;
    }
    return true;
  }

  public addLookDelta(dxPx: number, dyPx: number, sensitivity: number): void {
    this.idleSec = 0;
    this.onWake?.();
    // Focal length scales look speed so 135mm feels precise and 16mm feels nimble
    const lensScale = THREE.MathUtils.clamp(35 / this.currentFocalMm, 0.25, 1.5);
    const scale = 0.13 * sensitivity * lensScale;
    if (this.desired.targetActorId) {
      // Rule-of-thirds headroom / lead-room framing offset while Target-Locked!
      this.framingOffsetYaw = THREE.MathUtils.clamp(
        this.framingOffsetYaw - dxPx * scale,
        -30,
        30
      );
      this.framingOffsetPitch = THREE.MathUtils.clamp(
        this.framingOffsetPitch - dyPx * scale,
        -25,
        25
      );
      return;
    }
    this.desired.yaw -= dxPx * scale;
    this.desired.pitch = THREE.MathUtils.clamp(
      this.desired.pitch - dyPx * scale,
      -85,
      85
    );
  }

  /**
   * Direct 3D Truck & Pedestal (Move Camera Left/Right & Up/Down in camera screen plane).
   * Used by Right-Drag, Middle-Drag, Shift+Left-Drag, or "Move" drag mode.
   */
  public addPanTruckDelta(
    dxPx: number,
    dyPx: number,
    moveSpeed = 3.4
  ): void {
    this.idleSec = 0;
    this.onWake?.();
    const yawRad = THREE.MathUtils.degToRad(this.currentYaw);
    const pitchRad = THREE.MathUtils.degToRad(this.currentPitch);

    const rightX = Math.cos(yawRad);
    const rightZ = -Math.sin(yawRad);

    // Camera local up vector: (-sin(yaw)*(-sin(pitch)), cos(pitch), -cos(yaw)*(-sin(pitch)))
    const upX = Math.sin(yawRad) * Math.sin(pitchRad);
    const upY = Math.cos(pitchRad);
    const upZ = Math.cos(yawRad) * Math.sin(pitchRad);

    const scale = 0.0032 * Math.max(1.0, moveSpeed * 0.45);
    const stepRight = -dxPx * scale;
    const stepUp = dyPx * scale;

    this.currentPos.x += rightX * stepRight + upX * stepUp;
    this.currentPos.y = Math.max(0.14, this.currentPos.y + upY * stepUp);
    this.currentPos.z += rightZ * stepRight + upZ * stepUp;
    this.desired.position = [
      this.currentPos.x,
      this.currentPos.y,
      this.currentPos.z,
    ];
  }

  /**
   * Direct 3D Dolly along camera sightline (Scroll Wheel / Two-Finger Trackpad Scroll).
   */
  public addDollyDelta(meters: number): void {
    this.idleSec = 0;
    this.onWake?.();
    const yawRad = THREE.MathUtils.degToRad(this.currentYaw);
    const pitchRad = THREE.MathUtils.degToRad(this.currentPitch);
    const fwdX = -Math.sin(yawRad) * Math.cos(pitchRad);
    const fwdY = Math.sin(pitchRad);
    const fwdZ = -Math.cos(yawRad) * Math.cos(pitchRad);

    this.currentPos.x += fwdX * meters;
    this.currentPos.y = Math.max(0.14, this.currentPos.y + fwdY * meters);
    this.currentPos.z += fwdZ * meters;
    this.desired.position = [
      this.currentPos.x,
      this.currentPos.y,
      this.currentPos.z,
    ];
  }

  /**
   * 3D Arc / Orbit around locked actor, nearest actor in front of lens, or a 3.2m look pivot.
   * Used by Option/Alt+Drag or "Orbit" drag mode.
   */
  public addOrbitDelta(
    dxPx: number,
    dyPx: number,
    actors: StageActorNode[],
    sensitivity = 1.0
  ): void {
    this.idleSec = 0;
    this.onWake?.();

    const yawRad = THREE.MathUtils.degToRad(this.currentYaw);
    const pitchRad = THREE.MathUtils.degToRad(this.currentPitch);
    const fwd = new THREE.Vector3(
      -Math.sin(yawRad) * Math.cos(pitchRad),
      Math.sin(pitchRad),
      -Math.cos(yawRad) * Math.cos(pitchRad)
    );

    let pivot: THREE.Vector3 | null = null;
    if (this.desired.targetActorId) {
      const locked = actors.find((a) => a.id === this.desired.targetActorId);
      if (locked) pivot = getActorFocusPoint(locked);
    }
    if (!pivot && actors.length > 0) {
      const nearest = this.findNearestActor(actors);
      if (nearest) {
        const fp = getActorFocusPoint(nearest);
        const toFp = fp.clone().sub(this.currentPos);
        const dist = toFp.length();
        if (dist > 0.25 && dist < 24 && toFp.normalize().dot(fwd) > 0.35) {
          pivot = fp;
        }
      }
    }
    if (!pivot) {
      pivot = this.currentPos.clone().addScaledVector(fwd, 3.2);
    }

    const offset = this.currentPos.clone().sub(pivot);
    const radius = Math.max(0.35, offset.length());
    let theta = Math.atan2(offset.x, offset.z);
    let phi = Math.asin(THREE.MathUtils.clamp(offset.y / radius, -0.98, 0.98));

    const speed = 0.0062 * sensitivity;
    theta -= dxPx * speed;
    phi = THREE.MathUtils.clamp(phi + dyPx * speed, -1.35, 1.38);

    const cosPhi = Math.cos(phi);
    this.currentPos.set(
      pivot.x + radius * cosPhi * Math.sin(theta),
      Math.max(0.14, pivot.y + radius * Math.sin(phi)),
      pivot.z + radius * cosPhi * Math.cos(theta)
    );
    this.desired.position = [
      this.currentPos.x,
      this.currentPos.y,
      this.currentPos.z,
    ];

    const lookDiff = pivot.clone().sub(this.currentPos);
    const horiz = Math.max(0.001, Math.hypot(lookDiff.x, lookDiff.z));
    const newYaw = THREE.MathUtils.radToDeg(
      Math.atan2(-lookDiff.x, -lookDiff.z)
    );
    const newPitch = THREE.MathUtils.clamp(
      THREE.MathUtils.radToDeg(Math.atan2(lookDiff.y, horiz)),
      -85,
      85
    );
    this.currentYaw = newYaw;
    this.desired.yaw = newYaw;
    this.currentPitch = newPitch;
    this.desired.pitch = newPitch;
  }

  public adjustFocalLength(deltaMm: number): number {
    this.idleSec = 0;
    this.desired.focalLengthMm = THREE.MathUtils.clamp(
      Math.round((this.desired.focalLengthMm + deltaMm) * 10) / 10,
      14,
      200
    );
    this.onWake?.();
    return this.desired.focalLengthMm;
  }

  public setFocalLength(mm: number): void {
    this.idleSec = 0;
    this.desired.focalLengthMm = THREE.MathUtils.clamp(mm, 14, 200);
    this.onWake?.();
  }

  public setTargetActor(actorId: string | null): void {
    this.desired.targetActorId = actorId;
    this.framingOffsetYaw = 0;
    this.framingOffsetPitch = 0;
    this.idleSec = 0;
    this.onWake?.();
  }

  public resetHorizon(): void {
    this.desired.roll = 0;
    this.idleSec = 0;
    this.onWake?.();
  }

  public update(
    dt: number,
    camera: THREE.PerspectiveCamera,
    viewportAspect: number,
    rig: RigSettings,
    actors: StageActorNode[],
    pointerLocked: boolean
  ): CameraTelemetry {
    const clampedDt = Math.min(dt, 0.05);
    this.elapsed += clampedDt;

    const profile = RIG_PROFILES[rig.mode];
    const smoothScale = THREE.MathUtils.clamp(rig.damping, 0.35, 2.5);

    // Speed gear
    let gear: 'CREEP' | 'NORMAL' | 'SPRINT' = 'NORMAL';
    let gearMult = 1.0;
    if (this.keys.has('ShiftLeft') || this.keys.has('ShiftRight')) {
      gear = 'SPRINT';
      gearMult = 2.8;
    } else if (this.keys.has('AltLeft') || this.keys.has('AltRight')) {
      gear = 'CREEP';
      gearMult = 0.25;
    }

    // Keyboard fine pan/tilt support (Arrow keys)
    const keyTurnSpeed = 58 * clampedDt * THREE.MathUtils.clamp(35 / this.currentFocalMm, 0.3, 1.3);
    if (this.keys.has('ArrowLeft')) this.desired.yaw += keyTurnSpeed;
    if (this.keys.has('ArrowRight')) this.desired.yaw -= keyTurnSpeed;
    if (this.keys.has('ArrowUp')) {
      this.desired.pitch = THREE.MathUtils.clamp(this.desired.pitch + keyTurnSpeed, -85, 85);
    }
    if (this.keys.has('ArrowDown')) {
      this.desired.pitch = THREE.MathUtils.clamp(this.desired.pitch - keyTurnSpeed, -85, 85);
    }

    // Dutch roll (Z / X)
    if (this.keys.has('KeyZ')) {
      this.desired.roll = THREE.MathUtils.clamp(this.desired.roll + 36 * clampedDt, -45, 45);
    }
    if (this.keys.has('KeyX')) {
      this.desired.roll = THREE.MathUtils.clamp(this.desired.roll - 36 * clampedDt, -45, 45);
    }

    // Movement vector in camera horizontal/sight frame
    let forwardInput = 0;
    let strafeInput = 0;
    let verticalInput = 0;

    if (this.keys.has('KeyW')) forwardInput += 1;
    if (this.keys.has('KeyS')) forwardInput -= 1;
    if (this.keys.has('KeyD')) strafeInput += 1;
    if (this.keys.has('KeyA')) strafeInput -= 1;
    if (this.keys.has('KeyE') || this.keys.has('Space')) verticalInput += 1;
    if (this.keys.has('KeyQ') || this.keys.has('KeyC')) verticalInput -= 1;

    const yawRad = THREE.MathUtils.degToRad(this.currentYaw);
    const pitchRad = THREE.MathUtils.degToRad(this.currentPitch);

    // Sightline forward in FPV/Crane/Gimbal so W pushes straight toward subject; level-plane truck for right vector
    const forwardDir = this.forwardDir
      .set(
        -Math.sin(yawRad) * Math.cos(pitchRad),
        rig.mode === 'tripod' || rig.mode === 'fluid' ? 0 : Math.sin(pitchRad),
        -Math.cos(yawRad) * Math.cos(pitchRad)
      )
      .normalize();

    const rightDir = this.rightDir
      .set(Math.cos(yawRad), 0, -Math.sin(yawRad))
      .normalize();
    const moveVec = this.moveVec.set(0, 0, 0);
    moveVec.addScaledVector(forwardDir, forwardInput);
    moveVec.addScaledVector(rightDir, strafeInput);
    moveVec.y += verticalInput;

    if (moveVec.lengthSq() > 1) moveVec.normalize();

    const speed = rig.moveSpeed * gearMult * profile.speedScale;
    const targetVel = moveVec.multiplyScalar(speed);

    const posAlpha = 1 - Math.exp(-(profile.posSmooth / smoothScale) * clampedDt);
    this.velocity.lerp(targetVel, posAlpha);
    if (this.velocity.lengthSq() < 1e-7 && targetVel.lengthSq() === 0) {
      this.velocity.set(0, 0, 0);
    }
    this.currentPos.addScaledVector(this.velocity, clampedDt);
    this.currentPos.y = Math.max(0.14, this.currentPos.y);
    this.desired.position = [this.currentPos.x, this.currentPos.y, this.currentPos.z];

    if (pointerLocked || this.keys.size > 0 || this.velocity.lengthSq() > 1e-5) {
      this.idleSec = 0;
    } else {
      this.idleSec += clampedDt;
    }

    // Subject Target Lock overrides desired yaw & pitch smoothly toward target actor's eye/chest point
    const lockedActor = this.desired.targetActorId
      ? actors.find((a) => a.id === this.desired.targetActorId) ?? null
      : null;

    if (lockedActor) {
      const focus = getActorFocusPoint(lockedActor);
      const toTarget = this.toTarget.copy(focus).sub(this.currentPos);
      const horizDist = Math.max(0.001, Math.hypot(toTarget.x, toTarget.z));
      const targetYaw =
        THREE.MathUtils.radToDeg(Math.atan2(-toTarget.x, -toTarget.z)) +
        this.framingOffsetYaw;
      const targetPitch =
        THREE.MathUtils.radToDeg(Math.atan2(toTarget.y, horizDist)) +
        this.framingOffsetPitch;

      // Shortest angular wrap for yaw
      let deltaYaw = ((targetYaw - this.desired.yaw + 540) % 360) - 180;
      if (deltaYaw < -180) deltaYaw += 360;
      this.desired.yaw += deltaYaw;
      this.desired.pitch = THREE.MathUtils.clamp(targetPitch, -85, 85);
    }

    // FPV / Gimbal lateral banking roll
    const lateralSpeed = this.velocity.dot(rightDir);
    const dynamicBankDeg = -lateralSpeed * 3.2 * profile.bankFactor;

    const rotAlpha = 1 - Math.exp(-(profile.rotSmooth / smoothScale) * clampedDt);
    let yawDiff = ((this.desired.yaw - this.currentYaw + 540) % 360) - 180;
    if (yawDiff < -180) yawDiff += 360;
    this.currentYaw += yawDiff * rotAlpha;
    this.currentPitch = THREE.MathUtils.lerp(this.currentPitch, this.desired.pitch, rotAlpha);

    const rollAlpha = 1 - Math.exp(-profile.rollReturn * clampedDt);
    this.currentRoll = THREE.MathUtils.lerp(
      this.currentRoll,
      this.desired.roll + dynamicBankDeg,
      rollAlpha
    );

    // Smooth lens zoom interpolation
    this.currentFocalMm = THREE.MathUtils.lerp(
      this.currentFocalMm,
      this.desired.focalLengthMm,
      1 - Math.exp(-14 * clampedDt)
    );

    // Procedural operator breathing & micro-shake while flying (settles smoothly to 0 when idle so GPU sleeps!)
    const activeShakeFade =
      pointerLocked || this.keys.size > 0
        ? 1.0
        : THREE.MathUtils.clamp(1.0 - (this.idleSec - 0.25) / 0.65, 0, 1);
    const shakeStrength = profile.shakeAmp * rig.handheldIntensity * activeShakeFade;
    let breathY = 0;
    let shakePitch = 0;
    let shakeYaw = 0;
    let shakeRoll = 0;

    if (shakeStrength > 0.001) {
      const t = this.elapsed;
      const moveFactor = 1 + Math.min(1.4, this.velocity.length() * 0.28);
      breathY = Math.sin(t * 2.1) * 0.012 * shakeStrength * moveFactor;
      shakePitch =
        (Math.sin(t * 2.3) * 0.45 + Math.sin(t * 7.9) * 0.16 + Math.cos(t * 13.7) * 0.07) *
        shakeStrength *
        moveFactor;
      shakeYaw =
        (Math.cos(t * 1.7) * 0.38 + Math.sin(t * 6.3) * 0.15) *
        shakeStrength *
        moveFactor;
      shakeRoll = Math.sin(t * 1.4 + 0.7) * 0.55 * shakeStrength * moveFactor;
    }

    camera.position.set(
      this.currentPos.x,
      this.currentPos.y + breathY,
      this.currentPos.z
    );

    this.tempEuler.set(
      THREE.MathUtils.degToRad(this.currentPitch + shakePitch),
      THREE.MathUtils.degToRad(this.currentYaw + shakeYaw),
      THREE.MathUtils.degToRad(this.currentRoll + shakeRoll),
      'YXZ'
    );
    this.tempQuat.setFromEuler(this.tempEuler);
    camera.quaternion.copy(this.tempQuat);

    const fovDeg = focalLengthToVerticalFov(this.currentFocalMm, viewportAspect);
    if (Math.abs(camera.fov - fovDeg) > 0.01 || Math.abs(camera.aspect - viewportAspect) > 0.001) {
      camera.fov = fovDeg;
      camera.aspect = viewportAspect;
      camera.updateProjectionMatrix();
    }

    // Shot Size & Angle Telemetry relative to locked or nearest actor
    const refActor = lockedActor ?? this.findNearestActor(actors);
    let shotSize = 'STAGE WIDE';
    let distanceToSubject: number | null = null;
    if (refActor) {
      const focus = getActorFocusPoint(refActor);
      distanceToSubject = Math.round(camera.position.distanceTo(focus) * 100) / 100;
      // Visible vertical span at subject plane: 2 * dist * tan(fov/2)
      const verticalSpanM =
        2 * distanceToSubject * Math.tan(THREE.MathUtils.degToRad(fovDeg) / 2);
      if (verticalSpanM < 0.36) shotSize = 'ECU (Extreme Close-Up)';
      else if (verticalSpanM < 0.62) shotSize = 'CU (Close-Up)';
      else if (verticalSpanM < 0.98) shotSize = 'MCU (Medium Close-Up)';
      else if (verticalSpanM < 1.55) shotSize = 'MS (Medium Shot)';
      else if (verticalSpanM < 2.4) shotSize = 'MWS (Cowboy / 3/4)';
      else if (verticalSpanM < 4.5) shotSize = 'WS (Wide Shot)';
      else shotSize = 'EWS (Extreme Wide)';
    }

    let angleLabel = 'Eye Level';
    if (Math.abs(this.currentRoll) >= 4.5) angleLabel = `Dutch (${Math.round(this.currentRoll)}°)`;
    else if (this.currentPitch >= 11) angleLabel = 'Low Angle (Heroic)';
    else if (this.currentPitch <= -13) angleLabel = 'High Angle';
    if (this.currentPitch <= -52) angleLabel = 'Top-Down / Overhead';

    // Suppress unused helper references cleanly
    void this.targetQuat;
    void this.lookMatrix;

    return {
      position: [
        Math.round(camera.position.x * 100) / 100,
        Math.round(camera.position.y * 100) / 100,
        Math.round(camera.position.z * 100) / 100,
      ],
      yaw: Math.round((((this.currentYaw % 360) + 540) % 360 - 180) * 10) / 10,
      pitch: Math.round(this.currentPitch * 10) / 10,
      roll: Math.round(this.currentRoll * 10) / 10,
      focalLengthMm: Math.round(this.currentFocalMm),
      fovDeg: Math.round(fovDeg * 10) / 10,
      shotSize,
      angleLabel,
      distanceToSubject,
      speedGear: gear,
      pointerLocked,
    };
  }

  private findNearestActor(actors: StageActorNode[]): StageActorNode | null {
    if (actors.length === 0) return null;
    let best = actors[0];
    let bestDist = Infinity;
    for (const actor of actors) {
      const d = this.currentPos.distanceToSquared(getActorFocusPoint(actor));
      if (d < bestDist) {
        bestDist = d;
        best = actor;
      }
    }
    return best;
  }
}

export function getRigLabel(mode: StabilizationMode): string {
  return RIG_PROFILES[mode].label;
}
