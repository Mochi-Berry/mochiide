// node:os for MochiBerry.
import * as mos from "mbjs:os";
import * as std from "mbjs:std";
import proc from "./process.js";
import { Buffer } from "./buffer.js";

const IS_WIN = mos.platform === "win32";
const read = (p) => { try { return std.loadFile(p) || ""; } catch (_) { return ""; } };
function sh(cmd) {
    if (IS_WIN) return "";
    try { const f = std.popen(cmd + " 2>/dev/null", "r"); const s = f.readAsString(); f.close(); return s.trim(); } catch (_) { return ""; }
}

export const EOL = IS_WIN ? "\r\n" : "\n";
export const devNull = IS_WIN ? "\\\\.\\nul" : "/dev/null";

export function platform() { return proc.platform; }
export function arch() { return proc.arch; }
export function machine() { return { x64: "x86_64", arm64: "aarch64", ia32: "i686", arm: "armv7l" }[proc.arch] || proc.arch; }
export function type() { return IS_WIN ? "Windows_NT" : mos.platform === "darwin" ? "Darwin" : "Linux"; }
let releaseCache;
export function release() { return releaseCache ??= (sh("uname -r") || "0.0.0"); }
export function version() { return sh("uname -v") || release(); }
export function hostname() { return std.getenv("HOSTNAME") || read("/etc/hostname").trim() || sh("hostname") || "localhost"; }
export function homedir() { return std.getenv(IS_WIN ? "USERPROFILE" : "HOME") || (IS_WIN ? "C:\\" : "/"); }
export function tmpdir() {
    let t = IS_WIN ? (std.getenv("TEMP") || std.getenv("TMP") || "C:\\Windows\\Temp") : (std.getenv("TMPDIR") || std.getenv("TMP") || std.getenv("TEMP") || "/tmp");
    if (t.length > 1 && /[\\/]$/.test(t) && !/^[a-zA-Z]:[\\/]$/.test(t)) t = t.slice(0, -1);
    return t;
}
export function endianness() { return new Uint8Array(new Uint16Array([1]).buffer)[0] === 1 ? "LE" : "BE"; }
export function uptime() {
    const u = read("/proc/uptime");
    if (u) return parseFloat(u);
    const b = sh("sysctl -n kern.boottime");
    const m = /sec = (\d+)/.exec(b);
    return m ? Date.now() / 1000 - Number(m[1]) : proc.uptime();
}
export function loadavg() {
    const l = read("/proc/loadavg");
    if (l) return l.split(" ").slice(0, 3).map(Number);
    const s = sh("sysctl -n vm.loadavg");
    const m = s.match(/[\d.]+/g);
    return m ? m.slice(0, 3).map(Number) : [0, 0, 0];
}

function meminfo() {
    const t = read("/proc/meminfo");
    const get = (k) => { const m = new RegExp("^" + k + ":\\s+(\\d+)", "m").exec(t); return m ? Number(m[1]) * 1024 : 0; };
    return { total: get("MemTotal"), free: get("MemAvailable") || get("MemFree") };
}
export function totalmem() { const m = meminfo().total; return m || Number(sh("sysctl -n hw.memsize")) || 0; }
export function freemem() { const m = meminfo().free; return m || 0; }

let cpusCache;
export function cpus() {
    if (cpusCache) return cpusCache.map((c) => ({ ...c, times: { ...c.times } }));
    const info = read("/proc/cpuinfo");
    let list = [];
    if (info) {
        const model = (/^model name\s*:\s*(.*)$/m.exec(info) || /^Hardware\s*:\s*(.*)$/m.exec(info) || /^CPU part\s*:\s*(.*)$/m.exec(info) || [, "unknown"])[1];
        const n = (info.match(/^processor\s*:/gm) || []).length || 1;
        const mhz = Number((/^cpu MHz\s*:\s*([\d.]+)/m.exec(info) || [, 0])[1]) | 0;
        list = Array.from({ length: n }, () => ({ model, speed: mhz, times: { user: 0, nice: 0, sys: 0, idle: 0, irq: 0 } }));
    } else {
        const n = Number(sh("getconf _NPROCESSORS_ONLN") || sh("sysctl -n hw.ncpu") || std.getenv("NUMBER_OF_PROCESSORS") || 1) || 1;
        const model = sh("sysctl -n machdep.cpu.brand_string") || std.getenv("PROCESSOR_IDENTIFIER") || "unknown";
        list = Array.from({ length: n }, () => ({ model, speed: 0, times: { user: 0, nice: 0, sys: 0, idle: 0, irq: 0 } }));
    }
    cpusCache = list;
    return cpus();
}
export function availableParallelism() { return cpus().length; }

