window.__MBB.define("components/workbench/MediaViewer", (_require, _exports, module) => {
  const { computed, defineComponent, onBeforeUnmount, onMounted, ref, watch } = window.Vue;

  function formatBytes(bytes) {
    const n = Number(bytes || 0);
    if (!Number.isFinite(n) || n <= 0) return "";
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  }

  function formatTime(sec) {
    const s = Number(sec);
    if (!Number.isFinite(s) || s < 0) return "0:00";
    const mins = Math.floor(s / 60);
    const rem = Math.floor(s % 60);
    return `${mins}:${String(rem).padStart(2, "0")}`;
  }

  const SPEED_STEPS = [1, 1.25, 1.5, 2, 0.5, 0.75];

  module.exports = defineComponent({
    name: "MediaViewer",
    props: {
      file: { type: Object, required: true },
      zoomPct: { type: Number, default: 100 },
      fitMode: { type: Boolean, default: true }
    },
    emits: ["zoom-in", "zoom-out", "zoom-fit", "media-meta"],
    setup(props, { emit }) {
      const stageRef = ref(null);
      const videoBoxRef = ref(null);
      const videoRef = ref(null);
      const audioRef = ref(null);

      const naturalWidth = ref(0);
      const naturalHeight = ref(0);
      const durationSec = ref(0);
      const currentTimeSec = ref(0);
      const isPlaying = ref(false);
      const isMuted = ref(false);
      const volume = ref(0.85);
      const playbackRate = ref(1);
      const isLoop = ref(false);
      const loadFailed = ref(false);
      const isFullscreen = ref(false);
      const controlsHidden = ref(false);
      const isSeeking = ref(false);
      const dockCollapsed = ref(false);
      let idleTimer = null;

      const fileName = computed(() =>
        String(props.file?.path || "media").split("/").pop()
      );

      const mediaKind = computed(() => {
        if (props.file?.mediaKind) return props.file.mediaKind;
        const ext = String(props.file?.path || "").split(".").pop().toLowerCase();
        if (["mp3", "wav", "ogg", "flac", "aac", "m4a", "opus", "weba"].includes(ext)) return "audio";
        if (["mp4", "webm", "mov", "mkv", "ogv", "m4v", "avi"].includes(ext)) return "video";
        if (["svg", "svgz"].includes(ext)) return "vector";
        return "image";
      });

      const resolvedSrc = computed(() => {
        if (props.file?.mediaUrl) return props.file.mediaUrl;
        if (mediaKind.value === "vector" && typeof props.file?.content === "string") {
          return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(props.file.content)}`;
        }
        return "";
      });

      const sizeLabel = computed(() => formatBytes(props.file?.sizeBytes));
      const durationLabel = computed(() => formatTime(durationSec.value));
      const currentTimeLabel = computed(() => formatTime(currentTimeSec.value));
      const seekPercent = computed(() => {
        if (!durationSec.value || durationSec.value <= 0) return 0;
        return Math.min(100, Math.max(0, (currentTimeSec.value / durationSec.value) * 100));
      });
      const volumePercent = computed(() => (isMuted.value ? 0 : Math.round(volume.value * 100)));

      const imageStyle = computed(() => {
        if (props.fitMode) {
          return {
            maxWidth: "100%",
            maxHeight: "100%",
            width: "auto",
            height: "auto"
          };
        }
        if (naturalWidth.value > 0) {
          return {
            width: `${Math.round((naturalWidth.value * props.zoomPct) / 100)}px`,
            height: `${Math.round((naturalHeight.value * props.zoomPct) / 100)}px`,
            maxWidth: "none",
            maxHeight: "none"
          };
        }
        return {
          transform: `scale(${props.zoomPct / 100})`,
          transformOrigin: "center center"
        };
      });

      watch(
        () => props.file?.path,
        () => {
          naturalWidth.value = 0;
          naturalHeight.value = 0;
          durationSec.value = 0;
          currentTimeSec.value = 0;
          isPlaying.value = false;
          loadFailed.value = false;
          dockCollapsed.value = false;
        }
      );

      function activeMediaEl() {
        return mediaKind.value === "video" ? videoRef.value : audioRef.value;
      }

      function onImageLoad(event) {
        const img = event.target;
        loadFailed.value = false;
        naturalWidth.value = img.naturalWidth || 0;
        naturalHeight.value = img.naturalHeight || 0;
        emit("media-meta", {
          width: naturalWidth.value,
          height: naturalHeight.value,
          sizeLabel: sizeLabel.value
        });
      }

      function onImageError() {
        loadFailed.value = true;
      }

      function onWheelStage(event) {
        if (mediaKind.value !== "image" && mediaKind.value !== "vector") return;
        if (!event.ctrlKey && !event.altKey) return;
        event.preventDefault();
        if (event.deltaY < 0) emit("zoom-in");
        else emit("zoom-out");
      }

      function onMediaMetadata(event) {
        const el = event.target;
        durationSec.value = Number(el.duration || 0);
        currentTimeSec.value = Number(el.currentTime || 0);
        el.volume = volume.value;
        el.muted = isMuted.value;
        el.playbackRate = playbackRate.value;

        if (el.videoWidth && el.videoHeight) {
          naturalWidth.value = el.videoWidth;
          naturalHeight.value = el.videoHeight;
        }
        emit("media-meta", {
          width: naturalWidth.value,
          height: naturalHeight.value,
          durationLabel: durationSec.value > 0 ? formatTime(durationSec.value) : "",
          sizeLabel: sizeLabel.value
        });
      }

      function onTimeUpdate(event) {
        currentTimeSec.value = Number(event.target?.currentTime || 0);
      }

      function onMediaEnded() {
        isPlaying.value = false;
      }

      async function togglePlayPause() {
        const el = activeMediaEl();
        if (!el) return;
        if (el.paused) {
          try {
            await el.play();
            isPlaying.value = true;
          } catch {
            isPlaying.value = false;
          }
        } else {
          el.pause();
          isPlaying.value = false;
        }
      }

      function seekTo(event) {
        const el = activeMediaEl();
        if (!el || !durationSec.value) return;
        const pct = Number(event.target.value || 0);
        const nextTime = (pct / 100) * durationSec.value;
        el.currentTime = nextTime;
        currentTimeSec.value = nextTime;
      }

      function skipSeconds(delta) {
        const el = activeMediaEl();
        if (!el) return;
        const maxT = durationSec.value || el.duration || 0;
        const nextT = Math.max(0, Math.min(maxT, Number(el.currentTime || 0) + delta));
        el.currentTime = nextT;
        currentTimeSec.value = nextT;
      }

      function toggleMute() {
        const el = activeMediaEl();
        isMuted.value = !isMuted.value;
        if (el) el.muted = isMuted.value;
      }

      function onVolumeChange(event) {
        const nextVol = Math.max(0, Math.min(1, Number(event.target.value || 0)));
        volume.value = nextVol;
        isMuted.value = nextVol === 0;
        const el = activeMediaEl();
        if (el) {
          el.volume = nextVol;
          el.muted = isMuted.value;
        }
      }

      function cycleSpeed() {
        const idx = SPEED_STEPS.indexOf(playbackRate.value);
        const next = SPEED_STEPS[(idx + 1) % SPEED_STEPS.length];
        playbackRate.value = next;
        const el = activeMediaEl();
        if (el) el.playbackRate = next;
      }

      function toggleLoop() {
        isLoop.value = !isLoop.value;
        const el = activeMediaEl();
        if (el) el.loop = isLoop.value;
      }

      async function togglePictureInPicture() {
        const el = videoRef.value;
        if (!el || typeof document.exitPictureInPicture !== "function") return;
        try {
          if (document.pictureInPictureElement) {
            await document.exitPictureInPicture();
          } else if (typeof el.requestPictureInPicture === "function") {
            await el.requestPictureInPicture();
          }
        } catch {
          /* ignore unsupported PiP */
        }
      }

      function clearIdleTimer() {
        if (idleTimer) {
          clearTimeout(idleTimer);
          idleTimer = null;
        }
      }

      function scheduleAutoHide() {
        clearIdleTimer();
        if (isFullscreen.value && !isSeeking.value) {
          idleTimer = setTimeout(() => {
            controlsHidden.value = true;
          }, 3000);
        } else {
          controlsHidden.value = false;
        }
      }

      function onVideoStageActivity() {
        controlsHidden.value = false;
        scheduleAutoHide();
      }

      function onFullscreenChange() {
        const activeEl = document.fullscreenElement || document.webkitFullscreenElement;
        isFullscreen.value = Boolean(
          activeEl && (activeEl === videoBoxRef.value || activeEl === videoRef.value)
        );
        controlsHidden.value = false;
        isSeeking.value = false;
        scheduleAutoHide();
      }

      watch([isFullscreen, isPlaying], () => {
        controlsHidden.value = false;
        scheduleAutoHide();
      });

      function onGlobalPointerUp() {
        if (isSeeking.value) {
          isSeeking.value = false;
          scheduleAutoHide();
        }
      }

      onMounted(() => {
        document.addEventListener("fullscreenchange", onFullscreenChange);
        document.addEventListener("webkitfullscreenchange", onFullscreenChange);
        window.addEventListener("pointerup", onGlobalPointerUp);
      });

      onBeforeUnmount(() => {
        clearIdleTimer();
        document.removeEventListener("fullscreenchange", onFullscreenChange);
        document.removeEventListener("webkitfullscreenchange", onFullscreenChange);
        window.removeEventListener("pointerup", onGlobalPointerUp);
      });

      function toggleFullscreen() {
        const box = videoBoxRef.value || videoRef.value;
        if (!box) return;
        try {
          if (document.fullscreenElement) {
            document.exitFullscreen?.();
          } else {
            box.requestFullscreen?.();
          }
        } catch {
          /* ignore fullscreen errors */
        }
      }

      return {
        stageRef,
        videoBoxRef,
        videoRef,
        audioRef,
        naturalWidth,
        naturalHeight,
        durationSec,
        isPlaying,
        isMuted,
        volume,
        playbackRate,
        isLoop,
        loadFailed,
        isFullscreen,
        controlsHidden,
        isSeeking,
        dockCollapsed,
        fileName,
        mediaKind,
        resolvedSrc,
        sizeLabel,
        durationLabel,
        currentTimeLabel,
        seekPercent,
        volumePercent,
        imageStyle,
        onImageLoad,
        onImageError,
        onWheelStage,
        onMediaMetadata,
        onTimeUpdate,
        onMediaEnded,
        togglePlayPause,
        seekTo,
        skipSeconds,
        toggleMute,
        onVolumeChange,
        cycleSpeed,
        toggleLoop,
        togglePictureInPicture,
        toggleFullscreen,
        onVideoStageActivity,
        scheduleAutoHide
      };
    },
    template: `
      <div class="media-viewer-root">
        <div v-if="file.loadingMedia" class="media-state-box">
          ⏳ Loading {{ fileName }}...
        </div>

        <div v-else-if="file.mediaError || loadFailed" class="media-state-box error">
          <div>⚠️ Unable to render media preview for {{ fileName }}</div>
          <small>{{ file.mediaError || 'Unsupported codec or unreadable binary data.' }}</small>
        </div>

        <template v-else-if="mediaKind === 'image' || mediaKind === 'vector'">
          <div
            ref="stageRef"
            class="media-canvas-stage checkerboard"
            @wheel="onWheelStage"
          >
            <img
              v-if="resolvedSrc"
              :src="resolvedSrc"
              :alt="fileName"
              class="media-preview-img"
              :style="imageStyle"
              @load="onImageLoad"
              @error="onImageError"
            />
            <div v-else class="media-state-box">No image source loaded.</div>
          </div>

          <div class="media-footer-strip">
            <span v-if="naturalWidth && naturalHeight">{{ naturalWidth }}&times;{{ naturalHeight }}</span>
            <span>{{ file.badge || 'IMG' }}</span>
            <span v-if="sizeLabel">{{ sizeLabel }}</span>
            <span>{{ fitMode ? 'Fit' : zoomPct + '%' }}</span>
          </div>
        </template>

        <template v-else-if="mediaKind === 'video'">
          <div
            ref="videoBoxRef"
            class="berry-video-stage"
            :class="{ fullscreen: isFullscreen, 'controls-hidden': isFullscreen && controlsHidden }"
            @mousemove="onVideoStageActivity"
            @mousedown="onVideoStageActivity"
            @touchstart="onVideoStageActivity"
          >
            <div
              class="berry-video-viewport"
              @click="togglePlayPause"
              @dblclick="toggleFullscreen"
            >
              <video
                ref="videoRef"
                class="berry-video-el"
                :src="resolvedSrc"
                :loop="isLoop"
                playsinline
                preload="metadata"
                @loadedmetadata="onMediaMetadata"
                @timeupdate="onTimeUpdate"
                @play="isPlaying = true"
                @pause="isPlaying = false"
                @ended="onMediaEnded"
              ></video>

              <button
                v-if="!isPlaying"
                type="button"
                class="berry-big-play-btn"
                title="Play Video"
                @click.stop="togglePlayPause"
              >▶</button>
            </div>

            <div
              v-show="!dockCollapsed || isFullscreen"
              class="berry-player-dock"
              @pointerdown="isSeeking = true; scheduleAutoHide()"
              @pointerup="isSeeking = false; scheduleAutoHide()"
              @pointercancel="isSeeking = false; scheduleAutoHide()"
            >
              <div class="berry-seek-row">
                <input
                  type="range"
                  class="berry-seek-slider"
                  min="0"
                  max="100"
                  step="0.2"
                  :value="seekPercent"
                  :style="{ '--seek-pct': seekPercent + '%' }"
                  aria-label="Seek video timeline"
                  @input="seekTo"
                />
              </div>

              <div class="berry-controls-row">
                <div class="berry-ctrl-group">
                  <button
                    type="button"
                    class="berry-ctrl-btn primary"
                    :title="isPlaying ? 'Pause' : 'Play'"
                    @click="togglePlayPause"
                  >{{ isPlaying ? '⏸' : '▶' }}</button>
                  <button
                    type="button"
                    class="berry-ctrl-btn"
                    title="Rewind 10s"
                    @click="skipSeconds(-10)"
                  >↺10</button>
                  <button
                    type="button"
                    class="berry-ctrl-btn"
                    title="Forward 10s"
                    @click="skipSeconds(10)"
                  >10↻</button>
                  <span class="berry-time-readout">{{ currentTimeLabel }} / {{ durationLabel }}</span>
                </div>

                <div class="berry-ctrl-group">
                  <button
                    type="button"
                    class="berry-ctrl-btn"
                    :title="isMuted ? 'Unmute' : 'Mute'"
                    @click="toggleMute"
                  >{{ isMuted || volume === 0 ? '🔇' : '🔊' }}</button>
                  <input
                    type="range"
                    class="berry-vol-slider"
                    min="0"
                    max="1"
                    step="0.05"
                    :value="isMuted ? 0 : volume"
                    :style="{ '--vol-pct': volumePercent + '%' }"
                    aria-label="Volume"
                    @input="onVolumeChange"
                  />
                  <button
                    type="button"
                    class="berry-ctrl-pill"
                    title="Cycle Playback Speed"
                    @click="cycleSpeed"
                  >{{ playbackRate }}x</button>
                  <button
                    type="button"
                    class="berry-ctrl-pill"
                    :class="{ active: isLoop }"
                    title="Toggle Loop"
                    @click="toggleLoop"
                  >🔁</button>
                  <button
                    type="button"
                    class="berry-ctrl-btn"
                    title="Picture-in-Picture"
                    @click="togglePictureInPicture"
                  >🗗</button>
                  <button
                    type="button"
                    class="berry-ctrl-btn"
                    title="Fullscreen"
                    @click="toggleFullscreen"
                  >⛶</button>
                  <button
                    v-if="!isFullscreen"
                    type="button"
                    class="berry-ctrl-btn berry-chevron-btn"
                    title="Hide Player Controls"
                    @click="dockCollapsed = true"
                  >
                    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <polyline points="3 6 8 11 13 6" />
                    </svg>
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div class="media-footer-strip">
            <span>🎬 {{ fileName }}</span>
            <span v-if="naturalWidth && naturalHeight">{{ naturalWidth }}&times;{{ naturalHeight }}</span>
            <span class="media-footer-right">
              <button
                v-if="dockCollapsed && !isFullscreen"
                type="button"
                class="mini-icon-btn berry-chevron-btn"
                title="Show Player Controls"
                @click="dockCollapsed = false"
              >
                <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <polyline points="3 10 8 5 13 10" />
                </svg>
              </button>
              <span v-if="sizeLabel">{{ sizeLabel }}</span>
            </span>
          </div>
        </template>

        <template v-else-if="mediaKind === 'audio'">
          <div class="media-canvas-stage media-audio-stage">
            <audio
              ref="audioRef"
              :src="resolvedSrc"
              :loop="isLoop"
              preload="metadata"
              style="display:none"
              @loadedmetadata="onMediaMetadata"
              @timeupdate="onTimeUpdate"
              @play="isPlaying = true"
              @pause="isPlaying = false"
              @ended="onMediaEnded"
            ></audio>

            <div class="berry-audio-card">
              <div class="berry-audio-top">
                <div class="berry-vinyl-disc" :class="{ spinning: isPlaying }">
                  <div class="berry-vinyl-core">
                    <span class="ico-emoji" aria-hidden="true">🍓</span>
                    <i class="ico-code codicon codicon-music" aria-hidden="true"></i>
                  </div>
                </div>

                <div class="berry-audio-info">
                  <div class="berry-audio-badges">
                    <span class="berry-format-pill">{{ file.badge || 'AUDIO' }}</span>
                    <span v-if="sizeLabel" class="berry-size-pill">{{ sizeLabel }}</span>
                  </div>
                  <div class="audio-track-title">{{ fileName }}</div>
                  <div class="berry-eq-bars" :class="{ playing: isPlaying }" aria-hidden="true">
                    <span></span><span></span><span></span><span></span><span></span><span></span><span></span>
                  </div>
                </div>
              </div>

              <div class="berry-audio-timeline">
                <span class="berry-time-readout">{{ currentTimeLabel }}</span>
                <input
                  type="range"
                  class="berry-seek-slider"
                  min="0"
                  max="100"
                  step="0.2"
                  :value="seekPercent"
                  :style="{ '--seek-pct': seekPercent + '%' }"
                  aria-label="Seek audio timeline"
                  @input="seekTo"
                />
                <span class="berry-time-readout">{{ durationLabel }}</span>
              </div>

              <div class="berry-audio-transport">
                <button
                  type="button"
                  class="berry-ctrl-btn"
                  title="Rewind 10s"
                  @click="skipSeconds(-10)"
                >↺ 10s</button>
                <button
                  type="button"
                  class="berry-audio-play-main"
                  :class="{ playing: isPlaying }"
                  :title="isPlaying ? 'Pause' : 'Play'"
                  @click="togglePlayPause"
                >{{ isPlaying ? '⏸ Pause' : '▶ Play' }}</button>
                <button
                  type="button"
                  class="berry-ctrl-btn"
                  title="Forward 10s"
                  @click="skipSeconds(10)"
                >10s ↻</button>
              </div>

              <div class="berry-audio-bottom">
                <div class="berry-ctrl-group">
                  <button
                    type="button"
                    class="berry-ctrl-btn"
                    :title="isMuted ? 'Unmute' : 'Mute'"
                    @click="toggleMute"
                  >{{ isMuted || volume === 0 ? '🔇' : '🔊' }}</button>
                  <input
                    type="range"
                    class="berry-vol-slider"
                    min="0"
                    max="1"
                    step="0.05"
                    :value="isMuted ? 0 : volume"
                    :style="{ '--vol-pct': volumePercent + '%' }"
                    aria-label="Volume"
                    @input="onVolumeChange"
                  />
                </div>

                <div class="berry-ctrl-group">
                  <button
                    type="button"
                    class="berry-ctrl-pill"
                    title="Cycle Playback Speed"
                    @click="cycleSpeed"
                  >{{ playbackRate }}x</button>
                  <button
                    type="button"
                    class="berry-ctrl-pill"
                    :class="{ active: isLoop }"
                    title="Toggle Loop"
                    @click="toggleLoop"
                  >{{ isLoop ? '🔁 Loop On' : '🔁 Loop' }}</button>
                </div>
              </div>
            </div>
          </div>
        </template>
      </div>
    `
  });
});
