use reqwest::multipart;
use std::path::Path;
use std::process::Stdio;
use tokio::process::Command;

pub async fn extract_audio(
    video_path: &Path,
    audio_path: &Path,
    ffmpeg_path: &Path,
) -> Result<(), String> {
    // Convert video audio to 16kHz, mono, 16-bit PCM WAV (required by Whisper)
    let mut cmd = Command::new(ffmpeg_path);
    cmd.args(&[
        "-y",
        "-i",
        &video_path.to_string_lossy(),
        "-ar",
        "16000",
        "-ac",
        "1",
        "-c:a",
        "pcm_s16le",
        "-threads",
        "0",
        &audio_path.to_string_lossy(),
    ]);

    cmd.stdout(Stdio::null());
    cmd.stderr(Stdio::null());

    let status = cmd
        .status()
        .await
        .map_err(|e| format!("Failed to run ffmpeg audio extraction: {}", e))?;

    if status.success() {
        Ok(())
    } else {
        Err("ffmpeg audio extraction failed".to_string())
    }
}

pub async fn transcribe_local(
    audio_path: &Path,
    srt_out_path: &Path,
    whisper_cli_path: &Path,
    model_path: &Path,
    language: Option<&str>,
) -> Result<(), String> {
    // whisper.cpp CLI outputs srt by passing `-osrt` and `-of <base_name>`
    // The output file path will be <base_name>.srt
    let srt_base = srt_out_path.with_extension("");

    let num_threads = std::thread::available_parallelism().map(|n| n.get().max(2)).unwrap_or(4).to_string();

    let mut cmd = Command::new(whisper_cli_path);
    cmd.args(&[
        "-m",
        &model_path.to_string_lossy(),
        "-f",
        &audio_path.to_string_lossy(),
        "-t",
        &num_threads,
        "-osrt",
        "-of",
        &srt_base.to_string_lossy(),
    ]);

    if let Some(language) = language {
        cmd.args(["-l", language]);
    }

    cmd.stdout(Stdio::null());
    cmd.stderr(Stdio::null());

    let status = cmd
        .status()
        .await
        .map_err(|e| format!("Failed to run whisper-cli: {}", e))?;

    if status.success() {
        Ok(())
    } else {
        Err("whisper-cli failed to transcribe audio".to_string())
    }
}

pub async fn transcribe_cloud(
    audio_path: &Path,
    srt_out_path: &Path,
    api_url: &str,
    api_key: &str,
    model_name: &str,
) -> Result<(), String> {
    let file_bytes = tokio::fs::read(&audio_path)
        .await
        .map_err(|e| format!("Failed to read audio file: {}", e))?;

    let part = multipart::Part::bytes(file_bytes)
        .file_name("audio.wav")
        .mime_str("audio/wav")
        .map_err(|e| e.to_string())?;

    let form = multipart::Form::new()
        .part("file", part)
        .text("model", model_name.to_string())
        .text("response_format", "srt");

    let client = reqwest::Client::new();
    let res = client
        .post(api_url)
        .header("Authorization", format!("Bearer {}", api_key))
        .multipart(form)
        .send()
        .await
        .map_err(|e| format!("Network request failed: {}", e))?;

    if res.status().is_success() {
        let srt_content = res.text().await.map_err(|e| e.to_string())?;
        tokio::fs::write(&srt_out_path, srt_content)
            .await
            .map_err(|e| format!("Failed to write SRT subtitle file: {}", e))?;
        Ok(())
    } else {
        let status_code = res.status();
        let err_text = res.text().await.unwrap_or_default();
        Err(format!(
            "Cloud Whisper API returned error status: {}. Details: {}",
            status_code,
            err_text
        ))
    }
}
