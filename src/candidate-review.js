import { initClipPreview } from "./clip-preview.js";

const PROJECTS_KEY = "klipku.projects.v1";

function formatTimestamp(milliseconds) {
  const seconds = Math.floor(milliseconds / 1000);
  const clock = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(part => String(part).padStart(2, "0")).join(":");
  return milliseconds % 1000 ? `${clock}.${String(milliseconds % 1000).padStart(3, "0")}` : clock;
}

export function seconds(value) {
  if (!/^(?:\d+:){0,2}\d+(?:\.\d+)?$/.test(value)) return NaN;
  const parts = value.split(":").map(Number);
  if (parts.slice(1).some(part => part >= 60)) return NaN;
  return parts.reduce((total, part) => total * 60 + part, 0);
}

export function initCandidateReview({ ytUrl, invoke, listen, exportClips, exportPresets }) {
  const search = document.getElementById("find-candidates");
  const status = document.getElementById("candidate-status");
  const list = document.getElementById("candidate-list");
  const projectSection = document.getElementById("saved-projects");
  const projectList = document.getElementById("saved-project-list");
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
  const editorProgress = document.getElementById("clipper-progress-container");
  const saveRange = document.getElementById("save-editor-range");
  const editorExport = document.getElementById("export-editor-candidate");

  let projects = [];
  try {
    const stored = JSON.parse(window.localStorage.getItem(PROJECTS_KEY) ?? "[]");
    if (Array.isArray(stored)) {
      projects = stored.filter(project => project && typeof project.id === "string"
        && typeof project.url === "string" && Array.isArray(project.candidates));
    }
  } catch (error) {
    console.warn("Proyek tidak bisa dimuat:", error);
  }

  const titleRequests = new Map();
  let projectId = null;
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
  const preview = initClipPreview({
    editor, start: editorStart, end: editorEnd, invoke, seconds, formatTimestamp
  });

  function writeProjects(entries = projects) {
    try {
      window.localStorage.setItem(PROJECTS_KEY, JSON.stringify(entries));
      return true;
    } catch {
      workspaceStatus.textContent = "Proyek tidak bisa disimpan di perangkat. Klip masih tersedia selama aplikasi terbuka.";
      return false;
    }
  }

  function requestProjectTitle(project) {
    if (!titleRequests.has(project.id)) {
      titleRequests.set(project.id, invoke("youtube_video_title", { url: project.url }).then(title => {
        const saved = projects.find(item => item.id === project.id);
        if (saved) {
          saved.title = title;
          writeProjects();
        }
        return title;
      }).catch(() => null));
    }
    return titleRequests.get(project.id);
  }

  function renderProjects() {
    const visible = projects.length > 0 && !sourceForm.classList.contains("hidden");
    projectSection.classList.toggle("hidden", !visible);
    projectList.replaceChildren();
    if (!visible) return;
    for (const project of projects) {
      const item = document.createElement("li");
      item.className = "saved-project-row";
      const open = document.createElement("button");
      open.type = "button";
      open.className = "btn secondary project-link";
      const thumbnail = document.createElement("span");
      thumbnail.className = "project-thumbnail";
      const image = document.createElement("img");
      image.alt = "";
      image.loading = "lazy";
      image.addEventListener("error", () => image.classList.add("hidden"));
      if (/^[a-zA-Z0-9_-]{11}$/.test(project.id)) {
        image.src = `https://i.ytimg.com/vi/${project.id}/mqdefault.jpg`;
        thumbnail.append(image);
      }
      const description = document.createElement("span");
      description.className = "project-description";
      const title = document.createElement("strong");
      title.textContent = project.title || project.url;
      const url = document.createElement("small");
      url.classList.add("hidden");
      url.textContent = project.url;
      if (project.title) url.classList.remove("hidden");
      else requestProjectTitle(project).then(value => {
        if (value) {
          title.textContent = value;
          url.classList.remove("hidden");
        }
      });
      description.append(title, url);
      const count = document.createElement("span");
      count.className = "project-count";
      count.textContent = `${project.candidates.length} klip`;
      open.append(thumbnail, description, count);
      open.disabled = activeRequest !== null || exporting;
      open.addEventListener("click", () => openProject(project));
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "btn secondary";
      remove.textContent = "Hapus";
      remove.setAttribute("aria-label", `Hapus proyek ${project.title || project.url}`);
      remove.disabled = open.disabled;
      remove.addEventListener("click", () => {
        const name = project.title || project.url;
        if (!window.confirm(`Hapus proyek “${name}”? Daftar klip dan edit tersimpan akan dihapus. File video yang sudah diekspor tetap ada.`)) return;
        const remaining = projects.filter(saved => saved.id !== project.id);
        if (!writeProjects(remaining)) {
          status.textContent = "Proyek gagal dihapus dari penyimpanan.";
          return;
        }
        projects = remaining;
        titleRequests.delete(project.id);
        status.textContent = "Proyek dihapus dari daftar.";
        renderProjects();
        ytUrl.focus();
      });
      item.append(open, remove);
      projectList.append(item);
    }
  }

  function persistProject() {
    if (!projectId) return;
    const previous = projects.find(project => project.id === projectId);
    const saved = {
      id: projectId,
      url: source(),
      title: previous?.title,
      candidates: candidates.map(clip => ({ ...clip })),
    };
    projects = [saved, ...projects.filter(project => project.id !== projectId)];
    writeProjects();
  }

  function showWorkspace() {
    sourceForm.classList.add("hidden");
    workspace.classList.remove("hidden");
    renderProjects();
    renderCandidates();
    (list.querySelector("button") || addManual).focus();
  }

  function openProject(project) {
    if (activeRequest !== null || exporting) return;
    resetVideo();
    ytUrl.value = project.url;
    projectId = project.id;
    candidates = project.candidates.map(clip => ({ ...clip }));
    nextClipNumber = Math.max(0, ...candidates.map(clip => clip.number)) + 1;
    workspaceStatus.textContent = project.url;
    retry.textContent = "Muat analisis";
    retry.classList.remove("hidden");
    showWorkspace();
  }

  renderProjects();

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
    editorProgress.classList.add("hidden");
    editorTitle.textContent = candidate.number ? label(candidate) : "Klip manual baru";
    editorStart.value = candidate.start;
    editorEnd.value = candidate.end;
    reason.textContent = candidate.reason || "";
    suggestion.textContent = candidate.suggestion || "";
    reassess.classList.toggle("hidden", !analysisAvailable);
    reassess.disabled = reassessing;
    editorStatus.textContent = candidate.result?.path || "";
    showStaleAssessment();
    exportPresets.open(candidate.exportStyle);
    editor.showModal();
    preview.open(source());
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
    if (Number.isFinite(startSeconds) && Number.isFinite(endSeconds) && startSeconds < endSeconds) {
      if (preview.durationMs === null || Math.round(endSeconds * 1000) <= preview.durationMs) return true;
      editorStatus.textContent = "Waktu selesai melewati durasi video.";
      return false;
    }
    editorStatus.textContent = "Isi waktu mulai dan selesai yang valid. Waktu selesai harus setelah waktu mulai.";
    return false;
  }

  function saveEditor() {
    const [start, end] = range();
    if (!validRange(start, end) || !exportPresets.validateLayers()) return false;
    if (!editing.number) {
      editing.number = nextClipNumber++;
      candidates.push(editing);
    }
    const exportStyle = exportPresets.read();
    if (editing.start !== start || editing.end !== end
      || JSON.stringify(exportPresets.optionsFor(editing.exportStyle)) !== JSON.stringify(exportStyle.options)
      || JSON.stringify(editing.exportStyle?.layers ?? []) !== JSON.stringify(exportStyle.layers)) {
      editing.result = null;
    }
    editing.exportStyle = exportStyle;
    editing.start = start;
    editing.end = end;
    persistProject();
    renderCandidates();
    return true;
  }

  async function exportCandidates(selection) {
    if (exporting || !selection.length) return;
    exporting = true;
    saveRange.disabled = true;
    editorExport.disabled = true;
    const requestGeneration = generation;
    exportStatus.textContent = `Mengekspor ${selection.length} klip…`;
    renderCandidates();
    let saved = 0;
    try {
      const ran = await exportClips(selection, {
        onResult(candidate, result) {
          candidate.result = result;
          if (result.path) saved += 1;
          if (requestGeneration === generation) {
            persistProject();
            if (editor.open && editing === candidate) {
              editorStatus.textContent = result.path ? `Tersimpan di ${result.path}` : `Ekspor gagal. ${result.error}`;
            }
            renderCandidates();
          }
        }
      });
      if (requestGeneration === generation) {
        exportStatus.textContent = ran ? `${saved} dari ${selection.length} klip berhasil diekspor.` : "";
      }
    } finally {
      exporting = false;
      saveRange.disabled = false;
      editorExport.disabled = false;
      renderCandidates();
    }
  }

  document.getElementById("candidate-editor-form").addEventListener("submit", event => {
    event.preventDefault();
    if (!exporting && saveEditor()) editor.close();
  });
  editorExport.addEventListener("click", async () => {
    if (exporting || !saveEditor()) return;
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
    projectId = null;
    candidates = [];
    nextClipNumber = 1;
    analysisAvailable = false;
    editing = null;
    retry.classList.add("hidden");
    workspace.classList.add("hidden");
    editorProgress.classList.add("hidden");
    sourceForm.classList.remove("hidden");
    renderProjects();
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
    const existing = projects.find(project => project.id === id);
    if (!projectId && existing) {
      openProject(existing);
      return;
    }
    projectId = id;
    retry.textContent = "Coba lagi";
    const requestId = ++generation;
    activeRequest = requestId;
    search.disabled = true;
    renderProjects();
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
        candidates.push({
          ...candidate, number: nextClipNumber++, start, end,
          assessedRange: [start, end]
        });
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
        persistProject();
        showWorkspace();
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
      if (clip.number) persistProject();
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
