window.__MBB.define("services/vtScreen", (_require, exports) => {
  const FG_COLORS = {
    30: "#2d1f33",
    31: "#c92a54",
    32: "#1f7a4c",
    33: "#9e6800",
    34: "#2364aa",
    35: "#8a3fa8",
    36: "#147a8c",
    37: "#5e4a66",
    90: "#857091",
    91: "#e03e6d",
    92: "#269960",
    93: "#bd7c00",
    94: "#3282d6",
    95: "#a855c7",
    96: "#1b9bb0",
    97: "#3f2b47"
  };

  const BG_COLORS = {
    40: "#e6dcf0",
    41: "#ffd6e2",
    42: "#d4f7e4",
    43: "#fff1c2",
    44: "#d6ecff",
    45: "#f0dcff",
    46: "#d1f5fa",
    47: "#fff8fc",
    100: "#f0e8f7",
    101: "#ffe5ee",
    102: "#e4faee",
    103: "#fff7db",
    104: "#e5f3ff",
    105: "#f6ebff",
    106: "#e3f9fc",
    107: "#ffffff"
  };

  function makeCell(ch = " ", fg = "", bg = "", bold = false) {
    return { ch, fg, bg, bold };
  }

  function makeBlankRow(cols) {
    const row = new Array(cols);
    for (let i = 0; i < cols; i++) {
      row[i] = makeCell();
    }
    return row;
  }

  function rowToSegments(row, cursorCol = -1) {
    // Trim trailing default spaces (but never trim past cursorCol if cursor is on this row)
    let end = row.length;
    while (end > 0) {
      const c = row[end - 1];
      if (c.ch !== " " || c.fg || c.bg || c.bold) break;
      end--;
    }
    const visibleLen = cursorCol >= 0 ? Math.max(end, cursorCol + 1) : end;
    const segments = [];
    let cur = null;

    for (let i = 0; i < visibleLen; i++) {
      const cell = i < row.length ? row[i] : makeCell();
      const isCursor = i === cursorCol;
      if (
        cur &&
        cur.fg === cell.fg &&
        cur.bg === cell.bg &&
        cur.bold === cell.bold &&
        cur.cursor === isCursor
      ) {
        cur.text += cell.ch;
      } else {
        cur = {
          text: cell.ch,
          fg: cell.fg,
          bg: cell.bg,
          bold: cell.bold,
          cursor: isCursor
        };
        segments.push(cur);
      }
    }
    return segments;
  }

  exports.createVtScreen = function createVtScreen(initialCols = 100, initialRows = 28) {
    let cols = Math.max(20, Math.min(300, Number(initialCols) || 100));
    let rows = Math.max(5, Math.min(120, Number(initialRows) || 28));
    let scrollback = [];
    let grid = [];
    for (let r = 0; r < rows; r++) grid.push(makeBlankRow(cols));

    let curRow = 0;
    let curCol = 0;
    let savedRow = 0;
    let savedCol = 0;
    let fg = "";
    let bg = "";
    let bold = false;
    let pendingEscape = "";
    let version = 0;

    function scrollUp() {
      const top = grid.shift();
      if (top) {
        scrollback.push(rowToSegments(top, -1));
        if (scrollback.length > 600) {
          scrollback.shift();
        }
      }
      grid.push(makeBlankRow(cols));
    }

    function lineFeed() {
      if (curRow < rows - 1) {
        curRow++;
      } else {
        scrollUp();
      }
    }

    function putChar(ch) {
      if (curCol >= cols) {
        curCol = 0;
        lineFeed();
      }
      grid[curRow][curCol] = makeCell(ch, fg, bg, bold);
      curCol++;
    }

    function applySgr(paramsText) {
      const parts = paramsText ? paramsText.split(";").map((n) => parseInt(n || "0", 10)) : [0];
      for (const code of parts) {
        if (code === 0 || Number.isNaN(code)) {
          fg = "";
          bg = "";
          bold = false;
        } else if (code === 1) {
          bold = true;
        } else if (code === 22) {
          bold = false;
        } else if (code === 39) {
          fg = "";
        } else if (code === 49) {
          bg = "";
        } else if (FG_COLORS[code]) {
          fg = FG_COLORS[code];
        } else if (BG_COLORS[code]) {
          bg = BG_COLORS[code];
        }
      }
    }

    function handleCsi(body, cmd) {
      const isPrivate = body.startsWith("?");
      const cleanBody = isPrivate ? body.slice(1) : body;
      const args = cleanBody ? cleanBody.split(";").map((n) => parseInt(n || "0", 10)) : [];
      const p1 = args[0] || 0;
      const p2 = args[1] || 0;

      if (isPrivate) {
        return;
      }

      switch (cmd) {
        case "m":
          applySgr(cleanBody);
          break;
        case "A":
          curRow = Math.max(0, curRow - (p1 || 1));
          break;
        case "B":
          curRow = Math.min(rows - 1, curRow + (p1 || 1));
          break;
        case "C":
          curCol = Math.min(cols - 1, curCol + (p1 || 1));
          break;
        case "D":
          curCol = Math.max(0, curCol - (p1 || 1));
          break;
        case "G":
          curCol = Math.max(0, Math.min(cols - 1, (p1 || 1) - 1));
          break;
        case "d":
          curRow = Math.max(0, Math.min(rows - 1, (p1 || 1) - 1));
          break;
        case "H":
        case "f":
          curRow = Math.max(0, Math.min(rows - 1, (p1 || 1) - 1));
          curCol = Math.max(0, Math.min(cols - 1, (p2 || 1) - 1));
          break;
        case "J": {
          const mode = p1;
          if (mode === 2 || mode === 3) {
            if (mode === 3) scrollback = [];
            for (let r = 0; r < rows; r++) grid[r] = makeBlankRow(cols);
            curRow = 0;
            curCol = 0;
          } else if (mode === 0) {
            for (let c = curCol; c < cols; c++) grid[curRow][c] = makeCell();
            for (let r = curRow + 1; r < rows; r++) grid[r] = makeBlankRow(cols);
          } else if (mode === 1) {
            for (let r = 0; r < curRow; r++) grid[r] = makeBlankRow(cols);
            for (let c = 0; c <= curCol && c < cols; c++) grid[curRow][c] = makeCell();
          }
          break;
        }
        case "K": {
          const mode = p1;
          if (mode === 0) {
            for (let c = curCol; c < cols; c++) grid[curRow][c] = makeCell();
          } else if (mode === 1) {
            for (let c = 0; c <= curCol && c < cols; c++) grid[curRow][c] = makeCell();
          } else if (mode === 2) {
            grid[curRow] = makeBlankRow(cols);
          }
          break;
        }
        case "P": {
          const count = Math.max(1, p1 || 1);
          grid[curRow].splice(curCol, count);
          while (grid[curRow].length < cols) grid[curRow].push(makeCell());
          break;
        }
        case "@": {
          const count = Math.max(1, p1 || 1);
          const blanks = [];
          for (let k = 0; k < count; k++) blanks.push(makeCell());
          grid[curRow].splice(curCol, 0, ...blanks);
          grid[curRow].length = cols;
          break;
        }
        case "X": {
          const count = Math.max(1, p1 || 1);
          for (let c = curCol; c < Math.min(cols, curCol + count); c++) {
            grid[curRow][c] = makeCell();
          }
          break;
        }
        case "L": {
          const count = Math.min(rows - curRow, Math.max(1, p1 || 1));
          for (let k = 0; k < count; k++) {
            grid.pop();
            grid.splice(curRow, 0, makeBlankRow(cols));
          }
          break;
        }
        case "M": {
          const count = Math.min(rows - curRow, Math.max(1, p1 || 1));
          grid.splice(curRow, count);
          for (let k = 0; k < count; k++) grid.push(makeBlankRow(cols));
          break;
        }
        case "s":
          savedRow = curRow;
          savedCol = curCol;
          break;
        case "u":
          curRow = Math.min(rows - 1, savedRow);
          curCol = Math.min(cols - 1, savedCol);
          break;
      }
    }

    function write(chunk) {
      const input = pendingEscape + String(chunk || "");
      pendingEscape = "";
      if (!input) return;

      let i = 0;
      while (i < input.length) {
        const ch = input[i];

        if (ch === "\x1b") {
          if (i + 1 >= input.length) {
            pendingEscape = input.slice(i);
            break;
          }
          const next = input[i + 1];

          // CSI sequence: ESC [ ... <final byte 0x40..0x7E>
          if (next === "[") {
            let j = i + 2;
            while (j < input.length) {
              const code = input.charCodeAt(j);
              if (code >= 0x40 && code <= 0x7e) break;
              j++;
            }
            if (j >= input.length) {
              pendingEscape = input.slice(i);
              break;
            }
            handleCsi(input.slice(i + 2, j), input[j]);
            i = j + 1;
            continue;
          }

          // OSC sequence: ESC ] ... (BEL or ESC \)
          if (next === "]") {
            let j = i + 2;
            let found = false;
            while (j < input.length) {
              if (input[j] === "\x07") {
                i = j + 1;
                found = true;
                break;
              }
              if (input[j] === "\x1b" && j + 1 < input.length && input[j + 1] === "\\") {
                i = j + 2;
                found = true;
                break;
              }
              j++;
            }
            if (!found) {
              pendingEscape = input.slice(i);
              break;
            }
            continue;
          }

          // Other 2-byte ESC sequences
          i += 2;
          continue;
        }

        if (ch === "\r") {
          curCol = 0;
          i++;
          continue;
        }
        if (ch === "\n") {
          lineFeed();
          i++;
          continue;
        }
        if (ch === "\b") {
          curCol = Math.max(0, curCol - 1);
          i++;
          continue;
        }
        if (ch === "\t") {
          const nextStop = Math.min(cols - 1, (Math.floor(curCol / 8) + 1) * 8);
          while (curCol < nextStop) putChar(" ");
          i++;
          continue;
        }
        if (ch === "\x07" || ch.charCodeAt(0) < 0x20) {
          i++;
          continue;
        }

        putChar(ch);
        i++;
      }
      version++;
    }

    function clear() {
      scrollback = [];
      for (let r = 0; r < rows; r++) grid[r] = makeBlankRow(cols);
      curRow = 0;
      curCol = 0;
      fg = "";
      bg = "";
      bold = false;
      pendingEscape = "";
      version++;
    }

    function resize(nextCols, nextRows) {
      const nc = Math.max(20, Math.min(300, Math.round(nextCols) || cols));
      const nr = Math.max(5, Math.min(120, Math.round(nextRows) || rows));
      if (nc === cols && nr === rows) return;

      const nextGrid = [];
      for (let r = 0; r < nr; r++) {
        const oldRow = r < grid.length ? grid[r] : makeBlankRow(cols);
        const newRow = makeBlankRow(nc);
        for (let c = 0; c < Math.min(nc, oldRow.length); c++) {
          newRow[c] = oldRow[c];
        }
        nextGrid.push(newRow);
      }
      cols = nc;
      rows = nr;
      grid = nextGrid;
      curRow = Math.max(0, Math.min(rows - 1, curRow));
      curCol = Math.max(0, Math.min(cols - 1, curCol));
      version++;
    }

    function getRenderRows() {
      let lastNonEmpty = curRow;
      for (let r = grid.length - 1; r > curRow; r--) {
        const hasContent = grid[r].some((c) => c.ch !== " " || c.fg || c.bg || c.bold);
        if (hasContent) {
          lastNonEmpty = r;
          break;
        }
      }

      const out = [];
      for (let s = 0; s < scrollback.length; s++) {
        out.push({ key: `sb-${s}`, segments: scrollback[s] });
      }
      for (let r = 0; r <= lastNonEmpty && r < grid.length; r++) {
        const cursorAt = r === curRow ? curCol : -1;
        out.push({ key: `gr-${r}`, segments: rowToSegments(grid[r], cursorAt) });
      }
      return out;
    }

    return {
      write,
      clear,
      resize,
      getRenderRows,
      getSize: () => ({ cols, rows }),
      getVersion: () => version
    };
  };
});
