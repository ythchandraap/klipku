use crate::{transcriber, utils};
use serde::Serialize;
use serde_json::Value;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Runtime};
use tokio::{fs, process::Command};

#[derive(Debug, Serialize)]
pub struct Cue {
    pub id: usize,
    pub start_ms: u64,
    pub end_ms: u64,
    pub text: String,
}

pub struct Transcript {
    pub duration_ms: u64,
    pub cues: Vec<Cue>,
}

pub fn timestamp_ms(value: &str) -> Option<u64> {
    let parts: Vec<_> = value.trim().split(':').collect();
    if parts.is_empty() || parts.len() > 3 {
        return None;
    }
    let (last, prefix) = parts.split_last()?;
    let seconds = last.replace(',', ".").parse::<f64>().ok()?;
    if !seconds.is_finite() || seconds < 0.0 || (!prefix.is_empty() && seconds >= 60.0) {
        return None;
    }
    let mut whole = 0_u64;
    for (index, part) in prefix.iter().enumerate() {
        let number = part.parse::<u64>().ok()?;
        if index > 0 && number >= 60 {
            return None;
        }
        whole = whole.checked_mul(60)?.checked_add(number)?;
    }
    let total = whole as f64 * 60_000.0 + seconds * 1_000.0;
    (total < u64::MAX as f64).then_some(total.round() as u64)
}

fn clean_caption(value: &str) -> String {
    let mut in_tag = false;
    let text: String = value
        .chars()
        .filter(|ch| match ch {
            '<' => {
                in_tag = true;
                false
            }
            '>' if in_tag => {
                in_tag = false;
                false
            }
            _ => !in_tag,
        })
        .collect();
    text.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&nbsp;", " ")
        .replace("&#39;", "'")
        .replace("&quot;", "\"")
        .replace("&amp;", "&")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn parse_subtitles(source: &str, duration_ms: u64) -> Vec<Cue> {
    let normalized = source.replace("\r\n", "\n");
    let mut cues: Vec<Cue> = normalized
        .split("\n\n")
        .filter_map(|block| {
            let mut lines = block.lines();
            let (start, end) = lines.find_map(|line| line.split_once(" --> "))?;
            let start_ms = timestamp_ms(start)?;
            let end_ms = timestamp_ms(end.split_whitespace().next()?)?.min(duration_ms);
            let text = clean_caption(&lines.collect::<Vec<_>>().join(" "));
            (start_ms < end_ms && !text.is_empty()).then_some(Cue {
                id: 0,
                start_ms,
                end_ms,
                text,
            })
        })
        .collect();
    cues.sort_by_key(|cue| (cue.start_ms, cue.end_ms));
    let mut distinct: Vec<Cue> = Vec::new();
    for mut cue in cues {
        if let Some(previous) = distinct.last_mut() {
            if cue.start_ms <= previous.end_ms {
                if cue.text == previous.text {
                    previous.end_ms = previous.end_ms.max(cue.end_ms);
                    continue;
                }
                // Rolling captions can repeat the preceding line before adding new words.
                if let Some(tail) = cue
                    .text
                    .strip_prefix(&previous.text)
                    .and_then(|text| text.strip_prefix(' '))
                {
                    cue.text = tail.to_owned();
                }
            }
        }
        cue.id = distinct.len();
        distinct.push(cue);
    }
    distinct
}

pub(crate) async fn youtube_command(
    yt_dlp: &Path,
    url: &str,
    args: &[&str],
) -> Result<Vec<u8>, String> {
    let result = Command::new(yt_dlp)
        .args([
            "--ignore-config",
            "--no-playlist",
            "--no-progress",
            "--js-runtimes",
            "node",
        ])
        .args(args)
        .arg("--")
        .arg(url)
        .kill_on_drop(true)
        .output()
        .await
        .map_err(|error| format!("Gagal menjalankan yt-dlp: {error}"))?;
    if !result.status.success() {
        return Err(format!(
            "yt-dlp gagal: {}",
            String::from_utf8_lossy(&result.stderr).trim()
        ));
    }
    Ok(result.stdout)
}

pub fn youtube_url(url: &str) -> Result<String, String> {
    let url = reqwest::Url::parse(url.trim()).map_err(|_| "Masukkan URL video YouTube.")?;
    let allowed = matches!(
        url.host_str(),
        Some("youtube.com" | "www.youtube.com" | "m.youtube.com" | "youtu.be")
    );
    if !allowed
        || !matches!(url.scheme(), "https" | "http")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
    {
        return Err("Masukkan URL video YouTube.".into());
    }
    let id = if url.host_str() == Some("youtu.be") {
        url.path_segments()
            .and_then(|mut segments| segments.next())
            .map(str::to_owned)
    } else if url.path() == "/watch" {
        url.query_pairs()
            .find(|(key, _)| key == "v")
            .map(|(_, id)| id.into_owned())
    } else {
        url.path_segments()
            .and_then(|mut segments| match segments.next() {
                Some("shorts" | "live" | "embed") => segments.next().map(str::to_owned),
                _ => None,
            })
    };
    let id = id
        .filter(|id| {
            id.len() == 11
                && id
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
        })
        .ok_or("Masukkan URL video YouTube yang valid.")?;
    Ok(format!("https://www.youtube.com/watch?v={id}"))
}

#[tauri::command]
pub(crate) async fn youtube_video_title(url: String) -> Result<String, String> {
    let url = youtube_url(&url)?;
    let response = reqwest::Client::new()
        .get("https://www.youtube.com/oembed")
        .query(&[("url", url.as_str()), ("format", "json")])
        .timeout(std::time::Duration::from_secs(8))
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|_| "Judul video tidak tersedia.")?;
    let metadata: Value = response
        .json()
        .await
        .map_err(|_| "Metadata video tidak bisa dibaca.")?;
    metadata["title"]
        .as_str()
        .map(str::trim)
        .filter(|title| !title.is_empty())
        .map(str::to_owned)
        .ok_or_else(|| "Judul video tidak tersedia.".into())
}

