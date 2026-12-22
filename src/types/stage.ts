export type AspectRatio = '9:16' | '16:9' | '2.39:1';

export type StabilizationMode =
  | 'tripod'
  | 'fluid'
  | 'gimbal'
  | 'handheld'
  | 'crane'
  | 'fpv';

export type LightingPreset =
  | 'daylight'
  | 'golden'
  | 'moonlight'
  | 'studio'
  | 'pitch_dark'
  | 'custom';

export type CharacterArchetype = 'hero' | 'costar' | 'guard' | 'youth';

export type CharacterPose =
  | 'standing'
  | 'walking'
  | 'running'
  | 'seated'
  | 'action'
  | 'kneeling'
  | 'looking_up'
  | 'draw_weapon'
  | 'strike_lunge'
  | 'defend_block'
  | 'recoil_hit'
  | 'point_forward'
  | 'crouch_stealth'
  | 'hands_raised'
  | 'kick'
  | 'throw'
  | 'fall_back'
  | 'fall_prone'
  | 'leap_airborne'
  | 'roar_chant';

export type PropAttachment = 'none' | 'staff' | 'sword' | 'shield' | 'torch';

export type ActorRenderMode = 'cutout' | 'silhouette' | 'mannequin' | 'glb';

export type ActorAimBone =
  | 'eyes'
  | 'head'
  | 'crown'
  | 'mouth'
  | 'chest'
  | 'spine'
  | 'pelvis'
  | 'left_hand'
  | 'right_hand'
  | 'weapon_tip'
  | 'left_foot'
  | 'right_foot'
  | 'feet'
  | 'tail_tip';

export type EnvironmentTopology =
  | 'photo_3d'
  | 'auto'
  | 'room'
  | 'colonnade'
  | 'corridor'
  | 'exterior';

export type PrimitiveKind =
  | 'wall'
  | 'pillar'
  | 'stairs'
  | 'arch'
  | 'box'
  | 'table'
  | 'chair'
  | 'rock'
  | 'lamp'
  | 'cylinder'
  | 'cone'
  | 'sphere'
  | 'ramp'
  | 'glb'
  | 'fire'
  | 'lava'
  | 'smoke_volume'
  | 'mirror';

export type EaseCurve =
  | 'easeInOut'
  | 'easeOut'
  | 'easeIn'
  | 'linear'
  | 'whip'
  | 'settle';

export type ShotGuidanceLevel = 'camera' | 'blocking' | 'full';

export type ActorProxyMode = 'full' | 'capsule' | 'none';

export type ControlPackId =
  | 'camera_space'
  | 'happywan_clip_bundle'
  | 'happywan_vace'
  | 'seedance_omni'
  | 'full_pack';

export interface ActorLifeConfig {
  enabled?: boolean;
  breathAmp?: number; // 0..1
  breathRateHz?: number;
  weightShiftAmp?: number;
  headDriftDeg?: number;
  eyeDriftDeg?: number;
  blinkEveryS?: number;
  seed?: number;
}

export interface ActorPerformanceConfig {
  want?: string;
  thought?: string;
  physicality?: string;
}

export interface CrowdGroupVarianceConfig {
  offsetSec?: [number, number]; // [min, max]
  speedPct?: number;
  seed?: number;
}

export type CrowdVarianceMap = Record<string, CrowdGroupVarianceConfig>;

export type RenderPassMode =
  | 'clay'
  | 'depth'
  | 'normal'
  | 'lineart'
  | 'skeleton';

export type ViewportCameraMode = 'shot' | 'director';

export type ShotTemplateId = string;

export interface PhotoStageConfig {
  sourceImageUrl: string;
  heightMapUrl: string;
  visible: boolean;
  lookMode: 'photo' | 'clay';
  depthStrength: number;
  horizonRatio: number;
  refFocalMm: number;
  refCamY: number;
  refCamZ: number;
  imageAspect: number;
  clayTint: string;
}

/**
 * v4 Feature #2: Full 6-DOF + Scale + Visibility Keyframe for ANY Object (Props or Actors).
 * Rotation uses continuous degrees [rx, ry, rz] (so 0 -> 720 rolls smoothly twice without flipping!).
 */
export interface ObjectTransformKeyframe {
  id?: string;
  timeSec: number;
  position?: [number, number, number];
  rotation?: [number, number, number]; // [pitchX, yawY, rollZ] in continuous degrees
  scale?: [number, number, number];
  visible?: boolean; // step show/hide toggle at timeSec
  ease?: EaseCurve;
}

/**
 * v4 Feature #3: One-Command Parent-to-Bone / Object Socket Constraint (`attachTo`).
 * Fixes a staff or mace to a hero's right_hand, a crown to a sovereign's head, or a torch light to a staff!
 */
