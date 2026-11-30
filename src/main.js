import { initCandidateReview, seconds } from "./candidate-review.js";
import { initExportPresets } from "./export-presets.js";
import { initClipLayers, rasterizeLayers } from "./clip-layers.js";

const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;

let currentTab = "local";

const EXPORT_CHANNEL_KEY = "klipku.export.channelName";
const EXPORT_CHANNELS_KEY = "klipku.export.channels";
const EXPORT_FOLDER_KEY = "klipku.export.folder";

function saveExportPreference(key, value) {
  try {
    window.localStorage.setItem(key, value);
  } catch (error) {
    console.warn("Pengaturan ekspor tidak bisa disimpan:", error);
  }
}

// Status helpers
const ICONS = {
  ok: "✔️",
  error: "❌"
};

// DOM Elements
let statusBadge, setupSection, mainSection;
let btnInstallTools, installProgressContainer, installTaskName, installTaskPct, installBar, installMsg;
let ytUrl, savePath, apiKey, btnBrowse;
let exportPresets, settingsDialog;
let clipperProgressContainer, clipperBar, clipperTaskPct, clipperTaskName, logText;

// Steps indicators
let stepDl, stepStt, stepCrop, line1, line2;

async function checkSystemStatus() {
  try {
    statusBadge.textContent = "Mengecek Sistem...";
    statusBadge.className = "badge warning";
    
    const status = await invoke("check_status");
    
    // Update individual checklist items
    updateSetupItem("tool-ffmpeg", status.ffmpeg);
    updateSetupItem("tool-ytdlp", status.yt_dlp);
    updateSetupItem("tool-yunet", status.yunet);
    updateSetupItem("tool-whisper-cli", status.whisper_cli);
    updateSetupItem("tool-whisper-model", status.whisper_model);
    
    const allInstalled = status.ffmpeg && status.yt_dlp && status.yunet && status.whisper_model && status.whisper_cli;
    
    if (allInstalled) {
      setupSection.classList.add("hidden");
      mainSection.classList.remove("hidden");
      statusBadge.textContent = "Sistem Siap";
      statusBadge.className = "badge success";
    } else {
      setupSection.classList.remove("hidden");
      mainSection.classList.add("hidden");
      statusBadge.textContent = "Perkakas Kurang";
      statusBadge.className = "badge warning";
    }
  } catch (err) {
    showError("Gagal mengecek status sistem: " + err);
  }
}

function updateSetupItem(id, isInstalled) {
  const el = document.getElementById(id);
  if (!el) return;
  
  const icon = el.querySelector(".status-icon");
  if (isInstalled) {
    el.classList.add("ok");
    icon.textContent = ICONS.ok;
  } else {
    el.classList.remove("ok");
    icon.textContent = ICONS.error;
  }
}

async function installDependencies() {
  btnInstallTools.disabled = true;
  installProgressContainer.classList.remove("hidden");
  
  // Start listener for install progress
  const unlisten = await listen("tool-install-progress", (event) => {
    const payload = event.payload;
    
    installTaskName.textContent = payload.task.toUpperCase();
    installTaskPct.textContent = `${Math.round(payload.progress)}%`;
    installBar.style.width = `${payload.progress}%`;
    installMsg.textContent = payload.message;
    
    if (payload.task === "done") {
      setTimeout(() => {
        unlisten();
        installProgressContainer.classList.add("hidden");
        btnInstallTools.disabled = false;
        checkSystemStatus();
      }, 1500);
    }
  });
  
  try {
    await invoke("install_tools");
  } catch (err) {
    installMsg.textContent = "Error: " + err;
    installMsg.style.color = "var(--accent-red)";
    btnInstallTools.disabled = false;
  }
}

function appendLog(message) {
  logText.textContent += "\n" + message;
  const container = document.querySelector(".log-container");
  container.scrollTop = container.scrollHeight;
}

function resetClipperProgress() {
  clipperBar.style.width = "0%";
  clipperTaskPct.textContent = "0%";
  logText.textContent = "Inisialisasi pemrosesan...";
  
  stepDl.classList.add("active");
  stepStt.classList.remove("active");
  stepCrop.classList.remove("active");
  line1.classList.remove("active");
  line2.classList.remove("active");
}

let exportInProgress = false;
let exportSequence = 0;

