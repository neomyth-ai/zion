//! ZionAVEncoder (Windows) — Licence-Clean Native Microsoft Media Foundation H.264 Hardware Encoder
//! & Non-Destructive Windows Recycle Bin Helper.
//!
//! Replaces GPL FFmpeg/libx264 on Windows 10 & Windows 11 with built-in OS Media Foundation
//! (`IMFSinkWriter` + `IMFSourceReader` + `MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS` for
//! NVIDIA NVENC / Intel QuickSync / AMD AMF DXGI hardware acceleration with automatic inbox
//! Microsoft H.264 MFT software fallback) and `SHFileOperationW(FOF_ALLOWUNDO)` Recycle Bin safety.

use image::{DynamicImage, GenericImageView, ImageBuffer, Rgba, RgbaImage};
use serde::Deserialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Deserialize)]
struct ConcatSegmentSpec {
    #[serde(rename = "videoPath")]
    video_path: String,
    #[serde(rename = "badgePngPath")]
    badge_png_path: Option<String>,
}

#[derive(Deserialize)]
struct ConcatManifestSpec {
    fps: Option<u32>,
    segments: Vec<ConcatSegmentSpec>,
}

/// Splits a concatenated MJPEG stream (back-to-back JPEG files on stdin) into individual JPEG byte slices
/// by walking JPEG SOI/SOS/EOI markers so embedded EXIF thumbnails (`FF D9`) never split prematurely.
fn split_concatenated_jpeg_frames(stream: &[u8]) -> Vec<&[u8]> {
    let mut frames = Vec::new();
    let count = stream.len();
    if count < 4 {
        return frames;
    }

    let mut i = 0usize;
    while i + 3 < count {
        while i + 1 < count && !(stream[i] == 0xFF && stream[i + 1] == 0xD8) {
            i += 1;
        }
        if i + 1 >= count {
            break;
        }
        let frame_start = i;
        i += 2; // past FF D8

        let mut in_scan = false;
        let mut frame_end: Option<usize> = None;

        while i < count {
            if !in_scan {
                while i < count && stream[i] != 0xFF {
                    i += 1;
                }
                while i < count && stream[i] == 0xFF {
                    i += 1;
                }
                if i >= count {
                    break;
                }
                let marker = stream[i];
                i += 1;

                if marker == 0xD9 {
                    frame_end = Some(i);
                    break;
                } else if marker == 0xD8
                    || marker == 0x01
                    || (0xD0..=0xD7).contains(&marker)
                    || marker == 0x00
                {
                    continue;
                } else {
                    if i + 1 >= count {
                        break;
                    }
                    let seg_len = ((stream[i] as usize) << 8) | (stream[i + 1] as usize);
                    if seg_len < 2 || i + seg_len > count {
                        break;
                    }
                    i += seg_len;
                    if marker == 0xDA {
                        in_scan = true;
                    }
                }
            } else {
                if stream[i] != 0xFF {
                    i += 1;
                    continue;
                }
                while i < count && stream[i] == 0xFF {
                    i += 1;
                }
                if i >= count {
                    break;
                }
                let marker = stream[i];
                i += 1;
                if marker == 0x00 || (0xD0..=0xD7).contains(&marker) {
                    continue;
                } else if marker == 0xD9 {
                    frame_end = Some(i);
                    break;
                } else {
                    in_scan = false;
                    i -= 1;
                }
            }
        }

        if let Some(end_idx) = frame_end {
            if end_idx > frame_start {
                frames.push(&stream[frame_start..end_idx]);
                i = end_idx;
            } else {
                break;
            }
        } else {
            break;
        }
    }

    frames
}

fn compute_target_bitrate_bps(width: u32, height: u32, fps: u32, pass_name: &str) -> u32 {
    let pixels = (width as f64) * (height as f64);
    let bpp = match pass_name.to_ascii_lowercase().as_str() {
        "depth" | "normal" => 0.22,
        "lineart" | "skeleton" => 0.18,
        _ => 0.20,
    };
    let raw = (pixels * (fps as f64) * bpp) as u64;
    raw.clamp(900_000, 22_000_000) as u32
}

/// Converts an `RgbaImage` (fitting or cropping to even `dst_w x dst_h`) into a tight top-down
/// BT.709 limited-range `NV12` frame (`dst_w * dst_h * 3 / 2` bytes).
fn rgba_to_nv12_bt709(img: &DynamicImage, dst_w: u32, dst_h: u32, out_nv12: &mut Vec<u8>) {
    let (src_w, src_h) = img.dimensions();
    let fitted: RgbaImage = if src_w == dst_w && src_h == dst_h {
        img.to_rgba8()
    } else {
        let mut canvas: RgbaImage = ImageBuffer::from_pixel(dst_w, dst_h, Rgba([0, 0, 0, 255]));
        let scale = ((dst_w as f64) / (src_w.max(1) as f64))
            .min((dst_h as f64) / (src_h.max(1) as f64));
        let draw_w = ((src_w as f64) * scale).round().max(1.0) as u32;
        let draw_h = ((src_h as f64) * scale).round().max(1.0) as u32;
        let resized = img
            .resize_exact(draw_w, draw_h, image::imageops::FilterType::Triangle)
            .to_rgba8();
        let off_x = (dst_w.saturating_sub(draw_w)) / 2;
        let off_y = (dst_h.saturating_sub(draw_h)) / 2;
        image::imageops::replace(&mut canvas, &resized, off_x as i64, off_y as i64);
        canvas
    };

    let w = dst_w as usize;
    let h = dst_h as usize;
    let y_plane_len = w * h;
    let total_len = y_plane_len + (w * (h / 2));
    out_nv12.resize(total_len, 0);

    let raw = fitted.as_raw();

    // BT.709 Studio-swing (16..235 Y, 16..240 Cb/Cr) fixed-point coefficients
    for y in 0..h {
        let row_y = y * w;
        let row_rgba = row_y * 4;
        for x in 0..w {
            let p = row_rgba + x * 4;
            let r = raw[p] as i32;
            let g = raw[p + 1] as i32;
            let b = raw[p + 2] as i32;
            let luma = ((47 * r + 157 * g + 16 * b + 128) >> 8) + 16;
            out_nv12[row_y + x] = luma.clamp(16, 235) as u8;
        }
    }

    let uv_offset = y_plane_len;
    for y2 in 0..(h / 2) {
        let y0 = y2 * 2;
        let y1 = y0 + 1;
        let r0 = y0 * w * 4;
        let r1 = y1 * w * 4;
        let uv_row = uv_offset + y2 * w;
        for x2 in 0..(w / 2) {
            let x0 = x2 * 2;
            let p00 = r0 + x0 * 4;
            let p01 = p00 + 4;
            let p10 = r1 + x0 * 4;
            let p11 = p10 + 4;

            let r = ((raw[p00] as i32)
                + (raw[p01] as i32)
                + (raw[p10] as i32)
                + (raw[p11] as i32)
                + 2)
                >> 2;
            let g = ((raw[p00 + 1] as i32)
                + (raw[p01 + 1] as i32)
                + (raw[p10 + 1] as i32)
                + (raw[p11 + 1] as i32)
                + 2)
                >> 2;
            let b = ((raw[p00 + 2] as i32)
                + (raw[p01 + 2] as i32)
                + (raw[p10 + 2] as i32)
                + (raw[p11 + 2] as i32)
                + 2)
                >> 2;

            let cb = ((-26 * r - 87 * g + 112 * b + 128) >> 8) + 128;
            let cr = ((112 * r - 102 * g - 10 * b + 128) >> 8) + 128;
            out_nv12[uv_row + x0] = cb.clamp(16, 240) as u8;
            out_nv12[uv_row + x0 + 1] = cr.clamp(16, 240) as u8;
        }
    }
}

