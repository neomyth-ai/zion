import * as THREE from 'three';
import type { StageActorNode } from '../types/stage';

/**
 * ZION 3.0 — AI Video Generator Multi-Pass Control Shaders & OpenPose 3D Rig
 *
 * Produces zero-texture-bleed structural passes for:
 * - HappyWan (Wan 2.1/2.2 VACE, Fun-Control, Wan-Move, CameraCtrl)
 * - Seedance (1.0 / 1.5 / 2.0 `@video1` Motion Reference + `first_frame` / `last_frame`)
 */

// Standard COCO-18 OpenPose limb colors (exact ControlNet / DWPose / VACE palette)
const OPENPOSE_LIMB_SPECS: Array<{
  from: string;
  to: string;
  hex: string;
}> = [
  { from: 'neck', to: 'r_shoulder', hex: '#ff0000' },
  { from: 'neck', to: 'l_shoulder', hex: '#ff5500' },
  { from: 'r_shoulder', to: 'r_elbow', hex: '#ffaa00' },
  { from: 'r_elbow', to: 'r_wrist', hex: '#ffff00' },
  { from: 'l_shoulder', to: 'l_elbow', hex: '#aaff00' },
  { from: 'l_elbow', to: 'l_wrist', hex: '#55ff00' },
  { from: 'neck', to: 'r_hip', hex: '#00ff00' },
  { from: 'r_hip', to: 'r_knee', hex: '#00ff55' },
  { from: 'r_knee', to: 'r_ankle', hex: '#00ffaa' },
  { from: 'neck', to: 'l_hip', hex: '#00ffff' },
  { from: 'l_hip', to: 'l_knee', hex: '#00aaff' },
  { from: 'l_knee', to: 'l_ankle', hex: '#0055ff' },
  { from: 'neck', to: 'nose', hex: '#0000ff' },
  { from: 'nose', to: 'r_eye', hex: '#5500ff' },
  { from: 'r_eye', to: 'r_ear', hex: '#aa00ff' },
  { from: 'nose', to: 'l_eye', hex: '#ff00ff' },
  { from: 'l_eye', to: 'l_ear', hex: '#ff00aa' },
];

const OPENPOSE_JOINT_COLORS: Record<string, string> = {
  nose: '#ff0000',
  neck: '#ff5500',
  r_shoulder: '#ffaa00',
  r_elbow: '#ffff00',
  r_wrist: '#aaff00',
  l_shoulder: '#55ff00',
  l_elbow: '#00ff00',
  l_wrist: '#00ff55',
  r_hip: '#00ffaa',
  r_knee: '#00ffff',
  r_ankle: '#00aaff',
  l_hip: '#0055ff',
  l_knee: '#0000ff',
  l_ankle: '#5500ff',
  r_eye: '#aa00ff',
  l_eye: '#ff00ff',
  r_ear: '#ff00aa',
  l_ear: '#ff0055',
};

/**
 * View-Space Surface Normal Material (`pass === 'normal'`).
 * Maps camera-space surface normals `N_view` to standard ControlNet / VACE RGB:
 *   R = N.x * 0.5 + 0.5 (Right = Red)
 *   G = N.y * 0.5 + 0.5 (Up    = Green)
 *   B = N.z * 0.5 + 0.5 (Toward Camera = Blue)
 */
export function createViewNormalMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: /* glsl */ `
      varying vec3 vViewNormal;
      void main() {
        vViewNormal = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 vViewNormal;
      void main() {
        vec3 n = normalize(vViewNormal);
        if (!gl_FrontFacing) n = -n;
        vec3 rgb = n * 0.5 + 0.5;
        gl_FragColor = vec4(rgb, 1.0);
      }
    `,
    side: THREE.DoubleSide,
  });
}

/**
 * High-Contrast Structural Line-Art / Edge Material (`pass === 'lineart'`).
 * Combines grazing-angle silhouette Fresnel contours, geometric normal-derivative creases
 * (`fwidth(vViewNormal)`), and subtle 1m metric spatial depth-contours on a pure `#000000`
 * matte background — giving HappyWan VACE / Fun-Control razor-sharp white structural lines
 * with ZERO grey clay fill bleed.
 */
