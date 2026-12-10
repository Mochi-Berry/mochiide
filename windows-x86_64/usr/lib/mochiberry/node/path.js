// node:path for MochiBerry (posix + win32, default follows the host).
import * as os from "mbjs:os";

const cwd = () => {
    const [d] = os.getcwd();
    return os.platform === "win32" ? d.replace(/\\/g, "/") : d;
};

function assertPath(p, name = "path") {
    if (typeof p !== "string") {
        const e = new TypeError(`The "${name}" argument must be of type string. Received ${p === null ? "null" : typeof p}`);
        e.code = "ERR_INVALID_ARG_TYPE";
        throw e;
    }
}

// shared normalisation of "a/b/../c" segments
function normalizeString(path, allowAboveRoot, sep, isSep) {
    let res = "", lastSegmentLength = 0, lastSlash = -1, dots = 0, code = 0;
    for (let i = 0; i <= path.length; ++i) {
        if (i < path.length) code = path.charCodeAt(i);
        else if (isSep(code)) break;
        else code = 47;
        if (isSep(code)) {
            if (lastSlash === i - 1 || dots === 1) {
                // nothing
            } else if (dots === 2) {
                if (res.length < 2 || lastSegmentLength !== 2 || res.charCodeAt(res.length - 1) !== 46 || res.charCodeAt(res.length - 2) !== 46) {
                    if (res.length > 2) {
                        const idx = res.lastIndexOf(sep);
                        if (idx === -1) { res = ""; lastSegmentLength = 0; }
                        else { res = res.slice(0, idx); lastSegmentLength = res.length - 1 - res.lastIndexOf(sep); }
                        lastSlash = i; dots = 0; continue;
                    } else if (res.length !== 0) {
                        res = ""; lastSegmentLength = 0; lastSlash = i; dots = 0; continue;
                    }
                }
                if (allowAboveRoot) { res += res.length > 0 ? `${sep}..` : ".."; lastSegmentLength = 2; }
            } else {
                if (res.length > 0) res += `${sep}${path.slice(lastSlash + 1, i)}`;
                else res = path.slice(lastSlash + 1, i);
                lastSegmentLength = i - lastSlash - 1;
            }
            lastSlash = i; dots = 0;
        } else if (code === 46 && dots !== -1) ++dots;
        else dots = -1;
    }
    return res;
}

const isPosixSep = (c) => c === 47;

