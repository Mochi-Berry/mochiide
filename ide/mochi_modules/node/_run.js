// `node` for MochiBerry:  mbjs -m <node lib>/_run.js [node options] [script | -e code] [args...]
// /usr/bin/node is a wrapper around exactly that.
import * as std from "mbjs:std";
import * as osb from "mbjs:os";
import builtin from "./_globals.js";

const HERE = decodeURIComponent(String(import.meta.url).replace(/^file:\/\//, "")).replace(/\/[^/]*$/, "");
if (!std.getenv("MBJS_NODE_LIB")) std.setenv("MBJS_NODE_LIB", HERE);

const process = globalThis.process;
const Module = builtin("module");
const path = builtin("path");
const util = builtin("util");
const loop = globalThis.__mochiLoop;

// ---------- argument parsing ----------
const raw = (typeof scriptArgs !== "undefined" ? scriptArgs : []).slice(1);
const nodeOpts = std.getenv("NODE_OPTIONS") ? std.getenv("NODE_OPTIONS").trim().split(/\s+/) : [];
const execArgv = [];
const preRequire = [], preImport = [];
let evalCode = null, printResult = false, inputType = null, checkOnly = false, interactive = false;
const VALUE_FLAGS = new Set(["-r", "--require", "--import", "--loader", "--experimental-loader", "-C", "--conditions", "--title", "--input-type", "--env-file", "--stack-size", "--inspect-port", "--max-old-space-size", "--disable-warning", "--watch-path"]);

function takeOptions(list, fromEnv) {
    let i = 0;
    for (; i < list.length; i++) {
        const a = list[i];
        if (a === "--") { i++; break; }
        if (!a.startsWith("-") || a === "-") break;
        if (!fromEnv) execArgv.push(a);
        const eq = a.indexOf("=");
        const flag = a.startsWith("--") && eq > 0 ? a.slice(0, eq) : a;
        let val = a.startsWith("--") && eq > 0 ? a.slice(eq + 1) : undefined;
        const needVal = () => { if (val === undefined) { val = list[++i]; if (!fromEnv) execArgv.push(val); } return val; };
        switch (flag) {
            case "-v": case "--version": std.out.puts(process.version + "\n"); std.exit(0); break;
            case "-h": case "--help": std.out.puts("Usage: node [options] [script.js | -e \"script\"] [arguments]\n  (MochiBerry Node layer on mbjs)\n"); std.exit(0); break;
            case "-e": case "--eval": evalCode = needVal(); break;
            case "-p": case "--print": evalCode = needVal(); printResult = true; break;
            case "-pe": evalCode = needVal(); printResult = true; break;
            case "-c": case "--check": checkOnly = true; break;
            case "-i": case "--interactive": interactive = true; break;
            case "-r": case "--require": preRequire.push(needVal()); break;
            case "--import": preImport.push(needVal()); break;
            case "--input-type": inputType = needVal(); break;
            case "--env-file": try { process.loadEnvFile(needVal()); } catch (_) { /* ignore */ } break;
            case "--title": process.title = needVal(); break;
            default: if (VALUE_FLAGS.has(flag)) needVal(); break;   // accepted and ignored
        }
    }
    return i;
}
takeOptions(nodeOpts, true);
const firstArg = takeOptions(raw, false);
const rest = raw.slice(firstArg);
process.execArgv = execArgv;
void interactive;

function fatal(err) {
    if (process.listenerCount("uncaughtException") > 0) {
        try { process.emit("uncaughtException", err, "uncaughtException"); return; } catch (e) { err = e; }
    }
    let msg;
    if (err && typeof err === "object" && err.stack) {
        msg = String(err.stack);
        if (!msg.includes(String(err.message))) msg = `${err.name || "Error"}: ${err.message}\n${msg}`;
        const extra = Object.keys(err).filter((k) => !["stack", "message"].includes(k));
        if (extra.length) msg += " " + util.inspect(Object.fromEntries(extra.map((k) => [k, err[k]])));
    } else msg = "Uncaught " + util.inspect(err);
    std.err.puts(msg + "\n");
    std.err.puts(`\nNode.js ${process.version} (MochiBerry)\n`);
    process.exitCode = 1;
    process.exit(1);
}

globalThis.__mochiUncaught = fatal;

// The program runs in a plain async function, never as this module's top-level await: mbjs drives a
// pending top-level-await module with one job per poll, which breaks nextTick/promise ordering.
async function main() {
// ---------- Node-API ----------
try { await builtin("net").ready(); } catch (_) { /* reported on first use */ }
try { await globalThis.__mochiNapi.ready(); } catch (e) { if (std.getenv("MOCHI_NODE_DEBUG")) std.err.puts(`napi: ${e && e.message}\n`); }

function isEsm(file) {
    if (file.endsWith(".mjs") || file.endsWith(".mts")) return true;
    if (file.endsWith(".cjs") || file.endsWith(".cts") || file.endsWith(".json") || file.endsWith(".node")) return false;
    let dir = path.dirname(file);
    for (;;) {
        const pj = path.join(dir, "package.json");
        if (osb.stat(pj)[1] === 0) { try { return JSON.parse(std.loadFile(pj)).type === "module"; } catch (_) { return false; } }
        const up = path.dirname(dir);
        if (up === dir || path.basename(dir) === "node_modules") return false;
        dir = up;
    }
}
const looksEsm = (src) => /^\s*(import\s*[\w{*"']|export\s+(default|const|let|var|function|class|async|\{|\*))/m.test(src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, ""));

try {
    const cwd = process.cwd();
    const requireFromCwd = Module.createRequire(path.join(cwd, "[preload]"));
    for (const r of preRequire) requireFromCwd(r);
    for (const m of preImport) await import(m.startsWith(".") || m.startsWith("/") ? path.resolve(cwd, m) : Module.createRequire(path.join(cwd, "x")).resolve(m));

    if (evalCode !== null) {
        process.argv = [process.execPath, ...rest];
        if (inputType === "module") {
            const tmp = path.join(cwd, `.mochi-eval-${process.pid}.mjs`);
            std.writeFile ? std.writeFile(tmp, evalCode) : builtin("fs").writeFileSync(tmp, evalCode);
            try { await import(tmp); } finally { osb.remove(tmp); }
        } else {
            const req = Module.createRequire(path.join(cwd, "[eval]"));
            const mod = { exports: {}, require: req, id: "[eval]", filename: path.join(cwd, "[eval]"), loaded: false };
            const saved = { require: globalThis.require, module: globalThis.module, exports: globalThis.exports, __filename: globalThis.__filename, __dirname: globalThis.__dirname };
            Object.assign(globalThis, { require: req, module: mod, exports: mod.exports, __filename: "[eval]", __dirname: "." });
            let result;
            try { result = (0, eval)(evalCode); } finally { for (const k of Object.keys(saved)) { if (saved[k] === undefined) delete globalThis[k]; else globalThis[k] = saved[k]; } }
            if (result && typeof result.then === "function") result = await result;
            if (printResult) std.out.puts((typeof result === "string" ? result : util.inspect(result, { colors: false })) + "\n");
            std.out.flush();
        }
    } else if (rest.length && rest[0] !== "-") {
        let main;
        try { main = Module._resolveFilename(path.resolve(cwd, rest[0]), null, true); }
        catch (e) { if (e.code === "MODULE_NOT_FOUND") { e.message = `Cannot find module '${path.resolve(cwd, rest[0])}'`; e.requireStack = []; } throw e; }
        process.argv = [process.execPath, main, ...rest.slice(1)];
        if (checkOnly) {
            const src = std.loadFile(main) || "";
            if (isEsm(main) || looksEsm(src)) { /* the module graph is parsed at import; nothing cheaper */ }
            else new Function(src.startsWith("#!") ? "//" + src.slice(2) : src);
        } else if (isEsm(main)) {
            await import(main);
        } else {
            try { Module._load(main, null, true); }
            catch (e) {
                // Node 22 --experimental-detect-module: ESM syntax in an ambiguous .js file
                if ((e instanceof SyntaxError || e.code === "ERR_REQUIRE_ESM") && looksEsm(std.loadFile(main) || "")) { delete Module._cache[main]; await import(main); }
                else throw e;
            }
        }
    } else {
        // script from stdin
        const src = std.in.readAsString();
        process.argv = [process.execPath, ...rest.slice(1)];
        const req = Module.createRequire(path.join(cwd, "[stdin]"));
        new Function("require", "module", "exports", "__filename", "__dirname", src)(req, { exports: {} }, {}, "[stdin]", cwd);
    }
} catch (e) {
    fatal(e);
    return;
}

// ---------- natural end: beforeExit / exit ----------
let exitEmitted = false;
// registered only now: while the launcher itself awaits (napi, the main module) the loop looks idle
loop.onIdle(() => {
    if (exitEmitted) return;
    if (std.getenv("MOCHI_NODE_DEBUG")) std.err.puts(`[node] loop idle ${JSON.stringify(loop.stats())}\n`);
    const code = process.exitCode === undefined ? 0 : Number(process.exitCode) | 0;
    process.emit("beforeExit", code);
    // beforeExit handlers may have scheduled more work; onIdle fires again when that drains
    loop.onIdle(() => {
        if (exitEmitted) return;
        exitEmitted = true;
        if (std.getenv("MOCHI_NODE_IDLE_EXIT") === "1") { process.exit(process.exitCode); return; }
        // Soft: the engine may still hold work the Node layer cannot see (a pending dynamic
        // import, a native module's own handlers), so never cut it short. Run the "exit" listeners
        // and leave the engine to stop by itself; only a non-zero exit code needs std.exit.
        const c = process.exitCode === undefined ? 0 : Number(process.exitCode) | 0;
        process._exiting = true;
        try { process.emit("exit", c); } catch (e) { std.err.puts(String((e && e.stack) || e) + "\n"); }
        // A native addon (rspack, ...) may keep threads and native state that the engine cannot
        // see: tear the Node-API env down like Node does and leave without freeing the runtime
        // under it (freeing it while addon threads still run crashed on glibc).
        const addons = process._napiTeardown();
        if (c !== 0 || addons) { std.out.flush(); std.err.flush(); std.exit(c); }
    });
});
}
main().catch(fatal);
