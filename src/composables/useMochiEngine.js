import { reactive, ref } from "vue";
import { apiClient } from "@/services/apiClient";
import { useMascots } from "./useMascots.js";
import { useModals } from "./useModals.js";

const engineStatus = reactive({
  checked: false,
  available: false,
  version: "Checking MochiBerry...",
  binaryPath: "E:/bcf/mochiberry/build_manual/mbjs.exe",
  error: ""
});

const isRunning = ref(false);
const lastRunResult = ref(null);

export function useMochiEngine() {
  const { react } = useMascots();
  const { openModal } = useModals();

  async function refreshEngineStatus() {
    try {
      const status = await apiClient.getEngineStatus();
      engineStatus.checked = true;
      engineStatus.available = Boolean(status.available);
      engineStatus.version = status.version || "MochiBerry (mbjs)";
      engineStatus.binaryPath = status.binaryPath || engineStatus.binaryPath;
      engineStatus.error = status.error || "";
    } catch (err) {
      engineStatus.checked = true;
      engineStatus.available = false;
      engineStatus.version = "Express API offline";
      engineStatus.error = err instanceof Error ? err.message : String(err);
    }
  }

  async function runActiveFile({ activeFile, files, setupState }) {
    if (isRunning.value) return;

    // Prefer the active JS file, otherwise fall back to src/main.js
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
      react(result.ok ? "Yay! Done! ★" : "Oops! Check log", `${result.durationMs}ms`);
    } catch (err) {
      lastRunResult.value = {
        ok: false,
        exitCode: -1,
        stdout: "",
        stderr:
          err instanceof Error
            ? `${err.message} (Make sure the ExpressJS server is running on port 3001.)`
            : String(err),
        durationMs: 0,
        binaryPath: engineStatus.binaryPath,
        mode: setupState.execMode,
        target: setupState.targetOs,
        filePath: targetFile.path
      };
      react("API Offline", "Start server");
    } finally {
      isRunning.value = false;
      openModal("runOutput");
    }
  }

  async function runSampleSnippet(setupState) {
    if (isRunning.value) return;
    const sampleCode = [
      'const greeting = "Hello from MochiBerry (mbjs.exe)!";',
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
      react(result.ok ? "Kawaii! ★" : "Error", `${result.durationMs}ms`);
    } finally {
      isRunning.value = false;
    }
  }

  return {
    engineStatus,
    isRunning,
    lastRunResult,
    refreshEngineStatus,
    runActiveFile,
    runSampleSnippet
  };
}