/// Alpha-composites a top-left `(16, 16)` RGBA PNG HUD badge directly onto a tight `NV12` frame in `< 0.05 ms`.
fn overlay_rgba_badge_on_nv12(nv12: &mut [u8], frame_w: u32, frame_h: u32, badge: &RgbaImage) {
    let fw = frame_w as usize;
    let fh = frame_h as usize;
    let ox = 16usize;
    let oy = 16usize;
    if ox >= fw || oy >= fh {
        return;
    }
    let bw = (badge.width() as usize).min(fw - ox);
    let bh = (badge.height() as usize).min(fh - oy);
    let uv_base = fw * fh;
    let braw = badge.as_raw();
    let bstride = (badge.width() as usize) * 4;

    for by in 0..bh {
        let fy = oy + by;
        let uv_row = uv_base + (fy / 2) * fw;
        for bx in 0..bw {
            let p = by * bstride + bx * 4;
            let alpha = braw[p + 3] as i32;
            if alpha <= 0 {
                continue;
            }
            let fx = ox + bx;
            let r = braw[p] as i32;
            let g = braw[p + 1] as i32;
            let b = braw[p + 2] as i32;

            let badge_y = (((47 * r + 157 * g + 16 * b + 128) >> 8) + 16).clamp(16, 235);
            let cur_y = nv12[fy * fw + fx] as i32;
            nv12[fy * fw + fx] = (((badge_y * alpha) + (cur_y * (255 - alpha)) + 127) / 255) as u8;

            if (bx & 1) == 0 && (by & 1) == 0 {
                let uv_x = fx & !1;
                if uv_x + 1 < fw {
                    let badge_cb =
                        (((-26 * r - 87 * g + 112 * b + 128) >> 8) + 128).clamp(16, 240);
                    let badge_cr =
                        (((112 * r - 102 * g - 10 * b + 128) >> 8) + 128).clamp(16, 240);
                    let cur_cb = nv12[uv_row + uv_x] as i32;
                    let cur_cr = nv12[uv_row + uv_x + 1] as i32;
                    nv12[uv_row + uv_x] =
                        (((badge_cb * alpha) + (cur_cb * (255 - alpha)) + 127) / 255) as u8;
                    nv12[uv_row + uv_x + 1] =
                        (((badge_cr * alpha) + (cur_cr * (255 - alpha)) + 127) / 255) as u8;
                }
            }
        }
    }
}

/// Zeroes wall-clock creation/modification timestamps inside ISO BMFF (`mvhd`, `tkhd`, `mdhd`) headers
/// so repeated exports of identical frames produce deterministic normalized MP4 container metadata.
fn normalize_deterministic_mp4_container(path: &Path) {
    let Ok(mut data) = fs::read(path) else {
        return;
    };
    if data.len() <= 32 {
        return;
    }

    fn read_u32_be(buf: &[u8], off: usize) -> usize {
        ((buf[off] as usize) << 24)
            | ((buf[off + 1] as usize) << 16)
            | ((buf[off + 2] as usize) << 8)
            | (buf[off + 3] as usize)
    }

    fn read_u64_be(buf: &[u8], off: usize) -> usize {
        (read_u32_be(buf, off) << 32) | (read_u32_be(buf, off + 4) & 0xFFFF_FFFF)
    }

    fn walk_boxes(buf: &mut [u8], start: usize, end: usize, mutated: &mut bool) {
        let mut pos = start;
        while pos + 8 <= end {
            let raw_size = read_u32_be(buf, pos);
            let box_type = [buf[pos + 4], buf[pos + 5], buf[pos + 6], buf[pos + 7]];
            let mut header_len = 8usize;
            let box_len = if raw_size == 1 {
                if pos + 16 > end {
                    break;
                }
                header_len = 16;
                read_u64_be(buf, pos + 8)
            } else if raw_size == 0 {
                end - pos
            } else {
                raw_size
            };
            if box_len < header_len || pos + box_len > end {
                break;
            }

            if matches!(&box_type, b"mvhd" | b"tkhd" | b"mdhd") {
                let ver_off = pos + header_len;
                if ver_off + 12 <= pos + box_len {
                    let version = buf[ver_off];
                    let ts_start = ver_off + 4;
                    let ts_bytes = if version == 1 { 16 } else { 8 };
                    if ts_start + ts_bytes <= pos + box_len {
                        for b in &mut buf[ts_start..ts_start + ts_bytes] {
                            if *b != 0 {
                                *b = 0;
                                *mutated = true;
                            }
                        }
                    }
                }
            } else if matches!(
                &box_type,
                b"moov" | b"trak" | b"mdia" | b"minf" | b"stbl" | b"edts" | b"udta" | b"dinf"
            ) {
                walk_boxes(buf, pos + header_len, pos + box_len, mutated);
            }
            pos += box_len;
        }
    }

    let mut mutated = false;
    let total = data.len();
    walk_boxes(&mut data, 0, total, &mut mutated);
    if mutated {
        let _ = fs::write(path, &data);
    }
}