fn track_language<'a>(tracks: &'a Value, source_language: &str) -> Option<&'a str> {
    let tracks = tracks.as_object()?;
    let available = |key: &str| {
        tracks
            .get(key)
            .and_then(Value::as_array)
            .is_some_and(|formats| formats.iter().any(|format| format["ext"] == "vtt"))
    };
    let original = tracks
        .keys()
        .find(|key| key.ends_with("-orig") && available(key));
    let matching = tracks.keys().find(|key| {
        !source_language.is_empty()
            && (key.as_str() == source_language || key.starts_with(&format!("{source_language}-")))
            && available(key)
    });
    original
        .or(matching)
        .or_else(|| {
            tracks
                .keys()
                .find(|key| key.as_str() != "live_chat" && available(key))
        })
        .map(String::as_str)
        .filter(|key| {
            key.chars()
                .all(|ch| ch.is_ascii_alphanumeric() || ch == '-')
        })
}

pub async fn load<R: Runtime>(
    app: &AppHandle<R>,
    url: &str,
    progress: impl Fn(&str),
) -> Result<Transcript, String> {
    load_with_tools(
        url,
        |name| utils::get_tool_path(app, name),
        || Ok(utils::get_models_dir(app)?.join("ggml-tiny.bin")),
        progress,
    )
    .await
}

