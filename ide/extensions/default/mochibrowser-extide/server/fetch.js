/*
 * MochiBrowser: server side.
 *
 * GET /api/browser/fetch?url=<http(s) url>&lang=<Accept-Language>
 *   The page is fetched here with curl and handed to the client, which renders it natively
 *   (Shadow DOM, no iframe) or in a sandboxed srcdoc frame. Sites that refuse to be framed
 *   (X-Frame-Options / CSP frame-ancestors) still open, and the page never gets the IDE's
 *   origin, cookies or API. The IDE's own server is never fetched (its API trusts this machine).
 *
 * The IDE loads this file at boot and calls registerMochiBrowser(app, host) with what it needs
 * from the host, so this module has no import of the IDE's internals.
 *
 *   host.ideRoot        folder for the request files (<ideRoot>/.ide/browser-N.curl)
 *   host.isWindows      true: run curl.exe
 *   host.writeText      (path, text) => void
 *   host.mkdir          (path) => void (ignores "exists")
 *   host.execBounded    async (cmd, { timeoutMs, maxBytes }) => { output } | null
 *   host.exec           (cmd, { mergeStderr }) => { output }  (fallback)
 */

export const MOCHIBROWSER_VERSION = "0.1.0";
export const BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36 MochiBrowser/" + MOCHIBROWSER_VERSION;

const MARK = "\u0001MBB\u0001";
const MAX_BYTES = 6 * 1024 * 1024;

/** "https://a.b:8080/x" -> { scheme, host, hostName, port } or null when it is not a plain http(s) URL */
export function parseTarget(raw) {
  const m = /^(https?):\/\/([^/?#\s]+)([^\s]*)$/i.exec(String(raw || ""));
  if (!m || /["\\\r\n]/.test(raw)) return null;
  const scheme = m[1].toLowerCase();
  const host = m[2].toLowerCase().replace(/^[^@]*@/, "");
  const hostName = host.replace(/:\d+$/, "");
  const port = (/:(\d+)$/.exec(host) || [])[1] || (scheme === "https" ? "443" : "80");
  return { scheme, host, hostName, port };
}

/** true when the URL points back at the IDE server that serves this request */
export function isSelf(target, selfHostHeader) {
  const self = String(selfHostHeader || "").toLowerCase();
  const selfPort = (/:(\d+)$/.exec(self) || [])[1] || "80";
  if (target.host === self) return true;
  return /^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|0\.0\.0\.0)$/.test(target.hostName) && target.port === selfPort;
}

/** curl config file text (-K): no shell quoting needed, the URL cannot inject options */
export function curlConfig(url, lang) {
  return [
    'url = "' + url + '"',
    'user-agent = "' + BROWSER_UA + '"',
    'header = "Accept: text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5"',
    'header = "Accept-Language: ' + String(lang || "en-US,en;q=0.8").replace(/[^A-Za-z0-9,;=.-]/g, "") + '"',
    "silent", "show-error", "location", "compressed",
    "max-redirs = 8", "max-time = 25", "max-filesize = " + MAX_BYTES,
    'write-out = "' + MARK + "%{url_effective}" + MARK + "%{content_type}" + MARK + '%{http_code}"'
  ].join("\n") + "\n";
}

/** curl output (body + write-out trailer) -> the JSON the client gets */
export function parseCurlOutput(text, requested) {
  const parts = String(text || "").split(MARK);
  if (parts.length < 4) return { ok: false, httpStatus: 502, error: String(text || "").trim().slice(0, 400) || "The page could not be loaded." };
  const status = Number(parts.pop()) || 0;
  const contentType = String(parts.pop() || "");
  const url = String(parts.pop() || requested);
  const html = parts.join(MARK);
  return { ok: status > 0 && status < 400, status, url, contentType, html, error: status >= 400 ? "HTTP " + status : undefined };
}

export function registerMochiBrowser(app, host) {
  let seq = 0;
  app.get("/api/browser/fetch", async (req, res) => {
    const raw = String((req.query && req.query.url) || "").trim();
    const target = parseTarget(raw);
    if (!target) {
      res.status(400).json({ ok: false, error: "Only http(s) URLs can be opened." });
      return;
    }
    if (isSelf(target, req.headers && req.headers.host)) {
      res.status(403).json({ ok: false, error: "MochiBrowser does not open the IDE server itself." });
      return;
    }
    const dir = host.ideRoot + "/.ide";
    try { host.mkdir(dir); } catch { /* exists */ }
    const cfg = dir + "/browser-" + (++seq % 8) + ".curl";
    try {
      host.writeText(cfg, curlConfig(raw, req.query && req.query.lang));
    } catch (err) {
      res.status(500).json({ ok: false, error: "could not write the request: " + String(err && err.message ? err.message : err) });
      return;
    }
    const cmd = (host.isWindows ? "curl.exe" : "curl") + ' -K "' + cfg + '"';
    let out = null;
    try { out = await host.execBounded(cmd, { timeoutMs: 30000, maxBytes: MAX_BYTES }); } catch { out = null; }
    if (!out) out = host.exec(cmd, { mergeStderr: true });
    const result = parseCurlOutput((out && (out.output != null ? out.output : out.stdout)) || "", raw);
    if (result.httpStatus) {
      res.status(result.httpStatus).json({ ok: false, error: result.error });
      return;
    }
    res.json(result);
  });
}
