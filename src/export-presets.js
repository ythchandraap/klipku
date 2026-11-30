const STORAGE_KEY = "klipku.export.presets.v1";
const DEFAULTS = {
  subtitleColor: "#ffff00",
  subtitleSize: 24,
  subtitleFont: "Arial",
  subtitleOutlineColor: "#000000",
  subtitleMarginV: 50,
  isPov: true,
  alpha: 0.05
};

function numberInRange(value, min, max, fallback) {
  const number = Number(value);
  return value !== "" && value != null && Number.isFinite(number)
    ? Math.min(max, Math.max(min, number))
    : fallback;
}

export function initExportPresets({ channel, activeChannel, hasChannel, layerPanel }) {
  const color = document.getElementById("sub-color");
  const size = document.getElementById("sub-size");
  const font = document.getElementById("sub-font");
  const outline = document.getElementById("sub-outline-color");
  const margin = document.getElementById("sub-margin-v");
  const pov = document.getElementById("pov-tracking");
  const pan = document.getElementById("pan-speed");
  const panValue = document.getElementById("pan-val");
  const picker = document.getElementById("export-preset");
  const nameInput = document.getElementById("export-preset-name");
  const status = document.getElementById("export-preset-status");

  let presets = [];
  try {
    const stored = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "[]");
    if (Array.isArray(stored)) {
      presets = stored.filter(preset => typeof preset?.name === "string" && preset.options);
    }
  } catch (error) {
    console.warn("Preset ekspor tidak bisa dimuat:", error);
  }

  function optionsFor(style) {
    const options = style?.options ?? {};
    return {
      subtitleColor: options.subtitleColor || DEFAULTS.subtitleColor,
      subtitleSize: Math.round(numberInRange(options.subtitleSize, 10, 72, DEFAULTS.subtitleSize)),
      subtitleFont: options.subtitleFont || DEFAULTS.subtitleFont,
      subtitleOutlineColor: options.subtitleOutlineColor || DEFAULTS.subtitleOutlineColor,
      subtitleMarginV: Math.round(numberInRange(options.subtitleMarginV, 0, 500, DEFAULTS.subtitleMarginV)),
      isPov: typeof options.isPov === "boolean" ? options.isPov : DEFAULTS.isPov,
      alpha: numberInRange(options.alpha, 0.01, 0.2, DEFAULTS.alpha),
      channelName: !Object.hasOwn(options, "channelName") ? activeChannel()
        : hasChannel(options.channelName) ? options.channelName : ""
    };
  }

  function updatePanLabel() {
    panValue.textContent = `Halus (${(Number(pan.value) / 100).toFixed(2)})`;
  }

  function apply(style) {
    const options = optionsFor(style);
    color.value = options.subtitleColor;
    size.value = String(options.subtitleSize);
    font.value = options.subtitleFont;
    outline.value = options.subtitleOutlineColor;
    margin.value = String(options.subtitleMarginV);
    pov.checked = options.isPov;
    pan.value = String(Math.round(options.alpha * 100));
    channel.value = options.channelName;
    updatePanLabel();
    layerPanel.open(style?.layers ?? []);
  }

  function read() {
    return {
      presetName: picker.value,
      layers: layerPanel.snapshot(),
      options: optionsFor({ options: {
        subtitleColor: color.value,
        subtitleSize: size.value,
        subtitleFont: font.value,
        subtitleOutlineColor: outline.value,
        subtitleMarginV: margin.value,
        isPov: pov.checked,
        alpha: pan.value === "" ? null : Number(pan.value) / 100,
        channelName: channel.value
      } })
    };
  }

  function renderPicker(selected = "") {
    picker.replaceChildren();
    for (const name of ["", ...presets.map(preset => preset.name)]) {
      const option = document.createElement("option");
      option.value = name;
      option.textContent = name || "Pengaturan klip";
      picker.append(option);
    }
    picker.value = presets.some(preset => preset.name === selected) ? selected : "";
  }

  function open(style) {
    apply(style);
    renderPicker(style?.presetName);
    nameInput.value = "";
    status.textContent = "";
  }

  picker.addEventListener("change", () => {
    const preset = presets.find(item => item.name === picker.value);
    status.textContent = "";
    if (!preset) return;
    apply(preset);
    status.textContent = hasChannel(preset.options.channelName)
      ? "Preset diterapkan. Pengaturan masih bisa disesuaikan untuk klip ini."
      : "Channel preset sudah dihapus. Pilih channel lain jika diperlukan.";
  });

  document.getElementById("save-export-preset").addEventListener("click", () => {
    const name = nameInput.value.trim();
    if (!name) {
      status.textContent = "Isi nama preset terlebih dahulu.";
      nameInput.focus();
      return;
    }
    if (presets.some(preset => preset.name.toLowerCase() === name.toLowerCase())) {
      status.textContent = "Nama preset sudah dipakai. Masukkan nama lain.";
      nameInput.focus();
      return;
    }
    if (!layerPanel.validate()) return;
    const { options, layers } = read();
    const entries = [...presets, { name, options, layers }];
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
    } catch {
      status.textContent = "Preset gagal disimpan di perangkat.";
      return;
    }
    presets = entries;
    renderPicker(name);
    nameInput.value = "";
    status.textContent = `Preset “${name}” tersimpan.`;
  });

  for (const control of [color, size, font, outline, margin, pov, pan, channel]) {
    const markCustom = () => {
      picker.value = "";
      status.textContent = "";
      if (control === pan) updatePanLabel();
    };
    control.addEventListener("input", markCustom);
    control.addEventListener("change", markCustom);
  }
  return { open, read, optionsFor, validateLayers: layerPanel.validate };
}
