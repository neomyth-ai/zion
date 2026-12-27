# ZION 4.1.0 — AI Previz Director & Control-Pack Guide (`zion://guide`)

Zion is a local macOS 3D cinema camera, blocking, and multi-pass control-pack studio (`My Drive/NeoMyth.ai/All Repos/Zion`, configurable via `ZION_HOME` or `~/Library/Application Support/Zion/config.json`).
Core rule: **Previz decides where the camera is and where people stand. Your prompt and reference stills decide how they act.**

---

## 1. World Coordinates & Spatial Scale
- **Units:** Metric meters (`1.0 = 1m`, sets up to `320m+` with auto-fitted `4096²` shadows and adaptive depth bounds). Ground plane is `y = 0`.
- **Axes:** Right-handed `Y`-up. A camera at `+Z` looking toward `-Z` has `yaw = 0°`, `pitch = 0°`, `roll = 0°`.
- **Actor Facing (`rotationY` / `facingYawDeg`):** `0°` faces `+Z` · `90°` faces `+X` · `-90°` faces `-X` · `180°` faces `-Z`.
- **18 Primitive `kind`s:**
  - *Bottom at `y = 0`:* `wall`, `pillar`, `stairs`, `arch`, `table`, `chair`, `lamp`, `cylinder`, `cone`, `ramp`, `glb`, `fire`, `lava`, `mirror`
  - *Center at `y`:* `box`, `rock`, `sphere`, `smoke_volume`
- **14 Anatomical Bone Sockets (`attachTo.bone` & Camera `aimBone`):**
  `eyes`, `head`, `crown`, `mouth`, `chest`, `spine`, `pelvis`, `left_hand`, `right_hand`, `weapon_tip`, `left_foot`, `right_foot`, `feet`, `tail_tip`

---

## 2. Guidance Levels & Easing Rules (Read Before Exporting)
- **Per-Shot Guidance (`guidance: "camera" | "blocking" | "full"`):**
  - `"camera"` *(auto-selected on Close-Ups / ECUs where head fills >20% of frame height)*: Exports depth of the set only (`actorProxy: "none"`), `camera_data.json`, and `prompt.txt` — never clay mannequins or skeletons, so the video generator acts freely from your stills and prompt.
  - `"blocking"` *(auto-selected on Medium / Wide shots)*: Exports `control_depth.mp4` with limb-free soft vertical actor capsules (`actorProxy: "capsule"`), set-only `control_lineart.mp4`, `camera_data.json`, and `prompt.txt`.
  - `"full"` *(opt-in only for explicit choreography/stunt matching)*: Exports `clay`, `depth`, `skeleton`, and `lineart` passes.
- **Natural Body & Prop Timing (`ease`):**
  - Omit `ease` (defaults to `"easeInOut"`) or use `"settle"` for weighted stops and turns.
  - Avoid `"linear"` on actors or props unless modelling a constant-speed machine; `zion_verify_shot_telemetry` flags linear actor motion or >360° constant-speed spins with `MECHANICAL_TIMING`.
- **Performance Direction (`performance` & `performanceNote`):**
  - Supply `performance: { want, thought, physicality }` on each principal actor and `performanceNote` on `actionTrack` beats so `prompt.txt` carries inner intention rather than pose enum names.

---

## 3. Native `zion` MCP Tools
1. **`zion_get_catalog_and_state`** — Read live scene state, active project/bin, and catalog enums.
2. **`zion_manage_projects`** — Manage productions & editable 3D shots in the active workspace (`ZION_HOME` → `~/Library/Application Support/Zion/config.json` `workspaceRoot` → `My Drive/NeoMyth.ai/All Repos/Zion` → `~/Movies/Zion Camera Lab`): `list_projects`, `create_project`, `update_project`, `delete_project` (moves to macOS Trash), `get_project_tree`, `create_subfolder`, `rename_folder`, `open_project_in_ui`, `take_action`, `list_shots`, `load_shot` (reloads any shot — including human director camera/lens/lighting edits saved in `00_3D_Shots/<ShotName>.zion.json` — onto the live 3D Stage), `tidy_folder`, `list_shelf_assets`, `save_shelf_asset`. Always run `list_shots` before overwriting a bin so shots marked `lastEditedBy: "human"` are respected.
3. **`zion_build_environment`** — Load a `presetId` (`courtyard`, `dialogue_room`, `urban_alley`, `cliff_overlook`, `soundstage`), reconstruct a `locationImagePath`, set `aspectRatio` (`9:16`, `16:9`, `2.39:1`), `lighting` (`golden`, `daylight`, `moonlight`, `studio`, `pitch_dark`, `custom`), `atmosphere`, `props` (18 primitives + **1-turn inline `scultaCode` Sculta-Pipe watertight PBR `.glb` synthesis** + **20-format `glbFilePath` CAD/DCC/2D-SVG conversion** across `.sculta`, `.step`, `.fbx`, `.obj`, `.stl`, `.3mf`, `.usdz`, `.svg`, `.dxf`, `.blend`), and animated `lights`.
4. **`zion_place_characters`** — Place `clayActors` (20 poses, `morphology`, 3D `face`, procedural `life`, `group` + `crowdVariance`, `performance`, `motionPath`, `actionTrack` with `facingYawDeg`/`turnToActorId` & 2-bone arm IK `leftHandTarget`/`rightHandTarget`), `characterImages`, or rigged/animated `glbModels`.
5. **`zion_animate_objects_and_lights`** — Update `objectAnimations` (`transformTrack`, `clipTrack`), `attachments` (`attachTo`), `lights`, and `atmosphere` mid-scene.
6. **`zion_choreograph_camera`** — Direct 8 collision-avoiding `stuntSpline`s, 36 `shotId` cinema moves, or custom `keyframes` with `apertureFStop` & `focusDistanceM` / `focusTargetActorId` rack-focus pulls, `rigMode`, `speedRamps`, and `impulses`.
7. **`zion_verify_shot_telemetry`** — Fast `<50ms` 3D raycast & framing check for prop occlusion, actor-on-actor blocking, cropped heads/crowns, 180° line crossing, `MECHANICAL_TIMING`, and `NO_PERFORMANCE_DIRECTION`.
8. **`zion_snapshot_frame`** — Render a `720p` `.jpg` frame in `clay`, `depth`, `skeleton`, `lineart`, or `normal` and return the image inline.
9. **`zion_render_contact_sheet`** — Render a timestamped grid contact sheet of one shot or a full `shots: [...]` sequence and return the image inline.
10. **`zion_export_video`** — Export `controlPack: "camera_space" | "happywan_clip_bundle" | "happywan_vace" | "seedance_omni" | "full_pack"` honoring `guidance` and `actorProxy`.
11. **`zion_choreograph_sequence`** — Block, continuity-check, and export a multi-shot scene (`onlyChanged: true` incremental `.shotlist.json` cache) with per-shot `guidance`, external `_ANIMATIC.mp4`, and inline overview contact sheet.

---

## 4. Generic Scene Example
```json
{
  "sequenceName": "SC01_CORRIDOR_STANDOFF",
  "shots": [
    {
      "shotName": "SH01_WIDE_APPROACH",
      "guidance": "blocking",
      "generationPrompt": "35mm anamorphic wide shot in a rain-lit stone corridor, a lone investigator steps into lantern light as three guards shift uneasily ahead."
    },
    {
      "shotName": "SH02_LEAD_CLOSEUP",
      "guidance": "camera",
      "generationPrompt": "85mm close-up on the investigator's face, eyes tracking left to right as he counts the guards and exhales slowly."
    }
  ]
}
```
