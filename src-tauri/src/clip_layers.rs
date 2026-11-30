use crate::renderer::get_video_metadata;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Deserialize;
use std::path::{Path, PathBuf};
use tokio::{fs, process::Command};

const MAX_LAYERS: usize = 12;
const MAX_PNG_BYTES: usize = 2 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RasterLayer {
    png: String,
    start_ms: u64,
    end_ms: Option<u64>,
}

pub struct PreparedLayer {
    image: PathBuf,
    start_ms: u64,
    end_ms: Option<u64>,
}

pub async fn prepare(
    layers: Vec<RasterLayer>,
    directory: &Path,
) -> Result<Vec<PreparedLayer>, String> {
    if layers.len() > MAX_LAYERS {
        return Err("Maksimal 12 layer per klip.".into());
    }
    let mut prepared = Vec::with_capacity(layers.len());
    for (index, layer) in layers.into_iter().enumerate() {
        if layer.end_ms.is_some_and(|end| end <= layer.start_ms) {
            return Err("Waktu selesai layer harus sesudah waktu mulai.".into());
        }
        if layer.png.len() > MAX_PNG_BYTES.div_ceil(3) * 4 {
            return Err("Ukuran gambar layer melebihi 2 MB.".into());
        }
        let png = STANDARD
            .decode(layer.png)
            .map_err(|_| "Data gambar layer tidak valid.")?;
        if png.len() > MAX_PNG_BYTES
            || png.len() < 24
            || &png[..8] != b"\x89PNG\r\n\x1a\n"
            || &png[12..16] != b"IHDR"
            || u32::from_be_bytes(png[16..20].try_into().unwrap()) != 540
            || u32::from_be_bytes(png[20..24].try_into().unwrap()) != 960
        {
            return Err("Layer ekspor harus berupa PNG 540 × 960.".into());
        }
        let image = directory.join(format!("layer-{index}.png"));
        fs::write(&image, png)
            .await
            .map_err(|error| error.to_string())?;
        prepared.push(PreparedLayer {
            image,
            start_ms: layer.start_ms,
            end_ms: layer.end_ms,
        });
    }
    Ok(prepared)
}

pub async fn composite(
    base: &Path,
    output: &Path,
    ffmpeg: &Path,
    ffprobe: &Path,
    layers: &[PreparedLayer],
) -> Result<(), String> {
    let metadata = get_video_metadata(base, ffprobe).await?;
    let folder = output
        .parent()
        .filter(|path| !path.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let staging = tempfile::Builder::new()
        .prefix(".klipku-")
        .suffix(".mp4")
        .tempfile_in(folder)
        .map_err(|error| error.to_string())?;
    let mut cmd = Command::new(ffmpeg);
    cmd.args(["-v", "error", "-y", "-i"]).arg(base);
    for layer in layers {
        cmd.arg("-i").arg(&layer.image);
    }

    let mut filters = Vec::new();
    let mut upstream = "0:v".to_owned();
    for (index, layer) in layers.iter().enumerate() {
        let input = index + 1;
        let start = layer.start_ms as f64 / 1000.0;
        let enable = match layer.end_ms {
            Some(end) => format!("gte(t,{start:.3})*lt(t,{:.3})", end as f64 / 1000.0),
            None => format!("gte(t,{start:.3})"),
        };
        let width = metadata.width;
        let height = metadata.height;
        filters.push(format!(
            "[{input}:v]format=rgba,scale={width}:{height}[layer{index}]"
        ));
        filters.push(format!(
            "[{upstream}][layer{index}]overlay=eof_action=repeat:enable='{enable}'[out{index}]"
        ));
        upstream = format!("out{index}");
    }
    let result = cmd
        .args(["-filter_complex_threads", "1", "-filter_complex"])
        .arg(filters.join(";"))
        .arg("-map")
        .arg(format!("[{upstream}]"))
        .args([
            "-map",
            "0:a?",
            "-map_metadata",
            "0",
            "-c:v",
            "libx264",
            "-preset",
            "fast",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "copy",
            "-movflags",
            "+faststart",
        ])
        .arg(staging.path())
        .output()
        .await
        .map_err(|error| error.to_string())?;
    if !result.status.success() {
        return Err(format!(
            "Gagal merender layer: {}",
            String::from_utf8_lossy(&result.stderr).trim()
        ));
    }
    staging.persist(output).map_err(|error| error.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    #[ignore = "requires local ffmpeg and ffprobe"]
    async fn real_ffmpeg_preserves_layer_order_timing_and_metadata() {
        let ffmpeg =
            PathBuf::from(std::env::var_os("KLIPKU_TEST_FFMPEG").unwrap_or("ffmpeg".into()));
        let ffprobe =
            PathBuf::from(std::env::var_os("KLIPKU_TEST_FFPROBE").unwrap_or("ffprobe".into()));
        let directory = tempfile::tempdir().unwrap();
        let base = directory.path().join("base.mp4");
        let output = directory.path().join("result.mp4");
        let result = Command::new(&ffmpeg)
            .args([
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "color=black:s=108x192:r=10:d=3",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=3",
                "-c:v",
                "libx264",
                "-c:a",
                "aac",
                "-metadata",
                "artist=KlipKu Test",
            ])
            .arg(&base)
            .output()
            .await
            .unwrap();
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );

        let mut layers = Vec::new();
        for (color, end_ms) in [("red", None), ("blue", Some(2_000))] {
            let png = Command::new(&ffmpeg)
                .args([
                    "-v",
                    "error",
                    "-f",
                    "lavfi",
                    "-i",
                    &format!("color={color}:s=540x960,format=rgba"),
                    "-frames:v",
                    "1",
                    "-threads",
                    "1",
                    "-f",
                    "image2pipe",
                    "-c:v",
                    "png",
                    "-",
                ])
                .output()
                .await
                .unwrap();
            assert!(
                png.status.success(),
                "{}",
                String::from_utf8_lossy(&png.stderr)
            );
            layers.push(RasterLayer {
                png: STANDARD.encode(&png.stdout),
                start_ms: if end_ms.is_some() { 1_000 } else { 0 },
                end_ms,
            });
        }
        let prepared = prepare(layers, directory.path()).await.unwrap();
        composite(&base, &output, &ffmpeg, &ffprobe, &prepared)
            .await
            .unwrap();

        for (timestamp, expected) in [("0.5", 0), ("1.5", 2), ("2.5", 0)] {
            let pixel = Command::new(&ffmpeg)
                .args(["-v", "error", "-ss", timestamp, "-i"])
                .arg(&output)
                .args([
                    "-frames:v",
                    "1",
                    "-vf",
                    "scale=1:1",
                    "-pix_fmt",
                    "rgb24",
                    "-f",
                    "rawvideo",
                    "-",
                ])
                .output()
                .await
                .unwrap();
            assert!(pixel.status.success());
            assert_eq!(pixel.stdout.len(), 3);
            assert!(
                pixel.stdout[expected] > 220,
                "{timestamp}: {:?}",
                pixel.stdout
            );
        }
        let tags = Command::new(ffprobe)
            .args([
                "-v",
                "error",
                "-show_entries",
                "format_tags=artist:stream=codec_type",
                "-of",
                "json",
            ])
            .arg(output)
            .output()
            .await
            .unwrap();
        let info: serde_json::Value = serde_json::from_slice(&tags.stdout).unwrap();
        assert_eq!(info["format"]["tags"]["artist"], "KlipKu Test");
        assert_eq!(info["streams"][1]["codec_type"], "audio");
    }
}