export function createLineArtPassMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    extensions: {
      derivatives: true,
    } as Record<string, boolean>,
    vertexShader: /* glsl */ `
      varying vec3 vViewNormal;
      varying vec3 vViewPos;
      varying vec3 vWorldPos;
      void main() {
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vViewPos = -mvPos.xyz;
        vViewNormal = normalize(normalMatrix * normal);
        vWorldPos = (modelMatrix * vec4(position, 1.0)).xyz;
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 vViewNormal;
      varying vec3 vViewPos;
      varying vec3 vWorldPos;
      void main() {
        vec3 n = normalize(vViewNormal);
        if (!gl_FrontFacing) n = -n;
        vec3 v = normalize(vViewPos);

        float isFloor = abs(vWorldPos.y) < 0.03 && abs(n.y) > 0.85 ? 1.0 : 0.0;

        // 1. Sharp geometric hard-edge / crease detection via screen-space normal derivatives
        vec3 dndx = dFdx(n);
        vec3 dndy = dFdy(n);
        float normGrad = length(dndx) + length(dndy);
        float normalEdge = smoothstep(0.14, 0.42, normGrad);

        // 2. Curved-surface silhouette contour (cylinders, spheres, limbs, heads only — gated by curvature so flat floors/walls never glow at grazing angles)
        float isCurvedSurface = smoothstep(0.008, 0.045, normGrad) * (1.0 - isFloor);
        float ndotv = abs(dot(n, v));
        float silhouette = isCurvedSurface * (1.0 - smoothstep(0.12, 0.34, ndotv));

        // 3. Subtle 1.0m architectural floor grid lines near camera for ground optical-flow locking
        vec2 fw = max(fwidth(vWorldPos.xz), vec2(0.001));
        float antiMoireGate = 1.0 - smoothstep(0.14, 0.26, max(fw.x, fw.y));
        float distFade = 1.0 - smoothstep(4.5, 13.0, length(vViewPos));
        vec2 grid = abs(fract(vWorldPos.xz - 0.5) - 0.5) / fw;
        float gridLine = 1.0 - smoothstep(0.0, 1.35, min(grid.x, grid.y));
        float floorGrid = isFloor * gridLine * antiMoireGate * distFade * 0.42;

        float lineVal = clamp(max(max(normalEdge, silhouette * 0.94), floorGrid), 0.0, 1.0);
        gl_FragColor = vec4(vec3(lineVal), 1.0);
      }
    `,
    side: THREE.DoubleSide,
  });
}

/**
 * Pure Black Depth-Occluding Material (`pass === 'skeleton'`).
 * Renders walls, pillars, stairs, and floors in solid `#000000` while writing to the
 * hardware Z-buffer — so when a character walks behind a pillar, their OpenPose skeleton
 * naturally occludes behind the 3D architecture!
 */
export function createBlackOccluderMaterial(): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({
    color: '#000000',
    side: THREE.DoubleSide,
  });
}

export interface ActorWorldKeypoints {
  actorId: string;
  actorName: string;
  joints: Record<string, THREE.Vector3>;
  weaponTip?: THREE.Vector3;
}

/**
 * Extracts exact 3D world-space coordinates of all 18 COCO/OpenPose keypoints + weapon_tip
 * from a mounted Three.js actor group (works for both articulated 3D clay mannequins AND
 * 2D cutout / silhouette / .GLB standees!).
 */
