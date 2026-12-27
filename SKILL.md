---
name: zion
description: >-
  Zion 4.1 3D Cinema Camera, Environment & Previz Studio. Use whenever the user
  wants to reconstruct location/character reference images into a walkable 3D stage,
  block up to 320m+ custom 3D sets with dynamic lights/fire/lava/fog/mirrors, animate
  props or rigged .glb models, attach weapons/headgear to body sockets, direct actors
  (20 poses, morphology, 3D facial expressions, procedural life, crowd variance,
  turn-on-the-spot, 2-bone arm IK), choreograph camera moves with optical rack-focus
  pulls, inspect inline frames & contact sheets, verify 3D framing & 180° continuity,
  incrementally re-render saved shot lists, or export camera_space / HappyWan / Seedance
  control bundles.
allowed-tools: Bash(node:*), Bash(zion:*), Bash(curl:*)
---

# Zion 4.1.0 — AI Previz Director & Control-Pack Skill

Read the MCP resource **`zion://guide`** (or call `zion_get_catalog_and_state`) before building a scene. Workspace resolution follows `ZION_HOME` → `~/Library/Application Support/Zion/config.json` (`workspaceRoot`) → `My Drive/NeoMyth.ai/All Repos/Zion` → `~/Movies/Zion Camera Lab`.
Core rule: **Previz decides where the camera is and where people stand. Prompts and reference stills decide how they act.**

## 1. Native `zion` MCP Tools (Preferred)
1. `zion_get_catalog_and_state` — Inspect live 3D scene state, active project/bin, and catalog enums.
2. `zion_manage_projects` — Create, edit, trash (`delete_project`), organize productions, inspect human-edited shots (`list_shots`), reload any saved 3D shot onto the live stage (`load_shot`), and tidy legacy loose files (`tidy_folder`) in the active Zion workspace. Every exported shot automatically stores its lossless editable 3D scene in `00_3D_Shots/<ShotName>.zion.json` with non-destructive `_revisions/` history.
3. `zion_build_environment` — Build up to `320m+` sets from presets, location images, 18 modular primitives/VFX/mirrors, `atmosphere`, and animated `lights`.
4. `zion_place_characters` — Place 3D actors, image cutouts, or rigged `.glb` models with `performance`, `life`, `group`/`crowdVariance`, `motionPath`, and `actionTrack`.
5. `zion_animate_objects_and_lights` — Update `objectAnimations`, `attachments`, `lights`, and `atmosphere` mid-scene.
6. `zion_choreograph_camera` — Direct 8 stunt splines, 36 cinema shots, or custom keyframes with optical `apertureFStop` & `focusTargetActorId` rack-focus pulls.
7. `zion_verify_shot_telemetry` — Audit occlusion, actor-on-actor blocking, cropped heads/crowns, 180° line crossing, `MECHANICAL_TIMING`, and `NO_PERFORMANCE_DIRECTION`.
8. `zion_snapshot_frame` — Render a check frame (`clay`, `depth`, `skeleton`, `lineart`, `normal`) and return the JPEG inline.
9. `zion_render_contact_sheet` — Render a single-shot or multi-shot scene grid contact sheet and return the JPEG inline.
10. `zion_export_video` — Export `camera_space`, `happywan_clip_bundle`, `happywan_vace`, `seedance_omni`, or `full_pack` honoring per-shot `guidance`.
11. `zion_choreograph_sequence` — Incremental multi-shot scene director (`onlyChanged: true` via `.shotlist.json`).

## 2. Portable CLI (`zion` / `~/Library/Application Support/Zion/cli/zion.mjs`)
```bash
ZION_CLI="${ZION_CLI:-$HOME/Library/Application Support/Zion/cli/zion.mjs}"
node "$ZION_CLI" settings
node "$ZION_CLI" verify --samples 9
node "$ZION_CLI" contact-sheet --samples 6 --cols 3 --pass clay --name check
```
