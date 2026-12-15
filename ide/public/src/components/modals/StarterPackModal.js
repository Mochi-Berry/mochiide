window.__MBB.define("components/modals/StarterPackModal", (require, _exports, module) => {
  /*
   * First run, in two windows:
   *
   *   1. Installer — "MochiBerry JS Engine Setup": is the engine installed (else Mochi Setup
   *      installs it) and the display language (Auto / English / Bahasa Indonesia ...).
   *   2. "Get Started with Mochi IDE" — a new window in the style of VS Code's Get Started
   *      walkthrough: the steps on the left (Choose your theme, Light or dark, the engine), the
   *      themes on the right in a 2 x 5 grid: 4 VS Code themes (Dark / Light Modern, Dark / Light
   *      High Contrast, VS Code's own welcome thumbnails) and 6 MochiBerry themes (beige /
   *      non-beige x hard shadow / flat, High Contrast Dark / Light). A click previews the theme.
   *
   * Opened once on a fresh install, and from F1 > "Welcome: Open Starter Pack" / Settings.
   * The windows follow the picked theme: MochiBerry themes get the scrapbook window (olive frame,
   * cream canvas, hard shadow, leaf sprout), VS Code themes the flat linear window.
   * Every text is English in the template and goes through the language packs (lang/*.js), so it
   * switches with the language at once.
   */
  const { computed, defineComponent, ref, watch, onBeforeUnmount } = window.Vue;
  const starter = require("services/starterPack");

  /* "Automatic" on top (both columns), then the 2 x 5 grid, row by row: each row is a dark / light pair */
  const GRID_ORDER = [
    "auto",
    "Default Dark Modern", "Default Light Modern",
    "Default High Contrast", "Default High Contrast Light",
    "mochi.y2k-scrapbook-beige", "mochi.y2k-scrapbook-default",
    "mochi.y2k-scrapbook-beige-flat", "mochi.y2k-scrapbook-flat",
    "mochi.mochiberry-high-contrast-dark", "mochi.mochiberry-high-contrast-light"
  ];

  module.exports = defineComponent({
    name: "StarterPackModal",
    props: {
      open: { type: Boolean, default: false },
      engineStatus: { type: Object, default: () => ({}) },
      currentThemeId: { type: String, default: "" },
      initialPage: { type: String, default: "" }
    },
    emits: ["preview", "finish", "skip", "open-setup", "browse-themes"],
    setup(props, { emit }) {
      const page = ref("install"); // install | start
      const step = ref("theme"); // the open step on the Get Started page: theme | mode | engine
      const selected = ref("");
      const mode = ref("auto");
      const systemDark = ref(starter.systemIsDark());
      let originalId = "";
      let stopWatch = null;

      /* language (window.__MBB_I18N, lang/auto.js) */
      const i18n = window.__MBB_I18N;
      const langPacks = ref(i18n ? i18n.packs() : []);
      const langChoice = ref(i18n ? i18n.getChoice() : "auto");
      function pickLanguage(v) {
        if (!i18n) return;
        i18n.setLanguage(v);
        langChoice.value = i18n.getChoice();
      }

      const themes = GRID_ORDER.map((id) => starter.findStarter(id)).filter(Boolean);
      const picked = computed(() => starter.findStarter(selected.value) || starter.findStarter("mochi.y2k-scrapbook-default"));
      // the window look: Automatic shows the MochiBerry look of the current system appearance
      const shown = computed(() => (picked.value.auto ? starter.findStarter(systemDark.value ? "mochi.mochiberry-high-contrast-dark" : starter.AUTO_LIGHT) : picked.value));
      const family = computed(() => shown.value.family);
      const tone = computed(() => (shown.value.dark ? "dark" : "light"));
      const frame = computed(() => shown.value.frame);
      // Automatic = Auto mode with these two themes; any other card = Manual mode with that theme
      const autoLight = computed(() => starter.themeRef(starter.AUTO_LIGHT));
      const autoDark = computed(() => starter.themeRef(starter.AUTO_DARK));
      let lastManual = "";
      const engineReady = computed(() => Boolean(props.engineStatus && props.engineStatus.available));
      const engineChecked = computed(() => Boolean(props.engineStatus && props.engineStatus.checked));
      const stepsDone = computed(() => [Boolean(selected.value), Boolean(selected.value), engineReady.value].filter(Boolean).length);

      watch(() => props.open, (open) => {
        if (open) {
          originalId = props.currentThemeId;
          page.value = props.initialPage === "start" ? "start" : "install";
          step.value = "theme";
          if (starter.isDone() && starter.getMode() === "auto") selected.value = starter.AUTO_ID;
          else selected.value = starter.findStarter(props.currentThemeId) ? props.currentThemeId : "";
          mode.value = selected.value === starter.AUTO_ID ? "auto" : "manual";
          lastManual = selected.value && selected.value !== starter.AUTO_ID ? selected.value : "";
          systemDark.value = starter.systemIsDark();
          langPacks.value = i18n ? i18n.packs() : [];
          langChoice.value = i18n ? i18n.getChoice() : "auto";
          if (!stopWatch) stopWatch = starter.onSystemChange((d) => { systemDark.value = d; });
        } else if (stopWatch) { stopWatch(); stopWatch = null; }
      }, { immediate: true });
      onBeforeUnmount(() => { if (stopWatch) stopWatch(); });

      function autoNowId() { return systemDark.value ? starter.AUTO_DARK : starter.AUTO_LIGHT; }
      function pick(t) {
        selected.value = t.id;
        mode.value = t.auto ? "auto" : "manual";
        if (!t.auto) lastManual = t.id;
        emit("preview", t.auto ? autoNowId() : t.id);
      }
      function pickMode(m) {
        if (m === "auto") pick(starter.AUTO_STARTER);
        else pick(starter.findStarter(lastManual) || starter.findStarter("Default Dark Modern"));
      }
      // the Automatic preview follows the system while the window is open
      watch(systemDark, () => { if (props.open && mode.value === "auto") emit("preview", autoNowId()); });
      function finish() {
        const auto = mode.value === "auto";
        emit("finish", {
          mode: mode.value,
          themeId: auto ? autoNowId() : picked.value.id,
          light: auto ? starter.AUTO_LIGHT : "",
          dark: auto ? starter.AUTO_DARK : ""
        });
      }
      function skip() { emit("skip", { originalId }); }

      return {
        page, step, selected, mode, systemDark, themes, picked, family, tone, frame, autoLight, autoDark, pickMode,
        engineReady, engineChecked, stepsDone, langPacks, langChoice, pickLanguage, pick, finish, skip, emit
      };
    },
    template: `
      <div v-if="open" class="sp-overlay keep-bg-image" :class="['sp-' + family, 'sp-tone-' + tone, 'sp-frame-' + frame, 'sp-page-' + page]" role="dialog" aria-modal="true" :aria-label="page === 'install' ? 'MochiBerry JS Engine Setup' : 'Get Started with Mochi IDE'">
        <div class="sp-wrap" :key="page">
          <svg class="sp-sprout" viewBox="0 0 140 66" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
            <path class="sp-leaf" d="M66 56 C44 54, 14 48, 12 28 C10 11, 28 3, 44 10 C55 15, 63 26, 66 36"/>
            <path class="sp-leaf" d="M66 56 C89 54, 124 46, 127 24 C129 6, 110 -1, 91 7 C79 12, 71 24, 66 36"/>
            <path class="sp-vein" d="M65 51 C57 36, 42 27, 25 23"/>
            <path class="sp-vein" d="M66 51 C76 35, 92 25, 112 20"/>
          </svg>
          <div class="sp-window">

            <!-- ============ window 1: installer ============ -->
            <div v-if="page === 'install'" class="sp-body sp-install">
              <header class="sp-head">
                <div class="sp-title">MochiBerry JS Engine Setup</div>
                <div class="sp-sub">Mochi IDE runs your code with the MochiBerry JS Engine. Check it, pick your language, then continue.</div>
              </header>

              <section class="sp-card">
                <div class="sp-card-title">Engine</div>
                <div class="sp-engine" :class="{ ok: engineReady }">
                  <span class="sp-engine-mark" aria-hidden="true">{{ engineReady ? '✓' : (engineChecked ? '!' : '…') }}</span>
                  <span class="sp-engine-text" v-if="engineReady"><span>Installed</span> <b data-i18n-skip>{{ engineStatus.version || 'MochiBerry (mbjs)' }}</b></span>
                  <span class="sp-engine-text" v-else-if="engineChecked"><span>The engine is not installed yet.</span></span>
                  <span class="sp-engine-text" v-else><span>Checking the engine…</span></span>
                  <button v-if="engineChecked && !engineReady" type="button" class="sp-btn" @click="emit('open-setup')">Install with Mochi Setup</button>
                </div>
                <div v-if="engineReady && engineStatus.binaryPath" class="sp-path" data-i18n-skip>{{ engineStatus.binaryPath }}</div>
              </section>

              <section class="sp-card">
                <div class="sp-card-title">Language</div>
                <div class="sp-chips">
                  <button type="button" class="sp-chip" :class="{ on: langChoice === 'auto' }" @click="pickLanguage('auto')">Auto (system language)</button>
                  <button v-for="p in langPacks" :key="p.id" type="button" class="sp-chip" :class="{ on: langChoice === p.id }" data-i18n-skip @click="pickLanguage(p.id)">{{ p.nativeName }}</button>
                </div>
              </section>

              <footer class="sp-foot">
                <button type="button" class="sp-btn sp-btn-ghost" @click="skip">Skip</button>
                <button v-if="engineReady" type="button" class="sp-btn sp-btn-main" @click="page = 'start'">Next</button>
                <button v-else type="button" class="sp-btn sp-btn-main" @click="page = 'start'">Continue without the engine</button>
              </footer>
            </div>

            <!-- ============ window 2: Get Started with Mochi IDE ============ -->
            <div v-else class="sp-body sp-start">
              <div class="sp-start-steps">
                <button type="button" class="sp-back" @click="page = 'install'"><span aria-hidden="true">‹</span> <span>Setup</span></button>
                <div class="sp-title sp-title-left">Get Started with Mochi IDE</div>
                <div class="sp-sub sp-sub-left">Customize your editor, check the engine, and start coding.</div>
                <div class="sp-progress" role="progressbar" :aria-valuenow="stepsDone" aria-valuemin="0" aria-valuemax="3"><span :style="{ width: (stepsDone / 3 * 100) + '%' }"></span></div>

                <div class="sp-walk" :class="{ open: step === 'theme' }">
                  <button type="button" class="sp-walk-head" @click="step = 'theme'">
                    <span class="sp-walk-mark" :class="{ done: !!selected }" aria-hidden="true">{{ selected ? '✓' : '' }}</span>
                    <span class="sp-walk-title">Choose your theme</span>
                  </button>
                  <div v-if="step === 'theme'" class="sp-walk-body">
                    <p>The right theme helps you focus on your code, is easy on your eyes, and is simply more fun to use.</p>
                    <p class="sp-walk-picked" v-if="selected"><span>Picked</span> <b :data-i18n-skip="picked.auto ? null : ''">{{ picked.label }}</b></p>
                    <button type="button" class="sp-btn" @click="emit('browse-themes')">Browse Color Themes</button>
                  </div>
                </div>

                <div class="sp-walk" :class="{ open: step === 'mode' }">
                  <button type="button" class="sp-walk-head" @click="step = 'mode'">
                    <span class="sp-walk-mark" :class="{ done: !!selected }" aria-hidden="true">{{ selected ? '✓' : '' }}</span>
                    <span class="sp-walk-title">Light or dark</span>
                  </button>
                  <div v-if="step === 'mode'" class="sp-walk-body">
                    <div class="sp-seg" role="radiogroup" aria-label="Color theme mode">
                      <button type="button" class="sp-seg-btn" :class="{ on: mode === 'auto' }" role="radio" :aria-checked="mode === 'auto'" @click="pickMode('auto')">Auto (follow system)</button>
                      <button type="button" class="sp-seg-btn" :class="{ on: mode === 'manual' }" role="radio" :aria-checked="mode === 'manual'" @click="pickMode('manual')">Manual</button>
                    </div>
                    <p class="sp-mode-note" v-if="mode === 'auto'">
                      <span>Light theme</span> <b data-i18n-skip>{{ autoLight ? autoLight.label : '-' }}</b> ·
                      <span>Dark theme</span> <b data-i18n-skip>{{ autoDark ? autoDark.label : '-' }}</b> ·
                      <span>System</span> <b v-if="systemDark">Dark</b><b v-else>Light</b>
                    </p>
                    <p class="sp-mode-note" v-else><span>The picked theme stays, whatever the system setting is.</span></p>
                  </div>
                </div>

                <div class="sp-walk" :class="{ open: step === 'engine' }">
                  <button type="button" class="sp-walk-head" @click="step = 'engine'">
                    <span class="sp-walk-mark" :class="{ done: engineReady }" aria-hidden="true">{{ engineReady ? '✓' : '' }}</span>
                    <span class="sp-walk-title">MochiBerry JS Engine</span>
                  </button>
                  <div v-if="step === 'engine'" class="sp-walk-body">
                    <p v-if="engineReady"><span>Installed</span> <b data-i18n-skip>{{ engineStatus.version || 'MochiBerry (mbjs)' }}</b></p>
                    <p v-else><span>The engine is not installed yet.</span></p>
                    <button v-if="!engineReady" type="button" class="sp-btn" @click="emit('open-setup')">Install with Mochi Setup</button>
                  </div>
                </div>

                <div class="sp-foot sp-foot-left">
                  <button type="button" class="sp-btn sp-btn-ghost" @click="skip">Skip</button>
                  <button type="button" class="sp-btn sp-btn-main" :disabled="!selected" @click="finish">Start coding</button>
                </div>
              </div>

              <div class="sp-start-media" role="radiogroup" aria-label="Choose your theme">
                <div class="sp-grid2">
                  <button v-for="t in themes" :key="t.id" type="button" class="sp-theme" :class="{ on: selected === t.id, 'sp-theme-auto': t.auto }" role="radio" :aria-checked="selected === t.id" @click="pick(t)">
                    <span class="sp-thumb" :class="t.family === 'vscode' ? 'sp-thumb-vs' : ('sp-thumb-mochi sp-thumb-' + t.frame)" v-html="t.thumb"></span>
                    <span class="sp-theme-label"><span class="sp-check" aria-hidden="true">{{ selected === t.id ? '✓' : '' }}</span><span class="sp-theme-name"><span :data-i18n-skip="t.auto ? null : ''">{{ t.label }}</span><small v-if="t.sub">{{ t.sub }}</small></span></span>
                  </button>
                </div>
              </div>
            </div>

          </div>
        </div>
      </div>
    `
  });
});
