export function initClipPreview({ editor, start, end, invoke, seconds, formatTimestamp }) {
  const video = document.getElementById("clip-preview-video");
  const timeline = document.getElementById("clip-preview-timeline");
  const status = document.getElementById("clip-preview-status");
  const retry = document.getElementById("retry-clip-preview");
  const startHandle = document.getElementById("clip-preview-start");
  const endHandle = document.getElementById("clip-preview-end");
  const playRange = document.getElementById("play-clip-range");
  let source;
  let loadedSource;
  let durationMs = null;
  let request = 0;
  let playingSelection = false;

  function bounds() {
    return [start, end].map(field => Math.round(seconds(field.value.trim()) * 1000));
  }

  function syncTimeline() {
    if (durationMs === null) return;
    const [startMs, endMs] = bounds();
    const left = Number.isFinite(startMs) ? Math.min(startMs, durationMs) : 0;
    const right = Number.isFinite(endMs) ? Math.min(endMs, durationMs) : durationMs;
    startHandle.value = left;
    endHandle.value = right;
    startHandle.setAttribute("aria-valuetext", formatTimestamp(left));
    endHandle.setAttribute("aria-valuetext", formatTimestamp(right));
    timeline.style.setProperty("--clip-start", `${100 * left / durationMs}%`);
    timeline.style.setProperty("--clip-end", `${100 * Math.max(left, right) / durationMs}%`);
    playRange.disabled = !(startMs < endMs && endMs <= durationMs);
  }

  function previewUnavailable(message) {
    durationMs = null;
    timeline.classList.add("hidden");
    video.classList.add("hidden");
    retry.classList.remove("hidden");
    status.textContent = message;
  }

  function showPreview() {
    if (!Number.isFinite(video.duration) || video.duration <= 0) {
      previewUnavailable("Durasi pratinjau tidak tersedia.");
      return;
    }
    durationMs = Math.max(1, Math.round(video.duration * 1000));
    startHandle.max = durationMs;
    endHandle.max = durationMs;
    if (!start.value && !end.value && durationMs > 1) {
      start.value = formatTimestamp(0);
      end.value = formatTimestamp(Math.min(durationMs, 30_000));
      start.dispatchEvent(new Event("input"));
      end.dispatchEvent(new Event("input"));
    }
    timeline.classList.remove("hidden");
    status.textContent = "";
    syncTimeline();
    video.currentTime = Number(startHandle.value) / 1000;
  }

  async function open(url) {
    source = url;
    const token = ++request;
    video.pause();
    playingSelection = false;
    durationMs = null;
    timeline.classList.add("hidden");
    retry.classList.add("hidden");
    if (loadedSource === url && video.readyState >= 1 && !video.error) {
      showPreview();
      return;
    }

    loadedSource = null;
    video.removeAttribute("src");
    video.load();
    video.classList.add("hidden");
    status.textContent = "Menyiapkan pratinjau video…";
    try {
      const path = await invoke("prepare_clip_preview", { url });
      if (token !== request || !editor.open) return;
      loadedSource = url;
      video.src = window.__TAURI__.core.convertFileSrc(path);
      video.classList.remove("hidden");
    } catch (error) {
      if (token === request && editor.open) previewUnavailable(`Pratinjau gagal. ${error}`);
    }
  }

  function adjustBoundary(field, handle, isStart) {
    if (durationMs === null || durationMs < 2) return;
    const otherField = isStart ? end : start;
    const other = Math.round(seconds(otherField.value.trim()) * 1000);
    const edge = Number.isFinite(other)
      ? Math.max(isStart ? 1 : 0, Math.min(other, isStart ? durationMs : durationMs - 1))
      : isStart ? durationMs : 0;
    const dragged = Number(handle.value);
    const boundary = isStart ? Math.min(dragged, edge - 1) : Math.max(dragged, edge + 1);
    if (other !== edge) {
      otherField.value = formatTimestamp(edge);
      otherField.dispatchEvent(new Event("input"));
    }
    field.value = formatTimestamp(boundary);
    field.dispatchEvent(new Event("input"));
    video.pause();
    video.currentTime = boundary / 1000;
  }

  startHandle.addEventListener("input", () => adjustBoundary(start, startHandle, true));
  endHandle.addEventListener("input", () => adjustBoundary(end, endHandle, false));
  start.addEventListener("input", syncTimeline);
  end.addEventListener("input", syncTimeline);
  video.addEventListener("loadedmetadata", () => {
    if (editor.open && loadedSource === source) showPreview();
  });
  video.addEventListener("error", () => {
    if (editor.open && loadedSource) previewUnavailable("Video pratinjau tidak dapat diputar.");
  });
  video.addEventListener("pause", () => { playingSelection = false; });
  video.addEventListener("timeupdate", () => {
    const [, endMs] = bounds();
    if (playingSelection && video.currentTime * 1000 >= endMs) {
      video.pause();
      video.currentTime = endMs / 1000;
    }
  });
  playRange.addEventListener("click", async () => {
    if (playRange.disabled || durationMs === null) return;
    const [startMs] = bounds();
    video.currentTime = startMs / 1000;
    playingSelection = true;
    try {
      await video.play();
    } catch {
      playingSelection = false;
      status.textContent = "Pemutaran gagal. Coba putar lagi.";
    }
  });
  retry.addEventListener("click", () => open(source));
  editor.addEventListener("close", () => {
    if (editor.open) return;
    request += 1;
    playingSelection = false;
    video.pause();
  });

  return { open, get durationMs() { return durationMs; } };
}
