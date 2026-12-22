# ZION 4.0 — Complete System Architecture, Feature Encyclopedia & AI Director Specification

> **Purpose of this Document:** Complete reference of every feature, UI workflow, 3D engine capability, coordinate rule, render pass, project-management system, and MCP tool built into **Zion 4.0**.

---

## 1. Executive Overview — What Zion Is
**Zion 4.0** is a commercial-grade **3D Cinema Camera, Environment, Previz & Multi-Pass AI Video Control Studio** running locally on macOS Apple Silicon (`http://127.0.0.1:5179`, Metal WebGL + FFmpeg, `0` cloud credits).

It bridges two workflows in one unified application:
1. **Human Filmmaker / DP Mode:** Operate a physical cinema camera in 3D space like a AAA game (`WASD` + mouse look + focal wheel + Dutch roll + 6 stabilization rigs), convert 2D location/character reference art into 3D stages, keyframe `Hold → Travel → Stay` shots, and manage multi-episode productions in an Adobe/Frame.io-grade Production Hub.
2. **Autonomous AI Director Mode (Claude MCP & CLI):** Claude connects directly via **11 native `zion_*` MCP tools** (or `cli/zion.mjs`) to build up to `320m+` 3D sets, animate any prop/door/slab, attach weapons/crowns to character bones, direct rigged `.glb` or expressive creature/human actors (with muzzles, tails, 3D facial expressions, turn-on-the-spot, and 2-bone arm IK), pull optical rack-focus bokeh, visually inspect inline frames & whole-scene contact sheets, audit 3D raycast framing & 180° continuity, incrementally re-render saved shot lists, and export self-contained **HappyWan** and **Seedance** control bundles.

---

## 2. Native macOS App, Server & Headless GPU Architecture
- **Native macOS Application (`/Applications/Zion.app` & `Zion-2.0-macOS.dmg`):**
  - Compiled native Apple Silicon Cocoa + `WKWebView` binary (`swiftc -O`), ad-hoc signed for macOS Gatekeeper.
  - Custom vector branding icons: **White/Cream "Z"** (`AppIcon-Production.icns`) for Production builds and **Dark/Orange "Z"** (`AppIcon-Test.icns`) for Test environment builds.
- **Live Dual-Sync Engine (UI Window + Automatic Headless Metal GPU Worker):**
  - Any open Zion app window or browser tab connects via Server-Sent Events (`/api/agent/events`) and reflects Claude's 3D set, lighting, character, and camera changes live in real time.
  - If **no** Zion window is open, the backend automatically launches an isolated Headless Chrome Metal WebGL GPU worker (`zion-headless-webgl-<pid>-<timestamp>`) on demand so Claude can render snapshots, contact sheets, and MP4 packs autonomously without human intervention.
- **Deterministic Offline Frame-Stepping FFmpeg Video Encoder:**
  - Exports do **not** use real-time screen recording (which drops frames). Instead, Zion steps the 3D WebGL timeline deterministically frame-by-frame at exact `dt = 1 / fps` (`24 fps` or `30 fps`, `720p` or `1080p`), evaluates all shaders/mixers/physics at `tSec`, and pipes raw frames directly into FFmpeg (`libx264`, `yuv420p`, `crf 18`, `-movflags +faststart`).

---

## 3. Commercial UI & Studio Project Management System

### 3.1 Production Hub Screen (`ProjectHubScreen.tsx`)
The app launches into an Adobe / Frame.io-inspired **Production Hub** before entering the 3D Stage:
- **3 Quick-Start Production Templates:**
  1. **Episodic Series (`microdrama`):** Defaults to `9:16` vertical, pre-scaffolds `01_Locations_&_Cast/`, `02_Episodes/Episode 01/` (with `NOT GOOD/`), and `03_Exports/`.
  2. **Film & Commercial (`film`):** Defaults to `16:9` or `2.39:1` scope, pre-scaffolds `01_Locations_&_Cast/`, `02_Scenes/Scene 01/` (with `NOT GOOD/`), and `03_Animatics/`.
  3. **Custom Production (`blank`):** Any aspect ratio, freeform folder tree.
