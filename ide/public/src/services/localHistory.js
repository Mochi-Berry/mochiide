window.__MBB.define("services/localHistory", (_require, exports) => {
  /* Local History (VS Code Timeline source "Local History"): every save keeps the saved text of
   * the file in IndexedDB of this browser/WebView, per project + path; the Timeline lists the
   * entries and opens a diff against the current text. Up to 50 entries per file, files above
   * 512 KB are not kept. */
  const DB = "mbbide-local-history";
  const STORE = "entries";
  const MAX_PER_FILE = 50;
  const MAX_BYTES = 512 * 1024;
  const MERGE_MS = 10000;
  let dbPromise = null;

  function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      if (!window.indexedDB) { reject(new Error("IndexedDB unavailable")); return; }
      const req = window.indexedDB.open(DB, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) {
          const s = db.createObjectStore(STORE, { keyPath: "id", autoIncrement: true });
          s.createIndex("doc", "doc", { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbPromise;
  }
  const docId = (scope, path) => `${scope || "workspace"}::${String(path || "").replace(/^\/+/, "")}`;

  function allFor(db, doc) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readonly");
      const req = tx.objectStore(STORE).index("doc").getAll(doc);
      req.onsuccess = () => resolve((req.result || []).sort((a, b) => b.at - a.at));
      req.onerror = () => reject(req.error);
    });
  }

  /** keep one version (after a save); same text as the newest entry: nothing new */
  async function record(scope, path, content, source = "File Saved") {
    const text = String(content ?? "");
    if (!path || text.length > MAX_BYTES) return false;
    try {
      const db = await openDb();
      const doc = docId(scope, path);
      const list = await allFor(db, doc);
      if (list.length && list[0].content === text) return false;
      await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, "readwrite");
        const store = tx.objectStore(STORE);
        // VS Code's localHistory.mergeWindow (10 s): saves close together (auto save) replace
        // the newest entry instead of piling up
        const merge = list.length && Date.now() - list[0].at < MERGE_MS && list[0].source === source;
        if (merge) store.delete(list[0].id);
        store.add({ doc, path, at: Date.now(), source, content: text });
        for (const old of list.slice(merge ? MAX_PER_FILE : MAX_PER_FILE - 1)) store.delete(old.id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      return true;
    } catch {
      return false;
    }
  }

  async function list(scope, path) {
    try {
      const db = await openDb();
      return await allFor(db, docId(scope, path));
    } catch {
      return [];
    }
  }

  async function remove(id) {
    try {
      const db = await openDb();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, "readwrite");
        tx.objectStore(STORE).delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      return true;
    } catch {
      return false;
    }
  }

  exports.localHistory = { record, list, remove };
});