async function exportClips(clips, { onResult = () => {} } = {}) {
  if (exportInProgress) return false;
  const url = ytUrl.value.trim();
  const path = savePath.value.trim();
  const key = apiKey.value.trim();
  const mode = currentTab;
  if (!url || clips.some(({ start, end }) => !start || !end)) {
    alert("Masukkan URL YouTube dan tentukan rentang klip.");
    return false;
  }
  if (!path || (mode === "cloud" && !key)) {
    settingsDialog.showModal();
    (path ? apiKey : btnBrowse).focus();
    return false;
  }

  const options = {
    url,
    apiType: mode,
    apiKey: mode === "cloud" ? key : null,
    apiModel: mode === "cloud" ? "whisper-large-v3-turbo" : null
  };
  const styles = clips.map(clip => exportPresets.optionsFor(clip.exportStyle));
  exportInProgress = true;
  clipperProgressContainer.classList.remove("hidden");
  const batchId = `${Date.now()}_${++exportSequence}`;
  let unlisten;
  let completed = 0;
  try {
    unlisten = await listen("clipper-progress", event => {
      const payload = event.payload;
    
      appendLog(`[${payload.task.toUpperCase()}] ${payload.message}`);
    
      let displayPct = payload.progress;
    
      // Step state machine based on task type
      if (payload.task === "download") {
        clipperTaskName.textContent = "Mengunduh Video YouTube...";
        stepDl.classList.add("active");
      
        // Parse real yt-dlp percentage if available
        const dlMatch = payload.message.match(/\[download\]\s+([\d\.]+)%/);
        if (dlMatch && dlMatch[1]) {
          displayPct = parseFloat(dlMatch[1]);
        }
      } else if (payload.task === "transcribe") {
        clipperTaskName.textContent = "Membuat Subtitel Otomatis...";
        stepDl.classList.add("active");
        line1.classList.add("active");
        stepStt.classList.add("active");
      } else if (payload.task === "render") {
        clipperTaskName.textContent = "Memproses Reframing (Smart POV)...";
        stepDl.classList.add("active");
        line1.classList.add("active");
        stepStt.classList.add("active");
        line2.classList.add("active");
        stepCrop.classList.add("active");
      } else if (payload.task === "done") {
        displayPct = 100;
      }
      clipperBar.style.width = `${displayPct}%`;
      clipperTaskPct.textContent = `${Math.round(displayPct)}%`;
    });
    for (const [index, clip] of clips.entries()) {
      resetClipperProgress();
      clipperTaskName.textContent = `Mengekspor klip ${index + 1} dari ${clips.length}…`;
      const suffix = clip.number ? `_kandidat-${clip.number}` : "";
      try {
        const savePath = await window.__TAURI__.path.join(path, `klipku_clip_${batchId}${suffix}.mp4`);
        const durationMs = Math.round((seconds(clip.end) - seconds(clip.start)) * 1000);
        const layers = await rasterizeLayers(clip.exportStyle?.layers, durationMs);
        const savedPath = await invoke("start_clipper", {
          ...options, ...styles[index], startTime: clip.start, endTime: clip.end, savePath, layers
        });
        completed += 1;
        onResult(clip, { path: savedPath || savePath });
        appendLog(`[DONE] ${savedPath || savePath}`);
      } catch (error) {
        onResult(clip, { error: String(error) });
        appendLog(`[ERROR] Klip ${clip.number ?? index + 1}: ${error}`);
      }
    }
    clipperTaskName.textContent = completed === clips.length
      ? `${completed} klip berhasil diekspor`
      : `${completed} dari ${clips.length} klip berhasil diekspor`;
    return true;
  } catch (error) {
    clipperTaskName.textContent = "Gagal memulai ekspor";
    appendLog(`[ERROR] ${error}`);
    return false;
  } finally {
    unlisten?.();
    exportInProgress = false;
  }
}

function showError(msg) {
  console.error(msg);
  statusBadge.textContent = "Error";
  statusBadge.className = "badge error";
}