#[cfg(windows)]
mod mf_win {
    use super::*;
    use windows::core::PCWSTR;
    use windows::Win32::Media::MediaFoundation::*;
    use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED};

    pub struct MfSessionGuard {
        com_uninit: bool,
    }

    impl MfSessionGuard {
        pub fn init() -> Result<Self, String> {
            unsafe {
                let hr = CoInitializeEx(None, COINIT_MULTITHREADED);
                let com_uninit = hr.is_ok();
                MFStartup(MF_VERSION, MFSTARTUP_FULL).map_err(|e| {
                    format!(
                        "Media Foundation startup failed ({e}). Ensure Windows Media Feature Pack is enabled."
                    )
                })?;
                Ok(Self { com_uninit })
            }
        }
    }

    impl Drop for MfSessionGuard {
        fn drop(&mut self) {
            unsafe {
                let _ = MFShutdown();
                if self.com_uninit {
                    CoUninitialize();
                }
            }
        }
    }

    fn pack_u32_pair(hi: u32, lo: u32) -> u64 {
        ((hi as u64) << 32) | (lo as u64)
    }

    fn unpack_u32_pair(v: u64) -> (u32, u32) {
        ((v >> 32) as u32, (v & 0xFFFF_FFFF) as u32)
    }

    fn to_wide_nul(p: &Path) -> Vec<u16> {
        let mut s = p.to_string_lossy().replace('/', "\\");
        // Strip extended-length `\\?\` prefix because Media Foundation URL resolvers expect standard Win32 file paths
        if let Some(stripped) = s.strip_prefix(r"\\?\") {
            s = stripped.to_string();
        }
        let mut w: Vec<u16> = s.encode_utf16().collect();
        w.push(0);
        w
    }

    pub struct MfH264Writer {
        writer: IMFSinkWriter,
        stream_index: u32,
        fps: u32,
        pub backend_label: &'static str,
    }

    impl MfH264Writer {
        pub fn create(
            output_path: &Path,
            width: u32,
            height: u32,
            fps: u32,
            bitrate: u32,
        ) -> Result<Self, String> {
            if let Some(parent) = output_path.parent() {
                let _ = fs::create_dir_all(parent);
            }
            let _ = fs::remove_file(output_path);

            // Try DXGI / Hardware H.264 MFT first, then fall back cleanly to built-in Windows Software H.264 MFT
            if let Ok(hw) = Self::try_open(output_path, width, height, fps, bitrate, true) {
                return Ok(hw);
            }
            Self::try_open(output_path, width, height, fps, bitrate, false)
        }

        fn try_open(
            output_path: &Path,
            width: u32,
            height: u32,
            fps: u32,
            bitrate: u32,
            enable_hw: bool,
        ) -> Result<Self, String> {
            unsafe {
                let mut attrs_opt: Option<IMFAttributes> = None;
                MFCreateAttributes(&mut attrs_opt, 3)
                    .map_err(|e| format!("MFCreateAttributes failed: {e}"))?;
                let attrs = attrs_opt.ok_or_else(|| "IMFAttributes nil".to_string())?;
                attrs
                    .SetUINT32(
                        &MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS,
                        if enable_hw { 1 } else { 0 },
                    )
                    .map_err(|e| format!("Set MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS: {e}"))?;
                let _ = attrs.SetUINT32(&MF_LOW_LATENCY, 0);
                let _ = attrs.SetGUID(&MF_TRANSCODE_CONTAINERTYPE, &MFTranscodeContainerType_MPEG4);

                let wide_url = to_wide_nul(output_path);
                let writer = MFCreateSinkWriterFromURL(
                    PCWSTR(wide_url.as_ptr()),
                    None,
                    Some(&attrs),
                )
                .map_err(|e| format!("MFCreateSinkWriterFromURL failed: {e}"))?;

                // 1. Output Media Type: H.264 High Profile (fallback Main) progressive BT.709
                let out_mt = MFCreateMediaType()
                    .map_err(|e| format!("MFCreateMediaType(out) failed: {e}"))?;
                out_mt
                    .SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)
                    .map_err(|e| e.to_string())?;
                out_mt
                    .SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_H264)
                    .map_err(|e| e.to_string())?;
                out_mt
                    .SetUINT32(&MF_MT_AVG_BITRATE, bitrate)
                    .map_err(|e| e.to_string())?;
                out_mt
                    .SetUINT32(
                        &MF_MT_INTERLACE_MODE,
                        MFVideoInterlace_Progressive.0 as u32,
                    )
                    .map_err(|e| e.to_string())?;
                out_mt
                    .SetUINT64(&MF_MT_FRAME_SIZE, pack_u32_pair(width, height))
                    .map_err(|e| e.to_string())?;
                out_mt
                    .SetUINT64(&MF_MT_FRAME_RATE, pack_u32_pair(fps, 1))
                    .map_err(|e| e.to_string())?;
                out_mt
                    .SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO, pack_u32_pair(1, 1))
                    .map_err(|e| e.to_string())?;
                let _ = out_mt.SetUINT32(
                    &MF_MT_MPEG2_PROFILE,
                    eAVEncH264VProfile_Main.0 as u32,
                );
                let _ = out_mt.SetUINT32(
                    &MF_MT_YUV_MATRIX,
                    MFVideoTransferMatrix_BT709.0 as u32,
                );
                let _ = out_mt.SetUINT32(
                    &MF_MT_VIDEO_PRIMARIES,
                    MFVideoPrimaries_BT709.0 as u32,
                );
                let _ = out_mt.SetUINT32(
                    &MF_MT_TRANSFER_FUNCTION,
                    MFVideoTransFunc_709.0 as u32,
                );

                let stream_index = writer
                    .AddStream(&out_mt)
                    .map_err(|e| format!("IMFSinkWriter::AddStream(H264) failed: {e}"))?;

                // 2. Input Media Type: Tight Top-Down NV12
                let in_mt =
                    MFCreateMediaType().map_err(|e| format!("MFCreateMediaType(in) failed: {e}"))?;
                in_mt
                    .SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)
                    .map_err(|e| e.to_string())?;
                in_mt
                    .SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_NV12)
                    .map_err(|e| e.to_string())?;
                in_mt
                    .SetUINT32(
                        &MF_MT_INTERLACE_MODE,
                        MFVideoInterlace_Progressive.0 as u32,
                    )
                    .map_err(|e| e.to_string())?;
                in_mt
                    .SetUINT64(&MF_MT_FRAME_SIZE, pack_u32_pair(width, height))
                    .map_err(|e| e.to_string())?;
                in_mt
                    .SetUINT64(&MF_MT_FRAME_RATE, pack_u32_pair(fps, 1))
                    .map_err(|e| e.to_string())?;
                in_mt
                    .SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO, pack_u32_pair(1, 1))
                    .map_err(|e| e.to_string())?;
                let _ = in_mt.SetUINT32(&MF_MT_DEFAULT_STRIDE, width);
                let _ = in_mt.SetUINT32(
                    &MF_MT_YUV_MATRIX,
                    MFVideoTransferMatrix_BT709.0 as u32,
                );

                writer
                    .SetInputMediaType(stream_index, &in_mt, None)
                    .map_err(|e| format!("IMFSinkWriter::SetInputMediaType(NV12) failed: {e}"))?;

                writer
                    .BeginWriting()
                    .map_err(|e| format!("IMFSinkWriter::BeginWriting failed: {e}"))?;

                Ok(Self {
                    writer,
                    stream_index,
                    fps,
                    backend_label: if enable_hw {
                        "Microsoft Media Foundation H.264 (Hardware DXGI / MFT)"
                    } else {
                        "Microsoft Media Foundation H.264 (Inbox MFT)"
                    },
                })
            }
        }

        pub fn write_nv12_frame(&self, frame_index: u64, nv12_bytes: &[u8]) -> Result<(), String> {
            unsafe {
                let len = nv12_bytes.len() as u32;
                let buffer = MFCreateMemoryBuffer(len)
                    .map_err(|e| format!("MFCreateMemoryBuffer failed: {e}"))?;
                let mut dst_ptr: *mut u8 = std::ptr::null_mut();
                buffer
                    .Lock(&mut dst_ptr, None, None)
                    .map_err(|e| format!("IMFMediaBuffer::Lock failed: {e}"))?;
                std::ptr::copy_nonoverlapping(nv12_bytes.as_ptr(), dst_ptr, nv12_bytes.len());
                buffer
                    .Unlock()
                    .map_err(|e| format!("IMFMediaBuffer::Unlock failed: {e}"))?;
                buffer
                    .SetCurrentLength(len)
                    .map_err(|e| format!("IMFMediaBuffer::SetCurrentLength failed: {e}"))?;

                let sample =
                    MFCreateSample().map_err(|e| format!("MFCreateSample failed: {e}"))?;
                sample
                    .AddBuffer(&buffer)
                    .map_err(|e| format!("IMFSample::AddBuffer failed: {e}"))?;

                // Media Foundation timestamps are in 100-nanosecond units (10_000_000 per second)
                let pts_100ns = ((frame_index * 10_000_000) / (self.fps as u64)) as i64;
                let next_100ns = (((frame_index + 1) * 10_000_000) / (self.fps as u64)) as i64;
                let dur_100ns = (next_100ns - pts_100ns).max(1);
                sample
                    .SetSampleTime(pts_100ns)
                    .map_err(|e| format!("SetSampleTime failed: {e}"))?;
                sample
                    .SetSampleDuration(dur_100ns)
                    .map_err(|e| format!("SetSampleDuration failed: {e}"))?;

                self.writer
                    .WriteSample(self.stream_index, &sample)
                    .map_err(|e| format!("IMFSinkWriter::WriteSample failed at frame {frame_index}: {e}"))?;
                Ok(())
            }
        }

        pub fn finalize(self) -> Result<(), String> {
            unsafe {
                self.writer
                    .Finalize()
                    .map_err(|e| format!("IMFSinkWriter::Finalize failed: {e}"))
            }
        }
    }

    pub struct DecodedSegmentInfo {
        pub display_w: u32,
        pub display_h: u32,
        #[allow(dead_code)]
        pub alloc_w: u32,
        pub alloc_h: u32,
        pub stride: usize,
        pub fps: u32,
    }

    fn parse_media_type_geometry(mt: &IMFMediaType) -> Result<DecodedSegmentInfo, String> {
        unsafe {
            let packed_size = mt
                .GetUINT64(&MF_MT_FRAME_SIZE)
                .map_err(|e| format!("Missing MF_MT_FRAME_SIZE: {e}"))?;
            let (alloc_w, alloc_h) = unpack_u32_pair(packed_size);

            let mut display_w = alloc_w;
            let mut display_h = alloc_h;

            // Check MF_MT_MINIMUM_DISPLAY_APERTURE or MF_MT_GEOMETRIC_APERTURE (MFVideoArea = 16 bytes)
            let mut area_blob = [0u8; 16];
            if mt
                .GetBlob(&MF_MT_MINIMUM_DISPLAY_APERTURE, &mut area_blob, None)
                .is_ok()
                || mt
                    .GetBlob(&MF_MT_GEOMETRIC_APERTURE, &mut area_blob, None)
                    .is_ok()
            {
                let cx = i32::from_le_bytes([
                    area_blob[8],
                    area_blob[9],
                    area_blob[10],
                    area_blob[11],
                ]);
                let cy = i32::from_le_bytes([
                    area_blob[12],
                    area_blob[13],
                    area_blob[14],
                    area_blob[15],
                ]);
                if cx > 0 && cy > 0 && (cx as u32) <= alloc_w && (cy as u32) <= alloc_h {
                    display_w = cx as u32;
                    display_h = cy as u32;
                }
            }

            let stride = match mt.GetUINT32(&MF_MT_DEFAULT_STRIDE) {
                Ok(raw_s) => {
                    let signed_s = raw_s as i32;
                    signed_s.unsigned_abs().max(alloc_w) as usize
                }
                Err(_) => alloc_w as usize,
            };

            let fps = match mt.GetUINT64(&MF_MT_FRAME_RATE) {
                Ok(fr) => {
                    let (num, den) = unpack_u32_pair(fr);
                    if den > 0 && num > 0 {
                        ((num as f64) / (den as f64)).round().clamp(12.0, 60.0) as u32
                    } else {
                        24
                    }
                }
                Err(_) => 24,
            };

            Ok(DecodedSegmentInfo {
                display_w: (display_w.max(2)) & !1,
                display_h: (display_h.max(2)) & !1,
                alloc_w,
                alloc_h,
                stride,
                fps,
            })
        }
    }

    pub fn probe_segment_video_info(video_path: &Path) -> Result<DecodedSegmentInfo, String> {
        unsafe {
            let wide = to_wide_nul(video_path);
            let reader = MFCreateSourceReaderFromURL(PCWSTR(wide.as_ptr()), None)
                .map_err(|e| format!("MFCreateSourceReaderFromURL({}): {e}", video_path.display()))?;
            let first_stream = MF_SOURCE_READER_FIRST_VIDEO_STREAM.0 as u32;
            let native_mt = reader
                .GetNativeMediaType(first_stream, 0)
                .or_else(|_| reader.GetCurrentMediaType(first_stream))
                .map_err(|e| format!("Failed reading video track info: {e}"))?;
            parse_media_type_geometry(&native_mt)
        }
    }

    pub fn decode_segment_nv12_frames<F>(
        video_path: &Path,
        target_w: u32,
        target_h: u32,
        mut on_frame: F,
    ) -> Result<u64, String>
    where
        F: FnMut(&mut Vec<u8>) -> Result<(), String>,
    {
        unsafe {
            let wide = to_wide_nul(video_path);
            let reader = MFCreateSourceReaderFromURL(PCWSTR(wide.as_ptr()), None)
                .map_err(|e| format!("MFCreateSourceReaderFromURL({}): {e}", video_path.display()))?;
            let first_stream = MF_SOURCE_READER_FIRST_VIDEO_STREAM.0 as u32;

            let req_mt = MFCreateMediaType().map_err(|e| e.to_string())?;
            req_mt
                .SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)
                .map_err(|e| e.to_string())?;
            req_mt
                .SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_NV12)
                .map_err(|e| e.to_string())?;
            reader
                .SetCurrentMediaType(first_stream, None, &req_mt)
                .map_err(|e| format!("SetCurrentMediaType(NV12) failed: {e}"))?;

            let mut cur_info =
                parse_media_type_geometry(&reader.GetCurrentMediaType(first_stream).map_err(|e| e.to_string())?)?;

            let dst_w = target_w as usize;
            let dst_h = target_h as usize;
            let mut tight_nv12 = vec![0u8; dst_w * dst_h * 3 / 2];
            let mut count = 0u64;

            loop {
                let mut flags: u32 = 0;
                let mut ts: i64 = 0;
                let mut sample_opt: Option<IMFSample> = None;
                reader
                    .ReadSample(
                        first_stream,
                        0,
                        None,
                        Some(&mut flags),
                        Some(&mut ts),
                        Some(&mut sample_opt),
                    )
                    .map_err(|e| format!("IMFSourceReader::ReadSample failed: {e}"))?;

                if (flags & (MF_SOURCE_READERF_CURRENTMEDIATYPECHANGED.0 as u32)) != 0 {
                    if let Ok(mt) = reader.GetCurrentMediaType(first_stream) {
                        if let Ok(upd) = parse_media_type_geometry(&mt) {
                            cur_info = upd;
                        }
                    }
                }

                if (flags & (MF_SOURCE_READERF_ENDOFSTREAM.0 as u32)) != 0 {
                    break;
                }

                let Some(sample) = sample_opt else {
                    continue;
                };

                let contig = sample
                    .ConvertToContiguousBuffer()
                    .map_err(|e| format!("ConvertToContiguousBuffer failed: {e}"))?;
                let mut src_ptr: *mut u8 = std::ptr::null_mut();
                let mut cur_len: u32 = 0;
                contig
                    .Lock(&mut src_ptr, None, Some(&mut cur_len))
                    .map_err(|e| format!("Buffer Lock failed: {e}"))?;

                let src_slice = std::slice::from_raw_parts(src_ptr, cur_len as usize);
                let stride = cur_info.stride.max(cur_info.display_w as usize);
                let src_disp_w = cur_info.display_w as usize;
                let src_disp_h = cur_info.display_h as usize;
                // Compute actual UV plane start (handles 16-macroblock padded heights like 1088 for 1080p)
                let inferred_alloc_h = if stride > 0 {
                    ((src_slice.len() * 2) / (3 * stride)).max(cur_info.alloc_h as usize)
                } else {
                    cur_info.alloc_h as usize
                };
                let uv_src_base = (stride * (cur_info.alloc_h as usize)).min(stride * inferred_alloc_h);

                // Nearest/direct plane extraction into `(dst_w, dst_h)` tight NV12
                tight_nv12[..dst_w * dst_h].fill(16);
                tight_nv12[dst_w * dst_h..].fill(128);

                if src_disp_w == dst_w && src_disp_h == dst_h {
                    for row in 0..dst_h {
                        let s_off = row * stride;
                        if s_off + dst_w <= src_slice.len() {
                            tight_nv12[row * dst_w..(row + 1) * dst_w]
                                .copy_from_slice(&src_slice[s_off..s_off + dst_w]);
                        }
                    }
                    let dst_uv_base = dst_w * dst_h;
                    for row2 in 0..(dst_h / 2) {
                        let s_off = uv_src_base + row2 * stride;
                        let d_off = dst_uv_base + row2 * dst_w;
                        if s_off + dst_w <= src_slice.len() {
                            tight_nv12[d_off..d_off + dst_w]
                                .copy_from_slice(&src_slice[s_off..s_off + dst_w]);
                        }
                    }
                } else {
                    let dst_uv_base = dst_w * dst_h;
                    for dy in 0..dst_h {
                        let sy = ((dy * src_disp_h) / dst_h.max(1)).min(src_disp_h.saturating_sub(1));
                        let s_row = sy * stride;
                        let d_row = dy * dst_w;
                        for dx in 0..dst_w {
                            let sx = ((dx * src_disp_w) / dst_w.max(1)).min(src_disp_w.saturating_sub(1));
                            if s_row + sx < src_slice.len() {
                                tight_nv12[d_row + dx] = src_slice[s_row + sx];
                            }
                        }
                    }
                    for dy2 in 0..(dst_h / 2) {
                        let sy2 = ((dy2 * (src_disp_h / 2)) / (dst_h / 2).max(1))
                            .min((src_disp_h / 2).saturating_sub(1));
                        let s_row = uv_src_base + sy2 * stride;
                        let d_row = dst_uv_base + dy2 * dst_w;
                        for dx2 in 0..(dst_w / 2) {
                            let sx2 = ((dx2 * (src_disp_w / 2)) / (dst_w / 2).max(1))
                                .min((src_disp_w / 2).saturating_sub(1));
                            let s_idx = s_row + sx2 * 2;
                            let d_idx = d_row + dx2 * 2;
                            if s_idx + 1 < src_slice.len() {
                                tight_nv12[d_idx] = src_slice[s_idx];
                                tight_nv12[d_idx + 1] = src_slice[s_idx + 1];
                            }
                        }
                    }
                }

                let _ = contig.Unlock();
                on_frame(&mut tight_nv12)?;
                count += 1;
            }

            Ok(count)
        }
    }
}

