window.__MBB.define("composables/useMochiEngine", (require, exports) => {
  const { apiClient } = require("services/apiClient");
  const { useMascots } = require("composables/useMascots");
  const { useModals } = require("composables/useModals");
  const { useTerminal } = require("composables/useTerminal");

  const { reactive, ref } = window.Vue;

  const engineStatus = reactive({
    checked: false,
    available: false,
    version: "Checking MochiBerry...",
    binaryPath: "",
    error: ""
  });

  const isRunning = ref(false);
  const lastRunResult = ref(null);

  exports.useMochiEngine = function useMochiEngine() {
    const { react } = useMascots();
    const { openModal } = useModals();
    const { logExecutionResult } = useTerminal();

    function hydrateEngineStatus(status) {
      if (!status) return;
      engineStatus.checked = true;
      engineStatus.available = Boolean(status.available);
      engineStatus.version = status.version || "MochiBerry (mbjs)";
      engineStatus.binaryPath = status.binaryPath || engineStatus.binaryPath;
      engineStatus.error = status.error || "";
    }

    async function refreshEngineStatus() {
      try {
        const status = await apiClient.getEngineStatus();
        hydrateEngineStatus(status);
      } catch (err) {
        engineStatus.checked = true;
        engineStatus.available = false;
        engineStatus.version = "MochiBerry server offline";
        engineStatus.error = err instanceof Error ? err.message : String(err);
      }
    }

    async function runActiveFile({ activeFile, files, setupState, showModal = false }) {
      if (isRunning.value) return;

      const targetFile =
        activeFile && (activeFile.lang === "MBJS" || activeFile.lang === "JS")
          ? activeFile
          : files["main.js"] || activeFile;

      if (!targetFile) return;

      isRunning.value = true;
      react("Running!", `${setupState.execMode}!`);

      try {
        const result = await apiClient.runMochiCode({
          code: targetFile.content,
          mode: setupState.execMode,
          target: setupState.targetOs
        });
        lastRunResult.value = {
          ...result,
          filePath: targetFile.path
        };
        logExecutionResult(lastRunResult.value, window.__MBBIDE_BOOTSTRAP__?.host?.binaryName || "mbjs");
        react(result.ok ? "Yay! Done! ★" : "Check terminal!", `${result.durationMs}ms`);
      } catch (err) {
        lastRunResult.value = {
          ok: false,
          exitCode: -1,
          stdout: "",
          stderr:
            err instanceof Error
              ? `${err.message} (Make sure MochiBerry is running: mbjs -m src/server.js)`
              : String(err),
          durationMs: 0,
          binaryPath: engineStatus.binaryPath,
          mode: setupState.execMode,
          target: setupState.targetOs,
          filePath: targetFile.path
        };
        logExecutionResult(lastRunResult.value, window.__MBBIDE_BOOTSTRAP__?.host?.binaryName || "mbjs");
        react("Server Offline", "Start mbjs");
      } finally {
        isRunning.value = false;
        if (showModal) {
          openModal("runOutput");
        }
      }
    }

    async function runSampleSnippet(setupState) {
      if (isRunning.value) return;
      const sampleCode = [
        'const greeting = "Hello from MochiBerry (mbjs)!";',
        "const fib = (n) => (n < 2 ? n : fib(n - 1) + fib(n - 2));",
        "console.log(greeting);",
        'console.log("Fib(0..10):", Array.from({ length: 11 }, (_, i) => fib(i)).join(", "));',
        'console.log("BigInt 2^64:", (2n ** 64n).toString());'
      ].join("\n");

      isRunning.value = true;
      try {
        const result = await apiClient.runMochiCode({
          code: sampleCode,
          mode: setupState.execMode,
          target: setupState.targetOs
        });
        lastRunResult.value = {
          ...result,
          filePath: "sample://mochiberry-check.js"
        };
        logExecutionResult(lastRunResult.value, "Sample");
        react(result.ok ? "Kawaii! ★" : "Error", `${result.durationMs}ms`);
      } finally {
        isRunning.value = false;
      }
    }

    return {
      engineStatus,
      isRunning,
      lastRunResult,
      hydrateEngineStatus,
      refreshEngineStatus,
      runActiveFile,
      runSampleSnippet
    };
  };
});