export function extractActorWorldKeypoints(
  actorGroup: THREE.Object3D,
  actorNode: StageActorNode
): ActorWorldKeypoints {
  actorGroup.updateMatrixWorld(true);
  const rig = actorGroup.userData?.animRig as
    | {
        height: number;
        widthScale?: number;
        bodyRig: THREE.Group;
        spinePivot: THREE.Group;
        headPivot?: THREE.Group;
        leftArm: { shoulder: THREE.Group; elbow: THREE.Group; hand: THREE.Group };
        rightArm: { shoulder: THREE.Group; elbow: THREE.Group; hand: THREE.Group };
        leftLeg: { hip: THREE.Group; knee: THREE.Group; foot?: THREE.Object3D };
        rightLeg: { hip: THREE.Group; knee: THREE.Group; foot?: THREE.Object3D };
        weaponTipNode?: THREE.Object3D | null;
      }
    | undefined;

  const joints: Record<string, THREE.Vector3> = {};
  const worldOf = (obj: THREE.Object3D, localOffset?: THREE.Vector3) => {
    const v = localOffset ? localOffset.clone() : new THREE.Vector3(0, 0, 0);
    return v.applyMatrix4(obj.matrixWorld);
  };

  if (rig) {
    const h = rig.height || actorNode.heightMeters || 1.8;
    const calfLen = h * 0.48 * 0.48;
    const headBaseY = h * 0.31;
    const headR = h * 0.072;

    // Note: in clayBuilder, leftArm = makeArm(+1) (+X in local actor space, facing +Z = character's left!)
    //Wait: when character faces +Z (+Y up, +Z forward), +X is character's LEFT side (`+X = cross(+Y, +Z)`)!
    joints.l_shoulder = worldOf(rig.leftArm.shoulder);
    joints.l_elbow = worldOf(rig.leftArm.elbow);
    joints.l_wrist = worldOf(rig.leftArm.hand);

    joints.r_shoulder = worldOf(rig.rightArm.shoulder);
    joints.r_elbow = worldOf(rig.rightArm.elbow);
    joints.r_wrist = worldOf(rig.rightArm.hand);

    joints.l_hip = worldOf(rig.leftLeg.hip);
    joints.l_knee = worldOf(rig.leftLeg.knee);
    joints.l_ankle = worldOf(rig.leftLeg.knee, new THREE.Vector3(0, -calfLen, 0));

    joints.r_hip = worldOf(rig.rightLeg.hip);
    joints.r_knee = worldOf(rig.rightLeg.knee);
    joints.r_ankle = worldOf(rig.rightLeg.knee, new THREE.Vector3(0, -calfLen, 0));

    joints.neck = joints.l_shoulder
      .clone()
      .add(joints.r_shoulder)
      .multiplyScalar(0.5);

    if (rig.headPivot) {
      joints.nose = worldOf(
        rig.headPivot,
        new THREE.Vector3(0, headR * 1.05, headR * 0.92)
      );
      joints.l_eye = worldOf(
        rig.headPivot,
        new THREE.Vector3(headR * 0.36, headR * 1.22, headR * 0.82)
      );
      joints.r_eye = worldOf(
        rig.headPivot,
        new THREE.Vector3(-headR * 0.36, headR * 1.22, headR * 0.82)
      );
      joints.l_ear = worldOf(
        rig.headPivot,
        new THREE.Vector3(headR * 0.88, headR * 1.12, 0)
      );
      joints.r_ear = worldOf(
        rig.headPivot,
        new THREE.Vector3(-headR * 0.88, headR * 1.12, 0)
      );
    } else {
      joints.nose = worldOf(
        rig.spinePivot,
        new THREE.Vector3(0, headBaseY + headR * 1.05, headR * 0.9)
      );
      joints.l_eye = worldOf(
        rig.spinePivot,
        new THREE.Vector3(headR * 0.36, headBaseY + headR * 1.22, headR * 0.8)
      );
      joints.r_eye = worldOf(
        rig.spinePivot,
        new THREE.Vector3(-headR * 0.36, headBaseY + headR * 1.22, headR * 0.8)
      );
      joints.l_ear = worldOf(
        rig.spinePivot,
        new THREE.Vector3(headR * 0.88, headBaseY + headR * 1.12, 0)
      );
      joints.r_ear = worldOf(
        rig.spinePivot,
        new THREE.Vector3(-headR * 0.88, headBaseY + headR * 1.12, 0)
      );
    }

    const weaponTip = rig.weaponTipNode
      ? worldOf(rig.weaponTipNode)
      : worldOf(rig.rightArm.hand, new THREE.Vector3(0, 0, 0.35));

    return {
      actorId: actorNode.id,
      actorName: actorNode.name,
      joints,
      weaponTip,
    };
  }

  // Rigged .GLB Skeleton Bone Extraction (when `userData.sockets` or `THREE.Bone`s exist!)
  const glbSockets = actorGroup.userData?.sockets as
    | Record<string, THREE.Object3D | undefined>
    | undefined;
  if (glbSockets && (glbSockets.head || glbSockets.right_hand || glbSockets.pelvis)) {
    const findBone = (re: RegExp): THREE.Object3D | null => {
      let found: THREE.Object3D | null = null;
      actorGroup.traverse((ch) => {
        if (!found && ch.name && re.test(ch.name)) found = ch;
      });
      return found;
    };

    const h = actorNode.heightMeters || 1.78;
    const local = (lx: number, ly: number, lz: number) =>
      new THREE.Vector3(lx, ly, lz).applyMatrix4(actorGroup.matrixWorld);

    const headNode = glbSockets.head;
    const headPos = headNode ? worldOf(headNode) : local(0, h * 0.88, 0);
    joints.nose = headNode
      ? worldOf(headNode, new THREE.Vector3(0, 0.04, 0.08))
      : headPos.clone();
    joints.l_eye = headPos.clone().add(new THREE.Vector3(0.03, 0.05, 0.06));
    joints.r_eye = headPos.clone().add(new THREE.Vector3(-0.03, 0.05, 0.06));
    joints.l_ear = headPos.clone().add(new THREE.Vector3(0.07, 0.03, 0));
    joints.r_ear = headPos.clone().add(new THREE.Vector3(-0.07, 0.03, 0));

    const lSh = findBone(/left.?(shoulder|arm|upperarm)|arm.?l\b/i);
    const rSh = findBone(/right.?(shoulder|arm|upperarm)|arm.?r\b/i);
    const lEl = findBone(/left.?(forearm|elbow|lowerarm)|forearm.?l\b/i);
    const rEl = findBone(/right.?(forearm|elbow|lowerarm)|forearm.?r\b/i);
    const lHip = findBone(/left.?(upleg|thigh|hip)|thigh.?l\b/i);
    const rHip = findBone(/right.?(upleg|thigh|hip)|thigh.?r\b/i);
    const lKn = findBone(/left.?(leg|calf|knee|shin)|calf.?l\b/i);
    const rKn = findBone(/right.?(leg|calf|knee|shin)|calf.?r\b/i);

    joints.l_shoulder = lSh ? worldOf(lSh) : local(h * 0.11, h * 0.81, 0);
    joints.r_shoulder = rSh ? worldOf(rSh) : local(-h * 0.11, h * 0.81, 0);
    joints.neck = joints.l_shoulder.clone().add(joints.r_shoulder).multiplyScalar(0.5);
    joints.l_elbow = lEl ? worldOf(lEl) : local(h * 0.13, h * 0.65, 0.03);
    joints.r_elbow = rEl ? worldOf(rEl) : local(-h * 0.13, h * 0.65, 0.03);
    joints.l_wrist = glbSockets.left_hand
      ? worldOf(glbSockets.left_hand)
      : local(h * 0.13, h * 0.49, 0.06);
    joints.r_wrist = glbSockets.right_hand
      ? worldOf(glbSockets.right_hand)
      : local(-h * 0.13, h * 0.49, 0.06);

    const pel = glbSockets.pelvis ? worldOf(glbSockets.pelvis) : local(0, h * 0.5, 0);
    joints.l_hip = lHip ? worldOf(lHip) : pel.clone().add(new THREE.Vector3(0.09, 0, 0));
    joints.r_hip = rHip ? worldOf(rHip) : pel.clone().add(new THREE.Vector3(-0.09, 0, 0));
    joints.l_knee = lKn ? worldOf(lKn) : local(h * 0.065, h * 0.27, 0.01);
    joints.r_knee = rKn ? worldOf(rKn) : local(-h * 0.065, h * 0.27, 0.01);
    joints.l_ankle = glbSockets.left_foot
      ? worldOf(glbSockets.left_foot)
      : local(h * 0.065, h * 0.04, 0);
    joints.r_ankle = glbSockets.right_foot
      ? worldOf(glbSockets.right_foot)
      : local(-h * 0.065, h * 0.04, 0);

    return {
      actorId: actorNode.id,
      actorName: actorNode.name,
      joints,
      weaponTip: joints.r_wrist.clone(),
    };
  }

  // Fallback proportional 3D OpenPose skeleton for 2D Photo Cutout / Silhouette / static .GLB actors
  const h = actorNode.heightMeters || 1.78;
  const local = (lx: number, ly: number, lz: number) =>
    new THREE.Vector3(lx, ly, lz).applyMatrix4(actorGroup.matrixWorld);

  joints.nose = local(0, h * 0.91, h * 0.05);
  joints.l_eye = local(h * 0.025, h * 0.925, h * 0.045);
  joints.r_eye = local(-h * 0.025, h * 0.925, h * 0.045);
  joints.l_ear = local(h * 0.055, h * 0.915, 0);
  joints.r_ear = local(-h * 0.055, h * 0.915, 0);
  joints.neck = local(0, h * 0.82, 0);
  joints.l_shoulder = local(h * 0.11, h * 0.81, 0);
  joints.r_shoulder = local(-h * 0.11, h * 0.81, 0);
  joints.l_elbow = local(h * 0.13, h * 0.65, h * 0.03);
  joints.r_elbow = local(-h * 0.13, h * 0.65, h * 0.03);
  joints.l_wrist = local(h * 0.13, h * 0.49, h * 0.06);
  joints.r_wrist = local(-h * 0.13, h * 0.49, h * 0.06);
  joints.l_hip = local(h * 0.06, h * 0.5, 0);
  joints.r_hip = local(-h * 0.06, h * 0.5, 0);
  joints.l_knee = local(h * 0.065, h * 0.27, h * 0.01);
  joints.r_knee = local(-h * 0.065, h * 0.27, h * 0.01);
  joints.l_ankle = local(h * 0.065, h * 0.04, 0);
  joints.r_ankle = local(-h * 0.065, h * 0.04, 0);

  return {
    actorId: actorNode.id,
    actorName: actorNode.name,
    joints,
    weaponTip: joints.r_wrist.clone(),
  };
}

