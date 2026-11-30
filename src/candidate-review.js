function formatTimestamp(milliseconds) {
  const seconds = Math.floor(milliseconds / 1000);
  const clock = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(part => String(part).padStart(2, "0")).join(":");
  return milliseconds % 1000 ? `${clock}.${String(milliseconds % 1000).padStart(3, "0")}` : clock;
}

export function initCandidateReview({ ytUrl, invoke, listen, exportClips }) {
  const search = document.getElementById("find-candidates");
  const status = document.getElementById("candidate-status");
  const list = document.getElementById("candidate-list");
  const workspace = document.getElementById("clip-workspace");
  const sourceForm = document.getElementById("video-source-form");
  const workspaceStatus = document.getElementById("clip-workspace-status");
  const changeVideo = document.getElementById("change-video");
  const retry = document.getElementById("retry-analysis");
  const addManual = document.getElementById("add-manual-clip");
  const reassess = document.getElementById("reassess-candidate");
  const reason = document.getElementById("candidate-editor-reason");
  const suggestion = document.getElementById("candidate-editor-suggestion");

  const exportAll = document.getElementById("export-candidates");
  const exportStatus = document.getElementById("candidate-export-status");
  const editor = document.getElementById("candidate-editor");
  const editorTitle = document.getElementById("candidate-editor-title");
  const editorStart = document.getElementById("candidate-editor-start");
  const editorEnd = document.getElementById("candidate-editor-end");
  const editorStatus = document.getElementById("candidate-editor-status");
  const editorExport = document.getElementById("export-editor-candidate");

  let candidates = [];
  let editing = null;
  let exporting = false;
  let generation = 0;
  let activeRequest = null;
  let reassessing = false;
  let analysisAvailable = false;
  let nextClipNumber = 1;

  const source = () => ytUrl.value.trim();
  const label = clip => `${clip.manual ? "Klip manual" : "Kandidat"} ${clip.number}`;
  const range = () => [editorStart.value.trim(), editorEnd.value.trim()];

  function renderCandidates() {
    list.replaceChildren();
    for (const candidate of candidates) {
      const item = document.createElement("li");
      const title = document.createElement("strong");
      title.textContent = `${label(candidate)} · ${candidate.start} – ${candidate.end}`;
      const explanation = document.createElement("p");
      explanation.textContent = candidate.reason;
      item.append(title);
      if (candidate.reason) item.append(explanation);
      if (candidate.suggestion) {
        const edit = document.createElement("p");
        edit.textContent = candidate.suggestion;
        item.append(edit);
      }
      const detail = document.createElement("button");
      detail.type = "button";
      detail.className = "btn secondary";
      detail.textContent = "Buka editor";
      detail.disabled = exporting;
      detail.addEventListener("click", () => openEditor(candidate));
      item.append(detail);
      if (candidate.result) {
        const result = document.createElement("p");
        result.className = "candidate-file";
        result.textContent = candidate.result.path
          ? `Tersimpan di ${candidate.result.path}`
          : `Ekspor gagal. ${candidate.result.error}`;
        item.append(result);
      }
      list.append(item);
    }
    list.classList.toggle("hidden", candidates.length === 0);
    exportAll.classList.toggle("hidden", candidates.length === 0);
    exportAll.disabled = exporting;
    addManual.disabled = exporting;
    changeVideo.disabled = exporting;
    search.disabled = exporting || activeRequest !== null;
    retry.disabled = search.disabled;
  }

  function openEditor(candidate) {
    editing = candidate;
    editorTitle.textContent = candidate.number ? label(candidate) : "Klip manual baru";
    editorStart.value = candidate.start;
    editorEnd.value = candidate.end;
    reason.textContent = candidate.reason || "";
    suggestion.textContent = candidate.suggestion || "";
    reassess.classList.toggle("hidden", !analysisAvailable);
    reassess.disabled = reassessing;
    editorStatus.textContent = candidate.result?.path || "";
    showStaleAssessment();
    editor.showModal();
  }

  function seconds(value) {
    if (!/^(?:\d+:){0,2}\d+(?:\.\d+)?$/.test(value)) return NaN;
    const parts = value.split(":").map(Number);
    if (parts.slice(1).some(part => part >= 60)) return NaN;
    return parts.reduce((total, part) => total * 60 + part, 0);
  }

  function showStaleAssessment() {
    const [start, end] = range();
    const assessed = editing?.assessedRange;
    if (assessed && (assessed[0] !== start || assessed[1] !== end)) {
      editorStatus.textContent = "Penilaian AI berdasarkan batas sebelumnya.";
    }
  }

  for (const input of [editorStart, editorEnd]) {
    input.addEventListener("input", () => {
      editorStatus.textContent = "";
      showStaleAssessment();
    });
  }

  function validRange(start, end) {
    const startSeconds = seconds(start);
    const endSeconds = seconds(end);
    if (Number.isFinite(startSeconds) && Number.isFinite(endSeconds) && startSeconds < endSeconds) return true;
    editorStatus.textContent = "Isi waktu mulai dan selesai yang valid. Waktu selesai harus setelah waktu mulai.";
    return false;
  }

  function saveEditor() {
    const [start, end] = range();
    if (!validRange(start, end)) return false;
    if (!editing.number) {
      editing.number = nextClipNumber++;
      candidates.push(editing);
    }
    if (editing.start !== start || editing.end !== end) editing.result = null;
    editing.start = start;
    editing.end = end;
    renderCandidates();
    return true;
  }

  async function exportCandidates(selection) {
    if (exporting || !selection.length) return;
    exporting = true;
    const requestGeneration = generation;
    exportStatus.textContent = `Mengekspor ${selection.length} klip…`;
    renderCandidates();
    let saved = 0;
    try {
      const ran = await exportClips(selection, {
        onResult(candidate, result) {
          candidate.result = result;
          if (result.path) saved += 1;
          if (requestGeneration === generation) renderCandidates();
        }
      });
      if (requestGeneration === generation) {
        exportStatus.textContent = ran ? `${saved} dari ${selection.length} klip berhasil diekspor.` : "";
      }
    } finally {
      exporting = false;
      renderCandidates();
    }
  }

  document.getElementById("candidate-editor-form").addEventListener("submit", event => {
    event.preventDefault();
    if (saveEditor()) editor.close();
  });
  editorExport.addEventListener("click", async () => {
    if (!saveEditor()) return;
    editor.close();
    await exportCandidates([editing]);
  });
  addManual.addEventListener("click", () => openEditor({ manual: true, start: "", end: "" }));
  exportAll.addEventListener("click", () => exportCandidates([...candidates]));

  async function initializeProgress() {
    try {
      await listen("clip-analysis-progress", ({ payload }) => {
        if (payload.request_id === activeRequest && payload.request_id === generation) {
          status.textContent = payload.message;
          workspaceStatus.textContent = payload.message;
        }
      });
    } catch (error) {
      console.error("Progres analisis tidak tersedia", error);
    }
  }

  const progressReady = initializeProgress();

  function resetVideo() {
    generation += 1;
    status.textContent = "";
    workspaceStatus.textContent = "";
    exportStatus.textContent = "";
    candidates = [];
    nextClipNumber = 1;
    analysisAvailable = false;
    editing = null;
    retry.classList.add("hidden");
    workspace.classList.add("hidden");
    document.getElementById("clipper-progress-container").classList.add("hidden");
    sourceForm.classList.remove("hidden");
    renderCandidates();
  }

  ytUrl.addEventListener("input", resetVideo);
  changeVideo.addEventListener("click", () => {
    ytUrl.value = "";
    resetVideo();
    ytUrl.focus();
  });

  sourceForm.addEventListener("submit", event => {
    event.preventDefault();
    return analyzeVideo();
  });
  retry.addEventListener("click", analyzeVideo);

  async function analyzeVideo() {
    if (activeRequest !== null || exporting) return;
    const url = source();
    let parsed;
    try { parsed = new URL(url); } catch { /* Show validation below. */ }
    const youtubeHosts = ["youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be"];
    const id = parsed && (parsed.hostname === "youtu.be" ? parsed.pathname.split("/")[1]
      : parsed.pathname === "/watch" ? parsed.searchParams.get("v")
        : parsed.pathname.match(/^\/(?:shorts|live|embed)\/([^/]+)/)?.[1]);
    if (!parsed || !["http:", "https:"].includes(parsed.protocol) || !youtubeHosts.includes(parsed.hostname)
      || parsed.username || parsed.password || parsed.port || !/^[a-zA-Z0-9_-]{11}$/.test(id ?? "")) {
      status.textContent = "Masukkan URL video YouTube yang valid.";
      ytUrl.focus();
      return;
    }
    const requestId = ++generation;
    activeRequest = requestId;
    search.disabled = true;
    status.textContent = "Menyiapkan analisis lokal…";
    workspaceStatus.textContent = status.textContent;
    renderCandidates();
    try {
      await progressReady;
      const result = await invoke("analyze_clip_candidates", { url, requestId });
      if (generation !== requestId) return;
      analysisAvailable = true;
      const partial = result.completed_chunks < result.total_chunks;
      if (partial) {
        const coverage = result.analyzed_ranges.map(([start, end]) =>
          `${formatTimestamp(start)}–${formatTimestamp(end)}`).join(", ");
        status.textContent = `Hasil sebagian. ${result.completed_chunks} dari ${result.total_chunks} bagian berhasil. Cakupan: ${coverage}.`;
      } else {
        status.textContent = result.candidates.length
          ? `${result.candidates.length} kandidat ditemukan.`
          : "Tidak ada kandidat yang cukup kuat.";
      }
      retry.classList.toggle("hidden", !partial);
      for (const candidate of result.candidates) {
        if (candidates.filter(clip => !clip.manual).length >= 3) break;
        if (candidates.some(clip => clip.start_ms === candidate.start_ms && clip.end_ms === candidate.end_ms)) continue;
        const start = formatTimestamp(candidate.start_ms);
        const end = formatTimestamp(candidate.end_ms);
        candidates.push({ ...candidate, number: nextClipNumber++, start, end, assessedRange: [start, end] });
      }
      renderCandidates();
    } catch (error) {
      if (generation === requestId) {
        status.textContent = `Analisis gagal. ${error}`;
        retry.classList.remove("hidden");
      }
    } finally {
      activeRequest = null;
      renderCandidates();
      if (generation === requestId) {
        workspaceStatus.textContent = status.textContent;
        sourceForm.classList.add("hidden");
        workspace.classList.remove("hidden");
        (list.querySelector("button") || addManual).focus();
      }
    }
  }

  reassess.addEventListener("click", async () => {
    const [start, end] = range();
    if (!validRange(start, end)) return;
    const clip = editing;
    const requestGeneration = generation;
    reassessing = true;
    reassess.disabled = true;
    editorStatus.textContent = "Menilai rentang terbaru…";
    try {
      const assessment = await invoke("reassess_clip_candidate", { url: source(), start, end });
      if (generation !== requestGeneration || editing !== clip || range()[0] !== start || range()[1] !== end) return;
      Object.assign(clip, assessment, { assessedRange: [start, end] });
      reason.textContent = assessment.reason;
      suggestion.textContent = assessment.suggestion || "";
      editorStatus.textContent = "";
      renderCandidates();
    } catch (error) {
      if (generation === requestGeneration && editing === clip) {
        editorStatus.textContent = `Penilaian ulang gagal. ${error}`;
      }
    } finally {
      reassessing = false;
      reassess.disabled = false;
    }
  });
}
