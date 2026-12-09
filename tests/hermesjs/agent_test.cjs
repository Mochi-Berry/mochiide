/*
 * HermesAgent loop test against a deliberately misbehaving OpenAI-compatible mock.
 *   node tests/hermesjs/agent_test.cjs
 */
const http = require("http");
const assert = require("assert");
const h = require("./load.cjs");

function sse(res, chunks) {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  for (const c of chunks) res.write(typeof c === "string" ? c : `data: ${JSON.stringify(c)}\n\n`);
  res.end("data: [DONE]\n\n");
}
const delta = (d, finish = null) => ({ choices: [{ index: 0, delta: d, finish_reason: finish }] });

// Scripted turns: each request pops the next responder.
const script = [];
const seenRequests = [];
const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (d) => { body += d; });
  req.on("end", () => {
    seenRequests.push(JSON.parse(body));
    const next = script.shift();
    if (!next) { res.writeHead(500); res.end("script exhausted"); return; }
    next(res);
  });
});

async function main() {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  const calls = [];
  const tools = [
    { name: "read_file", description: "Read a file", parameters: { type: "object", properties: { path: { type: "string" } } },
      handler: async (args) => { calls.push(["read_file", args]); return `contents of ${args.path}`; } },
    { name: "terminal", description: "Run a command", parameters: { type: "object", properties: { command: { type: "string" } } },
      handler: async (args) => { calls.push(["terminal", args]); return { exit_code: 0, output: "ok" }; } }
  ];

  // --- Scenario 1: streamed native tool call with a misspelled name, split args, a
  // broken SSE chunk in the middle, then a final answer with leaked <think>. ---
  script.push((res) => sse(res, [
    delta({ role: "assistant", content: "" }),
    "data: {this is not json}\n\n",
    delta({ tool_calls: [{ index: 0, id: "call_a", type: "function", function: { name: "ReadFileTool", arguments: "{\"pa" } }] }),
    ": keep-alive comment\n\n",
    delta({ tool_calls: [{ index: 0, function: { arguments: "th\": \"README.md\"}" } }] }, "tool_calls")
  ]));
  script.push((res) => sse(res, [
    delta({ content: "<think>internal plan" }),
    delta({ content: " hidden</think>The README " }),
    delta({ content: "says hello." }, "stop")
  ]));
  const agent = new h.HermesAgent({ baseUrl, model: "mock", tools, systemPrompt: "You are Hermes." });
  const notices = [];
  let streamed = "";
  const r1 = await agent.runConversation("What does the README say?", { onDelta: (t) => { streamed += t; }, onNotice: (n) => notices.push(n) });
  assert.strictEqual(r1.completed, true);
  assert.strictEqual(r1.finalResponse, "The README says hello.");
  assert.strictEqual(streamed, "The README says hello.", "think block must never be streamed");
  assert.deepStrictEqual(calls.shift(), ["read_file", { path: "README.md" }]);
  assert.ok(notices.some((n) => n.includes("Auto-repaired tool name: 'ReadFileTool' -> 'read_file'")));
  // The second request must carry a well-formed assistant tool_call + matching tool result.
  const wire = seenRequests[1].messages;
  const asst = wire.find((m) => m.role === "assistant" && m.tool_calls);
  const toolMsg = wire.find((m) => m.role === "tool");
  assert.strictEqual(asst.tool_calls[0].function.name, "read_file");
  assert.strictEqual(toolMsg.tool_call_id, asst.tool_calls[0].id);
  assert.ok(!("tool_name" in toolMsg), "internal tool_name must not go on the wire");
  console.log("ok  scenario 1: broken SSE chunk + misspelled tool + leaked <think>");

  // --- Scenario 2: model without native tools writes a ChatML/Hermes <tool_call> in text. ---
  script.push((res) => sse(res, [
    delta({ content: "Let me run it.\n<tool_call>\n{\"id\": \"t1\", \"type\": \"function\", \"function\": {\"name\": \"terminal\", \"arguments\": {\"command\": \"dir\"}}}\n</tool_call>" }, "stop")
  ]));
  script.push((res) => sse(res, [delta({ content: "Done: ok" }, "stop")]));
  const r2 = await agent.runConversation("list files", {});
  assert.strictEqual(r2.finalResponse, "Done: ok");
  assert.deepStrictEqual(calls.shift(), ["terminal", { command: "dir" }]);
  const asst2 = agent.messages.filter((m) => m.role === "assistant" && m.tool_calls).pop();
  assert.strictEqual(asst2.content, "Let me run it.", "consumed <tool_call> block is removed from visible text");
  console.log("ok  scenario 2: <tool_call> text bridge (ChatML style)");

  // --- Scenario 3: invalid JSON args 3x -> retries, then recovery tool results; model recovers. ---
  const bad = () => (res) => sse(res, [delta({ tool_calls: [{ index: 0, id: "call_bad", type: "function", function: { name: "terminal", arguments: "{\"command\": \"ls\" \"x\": 1}" } }] }, "tool_calls")]);
  script.push(bad(), bad(), bad());
  script.push((res) => sse(res, [delta({ content: "Sorry, retried fine." }, "stop")]));
  const notes3 = [];
  const r3 = await agent.runConversation("again", { onNotice: (n) => notes3.push(n) });
  assert.strictEqual(r3.finalResponse, "Sorry, retried fine.");
  assert.ok(notes3.some((n) => n.includes("Invalid JSON in tool call arguments for 'terminal': Expecting ',' delimiter: line 1 column 18 (char 17)")));
  const recovery = agent.messages.filter((m) => m.role === "tool").pop();
  // Like Hermes: the next request's history repair rewrote the broken args to "{}" and
  // prepended the corruption marker to the existing recovery result.
  assert.ok(recovery.content.startsWith(h.TOOL_CALL_ARGUMENTS_CORRUPTION_MARKER + "\nError: Invalid JSON arguments. Expecting ',' delimiter"));
  const brokenAsst = agent.messages.filter((m) => m.role === "assistant" && m.tool_calls).pop();
  assert.strictEqual(brokenAsst.tool_calls[0].function.arguments, "{}");
  assert.strictEqual(calls.length, 0, "broken args must never execute");
  console.log("ok  scenario 3: invalid JSON retried 3x, then recovery results (Python error text)");

  // --- Scenario 4: truncated args (stream cut mid-JSON) are refused, not executed. ---
  script.push((res) => sse(res, [delta({ tool_calls: [{ index: 0, id: "call_t", type: "function", function: { name: "terminal", arguments: "{\"command\": \"rm -rf " } }] })]));
  const r4 = await agent.runConversation("cut", {});
  assert.strictEqual(r4.completed, false);
  assert.ok(r4.finalResponse.startsWith("The model's action arrived cut off partway through"));
  assert.strictEqual(calls.length, 0);
  console.log("ok  scenario 4: truncated tool-call args refused");

  // --- Scenario 5: non-streaming JSON reply (proxy ignored stream=true). ---
  script.push((res) => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ choices: [{ message: { content: "<thinking>x</thinking>plain reply" }, finish_reason: "stop" }] })); });
  const r5 = await agent.runConversation("plain", {});
  assert.strictEqual(r5.finalResponse, "plain reply");
  console.log("ok  scenario 5: non-streaming fallback");

  // --- Scenario 6: transient HTTP 500 (gateway "no channel") is retried, then succeeds. ---
  const fast = { retryBaseMs: 10, firstByteTimeoutMs: 2000, streamStallTimeoutMs: 400 };
  const a6 = new h.HermesAgent({ baseUrl, model: "mock", tools, ...fast });
  script.push((res) => { res.writeHead(500, { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: { message: "No available channel for model x under group auto (retry)", code: "get_channel_failed" } })); });
  script.push((res) => sse(res, [delta({ content: "recovered" }, "stop")]));
  const n6 = [];
  const r6 = await a6.runConversation("hi", { onNotice: (n) => n6.push(n) });
  assert.strictEqual(r6.finalResponse, "recovered");
  assert.ok(n6.some((n) => n.startsWith("⚠️ HTTP 500: No available channel")));
  console.log("ok  scenario 6: HTTP 500 retried with backoff, then recovered");

  // --- Scenario 7: persistent 500 -> clear error after retries (no endless 'thinking'). ---
  for (let i = 0; i < 4; i += 1) script.push((res) => { res.writeHead(500, { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: { message: "No available channel for model x" } })); });
  await assert.rejects(a6.runConversation("hi again", {}), /HTTP 500: No available channel for model x/);
  console.log("ok  scenario 7: persistent 500 surfaces a clear error after 3 retries");

  // --- Scenario 8: stalled stream (headers sent, then silence) hits the watchdog and retries. ---
  script.push((res) => { res.writeHead(200, { "Content-Type": "text/event-stream" }); res.write(`data: ${JSON.stringify(delta({ content: "par" }))}

`); /* never ends */ });
  script.push((res) => sse(res, [delta({ content: "after stall" }, "stop")]));
  const n8 = [];
  const a8 = new h.HermesAgent({ baseUrl, model: "mock", tools, ...fast });
  const r8 = await a8.runConversation("stall", { onNotice: (n) => n8.push(n) });
  assert.strictEqual(r8.finalResponse, "after stall");
  assert.ok(n8.some((n) => n.includes("the stream stalled")));
  console.log("ok  scenario 8: stalled stream aborted by watchdog and retried");

  // --- Scenario 9: provider rejects reasoning_effort -> dropped once; thinking is streamed. ---
  const a9 = new h.HermesAgent({ baseUrl, model: "mock", tools, reasoningEffort: "high", ...fast });
  script.push((res) => { res.writeHead(400, { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: { message: "Unrecognized request argument supplied: reasoning_effort" } })); });
  script.push((res) => sse(res, [
    delta({ reasoning_content: "Let me think" }),
    delta({ reasoning_content: " step by step." }),
    delta({ content: "<think>inner</think>Answer." }, "stop")
  ]));
  let thought = "";
  const r9 = await a9.runConversation("think", { onReasoning: (t) => { thought += t; } });
  assert.strictEqual(r9.finalResponse, "Answer.");
  assert.strictEqual(thought, "Let me think step by step.inner");
  const sentBodies = seenRequests.slice(-2);
  assert.strictEqual(sentBodies[0].reasoning_effort, "high");
  assert.ok(!("reasoning_effort" in sentBodies[1]), "rejected reasoning param must be dropped on retry");
  console.log("ok  scenario 9: reasoning param dropped after rejection; thinking streamed live");

  // --- Scenario 10: HTTP 422 content-safety rejection -> no retry, Hermes failure copy. ---
  const a10 = new h.HermesAgent({ baseUrl, model: "mock", tools, providerLabel: "MyGateway", ...fast });
  const before10 = seenRequests.length;
  script.push((res) => { res.writeHead(422, { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: { message: "input rejected by content safety screening" } })); });
  const r10 = await a10.runConversation("something", {});
  assert.strictEqual(r10.completed, false);
  assert.strictEqual(r10.failureReason, "content_policy_blocked");
  assert.ok(r10.finalResponse.startsWith("MyGateway's safety filter refused this request, so the model didn't answer."));
  assert.ok(r10.finalResponse.endsWith("Provider said: input rejected by content safety screening"));
  assert.strictEqual(seenRequests.length - before10, 1, "content-policy blocks must not be retried");
  assert.strictEqual(a10.messages.length, 0, "the rejected user turn is dropped from history");
  console.log("ok  scenario 10: HTTP 422 content-safety block -> no retry, clear Hermes copy");

  // --- Scenario 11: multi-turn memory — turn 2 must carry turn 1's user+assistant. ---
  const a11 = new h.HermesAgent({ baseUrl, model: "mock", tools, ...fast });
  script.push((res) => sse(res, [delta({ content: "first answer" }, "stop")]));
  script.push((res) => sse(res, [delta({ content: "second answer" }, "stop")]));
  await a11.runConversation("first question", {});
  await a11.runConversation("second question", {});
  const turn2 = seenRequests[seenRequests.length - 1].messages;
  assert.ok(turn2.some((m) => m.role === "user" && m.content === "first question"), "turn 1 user message missing from history");
  assert.ok(turn2.some((m) => m.role === "assistant" && m.content === "first answer"), "turn 1 assistant message missing from history");
  assert.ok(turn2.some((m) => m.role === "user" && m.content === "second question"), "turn 2 user message missing");
  console.log("ok  scenario 11: previous user/assistant turns are replayed to the provider");

  // --- Scenario 12: resume after a reload that interrupted a tool call (checkpointed history). ---
  const checkpoints12 = [];
  const a12 = new h.HermesAgent({ baseUrl, model: "mock", tools, ...fast });
  a12.messages = [
    { role: "user", content: "read the readme" },
    { role: "assistant", content: "", tool_calls: [{ id: "call_r1", type: "function", function: { name: "read_file", arguments: "{\"path\": \"README.md\"}" } }] }
  ];
  script.push((res) => sse(res, [delta({ content: "Resumed: README says hello." }, "stop")]));
  const r12 = await a12.continueConversation({ onCheckpoint: (m) => checkpoints12.push(m.length) });
  assert.strictEqual(r12.finalResponse, "Resumed: README says hello.");
  assert.deepStrictEqual(calls.shift(), ["read_file", { path: "README.md" }], "the interrupted tool call is re-run once");
  assert.strictEqual(calls.length, 0);
  const lastReq = seenRequests[seenRequests.length - 1].messages;
  assert.ok(lastReq.some((m) => m.role === "tool" && m.tool_call_id === "call_r1" && m.content === "contents of README.md"));
  assert.ok(checkpoints12.length >= 2, "history is checkpointed while running");
  // Resuming a finished turn re-runs nothing.
  script.push((res) => sse(res, [delta({ content: "nothing pending" }, "stop")]));
  await a12.continueConversation({});
  assert.strictEqual(calls.length, 0);
  console.log("ok  scenario 12: resume re-runs only the interrupted tool call, then continues");

  // --- Scenario 13: connection dropped mid-stream (Chrome: "TypeError: network error") -> retried. ---
  const a13 = new h.HermesAgent({ baseUrl, model: "mock", tools, ...fast });
  script.push((res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write("data: " + JSON.stringify({ choices: [{ index: 0, delta: { content: "half an ans" } }] }) + "\n\n");
    setTimeout(() => res.socket.destroy(), 20);
  });
  script.push((res) => sse(res, [delta({ content: "Full answer after reconnect." }, "stop")]));
  let restarts13 = 0;
  const notices13 = [];
  let shown13 = "";
  const r13 = await a13.runConversation("hi", {
    onDelta: (t) => { shown13 += t; },
    onStreamRestart: () => { restarts13 += 1; shown13 = ""; },
    onNotice: (n) => notices13.push(n)
  });
  assert.strictEqual(r13.finalResponse, "Full answer after reconnect.");
  assert.strictEqual(restarts13, 1);
  assert.strictEqual(shown13, "Full answer after reconnect.", "partial text discarded");
  assert.ok(notices13.some((n) => /Connection dropped/.test(n)));
  console.log("ok  scenario 13: connection dropped mid-stream -> partial discarded, retried, recovered");

  server.close();
  console.log("\nAgent loop tests passed.");
}

main().catch((e) => {
  console.error(e);
  server.close();
  process.exit(1);
});