/**
 * Builds a reusable Three.js OpenPose 3D Skeleton Group containing colored joint spheres
 * and limb cylinders for all actors at the current frame.
 */
export function buildOpenPoseOverlayGroup(
  contentGroup: THREE.Group,
  actors: StageActorNode[]
): THREE.Group {
  const overlay = new THREE.Group();
  overlay.name = 'zion-openpose-skeleton-overlay';

  const sphereGeo = new THREE.SphereGeometry(0.032, 10, 10);
  const cylGeo = new THREE.CylinderGeometry(0.019, 0.019, 1.0, 8);
  const upVec = new THREE.Vector3(0, 1, 0);

  for (const actor of actors) {
    if (actor.visible === false) continue;
    const actorObj = contentGroup.children.find(
      (c) => c.userData?.nodeType === 'actor' && c.userData?.nodeId === actor.id
    );
    if (!actorObj || !actorObj.visible) continue;

    const { joints } = extractActorWorldKeypoints(actorObj, actor);

    // Limb cylinders
    for (const limb of OPENPOSE_LIMB_SPECS) {
      const a = joints[limb.from];
      const b = joints[limb.to];
      if (!a || !b) continue;
      const dist = a.distanceTo(b);
      if (dist < 1e-4) continue;

      const mat = new THREE.MeshBasicMaterial({ color: limb.hex });
      const mesh = new THREE.Mesh(cylGeo, mat);
      mesh.position.copy(a).add(b).multiplyScalar(0.5);
      mesh.scale.set(1, dist, 1);
      const dir = b.clone().sub(a).normalize();
      mesh.quaternion.setFromUnitVectors(upVec, dir);
      overlay.add(mesh);
    }

    // Joint spheres
    for (const [jointName, pos] of Object.entries(joints)) {
      const hex = OPENPOSE_JOINT_COLORS[jointName] || '#ffffff';
      const mat = new THREE.MeshBasicMaterial({ color: hex });
      const sp = new THREE.Mesh(sphereGeo, mat);
      sp.position.copy(pos);
      overlay.add(sp);
    }
  }

  return overlay;
}

