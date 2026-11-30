use std::path::PathBuf;
use serde::{Serialize, Deserialize};
use tauri::{AppHandle, Emitter};
use tauri_plugin_dialog::DialogExt;
use tokio::fs;

mod utils;
mod downloader;
mod transcriber;
mod reframe;
mod renderer;
mod clip_analysis;
mod clip_transcript;
mod clip_preview;
mod clip_layers;

use clip_analysis::{analyze_clip_candidates, reassess_clip_candidate};

#[derive(Serialize, Deserialize, Clone)]
struct ProgressPayload {
    task: String,
    progress: f32,
    message: String,
}

#[derive(Serialize, Deserialize, Debug)]
struct ToolStatus {
    ffmpeg: bool,
    ffprobe: bool,
    yt_dlp: bool,
    yunet: bool,
    whisper_model: bool,
    whisper_cli: bool,
}

#[tauri::command]
async fn check_status(app: AppHandle) -> Result<ToolStatus, String> {
    let ffmpeg = utils::get_tool_path(&app, "ffmpeg").is_ok();
    let ffprobe = utils::get_tool_path(&app, "ffprobe").is_ok();
    let yt_dlp = utils::get_tool_path(&app, "yt-dlp").is_ok();
    
    let models_dir = utils::get_models_dir(&app)?;
    let yunet = models_dir.join("face_detection_yunet_2023mar.onnx").exists();
    let whisper_model = models_dir.join("ggml-tiny.bin").exists();
    
    let whisper_cli = utils::get_tool_path(&app, "whisper-cli").is_ok();
    
    Ok(ToolStatus {
        ffmpeg,
        ffprobe,
        yt_dlp,
        yunet,
        whisper_model,
        whisper_cli,
    })
}

