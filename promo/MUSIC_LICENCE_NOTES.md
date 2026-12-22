# Music & Sound Effects Licence Notes — Zion 4.1.0 Launch Film (`45.0s` 1080p Commercial)

## 1. Musical Score (`136.36 BPM` Custom `45.000s` 6-Act Commercial Cut)
- **Source Track:** Royalty-free instrumental track (`PiecesOfTheRainbow.mp3`, `136.364 BPM`, `0.440s/beat`, `1.760s/bar`, pure instrumental verified via Whisper, from `100_free_royalty_background_music_tracks`) sculpted in `promo/build_audio.py` into a harmonically phase-locked **`45.000s`** (`1,350` frames @ `30 fps`) 6-act commercial arc using `22 ms` pre-downbeat equal-power (`cos`/`sin`) crossfades:
  1. **Act 1 (`0.000s – 7.040s` · 4 Bars):** Atmospheric Hook / Optical Iris Intro (*Text Prompts Guess Camera Moves. You Direct Them → Meet Zion 4.1.0*)
  2. **Act 2 (`7.040s – 14.080s` · 4 Bars):** Drop 1 Upbeat Driving Groove + `13.680s` Pre-Chorus Breath-Silence Coil (*For AI Filmmakers: AAA 6-DOF Flight, 6 Physical Rigs, 36 Shots, `f/1.4` Rack-Focus & `320m+` Photo-to-3D Stage*)
  3. **Act 3 (`14.080s – 21.120s` · 4 Bars):** Big Anthemic Chorus Drop (*Guidance-Aware 4-Pass Control Packs: `CAMERA` · `BLOCKING` · `FULL` for Seedance, HappyWan, Veo & Kling*)
  4. **Act 4 (`21.120s – 28.160s` · 4 Bars):** Whisper-Quiet Breakdown & 2-Bar Sweeping Riser (*`2.1 MB` Native macOS App · `0.0%` Idle CPU · Deterministic Apple `AVFoundation` H.264/ProRes 422 · Studio Hub*)
  5. **Act 5 (`28.160s – 38.720s` · 6 Bars):** Full-Power Final Climax Drop (*Built for AI Agents: 11 Native `zion_*` MCP Tools, `<10 ms` 1-Turn `Sculta-Pipe` 20-Format CAD/3D, `<50 ms` Inline Vision/180° Telemetry QA & `0 ms` Incremental `.shotlist.json`*)
  6. **Act 6 (`38.720s – 45.000s`):** End Slate, **`42.240s` Hard-Stop Downbeat Button Hit** & `2.760s` Natural Stereo Reverb Tail
- **Repository Hygiene:** Raw music & SFX stem binaries in `promo/sfx_used/` and `promo/*.wav` are gitignored so raw audio stems are never distributed separately in the repository.

## 2. Tactile Cinema Camera, Optical Lens & UI Foley (Curated via NeoMyth.ai **Search FX** LAION-CLAP Engine)
Queried directly via `Search FX --sfx-run sfx --mode sfx layers` from NeoMyth's licensed studio sound library:
- **SHhh! Listen SFX Libraries · Optometrist Equipment (Sonniss GDC 2021–2023):** `Phoropter,Auxiliary lens dial,Top dial,Turning,Adjusting,Clicks,Fast,Short,Burst.wav` (`SFX01_Lens_Dial_Clicks.wav` — precision 35mm prime & `f/1.4` aperture ring clicks)
- **1000+UR.FASTEDITOR SFX · Camera:** `lens-zooming-in-and-out.wav` (`SFX02_Lens_Servo_Zoom.wav` — optical zoom/focus servo) & `CAMERA Minolta 505 Shutter` (`UI_SFX13_Camera_Shutter.wav` — pre-chorus keyframe lock shutter)
- **SmartSoundFX · Impacts, Hits & Whooshes (Sonniss GDC 2020) & Airborne Sound (Sonniss GDC 2019):** `WHOOSH AIR Steady Smooth_02.wav` (`SFX03_Air_Whoosh_Smooth.wav`) & `Whoosh,Organic,Styrofoam,Plank,Airy,Smooth,Texture,1.wav` (`SFX04_Organic_Air_Swish.wav`) — camera spline & act transitions
- **344 Audio · Trailer Instruments Designed & Conspiracy Theory (Sonniss GDC 2020):** `Sub Drop 2.wav` (`SFX05_Sub_Drop_Impact.wav`) & `Low Boom 3.wav` (`SFX06_Low_Boom_Hit.wav`) — Drop 1, Chorus, Climax & `42.240s` button impact
- **Justsoundeffects (Sonniss GDC 2021–2023) & SoundMorph · Sinematic (Sonniss GDC 2015):** `DSGNRise_Digital Riser 06_JSE_HJS.wav` (`SFX07_Digital_Riser.wav`) & `Sinematic - Risers_02.wav` (`SFX08_Sinematic_Riser.wav`) — Act 4 MCP activation riser
- **Wav Junction Sound Effects · Office (Sonniss GDC 2020):** `0024_Typing_Keyboard_Variation.wav` (`SFX09_Keyboard_Typing.wav`) — `scultaCode` & MCP prompt burst
- **344 Audio · Organic User Interface (Sonniss GDC 2021–2023), Chris Logsdon (Sonniss GDC 2019) & CB_Sounddesign (Sonniss GDC 2018):** `UIMisc_User Interface Vocalisation, Robotic, Futuristic_16.wav` (`SFX10_Organic_Future_Chime.wav`), `Success 2a.wav` (`SFX11_Crystal_Success.wav`), `BeepBeep_high.wav` (`SFX12_HUD_Beep_High.wav`), plus Sonniss UI cursor clicks & card pops (`UI_SFX01_OS_Cursor_Click.wav`, `UI_SFX02_Hand_Pop.wav`, `UI_SFX05_Plastic_Tick.wav`, `UI_SFX17_Glass_Confirm.wav`).

## 3. Broadcast Loudness Mastering Spec (`neomyth-house-rules` §2 & §16)
- **Sample Rate / Bit Depth:** `48,000 Hz`, `24-bit Stereo` (`pcm_s24le` master WAV; `256 kbps` AAC-LC in final MP4)
- **Target Loudness:** **`-16.0 LUFS` integrated** / **`≤ -1.0 dBTP` true peak** (`alimiter=limit=-1.2dB:level=false`)
