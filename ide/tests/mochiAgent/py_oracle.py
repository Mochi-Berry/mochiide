"""Oracle for mochiAgent differential tests.

Pulls the ORIGINAL upstream Hermes functions out of the hermes-agent git repo (no copies):
``git show HEAD:<file>`` -> ast -> exec only the needed top-level definitions, with tiny
stubs for heavy imports (openai SDK types, DB markers, logging). Reads a JSON list of
cases on stdin, writes a JSON list of results on stdout.
"""
import ast
import json
import logging
import re
import subprocess
import sys
import types
import difflib  # noqa: F401  (repair_tool_call imports get_close_matches from it)

REPO = sys.argv[1] if len(sys.argv) > 1 else r"E:\hermes\hermes-agent-git"


def git_show(path):
    return subprocess.run(["git", "-C", REPO, "show", f"HEAD:{path}"], capture_output=True,
                          check=True).stdout.decode("utf-8")


def extract(path, names, ns):
    tree = ast.parse(git_show(path))
    src = git_show(path)
    picked = []
    for node in tree.body:
        node_names = []
        if isinstance(node, (ast.FunctionDef, ast.ClassDef)):
            node_names = [node.name]
        elif isinstance(node, ast.Assign):
            node_names = [t.id for t in node.targets if isinstance(t, ast.Name)]
        elif isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name):
            node_names = [node.target.id]
        if any(n in names for n in node_names):
            picked.append(ast.get_source_segment(src, node))
    missing = [n for n in names if not any(re.search(rf"\b{re.escape(n)}\b", p) for p in picked)]
    if missing:
        raise SystemExit(f"oracle: {path} missing {missing}")
    exec(compile("\n\n".join(picked), path, "exec"), ns)


# ---- stubs for imports the extracted code reaches at call time ----
DB_MARK = "_db_persisted"
fake_cc = types.ModuleType("agent.context_compressor")
fake_cc._DB_PERSISTED_MARKER = DB_MARK
sys.modules.setdefault("agent", types.ModuleType("agent"))
sys.modules["agent.context_compressor"] = fake_cc

ns = {"__name__": "mochi_oracle", "re": re, "json": json, "logging": logging,
      "logger": logging.getLogger("oracle"), "Any": object, "Optional": object,
      "Iterable": object, "Callable": object}
exec("from __future__ import annotations\nimport contextlib, copy, threading, time\n"
     "from typing import Any, Dict, List, Optional, Tuple, Iterable, Callable", ns)
logging.disable(logging.CRITICAL)

extract("agent/think_scrubber.py", ["THINK_TAG_NAMES", "THINK_OPEN_TAGS", "THINK_CLOSE_TAGS",
                                    "StreamingThinkScrubber"], ns)
extract("agent/message_sanitization.py", [
    "_VALID_TOOL_NAME_RE", "coerce_tool_name", "_tc_field", "_tc_set", "_expand_tool_id_variants",
    "tool_call_id_variants", "tool_result_id_variants", "coalesce_tool_call_id",
    "uniquify_tool_call_ids"], ns)
ns["_INTERRUPTED_PLACEHOLDER"] = "[interrupt: no assistant output for this turn]"


def make_tool_result_message(name, content, tool_call_id, **_):
    return {"role": "tool", "name": name, "tool_name": name, "content": content, "tool_call_id": tool_call_id}


ns["make_tool_result_message"] = make_tool_result_message
ns["_FULL_ARGS_LOG_BOUND"] = 100_000
ns["THINK_TAG_NAMES"] = ns["THINK_TAG_NAMES"]


class _AIAgent:
    _TOOL_CALL_ARGUMENTS_CORRUPTION_MARKER = (
        "[mochi-agent: tool call arguments were corrupted in this session and "
        "have been dropped to keep the conversation alive. See issue #15236.]")
    _VALID_API_ROLES = frozenset({"system", "user", "assistant", "tool", "function", "developer"})
    _get_tool_call_id_static = staticmethod(lambda tc: ns["coalesce_tool_call_id"](tc))

    @staticmethod
    def _get_tool_call_name_static(tc):
        if isinstance(tc, dict):
            fn = tc.get("function")
            return (fn.get("name", "") or "") if isinstance(fn, dict) else ""
        return getattr(getattr(tc, "function", None), "name", "") or ""


ns["_ra"] = lambda: types.SimpleNamespace(AIAgent=_AIAgent, logger=logging.getLogger("oracle"))
ns["_log_empty_non_final_heal"] = lambda *_a, **_k: None

