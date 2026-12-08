import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

const processes = [];
let shuttingDown = false;

function startProcess(label, command, args, extraEnv = {}) {
  const child = spawn(command, args, {
    cwd: rootDir,
    stdio: "inherit",
    shell: process.platform === "win32",
    env: { ...process.env, ...extraEnv }
  });

  child.on("exit", (code) => {
    if (!shuttingDown) {
      console.log(`[${label}] exited with code ${code ?? 0}`);
      shutdown(code ?? 0);
    }
  });

  processes.push(child);
  return child;
}

function shutdown(exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of processes) {
    if (!child.killed) {
      child.kill("SIGTERM");
    }
  }
  setTimeout(() => process.exit(exitCode), 150);
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

console.log("Starting MochiBerry BundleIDE (EVM: ExpressJS + VueJS + MochiBerry)...");
startProcess("express", "node", ["server/index.js"], { PORT: process.env.PORT || "3001" });
startProcess("rspack", process.execPath, [
  path.join(rootDir, "node_modules", "@rspack", "cli", "bin", "rspack.js"),
  "serve",
  "--mode",
  "development"
]);