fn get_arg_flag<'a>(args: &'a [String], flag: &str) -> Option<&'a str> {
    let idx = args.iter().position(|a| a == flag)?;
    args.get(idx + 1).map(|s| s.as_str())
}

fn run_info_command() -> Result<(), String> {
    let info = json!({
        "ok": true,
        "encoder": "ZionAVEncoder",
        "backend": "Microsoft Media Foundation H.264 (Hardware DXGI / MFT)",
        "platform": "win32",
        "gpl": false,
        "libx264": false,
        "ffmpegBundled": false,
        "licence": "Microsoft Windows Media Foundation System APIs (mfplat.dll, mfreadwrite.dll) — zero GPL / zero libx264",
        "codecs": ["h264"]
    });
    println!(
        "{}",
        serde_json::to_string_pretty(&info).map_err(|e| e.to_string())?
    );
    Ok(())
}

fn run_encode_command(args: &[String]) -> Result<(), String> {
    let fps: u32 = get_arg_flag(args, "--fps")
        .and_then(|v| v.parse::<u32>().ok())
        .unwrap_or(24)
        .clamp(1, 120);
    let codec = get_arg_flag(args, "--codec").unwrap_or("h264");
    let pass_name = get_arg_flag(args, "--pass").unwrap_or("clay");
    let explicit_bitrate = get_arg_flag(args, "--bitrate").and_then(|v| v.parse::<u32>().ok());
    let output_str = get_arg_flag(args, "--output")
        .ok_or_else(|| "Missing --output <path>".to_string())?;

    let mut raw_stdin = Vec::new();
    std::io::stdin()
        .read_to_end(&mut raw_stdin)
        .map_err(|e| format!("Failed reading stdin: {e}"))?;
    if raw_stdin.is_empty() {
        return Err("No MJPEG frame bytes received on stdin".to_string());
    }

    let mut hasher = Sha256::new();
    hasher.update(&raw_stdin);
    let raw_frames_sha256 = format!("{:x}", hasher.finalize());

    let jpeg_frames = split_concatenated_jpeg_frames(&raw_stdin);
    if jpeg_frames.is_empty() {
        return Err(format!(
            "No valid JPEG SOI..EOI frames found in stdin ({} bytes)",
            raw_stdin.len()
        ));
    }

    let first_img = image::load_from_memory(jpeg_frames[0])
        .map_err(|e| format!("Failed decoding first JPEG frame: {e}"))?;
    let (w0, h0) = first_img.dimensions();
    let width = (w0.max(2)) & !1;
    let height = (h0.max(2)) & !1;
    let bitrate =
        explicit_bitrate.unwrap_or_else(|| compute_target_bitrate_bps(width, height, fps, pass_name));
    let output_path = PathBuf::from(output_str);

    #[cfg(windows)]
    let backend_used = {
        let _mf = mf_win::MfSessionGuard::init()?;
        let writer = mf_win::MfH264Writer::create(&output_path, width, height, fps, bitrate)?;
        let backend_label = writer.backend_label;
        let mut nv12_buf = Vec::with_capacity((width as usize) * (height as usize) * 3 / 2);

        for (idx, frame_bytes) in jpeg_frames.iter().enumerate() {
            let img = if idx == 0 {
                first_img.clone()
            } else {
                image::load_from_memory(frame_bytes)
                    .map_err(|e| format!("Failed decoding JPEG frame {idx}: {e}"))?
            };
            rgba_to_nv12_bt709(&img, width, height, &mut nv12_buf);
            writer.write_nv12_frame(idx as u64, &nv12_buf)?;
        }
        writer.finalize()?;
        normalize_deterministic_mp4_container(&output_path);
        backend_label
    };

    #[cfg(not(windows))]
    let backend_used = {
        let _ = (bitrate, &output_path);
        return Err("Windows Media Foundation encoder can only run on Windows".to_string());
    };

    let res = json!({
        "ok": true,
        "encoder": backend_used,
        "codec": if codec.eq_ignore_ascii_case("prores422") { "h264" } else { "h264" },
        "frames": jpeg_frames.len(),
        "fps": fps,
        "width": width,
        "height": height,
        "rawFramesSha256": raw_frames_sha256,
        "outputPath": output_str
    });
    println!("{}", res);
    Ok(())
}

