use std::path::{Path, PathBuf};
use std::process::Command;
use tokio::fs::{self, File};
use tokio::io::AsyncWriteExt;
use futures_util::StreamExt;
use tauri::{AppHandle, Runtime};
use tauri::Manager;

pub fn get_bin_dir(app: &AppHandle<impl Runtime>) -> Result<PathBuf, String> {
    let app_dir = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    let bin_dir = app_dir.join("bin");
    Ok(bin_dir)
}

pub fn get_models_dir(app: &AppHandle<impl Runtime>) -> Result<PathBuf, String> {
    let app_dir = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    let models_dir = app_dir.join("models");
    Ok(models_dir)
}

// Check if command is in system PATH
pub fn is_cmd_in_path(cmd: &str) -> bool {
    let check_cmd = if cfg!(target_os = "windows") { "where" } else { "which" };
    let output = Command::new(check_cmd)
        .arg(cmd)
        .output();
    
    if let Ok(out) = output {
        out.status.success()
    } else {
        false
    }
}

// Get path to executable, checking local bin folder first, then system PATH
pub fn get_tool_path(app: &AppHandle<impl Runtime>, name: &str) -> Result<PathBuf, String> {
    let bin_dir = get_bin_dir(app)?;
    let exe_name = if cfg!(target_os = "windows") {
        format!("{}.exe", name)
    } else {
        name.to_string()
    };
    
    let local_path = bin_dir.join(&exe_name);
    if local_path.exists() {
        return Ok(local_path);
    }
    
    if is_cmd_in_path(name) {
        return Ok(PathBuf::from(name));
    }
    
    Err(format!("Tool '{}' not found in local bin ({}) or system PATH.", name, local_path.display()))
}

// Unzip a file natively using zip-extract crate (Platform independent, no external dependencies)
pub fn unzip_file(zip_path: &Path, dest_dir: &Path) -> Result<(), String> {
    std::fs::create_dir_all(dest_dir).map_err(|e| e.to_string())?;
    
    let file = std::fs::File::open(zip_path).map_err(|e| format!("Gagal membuka file zip: {}", e))?;
    zip_extract::extract(file, dest_dir, true).map_err(|e| format!("Ekstraksi gagal: {}", e))?;
    
    Ok(())
}

// Download file with progress reporting via a channel callback
pub async fn download_file_with_progress<F>(
    url: &str,
    dest: &Path,
    mut progress_callback: F,
) -> Result<(), String>
where
    F: FnMut(f32) + Send + 'static,
{
    // Create parent directory if needed
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).await.map_err(|e| e.to_string())?;
    }
    
    let client = reqwest::Client::new();
    let response = client.get(url).send().await.map_err(|e| e.to_string())?;
    
    let total_size = response
        .content_length()
        .ok_or_else(|| "Failed to get content length".to_string())?;
        
    let mut file = File::create(dest).await.map_err(|e| e.to_string())?;
    let mut downloaded: u64 = 0;
    let mut stream = response.bytes_stream();
    
    while let Some(item) = stream.next().await {
        let chunk = item.map_err(|e| e.to_string())?;
        file.write_all(&chunk).await.map_err(|e| e.to_string())?;
        downloaded += chunk.len() as u64;
        
        let progress = (downloaded as f32 / total_size as f32) * 100.0;
        progress_callback(progress);
    }
    
    file.flush().await.map_err(|e| e.to_string())?;
    Ok(())
}
