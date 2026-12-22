#!/usr/bin/env python3
"""
Zion 4.1.0 Launch Film — 45.000s (1,350 frames @ 30fps) 136.364 BPM Multi-Act Score & Cinema Foley Mixer
--------------------------------------------------------------------------------------------------------
1. Sculpted 6-act upbeat commercial score from `sfx_used/M01_PiecesOfTheRainbow_136bpm.mp3`
   (136.3636 BPM, BEAT = 0.440000s, BAR = 1.760000s, T0 = 0.0850s) using 22 ms pre-downbeat
   equal-power (cos/sin) crossfades so downbeat drum kicks never double or click:
     - Act 1 ( 0.000s -  7.040s | 4 Bars | SrcBar 01..04): Atmospheric Hook / Optical Iris Intro
     - Act 2 ( 7.040s - 14.080s | 4 Bars | SrcBar 05..08): Drop 1 Upbeat Groove + 13.680s Breath-Silence Coil
     - Act 3 (14.080s - 21.120s | 4 Bars | SrcBar 17..20): Big Anthemic Chorus Drop (4-Pass Guidance Packs)
     - Act 4 (21.120s - 28.160s | 4 Bars | SrcBar 33..36): Whisper Breakdown (2.1 MB / 0% CPU) & 2-Bar Riser
     - Act 5 (28.160s - 38.720s | 6 Bars | SrcBar 41..44 + 55..56): Final Climax Drop (11 MCP Tools + Sculta <10ms)
     - Act 6 (38.720s - 45.000s | SrcBar 57..58 -> 42.240s Hard-Stop Button Hit + 2.760s Natural Reverb Ring-Out)
2. Layers 24 transient-locked optical camera, 35mm shutter, lens dial, spline whoosh, mechanical typing,
   sub-drop, riser, and organic confirmation foley events curated via NeoMyth Search FX (LAION-CLAP),
   with subtle -2.2 dB music-bed pocket ducking only during dense MCP/Sculta typing & telemetry chimes.
3. Masters strictly to `neomyth-house-rules` §2 & §16 (`-16.0 LUFS` integrated / `<= -1.0 dBTP` true peak,
   48 kHz 24-bit Stereo WAV).
"""

import math
import os
import re
import subprocess
from pathlib import Path

import numpy as np

SR = 48000
DURATION = 45.0
N_SAMPLES = int(round(SR * DURATION))

BEAT = 0.440000          # Exact 136.363636 BPM
BAR = 4.0 * BEAT         # 1.760000s
SRC_T0 = 0.0850          # Bar 1 Beat 1 anchor in PiecesOfTheRainbow.mp3

PROMO_DIR = Path(__file__).resolve().parent
USED_DIR = Path(os.environ.get("NEOMYTH_SFX_USED", str(PROMO_DIR / "sfx_used")))
RAW_WAV = PROMO_DIR / "audio_raw.wav"
MASTER_WAV = PROMO_DIR / "audio_master.wav"


def decode_stereo_48k(path: Path) -> np.ndarray:
    if not path.exists():
        raise FileNotFoundError(f"Missing audio asset: {path}")
    cmd = [
        "ffmpeg", "-v", "error", "-i", str(path),
        "-f", "f32le", "-acodec", "pcm_f32le", "-ac", "2", "-ar", str(SR), "pipe:1",
    ]
    raw = subprocess.check_output(cmd)
    return np.frombuffer(raw, dtype=np.float32).astype(np.float64).reshape(-1, 2)


_SFX_CACHE: dict[str, np.ndarray] = {}