- **Production Cards & Management Controls:**
  - Switch between **Poster Grid View** (with latest take thumbnail, aspect badge, shot/select counters, active bin, and relative timestamp) and **Compact List View**.
  - Live search filter across production titles and descriptions.
  - **Edit Production Details (`✎`):** Modal on every card/row to edit project title, logline/description, default aspect ratio (`9:16`, `16:9`, `2.39:1`), and template type (`update_project`).
  - **Delete Production (`🗑`):** Confirmation modal to permanently remove test/unused productions (`delete_project`).
  - **Auto-Enter 3D Studio on Agent Activity:** Whenever Claude calls an MCP stage/camera tool, Zion automatically transitions out of the Project Hub into the live 3D Studio viewport.

### 3.2 Hierarchical Episode Bins, Asset Vault & `NOT GOOD` Quarantine (`ProjectExplorerModal.tsx`)
- **Arbitrary Nested Folder Tree:** Create unlimited nested folders (e.g., `Project → 02_Episodes → Episode 04 → Scene 02 — P08 Hall → Pickups`), each optionally auto-creating a `./NOT GOOD/` outtake bin.
- **Reusable Show Vault (`01_Locations_&_Cast/`):** Save show-level location plates, character reference images, and `.glb` models once; load them into any episode with one click, and auto-bundle them into HappyWan clip `references/`.
- **Non-Destructive Take Curation:**
  - **Approve / Mark Select (`approve`):** Tags the take as an approved Select in project metadata.
  - **Reject to `NOT GOOD` (`unapprove_to_not_good`):** Moves the rejected MP4 **and all matching pass MP4s + `.png`/`.json`/`.txt` sidecars** into `./NOT GOOD/` (never deletes media).
  - **Move / Rename (`move`, `rename`):** Relocates or renames a take and all of its paired control-pack sidecars atomically.

---

## 4. World Coordinate Law & Epic `320m+` Spatial Scale
- **Units:** Metric meters (`1.0 = 1 meter`). Ground floor plane is `y = 0`.
- **Axes:** Right-handed `Y`-up.
  - A camera at `+Z` looking toward `-Z` has `yaw = 0°`, `pitch = 0°`, `roll = 0°`.
  - `+X` is camera-right (when looking toward `-Z`), `+Y` is straight up.
- **Actor Facing (`rotationY` / `facingYawDeg` in degrees):**
  - `0°` faces `+Z` (toward a default front camera at `+Z`)
  - `90°` faces `+X` · `-90°` faces `-X` · `180°` faces `-Z`
- **Aspect Ratio Gates (`aspectRatio`):**
  - `'9:16'` → `720×1280` (`720p`) / `1080×1920` (`1080p`) vertical micro-drama
  - `'16:9'` → `1280×720` (`720p`) / `1920×1080` (`1080p`) widescreen HD
  - `'2.39:1'` → `1280×536` (`720p`) / `1920×804` (`1080p`) anamorphic scope
- **Epic `118m`–`320m+` Set Architecture:**
  - `320m × 320m` ground floor grid + `850m` camera far clip plane.
  - **Auto-Fitting `4096×4096` Shadow Frustum:** Computes live 3D stage bounds (`computeStageSpatialBounds`) and expands directional shadow coverage dynamically up to `±165m` (`330m` span — eliminating the old `32m` shadow box).
  - **Adaptive Scene-Bounds `depth` Pass:** Dynamically fits `uNear` and `uFar` to the occupied 3D stage (up to `320m+`, or manual `atmosphere.depthNearM` / `depthFarM` — eliminating the old `22m` depth cutoff).

---

## 5. 3D Environment Construction, 18 Primitives, VFX & Working Mirrors

### 5.1 Three Combinable Ways to Build a Set
1. **5 Built-In 3D Stage Presets (`presetId`):**
   - `'courtyard'` (Temple Colonnade Courtyard) · `'dialogue_room'` (Intimate Interior Room) · `'urban_alley'` (Narrow Corridor / Alley) · `'cliff_overlook'` (Exterior Cliff Vista) · `'soundstage'` (Clean Empty Volume).