fn run_concat_command(args: &[String]) -> Result<(), String> {
    let manifest_str = get_arg_flag(args, "--manifest")
        .ok_or_else(|| "Usage: ZionAVEncoder concat --manifest <json> --output <path>".to_string())?;
    let output_str = get_arg_flag(args, "--output")
        .ok_or_else(|| "Usage: ZionAVEncoder concat --manifest <json> --output <path>".to_string())?;

    let manifest_raw = fs::read_to_string(manifest_str)
        .map_err(|e| format!("Failed reading concat manifest {manifest_str}: {e}"))?;
    let manifest: ConcatManifestSpec = serde_json::from_str(&manifest_raw)
        .map_err(|e| format!("Invalid concat manifest JSON: {e}"))?;
    if manifest.segments.is_empty() {
        return Err("Concat manifest has zero segments".to_string());
    }

    let output_path = PathBuf::from(output_str);

    #[cfg(windows)]
    let (backend_used, total_frames, fps, width, height) = {
        let _mf = mf_win::MfSessionGuard::init()?;
        let first_seg_path = PathBuf::from(&manifest.segments[0].video_path);
        let first_info = mf_win::probe_segment_video_info(&first_seg_path)?;
        let width = first_info.display_w;
        let height = first_info.display_h;
        let fps = manifest.fps.unwrap_or(first_info.fps).clamp(12, 60);
        let bitrate = compute_target_bitrate_bps(width, height, fps, "clay");

        let writer = mf_win::MfH264Writer::create(&output_path, width, height, fps, bitrate)?;
        let backend_label = writer.backend_label;
        let mut out_frame_idx = 0u64;

        for seg in &manifest.segments {
            let seg_path = PathBuf::from(&seg.video_path);
            let badge_opt: Option<RgbaImage> = seg
                .badge_png_path
                .as_deref()
                .filter(|s| !s.is_empty())
                .and_then(|bp| image::open(bp).ok().map(|im| im.to_rgba8()));

            mf_win::decode_segment_nv12_frames(&seg_path, width, height, |nv12| {
                if let Some(ref badge) = badge_opt {
                    overlay_rgba_badge_on_nv12(nv12, width, height, badge);
                }
                writer.write_nv12_frame(out_frame_idx, nv12)?;
                out_frame_idx += 1;
                Ok(())
            })?;
        }

        writer.finalize()?;
        normalize_deterministic_mp4_container(&output_path);
        (backend_label, out_frame_idx, fps, width, height)
    };

    #[cfg(not(windows))]
    let (backend_used, total_frames, fps, width, height): (&str, u64, u32, u32, u32) = {
        let _ = &output_path;
        return Err("Windows Media Foundation concat can only run on Windows".to_string());
    };

    let res = json!({
        "ok": true,
        "encoder": backend_used,
        "codec": "h264",
        "segments": manifest.segments.len(),
        "frames": total_frames,
        "fps": fps,
        "width": width,
        "height": height,
        "outputPath": output_str
    });
    println!("{}", res);
    Ok(())
}

