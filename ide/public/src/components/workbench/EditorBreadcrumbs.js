window.__MBB.define("components/workbench/EditorBreadcrumbs", (_require, _exports, module) => {
  const { defineComponent } = window.Vue;

  module.exports = defineComponent({
    name: "EditorBreadcrumbs",
    props: {
      segments: { type: Array, required: true },
      execMode: { type: String, required: true },
      targetOs: { type: String, required: true },
      fileIcon: { type: String, default: "📄" },
      isMediaImage: { type: Boolean, default: false },
      isVectorSvg: { type: Boolean, default: false },
      svgViewMode: { type: String, default: "preview" },
      mediaZoomPct: { type: Number, default: 100 },
      mediaFitMode: { type: Boolean, default: true },
      mediaResolution: { type: String, default: "" }
    },
    emits: [
      "open-setup",
      "media-zoom-out",
      "media-zoom-in",
      "media-zoom-reset",
      "media-zoom-fit",
      "toggle-svg-mode"
    ],
    template: `
      <div class="vscode-breadcrumbs">
        <span class="breadcrumb-trail">
          <span v-if="isMediaImage" class="bc-file-icon">{{ fileIcon }}</span>
          <template v-for="(segment, idx) in segments" :key="idx">
            <span v-if="idx > 0"> &rsaquo; </span>
            <span>{{ segment }}</span>
          </template>
        </span>

        <div class="breadcrumb-right-actions">
          <template v-if="isMediaImage">
            <div class="media-zoom-toolbar">
              <button
                v-if="isVectorSvg"
                type="button"
                class="mini-icon-btn"
                :title="svgViewMode === 'preview' ? 'Edit SVG Source Code' : 'Preview SVG Vector'"
                @click="$emit('toggle-svg-mode')"
              >{{ svgViewMode === 'preview' ? '</> Code' : '🖼️ Preview' }}</button>
              <button
                type="button"
                class="mini-icon-btn"
                title="Zoom Out Media"
                @click="$emit('media-zoom-out')"
              >&minus;</button>
              <button
                type="button"
                class="mini-icon-btn media-zoom-label"
                title="Reset Media Zoom to 100%"
                @click="$emit('media-zoom-reset')"
              >{{ mediaFitMode ? 'Fit' : mediaZoomPct + '%' }}</button>
              <button
                type="button"
                class="mini-icon-btn"
                title="Zoom In Media"
                @click="$emit('media-zoom-in')"
              >+</button>
              <button
                type="button"
                class="mini-icon-btn"
                :class="{ active: mediaFitMode }"
                title="Fit to Window"
                @click="$emit('media-zoom-fit')"
              >⤢</button>
              <span v-if="mediaResolution" class="media-res-chip">{{ mediaResolution }}</span>
            </div>
          </template>

          <button
            v-else
            type="button"
            class="setup-chip-inline"
            @click="$emit('open-setup')"
          >
            🎀 Mode: {{ execMode }} · Target: {{ targetOs }}
          </button>
        </div>
      </div>
    `
  });
});
