import * as THREE from 'three';
import type { CameraKeyframe, StageActorNode } from '../types/stage';
import { sampleActorMotionCurvePoints } from './actorMotion';
import { sampleChoreographyCurvePoints } from './choreography';
import { getActorFocusPoint } from './clayBuilder';

export function createNormalizedDepthMaterial(
  nearDist = 0.45,
  farDist = 22.0
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uNear: { value: nearDist },
      uFar: { value: farDist },
    },
    vertexShader: `
      varying float vViewZ;
      void main() {
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        vViewZ = -mvPosition.z;
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: `
      uniform float uNear;
      uniform float uFar;
      varying float vViewZ;
      void main() {
        // Normalized inverse-tinted linear depth: foreground = crisp white (1.0), far stage = deep dark (0.04)
        float norm = clamp((vViewZ - uNear) / max(0.001, (uFar - uNear)), 0.0, 1.0);
        // Gentle perceptual curve so mid-ground characters & pillars retain strong separation for Wan/Seedance
        float d = pow(1.0 - norm, 1.35);
        float outVal = mix(0.04, 1.0, d);
        gl_FragColor = vec4(vec3(outVal), 1.0);
      }
    `,
  });
}

function makeFrustumWireframe(colorHex: string, scale = 1.0): THREE.LineSegments {
  const w = 0.22 * scale;
  const h = 0.14 * scale;
  const z = -0.38 * scale;

  const pts = [
    // Pyramid rays from nodal point (0,0,0) to image plane (-Z)
    0, 0, 0, -w, -h, z,
    0, 0, 0, w, -h, z,
    0, 0, 0, w, h, z,
    0, 0, 0, -w, h, z,
    // Image plane rectangle
    -w, -h, z, w, -h, z,
    w, -h, z, w, h, z,
    w, h, z, -w, h, z,
    -w, h, z, -w, -h, z,
    // Up-direction triangle hat above top edge so Dutch roll is visible in 3D
    -w * 0.45, h, z, 0, h * 1.45, z,
    0, h * 1.45, z, w * 0.45, h, z,
  ];

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  const mat = new THREE.LineBasicMaterial({
    color: colorHex,
    transparent: true,
    opacity: 0.9,
  });
  return new THREE.LineSegments(geo, mat);
}

export function buildChoreographyPathGroup(
  keyframes: CameraKeyframe[],
  actors: StageActorNode[],
  selectedKeyframeId: string | null
): THREE.Group {
  const group = new THREE.Group();
  group.name = 'zion-choreography-gizmos';

  // 0. v2 Actor Floor Blocking Paths (A -> B -> C) with directional chevrons & waypoint discs
  for (const actor of actors) {
    const mp = actor.motionPath;
    if (!mp || !mp.waypoints || mp.waypoints.length === 0) continue;

    const sampledActorPts = sampleActorMotionCurvePoints(actor, 20).map(
      (p) => new THREE.Vector3(p.x, p.y + 0.035, p.z)
    );
    if (sampledActorPts.length >= 2) {
      const actorCurve = new THREE.CatmullRomCurve3(
        sampledActorPts,
        false,
        'centripetal',
        0.5
      );
      const actorTube = new THREE.Mesh(
        new THREE.TubeGeometry(actorCurve, 64, 0.018, 6, false),
        new THREE.MeshBasicMaterial({
          color: '#10b981',
          transparent: true,
          opacity: 0.85,
        })
      );
      group.add(actorTube);

      // Directional arrow cone near 65% along path
      const midPt = actorCurve.getPoint(0.65);
      const midTan = actorCurve.getTangent(0.65);
      const arrowCone = new THREE.Mesh(
        new THREE.ConeGeometry(0.065, 0.18, 10),
        new THREE.MeshBasicMaterial({ color: '#34d399' })
      );
      arrowCone.position.copy(midPt);
      arrowCone.quaternion.setFromUnitVectors(
        new THREE.Vector3(0, 1, 0),
        midTan.normalize()
      );
      group.add(arrowCone);
    }

    // Waypoint target floor rings (B, C, ...)
    mp.waypoints.forEach((wp) => {
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(0.14, 0.21, 22),
        new THREE.MeshBasicMaterial({
          color: '#10b981',
          side: THREE.DoubleSide,
          transparent: true,
          opacity: 0.9,
        })
      );
      ring.rotation.x = -Math.PI / 2;
      ring.position.set(wp.position[0], wp.position[1] + 0.025, wp.position[2]);
      group.add(ring);

      const pin = new THREE.Mesh(
        new THREE.SphereGeometry(0.055, 10, 10),
        new THREE.MeshBasicMaterial({ color: '#6ee7b7' })
      );
      pin.position.set(wp.position[0], wp.position[1] + 0.06, wp.position[2]);
      group.add(pin);
    });
  }

  if (keyframes.length === 0) return group;

  // 1. 3D Spline Curve Tube + Line
  if (keyframes.length >= 2) {
    const sampled = sampleChoreographyCurvePoints(keyframes, 96);
    if (sampled.length >= 2) {
      const curve = new THREE.CatmullRomCurve3(sampled, false, 'centripetal', 0.5);
      const tubeGeo = new THREE.TubeGeometry(curve, 96, 0.024, 8, false);
      const tubeMat = new THREE.MeshBasicMaterial({
        color: '#eab308',
        transparent: true,
        opacity: 0.85,
      });
      group.add(new THREE.Mesh(tubeGeo, tubeMat));
    }
  }

  // 2. Keyframe Node Markers & Camera Frustums
  keyframes.forEach((kf) => {
    const isSel = kf.id === selectedKeyframeId;
    const isHold = kf.staySec > 0.001;
    const color = isSel ? '#fde047' : isHold ? '#22c55e' : '#38bdf8';

    const nodeGroup = new THREE.Group();
    nodeGroup.position.set(...kf.position);

    // Resolve orientation so frustum points exactly where the mark aims
    let yaw = kf.yaw;
    let pitch = kf.pitch;
    if (kf.targetActorId) {
      const actor = actors.find((a) => a.id === kf.targetActorId);
      if (actor) {
        const focus = getActorFocusPoint(actor);
        const diff = focus.sub(nodeGroup.position);
        const horiz = Math.max(0.001, Math.hypot(diff.x, diff.z));
        yaw =
          THREE.MathUtils.radToDeg(Math.atan2(-diff.x, -diff.z)) +
          (kf.framingOffsetYaw || 0);
        pitch =
          THREE.MathUtils.radToDeg(Math.atan2(diff.y, horiz)) +
          (kf.framingOffsetPitch || 0);
      }
    }

    nodeGroup.rotation.set(
      THREE.MathUtils.degToRad(pitch),
      THREE.MathUtils.degToRad(yaw),
      THREE.MathUtils.degToRad(kf.roll),
      'YXZ'
    );

    const dot = new THREE.Mesh(
      new THREE.SphereGeometry(isSel ? 0.09 : 0.065, 14, 14),
      new THREE.MeshBasicMaterial({ color })
    );
    nodeGroup.add(dot);
    nodeGroup.add(makeFrustumWireframe(color, isSel ? 1.25 : 0.95));

    // Vertical drop-line to ground y=0 so operator reads camera boom height immediately
    const groundDropH = Math.max(0, kf.position[1]);
    if (groundDropH > 0.05) {
      const dropGeo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(...kf.position),
        new THREE.Vector3(kf.position[0], 0.01, kf.position[2]),
      ]);
      const dropLine = new THREE.Line(
        dropGeo,
        new THREE.LineBasicMaterial({
          color,
          transparent: true,
          opacity: 0.32,
        })
      );
      group.add(dropLine);
    }

    group.add(nodeGroup);
  });

  return group;
}

/**
 * 3D Cinema Camera Avatar shown in third-person Director Overlook mode so the director
 * watches the virtual ARRI/RED camera move, hold, bank, and crane along the 3D path.
 */
export function buildLiveShotCameraAvatar(): THREE.Group {
  const avatar = new THREE.Group();
  avatar.name = 'zion-shot-cam-avatar';

  const bodyMat = new THREE.MeshStandardMaterial({
    color: '#1e2433',
    roughness: 0.45,
    metalness: 0.35,
  });
  const accentMat = new THREE.MeshBasicMaterial({ color: '#facc15' });

  const body = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.2, 0.32), bodyMat);
  body.position.z = 0.14;
  avatar.add(body);

  const matteBox = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.18, 0.1), accentMat);
  matteBox.position.z = -0.06;
  avatar.add(matteBox);

  // Dual film magazine reels silhouette on top
  const mag1 = new THREE.Mesh(
    new THREE.CylinderGeometry(0.085, 0.085, 0.06, 16),
    bodyMat
  );
  mag1.rotation.z = Math.PI / 2;
  mag1.position.set(0, 0.16, 0.08);
  const mag2 = mag1.clone();
  mag2.position.set(0, 0.16, 0.24);
  avatar.add(mag1, mag2);

  avatar.add(makeFrustumWireframe('#facc15', 1.8));
  return avatar;
}