export function userInfo(options = {}) {
    const username = std.getenv("USER") || std.getenv("USERNAME") || sh("id -un") || "user";
    const info = { uid: proc.getuid(), gid: proc.getgid(), username, homedir: homedir(), shell: IS_WIN ? null : (std.getenv("SHELL") || "/bin/sh") };
    if (options.encoding === "buffer") for (const k of ["username", "homedir", "shell"]) if (info[k]) info[k] = Buffer.from(info[k]);
    return info;
}

export function networkInterfaces() {
    const out = {};
    if (IS_WIN) return out;
    const text = sh("ip -o addr show") ;
    for (const line of text.split("\n")) {
        const m = /^\d+:\s+(\S+)\s+(inet6?)\s+([^\s/]+)\/(\d+)/.exec(line);
        if (!m) continue;
        const [, name, fam, address, prefix] = m;
        const v6 = fam === "inet6";
        const bits = Number(prefix);
        let netmask;
        if (!v6) { const n = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0; netmask = [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join("."); }
        else netmask = "ffff:".repeat(Math.floor(bits / 16)).replace(/:$/, "") + "::";
        (out[name] ||= []).push({ address, netmask, family: v6 ? "IPv6" : "IPv4", mac: "00:00:00:00:00:00", internal: name === "lo" || address === "127.0.0.1" || address === "::1", cidr: `${address}/${prefix}`, ...(v6 ? { scopeid: 0 } : {}) });
    }
    if (!Object.keys(out).length) out.lo = [{ address: "127.0.0.1", netmask: "255.0.0.0", family: "IPv4", mac: "00:00:00:00:00:00", internal: true, cidr: "127.0.0.1/8" }];
    return out;
}

export function getPriority() { return 0; }
export function setPriority() {}

const signals = { ...proc._signals || {} };
export const constants = {
    signals: Object.freeze({ SIGHUP: 1, SIGINT: 2, SIGQUIT: 3, SIGILL: 4, SIGTRAP: 5, SIGABRT: 6, SIGIOT: 6, SIGBUS: 7, SIGFPE: 8, SIGKILL: 9, SIGUSR1: 10, SIGSEGV: 11, SIGUSR2: 12, SIGPIPE: 13, SIGALRM: 14, SIGTERM: 15, SIGCHLD: 17, SIGCONT: 18, SIGSTOP: 19, SIGTSTP: 20, SIGTTIN: 21, SIGTTOU: 22, SIGURG: 23, SIGXCPU: 24, SIGXFSZ: 25, SIGVTALRM: 26, SIGPROF: 27, SIGWINCH: 28, SIGIO: 29, SIGPOLL: 29, SIGPWR: 30, SIGSYS: 31, ...signals }),
    errno: Object.freeze({ E2BIG: 7, EACCES: 13, EADDRINUSE: 98, EADDRNOTAVAIL: 99, EAGAIN: 11, EBADF: 9, EBUSY: 16, ECHILD: 10, ECONNREFUSED: 111, ECONNRESET: 104, EEXIST: 17, EINTR: 4, EINVAL: 22, EIO: 5, EISDIR: 21, ELOOP: 40, EMFILE: 24, ENAMETOOLONG: 36, ENFILE: 23, ENODEV: 19, ENOENT: 2, ENOMEM: 12, ENOSPC: 28, ENOSYS: 38, ENOTDIR: 20, ENOTEMPTY: 39, ENOTSUP: 95, EPERM: 1, EPIPE: 32, ERANGE: 34, EROFS: 30, ESPIPE: 29, ESRCH: 3, ETIMEDOUT: 110, EXDEV: 18 }),
    priority: Object.freeze({ PRIORITY_LOW: 19, PRIORITY_BELOW_NORMAL: 10, PRIORITY_NORMAL: 0, PRIORITY_ABOVE_NORMAL: -7, PRIORITY_HIGH: -14, PRIORITY_HIGHEST: -20 }),
    dlopen: Object.freeze({ RTLD_LAZY: 1, RTLD_NOW: 2, RTLD_GLOBAL: 256, RTLD_LOCAL: 0 }),
    UV_UDP_REUSEADDR: 4,
};

export default {
    EOL, devNull, platform, arch, machine, type, release, version, hostname, homedir, tmpdir, endianness, uptime, loadavg,
    totalmem, freemem, cpus, availableParallelism, userInfo, networkInterfaces, getPriority, setPriority, constants,
};