export function disposeOpenPoseOverlayGroup(group: THREE.Group): void {
  const seenGeos = new Set<THREE.BufferGeometry>();
  group.traverse((child) => {
    if (child instanceof THREE.Mesh) {
      seenGeos.add(child.geometry);
      if (Array.isArray(child.material)) {
        child.material.forEach((m) => m.dispose());
      } else {
        child.material.dispose();
      }
    }
  });
  seenGeos.forEach((g) => g.dispose());
  group.clear();
}

export interface CameraFrameExtrinsicsRecord {
  frameIndex: number;
  timeSec: number;
  warpedTimeSec: number;
  position: [number, number, number];
  fovVerticalDeg: number;
  focalLengthMm: number;
  cameraToWorld4x4: number[]; // row-major 4x4 c2w matrix (CameraCtrl / Nerfstudio convention)
  worldToCamera4x4: number[]; // row-major 4x4 w2c extrinsics [R|t]
  intrinsics3x3: number[]; // row-major [fx, 0, cx, 0, fy, cy, 0, 0, 1]
  actorPointTracks2D: Array<{
    actorId: string;
    actorName: string;
    points: Record<
      string,
      { u: number; v: number; px: number; py: number; depthM: number; inFrame: boolean }
    >;
  }>;
}

/**
 * Computes exact per-frame camera matrices (`c2w`, `w2c`, `K`) + projected 2D point trajectories
 * for HappyWan CameraCtrl / Wan-Move / VACE & Seedance conditioning.
 */