export interface BoneAttachment {
  targetType?: 'actor' | 'prop'; // default 'actor'
  targetId: string;
  bone?: string; // e.g., 'right_hand' | 'left_hand' | 'head' | 'crown' | 'chest' | 'pelvis' | 'tail_tip' | any GLB bone substring
  offsetPosition?: [number, number, number]; // local meters relative to socket
  offsetRotation?: [number, number, number]; // local Euler [rx, ry, rz] degrees relative to socket
  attachAtSec?: number; // optional start timestamp (before this uses world transformTrack/position)
  detachAtSec?: number; // optional release timestamp (after this flies via transformTrack or holds release pose!)
}

/**
 * v4 Feature #4: Deterministic Rigged GLB Animation Clip Track Keyframe.
 */
export interface GlbClipKeyframe {
  timeSec: number;
  clip: string; // clip name or substring (e.g. "Kick", "Throw", "Fall", "Run", or "*" for first clip)
  speed?: number; // default 1.0
  loop?: boolean; // default true
  clipOffsetSec?: number; // start offset inside clip
  crossfadeSec?: number; // smooth weight blend duration (default 0.22s)
}

/**
 * v4 Feature #5: 2-Bone Analytical Arm IK Hand Target.
 */
export interface HandIkTarget {
  worldPoint?: [number, number, number];
  targetActorId?: string;
  targetBone?: string; // default 'chest'
  targetPropId?: string;
  offset?: [number, number, number];
  weight?: number; // 0..1 (default 1.0)
}

/**
 * v4 Feature #8: Expressive 3D Previz Facial Rig State (`face`).
 */
export type BrowPreset =
  | 'neutral'
  | 'angry'
  | 'sad_worried'
  | 'surprised'
  | 'determined'
  | 'raised_left';

export interface FacialExpression {
  eyelids?: number; // 0.0 = wide open / shock, 0.22 = neutral, 0.65 = narrowed / glare, 1.0 = closed / blink
  eyeYawDeg?: number; // -35..+35 deg local pupil horizontal look
  eyePitchDeg?: number; // -25..+25 deg local pupil vertical look
  brows?: BrowPreset;
  browAngleDeg?: number; // explicit override (-30 angry .. +25 worried)
  browLift?: number; // -0.5 lowered .. +1.0 raised
  mouthOpen?: number; // 0.0 = closed, 0.35 = speaking, 0.9 = roar / scream / gasp
  mouthCurve?: number; // -1.0 frown .. 0.0 neutral .. +1.0 smile/smirk
}

/**
 * v4 Feature #4b: Native Character Anatomical Morphology Extensions (e.g. creature muzzle & animated tail, horns, royal crown).
 */
export interface ActorMorphologyConfig {
  muzzle?: boolean | number; // simian/beast sculpted muzzle & jaw (true = 1.0)
  tail?:
    | boolean
    | {
        lengthM?: number; // default 1.15m
        curl?: number; // -1..+1 S-curve arch (default 0.55)
        wagAmpDeg?: number; // dynamic sway amplitude (default 14 deg)
        wagSpeedHz?: number; // sway frequency (default 0.9 Hz)
      };
  ears?: 'human' | 'simian' | 'pointed';
  horns?: boolean;
  crown?: boolean;
}

export interface StagePropNode {
  id: string;
  name: string;
  kind: PrimitiveKind;
  position: [number, number, number];
  rotationY: number; // degrees
  rotationX?: number; // pitch degrees
  rotationZ?: number; // roll degrees
  rotation?: [number, number, number]; // full [rx, ry, rz] degrees convenience tuple
  scale: [number, number, number];
  visible?: boolean;
  tint?: string;
  emissiveColor?: string;
  emissiveIntensity?: number;
  opacity?: number;
  materialMode?: 'clay' | 'original' | 'emissive'; // 'original' preserves textured GLB materials!
  preserveMetricScale?: boolean; // true preserves exact 1:1 Sculta/CAD glTF meter dimensions & origin!
  glbUrl?: string;
  transformTrack?: ObjectTransformKeyframe[]; // v4: moving doors, rolling slabs, flying darts, tumbling debris
  attachTo?: BoneAttachment | null; // v4: attach prop to actor hand/head/bone or another prop!
  animationClip?: string;
  animationSpeed?: number;
  animationLoop?: boolean;
  clipTrack?: GlbClipKeyframe[];
}

export interface ActorMotionWaypoint {
  id: string;
  label: string;
  position: [number, number, number];
  travelSec: number;
  staySec: number;
}

export interface ActorMotionPath {
  startDelaySec: number;
  ease: EaseCurve;
  autoFaceDirection: boolean;
  gait?: 'walk' | 'run';
  waypoints: ActorMotionWaypoint[];
}

/**
 * v3/v4 Timed Actor Action Beat Keyframe (`actionTrack`).
 * Blends full-body pose, on-the-spot body turn, 2-bone hand IK, head eyeline, and facial expression!
 */