export const posix = {
    sep: "/",
    delimiter: ":",
    resolve(...args) {
        let resolved = "", absolute = false;
        for (let i = args.length - 1; i >= -1 && !absolute; i--) {
            const p = i >= 0 ? args[i] : cwd();
            assertPath(p, `paths[${i}]`);
            if (p.length === 0) continue;
            resolved = `${p}/${resolved}`;
            absolute = p.charCodeAt(0) === 47;
        }
        resolved = normalizeString(resolved, !absolute, "/", isPosixSep);
        if (absolute) return `/${resolved}`;
        return resolved.length > 0 ? resolved : ".";
    },
    normalize(p) {
        assertPath(p);
        if (p.length === 0) return ".";
        const isAbs = p.charCodeAt(0) === 47;
        const trailing = p.charCodeAt(p.length - 1) === 47;
        p = normalizeString(p, !isAbs, "/", isPosixSep);
        if (p.length === 0) { if (isAbs) return "/"; return trailing ? "./" : "."; }
        if (trailing) p += "/";
        return isAbs ? `/${p}` : p;
    },
    isAbsolute(p) { assertPath(p); return p.length > 0 && p.charCodeAt(0) === 47; },
    join(...args) {
        if (args.length === 0) return ".";
        let joined;
        for (const a of args) { assertPath(a); if (a.length > 0) joined = joined === undefined ? a : `${joined}/${a}`; }
        return joined === undefined ? "." : posix.normalize(joined);
    },
    relative(from, to) {
        assertPath(from, "from"); assertPath(to, "to");
        if (from === to) return "";
        from = posix.resolve(from); to = posix.resolve(to);
        if (from === to) return "";
        const fromStart = 1, fromEnd = from.length, fromLen = fromEnd - fromStart;
        const toStart = 1, toLen = to.length - toStart;
        const length = fromLen < toLen ? fromLen : toLen;
        let lastCommonSep = -1, i = 0;
        for (; i < length; i++) {
            const fc = from.charCodeAt(fromStart + i);
            if (fc !== to.charCodeAt(toStart + i)) break;
            else if (fc === 47) lastCommonSep = i;
        }
        if (i === length) {
            if (toLen > length) {
                if (to.charCodeAt(toStart + i) === 47) return to.slice(toStart + i + 1);
                if (i === 0) return to.slice(toStart + i);
            } else if (fromLen > length) {
                if (from.charCodeAt(fromStart + i) === 47) lastCommonSep = i;
                else if (i === 0) lastCommonSep = 0;
            }
        }
        let out = "";
        for (i = fromStart + lastCommonSep + 1; i <= fromEnd; ++i) {
            if (i === fromEnd || from.charCodeAt(i) === 47) out += out.length === 0 ? ".." : "/..";
        }
        return `${out}${to.slice(toStart + lastCommonSep)}`;
    },
    toNamespacedPath(p) { return p; },
    dirname(p) {
        assertPath(p);
        if (p.length === 0) return ".";
        const hasRoot = p.charCodeAt(0) === 47;
        let end = -1, matchedSlash = true;
        for (let i = p.length - 1; i >= 1; --i) {
            if (p.charCodeAt(i) === 47) { if (!matchedSlash) { end = i; break; } }
            else matchedSlash = false;
        }
        if (end === -1) return hasRoot ? "/" : ".";
        if (hasRoot && end === 1) return "//";
        return p.slice(0, end);
    },
    basename(p, suffix) {
        assertPath(p);
        let start = 0, end = -1, matchedSlash = true;
        for (let i = p.length - 1; i >= 0; --i) {
            if (p.charCodeAt(i) === 47) { if (!matchedSlash) { start = i + 1; break; } }
            else if (end === -1) { matchedSlash = false; end = i + 1; }
        }
        if (end === -1) return "";
        const base = p.slice(start, end);
        if (suffix !== undefined && base.endsWith(suffix) && base !== suffix) return base.slice(0, base.length - suffix.length);
        return base;
    },
    extname(p) {
        assertPath(p);
        let startDot = -1, startPart = 0, end = -1, matchedSlash = true, preDotState = 0;
        for (let i = p.length - 1; i >= 0; --i) {
            const code = p.charCodeAt(i);
            if (code === 47) { if (!matchedSlash) { startPart = i + 1; break; } continue; }
            if (end === -1) { matchedSlash = false; end = i + 1; }
            if (code === 46) { if (startDot === -1) startDot = i; else if (preDotState !== 1) preDotState = 1; }
            else if (startDot !== -1) preDotState = -1;
        }
        if (startDot === -1 || end === -1 || preDotState === 0 || (preDotState === 1 && startDot === end - 1 && startDot === startPart + 1)) return "";
        return p.slice(startDot, end);
    },
    format(o) {
        const dir = o.dir || o.root;
        const base = o.base || `${o.name || ""}${o.ext ? (o.ext[0] === "." ? "" : ".") + o.ext : ""}`;
        if (!dir) return base;
        return dir === o.root ? `${dir}${base}` : `${dir}/${base}`;
    },
    parse(p) {
        assertPath(p);
        const ret = { root: "", dir: "", base: "", ext: "", name: "" };
        if (p.length === 0) return ret;
        const isAbs = p.charCodeAt(0) === 47;
        if (isAbs) ret.root = "/";
        const base = posix.basename(p);
        const ext = posix.extname(p);
        ret.base = base;
        ret.ext = ext;
        ret.name = ext ? base.slice(0, base.length - ext.length) : base;
        let dir = posix.dirname(p);
        if (dir === "." && !p.includes("/")) dir = "";
        ret.dir = dir === "/" && isAbs ? "/" : dir;
        return ret;
    },
    matchesGlob(p, pattern) { return globToRegExp(pattern).test(p); },
};

// ---------------- win32 ----------------
const isWinSep = (c) => c === 47 || c === 92;
const isLetter = (c) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);

function winRoot(p) {
    // returns [rootLength, device, isAbsolute]
    const len = p.length;
    if (len === 0) return [0, "", false];
    const c0 = p.charCodeAt(0);
    if (isWinSep(c0)) {
        if (len > 1 && isWinSep(p.charCodeAt(1))) {
            // UNC \\server\share
            let j = 2;
            while (j < len && !isWinSep(p.charCodeAt(j))) j++;
            if (j < len && j !== 2) {
                const server = p.slice(2, j);
                let k = ++j;
                while (k < len && !isWinSep(p.charCodeAt(k))) k++;
                if (k !== j) {
                    const share = p.slice(j, k);
                    return [k, `\\\\${server}\\${share}`, true];
                }
            }
        }
        return [1, "", true];
    }
    if (len > 1 && isLetter(c0) && p.charCodeAt(1) === 58) {
        const dev = p.slice(0, 2);
        if (len > 2 && isWinSep(p.charCodeAt(2))) return [3, dev, true];
        return [2, dev, false];
    }
    return [0, "", false];
}

