const WIDTH = 540;
const HEIGHT = 960;
const MAX_LAYERS = 12;
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

let assetDatabase;
function database() {
  assetDatabase ??= new Promise((resolve, reject) => {
    const request = indexedDB.open("klipku.layer-assets", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("png");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }).catch(error => {
    assetDatabase = undefined;
    throw error;
  });
  return assetDatabase;
}

async function asset(id, image) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction("png", image ? "readwrite" : "readonly");
    const store = transaction.objectStore("png");
    const request = image ? store.put(image, id) : store.get(id);
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = () => reject(transaction.error);
  });
}

async function imageFor(id) {
  const blob = await asset(id);
  if (!blob) throw new Error("Aset logo tidak ditemukan di perangkat.");
  return createImageBitmap(blob);
}

function draw(ctx, layer, image) {
  const x = WIDTH * layer.x / 100;
  const y = HEIGHT * layer.y / 100;
  const size = WIDTH * layer.size / 100;
  if (layer.kind === "logo") {
    if (image) ctx.drawImage(image, x, y, size, size * image.height / image.width);
    return;
  }
  ctx.font = `bold ${size}px sans-serif`;
  ctx.textBaseline = "top";
  ctx.lineJoin = "round";
  ctx.lineWidth = Math.max(1, size * 0.07);
  ctx.strokeStyle = "#000000";
  ctx.fillStyle = layer.color;
  const available = WIDTH - x;
  if (available <= 0) return;
  layer.text.split("\n").forEach((line, index) => {
    const top = y + size * 1.2 * index;
    ctx.strokeText(line, x, top, available);
    ctx.fillText(line, x, top, available);
  });
}

function validTiming(layer) {
  return !layer.timed || (Number.isFinite(layer.start) && layer.start >= 0
    && (layer.end === "" || (Number.isFinite(layer.end) && layer.end > layer.start)));
}

export async function rasterizeLayers(layers, durationMs) {
  const result = [];
  if (!layers?.length) return result;
  const canvas = document.createElement("canvas");
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("KlipKu tidak bisa merender layer.");
  for (const layer of layers) {
    if (!layer.visible) continue;
    if (!validTiming(layer)) throw new Error(`Waktu layer “${layer.name}” tidak valid.`);
    const startMs = layer.timed ? Math.round(layer.start * 1000) : 0;
    if (startMs >= durationMs) continue;
    const endMs = layer.timed && layer.end !== ""
      ? Math.min(durationMs, Math.round(layer.end * 1000)) : durationMs;
    if (endMs <= startMs) continue;
    const image = layer.kind === "logo" ? await imageFor(layer.assetId) : null;
    ctx.clearRect(0, 0, WIDTH, HEIGHT);
    draw(ctx, layer, image);
    image?.close();
    const encoded = canvas.toDataURL("image/png");
    result.push({ png: encoded.slice("data:image/png;base64,".length), startMs, endMs });
  }
  return result;
}