extract("agent/agent_runtime_helpers.py", [
    "_TOOL_CALL_TAG_NAMES", "_NS_PREFIX", "_REASONING_BLOCK_PATTERNS", "_TOOL_CALL_BLOCK_PATTERNS",
    "_NAMED_FUNCTION_BLOCK_PATTERN", "_UNTERMINATED_REASONING_BLOCK_PATTERN",
    "_ORPHAN_REASONING_TAG_PATTERN", "_STRAY_TOOL_CALL_CLOSER_PATTERN",
    "_UNTERMINATED_TOOL_CALL_PATTERN", "_flatten_content_text", "_THINK_STRIP_PATTERNS",
    "strip_think_blocks", "_content_has_payload", "_msg_has_payload", "_find_tool_result", "_prepend_corruption_marker", "_cursor_skip_prefix",
    "sanitize_tool_call_arguments", "repair_empty_non_final_messages", "_drop_invalid_roles",
    "_drop_empty_tool_calls_arrays", "_repair_invalid_tool_call_names", "_drop_results_without_ids",
    "_pair_tool_calls_positionally", "_dedupe_tool_call_ids", "_realign_tool_result_names",
    "sanitize_api_messages", "repair_tool_call"], ns)

extract("agent/chat_completion_helpers.py", ["_status_code_from_value", "_parse_provider_sse_events"], ns)
extract("agent/conversation_loop.py", ["_invalid_tool_name_error_content"], ns)

# acp bridge: stub the openai SDK object with a plain dict of the same fields.
ns["SimpleNamespace"] = types.SimpleNamespace
ns["ChatCompletionMessageToolCall"] = object


def build_openai_tool_call(*, call_id, name, arguments):
    return {"id": call_id, "call_id": call_id, "response_item_id": None, "type": "function",
            "function": {"name": name, "arguments": arguments}}


extract("agent/acp_openai_bridge.py", ["TOOL_CALL_BLOCK_RE", "TOOL_CALL_JSON_RE", "TOOL_CALL_CONTRACT",
                                       "_named_function", "tool_specs_from_openai_tools",
                                       "render_tool_bridge_sections", "_parse_tool_call",
                                       "extract_tool_calls_from_text"], ns)
ns["build_openai_tool_call"] = build_openai_tool_call

ns["tool_error"] = lambda message, **extra: json.dumps({"error": str(message), **extra}, ensure_ascii=False)
extract("tools/todo_tool.py", ["VALID_STATUSES", "MAX_TODO_CONTENT_CHARS", "MAX_TODO_ITEMS", "_TRUNCATION_MARKER",
                              "TODO_INJECTION_HEADER", "_STATUS_MARKERS", "_ACTIVE_STATUSES", "TodoStore", "todo_tool"], ns)


def jsonable(v):
    if isinstance(v, (frozenset, set)):
        return sorted(v)
    return v


def run_case(case):
    fn, a = case["fn"], case.get("args", [])
    try:
        if fn == "json.loads":
            v = json.loads(a[0])
            return {"ok": json.dumps(v, ensure_ascii=False)}
        if fn == "json.dumps":
            return {"ok": json.dumps(json.loads(a[0]), ensure_ascii=a[1])}
        if fn == "get_close_matches":
            return {"ok": difflib.get_close_matches(a[0], a[1], a[2], a[3])}
        if fn == "strip_think_blocks":
            return {"ok": ns["strip_think_blocks"](None, a[0])}
        if fn == "scrubber":
            s = ns["StreamingThinkScrubber"]()
            out = [s.feed(chunk) for chunk in a[0]]
            out.append(s.flush())
            return {"ok": out}
        if fn == "extract_tool_calls_from_text":
            calls, cleaned = ns["extract_tool_calls_from_text"](a[0])
            return {"ok": [calls, cleaned]}
        if fn == "parse_sse":
            return {"ok": ns["_parse_provider_sse_events"](a[0])}
        if fn == "status_code":
            return {"ok": ns["_status_code_from_value"](a[0])}
        if fn == "coerce_tool_name":
            return {"ok": ns["coerce_tool_name"](a[0])}
        if fn == "repair_tool_call":
            agent = types.SimpleNamespace(valid_tool_names=set(a[1]))
            return {"ok": ns["repair_tool_call"](agent, a[0])}
        if fn == "sanitize_tool_call_arguments":
            msgs = a[0]
            n = ns["sanitize_tool_call_arguments"](msgs)
            return {"ok": [n, msgs]}
        if fn == "sanitize_api_messages":
            return {"ok": ns["sanitize_api_messages"](a[0])}
        if fn == "invalid_tool_name_error_content":
            return {"ok": ns["_invalid_tool_name_error_content"](a[0], set(a[1]))}
        if fn == "todo_ops":
            store = ns["TodoStore"]()
            out = [ns["todo_tool"](op.get("todos"), op.get("merge", False), store) for op in a[0]]
            out.append(store.format_for_injection())
            return {"ok": out}
        if fn == "flatten":
            return {"ok": ns["_flatten_content_text"](a[0])}
        return {"err": f"unknown fn {fn}"}
    except json.JSONDecodeError as e:
        return {"jsonerr": str(e)}
    except Exception as e:  # noqa: BLE001
        return {"exc": f"{type(e).__name__}: {e}"}


def main():
    cases = json.loads(sys.stdin.buffer.read().decode("utf-8"))
    out = [run_case(c) for c in cases]
    sys.stdout.buffer.write(json.dumps(out, ensure_ascii=True, default=jsonable).encode("ascii"))


if __name__ == "__main__":
    main()
