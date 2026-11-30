import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

class Element {
  handlers = new Map();
  children = [];
  value = "";
  textContent = "";
  classes = new Set();
  classList = {
    add: name => this.classes.add(name),
    remove: name => this.classes.delete(name),
    contains: name => this.classes.has(name),
    toggle: (name, enabled) => enabled ? this.classes.add(name) : this.classes.delete(name),
  };
  style = { setProperty() {} };
  currentTime = 0;
  readyState = 0;
  paused = true;

  setAttribute() {}
  removeAttribute(name) { delete this[name]; }
  dispatchEvent(event) { void this.fire(event.type); }
  load() {}
  pause() { this.paused = true; }
  async play() { this.paused = false; }

  addEventListener(event, handler) { this.handlers.set(event, handler); }
  async fire(event) { await this.handlers.get(event)?.({ preventDefault() {} }); }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren() { this.children = []; }
  focus() {}
  showModal() { this.open = true; }
  close() { this.open = false; }
  querySelector() { return new Element(); }
}

test("clip export controls and detailed progress are inside the editor", () => {
  const html = readFileSync(new URL("../src/index.html", import.meta.url), "utf8");
  const editor = html.match(/<dialog id="candidate-editor"[\s\S]*?<\/dialog>/)[0];
  for (const id of ["sub-color", "pov-tracking", "export-channel-switcher", "clipper-progress-container"]) {
    assert.ok(editor.includes(`id="${id}"`));
    assert.equal(html.split(`id="${id}"`).length, 2);
  }
});