#[tauri::command]
async fn install_tools(app: AppHandle) -> Result<(), String> {
    let bin_dir = utils::get_bin_dir(&app)?;
    let models_dir = utils::get_models_dir(&app)?;
    
    fs::create_dir_all(&bin_dir).await.map_err(|e| e.to_string())?;
    fs::create_dir_all(&models_dir).await.map_err(|e| e.to_string())?;
    
    let temp_dir = tempfile::tempdir().map_err(|e| e.to_string())?;
    
    // 1. Download yt-dlp.exe
    if utils::get_tool_path(&app, "yt-dlp").is_err() {
        let app_clone = app.clone();
        app.emit("tool-install-progress", ProgressPayload {
            task: "yt-dlp".to_string(),
            progress: 0.0,
            message: "Mengunduh yt-dlp...".to_string(),
        }).unwrap();
        
        let yt_dlp_url = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe";
        let dest = bin_dir.join("yt-dlp.exe");
        utils::download_file_with_progress(yt_dlp_url, &dest, move |p| {
            app_clone.emit("tool-install-progress", ProgressPayload {
                task: "yt-dlp".to_string(),
                progress: p,
                message: format!("Mengunduh yt-dlp... {:.1}%", p),
            }).unwrap();
        }).await?;
    }
    
    // 2. Download ffmpeg & ffprobe (GyanD Essentials Zip)
    if utils::get_tool_path(&app, "ffmpeg").is_err() || utils::get_tool_path(&app, "ffprobe").is_err() {
        let app_clone = app.clone();
        app.emit("tool-install-progress", ProgressPayload {
            task: "ffmpeg".to_string(),
            progress: 0.0,
            message: "Mengunduh FFmpeg (Zip)...".to_string(),
        }).unwrap();
        
        let ffmpeg_url = "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip";
        let zip_dest = temp_dir.path().join("ffmpeg.zip");
        
        utils::download_file_with_progress(ffmpeg_url, &zip_dest, move |p| {
            app_clone.emit("tool-install-progress", ProgressPayload {
                task: "ffmpeg".to_string(),
                progress: p,
                message: format!("Mengunduh FFmpeg... {:.1}%", p),
            }).unwrap();
        }).await?;
        
        app.emit("tool-install-progress", ProgressPayload {
            task: "ffmpeg".to_string(),
            progress: 100.0,
            message: "Mengekstrak FFmpeg...".to_string(),
        }).unwrap();
        
        let extract_dest = temp_dir.path().join("ffmpeg_extracted");
        utils::unzip_file(&zip_dest, &extract_dest)?;
        
        // Find extracted binaries
        // Since we use zip_extract with strip_toplevel=true, it extracts directly to extract_dest/bin/
        let bin_source = extract_dest.join("bin");
        if bin_source.exists() {
            let ffmpeg_exe = bin_source.join("ffmpeg.exe");
            let ffprobe_exe = bin_source.join("ffprobe.exe");
            if ffmpeg_exe.exists() {
                fs::copy(&ffmpeg_exe, bin_dir.join("ffmpeg.exe")).await.map_err(|e| e.to_string())?;
            }
            if ffprobe_exe.exists() {
                fs::copy(&ffprobe_exe, bin_dir.join("ffprobe.exe")).await.map_err(|e| e.to_string())?;
            }
        }
    }
    
    // 3. Download YuNet Face Detection ONNX
    let yunet_path = models_dir.join("face_detection_yunet_2023mar.onnx");
    if !yunet_path.exists() {
        let app_clone = app.clone();
        app.emit("tool-install-progress", ProgressPayload {
            task: "yunet".to_string(),
            progress: 0.0,
            message: "Mengunduh Model Deteksi Wajah (YuNet)...".to_string(),
        }).unwrap();
        
        let yunet_url = "https://github.com/opencv/opencv_zoo/raw/master/models/face_detection_yunet/face_detection_yunet_2023mar.onnx";
        utils::download_file_with_progress(yunet_url, &yunet_path, move |p| {
            app_clone.emit("tool-install-progress", ProgressPayload {
                task: "yunet".to_string(),
                progress: p,
                message: format!("Mengunduh YuNet ONNX... {:.1}%", p),
            }).unwrap();
        }).await?;
    }
    
    // 4. Download Whisper CLI
    if utils::get_tool_path(&app, "whisper-cli").is_err() {
        let app_clone = app.clone();
        app.emit("tool-install-progress", ProgressPayload {
            task: "whisper-cli".to_string(),
            progress: 0.0,
            message: "Mengunduh Whisper CLI (Zip)...".to_string(),
        }).unwrap();
        
        let whisper_url = "https://github.com/ggerganov/whisper.cpp/releases/download/v1.8.6/whisper-bin-x64.zip";
        let zip_dest = temp_dir.path().join("whisper.zip");
        
        utils::download_file_with_progress(whisper_url, &zip_dest, move |p| {
            app_clone.emit("tool-install-progress", ProgressPayload {
                task: "whisper-cli".to_string(),
                progress: p,
                message: format!("Mengunduh Whisper CLI... {:.1}%", p),
            }).unwrap();
        }).await?;
        
        app.emit("tool-install-progress", ProgressPayload {
            task: "whisper-cli".to_string(),
            progress: 100.0,
            message: "Mengekstrak Whisper CLI...".to_string(),
        }).unwrap();
        
        let extract_dest = temp_dir.path().join("whisper_extracted");
        utils::unzip_file(&zip_dest, &extract_dest)?;
        
        // Find whisper-cli.exe (or main.exe) and copy as whisper-cli.exe
        // And copy all .dll files since newer whisper.cpp builds use dynamic linking
        let mut cli_found = false;
        
        // Because of zip_extract::extract with strip_toplevel=true, files might be in extract_dest directly
        let read_dir = fs::read_dir(&extract_dest).await;
        if let Ok(mut entries) = read_dir {
            while let Ok(Some(entry)) = entries.next_entry().await {
                let path = entry.path();
                if path.is_file() {
                    let file_name = path.file_name().unwrap_or_default().to_string_lossy().to_lowercase();
                    if file_name == "whisper-cli.exe" || file_name == "main.exe" {
                        fs::copy(&path, bin_dir.join("whisper-cli.exe")).await.map_err(|e| e.to_string())?;
                        cli_found = true;
                    } else if file_name.ends_with(".dll") {
                        let dll_name = path.file_name().unwrap_or_default();
                        fs::copy(&path, bin_dir.join(dll_name)).await.map_err(|e| e.to_string())?;
                    }
                }
            }
        }
        
        if !cli_found {
            // fallback checking if strip_toplevel failed or acted weirdly
            let main_exe = extract_dest.join("main.exe");
            let cli_exe = extract_dest.join("whisper-cli.exe");
            if cli_exe.exists() {
                fs::copy(&cli_exe, bin_dir.join("whisper-cli.exe")).await.map_err(|e| e.to_string())?;
            } else if main_exe.exists() {
                fs::copy(&main_exe, bin_dir.join("whisper-cli.exe")).await.map_err(|e| e.to_string())?;
            }
        }
    }
    
    // 5. Download Whisper GGML Tiny Model
    let whisper_model_path = models_dir.join("ggml-tiny.bin");
    if !whisper_model_path.exists() {
        let app_clone = app.clone();
        app.emit("tool-install-progress", ProgressPayload {
            task: "whisper-model".to_string(),
            progress: 0.0,
            message: "Mengunduh Model Whisper Tiny...".to_string(),
        }).unwrap();
        
        let whisper_model_url = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny.bin";
        utils::download_file_with_progress(whisper_model_url, &whisper_model_path, move |p| {
            app_clone.emit("tool-install-progress", ProgressPayload {
                task: "whisper-model".to_string(),
                progress: p,
                message: format!("Mengunduh Model Whisper... {:.1}%", p),
            }).unwrap();
        }).await?;
    }
    
    app.emit("tool-install-progress", ProgressPayload {
        task: "done".to_string(),
        progress: 100.0,
        message: "Semua perkakas berhasil dipasang!".to_string(),
    }).unwrap();
    
    Ok(())
}