export function initClipLayers({ start, end, seconds }) {
  const video = document.getElementById("clip-preview-video");
  const canvas = document.getElementById("clip-layer-canvas");
  const ctx = canvas.getContext?.("2d");
  const options = document.getElementById("layer-options");
  const selectionBox = document.getElementById("layer-selection-box");
  const resizeHandle = document.getElementById("layer-resize-handle");
  const timeline = document.getElementById("layer-timeline");
  const tracks = document.getElementById("layer-tracks");
  const playhead = document.getElementById("layer-playhead");
  const playheadTime = document.getElementById("layer-playhead-time");
  const list = document.getElementById("layer-list");
  const feedback = document.getElementById("layer-status");
  const addText = document.getElementById("add-text-layer");
  const addLogo = document.getElementById("add-logo-layer");
  const logoFile = document.getElementById("layer-logo-file");
  const controls = Object.fromEntries(
    ["text", "color", "x", "y", "size", "visible", "timed", "start", "end"]
      .map(key => [key, document.getElementById(`layer-${key}`)])
  );
  const timeFields = document.getElementById("layer-time-fields");
  const textFields = document.getElementById("layer-text-fields");
  const closer = document.getElementById("layer-forward");
  const farther = document.getElementById("layer-backward");
  let layers = [];
  let selected = -1;
  let revision = 0;
  let importing = false;
  let drag;
  const images = new Map();

  function clipDuration() {
    return Math.max(0, seconds(end.value) - seconds(start.value)) || 0;
  }

  function positionAtPlayhead() {
    return Number.isFinite(seconds(start.value)) ? video.currentTime - seconds(start.value) : 0;
  }

  function visibleAt(layer, time) {
    const timeMs = Math.round(time * 1000);
    return layer?.visible && validTiming(layer) && (!layer.timed
      || (timeMs >= Math.round(layer.start * 1000)
        && (layer.end === "" || timeMs < Math.round(layer.end * 1000))));
  }

  function redraw() {
    if (!ctx) return;
    ctx.clearRect(0, 0, WIDTH, HEIGHT);
    const time = positionAtPlayhead();
    const duration = clipDuration();
    const current = clamp(time, 0, duration);
    playhead.value = current;
    playheadTime.textContent = `${current.toFixed(2)} dtk`;
    const timeMs = Math.round(time * 1000);
    const insideClip = timeMs >= 0 && (!duration || timeMs < Math.round(duration * 1000));
    const active = layers[selected];
    const showBox = insideClip && visibleAt(active, time);
    selectionBox.classList.toggle("hidden", !showBox);
    if (!insideClip) return;

    for (const layer of layers) {
      if (visibleAt(layer, time)) draw(ctx, layer, images.get(layer.assetId));
    }
    if (showBox) {
      const image = images.get(active.assetId);
      const size = WIDTH * active.size / 100;
      const lines = active.kind === "text" ? active.text.split("\n") : [];
      ctx.font = `bold ${size}px sans-serif`;
      const width = active.kind === "logo" ? size
        : Math.min(WIDTH * (100 - active.x) / 100, Math.max(size, ...lines.map(line => ctx.measureText?.(line)?.width ?? size)));
      const height = image ? size * image.height / image.width : size * 1.2 * Math.max(1, lines.length);
      selectionBox.style.left = `${active.x}%`;
      selectionBox.style.top = `${active.y}%`;
      selectionBox.style.width = `${width / WIDTH * 100}%`;
      selectionBox.style.height = `${height / HEIGHT * 100}%`;
    }
  }

  function seek(time) {
    const clipStart = seconds(start.value);
    if (!Number.isFinite(clipStart) || video.readyState < 1) return;
    video.pause();
    video.currentTime = clipStart + time;
    redraw();
  }

  function timing(layer, duration) {
    const from = layer.timed ? clamp(layer.start || 0, 0, duration) : 0;
    const to = layer.timed && Number.isFinite(layer.end) ? clamp(layer.end, from, duration) : duration;
    return [from, to];
  }

  function updateTrack(bar, layer, duration) {
    const [from, to] = timing(layer, duration);
    bar.style.left = `${from / duration * 100}%`;
    bar.style.width = `${(to - from) / duration * 100}%`;
    bar.title = `${from.toFixed(2)}–${to.toFixed(2)} dtk`;
  }

  function renderTimeline() {
    const duration = clipDuration();
    timeline.classList.toggle("hidden", !duration || !layers.length);
    tracks.replaceChildren();
    if (!duration || !layers.length) return;
    playhead.max = duration;
    for (const [index, layer] of layers.entries()) {
      const row = document.createElement("div");
      row.className = "layer-track-row";
      const label = document.createElement("button");
      label.type = "button";
      label.className = "btn secondary";
      label.textContent = layer.kind === "text" ? `Teks ${index + 1}` : layer.name;
      label.setAttribute("aria-pressed", String(index === selected));
      label.addEventListener("click", () => selectLayer(index));
      const lane = document.createElement("div");
      lane.className = "layer-lane";
      const bar = document.createElement("div");
      bar.className = "layer-bar";
      bar.classList.toggle("active", index === selected);
      bar.classList.toggle("muted", !layer.visible);
      updateTrack(bar, layer, duration);
      for (const edge of ["start", "end"]) {
        const handle = document.createElement("span");
        handle.className = `layer-trim layer-trim-${edge}`;
        handle.dataset.edge = edge;
        bar.append(handle);
      }
      lane.addEventListener("pointerdown", event => {
        if (event.target === lane) {
          const rect = lane.getBoundingClientRect();
          seek(clamp((event.clientX - rect.left) / rect.width, 0, 1) * duration);
        }
      });
      bar.addEventListener("pointerdown", event => {
        const mode = event.target.dataset.edge || "move";
        const [from, to] = timing(layer, duration);
        drag = { kind: "time", layer, index, mode, from, to, duration, bar,
          width: lane.getBoundingClientRect().width, x: event.clientX, pointer: event.pointerId };
        bar.setPointerCapture(event.pointerId);
        event.preventDefault();
      });
      bar.addEventListener("pointermove", moveDrag);
      bar.addEventListener("pointerup", finishDrag);
      bar.addEventListener("pointercancel", finishDrag);
      lane.append(bar);
      row.append(label, lane);
      tracks.append(row);
    }
  }

  function selectLayer(index) {
    selected = index;
    if (!visibleAt(layers[index], positionAtPlayhead())) seek(timing(layers[index], clipDuration())[0]);
    render();
  }

  function moveDrag(event) {
    if (!drag || drag.pointer !== event.pointerId || !drag.width) return;
    const layer = drag.layer;
    const dx = (event.clientX - drag.x) / drag.width;
    if (drag.kind === "stage") {
      if (drag.resize) layer.size = Math.round(clamp(drag.size + dx * 100, 1, 100));
      else {
        layer.x = Math.round(clamp(drag.left + dx * 100, 0, 100));
        layer.y = Math.round(clamp(drag.top + (event.clientY - drag.y) / drag.height * 100, 0, 100));
      }
      controls.x.value = layer.x;
      controls.y.value = layer.y;
      controls.size.value = layer.size;
    } else {
      const delta = dx * drag.duration;
      if (Math.abs(event.clientX - drag.x) < 2 && !drag.moved) return;
      drag.moved = true;
      const min = Math.min(0.05, drag.duration);
      let { from, to } = drag;
      if (drag.mode === "start") from = clamp(from + delta, 0, Math.max(0, to - min));
      else if (drag.mode === "end") to = clamp(to + delta, Math.min(drag.duration, from + min), drag.duration);
      else {
        from = clamp(from + delta, 0, drag.duration - (to - from));
        to = from + drag.to - drag.from;
      }
      layer.timed = true;
      layer.start = Math.round(from * 1000) / 1000;
      layer.end = Math.round(to * 1000) / 1000;
      updateTrack(drag.bar, layer, drag.duration);
    }
    redraw();
  }

  function finishDrag(event) {
    if (!drag || drag.pointer !== event.pointerId) return;
    const finished = drag;
    drag = null;
    if (finished.kind === "time") {
      selectLayer(finished.index);
      seek(timing(finished.layer, finished.duration)[finished.mode === "end" ? 1 : 0]);
    }
  }

  selectionBox.addEventListener("pointerdown", event => {
    const layer = layers[selected];
    if (!layer) return;
    const rect = canvas.getBoundingClientRect();
    drag = { kind: "stage", layer, resize: event.target === resizeHandle, size: layer.size,
      left: layer.x, top: layer.y, x: event.clientX, y: event.clientY,
      width: rect.width, height: rect.height, pointer: event.pointerId };
    selectionBox.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  selectionBox.addEventListener("pointermove", moveDrag);
  selectionBox.addEventListener("pointerup", finishDrag);
  selectionBox.addEventListener("pointercancel", finishDrag);
  playhead.addEventListener("input", () => seek(Number(playhead.value)));

  async function loadImage(id, token) {
    try {
      const bitmap = await imageFor(id);
      if (token !== revision) {
        bitmap.close();
        return;
      }
      images.get(id)?.close();
      images.set(id, bitmap);
      redraw();
    } catch {
      if (token === revision) feedback.textContent = "Aset logo tidak bisa dibuka.";
    }
  }

  function render() {
    list.replaceChildren();
    for (const [index, layer] of layers.entries()) {
      const item = document.createElement("li");
      const select = document.createElement("button");
      select.type = "button";
      select.className = "btn secondary";
      select.textContent = layer.kind === "text" ? `Teks ${index + 1}` : layer.name;
      select.setAttribute("aria-pressed", String(index === selected));
      select.addEventListener("click", () => {
        selectLayer(index);
        list.children[index]?.firstElementChild?.focus();
      });
      item.append(select);
      list.append(item);
    }
    const layer = layers[selected];
    addText.disabled = layers.length >= MAX_LAYERS;
    addLogo.disabled = importing || addText.disabled;
    options.classList.toggle("hidden", !layer);
    controls.start.disabled = controls.end.disabled = !layer?.timed;
    if (layer) {
      for (const [key, input] of Object.entries(controls)) {
        if (key === "timed" || key === "visible") input.checked = layer[key];
        else input.value = layer[key] ?? "";
      }
      textFields.classList.toggle("hidden", layer.kind !== "text");
      timeFields.classList.toggle("hidden", !layer.timed);
      closer.disabled = selected === layers.length - 1;
      farther.disabled = selected === 0;
    }
    renderTimeline();
    redraw();
  }

  function open(saved = []) {
    revision += 1;
    drag = null;
    importing = false;
    for (const bitmap of images.values()) bitmap.close();
    images.clear();
    layers = saved.map(layer => ({ ...layer }));
    selected = layers.length ? layers.length - 1 : -1;
    feedback.textContent = "";
    render();
    for (const id of new Set(layers.filter(layer => layer.kind === "logo").map(layer => layer.assetId))) {
      void loadImage(id, revision);
    }
  }

  function add(layer) {
    if (layers.length >= MAX_LAYERS) return;
    layers.push({ x: 10, y: 10, visible: true, timed: false, start: 0, end: "", ...layer });
    selected = layers.length - 1;
    render();
  }

  addText.addEventListener("click", () => {
    add({ kind: "text", name: "Teks", text: "Teks baru", color: "#ffffff", size: 8 });
    controls.text.focus();
  });
  addLogo.addEventListener("click", () => logoFile.click());
  logoFile.addEventListener("change", async () => {
    const file = logoFile.files[0];
    logoFile.value = "";
    if (!file || importing || layers.length >= MAX_LAYERS) return;
    const token = revision;
    importing = true;
    addLogo.disabled = true;
    feedback.textContent = "Menyimpan logo…";
    try {
      if (file.size > 5 * 1024 * 1024) throw new Error("Logo PNG maksimal 5 MB.");
      const header = await file.slice(0, 24).arrayBuffer();
      const signature = new Uint8Array(header);
      if (!PNG_SIGNATURE.every((byte, index) => signature[index] === byte)) {
        throw new Error("Pilih gambar PNG yang valid.");
      }
      if (header.byteLength < 24) throw new Error("Pilih gambar PNG yang valid.");
      const dimensions = new DataView(header);
      const width = dimensions.getUint32(16);
      const height = dimensions.getUint32(20);
      if (!width || !height || width > 4096 || height > 4096) {
        throw new Error("Dimensi logo PNG maksimal 4096 × 4096.");
      }
      const bitmap = await createImageBitmap(file);
      bitmap.close();
      if (token !== revision) return;
      const id = crypto.getRandomValues(new Uint32Array(4)).join("-");
      await asset(id, file);
      if (token !== revision) return;
      add({ kind: "logo", name: file.name, assetId: id, size: 25 });
      feedback.textContent = "";
      await loadImage(id, token);
    } catch (error) {
      if (token === revision) feedback.textContent = error.message || "Logo tidak bisa disimpan.";
    } finally {
      if (token === revision) {
        importing = false;
        addLogo.disabled = layers.length >= MAX_LAYERS;
      }
    }
  });

  for (const [key, input] of Object.entries(controls)) {
    input.addEventListener("input", () => {
      const layer = layers[selected];
      if (!layer) return;
      if (key === "visible" || key === "timed") layer[key] = input.checked;
      else if (key === "start" || key === "end") {
        layer[key] = input.value === "" && key === "end" ? "" : input.valueAsNumber;
      } else if (key === "x" || key === "y" || key === "size") {
        if (!Number.isFinite(input.valueAsNumber)) return;
        layer[key] = Math.max(key === "size" ? 1 : 0, Math.min(100, input.valueAsNumber));
      } else layer[key] = input.value;
      timeFields.classList.toggle("hidden", !layer.timed);
      controls.start.disabled = controls.end.disabled = !layer.timed;
      feedback.textContent = validTiming(layer) ? "" : "Waktu selesai harus sesudah waktu mulai.";
      if (key === "timed" || key === "start" || key === "end" || key === "visible") renderTimeline();
      redraw();
    });
  }

  for (const [button, step] of [[closer, 1], [farther, -1]]) {
    button.addEventListener("click", () => {
      const next = selected + step;
      if (selected < 0 || next < 0 || next >= layers.length) return;
      [layers[next], layers[selected]] = [layers[selected], layers[next]];
      selected = next;
      render();
    });
  }
  document.getElementById("remove-layer").addEventListener("click", () => {
    layers.splice(selected, 1);
    selected = Math.min(selected, layers.length - 1);
    render();
    if (selected === -1) addText.focus();
  });

  for (const event of ["timeupdate", "seeked", "loadedmetadata"]) video.addEventListener(event, redraw);
  for (const field of [start, end]) field.addEventListener("input", () => {
    renderTimeline();
    redraw();
  });

  return {
    open,
    snapshot: () => layers.map(layer => ({ ...layer })),
    validate() {
      if (importing || layers.some(layer => !validTiming(layer))) {
        feedback.textContent = importing ? "Tunggu sampai logo selesai disimpan." : "Periksa waktu mulai dan selesai layer.";
        return false;
      }
      return true;
    }
  };
}