2. **2D Location Reference Image → Walkable 3D Stage (`Photo-to-3D` & `Auto-CV`):**
   - Upload or pass `locationImagePath` (`.jpg`, `.png`, `.webp`).
   - **Ghost-Match 3D Relief Dome (`lookMode: "photo" | "clay"`):** Ray-unprojects the 2D photograph onto a displaced 3D hemisphere + perspective-matched floor (`depthStrength: 0.2..2.0`, `horizonRatio`, `refFocalMm`) so camera moves generate real 3D parallax against the actual location art.
   - **Modular Clay Topology Extraction:** Converts image depth/lines into modular 3D geometry (`room`, `colonnade`, `corridor`, `exterior`).
3. **Custom Modular 3D Architecture & Props (`props` — 18 `PrimitiveKind`s):**
   - **Bottom-Origin Primitives (`y = 0` sits directly on floor):**
     `wall`, `pillar`, `stairs`, `arch`, `table`, `chair`, `lamp`, `cylinder`, `cone`, `ramp`, `glb`, `fire`, `lava`, `mirror`
   - **Center-Origin Primitives (`y = scaleY / 2` sits on floor):**
     `box`, `rock`, `sphere`, `smoke_volume`
   - Every prop supports `position: [x,y,z]`, 3-axis `rotation: [rx,ry,rz]` (degrees), `scale: [sx,sy,sz]`, `color`/`tint`, `emissiveColor`, `emissiveIntensity`, `opacity`, `visible`, `materialMode: 'clay' | 'original' | 'emissive'`, `transformTrack`, and `attachTo`.

### 5.2 Deterministic Shader VFX & Real Planar Mirrors
- **`fire`:** Multi-plane animated procedural GLSL flame shader + glowing ember coal bed + automatic flickering warm point light (`uTime = tSec`, 100% deterministic in offline frame-stepped exports).
- **`lava`:** Animated displaced GLSL magma surface (dark basalt crust → deep volcanic crimson → molten orange → thin incandescent gold veins) + automatic under-glow point light.
- **`smoke_volume`:** Translucent drifting 3D fog/mist volume with soft Fresnel & boundary falloff so characters remain clearly visible through the haze.
- **`mirror`:** Real working planar mirror built on Three.js `Reflector` — reflects actors, flying weapons, fire, lava, and architecture live from the active camera angle.
- **Control-Pass Purity Guarantee:** During `depth`, `skeleton`, `lineart`, and `normal` render passes, `updateVfxAndMirrorsForPass` automatically hides translucent `fire` and `smoke_volume` meshes and disables recursive mirror reflection so control maps contain zero visual noise.

---

## 6. Object Animation (`transformTrack`) & Body-Part Attachment (`attachTo`)

### 6.1 Keyframed 6-DOF Movement for Any Object (`transformTrack`)
Every prop (doors, rolling stone slabs, darts, falling rocks, platforms) **and** every actor supports `transformTrack: ObjectTransformKeyframe[]`:
- `timeSec`: Timestamp in seconds.
- `position`: `[x, y, z]` meters.
- `rotation`: Continuous 3-axis Euler degrees `[pitchX, yawY, rollZ]` — interpolated directly in unwrapped degrees (`YXZ` order) so `[90, 0, 0] → [90, 0, -720]` smoothly rolls a stone slab two full revolutions without quaternion shortest-arc flipping!
- `scale`: `[sx, sy, sz]`.
- `visible`: `true | false` step show/hide toggle at `timeSec` (e.g. spawn darts at `0.8s`, hide shattered door at `1.4s`).
- `ease`: `'easeInOut' | 'easeOut' | 'easeIn' | 'linear' | 'whip'`.

### 6.2 One-Command Body-Part Attachment (`attachTo`)
Any prop, weapon, crown, `.glb`, actor, or custom light can attach to any actor or prop socket via `attachTo`:
- `targetId`: ID of the parent actor (or prop when `targetType: "prop"`).
- `bone`: Any of **14 built-in anatomical sockets**:
  `'eyes' | 'head' | 'crown' | 'mouth' | 'chest' | 'spine' | 'pelvis' | 'left_hand' | 'right_hand' | 'weapon_tip' | 'left_foot' | 'right_foot' | 'feet' | 'tail_tip'`
  *(For imported rigged `.glb` models, `bone` also fuzzy-matches any `THREE.Bone` name in the skeleton, e.g. `"MixamorigRightHand"` or `"Hand_R"`!)*