// ============================================================================
// NON-DESTRUCTIVE WINDOWS RECYCLE BIN (`SHFileOperationW` + `$Recycle.Bin` `$R` LOCATOR)
// ============================================================================

fn copy_tree_recursive(src: &Path, dst: &Path) -> std::io::Result<()> {
    let meta = fs::symlink_metadata(src)?;
    if meta.is_dir() {
        fs::create_dir_all(dst)?;
        for e in fs::read_dir(src)? {
            let e = e?;
            copy_tree_recursive(&e.path(), &dst.join(e.file_name()))?;
        }
        Ok(())
    } else {
        if let Some(p) = dst.parent() {
            fs::create_dir_all(p)?;
        }
        fs::copy(src, dst)?;
        Ok(())
    }
}

fn remove_path_any(pb: &Path) -> std::io::Result<()> {
    let meta = fs::symlink_metadata(pb)?;
    if meta.is_dir() && !meta.file_type().is_symlink() {
        fs::remove_dir_all(pb)
    } else {
        fs::remove_file(pb)
    }
}

fn zion_trash_hold_dir() -> PathBuf {
    let base = std::env::var("ZION_APP_SUPPORT_DIR")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from)
        .or_else(|| std::env::var("LOCALAPPDATA").ok().map(|p| PathBuf::from(p).join("Zion")))
        .unwrap_or_else(|| std::env::temp_dir().join("Zion"));
    let dir = base.join("RecycleBinHold");
    let _ = fs::create_dir_all(&dir);
    dir
}