export function captureCameraFrameExtrinsics(params: {
  frameIndex: number;
  timeSec: number;
  warpedTimeSec: number;
  camera: THREE.PerspectiveCamera;
  focalLengthMm: number;
  width: number;
  height: number;
  contentGroup: THREE.Group;
  actors: StageActorNode[];
}): CameraFrameExtrinsicsRecord {
  const {
    frameIndex,
    timeSec,
    warpedTimeSec,
    camera,
    focalLengthMm,
    width,
    height,
    contentGroup,
    actors,
  } = params;

  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();

  const toRowMajor = (m: THREE.Matrix4): number[] => {
    const e = m.elements; // Three.js stores column-major
    return [
      e[0], e[4], e[8], e[12],
      e[1], e[5], e[9], e[13],
      e[2], e[6], e[10], e[14],
      e[3], e[7], e[11], e[15],
    ].map((v) => Math.round(v * 100000) / 100000);
  };

  const fovRad = THREE.MathUtils.degToRad(camera.fov);
  const fy = (height * 0.5) / Math.tan(fovRad * 0.5);
  const fx = fy; // square pixels
  const cx = width * 0.5;
  const cy = height * 0.5;

  const intrinsics3x3 = [
    Math.round(fx * 1000) / 1000, 0, cx,
    0, Math.round(fy * 1000) / 1000, cy,
    0, 0, 1,
  ];

  const actorPointTracks2D: CameraFrameExtrinsicsRecord['actorPointTracks2D'] = [];
  const trackedKeys = ['nose', 'neck', 'l_wrist', 'r_wrist', 'l_ankle', 'r_ankle'];

  for (const actor of actors) {
    if (actor.visible === false) continue;
    const actorObj = contentGroup.children.find(
      (c) => c.userData?.nodeType === 'actor' && c.userData?.nodeId === actor.id
    );
    if (!actorObj || !actorObj.visible) continue;
    const kp = extractActorWorldKeypoints(actorObj, actor);
    const pts: Record<
      string,
      { u: number; v: number; px: number; py: number; depthM: number; inFrame: boolean }
    > = {};

    const h = actor.heightMeters || 1.8;
    const capsuleCenterWorld = new THREE.Vector3(0, h * 0.5, 0).applyMatrix4(
      actorObj.matrixWorld
    );
    const feetBaseWorld = new THREE.Vector3(0, 0, 0).applyMatrix4(
      actorObj.matrixWorld
    );

    const sampleMap: Record<string, THREE.Vector3 | undefined> = {
      center: capsuleCenterWorld,
      feet: feetBaseWorld,
      ...kp.joints,
      weapon_tip: kp.weaponTip,
    };

    for (const key of ['center', 'feet', ...trackedKeys, 'weapon_tip']) {
      const worldPt = sampleMap[key];
      if (!worldPt) continue;
      const viewPt = worldPt.clone().applyMatrix4(camera.matrixWorldInverse);
      const depthM = -viewPt.z;
      const ndc = worldPt.clone().project(camera);
      const u = (ndc.x + 1) * 0.5;
      const v = (1 - ndc.y) * 0.5; // top-left (0,0) image convention
      const inFrame =
        depthM > 0.05 && u >= 0 && u <= 1 && v >= 0 && v <= 1;
      pts[key] = {
        u: Math.round(u * 10000) / 10000,
        v: Math.round(v * 10000) / 10000,
        px: Math.round(u * width * 10) / 10,
        py: Math.round(v * height * 10) / 10,
        depthM: Math.round(depthM * 1000) / 1000,
        inFrame,
      };
    }

    actorPointTracks2D.push({
      actorId: actor.id,
      actorName: actor.name,
      points: pts,
    });
  }

  return {
    frameIndex,
    timeSec: Math.round(timeSec * 10000) / 10000,
    warpedTimeSec: Math.round(warpedTimeSec * 10000) / 10000,
    position: [
      Math.round(camera.position.x * 10000) / 10000,
      Math.round(camera.position.y * 10000) / 10000,
      Math.round(camera.position.z * 10000) / 10000,
    ],
    fovVerticalDeg: Math.round(camera.fov * 1000) / 1000,
    focalLengthMm: Math.round(focalLengthMm * 100) / 100,
    cameraToWorld4x4: toRowMajor(camera.matrixWorld),
    worldToCamera4x4: toRowMajor(camera.matrixWorldInverse),
    intrinsics3x3,
    actorPointTracks2D,
  };
}