test("candidate selection and edits reach the existing Tauri export command", async () => {
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  globalThis.document = {
    getElementById: element,
    querySelectorAll: () => [],
    querySelector: selector => element(selector),
    createElement: () => new Element(),
  };
  const requests = [];
  let failReassessment = true;
  let failAnalysis = false;
  const window = new Element();
  const preferences = new Map([["klipku.export.channelName", "Channel Lama"]]);
  window.localStorage = {
    getItem: key => preferences.get(key) ?? null,
    setItem: (key, value) => preferences.set(key, value),
  };
  globalThis.window = window;
  window.__TAURI__ = {
    core: {
      convertFileSrc: path => `asset://localhost${path}`,
      async invoke(command, args) {
        requests.push({ command, args });
        switch (command) {
          case "check_status": return { ffmpeg: true, yt_dlp: true, yunet: true, whisper_model: true, whisper_cli: true };
          case "analyze_clip_candidates":
            if (failAnalysis) throw new Error("Ollama tidak tersedia.");
            return {
            candidates: [
              { start_ms: 8000, end_ms: 42000, reason: "Jawaban lengkap.", suggestion: null },
              { start_ms: 65000, end_ms: 95000, reason: "Contoh konkret.", suggestion: null },
            ],
            completed_chunks: 1,
            total_chunks: 1,
          };
          case "reassess_clip_candidate":
            if (failReassessment) throw new Error("Ollama tidak tersedia.");
            return { reason: "Pembuka lebih langsung.", suggestion: null };
          case "prepare_clip_preview": return "/tmp/preview.mp4";
          case "youtube_video_title": return "Judul Video Uji";
          case "start_clipper": return args.savePath;
          case "select_folder": return "/exports";
          default: throw new Error(`Unexpected command ${command}`);
        }
      },
    },
    event: { async listen() { return () => {}; } },
    path: { async join(...parts) { return parts.join("/"); } },
  };
  try {
    await import("../src/main.js");
    await window.fire("DOMContentLoaded");
    assert.equal(element("status-badge").textContent, "Sistem Siap");
    await element("open-settings").fire("click");
    assert.equal(element("settings-dialog").open, true);
    assert.equal(element("channel-switcher").value, "Channel Lama");
    element("channel-name").value = "KlipKu Channel";
    await element("add-channel-form").fire("submit");
    await element("btn-browse").fire("click");

    // A new page restores the saved defaults before starting another clip.
    elements.clear();
    await window.fire("DOMContentLoaded");
    assert.equal(element("channel-switcher").value, "KlipKu Channel");
    assert.deepEqual(element("channel-switcher").children.map(option => option.value), ["", "Channel Lama", "KlipKu Channel"]);
    assert.equal(element("export-channel-switcher").value, "KlipKu Channel");
    element("header-channel-switcher").value = "Channel Lama";
    await element("header-channel-switcher").fire("change");
    assert.equal(element("export-channel-switcher").value, "Channel Lama");
    assert.equal(element("channel-switcher").value, "Channel Lama");
    assert.equal(element("save-path").value, "/exports");
    element("yt-url").value = "https://youtu.be/abcdefghijk";
    await element("yt-url").fire("input");
    assert.equal(element("clip-workspace").classes.has("hidden"), true);
    await element("video-source-form").fire("submit");
    assert.equal(element("video-source-form").classes.has("hidden"), true);
    assert.equal(element("clip-workspace").classes.has("hidden"), false);

    const candidateList = element("candidate-list");
    const editorButton = index => candidateList.children[index].children.find(button => button.textContent === "Buka editor");
    await editorButton(0).fire("click");
    assert.equal(element("candidate-editor").open, true);
    assert.equal(element("candidate-editor-start").value, "00:00:08");
    assert.equal(element("candidate-editor-end").value, "00:00:42");
    const video = element("clip-preview-video");
    assert.equal(video.src, "asset://localhost/tmp/preview.mp4");
    video.duration = 180;
    video.readyState = 1;
    await video.fire("loadedmetadata");
    assert.equal(element("clip-preview-timeline").classes.has("hidden"), false);
    assert.equal(video.currentTime, 8);
    element("clip-preview-start").value = "12500";
    await element("clip-preview-start").fire("input");
    assert.equal(element("candidate-editor-start").value, "00:00:12.500");
    assert.equal(video.currentTime, 12.5);
    element("clip-preview-end").value = "41000";
    await element("clip-preview-end").fire("input");
    assert.equal(element("candidate-editor-end").value, "00:00:41");
    await element("play-clip-range").fire("click");
    assert.equal(video.paused, false);
    assert.equal(video.currentTime, 12.5);
    video.currentTime = 41.5;
    await video.fire("timeupdate");
    assert.equal(video.paused, true);
    assert.equal(video.currentTime, 41);
    assert.match(element("candidate-editor-status").textContent, /batas sebelumnya/);
    await element("reassess-candidate").fire("click");
    assert.match(element("candidate-editor-status").textContent, /gagal/);
    assert.equal(element("candidate-editor-start").value, "00:00:12.500");
    failReassessment = false;
    await element("reassess-candidate").fire("click");
    assert.equal(element("candidate-editor-reason").textContent, "Pembuka lebih langsung.");
    await element("candidate-editor-form").fire("submit");
    await editorButton(1).fire("click");
    assert.equal(element("candidate-editor-start").value, "00:01:05");
    assert.equal(element("candidate-editor-end").value, "00:01:35");
    await element("export-editor-candidate").fire("click");
    assert.equal(element("candidate-editor").open, true);
    assert.match(element("candidate-editor-status").textContent, /Tersimpan di/);
    const individual = requests.at(-1);
    assert.match(individual.args.savePath, /_kandidat-2\.mp4$/);

    await element("add-manual-clip").fire("click");
    assert.equal(element("candidate-editor-start").value, "00:00:00");
    assert.equal(element("candidate-editor-end").value, "00:00:30");
    element("candidate-editor-start").value = "120";
    element("candidate-editor-end").value = "150";
    await element("candidate-editor-form").fire("submit");
    await element("export-candidates").fire("click");
    const batch = requests.slice(-3);
    assert.deepEqual(batch.map(call => call.command), ["start_clipper", "start_clipper", "start_clipper"]);
    assert.deepEqual(batch.map(call => [call.args.startTime, call.args.endTime]), [
      ["00:00:12.500", "00:00:41"], ["00:01:05", "00:01:35"], ["120", "150"],
    ]);
    assert.match(batch[0].args.savePath, /_kandidat-1\.mp4$/);
    assert.match(batch[1].args.savePath, /_kandidat-2\.mp4$/);
    assert.notEqual(batch[1].args.savePath, individual.args.savePath);
    assert.equal(batch[2].args.apiType, "local");
    assert.equal(batch[2].args.channelName, "Channel Lama");
    assert.match(element("candidate-export-status").textContent, /3 dari 3/);
    await element("change-video").fire("click");
    assert.equal(element("yt-url").value, "");
    assert.equal(element("clip-workspace").classes.has("hidden"), true);
    elements.clear();
    await window.fire("DOMContentLoaded");
    assert.equal(element("header-channel-switcher").value, "Channel Lama");
    const openSaved = element("saved-project-list").children[0].children[0];
    assert.equal(openSaved.children[0].children[0].src, "https://i.ytimg.com/vi/abcdefghijk/mqdefault.jpg");
    assert.equal(openSaved.children[1].children[0].textContent, "Judul Video Uji");
    assert.equal(openSaved.children[1].children[1].textContent, "https://youtu.be/abcdefghijk");
    assert.equal(openSaved.children[2].textContent, "3 klip");
    assert.equal(requests.filter(call => call.command === "youtube_video_title").length, 1);
    const previousRequests = requests.length;
    await openSaved.fire("click");
    const restored = element("candidate-list").children;
    assert.match(restored[0].children[0].textContent, /00:00:12.500 – 00:00:41/);
    assert.match(restored[2].children[0].textContent, /Klip manual/);
    assert.ok(restored[1].children.some(node => node.textContent === `Tersimpan di ${batch[1].args.savePath}`));
    assert.equal(requests.length, previousRequests);
    await element("change-video").fire("click");
    element("yt-url").value = "https://www.youtube.com/watch?v=abcdefghijk";
    await element("video-source-form").fire("submit");
    assert.equal(element("candidate-list").children.length, 3);
    assert.equal(requests.length, previousRequests);
    await element("change-video").fire("click");
    const deleteProject = element("saved-project-list").children[0].children[1];
    let confirmDelete = false;
    window.confirm = message => {
      assert.match(message, /File video yang sudah diekspor tetap ada/);
      return confirmDelete;
    };
    await deleteProject.fire("click");
    assert.equal(element("saved-project-list").children.length, 1);
    confirmDelete = true;
    await deleteProject.fire("click");
    assert.equal(element("saved-project-list").children.length, 0);
    assert.deepEqual(JSON.parse(preferences.get("klipku.projects.v1")), []);
    assert.equal(requests.length, previousRequests);
    failAnalysis = true;
    element("yt-url").value = "https://youtu.be/abcdefghijl";
    await element("video-source-form").fire("submit");
    assert.match(element("clip-workspace-status").textContent, /Analisis gagal/);
    assert.equal(element("clip-workspace").classes.has("hidden"), false);
    await element("add-manual-clip").fire("click");
    assert.equal(element("candidate-editor").open, true);
    assert.equal(element("reassess-candidate").classes.has("hidden"), true);
    await element("remove-channel").fire("click");
    assert.equal(element("export-channel-switcher").value, "");
    assert.deepEqual(element("export-channel-switcher").children.map(option => option.value), ["", "KlipKu Channel"]);
  } finally {
    delete globalThis.document;
    delete globalThis.window;
  }
});