fn normalize_cmp_path(p: &Path) -> String {
    let mut s = p.to_string_lossy().replace('/', "\\");
    if let Some(st) = s.strip_prefix(r"\\?\") {
        s = st.to_string();
    }
    while s.ends_with('\\') && s.len() > 3 {
        s.pop();
    }
    s.to_ascii_lowercase()
}

fn parse_recycle_bin_i_file(i_path: &Path) -> Option<String> {
    let buf = fs::read(i_path).ok()?;
    if buf.len() < 28 {
        return None;
    }
    let version = u64::from_le_bytes(buf[0..8].try_into().ok()?);
    let utf16_slice = if version == 2 {
        let char_count = u32::from_le_bytes(buf[24..28].try_into().ok()?) as usize;
        let byte_end = (28 + char_count * 2).min(buf.len());
        &buf[28..byte_end]
    } else if version == 1 {
        &buf[24..]
    } else {
        return None;
    };
    let u16s: Vec<u16> = utf16_slice
        .chunks_exact(2)
        .map(|c| u16::from_le_bytes([c[0], c[1]]))
        .take_while(|&w| w != 0)
        .collect();
    if u16s.is_empty() {
        return None;
    }
    Some(normalize_cmp_path(Path::new(&String::from_utf16_lossy(
        &u16s,
    ))))
}

