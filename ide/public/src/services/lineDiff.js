window.__MBB.define("services/lineDiff", (_require, exports) => {
  /* Unified line diff (Myers O(ND)) for Timeline › Local History: "an old version vs the current
   * text", rendered by the same diff editor as Git diffs. Common head/tail lines are trimmed
   * first; a very large middle falls back to "all removed / all added". */
  function myers(a, b) {
    const n = a.length;
    const m = b.length;
    const max = n + m;
    const off = max + 1;
    let v = new Int32Array(2 * max + 3);
    const trace = [];
    for (let d = 0; d <= max; d += 1) {
      trace.push(v.slice());
      for (let k = -d; k <= d; k += 2) {
        let x = k === -d || (k !== d && v[k - 1 + off] < v[k + 1 + off]) ? v[k + 1 + off] : v[k - 1 + off] + 1;
        let y = x - k;
        while (x < n && y < m && a[x] === b[y]) { x += 1; y += 1; }
        v[k + off] = x;
        if (x >= n && y >= m) {
          // walk back through the trace into an edit script
          const ops = [];
          let cx = n;
          let cy = m;
          for (let dd = d; dd > 0; dd -= 1) {
            const pv = trace[dd];
            const kk = cx - cy;
            const prevK = kk === -dd || (kk !== dd && pv[kk - 1 + off] < pv[kk + 1 + off]) ? kk + 1 : kk - 1;
            const px = pv[prevK + off];
            const py = px - prevK;
            while (cx > px && cy > py) { ops.push([" ", a[cx - 1]]); cx -= 1; cy -= 1; }
            if (cx === px) { ops.push(["+", b[cy - 1]]); cy -= 1; } else { ops.push(["-", a[cx - 1]]); cx -= 1; }
          }
          while (cx > 0 && cy > 0) { ops.push([" ", a[cx - 1]]); cx -= 1; cy -= 1; }
          return ops.reverse();
        }
      }
      if (d > 2000) return null; // too different: caller falls back
    }
    return null;
  }

  function editScript(oldText, newText) {
    const a = String(oldText ?? "").split("\n");
    const b = String(newText ?? "").split("\n");
    let head = 0;
    while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
    let tail = 0;
    while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1;
    const am = a.slice(head, a.length - tail);
    const bm = b.slice(head, b.length - tail);
    let mid = am.length + bm.length > 20000 ? null : myers(am, bm);
    if (!mid) mid = [...am.map((s) => ["-", s]), ...bm.map((s) => ["+", s])];
    return [...a.slice(0, head).map((s) => [" ", s]), ...mid, ...a.slice(a.length - tail).map((s) => [" ", s])];
  }

  /** "--- a/x\n+++ b/x\n@@ -l,c +l,c @@ …" with 3 lines of context */
  function unifiedDiff(oldText, newText, oldLabel = "a", newLabel = "b", context = 3) {
    const ops = editScript(oldText, newText);
    const out = [`--- ${oldLabel}`, `+++ ${newLabel}`];
    let i = 0;
    let oldLine = 1;
    let newLine = 1;
    const lineNos = ops.map((op) => {
      const at = [oldLine, newLine];
      if (op[0] !== "+") oldLine += 1;
      if (op[0] !== "-") newLine += 1;
      return at;
    });
    let changed = false;
    while (i < ops.length) {
      if (ops[i][0] === " ") { i += 1; continue; }
      changed = true;
      const start = Math.max(0, i - context);
      let end = i;
      // extend the hunk while changes are closer than 2×context lines
      while (end < ops.length) {
        if (ops[end][0] !== " ") { end += 1; continue; }
        let run = end;
        while (run < ops.length && ops[run][0] === " ") run += 1;
        if (run >= ops.length || run - end > context * 2) { end = Math.min(ops.length, end + context); break; }
        end = run;
      }
      const slice = ops.slice(start, end);
      const oldCount = slice.filter((o) => o[0] !== "+").length;
      const newCount = slice.filter((o) => o[0] !== "-").length;
      const [os, ns] = lineNos[start];
      out.push(`@@ -${oldCount ? os : os - 1},${oldCount} +${newCount ? ns : ns - 1},${newCount} @@`);
      for (const [t, s] of slice) out.push(t + s);
      i = end;
    }
    if (!changed) out.push("@@ -1,0 +1,0 @@", " (no changes: this version is the same as the current text)");
    return out.join("\n") + "\n";
  }

  exports.unifiedDiff = unifiedDiff;
  exports.editScript = editScript;
});
