#!/usr/bin/env node
/*
 * npm run flush            -> flush the IDE on :8080 (or $MBBIDE_PORT)
 * npm run flush -- 8090    -> flush specific ports
 * npm run flush:all        -> flush every IDE server that answers on 8080 / 8090 / 9000
 *
 * "Flush" drops the server's in-memory frontend cache and rebuilds the bundle from disk, so
 * an update is served without restarting. Hotspot device ports (9000+) share the owner's
 * build, so flushing the owner flushes them too. Open tabs notice the new build within a
 * minute (or on focus) and show "⟳ New build — reload" in the status bar.
 */
const args = process.argv.slice(2);
const all = args.includes("--all");
const explicit = args.filter((a) => /^\d+$/.test(a)).map(Number);
const ports = explicit.length
  ? explicit
    : all
    ? [8080, 8090, 9000]
    : [Number(process.env.MBBIDE_PORT || process.env.ADMIN_PORT || 8080)];

async function flush(port) {
  const base = `http://127.0.0.1:${port}`;
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 15000);
  try {
    const res = await fetch(`${base}/api/cache/flush`, { method: "POST", signal: ctl.signal });
    if (!res.ok) return { port, ok: false, msg: `HTTP ${res.status} (not an owner IDE server?)` };
    const r = await res.json();
    return {
      port,
      ok: true,
      msg: `v${r.version} build ${r.previousBuildId} -> ${r.buildId}${r.changed ? "" : " (no changes)"} · ${r.filesDropped} files dropped · rebuilt in ${r.buildMs} ms`
    };
  } catch (err) {
    const why = err && err.name === "AbortError" ? "timed out (server busy or hung — restart it)" : "not running";
    return { port, ok: false, skipped: !explicit.length && all, msg: why };
  } finally {
    clearTimeout(t);
  }
}

(async () => {
  console.log("🧹 Flushing build…");
  let flushed = 0;
  for (const port of ports) {
    const r = await flush(port);
    if (r.ok) flushed += 1;
    console.log(`  ${r.ok ? "✓" : r.skipped ? "–" : "✗"} :${port}  ${r.msg}`);
  }
  if (!flushed) {
    console.log("Nothing flushed. Start the IDE with `npm start` (or pass the port: npm run flush -- 8090).");
    process.exitCode = 1;
  } else {
    console.log("Done. Open tabs will offer \"⟳ New build — reload\"; or press 🧹 Delete cache in the status bar.");
  }
})();
