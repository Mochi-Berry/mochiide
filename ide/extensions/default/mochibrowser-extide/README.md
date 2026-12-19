# MochiBrowser

Browse the web without leaving MochiBerry BundleIDE. MochiBrowser is a built-in
extension: it ships with the IDE, so installing it downloads nothing.

## Features

- **Full mode (default).** Page scripts run inside a sandboxed frame so interactive controls
  work where the site permits it. The page has no IDE cookies or API access.
- **Reader mode.** The IDE server fetches the page, and the workbench draws a
  cleaned copy natively inside a Shadow DOM. There is no iframe, so sites that send
  `X-Frame-Options` or `frame-ancestors` still open. Scripts, frames, `<object>`, `<base>`,
  refresh meta tags and `on*` handlers are removed.
- **Full mode navigation.** Pages run inside a sandboxed frame
  (`allow-scripts allow-forms allow-popups allow-modals`). Unhandled links and GET forms are caught
  and stay inside MochiBrowser. The page title follows JavaScript title changes, and
  Ctrl/Meta/middle-click or `target="_blank"` links open another MochiBrowser tab.
- **Navigation.** Back, forward, reload, an address bar that also searches, and a button
  that opens the page in the system browser.
- **Search.** A plain word in the address bar searches Bing. If Bing fails, Brave and then
  DuckDuckGo are tried. Result links that go through a tracker (`bing.com/ck/a`,
  `duckduckgo.com/l/`) are unwrapped to the real address.
- **Page styles.** In Reader mode the page's own CSS is kept but scoped to the page, so it
  cannot restyle the IDE. Turn it off for a plain text view.
- **Links.** In Reader mode, links open in the current tab; Ctrl/Meta+click or middle-click
  opens a new MochiBrowser tab. Full mode also honors `target="_blank"`. GET forms preserve
  existing action query parameters and include submitted fields. Reader mode supports GET
  forms only; Full mode submits forms inside its sandbox.
- **Markdown and HTML preview.** `Ctrl+Shift+V` opens a live preview of a Markdown file,
  and `Ctrl+K V` opens it to the side. HTML files get a native preview; the ⚡ button runs
  their scripts in the sandbox. A link in a README opens in MochiBrowser.

## Usage

| Action | How |
| --- | --- |
| Open a URL | Command Palette (`F1`) → **MochiBrowser: Open URL...** |
| Preview Markdown | `Ctrl+Shift+V`, or right-click the file in the Explorer → **Open Preview** |
| Preview Markdown to the side | `Ctrl+K V` |
| Preview HTML | Command Palette → **HTML: Open Preview** |
| Switch mode | The **Reader / Full** switch in the MochiBrowser toolbar |

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `mochibrowser.mode` | `full` | `reader` draws the cleaned page natively; `full` runs the page's scripts in a sandbox. |
| `mochibrowser.pageStyles` | `true` | Keep the page's own CSS in Reader mode. |

## How it works

| File | Runs in | What it does |
| --- | --- | --- |
| `server/fetch.js` | IDE server | `GET /api/browser/fetch?url=...`: downloads the page with `curl` (redirects followed, 25 s and 6 MB limits) and refuses the IDE's own address, so a page cannot call the IDE API through it. |
| `web/core.js` | workbench | The page engine: parses the HTML with `DOMParser`, removes active content, makes every link absolute, draws Reader pages in a Shadow DOM and builds the sandboxed frame for Full mode. The IDE's HTML preview uses it too. |
| `web/BrowserView.js` | workbench | The browser tab: address bar, back / forward / reload, history, Reader / Full switch, page styles, search fallback (Bing, Brave, DuckDuckGo). |

The IDE loads these files from `ide/extensions/default/mochibrowser-extide/`: the server
module at boot (`registerMochiBrowser(app, host)`, which gets the few host helpers it needs
instead of importing the IDE), and the two web modules in the workbench bundle.

## Limits

- Reader mode does not run JavaScript, so interactive buttons and single-page apps may not work. Use Full mode.
- Full mode is isolated from the IDE and the site's cookies; sites that depend on same-origin
  APIs or persistent login state may still be limited.
- Google AI Mode and other signed-in or permission-based features may not work without
  Google's first-party cookies and browser context; use **Open in System Browser** for those.
- Only `http` and `https` addresses can be opened.

## License

MIT. See [LICENSE](LICENSE).
