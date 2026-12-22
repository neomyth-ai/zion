# ZION 4.1.0 — 3D Cinema Camera & Previz Lab
**Brand:** NeoMyth.ai  
**Workspace:** `My Drive/NeoMyth.ai/All Repos/Zion` (configurable via `ZION_HOME` or `~/Library/Application Support/Zion/config.json`)  
**Stack:** Web-first (`Vite + React + TypeScript + Three.js`) — packagable to macOS `.app`  
**Visual Style:** Clean Sculptor's Matte Clay Previz + High-Contrast Cinema Viewfinder HUD

---

## 1. Core Purpose
Text prompts cannot reliably direct multi-beat camera timing, focal-length parallax, stabilization feel, or exact spatial stops. **Zion** gives directors AAA-game 6-DOF camera control inside a 3D clay previz stage to choreograph **Stay + Travel** camera moves and export deterministic video/depth references for **Seedance, HappyWan, Kling, and Veo**.

---

## 2. Standard Built-In Sandbox Assets (v1 Test Lab)
To make experimentation instant without external imports:

### A. 5 Standard Blocking Environments
1. **Dialogue Room (2-Shot Interior):** Walls, doorway, window light shaft, table, chairs — built for OTS, 180° rule, and push-in tests.
2. **Monument Courtyard (Pillars & Stairs):** Colonnade, stepped central dais, archway — built for crane reveals, parallax tracking, and 360° orbits.
3. **Urban Alley / Corridor:** Deep perspective walls, overhead beams, crates, lamp posts — built for dolly-zooms, FPV fly-throughs, and handheld chases.
4. **Cliff Overlook (Epic Scale):** Elevated ridge, stepped rock tiers, horizon monoliths — built for low-angle hero shots and sweeping jib arcs.
5. **Open Soundstage (Metric Grid):** Clean 1m studio floor grid + modular primitive spawner (Wall, Pillar, Box, Stairs, Arch, Table).

### B. Standard Articulated Clay Characters
- **Archetypes:** `Hero Adult (1.80m)`, `Co-Star Adult (1.70m)`, `Heavy Guard (1.95m)`, `Youth (1.30m)` with distinct muted clay ID tints (Warm Clay, Terracotta, Slate Teal, Ochre) and clear head/nose direction vectors for unmistakable eyeline reading.
- **Pose Presets:** `Standing Neutral`, `Walking Stride`, `Seated`, `Action Stance (+ Staff/Sword Prop)`, `Kneeling`, `Looking Up (Scale Reaction)`.

---

## 3. Unified Scene Graph (Ready for Project-Specific Images)
Every Zion scene is stored as a deterministic JSON `StageSpec` rendered under one unified matte clay + soft ambient-occlusion lighting pipeline:
- **Ghost-Match Viewfinder Overlay (Phase 4):** Load a project's actual `first_frame` / environment image into the viewfinder at adjustable opacity to match horizon, perspective, and focal length (`mm`) on Keyframe 1.
- **Environment Image → Modular Clay Set (Phase 4):** Vision + monocular depth estimation converts a 2D location plate into scaled 3D modular clay architecture for full 360° camera freedom without 2.5D stretching smears.
- **Character Image → Custom Clay Actor (Phase 4):** Maps height, build, pose, prop, and optional `.glb` mesh (auto-wrapped in Zion's clay shader) to match the project's hero character.

---

## 4. 5-Phase Execution Roadmap

| Phase | Milestone | Key Deliverables |
|---|---|---|
| **Phase 1** | **Clay Stage & AAA Flight** | Vite + React + Three.js viewport, matte clay lighting/shadows, 5 test environments, posable clay mannequins + modular prop spawner, 60fps AAA flight (`WASD/QE` + pointer-lock / right-drag mouse, Dutch roll, sprint/creep gears, Subject Target Lock), real 35mm sensor primes (`14mm–135mm`), `9:16` / `16:9` / `2.39:1` aspect gates & composition guides. |
| **Phase 2** | **Stay & Travel Choreographer** | Keyframe node strip (`Stay duration` + `Travel duration` + ease curve per mark), 3D Catmull-Rom camera spline & frustum markers in world view, live timeline scrubbing & playback. |
| **Phase 3** | **Rig Physics & Shot Helpers** | Procedural stabilization layer over any path (*Locked Tripod, Fluid Head, Gimbal/Steadicam, Organic Handheld, Dolly, Heavy Crane, FPV*) + 1-click shot generators (*Push-In, 180°/360° Orbit, Dolly-Zoom, Whip-Pan, OTS*). |
| **Phase 4** | **Image-to-Stage Customizer** | `first_frame` Ghost Overlay calibration, Environment Image → Modular Clay Layout generator, Character Image → Custom Mannequin / `.glb` clay proxy importer. |
| **Phase 5** | **AI Video Reference Exporter** | Frame-exact `24/30fps` MP4 export (**Matte Clay Pass** + **Normalized Depth Pass** + **Motion Grid toggle**) + auto-generated beat-timed camera prompt text for Seedance / HappyWan. |
