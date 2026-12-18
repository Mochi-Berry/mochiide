/*
 * Differential test: mochiAgent (JS) vs the original Mochi Python functions.
 *   node tests/mochiAgent/diff_test.cjs [--seed N] [--scale K] [--python PATH] [--repo PATH]
 * Every case runs through both implementations; any output difference is a failure.
 */
const { spawnSync } = require("child_process");
const path = require("path");
const h = require("./load.cjs");

const argv = process.argv.slice(2);
const opt = (name, def) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : def;
};
const SEED = Number(opt("seed", 1337));
const SCALE = Number(opt("scale", 1));
const PYTHON = opt("python", "E:/hermes/pythoncore-3.14-64/python.exe");
const REPO = opt("repo", "E:/hermes/hermes-agent-git");

// ---------- seeded PRNG ----------
let state = SEED >>> 0;
function rnd() {
  state = (state + 0x6d2b79f5) >>> 0;
  let t = state;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const ri = (n) => Math.floor(rnd() * n);
const pick = (arr) => arr[ri(arr.length)];
const N = (k) => Math.max(1, Math.round(k * SCALE));

// ---------- case generators ----------
const cases = [];
const add = (fn, ...args) => cases.push({ fn, args });

const JSON_SAMPLES = [
  '{"command": "ls -la", "timeout": 30}',
  '{"path": "src/app.js", "content": "line1\\nline2\\t\\"q\\"", "mode": "w"}',
  '{"todos": [{"id": 1, "text": "x", "done": false}, {"id": 2, "text": "y", "done": true}]}',
  '{"a": 1.0, "b": -0.0, "c": 1e16, "d": 0.1, "e": 123456789012345678901234567890, "f": 1.5e-7, "g": NaN, "h": -Infinity}',
  '{"unicode": "caf\\u00e9 \\ud83d\\ude00 東京 \\u2028", "esc": "\\/\\b\\f"}',
  '[1, 2, [3, {"k": null}], "s", true, false]',
  '{"nested": {"deep": {"deeper": [{"x": "y"}]}}, "empty": {}, "arr": []}',
  '{"q": "it\'s", "patch": "--- a/f\\n+++ b/f\\n@@ -1 +1 @@\\n-a\\n+b\\n"}'
];
const JSON_NOISE = ["{", "}", "[", "]", '"', ",", ":", "\\", "\n", " ", "\t", "\x01", "\x1f", "u", "\\u", "\\ud800", "NaN",
  "Infinity", "-", ".", "e", "E", "+", "0", "9", "é", "😀", "\ufeff", "null", "tru", "\r", "'", "/", "\\x"];

function mutate(s) {
  const a = Array.from(s);
  const ops = 1 + ri(3);
  for (let k = 0; k < ops; k += 1) {
    const op = ri(6);
    const pos = ri(a.length + 1);
    if (op === 0 && a.length) a.splice(ri(a.length), 1);
    else if (op === 1) a.splice(pos, 0, ...Array.from(pick(JSON_NOISE)));
    else if (op === 2 && a.length) a.length = ri(a.length);
    else if (op === 3 && a.length > 1) { const i = ri(a.length - 1); [a[i], a[i + 1]] = [a[i + 1], a[i]]; }
    else if (op === 4) a.splice(pos, 0, ...a.slice(ri(a.length), ri(a.length) + 4));
    else if (a.length) a[ri(a.length)] = pick(JSON_NOISE);
  }
  return a.join("");
}

// JSON (valid, corrupted, edge)
for (const s of JSON_SAMPLES) { add("json.loads", s); add("json.dumps", s, true); add("json.dumps", s, false); }
["", " ", "\ufeff{}", "{", "}", "[,]", "[1,]", '{"a":1,}', '{"a" 1}', '{"a":}', '{a:1}', '"abc', '"\\q"', '"\\u12"',
  '"\\u12zz"', '"\\ud800\\u0041"', '"\\ud800"', "01", "1.", "-", "-a", "1e", "1e+", "[1 2]", "{} {}", "nul", "  [ ]  x",
  '{"a":[1,2,}', "[\n1,\n2,\n]", '"\t"', '"a\nb"', "NaN", "-Infinity", "Infinity1", '{"a":1}\n\n x', "1.5e400", "-0", "1E2",
  // \uXXXX at the very end of input / surrogate pairs at the boundary
  '"\\u0041', '"\\u0041"', '"\\ud83d', '"\\ud83d"', '"\\ud83d\\ude00', '"\\ud83d\\ude00"', '"\\ud83d\\u', '"\\ud83d\\ude0',
  '"\\ud83d\\ude0"', '"\\ud83d\\u0041"', '"\\ud83d\\zz"', '"\\ud83d\\', '"\\', '"\\u', '"\\u0', '"x\\u004', '"\\ude00\\ud83d"'
].forEach((s) => add("json.loads", s));
for (let i = 0; i < N(2500); i += 1) add("json.loads", mutate(pick(JSON_SAMPLES)));
for (let i = 0; i < N(300); i += 1) { const s = pick(JSON_SAMPLES); add("json.dumps", s, rnd() < 0.5); }

// think / tool-call markup scrubbing
const TAGS = ["<think>", "</think>", "<THINK>", "</Think>", "<thinking>", "</thinking>", "<reasoning>", "</reasoning>",
  "<thought>", "</thought>", "<REASONING_SCRATCHPAD>", "</REASONING_SCRATCHPAD>", "<思考>", "</思考>", "<推理>",
  "<tool_call>", "</tool_call>", "<tool_calls>", "<TOOL_CALL>", "</tool_calls>", "<ns:function_calls>", "</ns:function_calls>",
  "<function_call x=1>", "</function_call>", "<tool_result>", "</tool_result>", '<function name="terminal">',
  "<function>", "</function>", "<arg_key>", "</arg_key>", "<arg_value>", "</arg_value>", "process_manage<arg_key>",
  "wait</arg_value>", "<think extra>", "<thinkx>", "<tool_callx>"];
const TEXT = ["Hello", "world", " ", "  ", "\n", "\n\n", "\t", ".", "!", "?", ":", "The answer is 42", '{"name": "t"}',
  "<b>bold</b>", "a < b", "x>y", "東京", "😀", "ok", "\r\n", "step 1", "Let me check", "\u2028"];
function soup(len) {
  let s = "";
  for (let i = 0; i < len; i += 1) s += rnd() < 0.35 ? pick(TAGS) : pick(TEXT);
  return s;
}
for (let i = 0; i < N(2000); i += 1) add("strip_think_blocks", soup(1 + ri(12)));
for (let i = 0; i < N(2000); i += 1) {
  const s = soup(1 + ri(12));
  const chunks = [];
  let rest = s;
  while (rest.length) { const k = 1 + ri(Math.min(9, rest.length)); chunks.push(rest.slice(0, k)); rest = rest.slice(k); }
  add("scrubber", chunks);
}
add("flatten", [{ type: "text", text: "a" }, "b", { type: "thinking", text: "hidden" }, { type: "text", text: "" }, { text: "c" }]);
add("flatten", { text: "", content: "zz" });
add("strip_think_blocks", [{ type: "text", text: "<think>x</think>visible" }, { type: "reasoning", text: "r" }]);

// text tool-call bridge (ChatML / Mochi <tool_call> format)
const CALL_JSONS = [
  '{"id": "c1", "type": "function", "function": {"name": "terminal", "arguments": "{\\"command\\": \\"ls\\"}"}}',
  '{"type": "function", "function": {"name": "read_file", "arguments": {"path": "a.txt", "n": 1.0}}}',
  '{"id": "", "function": {"name": "  write_file  ", "arguments": {"x": [1, 2.5, "é"]}}}',
  '{"id": "c9", "type": "function", "function": {"name": "", "arguments": "{}"}}',
  '{"function": {"arguments": "{}"}}',
  '{"id": "c3", "type": "function", "function": {"name": "patch"}}'
];
for (let i = 0; i < N(1200); i += 1) {
  let s = "";
  const parts = 1 + ri(4);
  for (let p = 0; p < parts; p += 1) {
    const j = rnd() < 0.3 ? mutate(pick(CALL_JSONS)) : pick(CALL_JSONS);
    const r = ri(5);
    if (r === 0) s += `<tool_call>${j}</tool_call>`;
    else if (r === 1) s += `<tool_call>\n  ${j}\n</tool_call>`;
    else if (r === 2) s += j;
    else if (r === 3) s += `<tool_call>${j}`;
    else s += pick(TEXT);
    if (rnd() < 0.5) s += pick(TEXT);
  }
  add("extract_tool_calls_from_text", s);
}

// SSE parsing + status codes
const SSE_LINES = ["data: {\"x\": 1}", "data:{\"y\":2}", "data: ", "data", "event: error", "event:message", ": keep-alive",
  ": HTTP_STATUS/503", "status: 429", "status_code: 502 Bad Gateway", "http_status: x", "retry: 100", "id: 7", "", "",
  "data: [DONE]", ":", "foo", "Event: x", " data: lead", "data: a:b:c", "data: \u0663\u0660\u0661", "\r"];
for (let i = 0; i < N(800); i += 1) {
  const lines = [];
  for (let k = 0; k < 1 + ri(10); k += 1) lines.push(pick(SSE_LINES));
  add("parse_sse", lines.join(pick(["\n", "\r\n", "\n", "\r"])) + (rnd() < 0.5 ? "\n" : ""));
}
[200, 99, 600, 429, "429", "HTTP_STATUS/503", "code 1234", "x404y", "e 500 e", "\u0664\u0660\u0664", true, null, "", "5000", "a429"]
  .forEach((v) => add("status_code", v));

// tool names
const VALID = ["terminal", "read_file", "write_file", "patch", "search_files", "todo_list", "session_search", "web_search",
  "delegate_task", "execute_code", "memory", "clarify", "vision_analyze", "browser_navigate"];
function mangleName(n) {
  const r = ri(12);
  if (r === 0) return n.toUpperCase();
  if (r === 1) return n.split("_").map((p) => p[0].toUpperCase() + p.slice(1)).join("");
  if (r === 2) return n + pick(["_tool", "-tool", "Tool", "_tool_tool", "Tool_tool"]);
  if (r === 3) return n.replace(/_/g, pick(["-", " ", ""]));
  if (r === 4) return `${n}" parameter="command" string="true`;
  if (r === 5) return mutate(n);
  if (r === 6) return n.slice(0, Math.max(1, n.length - 1 - ri(3)));
  if (r === 7) return "multi_tool_use.parallel";
  if (r === 8) return `${n}<arg_key>`;
  if (r === 9) return ` ${n} `;
  if (r === 10) return "x".repeat(70) + n;
  return n;
}
for (let i = 0; i < N(1500); i += 1) {
  const name = mangleName(pick(VALID));
  add("repair_tool_call", name, VALID);
  add("coerce_tool_name", name);
}
[null, 5, "", "   ", "東京", "a/b/c", "__x__", "ok-name_1"].forEach((v) => add("coerce_tool_name", v));
add("invalid_tool_name_error_content", "", VALID);
add("invalid_tool_name_error_content", "nope", VALID);
for (let i = 0; i < N(800); i += 1) {
  const word = mutate(pick(VALID)).slice(0, 20);
  add("get_close_matches", word, VALID.concat(["termnal", "term", "read", "readfile"]), 1 + ri(4), pick([0, 0.3, 0.6, 0.7, 0.9, 1]));
}

// message histories (pairing, orphans, duplicates, empty, composite ids, corrupted args)
function genMessages() {
  const msgs = [];
  let callSeq = 0;
  const ids = [];
  const len = 1 + ri(10);
  for (let i = 0; i < len; i += 1) {
    const r = ri(10);
    if (r < 2) msgs.push({ role: "user", content: pick(["hi", "", "  ", "do it", [{ type: "text", text: "" }]]) });
    else if (r < 5) {
      const m = { role: "assistant", content: pick(["", "ok", null, "  ", "<think>x</think>"]) };
      const nCalls = ri(4);
      if (nCalls || rnd() < 0.2) {
        m.tool_calls = [];
        for (let c = 0; c < nCalls; c += 1) {
          const idr = ri(6);
          const id = idr === 0 ? "call_0" : idr === 1 ? `call_${callSeq}|fc_${callSeq}` : idr === 2 ? (ids.length ? pick(ids) : "dup") : idr === 3 ? "" : `call_${callSeq}`;
          callSeq += 1;
          ids.push(id.split("|")[0] || "x");
          const tc = { id, type: "function", function: { name: rnd() < 0.15 ? pick(["multi_tool_use.parallel", "", "bad name!"]) : pick(VALID), arguments: rnd() < 0.3 ? mutate('{"a": 1}') : pick(['{"a": 1}', "", null, "{}"]) } };
          if (rnd() < 0.2) tc.call_id = `cid_${callSeq}`;
          m.tool_calls.push(tc);
        }
      }
      msgs.push(m);
    } else if (r < 8) {
      msgs.push({ role: "tool", name: pick(VALID.concat(["other"])), content: pick(["result", "", "[]"]), tool_call_id: rnd() < 0.8 && ids.length ? pick(ids) : pick(["", "  ", "ghost", "cid_1"]) });
    } else if (r < 9) msgs.push({ role: pick(["system", "developer", "function", "bogus"]), content: "s" });
    else msgs.push({ role: "assistant", content: "", reasoning: pick(["", "thinking...", null]), reasoning_details: pick([[], [{ t: 1 }], null]) });
  }
  return msgs;
}
for (let i = 0; i < N(1500); i += 1) {
  const m = genMessages();
  add("sanitize_api_messages", JSON.parse(JSON.stringify(m)));
  add("sanitize_tool_call_arguments", JSON.parse(JSON.stringify(m)));
}

// todo_list (TodoStore) operation sequences
const TODO_IDS = ['1', '2', '3', 'a', ' 2 ', '', null, 7];
const TODO_STATUSES = ['pending', 'in_progress', 'completed', 'cancelled', 'IN_PROGRESS', ' done ', '', null];
function genTodo() {
  if (rnd() < 0.05) return pick(['oops', 5, null, ['x']]);
  const t = {};
  if (rnd() < 0.9) t.id = pick(TODO_IDS);
  if (rnd() < 0.9) t.content = pick(['Write tests', '  Fix bug  ', '', 'x'.repeat(4100), 'Deploy 🚀', null, 12]);
  if (rnd() < 0.85) t.status = pick(TODO_STATUSES);
  if (rnd() < 0.3) t.parent = pick(TODO_IDS.concat(['missing', '']));
  return t;
}
for (let i = 0; i < N(1200); i += 1) {
  const ops = [];
  for (let k = 0; k < 1 + ri(6); k += 1) {
    const r = ri(10);
    if (r === 0) ops.push({});
    else if (r === 1) ops.push({ todos: pick(['str', 3, { id: '1' }, true]) });
    else {
      const todos = [];
      for (let j = 0; j < ri(6); j += 1) todos.push(genTodo());
      ops.push({ todos, merge: rnd() < 0.5 ? true : pick([false, undefined, 0, 1, 'yes']) });
    }
  }
  add('todo_ops', ops);
}

// ---------- JS side ----------
function runJs(c) {
  const a = c.args;
  try {
    switch (c.fn) {
      case "json.loads": return { ok: h.dumps(h.loads(a[0], { preserve: true }), { ensureAscii: false }) };
      case "json.dumps": return { ok: h.dumps(h.loads(a[0], { preserve: true }), { ensureAscii: a[1] }) };
      case "get_close_matches": return { ok: h.getCloseMatches(a[0], a[1], a[2], a[3]) };
      case "strip_think_blocks": return { ok: h.stripThinkBlocks(a[0]) };
      case "scrubber": {
        const s = new h.StreamingThinkScrubber();
        const out = a[0].map((chunk) => s.feed(chunk));
        out.push(s.flush());
        return { ok: out };
      }
      case "extract_tool_calls_from_text": return { ok: h.extractToolCallsFromText(a[0]) };
      case "parse_sse": return { ok: h.parseProviderSseEvents(a[0]) };
      case "status_code": return { ok: h.statusCodeFromValue(a[0]) };
      case "coerce_tool_name": return { ok: h.coerceToolName(a[0]) };
      case "repair_tool_call": return { ok: h.repairToolCall(a[0], a[1]) };
      case "sanitize_tool_call_arguments": { const msgs = a[0]; const n = h.sanitizeToolCallArguments(msgs); return { ok: [n, msgs] }; }
      case "sanitize_api_messages": return { ok: h.sanitizeApiMessages(a[0]) };
      case "invalid_tool_name_error_content": return { ok: h.invalidToolNameErrorContent(a[0], a[1]) };
      case "flatten": return { ok: h.flattenContentText(a[0]) };
      case "todo_ops": {
        const store = new h.TodoStore();
        const out = a[0].map((op) => h.todoTool(op.todos, "merge" in op ? op.merge : false, store));
        out.push(store.formatForInjection());
        return { ok: out };
      }
      default: return { err: `unknown fn ${c.fn}` };
    }
  } catch (e) {
    if (e instanceof h.JSONDecodeError) return { jsonerr: e.message };
    return { exc: `${e.name}: ${e.message}` };
  }
}

// ---------- run both ----------
const payload = JSON.stringify(cases);
const py = spawnSync(PYTHON, [path.join(__dirname, "py_oracle.py"), REPO], { input: Buffer.from(payload, "utf8"), maxBuffer: 1 << 30 });
if (py.status !== 0) {
  console.error(py.stderr.toString());
  process.exit(2);
}
// Python output may carry NaN/Infinity tokens: parse with the CPython-compatible loader.
const pyResults = h.toPlain(h.loads(py.stdout.toString("ascii")));
const jsResults = cases.map((c) => JSON.parse(JSON.stringify(runJs(JSON.parse(JSON.stringify(c))), (_k, v) => (typeof v === "bigint" ? v.toString() : v))));

function canon(v) {
  if (Array.isArray(v)) return v.map(canon);
  if (v && typeof v === "object") return Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])]));
  if (typeof v === "number" && Number.isNaN(v)) return "NaN";
  return v;
}
const byFn = {};
const failures = [];
cases.forEach((c, i) => {
  const a = JSON.stringify(canon(pyResults[i]));
  const b = JSON.stringify(canon(jsResults[i]));
  byFn[c.fn] = byFn[c.fn] || { total: 0, fail: 0 };
  byFn[c.fn].total += 1;
  if (a !== b) {
    byFn[c.fn].fail += 1;
    failures.push({ fn: c.fn, args: c.args, python: pyResults[i], js: jsResults[i] });
  }
});
console.log(`mochiAgent differential test — seed ${SEED}, ${cases.length} cases`);
for (const [fn, s] of Object.entries(byFn)) console.log(`  ${s.fail ? "FAIL" : "ok  "} ${fn.padEnd(32)} ${s.total - s.fail}/${s.total}`);
if (failures.length) {
  console.log(`\n${failures.length} mismatches; first ones:`);
  for (const f of failures.slice(0, Number(opt("show", 6)))) console.log(JSON.stringify(f, null, 1).slice(0, 1500), "\n---");
  process.exit(1);
}
console.log("\nALL MATCH: mochiAgent == Mochi Python on every case.");
