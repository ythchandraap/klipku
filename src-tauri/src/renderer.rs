use std::path::Path;
use std::process::Stdio;
use tokio::process::Command;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use serde_json::Value;

use crate::reframe::{FaceDetector, POVTracker};

pub struct VideoMetadata {
    pub width: u32,
    pub height: u32,
    pub fps: String,
    pub total_frames: Option<u64>,
}

pub async fn get_video_metadata(
    video_path: &Path,
    ffprobe_path: &Path,
) -> Result<VideoMetadata, String> {
    let output = Command::new(ffprobe_path)
        .args(&[
            "-v", "error",
            "-select_streams", "v:0",
            "-show_entries", "stream=width,height,avg_frame_rate,nb_frames",
            "-of", "json",
            &video_path.to_string_lossy(),
        ])
        .output()
        .await
        .map_err(|e| format!("Failed to run ffprobe: {}", e))?;

    if !output.status.success() {
        return Err(format!(
            "ffprobe exited with error: {}",
            String::from_utf8_lossy(&output.stderr)
        ));
    }

    let json_str = String::from_utf8(output.stdout).map_err(|e| e.to_string())?;
    let val: Value = serde_json::from_str(&json_str)
        .map_err(|e| format!("Failed to parse ffprobe JSON: {}", e))?;

    let stream = val["streams"]
        .get(0)
        .ok_or_else(|| "No video stream found in metadata".to_string())?;

    let width = stream["width"]
        .as_u64()
        .ok_or_else(|| "Width not found".to_string())? as u32;

    let height = stream["height"]
        .as_u64()
        .ok_or_else(|| "Height not found".to_string())? as u32;

    let fps = stream["avg_frame_rate"]
        .as_str()
        .ok_or_else(|| "avg_frame_rate not found".to_string())?
        .to_string();

    let total_frames = stream["nb_frames"]
        .as_str()
        .and_then(|s| s.parse::<u64>().ok());

    Ok(VideoMetadata {
        width,
        height,
        fps,
        total_frames,
    })
}