export interface ActorActionKeyframe {
  id?: string;
  timeSec: number;
  pose?: CharacterPose;
  transitionSec?: number; // default 0.34s
  ease?: EaseCurve;
  performanceNote?: string;
  facingYawDeg?: number; // v4: turn character on the spot without walking!
  turnToActorId?: string | null; // v4: automatically spin on the spot to face another actor!
  lookAtActorId?: string | null;
  headYawDeg?: number;
  headPitchDeg?: number;
  torsoTwistDeg?: number;
  leftHandTarget?: HandIkTarget | null; // v4: timed left-hand IK reach/aim
  rightHandTarget?: HandIkTarget | null; // v4: timed right-hand IK reach/aim
  face?: FacialExpression; // v4: timed facial reaction (blink, widen eyes, roar, glare)
}

export interface StageActorNode {
  id: string;
  name: string;
  archetype: CharacterArchetype;
  pose: CharacterPose;
  prop: PropAttachment;
  position: [number, number, number];
  rotationY: number; // degrees (0 = facing +Z)
  rotation?: [number, number, number]; // optional full [rx, ry, rz] degrees for tumbling/falling bodies!
  scale?: [number, number, number];
  visible?: boolean;
  tint: string;
  heightMeters?: number;
  widthScaleOverride?: number;
  renderMode?: ActorRenderMode;
  materialMode?: 'original' | 'clay'; // v4: 'original' keeps textured rigged GLB materials!
  billboardToCamera?: boolean;
  referenceThumbUrl?: string;
  photoCutoutUrl?: string;
  silhouetteCutoutUrl?: string;
  cutoutAspect?: number;
  glbUrl?: string;
  animationClip?: string; // v4: active rigged GLB clip name
  animationSpeed?: number;
  animationLoop?: boolean;
  clipTrack?: GlbClipKeyframe[]; // v4: timed GLB animation clip sequence
  morphology?: ActorMorphologyConfig; // v4: creature muzzle & animated tail, crown, horns
  face?: FacialExpression; // v4: base facial expression
  life?: ActorLifeConfig; // A0.2: deterministic breath, weight, idle drift & blink
  performance?: ActorPerformanceConfig; // M0.3: want, thought, physicality
  group?: string; // A0.3: crowd group identifier
  leftHandTarget?: HandIkTarget | null; // v4: persistent left-hand IK target
  rightHandTarget?: HandIkTarget | null; // v4: persistent right-hand IK target
  motionPath?: ActorMotionPath;
  lookAtActorId?: string | null;
  actionTrack?: ActorActionKeyframe[];
  transformTrack?: ObjectTransformKeyframe[]; // v4: full 6-DOF tumbling/flying/visibility track
  attachTo?: BoneAttachment | null; // v4: ride on moving slab/platform/chariot!
}

/**
 * v4 Feature #6: Custom Placeable, Colorable & Animatable 3D Lights (`lightsList`).
 */
export interface LightKeyframe {
  timeSec: number;
  intensity?: number;
  color?: string;
  position?: [number, number, number];
  targetPosition?: [number, number, number];
  visible?: boolean;
  ease?: EaseCurve;
}

export interface StageLightNode {
  id: string;
  name: string;
  kind: 'point' | 'spot' | 'directional';
  position: [number, number, number];
  targetPosition?: [number, number, number];
  targetActorId?: string | null;
  attachTo?: BoneAttachment | null; // e.g., attach fire light to a warrior's torch or moving altar!
  color: string; // hex e.g. '#ff6a1a'
  intensity: number; // Three.js physical/candela-scaled intensity (e.g. 0..80)
  distance?: number; // attenuation range in meters (0 = infinite, default 35)
  decay?: number; // default 1.4
  angleDeg?: number; // spot cone half-angle in degrees (default 35)
  penumbra?: number; // spot soft edge 0..1 (default 0.45)
  castShadow?: boolean;
  flicker?: number; // 0..1 deterministic fire/torch organic flicker
  visible?: boolean;
  intensityTrack?: LightKeyframe[]; // fade up/down, shift color, or move light over time!
}

/**
 * v4 Feature #6, #9 & #10: Scene Atmosphere, Fog, Darkness Override & Epic-Scale Set Bounds.
 */