export const win32 = {
    sep: "\\",
    delimiter: ";",
    resolve(...args) {
        let device = "", tail = "", absolute = false;
        for (let i = args.length - 1; i >= -1; i--) {
            let p = i >= 0 ? args[i] : cwd().replace(/\//g, "\\");
            assertPath(p, `paths[${i}]`);
            if (p.length === 0) continue;
            const [rootLen, dev, isAbs] = winRoot(p);
            if (dev.length > 0 && device.length > 0 && dev.toLowerCase() !== device.toLowerCase()) continue;
            if (device.length === 0 && dev.length > 0) device = dev;
            if (!absolute) { tail = `${p.slice(rootLen)}\\${tail}`; absolute = isAbs; }
            if (absolute && device.length > 0) break;
        }
        tail = normalizeString(tail, !absolute, "\\", isWinSep);
        return absolute ? `${device}\\${tail}` : `${device}${tail}` || ".";
    },
    normalize(p) {
        assertPath(p);
        if (p.length === 0) return ".";
        const [rootLen, dev, isAbs] = winRoot(p);
        let tail = rootLen < p.length ? normalizeString(p.slice(rootLen), !isAbs, "\\", isWinSep) : "";
        if (tail.length === 0 && !isAbs) tail = ".";
        if (tail.length > 0 && isWinSep(p.charCodeAt(p.length - 1))) tail += "\\";
        if (dev === "") return isAbs ? `\\${tail}` : tail;
        return isAbs ? `${dev}\\${tail}` : `${dev}${tail}`;
    },
    isAbsolute(p) { assertPath(p); return winRoot(p)[2]; },
    join(...args) {
        const parts = args.filter((a) => { assertPath(a); return a.length > 0; });
        if (parts.length === 0) return ".";
        return win32.normalize(parts.join("\\"));
    },
    relative(from, to) {
        assertPath(from, "from"); assertPath(to, "to");
        const f = win32.resolve(from), t = win32.resolve(to);
        if (f.toLowerCase() === t.toLowerCase()) return "";
        const fp = f.split("\\").filter(Boolean), tp = t.split("\\").filter(Boolean);
        if (fp[0].toLowerCase() !== tp[0].toLowerCase()) return t;
        let i = 0;
        while (i < fp.length && i < tp.length && fp[i].toLowerCase() === tp[i].toLowerCase()) i++;
        return [...Array(fp.length - i).fill(".."), ...tp.slice(i)].join("\\");
    },
    toNamespacedPath(p) {
        if (typeof p !== "string" || p.length === 0) return p;
        const r = win32.resolve(p);
        if (/^[a-zA-Z]:\\/.test(r)) return `\\\\?\\${r}`;
        if (r.startsWith("\\\\") && !r.startsWith("\\\\?\\") && !r.startsWith("\\\\.\\")) return `\\\\?\\UNC\\${r.slice(2)}`;
        return p;
    },
    dirname(p) {
        assertPath(p);
        const [rootLen] = winRoot(p);
        let end = -1, matched = true;
        for (let i = p.length - 1; i >= rootLen; --i) {
            if (isWinSep(p.charCodeAt(i))) { if (!matched) { end = i; break; } }
            else matched = false;
        }
        if (end === -1) return rootLen > 0 ? p.slice(0, rootLen) : ".";
        return p.slice(0, end);
    },
    basename(p, suffix) {
        assertPath(p);
        const [rootLen, dev] = winRoot(p);
        const rest = dev && rootLen === 2 ? p.slice(2) : p;
        const parts = rest.split(/[\\/]+/).filter(Boolean);
        const base = parts.length ? parts[parts.length - 1] : "";
        if (suffix !== undefined && base.toLowerCase().endsWith(suffix.toLowerCase()) && base !== suffix) return base.slice(0, base.length - suffix.length);
        return base;
    },
    extname(p) { return posix.extname(win32.basename(p)); },
    format(o) {
        const dir = o.dir || o.root;
        const base = o.base || `${o.name || ""}${o.ext ? (o.ext[0] === "." ? "" : ".") + o.ext : ""}`;
        if (!dir) return base;
        return dir === o.root ? `${dir}${base}` : `${dir}\\${base}`;
    },
    parse(p) {
        assertPath(p);
        const ret = { root: "", dir: "", base: "", ext: "", name: "" };
        if (p.length === 0) return ret;
        const [rootLen] = winRoot(p);
        ret.root = p.slice(0, rootLen);
        ret.base = win32.basename(p);
        ret.ext = win32.extname(p);
        ret.name = ret.ext ? ret.base.slice(0, ret.base.length - ret.ext.length) : ret.base;
        const d = win32.dirname(p);
        ret.dir = d === "." && rootLen === 0 && !/[\\/]/.test(p) ? "" : d;
        return ret;
    },
    matchesGlob(p, pattern) { return globToRegExp(pattern.replace(/\\/g, "/")).test(p.replace(/\\/g, "/")); },
};

function globToRegExp(glob) {
    let re = "";
    for (let i = 0; i < glob.length; i++) {
        const c = glob[i];
        if (c === "*") {
            if (glob[i + 1] === "*") { re += ".*"; i++; if (glob[i + 1] === "/") i++; }
            else re += "[^/]*";
        } else if (c === "?") re += "[^/]";
        else if (c === "{") {
            const end = glob.indexOf("}", i);
            if (end > i) { re += "(" + glob.slice(i + 1, end).split(",").map((x) => x.replace(/[.+^$()|[\]\\]/g, "\\$&")).join("|") + ")"; i = end; }
            else re += "\\{";
        } else re += c.replace(/[.+^$()|[\]\\]/g, "\\$&");
    }
    return new RegExp("^" + re + "$");
}

posix.posix = win32.posix = posix;
posix.win32 = win32.win32 = win32;

const path = os.platform === "win32" ? win32 : posix;
export default path;
export const { sep, delimiter, resolve, normalize, isAbsolute, join, relative, toNamespacedPath, dirname, basename, extname, format, parse, matchesGlob } = path;