- `offsetPosition`: `[x, y, z]` local meters relative to the bone socket (`crown` sits flush on the skull's brow circlet line).
- `offsetRotation`: `[rx, ry, rz]` local degrees relative to the bone socket.
- **`attachAtSec` & `detachAtSec` (Dynamic Pickups, Throws & Drops):**
  - Example: Attach a warrior's `mace` to `right_hand` with `detachAtSec: 1.05`, then give the `mace` a `transformTrack` starting at `timeSec: 1.05` — the weapon rides the warrior's swinging hand during the wind-up and launches smoothly across the hall at `1.05s`!

---

## 7. Characters: Rigged `.glb`s, Creature Morphology, 3D Faces, 20 Poses, Turn-on-Spot & Arm IK

### 7.1 Four Character Render Modes (`renderMode`)
1. **`mannequin`:** Articulated 3D anatomical rig (pelvis, spine, chest, neck/head, 3D facial rig, shoulders, elbows, wrists, hips, knees, ankles, optional creature muzzle/tail/ears/horns/crown).
2. **`glb`:** Imported 3D `.glb` / `.gltf` character or creature:
   - Cloned via `SkeletonUtils.clone` so `THREE.SkinnedMesh` bone weights stay 100% intact.
   - `materialMode: "original"` (default) preserves full PBR textures, colors, metallic/roughness maps, and alpha materials (set `materialMode: "clay"` only when flat previz clay is desired).
   - **Deterministic `AnimationMixer` Playback:** Play embedded `.glb` animation clips via `animationClip` (`"*"` plays the first clip, or substring match like `"Kick"`, `"Throw"`, `"Run"`), `animationSpeed`, `animationLoop`, or a multi-clip crossfaded sequence via `clipTrack: [{ timeSec, clip, speed, loop, clipOffsetSec, crossfadeSec }]`.
   - Real `.glb` skeleton bones are auto-mapped into the 3D OpenPose `skeleton` render pass!
3. **`cutout`:** Alpha-masked 2D character reference image plane at true metric height (`billboardToCamera` option).
4. **`silhouette`:** Extruded 3D sculpted clay figurine generated from a 2D character image.

### 7.2 Archetypes, Proportions & Creature / Royal `morphology`
- **4 Base Archetypes:** `'hero'` (`1.80m`), `'costar'` (`1.70m`), `'guard'` (`1.96m`), `'youth'` (`1.32m`), overridable to any custom `heightMeters` and `widthScaleOverride`.
- **`morphology` Extensions (Creature & Royal Archetypes):**
  - `muzzle`: `true` or `0.0..2.0` (sculpted 3D simian/beast snout & articulated lower jaw).
  - `tail`: `true` or `{ lengthM, curl, wagAmpDeg, wagSpeedHz }` (5-segment curved, dynamically swaying tail with a trackable/attachable `tail_tip` socket).
  - `ears`: `'human' | 'simian' | 'pointed'`.
  - `horns`: `true` (curved temple horns).
  - `crown`: `true` (golden royal circlet + spire).

### 7.3 Expressive 3D Facial Rig (`face` — Static & Timed in `actionTrack`)
Designed specifically for close-ups and reaction shots (`face` on actor base state or per-beat inside `actionTrack`, smoothly C2-blended):
- `eyelids`: `0.0` (wide open / shock) → `0.22` (relaxed neutral) → `0.65` (narrowed glare) → `1.0` (closed / blink).
- `eyeYawDeg` (`-35°..+35°`) & `eyePitchDeg` (`-25°..+25°`): Local 3D eyeball/pupil look direction.
- `brows`: `'neutral' | 'angry' | 'sad_worried' | 'surprised' | 'determined' | 'raised_left'` (plus explicit `browAngleDeg` and `browLift`).
- `mouthOpen`: `0.0` (closed) → `0.35` (dialogue) → `0.9` (full roar / scream / gasp via hinged 3D jaw + dark oral cavity).
- `mouthCurve`: `-1.0` (frown/scowl) → `0.0` (neutral) → `+1.0` (smirk/smile).

### 7.4 All 20 Full-Body Poses & Built-In Hand Props
- **Locomotion & Base (7):** `standing`, `walking`, `running`, `seated`, `action`, `kneeling`, `looking_up`
- **Combat & Acting (7):** `draw_weapon`, `strike_lunge`, `defend_block`, `recoil_hit`, `point_forward`, `crouch_stealth`, `hands_raised`
- **Stunts, Throws, Falls & Roars (6):** `kick`, `throw`, `fall_back`, `fall_prone`, `leap_airborne`, `roar_chant`
- **Built-in Hand Props (`prop`):** `'none' | 'staff' | 'sword' | 'shield' | 'torch'` (exposes `weapon_tip` socket).

### 7.5 Locomotion (`motionPath`), Turn-on-the-Spot & 2-Bone Arm IK (`actionTrack`)
- **`motionPath` (`A → B → C` Walk/Sprint):** `{ startDelaySec, ease, autoFaceDirection, gait: "walk" | "run", waypoints: [{ position: [x,y,z], travelSec, staySec }] }` with procedural stride & arm-swing cycles.
- **Turn on the Spot (No Walk Circles Needed):** Inside any `actionTrack` beat, set `facingYawDeg` (exact world heading) or `turnToActorId` (auto-computes yaw toward target actor). The actor rotates smoothly in place with a subtle procedural foot-plant weight shift.
- **2-Bone Analytical Arm IK (`leftHandTarget` / `rightHandTarget`):** Aim or reach either hand toward `{ worldPoint: [x,y,z] }`, `{ targetActorId, targetBone, offset }` (also accepts `targetId`), or `{ targetPropId, offset }` with blend `weight: 0..1` (solves exact shoulder quaternion + elbow law-of-cosines flexion).

---

## 8. Custom Placeable Lights, P08 Darkness & Scene Atmosphere
- **6 Lighting Presets (`lighting`):** `'daylight' | 'golden' | 'moonlight' | 'studio' | 'pitch_dark' | 'custom'`.
  - **`pitch_dark`:** Zeros out default sky/sun illumination (`ambientIntensity: 0.04`, `keyLightIntensity: 0`, near-black `#040508` void) so scenes like P08 are lit strictly by your placed practical/dramatic lights.
- **Custom 3D Lights (`lights: StageLightNode[]`):**
  - `kind`/`type`: `'point' | 'spot' | 'directional'`.
  - `position`, `targetPosition`, `targetActorId`, or `attachTo` (parent a light directly to an actor's torch or moving prop!).
  - `color` (hex), `intensity` (`0..100+`), `distance` (attenuation meters), `decay`, `angleDeg` (spot cone), `penumbra` (`0..1`), `castShadow: boolean`.
  - `flicker`: `0.0..1.0` deterministic multi-sine organic fire/torch flicker.
  - **`intensityTrack`:** Keyframe `[{ timeSec, intensity, color, position, targetPosition, visible, ease }]` to fade lights up from black, pulse explosions, shift color temperature, or sweep spotlights over time.
- **Atmosphere & Depth Fog (`atmosphere`):**
  - `backgroundColor`, `ambientSkyColor`, `ambientGroundColor`, `ambientIntensity`, `keyLightIntensity`, `keyLightColor`, `keyLightPosition`, `rimLightIntensity`, `exposure`.
  - `fogMode`: `'preset' | 'none' | 'exp2' | 'linear'` with `fogColor`, `fogDensity`, `fogNearM`, `fogFarM`.

---

## 9. Cinema Camera Choreography, Optical Focus Pulls, Rigs & Dynamics

### 9.1 Zero-Jerk C2 Spline Choreography (`Hold → Travel → Stay`)
- Every camera keyframe defines `position`, `yaw`, `pitch`, `roll`, `focalLengthMm` (`14mm`–`200mm`), `targetActorId`, `aimBone` (any of the 14 sockets), `aimWorldPoint`, `staySec`, `travelSec`, `ease`, `apertureFStop`, `focusDistanceM`, `focusTargetActorId`, and `focusAimBone`.
- Spatial paths use **centripetal Catmull-Rom splines** paired with **quintic C2 smootherstep** (`6t^5 - 15t^4 + 10t^3`) so velocity and acceleration are both `0.0` at every `Hold ↔ Travel` boundary (zero camera jerk).
- Changing `targetActorId` or `aimBone` across keyframes smoothly interpolates the 3D world look-at point (e.g. tilting from `feet` → `weapon_tip` → `eyes` → `crown` with zero angular snap).

### 9.2 Optical Aperture & Rack-Focus Bokeh (`dofBokehPass.ts`)
- Set `apertureFStop` (e.g. `1.4`, `1.8`, `2.8`, `5.6`; `>= 11` or omitted = deep sharp focus) and either `focusDistanceM` (meters) or `focusTargetActorId` + `focusAimBone` (auto-tracks exact distance to that bone!).
- Smoothly interpolates `apertureFStop` and `focusDistanceM` between marks to execute true **rack-focus pulls** rendered through a physical thin-lens Circle-of-Confusion 24-tap Golden-Angle Vogel spiral shader on the `clay` pass.

### 9.3 6 Stabilization Rigs (`rigMode`)
1. `'tripod'` — Locked nodal head · 2. `'fluid'` — Damped fluid-head inertia · 3. `'gimbal'` — 3-axis Steadicam float · 4. `'handheld'` — Organic Perlin breathing & operator shake · 5. `'crane'` — Sweeping jib momentum · 6. `'fpv'` — Acrobatic drone banking into turns.

### 9.4 All 36 Named Cinema Shots (`shotId`)
- **Dolly (6):** `push_in`, `wide_to_ecu`, `pull_out_reveal`, `punch_dolly`, `lead_backward`, `follow_behind`
- **Lateral / Boom (5):** `lateral_truck`, `foreground_wipe`, `pedestal_rise`, `pedestal_drop`, `diagonal_glide`
- **Orbit / Arc (5):** `quarter_arc`, `orbit_180`, `orbit_360`, `low_hero_arc`, `two_shot_orbit`
- **Pan / Tilt / Zoom (6):** `static_hold`, `nodal_pan`, `whip_pan`, `tilt_up_reveal`, `slow_creep_zoom`, `crash_zoom`
- **Crane / Aerial (5):** `crane_reveal`, `crane_landing`, `top_down_gods_eye`, `drone_approach`, `aerial_wide_orbit`
- **Dialogue / Coverage (4):** `ots_push_single`, `two_shot_to_cu`, `low_power_push`, `dutch_creep`
- **Specialty / Optical / FPV (5):** `ground_worms_eye`, `dolly_zoom` (Vertigo Zolly), `reverse_vertigo`, `fpv_dive_skim`, `barrel_roll_180`

### 9.5 8 Collision-Avoiding Parametric Stunt Splines (`stuntSpline.presetId`)
Automatically raycast/push camera waypoints clear of walls and pillars:
1. `'helix_spiral_rise'` · 2. `'fpv_gap_thread'` (threads `throughPropId` arch/door!) · 3. `'pendulum_swoop'` · 4. `'whip_pan_two_subject'` (180°-axis-safe!) · 5. `'bullet_time_orbit_ramps'` · 6. `'ankle_to_eyes_pedestal_reveal'` · 7. `'weapon_follow_slash'` · 8. `'vertigo_dolly_counter_zoom'`.

### 9.6 Speed-Ramps & Camera Impact Impulses
- **Speed-Ramps (`speedRampPreset` or `speedRamps`):** `'none' | 'bullet_time_whip' | 'whip_snap_hitstop' | 'slow_mo_impact' | 'ramp_in_out'` or custom `[{ startSec, endSec, speedMultiplier }]` (`0.1x`–`6.0x` non-linear time warp).
- **Physical Camera Impulses (`impulses`):** `[{ timeSec, intensity, durationSec, frequencyHz, direction: 'omni' | 'vertical' | 'lateral' | 'axial_punch' | 'rotational_roll', focalPunchMm }]` for strike/explosion shockwaves.

### 9.7 Manual Keyboard & Viewport Controls (Human Operator)
- `Click Viewport`: Pointer-lock mouse look (`Esc` release) · `Tab`: Toggle **Shot Cam** vs. **Free Director Cam**
- `W/A/S/D`: Dolly & Truck · `E` / `Space`: Boom Up · `Q` / `C`: Boom Down · `Z` / `X`: Dutch Roll (`0` reset)
- `[` / `]` or `Mouse Wheel`: Zoom Focal Length (`14mm`–`200mm`) · `Shift`: Sprint Gear · `Alt`: Precision Creep Gear
- `K`: Capture Keyframe Mark · `P`: Play / Stop Choreography · `1`–`5`: Switch Render Pass (`Clay`, `Depth`, `Normal`, `LineArt`, `Skeleton`).

---

## 10. Five Render Passes & HappyWan / Seedance Export Bundles

### 10.1 The 5 Synchronized Render Passes
1. **`clay`:** Lit 3D previz pass with shadows, custom lights, VFX (`fire`, `lava`, `smoke_volume`), working `mirror` reflections, depth fog, and optical DoF bokeh.
2. **`depth`:** Adaptive scene-bounds normalized linear/perspective Z-depth pass (near white → far black, crisp edges, VFX/mirrors disabled).
3. **`skeleton`:** 3D depth-occluded 18-keypoint COCO/OpenPose RGB limb+joint pass on pure `#000000` black (limbs occluded behind walls/pillars are clipped in 3D; supports mannequins and rigged `.glb` bones; zero grey clay bleed).
4. **`lineart`:** Curvature-gated high-contrast white structural edges & creases on pure `#000000` black (zero horizon Fresnel floor glow).
5. **`normal`:** View-space RGB surface normal map.

### 10.2 Generator Control Packs & One-Folder-Per-Clip HappyWan Bundle
- **`controlPack: "happywan_clip_bundle"` (`bundlePerClip: true`):** Creates one self-contained `<shotName>/` folder ready to feed straight into HappyWan / Wan VACE / Fun-Control / Wan-Move / CameraCtrl:
  - `control_clay.mp4`, `control_depth.mp4`, `control_skeleton.mp4`, `control_lineart.mp4`
  - `first_frame.png` & `last_frame.png` (lossless start/end framing guides)
  - `camera_data.json` (`zion.camera_control.v3` — per-frame `cameraToWorld4x4`, `worldToCamera4x4`, `intrinsics3x3`, `warpedTimeSec`, and per-actor 2D projected `[u, v, px, py, depthM]` trajectories)
  - `prompt.txt` (combines your `generationPrompt`, `negativePrompt`, and auto-generated 3D camera/lens telemetry)
  - `references/` (auto-copies all `referenceImages` + any location/cast images stored in the active project's `01_Locations_&_Cast` vault)
  - `happywan_clip.json` (`zion.happywan_clip_bundle.v4` manifest linking every path in one JSON)
- **`controlPack: "happywan_vace"`:** Exports `clay`, `depth`, `skeleton`, `lineart` MP4s + PNGs + Camera JSON directly into the episode folder.
- **`controlPack: "seedance_omni"`:** Exports `clay` MP4 (`@video1` motion reference) + `depth` MP4 + `_first_frame.png` + `_last_frame.png` + Camera JSON.
- **`controlPack: "full_pack"`:** Exports all 5 passes (`clay`, `depth`, `skeleton`, `lineart`, `normal`) + PNGs + Camera JSON.

---

## 11. All 11 Native `zion` MCP Tools (Exact Capabilities for Claude)

1. **`zion_get_catalog_and_state`** — Returns live 3D scene state (active project/bin, props, actors, custom lights, atmosphere, camera keyframes, dynamics, auto-generated prompt) and full catalog enums.
2. **`zion_manage_projects`** — Actions: `list_projects`, `create_project`, `update_project`, `delete_project`, `get_project_tree`, `create_subfolder`, `rename_folder`, `open_project_in_ui`, `take_action` (`approve`, `unapprove_to_not_good`, `move`, `rename`), `list_shelf_assets`, `save_shelf_asset`.
3. **`zion_build_environment`** — Set `presetId`, `locationImagePath` (`lookMode`, `depthStrength`), `aspectRatio`, `lighting` (including `"pitch_dark"`), `atmosphere`, `props` (all 18 kinds with `transformTrack` & `attachTo`), and `lights` (`intensityTrack`, `flicker`, `attachTo`).
4. **`zion_place_characters`** — Place/update `clayActors` (20 poses, `morphology`, 3D `face`, `motionPath`, `actionTrack` with `facingYawDeg`/`turnToActorId` & `leftHandTarget`/`rightHandTarget` IK, `transformTrack`, `attachTo`), `characterImages`, and rigged/animated `glbModels` (`materialMode: "original"`, `animationClip`, `clipTrack`).
5. **`zion_animate_objects_and_lights`** — Update `objectAnimations` (`transformTrack`, `clipTrack`), `attachments` (`attachTo`), `lights`, and `atmosphere` mid-scene without rebuilding the stage.
6. **`zion_choreograph_camera`** — Direct camera via `stuntSpline` (8 presets), `shotId` (36 cinema shots), or custom `keyframes` (14 `aimBone`s + `apertureFStop` & `focusDistanceM`/`focusTargetActorId` rack-focus pulls), plus `rigMode`, `speedRampPreset`/`speedRamps`, and `impulses`.
7. **`zion_verify_shot_telemetry`** — Instant (`<50ms`) multi-sample 3D raycast & framing check:
   - Wall/pillar occlusion (`occludedByProps`, `visibilityPct`)
   - **Character-blocking-character** detection (`occludedByActors`)
   - **Cropped heads & crowns** (`headClippedTop`, accounting for `morphology.crown` and attached crown/helmet props)
   - Aspect safe-zone check (`insideSafeZone`), camera-prop/floor collisions, optical focus distance readout
   - **180° Line Crossing** (`lineCrossingStatus: 'OK' | 'CROSSED_INTRA_SHOT' | 'CROSSED_FROM_PREVIOUS_SHOT'` via `previousShotAxisSign`) + concrete coordinate `autoFixSuggestions`.
8. **`zion_snapshot_frame`** — Renders a `720p` `.jpg` check frame at `timeSec` in any pass (`clay`, `depth`, `skeleton`, `lineart`, `normal`) and **sends the actual JPEG image back inline (`{ type: "image" }`)** so Claude sees the frame immediately.
9. **`zion_render_contact_sheet`** — Renders a timestamped, lens/focus-labeled grid contact sheet of **the active shot** (`frameCount`, `columns`, `pass`) OR **an entire multi-shot scene** (`shots: [...]`, `framesPerShot`, `carryActorEndPositions`) in **one call** and **sends the JPEG image back inline** to Claude.
10. **`zion_export_video`** — Exports single pass MP4s or synchronized control packs (`happywan_clip_bundle`, `happywan_vace`, `seedance_omni`, `full_pack`) at `24`/`30 fps`, `720p`/`1080p`.
11. **`zion_choreograph_sequence`** — Multi-shot scene director with **Saved Shot-List Incremental Re-Rendering (`onlyChanged: true` default)**:
    - Chains ending actor positions, headings, and poses across cuts (`carryActorEndPositions: true`) and audits 180° continuity across every cut.
    - Hashes each shot's full stage + actor + camera + prompt signature in `<sequenceName>.shotlist.json` — **skips unchanged shots in `0ms`** and re-renders only shots that changed!
    - Packages per-shot `happywan_clip_bundle` folders, stitches a master `<sequenceName>_ANIMATIC.mp4` via FFmpeg, and returns an **inline sequence contact sheet** in the same response.

---

## 12. Terminal CLI Fallback (`cli/zion.mjs`)
For shell scripts or non-MCP sessions (`My Drive/NeoMyth.ai/All Repos/Zion/cli/zion.mjs` or `~/Library/Application Support/Zion/cli/zion.mjs`):
- **Project & Take Ops:** `projects`, `create-project`, `tree`, `mkdir`, `open-project`, `shelf`, `shelf-add`, `take`
- **Stage & Animation Ops:** `catalog`, `state`, `op '<json>' | --file <ops.json>`, `location`, `character`, `attach <objectId> <targetId> <bone>`
- **Camera, Vision & Export Ops:** `shot`, `stunt`, `verify`, `snapshot`, `contact-sheet`, `export`, `control-pack`