// Initial setup
window.addEventListener("DOMContentLoaded", () => {
  // Elements binding
  statusBadge = document.getElementById("status-badge");
  setupSection = document.getElementById("setup-section");
  mainSection = document.getElementById("main-section");
  
  btnInstallTools = document.getElementById("btn-install-tools");
  installProgressContainer = document.getElementById("install-progress-container");
  installTaskName = document.getElementById("install-task-name");
  installTaskPct = document.getElementById("install-task-pct");
  installBar = document.getElementById("install-bar");
  installMsg = document.getElementById("install-msg");
  
  ytUrl = document.getElementById("yt-url");
  savePath = document.getElementById("save-path");
  apiKey = document.getElementById("api-key");
  btnBrowse = document.getElementById("btn-browse");
  settingsDialog = document.getElementById("settings-dialog");
  document.getElementById("open-settings").addEventListener("click", () => settingsDialog.showModal());
  const channelSwitcher = document.getElementById("export-channel-switcher");
  const settingsChannelSwitcher = document.getElementById("channel-switcher");
  const channelSwitchers = [
    document.getElementById("header-channel-switcher"), settingsChannelSwitcher
  ];
  const channelName = document.getElementById("channel-name");
  const removeChannel = document.getElementById("remove-channel");
  let channels = [];
  let activeChannel = "";
  try {
    savePath.value = window.localStorage.getItem(EXPORT_FOLDER_KEY) ?? "";
    activeChannel = window.localStorage.getItem(EXPORT_CHANNEL_KEY) ?? "";
    const stored = JSON.parse(window.localStorage.getItem(EXPORT_CHANNELS_KEY) ?? "null");
    channels = Array.isArray(stored)
      ? [...new Set(stored.filter(name => typeof name === "string" && name.trim()))]
      : activeChannel ? [activeChannel] : [];
  } catch (error) {
    console.warn("Pengaturan ekspor tidak bisa dimuat:", error);
  }

  function renderChannelSwitchers() {
    const editorChannel = document.getElementById("candidate-editor").open ? channelSwitcher.value : activeChannel;
    const validEditorChannel = channels.includes(editorChannel) ? editorChannel : "";
    for (const switcher of [...channelSwitchers, channelSwitcher]) {
      switcher.replaceChildren();
      for (const name of ["", ...channels]) {
        const option = document.createElement("option");
        option.value = name;
        option.textContent = name || "Tanpa metadata channel";
        switcher.append(option);
      }
      switcher.value = switcher === channelSwitcher ? validEditorChannel : activeChannel;
    }
    removeChannel.disabled = !activeChannel;
  }

  function saveChannels() {
    saveExportPreference(EXPORT_CHANNELS_KEY, JSON.stringify(channels));
    saveExportPreference(EXPORT_CHANNEL_KEY, activeChannel);
    renderChannelSwitchers();
  }

  if (!channels.includes(activeChannel)) activeChannel = "";
  renderChannelSwitchers();
  for (const switcher of channelSwitchers) {
    switcher.addEventListener("change", () => {
      activeChannel = switcher.value;
      saveChannels();
    });
  }
  document.getElementById("add-channel-form").addEventListener("submit", event => {
    event.preventDefault();
    const name = channelName.value.trim();
    if (!name) return;
    if (!channels.includes(name)) channels.push(name);
    activeChannel = name;
    saveChannels();
    channelName.value = "";
    settingsChannelSwitcher.focus();
  });
  removeChannel.addEventListener("click", () => {
    channels = channels.filter(name => name !== activeChannel);
    activeChannel = "";
    saveChannels();
    settingsChannelSwitcher.focus();
  });

  const layerPanel = initClipLayers({
    start: document.getElementById("candidate-editor-start"),
    end: document.getElementById("candidate-editor-end"),
    seconds,
  });
  exportPresets = initExportPresets({
    layerPanel,
    channel: channelSwitcher,
    activeChannel: () => activeChannel,
    hasChannel: name => name === "" || channels.includes(name),
  });
  initCandidateReview({ ytUrl, invoke, listen, exportClips, exportPresets });

  clipperProgressContainer = document.getElementById("clipper-progress-container");
  clipperBar = document.getElementById("clipper-bar");
  clipperTaskPct = document.getElementById("clipper-task-pct");
  clipperTaskName = document.getElementById("clipper-task-name");
  logText = document.getElementById("log-text");
  
  stepDl = document.getElementById("step-dl");
  stepStt = document.getElementById("step-stt");
  stepCrop = document.getElementById("step-crop");
  line1 = document.getElementById("line-1");
  line2 = document.getElementById("line-2");

  // Tab control
  const tabs = document.querySelectorAll(".tab-btn");
  tabs.forEach(tab => {
    tab.addEventListener("click", () => {
      tabs.forEach(t => t.classList.remove("active"));
      tab.classList.add("active");
      
      currentTab = tab.dataset.tab;
      document.querySelectorAll(".tab-content").forEach(content => {
        content.classList.remove("active");
      });
      document.getElementById(`tab-${currentTab}`).classList.add("active");
    });
  });

  // Native File Picker Browse Folder
  btnBrowse.addEventListener("click", async () => {
    try {
      const folder = await invoke("select_folder");
      savePath.value = folder;
      saveExportPreference(EXPORT_FOLDER_KEY, folder);
    } catch (err) {
      console.log("Folder browser canceled", err);
    }
  });

  // Clipper Execution

  // Install tools triggers
  btnInstallTools.addEventListener("click", installDependencies);

  // Run initial checklist
  checkSystemStatus();
});
