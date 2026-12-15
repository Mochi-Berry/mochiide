# Changelog

## 0.1.0

- First release as a built-in extension of MochiBerry BundleIDE.
- Native Reader mode without an iframe, and a sandboxed Full mode.
- Back, forward and reload, an address bar that searches (Bing, then Brave, then DuckDuckGo),
  and unwrapping of tracker links in search results.
- Markdown preview (`Ctrl+Shift+V`, `Ctrl+K V`) and a native HTML preview.
- Settings `mochibrowser.mode` and `mochibrowser.pageStyles`.
- The source lives in this repository: `server/fetch.js` (page fetch route), `web/core.js`
  (page engine) and `web/BrowserView.js` (browser tab).