export interface StageAtmosphereConfig {
  backgroundColor?: string; // e.g. '#040508' for P08 pitch darkness
  ambientSkyColor?: string;
  ambientGroundColor?: string;
  ambientIntensity?: number; // 0.0 = total pitch darkness (only custom lights illuminate!)
  keyLightIntensity?: number; // override preset sun/moon key intensity (0.0 disables preset sun)
  keyLightColor?: string;
  keyLightPosition?: [number, number, number];
  rimLightIntensity?: number;
  exposure?: number; // ACES tone-mapping exposure (default 1.05)
  fogMode?: 'preset' | 'none' | 'exp2' | 'linear';
  fogColor?: string;
  fogDensity?: number; // for exp2 (e.g. 0.004 for 118m hall; 0.035 for thick dungeon mist)
  fogNearM?: number; // for linear fog
  fogFarM?: number; // for linear fog (e.g. 160m)
  depthNearM?: number; // optional manual override; auto-computed from 3D stage bounds when omitted!
  depthFarM?: number; // optional manual override; auto-computed up to 300m+ when omitted!
  shadowRangeM?: number; // optional manual shadow frustum half-extent; auto-fitted up to 160m+ when omitted!
}

export interface CameraState {
  position: [number, number, number];
  yaw: number;
  pitch: number;
  roll: number;
  focalLengthMm: number;
  targetActorId: string | null;
}

export interface CameraKeyframe {
  id: string;
  label: string;
  position: [number, number, number];
  yaw: number;
  pitch: number;
  roll: number;
  focalLengthMm: number;
  targetActorId: string | null;
  aimBone?: ActorAimBone;
  aimWorldPoint?: [number, number, number] | null;
  framingOffsetYaw: number;
  framingOffsetPitch: number;
  staySec: number;
  travelSec: number;
  ease: EaseCurve;
  // v4 Feature #7: Optical Aperture & Rack-Focus Pulls
  apertureFStop?: number; // e.g. 1.4, 2.0, 2.8, 5.6, 16 (>= 11 or undefined = deep sharp focus)
  focusDistanceM?: number; // explicit focus distance in meters
  focusTargetActorId?: string | null; // auto-measure focus distance to this actor (or aimBone) for rack-focus pulls!
  focusAimBone?: ActorAimBone;
}

export interface SpeedRampSegment {
  startSec: number;
  endSec: number;
  speedMultiplier: number;
}

export type SpeedRampPresetId =
  | 'none'
  | 'bullet_time_whip'
  | 'whip_snap_hitstop'
  | 'slow_mo_impact'
  | 'ramp_in_out';

export interface CameraImpulse {
  id?: string;
  timeSec: number;
  intensity: number;
  durationSec?: number;
  frequencyHz?: number;
  direction?: 'omni' | 'vertical' | 'lateral' | 'axial_punch' | 'rotational_roll';
  focalPunchMm?: number;
}

export interface CameraDynamicsConfig {
  speedRamps: SpeedRampSegment[];
  normalizeDuration?: boolean;
  impulses: CameraImpulse[];
}

export type StuntSplinePresetId =
  | 'helix_spiral_rise'
  | 'fpv_gap_thread'
  | 'pendulum_swoop'
  | 'whip_pan_two_subject'
  | 'bullet_time_orbit_ramps'
  | 'ankle_to_eyes_pedestal_reveal'
  | 'weapon_follow_slash'
  | 'vertigo_dolly_counter_zoom';

export interface StuntSplineParams {
  preset: StuntSplinePresetId;
  targetActorId?: string | null;
  secondActorId?: string | null;
  throughPropId?: string | null;
  durationSec?: number;
  startRadiusM?: number;
  endRadiusM?: number;
  startHeightM?: number;
  endHeightM?: number;
  arcDegrees?: number;
  bankRollDeg?: number;
  focalLengthMm?: number;
  endFocalLengthMm?: number;
  clearanceM?: number;
  direction?: 'cw' | 'ccw';
}

export interface CameraTelemetry {
  position: [number, number, number];
  yaw: number;
  pitch: number;
  roll: number;
  focalLengthMm: number;
  fovDeg: number;
  shotSize: string;
  angleLabel: string;
  distanceToSubject: number | null;
  speedGear: 'CREEP' | 'NORMAL' | 'SPRINT';
  pointerLocked: boolean;
}

export interface StagePreset {
  id: string;
  name: string;
  subtitle: string;
  lighting: LightingPreset;
  defaultCamera: CameraState;
  props: StagePropNode[];
  actors: StageActorNode[];
  lights?: StageLightNode[];
  atmosphere?: StageAtmosphereConfig;
}

export interface ZionProjectFile {
  schemaVersion?: string;
  version: '1.0' | '3.0' | '4.0' | '4.1' | string;
  name: string;
  aspectRatio: AspectRatio;
  lighting: LightingPreset;
  guidance?: ShotGuidanceLevel;
  crowdVariance?: CrowdVarianceMap;
  props: StagePropNode[];
  actors: StageActorNode[];
  lights?: StageLightNode[];
  atmosphere?: StageAtmosphereConfig;
  keyframes: CameraKeyframe[];
  dynamics?: CameraDynamicsConfig;
  readOnly?: boolean;
  readOnlyReason?: string | null;
}