async fn load_with_tools(
    url: &str,
    tool: impl Fn(&str) -> Result<PathBuf, String>,
    whisper_model: impl FnOnce() -> Result<PathBuf, String>,
    progress: impl Fn(&str),
) -> Result<Transcript, String> {
    let yt_dlp = tool("yt-dlp")?;
    let metadata =
        youtube_command(&yt_dlp, url, &["--skip-download", "--dump-single-json"]).await?;
    let info: Value =
        serde_json::from_slice(&metadata).map_err(|_| "Metadata YouTube tidak bisa dibaca.")?;
    let duration_ms = info["duration"]
        .as_f64()
        .filter(|value| value.is_finite() && *value > 0.0)
        .map(|value| (value * 1000.0).round() as u64)
        .ok_or("Durasi video belum tersedia. Gunakan video YouTube yang sudah selesai.")?;
    let temp = tempfile::tempdir().map_err(|error| error.to_string())?;
    let language = info["language"].as_str().unwrap_or_default();
    let subtitle = track_language(&info["subtitles"], language)
        .map(|lang| ("--write-subs", lang))
        .or_else(|| {
            track_language(&info["automatic_captions"], language)
                .map(|lang| ("--write-auto-subs", lang))
        });
    if let Some((option, language)) = subtitle {
        let template = temp.path().join("caption.%(ext)s");
        let language_pattern = format!("^{language}$");
        if youtube_command(
            &yt_dlp,
            url,
            &[
                "--skip-download",
                option,
                "--sub-langs",
                &language_pattern,
                "--sub-format",
                "vtt",
                "-o",
                &template.to_string_lossy(),
            ],
        )
        .await
        .is_ok()
        {
            let path = temp.path().join(format!("caption.{language}.vtt"));
            if let Ok(content) = fs::read_to_string(path).await {
                let cues = parse_subtitles(&content, duration_ms);
                if !cues.is_empty() && cues.iter().all(|cue| cue.end_ms - cue.start_ms <= 20_000) {
                    return Ok(Transcript { duration_ms, cues });
                }
            }
        }
    }

    let whisper = tool("whisper-cli")?;
    let ffmpeg = tool("ffmpeg")?;
    let model = whisper_model()?;
    if !model.is_file() {
        return Err("Pasang model Whisper lokal untuk mentranskripsi sumber ini.".into());
    }
    progress("Mengunduh audio untuk transkripsi lokal…");
    let downloaded_audio = temp.path().join("source.audio");
    youtube_command(
        &yt_dlp,
        url,
        &[
            "-f",
            "bestaudio/best",
            "-o",
            &downloaded_audio.to_string_lossy(),
        ],
    )
    .await?;
    let wav = temp.path().join("audio.wav");
    let srt = temp.path().join("audio.srt");
    progress("Mentranskripsi audio dengan Whisper lokal…");
    transcriber::extract_audio(&downloaded_audio, &wav, &ffmpeg).await?;
    transcriber::transcribe_local(&wav, &srt, &whisper, &model, Some("auto")).await?;
    let content = fs::read_to_string(srt)
        .await
        .map_err(|error| format!("Hasil transkripsi Whisper tidak bisa dibaca: {error}"))?;
    Ok(Transcript {
        duration_ms,
        cues: parse_subtitles(&content, duration_ms),
    })
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::{cell::RefCell, os::unix::fs::PermissionsExt};

    async fn executable(path: &Path, script: &str) {
        fs::write(path, format!("#!/bin/sh\nset -eu\n{script}"))
            .await
            .unwrap();
        fs::set_permissions(path, std::fs::Permissions::from_mode(0o700))
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn youtube_captions_are_preferred_and_coarse_captions_use_local_whisper() {
        let directory = tempfile::tempdir().unwrap();
        let tool = |name: &str| Ok(directory.path().join(name));
        let model = directory.path().join("model.bin");
        fs::write(&model, "").await.unwrap();

        executable(&tool("yt-dlp").unwrap(), r#"
for argument in "$@"; do
  if [ "$argument" = --dump-single-json ]; then
    echo '{"duration":60,"language":"id","subtitles":{"id":[{"ext":"vtt"}]}}'
    exit
  fi
done
while [ "$1" != -o ]; do shift; done
output=$2
case "$output" in
  */caption.*) printf 'WEBVTT\n\n00:00:02.500 --> 00:00:%s.000\nPembuka dari subtitle\n' "$CAPTION_END" > "${output%.*}.id.vtt";;
  */source.audio) touch "$output";;
  *) exit 1;;
esac
"#.replace("$CAPTION_END", "05").as_str()).await;
        let messages = RefCell::new(Vec::new());
        let url = "https://www.youtube.com/watch?v=abcdefghijk";
        let result = load_with_tools(url, tool, || panic!("Whisper is unnecessary"), |_| {})
            .await
            .unwrap();
        assert_eq!(result.cues[0].start_ms, 2_500);

        let youtube = tool("yt-dlp").unwrap();
        let script = fs::read_to_string(&youtube).await.unwrap();
        fs::write(youtube, script.replace("\"05\" >", "\"35\" >"))
            .await
            .unwrap();
        executable(
            &tool("ffmpeg").unwrap(),
            "for output in \"$@\"; do :; done\ntouch \"$output\"",
        )
        .await;
        executable(
            &tool("whisper-cli").unwrap(),
            r#"
while [ "$1" != -of ]; do shift; done
output=$2
shift 2
[ "$1" = -l ] && [ "$2" = auto ]
printf '1\n00:00:04,100 --> 00:00:07,000\nUcapan dari Whisper\n' > "$output.srt"
"#,
        )
        .await;
        let result = load_with_tools(
            url,
            tool,
            || Ok(model),
            |message| {
                messages.borrow_mut().push(message.to_owned());
            },
        )
        .await
        .unwrap();
        assert_eq!(result.cues[0].start_ms, 4_100);
        assert_eq!(result.cues[0].text, "Ucapan dari Whisper");
        assert!(messages
            .borrow()
            .iter()
            .any(|message| message.contains("Whisper lokal")));
    }
}