pub async fn render_cropped_video(
    video_path: &Path,
    audio_path: &Path,
    srt_path: Option<&Path>,
    output_path: &Path,
    ffmpeg_path: &Path,
    ffprobe_path: &Path,
    detector_model_path: &Path,
    subtitle_color: &str,
    subtitle_size: u32,
    subtitle_font: &str,
    subtitle_outline_color: &str,
    subtitle_margin_v: u32,
    is_pov: bool,
    alpha: f32,
    channel_name: Option<String>,
    mut progress_callback: impl FnMut(f32) + Send + 'static,
) -> Result<(), String> {
    let metadata = get_video_metadata(video_path, ffprobe_path).await?;
    let frame_w = metadata.width;
    let frame_h = metadata.height;
    
    // H.264 with yuv420p requires even dimensions.
    let crop_h = frame_h & !1;
    let target_w = ((crop_h as f64 * 9.0 / 32.0).round() as u32) * 2;
    let crop_w = target_w.min(frame_w & !1);
    if crop_w == 0 || crop_h == 0 {
        return Err("Video dimensions are too small for a vertical H.264 crop".to_string());
    }

    let subtitle_dir = if let Some(srt) = srt_path {
        let dir = tempfile::tempdir().map_err(|e| format!("Failed to create subtitle directory: {e}"))?;
        tokio::fs::copy(srt, dir.path().join("subs.srt"))
            .await
            .map_err(|e| format!("Failed to prepare SRT file: {e}"))?;
        Some(dir)
    } else {
        None
    };

    // Convert hex #RRGGBB to ASS format &H00BBGGRR&
    let b = if subtitle_color.len() >= 7 { &subtitle_color[5..7] } else { "00" };
    let g = if subtitle_color.len() >= 5 { &subtitle_color[3..5] } else { "00" };
    let r = if subtitle_color.len() >= 3 { &subtitle_color[1..3] } else { "00" };
    let ass_color = format!("&H00{}{}{}&", b, g, r);

    let ob = if subtitle_outline_color.len() >= 7 { &subtitle_outline_color[5..7] } else { "00" };
    let og = if subtitle_outline_color.len() >= 5 { &subtitle_outline_color[3..5] } else { "00" };
    let or = if subtitle_outline_color.len() >= 3 { &subtitle_outline_color[1..3] } else { "00" };
    let ass_outline = format!("&H00{}{}{}&", ob, og, or);
    
    let filter_arg = if subtitle_dir.is_some() {
        format!(
            "subtitles=subs.srt:force_style='Fontname={},Fontsize={},PrimaryColour={},OutlineColour={},Outline=2,Shadow=1,MarginV={}'",
            subtitle_font, subtitle_size, ass_color, ass_outline, subtitle_margin_v
        )
    } else {
        String::new()
    };

    let mut metadata_args = vec![
        "-metadata".to_string(), "title=KlipKu Export".to_string(),
        "-metadata".to_string(), "comment=Dibuat dengan KlipKu".to_string(),
    ];
    if let Some(name) = channel_name {
        let name_str = name.trim();
        if !name_str.is_empty() {
            metadata_args.push("-metadata".to_string());
            metadata_args.push(format!("artist={}", name_str));
            metadata_args.push("-metadata".to_string());
            metadata_args.push(format!("copyright=Hak Cipta {}", name_str));
        }
    }

    if !is_pov {
        // FAST PATH: Do static crop using ffmpeg native filter directly (100x faster)
        progress_callback(10.0);
        
        let center_x = (frame_w - crop_w) / 2;
        let center_y = (frame_h - crop_h) / 2;
        
        let mut crop_filter = format!("crop={}:{}:{}:{}", crop_w, crop_h, center_x, center_y);
        if !filter_arg.is_empty() {
            crop_filter = format!("{},{}", crop_filter, filter_arg);
        }
        
        let mut cmd = Command::new(ffmpeg_path);
        cmd.args(&[
            "-y",
            "-i", &video_path.to_string_lossy(),
            "-i", &audio_path.to_string_lossy(),
            "-vf", &crop_filter,
            "-c:v", "libx264",
            "-preset", "fast",
            "-c:a", "aac",
            "-shortest",
        ]);
        cmd.args(&metadata_args);
        cmd.arg(&output_path.to_string_lossy().to_string());
        
        if let Some(dir) = &subtitle_dir {
            cmd.current_dir(dir.path());
        }
        cmd.stdout(Stdio::null());
        cmd.stderr(Stdio::null());
        
        let status = cmd.status().await.map_err(|e| format!("Failed to spawn ffmpeg fast-path: {}", e))?;
        if !status.success() {
            return Err("FFmpeg static crop processing failed".to_string());
        }
        
        progress_callback(100.0);
    } else {
        // POV PATH: Slow rawvideo decoding and face tracking
        let detector = FaceDetector::new(detector_model_path)?;
        let mut tracker = POVTracker::new(frame_w, crop_w, alpha);
        
        let mut reader_cmd = Command::new(ffmpeg_path);
        reader_cmd.args(&[
            "-y",
            "-i", &video_path.to_string_lossy(),
            "-f", "image2pipe",
            "-pix_fmt", "rgb24",
            "-vcodec", "rawvideo",
            "-",
        ]);
        reader_cmd.stdout(Stdio::piped());
        reader_cmd.stderr(Stdio::null());
        
        let mut reader_child = reader_cmd.spawn().map_err(|e| format!("Failed to spawn ffmpeg reader: {}", e))?;
        let mut stdout_pipe = reader_child.stdout.take().unwrap();
        
        let mut writer_cmd = Command::new(ffmpeg_path);
        
        let mut writer_args = vec![
            "-y".to_string(),
            "-f".to_string(), "rawvideo".to_string(),
            "-pix_fmt".to_string(), "rgb24".to_string(),
            "-s".to_string(), format!("{}x{}", crop_w, crop_h),
            "-r".to_string(), metadata.fps.clone(),
            "-i".to_string(), "-".to_string(),
            "-i".to_string(), audio_path.to_string_lossy().to_string(),
        ];
        
        if !filter_arg.is_empty() {
            writer_args.push("-vf".to_string());
            writer_args.push(filter_arg);
        }
        
        writer_args.push("-c:v".to_string());
        writer_args.push("libx264".to_string());
        writer_args.push("-preset".to_string());
        writer_args.push("fast".to_string());
        writer_args.push("-threads".to_string());
        writer_args.push("0".to_string());
        writer_args.push("-pix_fmt".to_string());
        writer_args.push("yuv420p".to_string());
        writer_args.push("-c:a".to_string());
        writer_args.push("aac".to_string());
        writer_args.push("-shortest".to_string());
        
        writer_args.extend(metadata_args);
        writer_args.push(output_path.to_string_lossy().to_string());
        
        writer_cmd.args(&writer_args);
        if let Some(dir) = &subtitle_dir {
            writer_cmd.current_dir(dir.path());
        }
        writer_cmd.stdin(Stdio::piped());
        writer_cmd.stdout(Stdio::null());
        writer_cmd.stderr(Stdio::null());
        
        let mut writer_child = writer_cmd.spawn().map_err(|e| format!("Failed to spawn ffmpeg writer: {}", e))?;
        let mut stdin_pipe = writer_child.stdin.take().unwrap();
        
        let frame_size = (frame_w * frame_h * 3) as usize;
        let mut buffer = vec![0u8; frame_size];
        let mut frame_count: u64 = 0;
        let mut face_box = None;
        
        let total_frames_val = metadata.total_frames.unwrap_or(100);
        
        while let Ok(bytes_read) = stdout_pipe.read_exact(&mut buffer).await {
            if bytes_read == 0 {
                break;
            }
            
            frame_count += 1;
            
            if frame_count % 3 == 0 || frame_count == 1 {
                face_box = detector.detect_face(&buffer, frame_w, frame_h);
            }
            
            let crop_x = tracker.update(face_box, frame_w);
            
            let mut cropped_frame = vec![0u8; (crop_w * crop_h * 3) as usize];
            for y in 0..crop_h {
                let src_offset = ((y * frame_w + crop_x) * 3) as usize;
                let dest_offset = (y * crop_w * 3) as usize;
                let len = (crop_w * 3) as usize;
                cropped_frame[dest_offset..dest_offset+len].copy_from_slice(&buffer[src_offset..src_offset+len]);
            }
            
            if let Err(_) = stdin_pipe.write_all(&cropped_frame).await {
                break;
            }
            
            let pct = (frame_count as f32 / total_frames_val as f32) * 100.0;
            progress_callback(pct.min(100.0));
        }
        
        drop(stdin_pipe);
        drop(stdout_pipe);
        let _ = reader_child.wait().await;
        let status = writer_child.wait().await.map_err(|e| format!("Failed to wait for FFmpeg: {e}"))?;
        if !status.success() {
            return Err(format!("FFmpeg Smart POV export failed ({status})"));
        }
    }

    Ok(())
}