#[tauri::command]
async fn start_clipper(
    app: AppHandle,
    url: String,
    start_time: String,
    end_time: String,
    api_type: String, // "local" atau "cloud"
    api_key: Option<String>,
    api_model: Option<String>, // "whisper-large-v3" dll.
    channel_name: Option<String>,
    save_path: String,
    subtitle_color: String,
    subtitle_size: u32,
    subtitle_font: String,
    subtitle_outline_color: String,
    subtitle_margin_v: u32,
    is_pov: bool,
    alpha: f32,
    layers: Option<Vec<clip_layers::RasterLayer>>,
) -> Result<String, String> {
    // 1. Resolve tool paths
    let yt_dlp_path = utils::get_tool_path(&app, "yt-dlp")?;
    let ffmpeg_path = utils::get_tool_path(&app, "ffmpeg")?;
    let ffprobe_path = utils::get_tool_path(&app, "ffprobe")?;
    
    let models_dir = utils::get_models_dir(&app)?;
    let detector_model = models_dir.join("face_detection_yunet_2023mar.onnx");
    let whisper_model = models_dir.join("ggml-tiny.bin");
    
    if !detector_model.exists() {
        return Err("Model deteksi wajah YuNet belum diunduh.".to_string());
    }
    
    // 2. Create workspace temp dir
    let temp_dir = tempfile::tempdir().map_err(|e| e.to_string())?;
    let raw_video_path = temp_dir.path().join("downloaded.mp4");
    let audio_path = temp_dir.path().join("audio.wav");
    let srt_path = temp_dir.path().join("subs.srt");
    
    let layers = clip_layers::prepare(layers.unwrap_or_default(), temp_dir.path()).await?;
    // 3. STEP 1: Download Video Segment
    app.emit("clipper-progress", ProgressPayload {
        task: "download".to_string(),
        progress: 0.0,
        message: "Mulai mengunduh segmen video...".to_string(),
    }).unwrap();
    
    let app_clone = app.clone();
    downloader::download_youtube_segment(
        &url,
        &start_time,
        &end_time,
        &raw_video_path,
        &yt_dlp_path,
        &ffmpeg_path,
        move |msg| {
            app_clone.emit("clipper-progress", ProgressPayload {
                task: "download".to_string(),
                progress: 50.0, // Fixed placeholder since download section has complex progress
                message: msg,
            }).unwrap();
        }
    ).await?;
    
    app.emit("clipper-progress", ProgressPayload {
        task: "download".to_string(),
        progress: 100.0,
        message: "Download selesai!".to_string(),
    }).unwrap();
    
    // 4. STEP 2: Extract Audio
    app.emit("clipper-progress", ProgressPayload {
        task: "transcribe".to_string(),
        progress: 10.0,
        message: "Mengekstrak audio dari video...".to_string(),
    }).unwrap();
    
    transcriber::extract_audio(&raw_video_path, &audio_path, &ffmpeg_path).await?;
    
    // 5. STEP 3: Transcribe Audio to SRT
    app.emit("clipper-progress", ProgressPayload {
        task: "transcribe".to_string(),
        progress: 30.0,
        message: "Mentranskripsi teks (Speech to Text)...".to_string(),
    }).unwrap();
    
    if api_type == "cloud" {
        let key = api_key.ok_or_else(|| "API Key harus diisi untuk mode Cloud API".to_string())?;
        let model = api_model.unwrap_or_else(|| "whisper-large-v3-turbo".to_string());
        
        // Use Groq API by default
        let api_url = "https://api.groq.com/openai/v1/audio/transcriptions";
        transcriber::transcribe_cloud(&audio_path, &srt_path, api_url, &key, &model).await?;
    } else {
        // Local transcription
        let whisper_cli_path = utils::get_tool_path(&app, "whisper-cli")?;
        if !whisper_model.exists() {
            return Err("Model Whisper Tiny belum diunduh.".to_string());
        }
        transcriber::transcribe_local(&audio_path, &srt_path, &whisper_cli_path, &whisper_model, None).await?;
    }
    
    app.emit("clipper-progress", ProgressPayload {
        task: "transcribe".to_string(),
        progress: 100.0,
        message: "Transkripsi subtitle selesai!".to_string(),
    }).unwrap();
    
    // 6. STEP 4: Render / Reframe (Auto POV) + Burn Subtitle
    app.emit("clipper-progress", ProgressPayload {
        task: "render".to_string(),
        progress: 0.0,
        message: "Memulai proses visual & subtitle...".to_string(),
    }).unwrap();
    
    let final_output = PathBuf::from(&save_path);
    let base_output = temp_dir.path().join("base.mp4");
    let render_output = if layers.is_empty() { &final_output } else { &base_output };
    let app_clone2 = app.clone();
    
    renderer::render_cropped_video(
        &raw_video_path,
        &audio_path,
        Some(&srt_path),
        render_output,
        &ffmpeg_path,
        &ffprobe_path,
        &detector_model,
        &subtitle_color,
        subtitle_size,
        &subtitle_font,
        &subtitle_outline_color,
        subtitle_margin_v,
        is_pov,
        alpha,
        channel_name,
        move |p| {
            app_clone2.emit("clipper-progress", ProgressPayload {
                task: "render".to_string(),
                progress: p,
                message: format!("Memproses video: {:.1}%", p),
            }).unwrap();
        }
    ).await?;
    
    if !layers.is_empty() {
        app.emit("clipper-progress", ProgressPayload {
            task: "render".into(),
            progress: 95.0,
            message: "Menggabungkan layer logo dan teks…".into(),
        }).map_err(|error| error.to_string())?;
        clip_layers::composite(&base_output, &final_output, &ffmpeg_path, &ffprobe_path, &layers).await?;
    }

    app.emit("clipper-progress", ProgressPayload {
        task: "done".to_string(),
        progress: 100.0,
        message: "Video berhasil diekspor!".to_string(),
    }).unwrap();
    
    Ok(final_output.to_string_lossy().to_string())
}

#[tauri::command]
async fn select_folder(app: AppHandle) -> Result<String, String> {
    app.dialog()
        .file()
        .set_title("Pilih Folder Tujuan Ekspor")
        .blocking_pick_folder()
        .map(|folder| folder.to_string())
        .ok_or_else(|| "Pemilihan folder dibatalkan".to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(clip_analysis::ClipAnalysis::default())
        .manage(clip_preview::ClipPreview::default())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            check_status,
            install_tools,
            start_clipper,
            select_folder,
            analyze_clip_candidates,
            reassess_clip_candidate,
            clip_preview::prepare_clip_preview,
            clip_transcript::youtube_video_title
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

