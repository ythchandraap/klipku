use crate::{clip_transcript, utils};
use std::{path::PathBuf, time::Duration};
use tauri::{AppHandle, Manager, Runtime, State};
use tempfile::TempDir;
use tokio::{fs, sync::Mutex};

const PREVIEW_SIZE_LIMIT: u64 = 150 * 1024 * 1024;

struct PreviewFile {
    source: String,
    path: PathBuf,
    _directory: TempDir,
}

#[derive(Default)]
pub(crate) struct ClipPreview(Mutex<Option<PreviewFile>>);

#[tauri::command]
pub(crate) async fn prepare_clip_preview<R: Runtime>(
    app: AppHandle<R>,
    preview: State<'_, ClipPreview>,
    url: String,
) -> Result<PathBuf, String> {
    let source = clip_transcript::youtube_url(&url)?;
    let mut cached = preview.0.lock().await;
    if let Some(file) = cached.as_ref().filter(|file| file.source == source) {
        if file.path.is_file() {
            return Ok(file.path.clone());
        }
    }

    let scope = app.asset_protocol_scope();
    if let Some(file) = cached.take() {
        scope
            .forbid_file(&file.path)
            .map_err(|error| error.to_string())?;
    }
    let yt_dlp = utils::get_tool_path(&app, "yt-dlp")?;
    let ffmpeg = utils::get_tool_path(&app, "ffmpeg")?;
    let directory = tempfile::tempdir().map_err(|error| error.to_string())?;
    let path = directory.path().join("preview.mp4");
    let output = path.to_string_lossy();
    let format = "b[height<=480][ext=mp4][vcodec^=avc1][acodec^=mp4a]/bv[height<=480][vcodec^=avc1]+ba[acodec^=mp4a]";
    let mut args = vec![
        "--max-filesize",
        "150M",
        "--socket-timeout",
        "20",
        "--no-mtime",
        "-f",
        format,
        "--merge-output-format",
        "mp4",
        "-o",
        &output,
    ];
    let ffmpeg_location = ffmpeg.to_string_lossy();
    if ffmpeg
        .parent()
        .is_some_and(|parent| !parent.as_os_str().is_empty())
    {
        args.extend(["--ffmpeg-location", &ffmpeg_location]);
    }
    tokio::time::timeout(
        Duration::from_secs(300),
        clip_transcript::youtube_command(&yt_dlp, &source, &args),
    )
    .await
    .map_err(|_| "Unduhan pratinjau terlalu lama. Coba lagi.")?
    .map_err(|_| {
        "Video tidak bisa diunduh untuk pratinjau. Coba lagi atau isi waktu secara manual."
    })?;
    let metadata = fs::metadata(&path)
        .await
        .map_err(|_| "Pratinjau tidak tersedia atau melebihi batas 150 MB.")?;
    if metadata.len() == 0 || metadata.len() > PREVIEW_SIZE_LIMIT {
        return Err("Pratinjau kosong atau melebihi batas 150 MB.".into());
    }
    let path = fs::canonicalize(path)
        .await
        .map_err(|error| error.to_string())?;
    scope.allow_file(&path).map_err(|error| error.to_string())?;
    *cached = Some(PreviewFile {
        source,
        path: path.clone(),
        _directory: directory,
    });
    Ok(path)
}
