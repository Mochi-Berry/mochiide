/*
 * scripts/bench-rspack.mjs — numbers, not claims.
 *
 * Builds the HVM Vue 3 sample (the HVM template source) with Rspack and reports:
 *   - cold build time (3 runs, median)
 *   - dist size on disk and gzip size
 *   - peak RSS of the dev server (sampled every 200 ms for 6 s)
 *
 *   node scripts/bench-rspack.mjs
 */
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

const TEMPLATE = process.env.HVM_TEMPLATE || "E:/mochiide/ide/templates/hvm-vue-rspack";
const RUNS = 3;
const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mbbide-bench-"));
const PS = "C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe";

function copySample(dest) {
  fs.mkdirSync(path.join(dest, "src"), { recursive: true });
  fs.cpSync(path.join(TEMPLATE, "src"), path.join(dest, "src"), { recursive: true });
  fs.copyFileSync(path.join(TEMPLATE, "index.html"), path.join(dest, "index.html"));
}

function install(dir) {
  execFileSync("npm", ["install", "--no-audit", "--no-fund"], {
    cwd: dir,
    shell: true,
    stdio: "ignore"
  });
}

function walk(dir, acc = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, acc);
    else acc.push(full);
  }
  return acc;
}

function distStats(dir) {
  const dist = path.join(dir, "dist");
  if (!fs.existsSync(dist)) return { files: 0, bytes: 0, gzip: 0 };
  const files = walk(dist);
  let bytes = 0;
  let gzip = 0;
  for (const file of files) {
    const buf = fs.readFileSync(file);
    bytes += buf.length;
    gzip += zlib.gzipSync(buf, { level: 9 }).length;
  }
  return { files: files.length, bytes, gzip };
}

function timeBuild(dir, binPath, args) {
  const started = process.hrtime.bigint();
  execFileSync(process.execPath, [binPath, ...args], { cwd: dir, stdio: "ignore" });
  return Number(process.hrtime.bigint() - started) / 1e6;
}

function peakRss(pid) {
  try {
    const out = execFileSync(
      PS,
      ["-NoProfile", "-Command", `(Get-Process -Id ${pid}).WorkingSet64`],
      { encoding: "utf8" }
    );
    return Number(String(out).trim()) || 0;
  } catch {
    return 0;
  }
}

async function waitForHttp(url, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.status < 500) return true;
    } catch {
      /* not up */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

async function devServerRss(dir, binPath, args, url) {
  const child = spawn(process.execPath, [binPath, ...args], { cwd: dir, stdio: "ignore" });
  const up = await waitForHttp(url);
  let max = 0;
  if (up) {
    const until = Date.now() + 6000;
    while (Date.now() < until) {
      max = Math.max(max, peakRss(child.pid));
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  try {
    child.kill();
  } catch {
    /* ignore */
  }
  await new Promise((r) => setTimeout(r, 400));
  return { up, peakRssBytes: max };
}

function machineInfo() {
  const cpus = os.cpus();
  return {
    platform: `${os.type()} ${os.release()} (${process.platform}, ${process.arch})`,
    windows: execFileSync("cmd", ["/c", "ver"], { encoding: "utf8", shell: true }).trim(),
    cpu: cpus[0] ? `${cpus[0].model.trim()} × ${cpus.length}` : "unknown",
    totalMemGB: Number((os.totalmem() / 1024 / 1024 / 1024).toFixed(1)),
    node: process.version
  };
}

async function run() {
  console.log(`work dir: ${workRoot}`);
  const machine = machineInfo();
  console.log("machine:", JSON.stringify(machine));

  const rspackDir = path.join(workRoot, "rspack");
  fs.mkdirSync(rspackDir, { recursive: true });
  copySample(rspackDir);
  fs.copyFileSync(path.join(TEMPLATE, "package.json"), path.join(rspackDir, "package.json"));
  fs.copyFileSync(path.join(TEMPLATE, "rspack.config.js"), path.join(rspackDir, "rspack.config.js"));
  install(rspackDir);

  const rspackBin = path.join(rspackDir, "node_modules", "@rspack", "cli", "bin", "rspack.js");

  const rspackTimes = [];
  let rspackDist = null;
  for (let i = 0; i < RUNS; i += 1) {
    fs.rmSync(path.join(rspackDir, "dist"), { recursive: true, force: true });
    rspackTimes.push(timeBuild(rspackDir, rspackBin, ["build", "--mode", "production"]));
    rspackDist = distStats(rspackDir);
  }

  const rspackDev = await devServerRss(
    rspackDir,
    rspackBin,
    ["serve", "--mode", "development", "--port", "5217"],
    "http://127.0.0.1:5217/"
  );

  const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
  const report = {
    machine,
    sample: "identical src/App.vue + src/main.js from ide/templates/hvm-vue-rspack",
    rspack: {
      version: JSON.parse(fs.readFileSync(path.join(rspackDir, "node_modules", "@rspack", "core", "package.json"), "utf8")).version,
      buildMsRuns: rspackTimes.map((n) => Math.round(n)),
      buildMsMedian: Math.round(median(rspackTimes)),
      dist: rspackDist,
      devServer: { up: rspackDev.up, peakRssMB: Number((rspackDev.peakRssBytes / 1048576).toFixed(1)) }
    }
  };

  const outFile = "E:/mochiide/ide/docs/hvm-bench.json";
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(report, null, 2));

  console.log("\n=== HVM build benchmark ===");
  console.log(JSON.stringify(report, null, 2));
  console.log(`\nwritten: ${outFile}`);
  console.log(`left in place for inspection: ${workRoot}`);
}

run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