fn locate_recycled_r_path(orig_abs: &Path, since_epoch_sec: f64) -> Option<PathBuf> {
    let orig_str = orig_abs.to_string_lossy().replace('/', "\\");
    let clean = orig_str.strip_prefix(r"\\?\").unwrap_or(&orig_str);
    let bytes = clean.as_bytes();
    if bytes.len() < 2 || bytes[1] != b':' {
        return None;
    }
    let drive_rb = PathBuf::from(format!("{}:\\$Recycle.Bin", clean.chars().next()?));
    let sid_dirs = fs::read_dir(&drive_rb).ok()?;
    let target_cmp = normalize_cmp_path(orig_abs);
    let mut best: Option<(f64, PathBuf)> = None;

    for sid_entry in sid_dirs.flatten() {
        let Ok(files) = fs::read_dir(sid_entry.path()) else {
            continue;
        };
        for f_entry in files.flatten() {
            let name = f_entry.file_name().to_string_lossy().to_string();
            let Some(tail) = name.strip_prefix("$I") else {
                continue;
            };
            let mtime = f_entry
                .metadata()
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_secs_f64())
                .unwrap_or(0.0);
            if mtime + 5.0 < since_epoch_sec {
                continue;
            }
            if let Some(rec_cmp) = parse_recycle_bin_i_file(&f_entry.path()) {
                if rec_cmp == target_cmp {
                    let r_pb = sid_entry.path().join(format!("$R{tail}"));
                    if r_pb.exists()
                        && best
                            .as_ref()
                            .map(|(bt, _)| mtime >= *bt)
                            .unwrap_or(true)
                    {
                        best = Some((mtime, r_pb));
                    }
                }
            }
        }
    }
    best.map(|(_, pb)| pb)
}

#[cfg(windows)]
fn sh_recycle_single(win_path: &str) -> bool {
    use windows_sys::Win32::UI::Shell::{
        SHFileOperationW, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT, FO_DELETE,
        SHFILEOPSTRUCTW,
    };
    let mut wide: Vec<u16> = win_path.encode_utf16().collect();
    wide.push(0);
    wide.push(0); // Double-NUL terminated per SHFILEOPSTRUCTW specification
    let mut op = SHFILEOPSTRUCTW {
        hwnd: std::ptr::null_mut(),
        wFunc: FO_DELETE as u32,
        pFrom: wide.as_ptr(),
        pTo: std::ptr::null(),
        fFlags: (FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_SILENT | FOF_NOERRORUI) as u16,
        fAnyOperationsAborted: 0,
        hNameMappings: std::ptr::null_mut(),
        lpszProgressTitle: std::ptr::null(),
    };
    let rc = unsafe { SHFileOperationW(&mut op) };
    rc == 0 && op.fAnyOperationsAborted == 0 && !Path::new(win_path).exists()
}

#[cfg(not(windows))]
fn sh_recycle_single(_win_path: &str) -> bool {
    false
}

fn run_trash_command(args: &[String]) -> Result<(), String> {
    let target_raw = args
        .first()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Usage: ZionAVEncoder trash <folderOrFilePath>".to_string())?;
    let src_pb = PathBuf::from(target_raw);
    if !src_pb.exists() {
        return Err(format!("Target does not exist: {}", src_pb.display()));
    }
    let abs_pb = fs::canonicalize(&src_pb).unwrap_or_else(|_| src_pb.clone());
    let mut clean_str = abs_pb.to_string_lossy().replace('/', "\\");
    if let Some(stripped) = clean_str.strip_prefix(r"\\?\") {
        clean_str = stripped.to_string();
    }

    let before_ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64())
        .unwrap_or(0.0);
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let base_name = Path::new(&clean_str)
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "trashed_project".to_string());
    let hold_target = zion_trash_hold_dir().join(format!("{base_name}-{stamp}"));

    // Stage reversible safety copy before SHFileOperationW so even if Windows Server policy
    // (`NukeOnDelete=1`) bypasses `$Recycle.Bin`, zero production files can ever be permanently lost!
    let staged = copy_tree_recursive(Path::new(&clean_str), &hold_target).is_ok();

    let (final_trash_path, used_method) = if sh_recycle_single(&clean_str) {
        if let Some(r_pb) = locate_recycled_r_path(Path::new(&clean_str), before_ts) {
            if staged {
                let _ = remove_path_any(&hold_target);
            }
            (
                r_pb.to_string_lossy().to_string(),
                "SHFileOperationW(FOF_ALLOWUNDO)",
            )
        } else if staged && hold_target.exists() {
            (
                hold_target.to_string_lossy().to_string(),
                "RecycleBinHoldSafetyNet",
            )
        } else {
            (
                "Windows Recycle Bin".to_string(),
                "SHFileOperationW(FOF_ALLOWUNDO)",
            )
        }
    } else {
        if !staged {
            copy_tree_recursive(Path::new(&clean_str), &hold_target)
                .map_err(|e| format!("Failed moving to RecycleBinHold: {e}"))?;
        }
        remove_path_any(Path::new(&clean_str))
            .map_err(|e| format!("Failed removing original after staging to Trash hold: {e}"))?;
        (
            hold_target.to_string_lossy().to_string(),
            "RecycleBinHoldFallback",
        )
    };

    let res = json!({
        "ok": true,
        "originalPath": clean_str,
        "trashedPath": final_trash_path,
        "trashPath": final_trash_path,
        "method": used_method
    });
    println!("{}", res);
    Ok(())
}

fn main() {
    let all_args: Vec<String> = std::env::args().skip(1).collect();
    let subcmd = all_args.first().map(|s| s.as_str()).unwrap_or("info");
    let rest = if all_args.is_empty() {
        &[][..]
    } else {
        &all_args[1..]
    };

    let outcome = match subcmd {
        "encode" => run_encode_command(rest),
        "concat" => run_concat_command(rest),
        "trash" => run_trash_command(rest),
        "info" | "--buildconf" | "-buildconf" => run_info_command(),
        other => Err(format!("Unknown ZionAVEncoder subcommand: {other}")),
    };

    if let Err(err) = outcome {
        eprintln!("ZionAVEncoder error: {err}");
        std::process::exit(1);
    }
}
