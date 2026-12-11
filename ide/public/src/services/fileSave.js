window.__MBB.define("services/fileSave", (_require, exports) => {
  /**
   * "Save As…" outside the project, like VS Code's native save dialog:
   *   Android app   the system file picker (DocumentsUI, ACTION_CREATE_DOCUMENT) through the
   *                 MochiAndroid.saveAs bridge (MainActivity); the result comes back as a
   *                 "mochi-save-as" window event.
   *   Chrome/Edge   window.showSaveFilePicker (File System Access API).
   *   other         a download of the file.
   * Resolves { ok, where, name } or { ok: false, cancelled | error }.
   */
  const MIME = {
    js: "text/javascript", mjs: "text/javascript", cjs: "text/javascript", ts: "text/plain",
    json: "application/json", html: "text/html", htm: "text/html", css: "text/css",
    md: "text/markdown", txt: "text/plain", xml: "text/xml", svg: "image/svg+xml",
    py: "text/x-python", sh: "text/x-sh", c: "text/x-c", h: "text/x-c", cpp: "text/x-c++",
    java: "text/x-java", kt: "text/plain", yml: "text/yaml", yaml: "text/yaml", csv: "text/csv"
  };
  const mimeOf = (name) => MIME[String(name).split(".").pop().toLowerCase()] || "text/plain";

  function toBase64(text) {
    const bytes = new TextEncoder().encode(String(text));
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }

  const trace = (kind, data) => {
    try { _require("services/ideTrace").trace(kind, data); } catch { /* no trace */ }
  };

  let seq = 0;
  function viaAndroid(name, content) {
    const id = `sa${Date.now().toString(36)}${++seq}`;
    return new Promise((resolve) => {
      const onResult = (ev) => {
        const d = ev.detail || {};
        if (d.id !== id) return;
        window.removeEventListener("mochi-save-as", onResult);
        resolve(d.ok ? { ok: true, where: d.uri, name: d.name || name } : { ok: false, cancelled: !!d.cancelled, error: d.error });
      };
      window.addEventListener("mochi-save-as", onResult);
      try {
        window.MochiAndroid.saveAs(id, name, mimeOf(name), toBase64(content));
      } catch (err) {
        window.removeEventListener("mochi-save-as", onResult);
        resolve({ ok: false, error: String(err && err.message ? err.message : err) });
      }
    });
  }

  async function viaPicker(name, content) {
    try {
      const handle = await window.showSaveFilePicker({ suggestedName: name });
      const w = await handle.createWritable();
      await w.write(String(content));
      await w.close();
      return { ok: true, where: handle.name, name: handle.name };
    } catch (err) {
      if (err && err.name === "AbortError") return { ok: false, cancelled: true };
      return { ok: false, error: String(err && err.message ? err.message : err) };
    }
  }

  function viaDownload(name, content) {
    const url = URL.createObjectURL(new Blob([String(content)], { type: mimeOf(name) }));
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    return { ok: true, where: "Downloads", name };
  }

  /** Android bridge available (the app's WebView, APK 0.0.3_alpha-local4+) */
  const hasAndroidSaveAs = () => !!(window.MochiAndroid && typeof window.MochiAndroid.saveAs === "function");

  async function saveAsDocument({ name, content }) {
    const fileName = String(name || "untitled.txt").split("/").pop();
    const how = hasAndroidSaveAs() ? "documentsui" : typeof window.showSaveFilePicker === "function" ? "picker" : "download";
    trace("save.as", { name: fileName, via: how, bytes: String(content).length });
    const r = how === "documentsui" ? await viaAndroid(fileName, content) : how === "picker" ? await viaPicker(fileName, content) : viaDownload(fileName, content);
    trace(r.ok ? "save.as.done" : r.cancelled ? "save.as.cancel" : "GAP.save-as", { name: fileName, via: how, where: r.where, error: r.error });
    return { ...r, via: how };
  }

  Object.assign(exports, { saveAsDocument, hasAndroidSaveAs });
});
