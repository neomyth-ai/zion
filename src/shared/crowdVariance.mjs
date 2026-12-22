/**
 * A0.3 — Seeded Crowd Timing Variance (Shared ESM between Three.js Stage, Server, and MCP Sequencer)
 *
 * Applies per-actor seeded reaction offsets (`offsetSec: [min, max]`) and speed variation (`speedPct`)
 * to `actionTrack` beat transitions and `motionPath` start delays & waypoint travel durations for grouped
 * actors (`actor.group`), while leaving hero actors (no `group`) untouched.
 */

export function hashCrowdGroupSeed(str) {
  let h = 2166136261 >>> 0;
  const s = String(str || 'crowd');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h % 2147483647 || 4242;
}

function splitMix32Float01(seedInt) {
  let z = (seedInt + 0x9e3779b9) | 0;
  z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) | 0;
  z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) | 0;
  z = (z ^ (z >>> 16)) >>> 0;
  return z / 4294967296; // [0, 1)
}

function buildSeededPermutation(n, seed) {
  const arr = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const r = splitMix32Float01(Math.imul(seed, 1315423911) + i * 2654435761);
    const j = Math.floor(r * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

/**
 * Maps stratified slot `0..groupSize-1` into `[origStart + minOffset, origStart + maxOffset]`
 * so that whenever the window spans at least `groupSize` frames at 24fps, no two actors start
 * their transition on the same discrete frame, while staying strictly inside `[minOffset, maxOffset]`.
 */
function computeDistinctFrameVariedStart(
  origStart,
  minOffset,
  maxOffset,
  slot,
  groupSize,
  subJitter01
) {
  const winStart = Math.max(0, origStart + minOffset);
  const winEnd = Math.max(winStart, origStart + maxOffset);
  if (groupSize <= 1 || winEnd - winStart <= 1e-6) {
    return winStart + (winEnd - winStart) * subJitter01;
  }

  const fps = 24;
  // Find all discrete 24fps frame ticks k/24 inside [winStart, winEnd) with room for a post-tick onset
  // so every assigned actor sits at 0.0 on frame k and has a full ~41ms frame of motion by frame k+1!
  const kFirst = Math.ceil(winStart * fps - 1e-7);
  const kLast = Math.floor(winEnd * fps - 1e-5);
  const validTicks = [];
  for (let k = kFirst; k <= kLast; k++) {
    const tickSec = k / fps;
    if (tickSec >= winStart - 1e-7 && tickSec <= winEnd - 0.0002) {
      validTicks.push(tickSec);
    }
  }

  if (validTicks.length >= groupSize) {
    const tIdx = Math.round(
      (slot * (validTicks.length - 1)) / Math.max(1, groupSize - 1)
    );
    const tickSec = validTicks[tIdx];
    const maxJit = Math.min(0.002, Math.max(0.0001, (winEnd - tickSec) * 0.8));
    return tickSec + maxJit * (0.15 + 0.8 * subJitter01);
  }

  const u = (slot + (0.15 + 0.7 * subJitter01)) / groupSize;
  return winStart + (winEnd - winStart) * u;
}

/**
 * Returns a shallow-cloned `actors` array where grouped actors have their deterministic
 * per-actor (`seed + actorIndex`) timing variance applied to `actionTrack` and `motionPath`.
 * Already-varied actors (`__crowdVariedApplied === true`) are not double-varied.
 */
export function applyCrowdVarianceToActors(actors, crowdVariance) {
  if (!Array.isArray(actors) || actors.length === 0) return actors || [];

  // Bucket actor indices by trimmed non-empty `group`
  const groupIndices = new Map();
  for (let idx = 0; idx < actors.length; idx++) {
    const a = actors[idx];
    if (!a || a.__crowdVariedApplied) continue;
    const grp = typeof a.group === 'string' ? a.group.trim() : '';
    if (!grp) continue;
    let list = groupIndices.get(grp);
    if (!list) {
      list = [];
      groupIndices.set(grp, list);
    }
    list.push(idx);
  }

  if (groupIndices.size === 0) return actors;

  const out = [...actors];
  const cvMap = crowdVariance && typeof crowdVariance === 'object' ? crowdVariance : {};

  for (const [groupName, memberGlobalIndices] of groupIndices.entries()) {
    const groupSize = memberGlobalIndices.length;
    const explicitCfg = cvMap[groupName];

    // Default applies when a group has 3+ actors OR when crowdVariance[groupName] is explicitly configured
    if (!explicitCfg && groupSize < 3) {
      continue;
    }

    const rawOffset = Array.isArray(explicitCfg?.offsetSec)
      ? explicitCfg.offsetSec
      : [0.1, 0.6];
    const minOffset = Number.isFinite(Number(rawOffset[0])) ? Number(rawOffset[0]) : 0.1;
    const maxOffset = Number.isFinite(Number(rawOffset[1]))
      ? Math.max(minOffset, Number(rawOffset[1]))
      : Math.max(minOffset, 0.6);
    const speedPct =
      explicitCfg?.speedPct !== undefined && Number.isFinite(Number(explicitCfg.speedPct))
        ? Math.max(0, Number(explicitCfg.speedPct))
        : 15;
    const seed =
      explicitCfg?.seed !== undefined && Number.isFinite(Number(explicitCfg.seed))
        ? Math.trunc(Number(explicitCfg.seed))
        : hashCrowdGroupSeed(groupName);

    // Exact lockstep reproduction when offset=[0,0] and speedPct=0
    if (minOffset === 0 && maxOffset === 0 && speedPct === 0) {
      continue;
    }

    const perm = buildSeededPermutation(groupSize, seed);

    for (let actorIndex = 0; actorIndex < groupSize; actorIndex++) {
      const globalIdx = memberGlobalIndices[actorIndex];
      const actor = actors[globalIdx];
      const actorSeed = (seed + actorIndex) | 0;

      // Stratified permutation slot + seeded sub-slot jitter keeps all actors within [minOffset, maxOffset]
      // in scrambled order without 24fps frame collisions!
      const slot = perm[actorIndex];
      const subJitter01 = splitMix32Float01(actorSeed * 2246822519 + 17);

      const uSpeedSigned = splitMix32Float01(actorSeed * 3266489917 + 7919) * 2 - 1; // [-1, +1)
      const speedMultiplier = Math.max(0.25, 1 + (speedPct / 100) * uSpeedSigned);
      const durationScale = 1 / speedMultiplier;

      let variedMotionPath = actor.motionPath;
      if (
        variedMotionPath &&
        Array.isArray(variedMotionPath.waypoints) &&
        variedMotionPath.waypoints.length > 0
      ) {
        const origDelay = Math.max(0, Number(variedMotionPath.startDelaySec) || 0);
        const variedDelay = computeDistinctFrameVariedStart(
          origDelay,
          minOffset,
          maxOffset,
          slot,
          groupSize,
          subJitter01
        );
        variedMotionPath = {
          ...variedMotionPath,
          startDelaySec: Math.max(0, Math.round(variedDelay * 100000) / 100000),
          waypoints: variedMotionPath.waypoints.map((wp) => ({
            ...wp,
            travelSec: Math.max(
              0.08,
              Math.round((wp.travelSec || 1.8) * durationScale * 100000) / 100000
            ),
          })),
        };
      }

      let variedActionTrack = actor.actionTrack;
      if (Array.isArray(variedActionTrack) && variedActionTrack.length > 0) {
        variedActionTrack = variedActionTrack.map((beat, beatIdx) => {
          const origBeatTime = Math.max(0, Number(beat.timeSec) || 0);
          const origTrans = Math.max(0.06, Number(beat.transitionSec ?? 0.34));
          const origStart = Math.max(0, origBeatTime - origTrans);
          const effectiveOrigTrans =
            origBeatTime > origStart ? origBeatTime - origStart : origTrans;

          const beatJitter01 = splitMix32Float01(
            actorSeed * 2246822519 + 17 + beatIdx * 997
          );
          const variedStart = computeDistinctFrameVariedStart(
            origStart,
            minOffset,
            maxOffset,
            slot,
            groupSize,
            beatJitter01
          );
          const variedTrans = Math.max(0.06, effectiveOrigTrans * durationScale);
          const variedBeatTime = variedStart + variedTrans;

          return {
            ...beat,
            timeSec: Math.round(variedBeatTime * 100000) / 100000,
            transitionSec: Math.round(variedTrans * 100000) / 100000,
          };
        });
      }

      out[globalIdx] = {
        ...actor,
        motionPath: variedMotionPath,
        actionTrack: variedActionTrack,
        __crowdVariedApplied: true,
      };
    }
  }

  return out;
}

function applyEaseSimple(u, ease = 'easeInOut') {
  const x = Math.max(0, Math.min(1, u));
  switch (ease) {
    case 'linear':
      return x;
    case 'easeIn':
      return x * x * x;
    case 'easeOut': {
      const inv = 1 - x;
      return 1 - inv * inv * inv;
    }
    case 'settle': {
      if (x <= 0) return 0;
      if (x >= 1) return 1;
      const peakU = 0.78;
      const peakVal = 1.036;
      if (x <= peakU) {
        const s = x / peakU;
        return peakVal * (s * s * s * (s * (s * 6 - 15) + 10));
      }
      const s = (x - peakU) / (1 - peakU);
      return peakVal - (peakVal - 1.0) * (s * s * s * (s * (s * 6 - 15) + 10));
    }
    case 'easeInOut':
    default:
      return x * x * x * (x * (x * 6 - 15) + 10);
  }
}

/**
 * Evaluates end-of-shot actor state at `shotDurationSec` using the varied crowd timing,
 * so `carryActorEndPositions` in `zion_choreograph_sequence` carries each grouped actor's
 * exact position, heading, pose, and face at the cut timestamp!
 */
export function advanceCarriedActorsWithVariance(liveActors, crowdVariance, shotDurationSec) {
  const variedActors = applyCrowdVarianceToActors(liveActors, crowdVariance);
  const tEnd = Math.max(0, Number(shotDurationSec) || 3.0);

  return liveActors.map((origActor, idx) => {
    const a = variedActors[idx] || origActor;
    let nextPos = [...origActor.position];
    let nextYaw = origActor.rotationY ?? 0;

    if (
      a.motionPath &&
      Array.isArray(a.motionPath.waypoints) &&
      a.motionPath.waypoints.length > 0
    ) {
      const mp = a.motionPath;
      const points = [origActor.position, ...mp.waypoints.map((w) => w.position)];
      let cursor = Math.max(0, mp.startDelaySec || 0);

      if (tEnd > cursor) {
        let settled = false;
        for (let i = 0; i < mp.waypoints.length; i++) {
          const wp = mp.waypoints[i];
          const trav = Math.max(0.08, wp.travelSec || 1.8);
          const stay = Math.max(0, wp.staySec || 0);
          const p0 = points[i];
          const p1 = points[i + 1];

          if (tEnd <= cursor + trav) {
            const u = applyEaseSimple((tEnd - cursor) / trav, mp.ease || 'easeInOut');
            nextPos = [
              Math.round((p0[0] + (p1[0] - p0[0]) * u) * 1000) / 1000,
              Math.round((p0[1] + (p1[1] - p0[1]) * u) * 1000) / 1000,
              Math.round((p0[2] + (p1[2] - p0[2]) * u) * 1000) / 1000,
            ];
            const dx = p1[0] - p0[0];
            const dz = p1[2] - p0[2];
            if (mp.autoFaceDirection !== false && Math.hypot(dx, dz) > 0.05) {
              nextYaw = Math.round(((Math.atan2(dx, dz) * 180) / Math.PI) * 10) / 10;
            }
            settled = true;
            break;
          }
          cursor += trav;

          if (stay > 0 && tEnd <= cursor + stay) {
            nextPos = [...p1];
            const dx = p1[0] - p0[0];
            const dz = p1[2] - p0[2];
            if (mp.autoFaceDirection !== false && Math.hypot(dx, dz) > 0.05) {
              nextYaw = Math.round(((Math.atan2(dx, dz) * 180) / Math.PI) * 10) / 10;
            }
            settled = true;
            break;
          }
          cursor += stay;
        }

        if (!settled) {
          const lastWp = mp.waypoints[mp.waypoints.length - 1];
          const prevPt = points[points.length - 2];
          nextPos = [...lastWp.position];
          const dx = lastWp.position[0] - prevPt[0];
          const dz = lastWp.position[2] - prevPt[2];
          if (mp.autoFaceDirection !== false && Math.hypot(dx, dz) > 0.05) {
            nextYaw = Math.round(((Math.atan2(dx, dz) * 180) / Math.PI) * 10) / 10;
          }
        }
      }
    }

    if (Array.isArray(a.transformTrack) && a.transformTrack.length > 0) {
      const sortedTf = [...a.transformTrack].sort((x, y) => x.timeSec - y.timeSec);
      for (const kf of sortedTf) {
        if (kf.timeSec > tEnd) break;
        if (Array.isArray(kf.position) && kf.position.length >= 3) {
          nextPos = [...kf.position];
        }
        if (Array.isArray(kf.rotation) && kf.rotation.length >= 3) {
          nextYaw = kf.rotation[1];
        }
      }
    }

    let nextPose = origActor.pose || 'standing';
    let nextFace = origActor.face;
    if (Array.isArray(a.actionTrack) && a.actionTrack.length > 0) {
      const sorted = [...a.actionTrack].sort((x, y) => x.timeSec - y.timeSec);
      for (const beat of sorted) {
        const trans = Math.max(0.06, beat.transitionSec ?? 0.34);
        const midBeat = beat.timeSec - trans * 0.5;
        if (tEnd < midBeat) break;
        if (beat.pose) nextPose = beat.pose;
        if (beat.facingYawDeg !== undefined) nextYaw = beat.facingYawDeg;
        if (beat.face) nextFace = { ...(nextFace || {}), ...beat.face };
      }
    }

    return {
      ...origActor,
      position: nextPos,
      rotationY: nextYaw,
      pose: nextPose,
      ...(nextFace ? { face: nextFace } : {}),
    };
  });
}