def load_sfx(
    filename: str,
    max_dur: float | None = None,
    trim_silence: bool = True,
    offset_sec: float = 0.0,
) -> np.ndarray:
    key = f"{filename}|{max_dur}|{trim_silence}|{offset_sec}"
    if key in _SFX_CACHE:
        return _SFX_CACHE[key]

    data = decode_stereo_48k(USED_DIR / filename)
    if offset_sec > 0.0:
        off_n = int(round(offset_sec * SR))
        if off_n < len(data):
            data = data[off_n:].copy()

    if trim_silence and len(data) > 0:
        env = np.max(np.abs(data), axis=1)
        pk = float(np.max(env))
        if pk > 1e-5:
            nz = np.flatnonzero(env >= pk * 0.045)
            if len(nz) > 0:
                start = max(0, int(nz[0]) - int(0.0025 * SR))
                data = data[start:]

    if max_dur is not None:
        max_n = int(round(max_dur * SR))
        if len(data) > max_n:
            data = data[:max_n].copy()
            fade_n = min(int(0.035 * SR), max_n // 3)
            data[-fade_n:] *= np.linspace(1.0, 0.0, fade_n)[:, None]

    pk = float(np.max(np.abs(data))) if len(data) else 1.0
    if pk > 1e-6:
        data = data / pk

    _SFX_CACHE[key] = data
    return data


def add_stereo(bus: np.ndarray, clip: np.ndarray, t_sec: float, gain_db: float = 0.0, pan: float = 0.0):
    idx = int(round(t_sec * SR))
    if idx >= N_SAMPLES:
        return
    if clip.ndim == 1:
        clip = np.column_stack([clip, clip])
    gain = 10.0 ** (gain_db / 20.0)
    angle = (np.clip(pan, -1.0, 1.0) + 1.0) * (math.pi / 4.0)
    l_gain = gain * math.cos(angle) * math.sqrt(2.0)
    r_gain = gain * math.sin(angle) * math.sqrt(2.0)

    c0 = 0
    if idx < 0:
        c0 = -idx
        idx = 0
    avail = min(len(clip) - c0, N_SAMPLES - idx)
    if avail <= 0:
        return
    seg = clip[c0 : c0 + avail]
    bus[idx : idx + avail, 0] += seg[:, 0] * l_gain
    bus[idx : idx + avail, 1] += seg[:, 1] * r_gain


def src_bar_sample(bar_1based: int) -> int:
    return int(round((SRC_T0 + (bar_1based - 1) * BAR) * SR))


def splice_pre_downbeat(bed: np.ndarray, src: np.ndarray, dst_start: int, src_start: int, length: int, xf: int):
    """
    Places `src[src_start : src_start + length]` at `bed[dst_start : dst_start + length]`,
    crossfading the 22 ms *before* `dst_start` (`[dst_start - xf : dst_start]`) so the
    downbeat transient at `dst_start` comes 100% cleanly from the incoming section!
    """
    end = min(N_SAMPLES, dst_start + length)
    actual = end - dst_start
    if actual <= 0:
        return
    bed[dst_start:end] = src[src_start : src_start + actual]

    if dst_start >= xf and src_start >= xf:
        theta = np.linspace(0.0, math.pi / 2.0, xf)
        fo = np.cos(theta)[:, None]
        fi = np.sin(theta)[:, None]
        outgoing = bed[dst_start - xf : dst_start].copy()
        incoming_pre = src[src_start - xf : src_start]
        bed[dst_start - xf : dst_start] = outgoing * fo + incoming_pre * fi


def make_stereo_reverb_tail(impulse_slice: np.ndarray, tail_len: int) -> np.ndarray:
    """
    Creates a lush, natural stereo hall shimmer tail from the downbeat chord hit at 42.240s
    so the Hard-Stop Button ending rings out organically to 45.000s without abrupt cutoff.
    """
    out = np.zeros((tail_len, 2), dtype=np.float64)
    n_in = min(len(impulse_slice), tail_len)
    out[:n_in] += impulse_slice[:n_in]

    # Early reflections + velvet multi-tap stereo decay
    taps_ms = [
        (37, 0.42, -0.3), (61, 0.36, 0.35), (97, 0.30, -0.45),
        (149, 0.25, 0.40), (223, 0.20, -0.35), (331, 0.16, 0.30),
        (479, 0.12, -0.25), (683, 0.09, 0.22), (947, 0.065, -0.18),
        (1290, 0.045, 0.15), (1680, 0.028, -0.12),
    ]
    for delay_ms, g, swap in taps_ms:
        d = int(round(delay_ms * 0.001 * SR))
        if d >= tail_len:
            continue
        rem = min(n_in, tail_len - d)
        src_seg = impulse_slice[:rem]
        if swap < 0:
            src_seg = src_seg[:, ::-1]
        out[d : d + rem, 0] += src_seg[:, 0] * g * (1.0 - 0.18 * swap)
        out[d : d + rem, 1] += src_seg[:, 1] * g * (1.0 + 0.18 * swap)

    # Smooth exponential ring-out envelope + gentle zero-ending fade over final 220ms
    t = np.linspace(0.0, tail_len / SR, tail_len)[:, None]
    out *= np.exp(-1.55 * t)
    end_fade = int(round(0.24 * SR))
    out[-end_fade:] *= np.linspace(1.0, 0.0, end_fade)[:, None] ** 1.5
    return out


def build_music_bed() -> np.ndarray:
    src = decode_stereo_48k(USED_DIR / "M01_PiecesOfTheRainbow_136bpm.mp3")
    bed = np.zeros((N_SAMPLES, 2), dtype=np.float64)
    xf = int(round(0.022 * SR))  # 22ms pre-downbeat equal-power crossfade
    bar_n = int(round(BAR * SR))

    # 1. Act 1 + Act 2 continuous (0.000s -> 14.080s | 8 Bars | SrcBar 01..08)
    s01 = src_bar_sample(1)
    len_8bars = 8 * bar_n
    bed[:len_8bars] = src[s01 : s01 + len_8bars]

    # Soft 35ms fade-in at 0.000s so frame 0 starts click-free
    fi0 = int(round(0.035 * SR))
    bed[:fi0] *= np.linspace(0.0, 1.0, fi0)[:, None]

    # 2. Act 3 Big Anthemic Chorus Drop (14.080s -> 21.120s | 4 Bars | SrcBar 17..20)
    d_act3 = 8 * bar_n
    splice_pre_downbeat(bed, src, d_act3, src_bar_sample(17), 4 * bar_n, xf)

    # Sculpt Pre-Chorus Breath-Silence Coil (13.640s -> 14.062s, right before the 14.080s Chorus slam!)
    coil_s = int(round(13.640 * SR))
    coil_e = d_act3 - xf
    if coil_e > coil_s:
        n_c = coil_e - coil_s
        u = np.linspace(0.0, 1.0, n_c)[:, None]
        # Smoothly dip -15 dB into breath silence while keeping tiny sub-air tension
        coil_env = 1.0 - 0.84 * np.sin(u * math.pi * 0.88) ** 1.4
        bed[coil_s:coil_e] *= coil_env

    # 3. Act 4 Whisper Breakdown & 2-Bar Sweeping Riser (21.120s -> 28.160s | 4 Bars | SrcBar 33..36)
    d_act4 = 12 * bar_n
    splice_pre_downbeat(bed, src, d_act4, src_bar_sample(33), 4 * bar_n, xf)

    # 4. Act 5 Final Climax Drop Part A (28.160s -> 35.200s | 4 Bars | SrcBar 41..44)
    d_act5a = 16 * bar_n
    splice_pre_downbeat(bed, src, d_act5a, src_bar_sample(41), 4 * bar_n, xf)

    # 5. Act 5 Final Climax Drop Part B + Act 6 End-Slate Build (35.200s -> 42.240s | 4 Bars | SrcBar 55..58)
    #    Note: SrcBar 55..56 are full climax (-5.8 dB), transitioning naturally in-track into SrcBar 57..58 (-12.3 dB)!
    d_act5b = 20 * bar_n
    splice_pre_downbeat(bed, src, d_act5b, src_bar_sample(55), 4 * bar_n, xf)

    # 6. Hard-Stop Button Hit at 42.240s (Bar 25 Beat 1 = 24 * bar_n) + 2.760s Natural Reverb Tail to 45.000s!
    d_btn = 24 * bar_n  # 42.2400s exact!
    hit_src = src_bar_sample(41)  # Punchy tonic downbeat chord stab from Climax Bar 41!
    hit_len = int(round(0.30 * SR))
    hit_slice = src[hit_src : hit_src + hit_len].copy()
    fade_hit = int(round(0.18 * SR))
    hit_slice[-fade_hit:] *= np.linspace(1.0, 0.0, fade_hit)[:, None] ** 1.6

    splice_pre_downbeat(bed, src, d_btn, hit_src, min(hit_len, N_SAMPLES - d_btn), xf)
    tail_n = N_SAMPLES - d_btn
    bed[d_btn:] = make_stereo_reverb_tail(hit_slice, tail_n)

    return bed


def apply_pocket_duck(bed: np.ndarray, windows: list[tuple[float, float, float]]):
    """Subtle -2.0 to -2.4 dB music-bed pocket ducking during dense foley/typing windows."""
    env = np.ones(N_SAMPLES, dtype=np.float64)
    ramp = int(round(0.045 * SR))
    for t0, t1, db in windows:
        i0 = max(0, int(round(t0 * SR)))
        i1 = min(N_SAMPLES, int(round(t1 * SR)))
        if i1 <= i0:
            continue
        g = 10.0 ** (db / 20.0)
        seg = np.full(i1 - i0, g, dtype=np.float64)
        r = min(ramp, (i1 - i0) // 3)
        if r > 0:
            seg[:r] = np.linspace(1.0, g, r)
            seg[-r:] = np.linspace(g, 1.0, r)
        env[i0:i1] = np.minimum(env[i0:i1], seg)
    bed *= env[:, None]


def build_foley_bus() -> np.ndarray:
    sfx = np.zeros((N_SAMPLES, 2), dtype=np.float64)

    lens_dial = load_sfx("SFX01_Lens_Dial_Clicks.wav", max_dur=0.55)
    lens_servo = load_sfx("SFX02_Lens_Servo_Zoom.wav", max_dur=0.65)
    whoosh_air = load_sfx("SFX03_Air_Whoosh_Smooth.wav", max_dur=0.85)
    swish_org = load_sfx("SFX04_Organic_Air_Swish.wav", max_dur=0.55)
    sub_drop = load_sfx("SFX05_Sub_Drop_Impact.wav", max_dur=2.20)
    low_boom = load_sfx("SFX06_Low_Boom_Hit.wav", max_dur=1.90)
    dig_riser = load_sfx("SFX07_Digital_Riser.wav", max_dur=3.60, offset_sec=4.35, trim_silence=False)
    typing_burst = load_sfx("SFX09_Keyboard_Typing.wav", max_dur=1.55, offset_sec=1.20)
    future_chime = load_sfx("SFX10_Organic_Future_Chime.wav", max_dur=0.85)
    crystal_ok = load_sfx("SFX11_Crystal_Success.wav", max_dur=1.60)
    hud_beep = load_sfx("SFX12_HUD_Beep_High.wav", max_dur=0.22)

    ui_click = load_sfx("UI_SFX01_OS_Cursor_Click.wav", max_dur=0.14)
    ui_pop = load_sfx("UI_SFX02_Hand_Pop.wav", max_dur=0.22)
    ui_tick = load_sfx("UI_SFX05_Plastic_Tick.wav", max_dur=0.12)
    fast_whoosh = load_sfx("UI_SFX06_Fast_Texture_Whoosh.wav", max_dur=0.52)
    shutter_35mm = load_sfx("UI_SFX13_Camera_Shutter.wav", max_dur=0.38)
    glass_confirm = load_sfx("UI_SFX17_Glass_Confirm.wav", max_dur=0.80)
    wire_swish = load_sfx("UI_SFX19_Short_Wire_Swish.wav", max_dur=0.35)

    # --- ACT 1 (0.000s - 7.040s): Optical Iris Open, Prime Lens Ticks & Meet Zion ---
    add_stereo(sfx, lens_servo, 0.220, gain_db=-12.5, pan=-0.10)
    add_stereo(sfx, lens_dial, 0.880, gain_db=-13.0, pan=0.15)
    add_stereo(sfx, ui_pop, 1.760, gain_db=-11.5, pan=-0.15)
    add_stereo(sfx, swish_org, 3.380, gain_db=-11.0, pan=0.10)
    add_stereo(sfx, future_chime, 3.520, gain_db=-11.5, pan=0.0)   # ZION 4.1.0 hero icon reveal!
    add_stereo(sfx, lens_dial, 5.280, gain_db=-13.5, pan=-0.18)    # 16mm -> 35mm -> 85mm prime dial

    # --- ACT 2 (7.040s - 14.080s): Drop 1 Slam — AAA 6-DOF Flight, 6 Rigs, 36 Shots & Rack Focus ---
    add_stereo(sfx, whoosh_air, 6.820, gain_db=-9.5, pan=-0.12)
    add_stereo(sfx, sub_drop, 7.040, gain_db=-8.5, pan=0.0)        # Bar 5 Drop 1 Impact!
    add_stereo(sfx, ui_click, 7.920, gain_db=-11.0, pan=-0.22)     # Keyframe K1 mark
    add_stereo(sfx, wire_swish, 8.800, gain_db=-11.5, pan=0.0)     # Catmull-Rom spline draw
    add_stereo(sfx, ui_click, 9.680, gain_db=-11.0, pan=0.18)      # Keyframe K2 Arc
    # 6 Stabilization rig pills rapid beat-locked ticks (10.560s .. 11.660s — all 6 rigs!)
    for i, t_rig in enumerate([10.560, 10.780, 11.000, 11.220, 11.440, 11.660]):
        add_stereo(sfx, ui_tick, t_rig, gain_db=-13.0, pan=-0.30 + i * 0.12)
    add_stereo(sfx, lens_dial, 11.880, gain_db=-12.0, pan=0.15)    # f/1.4 optical rack-focus pull
    # 13.680s Pre-Chorus Breath-Silence Coil: 35mm Mechanical Camera Shutter lock!
    add_stereo(sfx, shutter_35mm, 13.780, gain_db=-7.5, pan=0.0)

    # --- ACT 3 (14.080s - 21.120s): Chorus Drop — 4-Pass Guidance Packs (CAMERA / BLOCKING / FULL) ---
    add_stereo(sfx, fast_whoosh, 13.940, gain_db=-9.0, pan=0.0)
    add_stereo(sfx, low_boom, 14.080, gain_db=-8.5, pan=0.0)       # Bar 9 Chorus Slam!
    add_stereo(sfx, ui_pop, 14.300, gain_db=-10.5, pan=-0.28)      # Pass 1: CAMERA (Set Depth)
    add_stereo(sfx, ui_pop, 14.960, gain_db=-10.5, pan=0.0)        # Pass 2: BLOCKING (Capsule + Lineart)
    add_stereo(sfx, ui_pop, 15.620, gain_db=-10.5, pan=0.28)       # Pass 3: FULL (Clay + Skeleton)
    add_stereo(sfx, glass_confirm, 16.500, gain_db=-11.0, pan=0.0) # Seedance / HappyWan / Veo bundle lock!

    # --- ACT 4 (21.120s - 28.160s): Breakdown (2.1 MB / 0.0% Idle CPU) & 2-Bar MCP Riser ---
    add_stereo(sfx, swish_org, 20.980, gain_db=-10.5, pan=-0.10)
    add_stereo(sfx, ui_click, 21.240, gain_db=-11.5, pan=-0.20)    # 2.1 MB DMG stat pop
    add_stereo(sfx, ui_click, 21.560, gain_db=-11.5, pan=0.0)      # 0.0% Idle CPU gauge pop
    add_stereo(sfx, hud_beep, 21.880, gain_db=-13.5, pan=0.20)     # AVFoundation SHA-256 lock
    # 2-Bar Sweeping Digital Riser (24.640s -> 28.160s) into AI Agent Climax!
    add_stereo(sfx, dig_riser, 24.640, gain_db=-10.5, pan=0.0)

    # --- ACT 5 (28.160s - 38.720s): Final Climax Drop — 11 MCP Tools + Sculta <10ms + Telemetry QA ---
    add_stereo(sfx, sub_drop, 28.160, gain_db=-8.0, pan=0.0)       # Bar 17 Climax Slam!
    add_stereo(sfx, future_chime, 28.200, gain_db=-10.5, pan=0.0)  # Claude / Gemini MCP Connected!
    add_stereo(sfx, shutter_35mm, 28.600, gain_db=-11.0, pan=-0.2) # Contact Sheet SH01 snap
    add_stereo(sfx, shutter_35mm, 29.040, gain_db=-11.0, pan=0.0)  # Contact Sheet SH02 snap
    add_stereo(sfx, shutter_35mm, 29.480, gain_db=-10.5, pan=0.2)  # Contact Sheet SH03 CU snap
    add_stereo(sfx, typing_burst, 29.600, gain_db=-11.5, pan=-0.18)# Live scultaCode & MCP call burst
    add_stereo(sfx, ui_pop, 31.240, gain_db=-10.5, pan=0.22)       # <10ms Watertight .GLB spawned!
    add_stereo(sfx, hud_beep, 33.000, gain_db=-12.5, pan=-0.15)    # <50ms 180° & Head-Crop Telemetry PASS
    add_stereo(sfx, crystal_ok, 35.640, gain_db=-10.5, pan=0.0)    # 0ms Incremental .shotlist.json Export!

    # --- ACT 6 (38.720s - 45.000s): End Slate & 42.240s Hard-Stop Button Hit ---
    add_stereo(sfx, whoosh_air, 38.540, gain_db=-9.5, pan=0.0)
    add_stereo(sfx, ui_pop, 39.120, gain_db=-11.0, pan=0.0)        # Download Free for macOS CTA pop
    # 42.240s HARD-STOP BUTTON IMPACT + Crystal Shimmer Ring-Out!
    add_stereo(sfx, sub_drop, 42.240, gain_db=-7.5, pan=0.0)
    add_stereo(sfx, crystal_ok, 42.245, gain_db=-9.5, pan=0.0)

    return sfx


def write_wav_24bit(path: Path, stereo: np.ndarray):
    clipped = np.clip(stereo, -0.999999, 0.999999)
    pcm32 = np.round(clipped * 8388607.0).astype(np.int32)
    # Pack signed 24-bit little-endian
    b0 = (pcm32 & 0xFF).astype(np.uint8)
    b1 = ((pcm32 >> 8) & 0xFF).astype(np.uint8)
    b2 = ((pcm32 >> 16) & 0xFF).astype(np.uint8)
    packed = np.stack([b0, b1, b2], axis=-1).tobytes()

    data_size = len(packed)
    with open(path, "wb") as f:
        f.write(b"RIFF")
        f.write((36 + data_size).to_bytes(4, "little"))
        f.write(b"WAVEfmt ")
        f.write((16).to_bytes(4, "little"))
        f.write((1).to_bytes(2, "little"))          # PCM
        f.write((2).to_bytes(2, "little"))          # 2 channels
        f.write(SR.to_bytes(4, "little"))
        f.write((SR * 2 * 3).to_bytes(4, "little")) # byte rate
        f.write((6).to_bytes(2, "little"))          # block align
        f.write((24).to_bytes(2, "little"))         # 24-bit
        f.write(b"data")
        f.write(data_size.to_bytes(4, "little"))
        f.write(packed)


def measure_ebur128(wav_path: Path) -> tuple[float, float]:
    p = subprocess.run(
        ["ffmpeg", "-nostats", "-i", str(wav_path), "-filter_complex", "ebur128=peak=true", "-f", "null", "-"],
        capture_output=True,
        text=True,
        check=True,
    )
    txt = p.stderr
    m_i = re.findall(r"I:\s*(-?\d+\.\d+)\s*LUFS", txt)
    m_tp = re.findall(r"Peak:\s*(-?\d+\.\d+)\s*dBFS", txt)
    if not m_i or not m_tp:
        raise RuntimeError(f"Could not parse ebur128 output:\n{txt[-1200:]}")
    return float(m_i[-1]), float(m_tp[-1])


def master_to_house_spec():
    bed = build_music_bed()
    apply_pocket_duck(
        bed,
        [
            (13.72, 14.05, -2.5),  # Pre-chorus 35mm shutter breath
            (29.40, 31.40, -2.2),  # Act 5 scultaCode & MCP typing burst
            (35.95, 36.85, -2.0),  # Incremental shotlist confirmation chime
        ],
    )
    sfx = build_foley_bus()
    mix = bed * 0.78 + sfx * 0.85

    pk = float(np.max(np.abs(mix)))
    if pk > 0.92:
        mix *= 0.92 / pk
    write_wav_24bit(RAW_WAV, mix)

    # Iterative exact -16.0 LUFS / <= -1.0 dBTP calibration with brickwall true-peak limiter (-1.2 dB)
    raw_lufs, raw_tp = measure_ebur128(RAW_WAV)
    gain_db = -16.0 - raw_lufs
    for _ in range(3):
        subprocess.run(
            [
                "ffmpeg", "-y", "-v", "error", "-i", str(RAW_WAV),
                "-af", f"volume={gain_db:.4f}dB,alimiter=limit=-1.2dB:level=false:attack=3:release=50",
                "-ar", str(SR), "-ac", "2", "-c:a", "pcm_s24le", str(MASTER_WAV),
            ],
            check=True,
        )
        m_lufs, m_tp = measure_ebur128(MASTER_WAV)
        err = -16.0 - m_lufs
        if abs(err) <= 0.08 and m_tp <= -1.0:
            break
        gain_db += err

    print(f"✅ Mastered {MASTER_WAV.name} ({DURATION:.3f}s @ {SR}Hz 24-bit Stereo): Integrated = {m_lufs:.2f} LUFS | True Peak = {m_tp:.2f} dBTP")


if __name__ == "__main__":
    master_to_house_spec()
